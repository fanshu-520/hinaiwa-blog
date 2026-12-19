import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js';
const md=new MarkdownIt({html:false,linkify:false,breaks:true});
md.validateLink=(s)=>/^(https:\/\/|#|\/(?!\/))/i.test(s);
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
