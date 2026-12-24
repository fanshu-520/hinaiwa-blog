import {Node} from '@tiptap/core';
import {parseVideo} from '../../src/video.mjs';

const name='videoBlock';
const syntax=url=>'@[视频]('+url+')';

// Keep the original URL in Markdown. External players are never loaded in the editor.
export const VideoBlock=Node.create({
 name,group:'block',atom:true,selectable:true,
 addAttributes(){return {url:{default:''}}},
 markdownTokenizer:{
  name,level:'block',
  start(src){
   // Marked probes the remainder of a paragraph after dropping its first character.
   // Only an actual newline can start another block here.
   const i=src.search(/\n {0,3}\\?@\[视频\]\(/);
   return i<0?-1:i+1
  },
  tokenize(src){
   const line=/^ {0,3}(\\?)@\[视频\]\(([^\s()]+)\)[ \t]*(?:\n|$)/.exec(src);
   if(line&&parseVideo(line[2]))return {type:name,raw:line[0],escaped:!!line[1],url:line[2]}
  }
 },
 // Otherwise an escaped example becomes an @ followed by a link, then a video on the next edit.
 parseMarkdown:(token,h)=>token.escaped
  ?h.createNode('paragraph',{},[h.createTextNode(syntax(token.url))])
  :h.createNode(name,{url:token.url}),
 renderMarkdown:node=>syntax(node.attrs.url),
 renderText:({node})=>syntax(node.attrs.url),
 renderHTML:({node})=>['div',{class:'video-block'},syntax(node.attrs.url)],
 addNodeView(){
  return ({node,editor,getPos})=>{
   const url=node.attrs.url,video=parseVideo(url);
   const dom=document.createElement('div');
   dom.className='video-block';dom.contentEditable='false';
   const source=document.createElement('strong'),text=document.createElement('span');
   source.className='video-source';source.textContent=video?.kind==='local'?'▶ 私密视频 · 仅预览':'▶ '+(video?.label||'')+'视频';
   text.className='video-url';text.textContent=url;text.title=url;
   const actions=document.createElement('div');actions.className='video-actions';
   const input=document.createElement('input');
   input.setAttribute('aria-label','视频地址');input.spellcheck=false;input.autocomplete='off';
   input.oninput=()=>input.setCustomValidity('');
   dom.append(source,text,input,actions);
   function button(label,action){
    const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=action;
    actions.append(b);return b
   }
   const edit=button('编辑',()=>toggle(true));
   const remove=button('删除',()=>{
    const from=getPos();
    if(typeof from==='number')editor.chain().focus().deleteRange({from,to:from+node.nodeSize}).run()
   });
   const apply=button('确定',()=>{
    const next=parseVideo(input.value.trim());
    if(!next){
     input.setCustomValidity('请输入有效的站内视频地址或支持的平台链接。');
     input.reportValidity();return
    }
    const pos=getPos();
    toggle(false);
    if(typeof pos==='number')editor.chain().focus().setNodeSelection(pos).updateAttributes(name,{url:next.href}).run()
   });
   const cancel=button('取消',()=>{toggle(false);edit.focus()});
   function toggle(on){
    edit.hidden=remove.hidden=text.hidden=on;
    apply.hidden=cancel.hidden=input.hidden=!on;
    if(on){input.value=url;input.setCustomValidity('');input.select()}
   }
   input.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='Enter'||e.key==='Escape'){
     e.preventDefault();(e.key==='Enter'?apply:cancel).click()
    }
   };
   toggle(false);
   return {dom,stopEvent:e=>e.target===input||actions.contains(e.target)}
  }
 }
});

export function insertVideo(editor,url,backup=''){
 const video=parseVideo(url),other=parseVideo(backup);
 if(!editor||editor.isDestroyed||editor.isActive('codeBlock')||!video)return false;
 const blocks=[{type:name,attrs:{url:video.href}}];
 if(backup){
  if(!other||other.kind==='local'||video.href===other.href)return false;
  blocks.push({type:'paragraph',content:[{type:'text',text:'备用播放 · '+other.label,marks:[{type:'link',attrs:{href:other.href}}]}]})
 }
 return editor.chain().focus().insertContent(blocks).run()
}
