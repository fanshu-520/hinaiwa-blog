import {writeFileSync,readFileSync,readdirSync,existsSync,lstatSync} from 'node:fs';
import assert from 'node:assert/strict';
import {join,resolve,sep} from 'node:path';
import {parse} from 'parse5';
const paths=readdirSync('dist',{recursive:true}).map(p=>p.replaceAll('\\','/'));
const used=new Set();
function check(node,name){
 if(node.tagName){
  const tag=node.tagName, attrs=Object.fromEntries(node.attrs.map(a=>[a.name,a.value]));
  assert(!['iframe','video','style','embed','object','base','form','foreignObject'].includes(tag),name);
  if(tag==='script')assert(['/blog/theme.js?v=2','/blog/ui.js?v=18'].includes(attrs.src)&&node.childNodes.length===0,name);
  for(const [k,v] of Object.entries(attrs)){
   assert(!/^on|^style$|^srcdoc$/i.test(k),name);
   if(k!=='src'&&k!=='href')continue;
   assert(/^(https:\/\/|#|\/(?!\/))/i.test(v),name);
   if(k==='src')assert(v.startsWith('/blog/'),name);
   if(!v.startsWith('/blog/'))continue;
   const path=v.slice(6).split(/[?#]/)[0];
   const target=resolve('dist',path,path.endsWith('/')||!path?'index.html':'');
   assert(target.startsWith(resolve('dist')+sep)&&existsSync(target),name+' '+path);
   if(tag==='img'&&path.startsWith('media/'))used.add(path);
  }
 }
 for(const child of node.childNodes||[])check(child,name)
}
for(const f of paths){
 const name=join('dist',f);
 assert(!lstatSync(name).isSymbolicLink());
 if(lstatSync(name).isDirectory())continue;
 assert(f==='llms.txt'||/^[\w./-]+\.(html|css|js|png|svg|webp|xml)$/.test(f),f);
 if(/\.(?:html|css|js|svg|xml|txt)$/.test(f)){
  const text=readFileSync(name,'utf8');
  assert(!/\/blog\/media\/[a-f0-9]{64}\.(?:mp4|webm)/i.test(text),name+' 含私有视频地址，请先改为平台视频链接。');
  if(f.endsWith('.html'))check(parse(text),name);
 }
}
const rootFiles=['sitemap.xml','llms.txt'];
for(const path of [...rootFiles,'rss.xml','index.html','ui.js','theme.js','harbour.webp','harbour-day.webp'])assert(paths.includes(path)&&lstatSync(join('dist',path)).isFile(),path);
if(process.argv[2]!=='--studio'){
 for(const file of paths)if(file.startsWith('media/'))assert(used.has(file),'请先移走未被文章使用的图片。');
}
writeFileSync('media-used.json',JSON.stringify([...used]));
const routes=paths.filter(f=>!rootFiles.includes(f)&&lstatSync(join('dist',f)).isFile()).map(f=>'/blog/'+f.replaceAll('\\','/').replace(/(^|\/)index\.html$/,'$1')).sort();
const rootRoutes=rootFiles.map(f=>'route /'+f+' {\n  rewrite * /blog/'+f+'\n  file_server\n}\n').join('');
writeFileSync('blog.caddy',rootRoutes+'@blogfiles path '+routes.join(' ')+'\nfile_server @blogfiles\n');
console.log('Static file and link checks passed.');
await import('./check-seo.mjs');
