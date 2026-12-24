import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {studioClient,sendVideo} from '../admin/web/studio-client.js';

const token='a'.repeat(64),second='b'.repeat(64);
const html=readFileSync(new URL('../admin/web/index.html',import.meta.url),'utf8');
const origin='https://studio.test';
const page=html.replace('SESSION_TOKEN',second);
const json=data=>Response.json(data);
function reply(status=200,body=page,url=origin+'/',type='text/html; charset=utf-8'){
 const response=new Response(body,{status,headers:{'content-type':type}});
 return Object.defineProperty(response,'url',{value:url})
}
function network(t){
 const queue=[],calls=[];
 Object.defineProperty(globalThis,'location',{configurable:true,value:new URL(origin)});
 t.after(()=>{delete globalThis.location});
 t.mock.method(globalThis,'fetch',async(path,options)=>{
  calls.push({path,...options});
  if(!queue.length)throw Error('unexpected network request');
  return queue.shift()
 });
 return {queue,calls}
}
test('studio links open the account and a fresh login in separate tabs',()=>{
 const safe='target="_blank" rel="noopener noreferrer"';
 assert.equal(html.split('href="https://auth.example.org/account" '+safe).length,3);
 assert.ok(html.includes('href="https://studio.example.org/" '+safe));
 assert.doesNotMatch(html,/SSH|隧道/)
});
test('redirects and login gates pause the studio, a manual GET refreshes the token without replaying the save',async t=>{
 const {queue,calls}=network(t);
 for(const response of [reply(401),reply(403),reply(302),reply(307),
   {status:0,type:'opaqueredirect'},{status:200,redirected:true},reply(200,'<html>login</html>')]){
  let prompts=0;
  const client=studioClient(token,()=>prompts++);
  const original={action:'save',doc:{body:'unpublished'}};
  calls.length=0;queue.push(response,reply(),json({rev:8}));
  await assert.rejects(client.request(original),/站长账号/);
  assert.equal(prompts,1);assert.equal(client.paused,true);
  await assert.rejects(client.request(original),/站长账号/);
  assert.equal(calls.length,1);
  await client.refresh();
  assert.equal(client.paused,false);
  assert.deepEqual(calls.map(x=>[x.path,x.method]),[['/api','POST'],['/','GET']]);
  assert.equal(calls[1].headers,undefined);assert.equal(calls[1].body,undefined);
  assert.equal(calls[0].headers['X-Studio'],token);
  assert.deepEqual(await client.request(original),{rev:8});
  assert.equal(calls[2].headers['X-Studio'],second);
  for(const call of calls){
   assert.equal(call.mode,'same-origin');assert.equal(call.credentials,'same-origin');
   if(call.method==='POST')assert.equal(call.referrerPolicy,'strict-origin');
   assert.equal(call.redirect,'manual');assert.equal(call.cache,'no-store')
  }
 }
});
test('only a same-origin HTTPS studio response with exactly one valid marker resumes the session',async t=>{
 const {queue,calls}=network(t);
 const client=studioClient(token,()=>{});
 queue.push(reply(403));
 await assert.rejects(client.request({action:'list'}));
 for(const response of [reply(200,page,'https://studio.test.invalid/'),reply(200,page,'http://studio.test/'),
   reply(200,page,origin+'/login'),reply(200,page,origin+'/','text/plain'),reply(302),reply(401),
   reply(403),reply(503),reply(206),reply(200,page+page),reply(200,html),
   reply(200,html.replace('SESSION_TOKEN',second+'f')),reply(200,'<html>login</html>')]){
  queue.push(response);
  await assert.rejects(client.refresh());
  assert.equal(client.paused,true)
 }
 assert.equal(calls.filter(c=>c.method==='POST').length,1)
});
test('gateway timeouts report an unconfirmed result, ordinary image and cover uploads keep their binary format',async t=>{
 const {queue,calls}=network(t);
 const client=studioClient(token,()=>assert.fail('unexpected login'));
 for(const status of [502,503,504]){
  queue.push(reply(status));
  await assert.rejects(client.request({action:'save'}),/超时/);
  assert.equal(client.paused,false)
 }
 for(const path of ['/image','/cover']){
  const image=new Blob(['test']);
  queue.push(json({src:'test'}));
  await client.request(image,path);
  const call=calls.at(-1);
  assert.equal(call.body,image);assert.equal(call.headers['Content-Type'],'application/octet-stream');
  assert.equal(call.headers['X-Studio'],token);assert.equal(call.redirect,'manual')
 }
});

