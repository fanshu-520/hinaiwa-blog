import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const js=readFileSync(new URL('../public/ui.js', import.meta.url),'utf8');
const source=js.match(/^function showReads\([\s\S]*?^}/m)[0];
const featuredSource=js.slice(js.indexOf('function homeMetric('),js.indexOf('function showSite('));
const {rankHome}=runInNewContext(featuredSource+'\n({rankHome})');
const post=(slug,category='旅行',date='2026-12-20',ai=false)=>({slug,category,date,ai});
const hkMidnight=Date.parse('2026-12-19T16:00:00Z');
const rank=(posts,reads,plays={})=>[...rankHome(posts,reads,plays,hkMidnight)];

test('home separates read and play scales, ignores non-posts and invalid or absent engagement',()=>{
 const posts=[post('read'),post('mixed','技术'),post('video','生活'),post('empty')];
 const reads={read:100,mixed:25,empty:0};
 assert.deepEqual(rank(posts,reads),['read','mixed']);
 const plays={mixed:10_000,video:1_000_000};
 assert.deepEqual(rank(posts,reads,plays),['mixed','read','video']);
 assert.deepEqual(rank(posts,{...reads,unpublished:1e15},plays),['mixed','read','video']);
 assert.deepEqual(rank(posts,{},plays),['video','mixed']);
 assert.deepEqual(rank(posts,{read:-3,mixed:1.5,video:'5',empty:0},{read:NaN,video:Infinity}),[]);
});

test('home favours timely and varied choices, keeps stable ties and caps AI at one',()=>{
 const featured=[post('hot'),post('other'),post('new','生活'),post('older','生活','2026-09-21')];
 const totals={hot:100,other:92,new:80,older:80};
 assert.deepEqual(rank(featured,totals),['hot','new','other']);
 assert.deepEqual(rank(featured.reverse(),totals),['hot','new','other']);
 const ai=slug=>post(slug,'技术','2026-12-20',true);
 assert.deepEqual(rank([ai('b'),ai('a'),post('c'),post('c')],{a:10,b:10,c:2}),['a','c']);
 assert.deepEqual(rank([post('x','生活','2026-02-30'),post('y','生活','2026-12-01')],{x:2,y:2}),['y','x']);
});

