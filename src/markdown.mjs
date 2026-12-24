import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js';
import {parseVideo} from './video.mjs';
const md=new MarkdownIt({html:false,linkify:false,breaks:true});
md.validateLink=(s)=>/^(https:\/\/|#|\/(?!\/))/i.test(s);
// A block rule keeps fenced code, inline examples and links untouched.
md.block.ruler.before('lheading','post_video',(state,line,end,silent)=>{
 if(state.sCount[line]-state.blkIndent>=4)return false;
 const start=state.bMarks[line]+state.tShift[line];
 if(!state.src.startsWith('@[视频](',start))return false;
 const match=state.src.slice(start,state.eMarks[line]).match(/^@\[视频\]\(([^()]*)\)[ \t]*$/);
 if(!match)return false;
 if(silent)return true;
 const token=state.push('post_video','figure',0);
 token.meta=parseVideo(match[1]);
 token.map=[line,line+1];
 state.line=line+1;
 return true;
},{alt:['paragraph','reference','blockquote','list']});
md.renderer.rules.post_video=(tokens,i)=>{
 const video=tokens[i].meta;
 if(!video)return '<p>视频链接无效，请使用支持的视频地址。</p>\n';
 const {kind,label}=video,href=md.utils.escapeHtml(video.href);
 const local=kind==='local';
 const player=local
   ? `<video controls playsinline preload="metadata" src="${href}"></video>`
   : `<button type="button" class="video-load" data-video="${href}"><strong>加载${label}视频</strong><span>点击后将连接${label}</span></button>`;
 const link=local?'打开视频文件':`在${label}观看`;
 return `<figure class="post-video" data-provider="${kind}">${player}<figcaption><a href="${href}" target="_blank" rel="noopener noreferrer">${link} ↗</a></figcaption></figure>\n`;
};
md.renderer.rules.image=(tokens,i)=>{
 const src=tokens[i].attrGet('src')||'';
 const alt=md.utils.escapeHtml(tokens[i].content);
 return /^\/blog\/media\/[a-f0-9]{64}\.webp$/.test(src)?'<img loading="lazy" alt="'+alt+'" src="'+src+'">':'[未导入图片] '+alt;
};
for(const tag of ['th','td']) md.renderer.rules[tag+'_open']=()=>'<'+tag+'>';
md.renderer.rules.fence=(tokens,i)=>{
 const {info,content}=tokens[i];
 const lang=info.trim().split(/\s+/)[0].toLowerCase();
 const supported=/^[a-z0-9_+.-]{1,32}$/.test(lang)&&hljs.getLanguage(lang);
 const body=supported?hljs.highlight(content,{language:lang,ignoreIllegals:true}).value:md.utils.escapeHtml(content);
 return '<div class="snippet"><div class="lang"><span>'+(supported?lang:'text')+'</span><button type="button" class="copycode" hidden>复制代码</button></div><pre tabindex="0"><code class="hljs">'+body+'</code></pre></div>';
};

export default md;
