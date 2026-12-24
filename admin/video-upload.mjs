import {createHash,randomUUID} from 'node:crypto';
import {constants,createReadStream,openAsBlob} from 'node:fs';
import {link,lstat,open,readdir,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {Worker,isMainThread,workerData} from 'node:worker_threads';
import {parse as parseRange} from 'range-parser';

const LIMIT=200*1024*1024;
const CHUNK=24*1024*1024,IDLE=15*60_000,MAX_PENDING=3;
const formats=new Map([['video/mp4','mp4'],['video/webm','webm']]);
const readFlags=constants.O_RDONLY|(constants.O_NOFOLLOW??0);
const tooLarge='视频不能超过 200 MB。';
const busy='有操作正在进行，请稍后重试。';
const storageError='视频保存失败，请检查写作台存储或重新上传。';

// Parse the local file in a bounded worker. No URL, playlist or network source is enabled.
async function inspectVideo(path,ext){
 const {Input,MP4,WEBM,BlobSource,EncodedPacketSink}=await import('mediabunny');
 const input=new Input({source:new BlobSource(await openAsBlob(path)),formats:[ext==='mp4'?MP4:WEBM]});
 try{
  const track=await input.getPrimaryVideoTrack();
  if(!track||!await track.getCodec()||!(await track.getCodedWidth()>0&&await track.getCodedHeight()>0))return false;
  const packets=new EncodedPacketSink(track);
  const first=await packets.getFirstKeyPacket({verifyKeyPackets:true,skipLiveWait:true});
  const last=await packets.getPacket(Infinity,{skipLiveWait:true});
  return first?.byteLength>0&&last?.byteLength>0&&Number.isFinite(last.timestamp);
 }finally{input.dispose()}
}
if(!isMainThread&&workerData?.task==='inspect-video'){
 try{if(!await inspectVideo(workerData.path,workerData.ext))process.exitCode=1}
 catch{process.exitCode=1}
}

function validVideo(path,ext){
 return new Promise(resolve=>{
  const worker=new Worker(new URL(import.meta.url),{
   workerData:{task:'inspect-video',path,ext},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:96}
  });
  const timer=setTimeout(()=>worker.terminate(),30000);
  worker.once('error',()=>resolve(false));
  worker.once('exit',code=>{clearTimeout(timer);resolve(code===0)});
 });
}

async function publishUpload(temp,file,size,digest){
 try{await link(temp,file)}
 catch(err){
  if(err.code!=='EEXIST')throw err;
  const stat=await lstat(file);
  if(!stat.isFile()||stat.size!==size)throw err;
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(file,{flags:readFlags}))hash.update(chunk);
  if(hash.digest('hex')!==digest)throw err;
 }
}

async function checkDirectory(media){
 const dir=await lstat(media);
 if(!dir.isDirectory()||(process.getuid&&(dir.uid!==process.getuid()||(dir.mode&0o022))))throw Error();
}

async function finishVideo(media,temp,ext,size,hash,fail){
 if(!await validVideo(temp,ext))return fail(400,'请上传包含有效视频轨的 MP4 或 WebM 文件。');
 const digest=hash.digest('hex'),name=digest+'.'+ext;
 await publishUpload(temp,join(media,name),size,digest);
 return {src:'/blog/media/'+name};
}

async function upload(req,reply,media,acquire){
 const ext=formats.get(req.headers['content-type']);
 const length=Number(req.headers['content-length']);
 const fail=(code,error)=>{reply.header('connection','close').code(code);return {error}};
 if(length>LIMIT)return fail(413,tooLarge);
 const release=acquire();
 if(!release)return fail(429,busy);
 try{
  await checkDirectory(media);
  const temp=join(media,'.video-'+randomUUID());
  const handle=await open(temp,'wx',0o600);
  try{
   const hash=createHash('sha256');
   let size=0;
   try{
    // Avoid buffering the movie. The byte count also bounds chunked requests.
    for await(const chunk of req.body.iterator({destroyOnReturn:false})){
     size+=chunk.length;
     if(size>LIMIT)return fail(413,tooLarge);
     hash.update(chunk);
     await handle.writeFile(chunk);
    }
   }finally{await handle.close()}
   if(!size||(Number.isFinite(length)&&size!==length))return fail(400,'视频上传不完整，请重新上传。');
   return await finishVideo(media,temp,ext,size,hash,fail);
  }finally{await unlink(temp)}
 }catch{return fail(500,storageError)}
 finally{release()}
}

