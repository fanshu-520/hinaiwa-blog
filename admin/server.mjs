import Fastify from 'fastify';
import {get as httpGet, request as httpRequest} from 'node:http';
import {readFileSync,existsSync,mkdirSync,writeFileSync,lstatSync,chmodSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {homedir} from 'node:os';
import sharp from 'sharp';
import {registerCoverUpload} from './cover-upload.mjs';
import {registerVideoUpload,sendVideo} from './video-upload.mjs';
import {studioPort,studioAccess,isImageUpload,IMAGE_LIMIT} from './policy.mjs';
const base=fileURLToPath(new URL('.',import.meta.url));
if(process.platform!=='linux'||!process.getuid()||!existsSync('/proc/net/tcp')){
 throw Error('请使用非 root Linux 账户，并确保可读 /proc/net/tcp。');
}
const config=lstatSync(base+'config.json');
if(!config.isFile()||config.uid!==process.getuid()||(config.mode&0o077)){
 throw Error('请使用当前写作账户独占的 admin/config.json 普通文件，权限 0600。');
}
const port=studioPort(process.env.STUDIO_PORT);
const media=homedir()+'/Blog/images/';
const token=randomBytes(32).toString('hex');
const authorize=studioAccess({port,token,writerUid:process.getuid()});
const app=Fastify({logger:false,bodyLimit:12*1024*1024,requestTimeout:20*60_000,connectionTimeout:120000,keepAliveTimeout:8000});
process.umask(0o077);
for(const path of [homedir()+'/Blog',homedir()+'/Blog/images']){
 if(!existsSync(path))mkdirSync(path,{mode:0o700});
 const info=lstatSync(path);
 if(!info.isDirectory()||info.uid!==process.getuid())throw Error('请检查写作目录及其所有权。');
 chmodSync(path,0o700);
}
app.addHook('onRequest',async(req,reply)=>{
 reply.headers({'cdn-cache-control':'no-store','strict-transport-security':'max-age=31536000','x-robots-tag':'noindex, nofollow, noarchive'});
 reply.headers({'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY','cross-origin-resource-policy':'same-origin','cross-origin-opener-policy':'same-origin','permissions-policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
 'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; frame-src https://www.youtube-nocookie.com https://player.bilibili.com https://open.douyin.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"});
 if(!await authorize(req.raw))return reply.code(403).send({error:'登录已过期或访问未获授权，请刷新页面并重新登录奶蛙账号。'});
});
app.setErrorHandler((err,req,reply)=>reply.code(err.statusCode||500).send({error:err.statusCode===413?'文件过大':'请求失败，请检查文件或刷新页面后重试。'}));
const assets={'/':'web/index.html','/style.css':'web/style.css','/bundle.js':'web/bundle.js','/reader.css':'../src/reader.css'};
for(const f of ['naiwa.svg','harbour.webp','train.png','signal.png','coffee.png'])assets['/'+f]='../public/'+f;
assets['/blog/comment-avatars.webp']='../public/comment-avatars.webp';
const types={html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',svg:'image/svg+xml',png:'image/png',webp:'image/webp'};
for(const [path,file] of Object.entries(assets)){
 const bytes=readFileSync(base+file);
 app.get(path,async(req,reply)=>reply.type(types[file.split('.').at(-1)]).send(path==='/'?bytes.toString().replace('SESSION_TOKEN',token):bytes));
}
app.route({method:['GET','HEAD'],url:'/blog/media/:name',handler:async(req,reply)=>{
 const {name}=req.params;
 if(/\.(mp4|webm)$/.test(name))return sendVideo(req,reply,media);
 if(!/^[a-f0-9]{64}\.webp$/.test(name)||!existsSync(media+name)||!lstatSync(media+name).isFile())return reply.code(404).send();
 if(req.method==='HEAD')return reply.type('image/webp').header('content-length',String(lstatSync(media+name).size)).send();
 return reply.type('image/webp').send(readFileSync(media+name))
}});
let active=0;
app.addContentTypeParser('application/octet-stream',{parseAs:'buffer',bodyLimit:IMAGE_LIMIT},(req,body,done)=>done(null,body));
function acquireUpload(){if(active>=3)return;active++;return ()=>{active--}}
registerCoverUpload(app,media,acquireUpload);
registerVideoUpload(app,media,acquireUpload);
app.post('/image',{bodyLimit:IMAGE_LIMIT},async(req,reply)=>{
 if(!isImageUpload(req.headers['content-type'],req.body))return reply.code(400).send({error:'仅支持 JPG、PNG 或 WebP 二进制图片。'});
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
// The private socket also verifies the writer's UID. Never proxy arbitrary paths or headers.
app.post('/moderation',{bodyLimit:16384},async(req,reply)=>{
 if(req.headers['content-type']?.split(';')[0]!=='application/json'||!['list','mode','moderate','commentPolicy','delete'].includes(req.body?.action)){
  return reply.code(400).send({error:'审核操作无效。'})
 }
 if(req.body.action==='commentPolicy'){
  const {slug,enabled}=req.body;
  if(typeof slug!=='string'||!/^[a-z0-9-]{1,64}$/.test(slug)||['about','archive','media','admin'].includes(slug)||
     (Object.hasOwn(req.body,'enabled')&&typeof enabled!=='boolean')){
   return reply.code(400).send({error:'文章或评论设置无效。'})
  }
 }
 if(req.body.action==='delete'){
  const {id,created}=req.body;
  if(!Number.isSafeInteger(id)||id<1||typeof created!=='string'||!created.trim()||created.length>64||Object.keys(req.body).length!==3){
   return reply.code(400).send({error:'评论标识或时间无效。'})
  }
 }
 const payload=Buffer.from(JSON.stringify(req.body));
 try{
  const result=await new Promise((resolve,reject)=>{
   const client=httpRequest({socketPath:'/run/naiwa-discussion/api.sock',path:'/admin',method:'POST',
    headers:{'content-type':'application/json','content-length':payload.length},agent:false,signal:AbortSignal.timeout(5000)},res=>{
    let body='';res.setEncoding('utf8');
    res.on('error',reject);
    res.on('data',s=>{body+=s;if(body.length>262144)res.destroy(new Error('oversize'))});
    res.on('end',()=>{try{resolve({code:res.statusCode,value:JSON.parse(body)})}catch(e){reject(e)}})
   });
   client.on('error',reject);client.end(payload)
  });
  return reply.code(result.code).send(result.value)
 }catch{return reply.code(503).send({error:'评论服务暂时不可用，请稍后重试。'})}
});
// A fixed read-only request. No browser headers or session tokens are forwarded.
function readTotals(mode='summary'){
 return new Promise(resolve=>{
  const req=httpGet({socketPath:'/run/naiwa-count/reads.sock',path:'/blog/reads',
   headers:{'X-Naiwa-Stats':mode},agent:false,signal:AbortSignal.timeout(900)},res=>{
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
 if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json' || typeof req.body?.action!=='string'){
  return reply.code(400).send({error:'无效的操作请求。'});
 }
 if(active>=3)return reply.code(429).send({error:'有操作正在进行，请稍后重试。'});
 active++;
 try{
  if(req.body.action==='stats')return reply.send({site:await readTotals('status')});
  const data=await new Promise((resolve,reject)=>{
   const proc=spawn('/usr/bin/python3',['-I','-X','utf8',base+'bridge.py'],{cwd:base,env:{HOME:homedir(),PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},stdio:['pipe','pipe','ignore'],timeout:110000});
   let s='';proc.stdout.setEncoding('utf8');proc.stdout.on('data',chunk=>s+=chunk);
   proc.on('error',reject);proc.stdin.on('error',reject);proc.on('close',code=>{try{if(code)throw Error();resolve(JSON.parse(s))}catch(e){reject(e)}});
   proc.stdin.end(JSON.stringify(req.body));
  });
  if(req.body.action==='list'&&Array.isArray(data.docs)){
   const report=await readTotals();
   const totals=typeof report?.reads==='object'?report.reads:report;
   data.siteStats=report?.site??null;
   data.playsAsOf=report?.asOf??null;
   for(const d of data.docs){
    const count=totals?.[d.id];
    if(d.state==='trash'||!Number.isSafeInteger(count)||count<0)continue;
    d.reads=count;
    const plays=report?.plays?.[d.id];
    if(Number.isSafeInteger(plays)&&plays>=0&&Number.isSafeInteger(count+plays)){
     d.plays=plays;d.rounded=report.rounded?.includes(d.id)===true
    }
   }
  }
  return reply.code(data.error?409:200).send(data)
 }finally{active--}
});
await app.listen({host:'127.0.0.1',port});
