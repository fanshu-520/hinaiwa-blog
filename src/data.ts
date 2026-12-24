import {parse} from 'yaml';
import {existsSync,lstatSync,readFileSync,statSync} from 'node:fs';
import md from './markdown.mjs';
import {checkPost} from './publication.mjs';
type CoverArt = {type:'photo'|'type';large:string;thumb:string;original?:string;width?:number;height?:number};
const catalog='src/covers.json';
function readCovers():Record<string,CoverArt>{
 if(!existsSync(catalog))return {};
 if(!lstatSync(catalog).isFile())throw Error('封面索引必须是普通文件。');
 const data=JSON.parse(readFileSync(catalog,'utf8'));
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('封面索引格式不正确。');
 return data;
}
const artBySlug=readCovers();
const files=import.meta.glob<string>('./posts/*.md',{eager:true,query:'?raw',import:'default'});
export const posts=Object.entries(files).flatMap(([file,raw])=>{
 if(file.endsWith('.draft.md'))return [];
 const slug=file.slice(8,-3);
 const match=raw.replaceAll('\r\n','\n').match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/);
 if(!match)throw Error(file);
 const meta=parse(match[1],{maxAliasCount:0});
 if(meta.draft)return [];
 checkPost(slug,raw);
 const {title,category,date,summary,cover}=meta;
 if(!['signal','train','coffee'].includes(cover)||![title,category,summary,date].every(x=>typeof x==='string'&&x.trim())||!/^\d{4}-\d\d-\d\d$/.test(date)) throw Error(file);
 const updatedAt=meta.updatedAt??statSync('src/posts/'+slug+'.md').mtime.toISOString();
 if(typeof updatedAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(updatedAt)||!Number.isFinite(Date.parse(updatedAt)))throw Error(file+' updatedAt');
 const art=Object.hasOwn(artBySlug,slug)?artBySlug[slug]:null;
 if(art){
  const names=[art.large,art.thumb];
  if(art.original!==undefined)names.push(art.original);
  if(!['photo','type'].includes(art.type)||!names.every(name=>typeof name==='string'&&/^[0-9a-f]{64}\.webp$/.test(name)))throw Error(file+' 封面索引无效。');
 }
 const thumb=art?'/blog/media/'+art.thumb:'/blog/'+cover+'.png';
 return [{art,thumb,slug,href:'/blog/'+slug+'/',title,category,date,summary,cover,updatedAt,aiGenerated:meta.aiGenerated===true,html:md.render(match[2]),minutes:Math.max(1,Math.ceil(match[2].length/350))}];
}).sort((a,b)=>b.date.localeCompare(a.date)||a.slug.localeCompare(b.slug));
export const groups=[...new Set(posts.map(p=>p.category))];