// Only the private studio process owns these handles. Every request still goes
// through its parent's same-origin, Access identity and X-Studio checks.
function registerParts(scoped,media,acquire){
 const pending=new Map();
 const type='application/octet-stream';
 const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
 const prefix='.video-parts-';
 const invalid='视频上传参数无效。';
 const expired='视频上传已过期，请重新上传。';
 const incomplete='视频分片不完整，请重新上传。';
 // Handlers return the error only after their finally block releases the slot
 // and closes the staging file. Request hooks reject before parsing any body.
 const fail=(reply,status,error)=>{reply.header('connection','close').code(status);return {error}};
 const reject=(reply,status,error)=>reply.send(fail(reply,status,error));

 async function discard(item){
  pending.delete(item.id);
  if(item.file)await item.file.close().catch(()=>{});
  if(item.created)await unlink(item.temp).catch(()=>{});
 }
 async function expire(all=false){
  await Promise.all([...pending.values()].filter(i=>all||(!i.locked&&i.until<=Date.now())).map(discard));
 }
 // Clean only abandoned part files after a crash. Never touch published media,
 // symlinks, unrelated dot files, or a handle still in use by this process.
 async function orphans(){
  await checkDirectory(media);
  for(const entry of await readdir(media,{withFileTypes:true})){
   if(!entry.isFile()||!entry.name.startsWith(prefix)||!uuid.test(entry.name.slice(prefix.length)))continue;
   const path=join(media,entry.name);
   if([...pending.values()].some(item=>item.temp===path))continue;
   const stat=await lstat(path).catch(()=>null);
   if(stat?.isFile()&&stat.mtimeMs+IDLE<=Date.now())await unlink(path).catch(()=>{});
  }
 }
 let timer,cleanup;
 scoped.addHook('onReady',async()=>{
  await orphans();
  timer=setInterval(()=>expire().catch(()=>{}),30_000).unref();
  cleanup=setInterval(()=>orphans().catch(()=>{}),IDLE).unref();
 });
 scoped.addHook('onClose',async()=>{
  clearInterval(timer);clearInterval(cleanup);
  await expire(true);
 });

 const control={bodyLimit:2048,onRequest:async(req,reply)=>{
  if(req.headers['content-encoding']||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'')){
   return reject(reply,415,invalid);
  }
  if(Object.keys(req.query).length)return reject(reply,400,invalid);
 }};
 scoped.post('/video/start',control,async(req,reply)=>{
  const {size,type:mime,name}=req.body??{};
  if(!Number.isSafeInteger(size)||size<=0||
     (name!==undefined&&(typeof name!=='string'||name.length>512))||
     Object.keys(req.body).some(k=>!['size','type','name'].includes(k)))return fail(reply,400,invalid);
  if(size>LIMIT)return fail(reply,413,tooLarge);
  const ext=formats.get(mime);
  if(!ext)return fail(reply,415,'仅支持 MP4 或 WebM 视频。');
  await expire();
  if(pending.size>=MAX_PENDING)return fail(reply,429,busy);
  const release=acquire();
  if(!release)return fail(reply,429,busy);
  // The upload ID is never used in a path, and the original name is discarded.
  const item={id:randomUUID(),temp:join(media,prefix+randomUUID()),ext,size,bytes:0,
              hash:createHash('sha256'),index:0,locked:true};
  pending.set(item.id,item);
  try{
   await checkDirectory(media);
   item.file=await open(item.temp,'wx',0o600);
   item.created=true;
   item.until=Date.now()+IDLE;
   item.locked=false;
   return {id:item.id,chunkSize:CHUNK};
  }catch{await discard(item);return fail(reply,500,storageError)}
  finally{release()}
 });

 // Override the image buffer parser in this Fastify child only. Check the
 // stream length ourselves even when no Content-Length header is supplied.
 if(scoped.hasContentTypeParser(type))scoped.removeContentTypeParser(type);
 scoped.addContentTypeParser(type,(req,stream,done)=>done(null,stream));
 scoped.post('/video/chunk',{bodyLimit:CHUNK,onRequest:async(req,reply)=>{
  if(req.headers['content-type']!==type||req.headers['content-encoding'])return reject(reply,415,invalid);
 }},(req,reply)=>part(req,reply,'chunk'));
 for(const action of ['finish','cancel']){
  scoped.post('/video/'+action,control,(req,reply)=>part(req,reply,action));
 }

 async function part(req,reply,action){
  const chunk=action==='chunk';
  const params=(chunk?req.query:req.body)??{};
  const {id,index}=params;
  if(typeof id!=='string'||!uuid.test(id)||Object.keys(params).length!==(chunk?2:1)||
     (chunk&&(typeof index!=='string'||!/^[0-8]$/.test(index))))return fail(reply,400,invalid);
  const item=pending.get(id);
  if(!item)return fail(reply,404,expired);
  if(item.locked)return fail(reply,409,busy);
  if(item.until<=Date.now()){await discard(item);return fail(reply,404,expired)}
  if(action==='cancel'){await discard(item);return {ok:true}}
  if(chunk?(item.index!==Number(index)||item.bytes>=item.size):item.bytes!==item.size){
   return fail(reply,409,'视频分片顺序或数量不正确，请重新上传。');
  }
  const expected=Math.min(item.size-item.bytes,CHUNK);
  if(chunk&&req.headers['content-length']!==undefined&&req.headers['content-length']!==String(expected)){
   return fail(reply,Number(req.headers['content-length'])>expected?413:400,incomplete);
  }
  const release=acquire();
  if(!release)return fail(reply,429,busy);
  item.locked=true;
  let keep=false;
  try{
   if(!chunk){
    if((await item.file.stat()).size!==item.size)return fail(reply,400,incomplete);
    await item.file.sync();
    await item.file.close();
    item.file=null;
    return await finishVideo(media,item.temp,item.ext,item.size,item.hash,(code,error)=>fail(reply,code,error));
   }
   let received=0;
   for await(const data of req.body.iterator({destroyOnReturn:false})){
    received+=data.length;
    if(received>expected)return fail(reply,413,incomplete);
    item.hash.update(data);
    await item.file.writeFile(data);
   }
   if(received!==expected)return fail(reply,400,incomplete);
   item.bytes+=received;
   item.until=Date.now()+IDLE;
   keep=true;
   return {ok:true,index:item.index++};
  }catch{return fail(reply,500,storageError)}
  finally{
   if(keep)item.locked=false;
   else await discard(item);
   release();
  }
 }
}

