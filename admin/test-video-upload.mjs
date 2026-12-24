import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync,symlinkSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import Fastify from 'fastify';
import {Output,BufferTarget,Mp4OutputFormat,WebMOutputFormat,EncodedAudioPacketSource,EncodedVideoPacketSource,EncodedPacket} from 'mediabunny';
import {registerVideoUpload,sendVideo} from './video-upload.mjs';

const ORIGIN='https://studio.example.test',CHUNK=24*1024*1024,LIMIT=200*1024*1024;

async function fixture(ext,audioOnly=false){
 const target=new BufferTarget(),format=ext==='mp4'?new Mp4OutputFormat():new WebMOutputFormat();
 const out=new Output({format,target});
 if(audioOnly){
  const source=new EncodedAudioPacketSource('opus');
  out.addAudioTrack(source);
  await out.start();
  await source.add(new EncodedPacket(Buffer.from([0xf8,0xff,0xfe]),'key',0,0.02),{decoderConfig:{codec:'opus',sampleRate:48000,numberOfChannels:1}});
 }else{
  const source=new EncodedVideoPacketSource('vp9');
  out.addVideoTrack(source);
  await out.start();
  // One solid navy 16x16 key frame from libvpx-vp9. No binary or network fixtures.
  const key=Buffer.from('824983420000f000f60038241c184a00003060000010bffffc916bfffffffaf94ffffd9d0000','hex');
  await source.add(new EncodedPacket(key,'key',0,1),{decoderConfig:{codec:'vp09.00.10.08',codedWidth:16,codedHeight:16}});
 }
 await out.finalize();
 return Buffer.from(target.buffer);
}

function studio(t){
 const media=mkdtempSync(join(tmpdir(),'naiwa-video-'));
 const app=Fastify({bodyLimit:12*1024*1024});
 t.after(async()=>{await app.close();rmSync(media,{recursive:true,force:true})});
 const slots={active:0};
 app.addHook('onRequest',async(req,reply)=>{
  if(req.method==='POST'&&(req.headers['x-studio']!=='test'||
     (req.url.startsWith('/video/')&&req.headers.origin!==ORIGIN)))return reply.code(403).send({error:'Denied'});
 });
 app.addContentTypeParser('application/octet-stream',{bodyLimit:8*1024*1024,parseAs:'buffer'},(req,body,done)=>done(null,body));
 app.post('/image',{bodyLimit:8*1024*1024},async req=>({bytes:req.body.length}));
 app.route({method:['GET','HEAD'],url:'/blog/media/:name',handler:(req,reply)=>sendVideo(req,reply,media)});
 registerVideoUpload(app,media,()=>{
  if(slots.active>=3)return;
  slots.active++;
  return ()=>{slots.active--}
 });
 const post=(payload,ext,headers={})=>app.inject({method:'POST',url:'/video',headers:{'content-type':'video/'+ext,'x-studio':'test',...headers},payload});
 const get=(url,range,method='GET')=>app.inject({method,url,headers:range?{range}:{}});
 const control=(method,payload,headers={})=>app.inject({method:'POST',url:'/video/'+method,
  headers:{origin:ORIGIN,'content-type':'application/json','x-studio':'test',...headers},payload});
 const part=(id,index,payload,headers={})=>app.inject({method:'POST',url:'/video/chunk?id='+id+'&index='+index,
  headers:{origin:ORIGIN,'content-type':'application/octet-stream','x-studio':'test',...headers},payload});
 const start=async(size,type='video/mp4')=>{
  const res=await control('start',{size,type,name:'../../unused'});
  assert.equal(res.statusCode,200,res.body);
  const {id,chunkSize}=res.json();
  assert.match(id,/^[a-f0-9-]{36}$/);
  assert.equal(chunkSize,CHUNK);
  return id;
 };
 return {app,media,slots,post,get,control,part,start};
}

