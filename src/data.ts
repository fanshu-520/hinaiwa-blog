import type {MarkdownInstance} from 'astro';
type Info={title:string;category:string;cover:string;date:string;summary:string;draft?:boolean};
const files=import.meta.glob<MarkdownInstance<Info>>('./posts/*.md',{eager:true});
export const posts=Object.entries(files).filter(([,p])=>!p.frontmatter.draft).map(([file,p])=>{
 const slug=file.slice(8,-3);
 const {title,category,date,summary,cover}=p.frontmatter;
 if(!/^[a-z0-9-]+$/.test(slug)||!['signal','train','coffee'].includes(cover)||!title||!category||!summary||!/^\d{4}-\d\d-\d\d$/.test(date)) throw Error(file);
 return {slug,href:'/blog/'+slug+'/',title,category,date,summary,cover,Content:p.Content,minutes:Math.max(1,Math.ceil(p.rawContent().length/350))};
}).sort((a,b)=>b.date.localeCompare(a.date)||a.slug.localeCompare(b.slug));
export const groups=[...new Set(posts.map(p=>p.category))];
