import {posts} from '../data';
import type {APIRoute} from 'astro';
const esc=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
export const GET:APIRoute=({site})=>new Response('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>奶娃的博客</title><link>'+new URL('/blog/',site)+'</link><description>网络、旅行和咖啡</description>'+posts.map(p=>{
 const url=new URL(p.href,site);
 return '<item><title>'+esc(p.title)+'</title><link>'+url+'</link><guid>'+url+'</guid><pubDate>'+new Date(p.date).toUTCString()+'</pubDate><description>'+(p.aiGenerated?'【AI 生成】':'')+esc(p.summary)+'</description></item>'
}).join('')+'</channel></rss>',{headers:{'Content-Type':'application/rss+xml'}});