for(const ext of ['mp4','webm'])test(ext+' validates and streams original bytes, HEAD and single ranges',async t=>{
 const {media,slots,post,get}=studio(t);
 const video=await fixture(ext),size=video.length;
 const name=createHash('sha256').update(video).digest('hex')+'.'+ext;
 const src='/blog/media/'+name;
 const results=await Promise.all([post(video,ext),post(video,ext)]);
 for(const res of results){
  assert.equal(res.statusCode,200,res.body);
  assert.deepEqual(res.json(),{src});
 }
 assert.equal(slots.active,0);
 assert.deepEqual(readdirSync(media),[name]);
 assert.deepEqual(readFileSync(join(media,name)),video);
 if(process.getuid)assert.equal(statSync(join(media,name)).mode&0o777,0o600);
 for(const [range,start,end] of [[undefined,0,size-1],['bytes=0-0',0,0],['bytes=4-18',4,18],['bytes=31-',31,size-1],['bytes=-8',size-8,size-1],['bytes=2-9999',2,size-1]]){
  for(const method of ['GET','HEAD']){
   const res=await get(src,range,method);
   assert.equal(res.statusCode,range?206:200);
   assert.equal(res.headers['content-type'],'video/'+ext);
   assert.equal(res.headers['accept-ranges'],'bytes');
   assert.equal(res.headers['content-length'],String(end-start+1));
   assert.equal(res.headers['content-range'],range?'bytes '+start+'-'+end+'/'+size:undefined);
   assert.deepEqual(res.rawPayload,method==='HEAD'?Buffer.alloc(0):video.subarray(start,end+1));
  }
 }
 for(const range of ['bytes='+size+'-','bytes=2-1','items=0-3','bytes=2-4,9-13','bytes=x-y']){
  const res=await get(src,range);
  assert.equal(res.statusCode,416);
  assert.equal(res.headers['content-range'],'bytes */'+size);
 }
});

test('upload refuses wrong type, missing track, broken, oversized and unauthorized input',async t=>{
 const {app,media,slots,post}=studio(t);
 const mp4=await fixture('mp4');
 assert.equal((await post(mp4,'mp4',{'x-studio':'wrong'})).statusCode,403);
 assert.equal((await post(mp4,'mp4',{'content-type':'application/octet-stream'})).statusCode,415);
 assert.equal((await post(mp4,'mp4',{'content-length':String(200*1024*1024+1)})).statusCode,413);
 for(const [data,type] of [[mp4,'webm'],[mp4.subarray(0,40),'mp4'],[await fixture('webm',true),'webm'],[Buffer.from('#EXTM3U\nhttps://example.invalid/f'),'mp4']]){
  const res=await post(data,type);
  assert.equal(res.statusCode,400,res.body);
  assert.ok(res.json().error&&!res.body.includes(media));
  assert.equal(slots.active,0);
 }
 slots.active=3;
 assert.equal((await post(mp4,'mp4')).statusCode,429);
 assert.equal(slots.active,3);
 assert.deepEqual(readdirSync(media),[]);
 const image=await app.inject({method:'POST',url:'/image',headers:{'x-studio':'test','content-type':'application/octet-stream'},payload:Buffer.from('abc')});
 assert.deepEqual(image.json(),{bytes:3});
});

test('does not overwrite conflicting files or serve unexpected paths',async t=>{
 const {media,post,get}=studio(t);
 const video=await fixture('mp4');
 const file=createHash('sha256').update(video).digest('hex')+'.mp4';
 const other=Buffer.alloc(video.length);
 writeFileSync(join(media,file),other);
 assert.equal((await post(video,'mp4')).statusCode,500);
 assert.deepEqual(readFileSync(join(media,file)),other);
 assert.deepEqual(readdirSync(media),[file]);
 for(const invalid of ['hidden.mp4',file.toUpperCase(),'a'.repeat(64)+'.mov','.video-pending','b'.repeat(64)+'.webm']){
  assert.equal((await get('/blog/media/'+invalid)).statusCode,404);
 }
 if(process.platform!=='win32'){
  const link='f'.repeat(64)+'.mp4';
  symlinkSync(file,join(media,link));
  assert.equal((await get('/blog/media/'+link)).statusCode,404);
 }
});

