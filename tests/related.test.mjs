import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {recommend} from '../src/related.mjs';

function post(slug,title,summary='',body='',extra={}) {
  return {slug,title,summary,html:'<p>'+body+'</p>',date:'2025-01-01',category:'笔记',...extra};
}
const order=(data,slug)=>recommend(data).get(slug).map(m=>m.item.slug);

test('scores topics across title, summary and article, omits drafts and self',()=>{
  const data=[
    post('a','春日的植物园','温室里寻找兰花','兰花的花期和蝴蝶兰的养护'),
    post('b','从花盆开始','蝴蝶兰的花期','温室的兰花养护'),
    post('c','大桥通车','城市道路','高速公路施工'),
    post('d','春日的植物园','温室里寻找兰花','兰花',{draft:true}),
  ];
  assert.equal(order(data,'a')[0],'b');
  assert.ok(!recommend(data).has('d'));
  assert.deepEqual(order([data[0]],'a'),[]);
  assert.ok(!order(data,'a').includes('a'));
  assert.ok(!order(data,'a').includes('d'));
  assert.equal(order(data.reverse(),'a')[0],'b');
});

test('shared body terms can connect articles across categories without shared titles',()=>{
  const data=[
    post('a','晚风','', '芦苇 水鸟 湿地 红树林 滩涂'),
    post('b','清晨','', '芦苇 湿地 滩涂 红树林 水鸟',{category:'自然'}),
    post('c','日常','', '烧水 泡茶'),
  ];
  assert.equal(order(data,'a')[0],'b');
  assert.equal(order(data.filter(p=>p.slug!=='b'),'a')[0],'c');
});

test('the closest available sequel leads even with different descriptions',()=>{
  for(const [x,y,z] of [['航线 Part 1','航线 Part 2','航线 Part 3'],
                        ['海上日记（上）','海上日记（中）','海上日记（下）'],
                        ['山林 第1章','山林 第2章','山林 第3章']]){
    const data=[post('a',x,'星光'),post('c',z,'星光'),post('b',y,'椰林'),post('d','别处 Part 2','星光')];
    const first=recommend(data).get('a')[0];
    assert.equal(first.item.slug,'b');
    assert.equal(first.reason,'系列续篇');
  }
});

test('article markup, code snippets and link destinations do not act as keywords',()=>{
  const data=[post('a','衣柜','', '棉麻 编织 纺织品'),post('b','水杯','', '瓷器'),post('c','黄昏','', '山景')];
  const plain=recommend(data).get('a').map(m=>[m.item.slug,m.score]);
  data[1].html+='<pre><code>棉麻 编织 纺织品</code></pre><a href="/棉麻/编织/纺织品"></a>';
  assert.deepEqual(recommend(data).get('a').map(m=>[m.item.slug,m.score]),plain);
});

test('a bounded pool, no duplicates, stable order before the read request',()=>{
  const data=Array.from({length:14},(_,i)=>post('p'+i,'风筝艺术','手工风筝制作','纸鸢和竹条'));
  const list=order(data,'p0');
  assert.equal(list.length,6);
  assert.equal(new Set(list).size,6);
  assert.deepEqual(list,order(data.reverse(),'p0'));
});

test('popular items only receive a capped boost, invalid totals have no effect',()=>{
  const js=readFileSync(new URL('../public/ui.js',import.meta.url),'utf8');
  const code=js.match(/^function readingScore\([\s\S]*?^}/m)?.[0];
  assert.ok(code);
  const score=runInNewContext(code+'\nreadingScore');
  for(const n of [-2,0,NaN,Infinity,'9',null,undefined])assert.equal(score(1,n),1);
  assert.ok(score(.99,100)>score(1,0));
  assert.equal(score(1,100000),score(1,100));
  assert.ok(score(.8,100000)<score(1,0));
});
