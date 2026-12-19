import {parse} from 'yaml';
import md from './markdown.mjs';
import {checkPost} from './publication.mjs';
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
 return [{slug,href:'/blog/'+slug+'/',title,category,date,summary,cover,html:md.render(match[2]),minutes:Math.max(1,Math.ceil(match[2].length/350))}];
}).sort((a,b)=>b.date.localeCompare(a.date)||a.slug.localeCompare(b.slug));
export const groups=[...new Set(posts.map(p=>p.category))];
