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
const textOf=node=>node.value??(node.childNodes??[]).map(textOf).join('');
for(const path of pages){
  const file='dist/'+path+'index.html';
  const href=new URL('/blog/'+path,site).href;
  expected.add(href);
  const nodes=[...elements(parse(read(file)))];
  const head=nodes.filter(({node})=>node.parentNode?.tagName==='head');
  const siteName=one(head,(tag,a)=>tag==='meta'&&a.property==='og:site_name',file+' og:site_name');
  assert.equal(siteName.attrs.content,'奶蛙的博客',file+' 站名');
  const rss=one(head,(tag,a)=>tag==='link'&&a.type==='application/rss+xml',file+' RSS');
  assert.equal(rss.attrs.title,'奶蛙的博客',file+' RSS 标题');
  // Posts can mention the old name in their own titles, summaries or text.
  if(fixed.includes(path)){
    const title=one(head,tag=>tag==='title',file+' 标题');
    const heading=one(nodes,tag=>tag==='h1',file+' 主标题');
    for(const {node} of [title,heading])assert.doesNotMatch(textOf(node),/奶娃/,file+' 旧站名');
    for(const {attrs} of head){
      if(path===''&&attrs.name==='description')continue;
      assert.doesNotMatch(attrs.content??'',/奶娃/,file+' 旧称只用于首页搜索摘要与别名');
    }
  }
  if(path===''){
    const desc=one(head,(tag,a)=>tag==='meta'&&a.name==='description',file+' 搜索摘要');
    assert.match(desc.attrs.content,/奶蛙的博客.*奶娃的博客/,file+' 新旧站名');
    const blog=one(nodes,(_,a)=>'itemscope' in a&&a.itemtype==='https://schema.org/Blog',file+' Blog');
    const fields=[...elements(blog.node)];
    for(const [key,value] of [['name','奶蛙的博客'],['alternateName','奶娃的博客'],['url',href]]){
      const {attrs}=one(fields,(_,a)=>a.itemprop===key,file+' Blog.'+key);
      assert.equal(attrs.content??attrs.href,value,file+' Blog.'+key);
    }
  }
  const canonical=one(head,(tag,a)=>tag==='link'&&a.rel==='canonical',file+' canonical');
  assert.equal(canonical.attrs.href,href,file+' canonical');
  const og=one(head,(tag,a)=>tag==='meta'&&a.property==='og:url',file+' og:url');
  assert.equal(og.attrs.content,href,file+' og:url');
  for(const {node,attrs} of nodes){
    if(node.tagName==='script')assert(attrs.src&&!node.childNodes.length,file+' 不允许内联脚本');
  }
  if(path==='about/')one(nodes,(tag,a)=>tag==='a'&&a.href==='/llms.txt',file+' 纯文本目录链接');
  if(fixed.includes(path))continue;
  const article=one(nodes,(tag,a)=>tag==='article'&&'itemscope' in a&&a.itemtype==='https://schema.org/BlogPosting',file+' BlogPosting');
  const fields=[...elements(article.node)];
  const author=one(fields,(_,a)=>a.itemprop==='author',file+' 作者');
  const authorName=one([...elements(author.node)],(_,a)=>a.itemprop==='name',file+' 作者名');
  assert.match(textOf(authorName.node).trim(),/^奶蛙(?:的博客)?$/,file+' 作者名');
  const prop=name=>one(fields,(_,a)=>a.itemprop?.split(/\s+/).includes(name),file+' '+name).attrs;
  for(const name of ['headline','image','articleSection','description','articleBody'])prop(name);
  const page=prop('mainEntityOfPage');
  assert.equal(page.href??page.content,href,file+' mainEntityOfPage');
  const published=prop('datePublished');
  assert(published.datetime??published.content,file+' datePublished');
  const edited=prop('dateModified');
  const modified=edited.datetime??edited.content;
  assert(Number.isFinite(Date.parse(modified)),file+' dateModified');
}

assert.match(read('dist/rss.xml'),/<channel>\s*<title>奶蛙的博客<\/title>/,'RSS 频道名');
assert.match(read('dist/llms.txt'),/^# .*奶蛙导航与博客/m,'纯文本目录标题');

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