export function registerVideoUpload(app,media,acquire){
 // Keep the streaming parsers private to /video and reject other types before buffering.
 app.register(async scoped=>{
  scoped.addContentTypeParser([...formats.keys()],(req,stream,done)=>done(null,stream));
  scoped.post('/video',{bodyLimit:LIMIT,onRequest:async(req,reply)=>{
   if(!formats.has(req.headers['content-type']))return reply.header('connection','close').code(415).send({error:'仅支持 MP4 或 WebM 视频。'});
  }},(req,reply)=>upload(req,reply,resolve(media),acquire));
  registerParts(scoped,resolve(media),acquire);
 });
}

export async function sendVideo(req,reply,media){
 const {name}=req.params;
 if(!/^[a-f0-9]{64}\.(mp4|webm)$/.test(name))return reply.code(404).send();
 const path=join(media,name);
 const stat=await lstat(path).catch(()=>null);
 if(!stat?.isFile()||!stat.size||stat.size>LIMIT)return reply.code(404).send();
 const {size}=stat,header=req.headers.range;
 reply.header('accept-ranges','bytes');
 let start=0,end=size-1;
 if(header!==undefined){
  const range=header.length<=128&&parseRange(size,header);
  if(!range||range.type!=='bytes'||range.code!==0||range.ranges.length!==1){
   return reply.header('content-range','bytes */'+size).code(416).send();
  }
  ({start,end}=range.ranges[0]);
  reply.code(206).header('content-range','bytes '+start+'-'+end+'/'+size);
 }
 reply.type(name.endsWith('.mp4')?'video/mp4':'video/webm').header('content-length',String(end-start+1));
 if(req.method==='HEAD')return reply.send();
 return reply.send(createReadStream(path,{start,end,flags:readFlags}));
}
