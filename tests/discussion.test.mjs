import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const read = file => readFileSync(new URL(file,import.meta.url),'utf8');
const names = JSON.parse(read('../src/nicknames.json'));
const [,entry,...duplicates] = read('../public/ui.js').split('/* naiwa:video-ui */');
assert.ok(entry && !duplicates.length, 'Run npm run prepare-ui to build one shared reader entry');
const fields = [...read('../src/Discussion.astro').matchAll(/\bdata-([a-z-]+)\b/g)].map(m=>m[1]);
const settle = () => new Promise(resolve=>setImmediate(resolve));

function fixture(page, stored = new Map(), mineQueue = []) {
  class Node {
    children = [];
    value = '';
    clientWidth = 600;
    reportValidity() { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(this.value); }
    get childElementCount() { return this.children.length; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(key, value) { this[key] = value; }
    set innerHTML(_) { throw Error('Expected textContent only'); }
  }
  const nodes = Object.fromEntries(fields.map(name=>[name,new Node()]));
  nodes.signature.parentElement = new Node();
  const root = {dataset:{discussion:'note'},querySelector:q=>nodes[q.slice(6,-1)]};
  const document = {
    createElement:()=>new Node(), addEventListener(){}, querySelector:()=>root,
    documentElement:{dataset:{theme:'light'}}, head:new Node()
  };
  const window = {location:{origin:'https://example.org'}};
  const calls = [], mineCalls = [], queue = [page];
  const fetch = async (url,options) => {
    const body = options.body && JSON.parse(options.body);
    const mine = body?.action === 'mine';
    (mine ? mineCalls : calls).push({url,headers:options.headers,body});
    const next = mine ? (mineQueue.shift() ?? {pending:[],more:false}) : queue.shift();
    return {ok:typeof next==='object' && !next?.httpStatus,status:next?.httpStatus??next,json:async()=>next};
  };
  const localStorage = {getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)};
  runInNewContext(entry,{document,window,fetch,localStorage,crypto,TextEncoder,URLSearchParams,AbortSignal,setTimeout,clearTimeout});
  return {nodes,calls,mineCalls,queue,document,window};
}

const comment = {name:'n***@e***.org',avatar:4,body:'<a>只显示纯文本</a>\n下一行',id:8,created:'2026-01-01T12:00:00Z'};
const page = {likes:2,comments:[comment],mode:'manual',more:true,siteKey:null};

test('a pending comment is private, reappears in the same browser and vanishes after moderation',async()=>{
  const stored = new Map(), own = {...comment,discriminator:'001275'};
  const empty = {...page,comments:[],more:false};
  const f = fixture(empty,stored,[{pending:[own],more:false}]);
  await settle();
  const n = f.nodes;
  assert.equal(f.mineCalls.length,0);
  n.email.value='reader@qq.com';
  n.body.value=own.body;
  n.body.oninput();
  f.queue.push({status:'pending'});
  await n.submit.onclick();
  assert.equal(n.comments.childElementCount,0);
  assert.equal(n['pending-list'].childElementCount,1);
  const fields = n['pending-list'].children[0].children;
  assert.equal(fields.at(-1).textContent,'待审核');
  assert.equal(fields.at(-2).textContent,own.body);
  assert.equal(n['list-message'].textContent,'');
  assert.equal(f.mineCalls[0].url,'/blog/discussion');
  assert.deepEqual(f.mineCalls[0].body,{slug:'note',action:'mine',identity:f.calls[1].body.identity});
  assert.deepEqual([...stored.values()],[f.calls[1].body.identity]);
  const reload=fixture(empty,stored,[{pending:[own],more:false}]);
  const another=fixture(empty);
  const approved=fixture(page,stored);
  const hidden=fixture(empty,stored);
  await settle();
  assert.equal(reload.nodes['pending-list'].childElementCount,1);
  assert.equal(another.mineCalls.length,0);
  assert.ok(another.nodes.mine.hidden);
  assert.equal(approved.nodes.comments.childElementCount,1);
  assert.ok(approved.nodes.mine.hidden && hidden.nodes.mine.hidden);
});