test('24 MiB parts plus a short tail publish only after full validation, leaving image limits and video ranges intact',async t=>{
 const {app,media,slots,control,part,start,get}=studio(t);
 const video=await fixture('mp4');
 const size=process.env.NAIWA_TEST_200_MIB==='1'?LIMIT:CHUNK+777;
 // A legal top-level MP4 free-space box keeps the fixture local and lets us
 // exercise a complete large transfer without allocating a movie in memory.
 const padding=Buffer.alloc(8);
 padding.writeUInt32BE(size-video.length);
 padding.write('free',4);
 const first=Buffer.concat([video,padding]);
 const zero=Buffer.alloc(65536),hash=createHash('sha256');
 function* bytes(index,length){
  if(!index){yield first;hash.update(first);length-=first.length}
  while(length>0){
   const block=zero.subarray(0,Math.min(zero.length,length));
   yield block;
   hash.update(block);length-=block.length;
  }
 }
 const id=await start(size);
 assert.equal(slots.active,0);
 const temp=readdirSync(media);
 assert.equal(temp.length,1);
 assert.match(temp[0],/^\.video-parts-[a-f0-9-]{36}$/);
 assert.ok(!temp[0].includes(id));
 assert.equal((await get('/blog/media/'+temp[0])).statusCode,404);
 for(let i=0;i*CHUNK<size;i++){
  const length=Math.min(CHUNK,size-i*CHUNK);
  const res=await part(id,i,Readable.from(bytes(i,length)),{'content-length':String(length)});
  assert.equal(res.statusCode,200,res.body);
  assert.deepEqual(res.json(),{ok:true,index:i});
  assert.equal(slots.active,0);
  assert.deepEqual(readdirSync(media),temp);
  assert.equal(statSync(join(media,temp[0])).size,i*CHUNK+length);
 }
 const name=hash.digest('hex')+'.mp4',src='/blog/media/'+name;
 assert.equal((await get(src)).statusCode,404);
 const result=await control('finish',{id});
 assert.equal(result.statusCode,200,result.body);
 assert.deepEqual(result.json(),{src});
 assert.deepEqual(readdirSync(media),[name]);
 assert.equal(statSync(join(media,name)).size,size);
 assert.equal((await get(src,undefined,'HEAD')).headers['content-length'],String(size));
 assert.deepEqual((await get(src,'bytes=0-'+(video.length-1))).rawPayload,video);
 assert.deepEqual((await get(src,'bytes=-19')).rawPayload,Buffer.alloc(19));
 assert.equal((await control('finish',{id})).statusCode,404);
 assert.equal((await app.inject({method:'POST',url:'/image',headers:{'x-studio':'test',
  'content-type':'application/octet-stream','content-length':String(8*1024*1024+1)},payload:'x'})).statusCode,413);
});

test('chunk routes inherit identity and origin checks, enforce exact order, cap concurrent uploads, and release slots',async t=>{
 const {media,slots,start,control,part,post}=studio(t);
 const video=await fixture('webm');
 const size=video.length,type='video/webm';
 const [id,second,third]=await Promise.all([start(size,type),start(size,type),start(LIMIT)]);
 assert.equal(new Set([id,second,third]).size,3);
 assert.equal((await control('start',{size,type})).statusCode,429);
 for(const headers of [{'x-studio':'wrong'},{origin:'https://other.example.test'}]){
  assert.equal((await control('start',{size,type},headers)).statusCode,403);
  assert.equal((await part(id,0,video,headers)).statusCode,403);
  for(const action of ['finish','cancel'])assert.equal((await control(action,{id},headers)).statusCode,403);
 }
 assert.equal((await control('finish',{id})).statusCode,409);
 assert.equal((await part(id,1,video)).statusCode,409);
 assert.equal((await part(id,'00',video)).statusCode,400);
 assert.equal((await part(id,'0&index=0',video)).statusCode,400);
 assert.equal((await part(id,0,video,{'content-type':type})).statusCode,415);
 assert.equal((await part(id,0,video,{'content-encoding':'gzip'})).statusCode,415);
 assert.equal((await part(id,0,video.subarray(1))).statusCode,400);
 assert.equal((await part(id,0,Buffer.concat([video,video]))).statusCode,413);
 slots.active=3;
 assert.equal((await part(id,0,video)).statusCode,429);
 assert.equal((await control('cancel',{id:third})).statusCode,200);
 assert.equal((await control('start',{size,type})).statusCode,429);
 slots.active=0;
 const attempts=await Promise.all([part(id,0,video),part(id,0,video)]);
 assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409]);
 assert.equal((await part(id,0,video)).statusCode,409);
 assert.equal((await part(id,1,video)).statusCode,409);
 assert.equal((await control('cancel',{id:second})).statusCode,200);
 assert.equal((await part(second,0,video)).statusCode,404);
 assert.equal((await control('cancel',{id:second})).statusCode,404);
 const done=await control('finish',{id});
 assert.equal(done.statusCode,200,done.body);
 assert.deepEqual(done.json(),(await post(video,'webm')).json());
 assert.equal(slots.active,0);
 assert.equal(readdirSync(media).length,1);
});

