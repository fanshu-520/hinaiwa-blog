import {writeFileSync,readFileSync,readdirSync,existsSync,lstatSync} from 'node:fs';
import assert from 'node:assert/strict';
import {join} from 'node:path';
const paths=readdirSync('dist',{recursive:true});
for(const f of paths){
 const name=join('dist',f);
 assert(!lstatSync(name).isSymbolicLink());
 if(lstatSync(name).isDirectory())continue;
 assert(/^[\w./-]+\.(html|css|js|png|svg|webp|xml)$/.test(f),f);
 if(!f.endsWith('.html'))continue;
 const html=readFileSync(name,'utf8');
 assert(!/<(?:script(?![^>]*\ssrc=)|style\b|iframe\b|object\b|embed\b)|\son\w+=|\sstyle=|javascript:/i.test(html),name);
 for(const [,path] of html.matchAll(/(?:href|src)="\/blog\/([^"?#]*)/g)){
   assert(existsSync(join('dist',path,path.endsWith('/')||!path?'index.html':'')),path)
 }
}
assert(paths.includes('rss.xml')&&paths.includes('index.html')&&paths.includes('ui.js'));
console.log('Static file and link checks passed.');
const routes=paths.filter(f=>lstatSync(join('dist',f)).isFile()).map(f=>'/blog/'+f.replaceAll('\\','/').replace(/(^|\/)index\.html$/,'$1')).sort();
writeFileSync('blog.caddy','@blogfiles path '+routes.join(' ')+'\nfile_server @blogfiles\n');