const MiB=1024**2,chunkSize=24*MiB,id='ebb19a4c-e493-4729-a7c6-9e15cc54daee';
const src='/blog/media/'+'f'.repeat(64)+'.mp4';
const file=size=>({size,slice:(start,end)=>({start,end,size:end-start})});
function upload(t,size){
 const {queue,calls}=network(t);
 const client=studioClient(token,()=>{});
 const controller=new AbortController(),progress=[];
 const run=()=>sendVideo(file(size),'video/mp4',client.request,controller.signal,percent=>progress.push(percent));
 return {run,controller,progress,queue,calls,client}
}
test('a 64 MiB video stays a single upload',async t=>{
 const {queue,calls,run}=upload(t,64*MiB);
 queue.push(json({src}));
 assert.deepEqual(await run(),{src});
 assert.equal(calls.length,1);assert.equal(calls[0].path,'/video');
 assert.equal(calls[0].headers['Content-Type'],'video/mp4')
});
for(const size of [64*MiB+1,200*MiB])test('video chunks are sequential and cover all '+size+' bytes',async t=>{
 const {queue,calls,run,progress}=upload(t,size);
 queue.push(json({id,chunkSize}));
 const total=Math.ceil(size/chunkSize);
 for(let index=0;index<total;index++)queue.push(json({ok:true,index}));
 queue.push(json({src}));
 assert.deepEqual(await run(),{src});
 assert.equal(calls.length,total+2);
 assert.equal(calls[0].path,'/video/start');
 assert.deepEqual(JSON.parse(calls[0].body),{type:'video/mp4',size});
 for(let index=0;index<total;index++){
  const {path,body,headers,redirect}=calls[index+1];
  assert.equal(headers['Content-Type'],'application/octet-stream');
  assert.equal(headers['X-Studio'],token);assert.equal(redirect,'manual');
  assert.equal(path,'/video/chunk?id='+id+'&index='+index);
  assert.equal(body.start,index*chunkSize);assert.equal(body.end,Math.min(size,(index+1)*chunkSize))
 }
 assert.equal(calls.at(-1).path,'/video/finish');assert.deepEqual(JSON.parse(calls.at(-1).body),{id});
 assert.equal(progress.at(-1),100);assert.ok(progress.some(x=>x>0&&x<100))
});
test('a video over 200 MiB is rejected before any request',async t=>{
 const {run,calls}=upload(t,200*MiB+1);
 await assert.rejects(run(),/200 MiB/);assert.deepEqual(calls,[])
});
test('a wrong chunk acknowledgement stops the stream and cancels once',async t=>{
 const {run,calls,queue}=upload(t,100*MiB);
 queue.push(json({id,chunkSize}),json({ok:true,index:1}),json({ok:true}));
 await assert.rejects(run(),/分片确认失败/);
 assert.deepEqual(calls.map(c=>c.path.split('?')[0]),['/video/start','/video/chunk','/video/cancel']);
 assert.deepEqual(JSON.parse(calls.at(-1).body),{id})
});
test('cancel aborts pending work and asks for cleanup with a fresh signal',async t=>{
 const {run,calls,queue,controller}=upload(t,100*MiB);
 const first=json({ok:true,index:0});
 first.json=async()=>{controller.abort();return {ok:true,index:0}};
 queue.push(json({id,chunkSize}),first,json({ok:true}));
 await assert.rejects(run(),{name:'AbortError'});
 assert.deepEqual(calls.map(c=>c.path.split('?')[0]),['/video/start','/video/chunk','/video/cancel']);
 assert.equal(calls.at(-1).signal.aborted,false)
});
test('a login redirect during a chunk never replays or finishes the upload',async t=>{
 const {run,calls,queue,client}=upload(t,100*MiB);
 queue.push(json({id,chunkSize}),reply(307),reply());
 await assert.rejects(run(),/站长账号/);
 assert.equal(client.paused,true);
 await client.refresh();
 assert.deepEqual(calls.map(c=>c.path.split('?')[0]),['/video/start','/video/chunk','/'])
});
