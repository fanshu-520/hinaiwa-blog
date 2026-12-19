import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {parse} from 'parse5';

const site=new URL(process.env.SITE_URL || 'https://example.org');
const read=path=>readFileSync(path,'utf8');
// The public build and the studio share the same output layout.
const fixed=['','about/','archive/'];
const pages=readdirSync('dist',{recursive:true}).map(f=>f.replaceAll('\\','/'))
  .filter(f=>/^(?:[^/]+\/)?index\.html$/.test(f)).map(f=>f.slice(0,-'index.html'.length));
for(const path of fixed)assert(pages.includes(path),'缺少 dist/'+path+'index.html');

const expected=new Set([site.href]);
function* elements(node){
  if(node.tagName)yield {node,attrs:Object.fromEntries(node.attrs.map(a=>[a.name,a.value]))};
  for(const child of node.childNodes||[])yield* elements(child);
}
function one(nodes,match,label){
  const matches=nodes.filter(({node,attrs})=>match(node.tagName,attrs));
  assert.equal(matches.length,1,label);
  return matches[0];
}
for(const path of pages){
  const file='dist/'+path+'index.html';
  const href=new URL('/blog/'+path,site).href;
  expected.add(href);
  const nodes=[...elements(parse(read(file)))];
  const head=nodes.filter(({node})=>node.parentNode?.tagName==='head');
  const canonical=one(head,(tag,a)=>tag==='link'&&a.rel==='canonical',file+' canonical');
  assert.equal(canonical.attrs.href,href,file+' canonical');
  const og=one(head,(tag,a)=>tag==='meta'&&a.property==='og:url',file+' og:url');
  assert.equal(og.attrs.content,href,file+' og:url');
  for(const {node,attrs} of nodes){
    if(node.tagName==='script')assert(attrs.src&&!node.childNodes.length,file+' 不允许内联脚本');
  }
  if(fixed.includes(path))continue;
  const article=one(nodes,(tag,a)=>tag==='article'&&'itemscope' in a&&a.itemtype==='https://schema.org/BlogPosting',file+' BlogPosting');
  const fields=[...elements(article.node)];
  const prop=name=>one(fields,(_,a)=>a.itemprop?.split(/\s+/).includes(name),file+' '+name).attrs;
  for(const name of ['headline','author','image','articleSection','description','articleBody'])prop(name);
  const page=prop('mainEntityOfPage');
  assert.equal(page.href??page.content,href,file+' mainEntityOfPage');
  const published=prop('datePublished');
  assert(published.datetime??published.content,file+' datePublished');
  const edited=prop('dateModified');
  const modified=edited.datetime??edited.content;
  assert(Number.isFinite(Date.parse(modified)),file+' dateModified');
}

// Parse the list link only. Titles may contain escaped square brackets and the
// summary may contain a URL or examples that must not count as extra entries.
const links=new Set(expected);
for(const path of ['/blog/rss.xml','/robots.txt','/sitemap.xml'])links.add(new URL(path,site).href);
for(const line of read('dist/llms.txt').split(/\r?\n/)){
  if(!line.startsWith('- ['))continue;
  const match=line.match(/^- \[(?:[^\]\\]|\\.)*\]\(([^)\s]+)\)/);
  assert(match,'llms.txt 列表链接格式错误');
  assert(links.delete(match[1]),'llms.txt 含有重复或不应公开的网址');
}
assert.equal(links.size,0,'llms.txt 缺少链接 '+[...links].join(', '));

// The generator emits only <url><loc>...</loc></url>. Reject extra elements,
// duplicate entries or different origins, while allowing any page order.
const xml=read('dist/sitemap.xml').trim().replace(/>\s+</g,'><');
const start='<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
const end='</urlset>';
assert(xml.startsWith(start)&&xml.endsWith(end),'sitemap.xml 声明或根元素错误');
const rest=xml.slice(start.length,-end.length).replace(/<url><loc>([^<>\s&]+)<\/loc><\/url>/g,(_,url)=>{
  assert(expected.delete(url),'sitemap.xml 含有重复或不应公开的网址');
  return '';
});
assert.equal(rest.length,0,'sitemap.xml 含有未识别的内容');
assert.equal(expected.size,0,'sitemap.xml 缺少页面 '+[...expected].join(', '));
console.log('Checked canonical URLs, BlogPosting, llms.txt and sitemap ('+(pages.length+1)+' URLs).');