test('part controls reject malformed input, over-limit bytes, invalid tracks and conflicting output',async t=>{
 const {media,slots,start,control,part}=studio(t);
 for(const size of [0,-1,1.5,'90',null])assert.equal((await control('start',{type:'video/mp4',size})).statusCode,400);
 assert.equal((await control('start',{type:'video/mp4',size:LIMIT+1})).statusCode,413);
 assert.equal((await control('start',{type:'application/octet-stream',size:1})).statusCode,415);
 assert.equal((await control('start',{type:'video/mp4',size:1,path:'unused'})).statusCode,400);
 for(const id of ['../other',null,{},[]]){
  for(const method of ['finish','cancel'])assert.equal((await control(method,{id})).statusCode,400);
 }
 for(const data of [Buffer.from('text'),await fixture('webm',true)]){
  const id=await start(data.length,'video/webm');
  assert.equal((await part(id,0,data)).statusCode,200);
  const result=await control('finish',{id});
  assert.equal(result.statusCode,400,result.body);
  assert.ok(result.json().error&&!result.body.includes(media));
  assert.deepEqual(readdirSync(media),[]);
 }
 const video=await fixture('mp4');
 const file=createHash('sha256').update(video).digest('hex')+'.mp4';
 writeFileSync(join(media,file),Buffer.alloc(video.length));
 const id=await start(video.length);
 assert.equal((await part(id,0,video)).statusCode,200);
 assert.equal((await control('finish',{id})).statusCode,500);
 assert.deepEqual(readFileSync(join(media,file)),Buffer.alloc(video.length));
 assert.deepEqual(readdirSync(media),[file]);
 assert.equal(slots.active,0);
});

test('streamed lengths are enforced independently of headers and simultaneous writes cannot interleave',async t=>{
 const {media,slots,start,part,control}=studio(t);
 const headers={'transfer-encoding':'chunked'};
 for(const [input,status] of [['ab',400],['abcd',413]]){
  const id=await start(3);
  const data=Readable.from([Buffer.from('a'),Buffer.from(input.slice(1))]);
  assert.equal((await part(id,0,data,headers)).statusCode,status);
  assert.deepEqual(readdirSync(media),[]);
  assert.equal((await control('finish',{id})).statusCode,404);
  assert.equal(slots.active,0);
 }
 const id=await start(3);
 const gate=Promise.withResolvers();
 const ready=Promise.withResolvers();
 async function* suspended(){
  yield Buffer.from('a');
  ready.resolve();
  await gate.promise;
  yield Buffer.from('bc');
 }
 const inflight=Promise.resolve(part(id,0,Readable.from(suspended()),headers));
 try{
  await ready.promise;
  assert.equal(slots.active,1);
  assert.equal((await part(id,0,Buffer.from('xyz'))).statusCode,409);
  assert.equal((await control('finish',{id})).statusCode,409);
  assert.equal((await control('cancel',{id})).statusCode,409);
 }finally{gate.resolve()}
 assert.equal((await inflight).statusCode,200);
 assert.equal(slots.active,0);
 assert.equal(readFileSync(join(media,readdirSync(media)[0])).toString(),'abc');
 assert.equal((await control('cancel',{id})).statusCode,200);
 assert.deepEqual(readdirSync(media),[]);
});

test('stale upload cleanup and shutdown affect only owned temporary files',async t=>{
 const {app,media,start,part,control}=studio(t);
 const name='.video-parts-33333333-1234-4567-89ab-1234567890ab';
 for(const f of [name,'.video-parts-unrelated','a'.repeat(64)+'.mp4']){
  writeFileSync(join(media,f),'original');
  utimesSync(join(media,f),new Date(0),new Date(0));
 }
 await app.ready();
 const saved=readdirSync(media);
 assert.deepEqual(saved.sort(),['.video-parts-unrelated','a'.repeat(64)+'.mp4']);
 const id=await start(3);
 assert.equal((await part(id,0,Buffer.from('abc'))).statusCode,200);
 const now=Date.now();
 const clock=t.mock.method(Date,'now',()=>now+16*60_000);
 assert.equal((await control('finish',{id})).statusCode,404);
 clock.mock.restore();
 assert.deepEqual(readdirSync(media).sort(),saved);
 await start(20);
 await app.close();
 assert.deepEqual(readdirSync(media).sort(),saved);
});