test('private pagination retries at the same cursor and never mixes with public results',async()=>{
  const stored=new Map([['naiwa:comment-identity','c'.repeat(32)]]);
  const f=fixture({...page,commentsEnabled:false},stored,[
    {pending:[{...comment,id:13}],more:true},503,{pending:[{...comment,id:10}],more:false}
  ]);
  await settle();
  const n=f.nodes;
  assert.ok(n.editor.hidden && !n.mine.hidden);
  await n['mine-more'].onclick();
  assert.match(n['mine-message'].textContent,/暂时/);
  await n['mine-more'].onclick();
  assert.equal(f.mineCalls[2].body.before,13);
  assert.equal(n['pending-list'].childElementCount,2);
  assert.equal(n.comments.childElementCount,1);
  assert.ok(n['mine-more'].hidden);
});

test('only email domains returned by the server are accepted, ignoring case',async()=>{
  const {nodes:n,calls,queue}=fixture({...page,allowedDomains:['qq.com','gmail.com']});
  await settle();
  assert.match(n.domains.textContent,/qq\.com/);
  n.body.value='文字';
  n.body.oninput();
  for(const invalid of ['name@notqq.com','x@qq.com.other.net','x@sub.gmail.com','x@ｑｑ.com','x+123@gmail.com','x+123@qq.com','x@163.com']){
    n.email.value=invalid;
    await n.submit.onclick();
    assert.equal(calls.length,1);
    assert.match(n.message.textContent,/后缀/);
  }
  n.email.value='reader@QQ.COM';
  queue.push({status:'pending'});
  await n.submit.onclick();
  assert.equal(calls.length,2);
});

test('closed articles retain likes and existing comments without loading verification',async()=>{
  const {nodes:n,queue,document,calls}=fixture({...page,commentsEnabled:false,siteKey:'unused'});
  await settle();
  assert.ok(n.editor.hidden && n.submit.disabled && !n.closed.hidden);
  assert.equal(n.comments.childElementCount,1);
  await n.body.onfocus();
  assert.equal(document.head.childElementCount,0);
  queue.push({likes:3,liked:true});
  await n.like.onclick();
  assert.equal(calls[1].body.action,'like');
  assert.equal(n.like['aria-pressed'],'true');
});

test('closing an article while typing blocks resubmission and preserves unsent text',async()=>{
  const {nodes:n,queue,calls}=fixture({...page,commentsEnabled:true});
  await settle();
  n.email.value='reader@example.org';
  n.body.value='还没有提交的文字';
  n.body.oninput();
  queue.push(409);
  await n.submit.onclick();
  assert.ok(n.submit.disabled && !n.editor.hidden && !n.closed.hidden);
  assert.ok(n.body.readOnly);
  assert.equal(n.body.value,'还没有提交的文字');
  await n.submit.onclick();
  assert.equal(calls.length,2);
});

test('anonymous reads, pagination retry, and a browser-scoped reversible like',async()=>{
  const stored = new Map();
  const {nodes:n,calls,queue} = fixture(page,stored);
  await settle();
  assert.equal(stored.size,0);
  assert.equal(n.comments.children[0]['data-avatar'],'4');
  assert.equal(n.comments.children[0].children[0].textContent,comment.name);
  assert.equal(n.comments.children[0].children[2].textContent,comment.body);
  queue.push(503,{...page,comments:[{...comment,id:3,avatar:15,name:'private@example.org'}],more:false});
  await n.more.onclick();
  assert.equal(n.comments.childElementCount,1);
  await n.more.onclick();
  assert.equal(calls[1].url,'/blog/discussion?slug=note&before=8');
  assert.equal(calls[2].url,calls[1].url);
  assert.equal(n.comments.childElementCount,2);
  assert.equal(n.comments.children[1]['data-avatar'],'0');
  assert.equal(n.comments.children[1].children[0].textContent,'匿名');
  assert.ok(n.more.hidden);
  queue.push({likes:3,liked:true});
  await n.like.onclick();
  const id = calls[3].body.client;
  assert.match(id,/^[a-f0-9]{32}$/);
  const again = fixture({...page,likes:3,liked:true},stored);
  await settle();
  assert.equal(again.calls[0].headers['X-Visitor'],id);
  assert.equal(again.nodes.like['aria-pressed'],'true');
  again.queue.push({likes:2,liked:false});
  await again.nodes.like.onclick();
  assert.deepEqual(again.calls[1].body,{slug:'note',action:'like',client:id,liked:false});
  assert.equal(again.nodes.like['aria-pressed'],'false');
});

