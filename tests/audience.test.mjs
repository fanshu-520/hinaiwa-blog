import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const js=readFileSync(new URL('../public/ui.js', import.meta.url),'utf8');
const source=js.match(/^function showReads\([\s\S]*?^}/m)[0];
const flush=()=>new Promise(r=>setImmediate(r));
test('foreground visits, compact heartbeats and plays stay separate from reading and ranking',async()=>{
 const events={},requests=[],stats={},label={},split={},panel={hidden:true};
 const node={dataset:{detail:'yes',reads:'one'},querySelector:s=>s==='small'?split:label,setAttribute(){}};
 let timer,pulse,rank;
 const listen=(name,cb)=>{events[name]=cb};
 const document={visibilityState:'hidden',addEventListener:listen};
 const context={document,AbortSignal,addEventListener:listen,
  showSite:s=>{Object.assign(stats,s);panel.hidden=false},
  orderRelated:r=>{rank=r},el:()=>panel,
  window:{setInterval:(cb,ms)=>{assert.ok(ms<120000);pulse=cb},setTimeout:(cb,ms)=>{assert.equal(ms,5000);timer=cb}},
  clearInterval:()=>{pulse=null},clearTimeout:()=>{timer=null},
  fetch:async(path,opts)=>{
   assert.equal(path,'/blog/reads');
   const mode=opts.headers['X-Naiwa-Stats'],article=opts.headers['X-Naiwa-Article'];
   requests.push([mode,article]);
   return {ok:true,json:async()=>mode==='pulse'?{online:3}:{site:{online:1},plays:{one:80},reads:{one:article?8:7}}}
  }};
 runInNewContext(source,context);
 context.showReads([node]);
 assert.equal(requests.length,0);
 document.visibilityState='visible';events.visibilitychange();
 await flush();
 assert.equal(rank.one,7);
 assert.equal(label.textContent,'阅读与播放 87');
 assert.match(split.textContent,/博客 7 · 抖音 80/);
 assert.equal(stats.online,1);
 document.visibilityState='hidden';events.visibilitychange();
 assert.equal(timer,null);assert.equal(pulse,null);
 document.visibilityState='visible';events.visibilitychange();
 await flush();timer();await flush();pulse();await flush();
 assert.equal(stats.online,3);assert.equal(label.textContent,'阅读与播放 88');
 assert.deepEqual(requests,[['visit',undefined],['visit',undefined],['visit','one'],['pulse',undefined]]);
 events.pagehide();assert.equal(pulse,null)
});

test('blog and studio explain the daily IP rule and the historical baseline',()=>{
 const studio=readFileSync(new URL('../admin/web/app.js', import.meta.url),'utf8');
 for(const code of [js,studio]){
  const total={dataset:{stat:'total'}},detail={},badge={};
  const panel={hidden:true,querySelectorAll:()=>[total],querySelector:s=>s==='[data-estimated]'?badge:detail};
  const context={document:{querySelector:()=>panel}};
  runInNewContext(code.match(/^function showSite\([\s\S]*?^}/m)[0],context);
  context.showSite({online:2,today:1,measured:5,total:19,estimate:14,initialReads:6,initialPlays:15,start:'2026-01-01'});
  assert.equal(panel.hidden,false);
  assert.equal(total.textContent,'约 19');
  assert.equal(badge.hidden,false);
  assert.match(detail.textContent,/抖音播放 15 ÷ 2（四舍五入）\+ 博客阅读 6/);
  assert.match(detail.textContent,/按香港时间，同一 IP 每天全站只计一次/);
 }
});
