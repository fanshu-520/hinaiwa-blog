const sessionMessage='请在新标签页登录奶蛙站长账号，再回到这里检查登录。';
const unavailable='写作台服务暂时不可用或响应超时。请稍后核对操作结果，再决定是否重试。';
const unexpected='未能确认操作结果，请保留本页并检查网络。';
const requestOptions={mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'manual'};

function needsLogin(r){
 return r.type==='opaqueredirect'||r.redirected||r.status===401||r.status===403||(r.status>=300&&r.status<400)
}
function isGatewayError(r){
 return [502,503,504,522,524].includes(r.status)
}
function mediaType(r){
 return r.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
}
async function exchange(path,options){
 try{return await fetch(path,{...requestOptions,...options})}
 catch(error){
  if(error.name==='AbortError')throw error;
  if(error.name==='TimeoutError')throw Error(unavailable);
  throw Error(unexpected)
 }
}

// All writes stop at a login redirect, including uploads. A manual session
// check reads only the new token. It never receives or resends the old body.
export function studioClient(token,onExpired){
 let paused=false,generation=0;
 async function request(body,path='/api',signal,type){
  const current=generation;
  function expire(){
   if(current===generation){paused=true;onExpired()}
   throw Error(sessionMessage)
  }
  if(paused||!/^[0-9a-f]{64}$/.test(token))expire();
  const binary=type||path==='/image'||path==='/cover';
  // Avoid Origin: null on WebKit without disclosing a path or allowing cross-origin requests.
  const r=await exchange(path,{method:'POST',referrerPolicy:'strict-origin',signal,body:binary?body:JSON.stringify(body),
   headers:{'Content-Type':type||(binary?'application/octet-stream':'application/json'),'X-Studio':token}});
  if(isGatewayError(r))throw Error(unavailable);
  if(needsLogin(r)||(r.ok&&mediaType(r)==='text/html'))expire();
  if(mediaType(r)!=='application/json')throw Error(unexpected);
  let data;
  try{data=await r.json()}catch{throw Error(unexpected)}
  if(!r.ok)throw Error(typeof data?.error==='string'?data.error:unexpected);
  if(!data||typeof data!=='object')throw Error(unexpected);
  return data
 }
 async function refresh(){
  const r=await exchange('/',{method:'GET',signal:AbortSignal.timeout(15000)});
  if(isGatewayError(r))throw Error(unavailable);
  if(needsLogin(r))throw Error(sessionMessage);
  if(r.status!==200||location.protocol!=='https:'||r.url!==location.origin+'/'||mediaType(r)!=='text/html'){
   throw Error('无法确认写作台身份，请保留本页并稍后再试。')
  }
  // Match the exact marker from index.html without loading resources from
  // an unexpected HTML response (e.g. an intermediary's login page).
  const markers=[...(await r.text()).matchAll(/<meta name="studio" content="([a-f0-9]{64})">/g)];
  if(markers.length!==1)throw Error(sessionMessage);
  token=markers[0][1];generation++;paused=false
 }
 return {get paused(){return paused},request,refresh}
}

const MiB=1024**2;
const chunkSize=24*MiB;
export async function sendVideo(file,type,request,signal,progress){
 if(!['video/mp4','video/webm'].includes(type)||!file.size||file.size>200*MiB){
  throw Error('请选择不超过 200 MiB 的非空 MP4 或 WebM 文件。')
 }
 signal.throwIfAborted();
 if(file.size<=64*MiB){
  progress(null,'正在上传并校验视频…');
  return request(file,'/video',signal,type)
 }
 progress(0,'正在准备分片上传…');
 const {id,chunkSize:size}=await request({type,size:file.size},'/video/start',signal);
 if(typeof id!=='string'||!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id))throw Error('未能开始视频上传。');
 try{
  if(size!==chunkSize)throw Error('分片大小不匹配，已停止上传。');
  const count=Math.ceil(file.size/size);
  for(let index=0;index<count;index++){
   signal.throwIfAborted();
   const start=index*size,end=Math.min(file.size,start+size);
   progress(Math.floor(100*start/file.size),'正在上传第 '+(index+1)+' / '+count+' 片');
   const ack=await request(file.slice(start,end),'/video/chunk?id='+id+'&index='+index,signal,'application/octet-stream');
   if(ack.ok!==true||ack.index!==index)throw Error('分片确认失败，已停止上传。')
  }
  signal.throwIfAborted();
  progress(100,'正在校验视频…');
  return await request({id},'/video/finish',signal)
 }catch(error){
  // Do not reuse the cancelled signal. Unreachable uploads expire server-side.
  await request({id},'/video/cancel',AbortSignal.timeout(4000)).catch(()=>{});
  throw error
 }
}
