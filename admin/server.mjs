import Fastify from 'fastify';
import {get as httpGet} from 'node:http';
import {readFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {homedir} from 'node:os';
import sharp from 'sharp';
const base=fileURLToPath(new URL('.',import.meta.url));
const port=Number(process.env.STUDIO_PORT||8787);
const media=homedir()+'/Blog/images/';
const token=randomBytes(32).toString('hex');
const origin='http://127.0.0.1:'+port;
const app=Fastify({logger:false,bodyLimit:12*1024*1024,requestTimeout:30000,connectionTimeout:120000,keepAliveTimeout:8000});
process.umask(0o077);
mkdirSync(media,{recursive:true,mode:0o700});
const trusted=new WeakSet();
function allowed(sock){
 if(trusted.has(sock))return true;
 if(sock.remoteAddress!=='127.0.0.1')return false;
 const end=n=>'0100007F:'+n.toString(16).toUpperCase().padStart(4,'0');
 const row=readFileSync('/proc/net/tcp','utf8').split('\n').map(s=>s.trim().split(/\s+/)).find(a=>a[1]===end(sock.remotePort)&&a[2]===end(port)&&a[3]==='01');
 if(!row||Number(row[7])!==process.getuid())return false;
 trusted.add(sock);return true
}
app.addHook('onRequest',async(req,reply)=>{
 reply.headers({'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY','cross-origin-resource-policy':'same-origin','cross-origin-opener-policy':'same-origin','permissions-policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
 'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"});
 const h=req.headers;
 if(h.host!=='127.0.0.1:'+port || !allowed(req.raw.socket) || (h['sec-fetch-site']&&!['same-origin','none'].includes(h['sec-fetch-site'])) || (h.origin&&h.origin!==origin) ||
 (req.method==='POST'&&(h.origin!==origin||h['x-studio']!==token)))return reply.code(403).send({error:'请用管理账户建立 SSH 隧道，打开 '+origin+' 并刷新。'});
});
app.setErrorHandler((err,req,reply)=>reply.code(err.statusCode||500).send({error:err.statusCode===413?'文件过大':'请求失败，请检查文件或重新连接隧道。'}));
const assets={'/':'web/index.html','/style.css':'web/style.css','/bundle.js':'web/bundle.js','/reader.css':'../src/reader.css'};
for(const f of ['naiwa.svg','harbour.webp','train.png','signal.png','coffee.png'])assets['/'+f]='../public/'+f;
const types={html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',svg:'image/svg+xml',png:'image/png',webp:'image/webp'};
for(const [path,file] of Object.entries(assets)){
 const bytes=readFileSync(base+file);
 app.get(path,async(req,reply)=>reply.type(types[file.split('.').at(-1)]).send(path==='/'?bytes.toString().replace('SESSION_TOKEN',token):bytes));
}
app.get('/blog/media/:name',async(req,reply)=>{
 const {name}=req.params;
 if(!/^[a-f0-9]{64}\.webp$/.test(name)||!existsSync(media+name))return reply.code(404).send();
 return reply.type('image/webp').send(readFileSync(media+name))
});
let active=0;
app.addContentTypeParser('application/octet-stream',{parseAs:'buffer',bodyLimit:8388608},(req,body,done)=>done(null,body));
app.post('/image',async(req,reply)=>{
 if(active>=3)return reply.code(429).send({error:'请稍后重试'});
 active++;
 try{
  const pic=sharp(req.body,{limitInputPixels:32000000,failOn:'warning'});
  const info=await pic.metadata();
  if(!['jpeg','png','webp'].includes(info.format)||info.pages>1)throw Error();
  const out=await pic.rotate().resize({width:2560,height:2560,fit:'inside',withoutEnlargement:true}).webp({quality:87}).toBuffer();
  const file=createHash('sha256').update(out).digest('hex')+'.webp';
  if(!existsSync(media+file))writeFileSync(media+file,out,{flag:'wx',mode:0o600});
  return {src:'/blog/media/'+file}
 }catch{return reply.code(400).send({error:'请上传 8 MB、3200 万像素以内的静态 JPG、PNG 或 WebP 图片。'})}finally{active--}
});
// A fixed read-only request. No browser headers or session tokens are forwarded.
function readTotals(){
 return new Promise(resolve=>{
  const req=httpGet({socketPath:'/run/naiwa-count/reads.sock',path:'/blog/reads',
   agent:false,signal:AbortSignal.timeout(500)},res=>{
   let body='';res.setEncoding('utf8');
   res.on('error',()=>resolve(null));
   res.on('data',chunk=>{body+=chunk;if(body.length>262144)res.destroy(new Error('oversize'))});
   res.on('end',()=>{
    try{resolve(res.statusCode===200?JSON.parse(body):null)}catch{resolve(null)}
   })
  });
  req.on('error',()=>resolve(null))
 })
}
app.post('/api',async(req,reply)=>{
 if(!req.headers['content-type']?.startsWith('application/json') || !req.body?.action)return reply.code(400).send();
 if(active>=3)return reply.code(429).send({error:'有操作正在进行，请稍后重试。'});
 active++;
 try{
  const data=await new Promise((resolve,reject)=>{
   const proc=spawn('/usr/bin/python3',['-I','-X','utf8',base+'bridge.py'],{cwd:base,stdio:['pipe','pipe','ignore'],timeout:110000});
   let s='';proc.stdout.setEncoding('utf8');proc.stdout.on('data',chunk=>s+=chunk);
   proc.on('error',reject);proc.stdin.on('error',reject);proc.on('close',code=>{try{if(code)throw Error();resolve(JSON.parse(s))}catch(e){reject(e)}});
   proc.stdin.end(JSON.stringify(req.body));
  });
  if(req.body.action==='list'&&Array.isArray(data.docs)){
   const totals=await readTotals();
   for(const d of data.docs){
    const count=totals?.[d.id];
    if(d.state!=='trash'&&Number.isSafeInteger(count)&&count>=0)d.reads=count
   }
  }
  return reply.code(data.error?409:200).send(data)
 }finally{active--}
});
await app.listen({host:'127.0.0.1',port});