test('Turnstile waits for comment intent, retries on expiry and resets after every submission', async()=>{
  const {nodes:n,document,window,queue,calls} = fixture({...page,siteKey:'test-key'});
  await settle();
  assert.equal(document.head.childElementCount,0);
  n.email.value = 'naiwa@example.org';
  n.body.value = '留言';
  n.body.oninput();
  assert.ok(n.submit.disabled);
  const loading = n.body.onfocus();
  const script = document.head.children[0];
  assert.equal(script.src,'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
  let options, resets = 0;
  window.turnstile = {
    render(el,opt) { options=opt; return 'widget'; },
    reset(id) { assert.equal(id,'widget'); resets++; }
  };
  script.onload();
  await loading;
  assert.equal(options.action,'comment');
  assert.equal(options.cData,'article_note');
  options.callback('first');
  options['expired-callback']();
  assert.ok(n.submit.disabled && !n['verify-retry'].hidden);
  await n['verify-retry'].onclick();
  queue.push(403,{status:'pending'});
  options.callback('second');
  await n.submit.onclick();
  assert.equal(n.body.value,'留言');
  assert.equal(n.email.value,'naiwa@example.org');
  assert.ok(n.submit.disabled);
  options.callback('third');
  await n.submit.onclick();
  assert.equal(resets,3);
  assert.equal(calls[2].body.token,'third');
  assert.equal(calls[2].body.email,'naiwa@example.org');
  assert.equal(n.email.value,'');
  assert.equal(n.body.value,'');
  assert.match(n.message.textContent,/审核/);
  assert.equal(n.comments.childElementCount,1);
});

test('approved comments refresh the list without loading third-party code when verification is off', async()=>{
  const stored = new Map();
  const {nodes:n,document,queue,calls} = fixture({...page,mode:'auto'},stored);
  await settle();
  await n.body.onfocus();
  n.body.value='公开留言';
  n.body.oninput();
  for (const invalid of ['','broken','wrong@host']) {
    n.email.value = invalid;
    await n.submit.onclick();
    assert.equal(calls.length,1);
    assert.match(n.message.textContent,/有效的邮箱/);
  }
  assert.equal(stored.size,0);
  n.email.value = 'naiwa@example.org';
  queue.push({status:'approved'},{...page,mode:'auto',comments:[{...comment,id:9,body:n.body.value},comment]});
  await n.submit.onclick();
  assert.equal(document.head.childElementCount,0);
  assert.equal(stored.size,1);
  assert.match(calls[1].body.identity,/^[a-f0-9]{32}$/);
  assert.deepEqual([...stored.values()],[calls[1].body.identity]);
  assert.equal(n.nickname,undefined);
  assert.equal(calls[1].body.email,'naiwa@example.org');
  assert.ok(!('name' in calls[1].body));
  assert.ok(!('nicknameId' in calls[1].body));
  assert.equal(calls[2].url,calls[0].url);
  assert.equal(n.comments.children[0].children[2].textContent,'公开留言');
});

test('the optional alias comes from the approved list and stays selected on retry', async()=>{
  assert.equal(names.length,100);
  assert.equal(new Set(names).size,100);
  assert.ok(names.every(name=>typeof name==='string' && name.trim() && !name.includes('@')));
  const {nodes:n,calls,queue} = fixture({...page,mode:'auto'});
  await settle();
  n.body.value='留言';
  n.body.oninput();
  n.random.onclick();
  for (let i=0;i<30;i++) {
    const old=n.chosen.textContent;
    assert.ok(names.includes(old));
    n.shuffle.onclick();
    assert.notEqual(n.chosen.textContent,old);
  }
  const name=n.chosen.textContent;
  await n.submit.onclick();
  assert.equal(calls.length,1,'A random name still requires an email address');
  n.email.value='naiwa@example.org';
  queue.push(503,{status:'approved'},{...page,comments:[{...comment,name}]},{status:'pending'});
  await n.submit.onclick();
  assert.equal(calls[1].body.nicknameId,names.indexOf(name));
  assert.equal(n.chosen.textContent,name);
  await n.submit.onclick();
  assert.equal(calls[2].body.nicknameId,names.indexOf(name));
  assert.equal(n.comments.children[0].children[0].textContent,name);
  assert.ok(n.signature.hidden);
  n.random.onclick();
  n.masked.onclick();
  assert.ok(n.signature.hidden);
  n.email.value='another@example.org';
  n.body.value='第二条';
  n.body.oninput();
  await n.submit.onclick();
  assert.ok(!('nicknameId' in calls[4].body));
});

test('comment IDs survive a reload and email changes without being sent on reads or likes',async()=>{
  const stored = new Map();
  const first = fixture(page,stored);
  await settle();
  first.nodes.email.value = 'reader@example.org';
  first.nodes.body.value = '留言';
  first.nodes.body.oninput();
  first.queue.push({status:'pending'});
  await first.nodes.submit.onclick();
  const identity = first.calls[1].body.identity;
  const fingerprint = first.calls[1].body.fingerprint;
  assert.match(fingerprint,/^[0-9a-f]{64}$/);
  const {nodes:n,calls,queue} = fixture(page,stored);
  await settle();
  assert.ok(!JSON.stringify(calls[0]).includes(identity));
  queue.push({likes:3,liked:true},{status:'pending'});
  await n.like.onclick();
  assert.notEqual(calls[1].body.client,identity);
  assert.ok(!('identity' in calls[1].body));
  assert.ok(!('fingerprint' in calls[1].body));
  n.email.value='other@example.org';
  n.body.value='换邮箱';
  n.body.oninput();
  n.random.onclick();
  await n.submit.onclick();
  assert.equal(calls[2].body.identity,identity);
  assert.equal(calls[2].body.fingerprint,fingerprint);
  assert.match(n.signature.parentElement.children[0].textContent,/编号由系统自动分配/);
});

test('daily limit preserves the message and tells the reader when the quota resets', async()=>{
  const {nodes:n,queue}=fixture(page);
  await settle();
  n.email.value='reader@qq.com';
  n.body.value='保留文字';
  n.body.oninput();
  queue.push({httpStatus:429,code:'daily_limit'});
  await n.submit.onclick();
  assert.equal(n.body.value,'保留文字');
  assert.match(n.message.textContent,/北京时间零点/);
});

test('discriminators preserve zeroes, and only valid server-assigned numbers are displayed',async()=>{
  const numbers=['004271','10345789',undefined,'12345','<img>',123456];
  const {nodes:n} = fixture({...page,comments:numbers.map(discriminator=>({...comment,discriminator}))});
  await settle();
  for (const [i,row] of n.comments.children.entries()) {
    assert.equal(row.children[0].textContent,comment.name);
    if (i<2) {
      assert.equal(row.children[1].className,'comment-number');
      assert.equal(row.children[1].textContent,'#'+numbers[i]);
    } else assert.equal(row.childElementCount,3);
  }
});