function homeFixture(){
 class Node {
  children=[];
  append(...children){this.children.push(...children)}
  replaceChildren(...items){this.children=items}
 }
 const section=new Node(),list=new Node();
 section.busy=true;
 section.hidden=false;
 section.loading=false;
 section.setAttribute=name=>{if(name==='data-loading')section.loading=true};
 list.append('loading','loading','loading');
 section.removeAttribute=name=>{
  if(name==='aria-busy')section.busy=false;
  if(name==='data-loading')section.loading=false;
 };
 section.matches=()=>false;
 section.querySelector=()=>list;
 const cards=['one','two','absent'].map(slug=>({
  dataset:{group:'技术'}, href:'/blog/'+slug+'/', getAttribute(){return this.href},
  querySelector(selector){
   if(selector==='[data-reads]')return {dataset:{reads:slug}};
   if(selector==='.meta time')return {dateTime:'2026-12-19'};
   if(selector==='h3')return {textContent:slug};
   return null;
  }
 }));
 const document={querySelector:q=>q==='.featured'||(section.busy&&q==='.featured[aria-busy="true"]')?section:null,
  querySelectorAll:()=>cards,createElement:()=>new Node()};
 return {section,list,document};
}
test('home reuses article links, keeps separate snapshot labels and hides unavailable counters',()=>{
 const {section,list,document}=homeFixture();
 const show=runInNewContext(featuredSource+'\nshowFeatured',{document});
 show({one:21,two:4},{plays:{one:4321},rounded:['one'],asOf:'2026-12-01',asOfByPost:{one:'2026-12-18'}});
 assert.equal(section.hidden,false);
 assert.equal(section.busy,false);
 assert.deepEqual(list.children.map(a=>a.href),['/blog/one/','/blog/two/']);
 const [first,second]=list.children.map(a=>a.children[0].children.at(-1));
 assert.deepEqual(first.children.map(n=>n.textContent),['阅读 21','抖音播放 约 4,321']);
 assert.equal(first.title,'抖音数据截至 2026-12-18');
 assert.deepEqual(second.children.map(n=>n.textContent),['阅读 4']);
 section.matches=q=>q===':focus-within';
 const focused=list.children[0];
 show({two:7},{});
 assert.equal(list.children[0],focused);
 section.matches=()=>false;
 show({},{});assert.equal(section.hidden,true);assert.equal(list.children.length,0);
});
const flush=()=>new Promise(r=>setImmediate(r));
test('theme alone cannot reveal placeholders before the first visible stats request',async()=>{
 const css=readFileSync(new URL('../src/style.css', import.meta.url),'utf8');
 const page=readFileSync(new URL('../src/pages/index.astro', import.meta.url),'utf8');
 assert.match(css,/\.featured\[aria-busy=true\]:not\(\[data-loading\]\)\s*\{\s*display:none/);
 assert.doesNotMatch(page,/<section[^>]*\bfeatured\b[^>]*data-loading/);
 const {document,section}=homeFixture(),events={};
 const listen=(name,cb)=>{events[name]=cb};
 Object.assign(document,{visibilityState:'hidden',addEventListener:listen});
 const context={document,AbortSignal,addEventListener:listen,showSite(){},
  window:{setInterval(){}},clearInterval(){},clearTimeout(){},
  fetch:async()=>({ok:true,json:async()=>({reads:{one:14}})})};
 runInNewContext(featuredSource+'\n'+source,context);
 context.showReads([]);
 assert.equal(section.loading,false);
 document.visibilityState='visible';
 events.visibilitychange();
 assert.equal(section.loading,true);
 await flush();
 assert.equal(section.loading,false);
 assert.equal(section.busy,false);
 assert.equal(section.hidden,false);
});
test('initial error or empty home stats settle once, later visits recover without reloading placeholders',async()=>{
 for(const initial of [null,{reads:{one:0},plays:{two:0}},new Error('offline')]){
  const {section,list,document}=homeFixture(),events={},panel={hidden:true};
  const listen=(key,fn)=>{events[key]=fn};
  Object.assign(document,{visibilityState:'visible',addEventListener:listen});
  let response=initial;
  const context={document,AbortSignal,addEventListener:listen,el:()=>panel,
   showSite(){panel.hidden=false},window:{setInterval(){}},clearInterval(){},clearTimeout(){},
   fetch:async()=>{
    if(response instanceof Error)throw response;
    return {ok:true,json:async()=>response};
   }};
  runInNewContext(featuredSource+'\n'+source,context);
  context.showReads([]);
  assert.equal(section.loading,true);assert.equal(section.busy,true);assert.equal(list.children.length,3);
  await flush();
  assert.equal(section.loading,false);
  assert.equal(section.hidden,true);assert.equal(section.busy,false);
  assert.equal(list.children.length,0);
  response={reads:{one:22}};events.visibilitychange();
  assert.equal(section.hidden,true);assert.equal(section.busy,false);
  await flush();
  assert.equal(section.hidden,false);assert.equal(section.busy,false);
  const link=list.children[0];
  assert.equal(link.href,'/blog/one/');
  response=new Error('offline');events.visibilitychange();await flush();
  assert.equal(section.hidden,false);assert.equal(list.children[0],link);
 }
});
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

function ownerFixture() {
  const events = {}, requests = [], link = {};
  const state = {hint: null, events, requests, link, response: {status: 200, json: async () => ({role:'owner'})}};
  const listen = (event, callback) => { events[event] = callback; };
  const document = {visibilityState:'visible', addEventListener:listen};
  state.document = document;
  const localStorage = {getItem(key) {
    if (state.blocked) throw Error('storage blocked');
    return key === 'naiwa.owner.hint' ? state.hint : null;
  }};
  const fetch = async (path, options) => {
    requests.push({path, ...options});
    if (state.response instanceof Error) throw state.response;
    return state.response;
  };
  const setup = runInNewContext(js.match(/^function setupOwnerLink\([\s\S]*?^}/m)[0] + '\nsetupOwnerLink',
    {document, window:{addEventListener:listen}, localStorage, fetch, AbortSignal});
  setup(link);
  return state;
}
const publicLink = {href:'/account/', textContent:'站长登录'};
const ownerHome = {href:'/account/owner/', textContent:'站长中心'};

test('the shared footer works without storage and ordinary visits make no session request', async () => {
  const template = readFileSync(new URL('../src/Layout.astro',import.meta.url),'utf8');
  assert.match(template, /<footer\b[\s\S]*?<a data-owner-link href="\/account\/">站长登录<\/a>/);
  const s = ownerFixture();
  await s.events.pageshow();
  s.hint = 'true';
  await s.events.visibilitychange();
  s.hint = '1';
  s.blocked = true;
  await s.events.pageshow();
  assert.equal(s.requests.length,0);
  assert.deepEqual(s.link,publicLink);
});

test('only a fresh owner response changes the link, with no caching or redirects', async () => {
  const s = ownerFixture();
  s.hint = '1';
  await s.events.pageshow();
  assert.deepEqual(s.link,ownerHome);
  const {signal,...request} = s.requests[0];
  assert.deepEqual(request,{path:'/account/owner/session',method:'GET',mode:'same-origin',
    credentials:'same-origin',cache:'no-store',redirect:'manual'});
  s.document.visibilityState = 'hidden';
  await s.events.visibilitychange();
  assert.deepEqual(s.link,publicLink);
  assert.equal(s.requests.length,1);
  s.document.visibilityState = 'visible';
  await s.events.visibilitychange();
  assert.deepEqual(s.link,ownerHome);
  assert.equal(s.requests.length,2);
  s.events.storage({key:'naiwa.owner.hint',newValue:null});
  assert.deepEqual(s.link,publicLink);
  for (s.response of [{status:302}, {status:401}, {status:200,json:async()=>({role:'reader'})},
    {status:200,json:async()=>{throw SyntaxError()}}, new Error('offline')]) {
    await s.events.pageshow();
    assert.deepEqual(s.link,publicLink);
  }
});

test('a late owner response cannot undo sign-out or survive page restore', async () => {
  const s = ownerFixture();
  s.hint = '1';
  let resolve;
  s.response = new Promise(done => { resolve = done; });
  const previous = s.events.pageshow();
  s.events.pagehide();
  s.response = {status:401};
  await s.events.pageshow();
  resolve({status:200,json:async()=>({role:'owner'})});
  await previous;
  assert.deepEqual(s.link,publicLink);
});
