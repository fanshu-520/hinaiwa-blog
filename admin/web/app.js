import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {Markdown} from '@tiptap/markdown';
import {Image as Picture} from '@tiptap/extension-image';
import {TableKit} from '@tiptap/extension-table';
import DOMPurify from 'dompurify';
import md from '../../src/markdown.mjs';
import {createElement,Files,NotepadText,BookOpen,History,Trash2,Globe,ArrowUpRight,Upload,Plus,Search,ShieldCheck,ArrowLeft,Columns2,Send,X,Pencil,ArchiveRestore,Archive,ExternalLink,Bold,Italic,Heading2,Heading3,List,ListOrdered,Quote,Code,SquareCode,Link,Image,Undo2,Redo2,Table,Strikethrough,FileText} from 'lucide';
const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
const icons={Files,NotepadText,BookOpen,History,Trash2,Globe,ArrowUpRight,Upload,Plus,Search,ShieldCheck,ArrowLeft,Columns2,Send,X};
const icon=i=>createElement(i);
for(const i of all('[data-i]'))i.replaceWith(icon(icons[i.dataset.i]));
function make(tag,cls,text){
 const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node
}
const token=$('meta[name=studio]').content;
let state,page='all',doc,mode='rich',editor,changed=false,seq=0,pending,auto,alertTimer,locked=false;
function note(msg,duration=4300){
 clearTimeout(alertTimer);$('#toast').textContent=msg;$('#toast').hidden=false;
 alertTimer=setTimeout(()=>$('#toast').hidden=true,duration)
}
async function request(body,img=false){
 const r=await fetch(img?'/image':'/api',{method:'POST',headers:{'Content-Type':img?'application/octet-stream':'application/json','X-Studio':token},body:img?body:JSON.stringify(body)});
 const data=await r.json();if(!r.ok)throw Error(data.error||'操作未完成，请刷新页面');return data
}
const api=(action,opt={})=>request({action,current:state?.current,...opt});
function warn(e){note(e.message==='Failed to fetch'?'未能连接，请检查 SSH 隧道后重试。':e.message,7000)}
function act(fn){return async e=>{if(locked)return;try{await fn(e)}catch(e){warn(e)}}}
function button(name,i,fn){
 const el=make('button');el.type='button';el.title=name;el.setAttribute('aria-label',name);
 el.append(icon(i));el.onclick=act(fn);return el
}
async function guard(fn){
 if(locked)return;locked=true;document.querySelectorAll('#work,#desk').forEach(e=>e.inert=true);
 try{return await fn()}finally{locked=false;document.querySelectorAll('#work,#desk').forEach(e=>e.inert=false)}
}
function dialog(title,msg,ok,fields=[]){
 $('#question').textContent=title;$('#description').textContent=msg;$('#ok').textContent=ok;
 const modal=$('#modal'),extra=$('#extra');extra.replaceChildren();
 for(const [tag,placeholder,value,limit] of fields){
  const el=make(tag);el.placeholder=placeholder;el.value=value;el.required=true;el.maxLength=limit||160;el.ariaLabel=placeholder;extra.append(el)
 }
 modal.returnValue='';modal.showModal();extra.firstChild?.focus();
 return new Promise(resolve=>modal.onclose=()=>resolve(modal.returnValue==='ok'?[...extra.children].map(el=>el.value.trim()):null))
}
const titles={all:'所有文章',live:'已发布',draft:'草稿箱',history:'发布记录',trash:'回收站'};
const covers={'生活':'coffee','技术':'signal','旅行':'train'};
function docs(type){return state.docs.filter(d=>d.state===type)}
function rows(type){
 if(type!=='all')return docs(type);
 const drafts=docs('draft');return [...drafts,...docs('live').filter(d=>!drafts.some(x=>x.id===d.id))]
}
function showSite(site){
 const panel=document.querySelector('.site-stats');
 if(!panel||!site||!['online','today','measured','total','estimate','initialReads','initialPlays'].every(k=>Number.isSafeInteger(site[k])&&site[k]>=0))return;
 const n=x=>x.toLocaleString('zh-CN');
 for(const node of panel.querySelectorAll('[data-stat]')){
  const key=node.dataset.stat;
  node.textContent=(key==='total'&&site.estimate?'约 ':'')+n(site[key]);
 }
 panel.querySelector('[data-estimated]').hidden=!site.estimate;
 const history=site.estimate?'历史估算 '+n(site.estimate)+' 人次 = （抖音播放 '+n(site.initialPlays)+' + 博客阅读 '+n(site.initialReads)+'）÷ 2，按每人次看两篇、四舍五入估算，含站外观看。':'';
 panel.querySelector('[data-breakdown]').textContent=history+'自 '+site.start+' 起，博客实测累计 '+n(site.measured)+' 人次。按香港时间每天全站去重，在线为近 2 分钟前台访客。';
 panel.hidden=false
}
async function pollSite(){
 if(!state||document.hidden||$('#desk').hidden||locked)return;
 try{
  const {site}=await api('stats');
  if(!site)throw Error();
  showSite(site)
 }catch{$('.site-stats').hidden=true}
}
setInterval(pollSite,45000);
document.addEventListener('visibilitychange',pollSite);
function readership(d){
 if(d.reads==null)return '';
 const fmt=n=>n.toLocaleString('zh-CN');
 if(d.plays==null)return '   ·   '+fmt(d.reads)+' 次阅读';
 const approx=d.rounded?'约 ':'';
 return '   ·   阅读与播放 '+approx+fmt(d.reads+d.plays)+'（博客 '+fmt(d.reads)+' · 抖音 '+approx+fmt(d.plays)+'）'
}
async function load(){
 state=await api('list');showSite(state.siteStats);$('#site').href=state.site+'/blog/';
 for(const b of all('nav button span'))b.textContent=rows(b.parentNode.dataset.page).length;
 render()
}
function select(p){
 page=p;$('#q').value='';$('#filter').value='';
 for(const b of all('nav button'))b.classList.toggle('on',b.dataset.page===page);
 if(state)render()
}
function render(){
 const items=$('#items');items.replaceChildren();$('#heading').textContent=titles[page];
 $('#tools').hidden=page==='history';
 $('#sub').textContent=({all:docs('live').length+' 篇已发布，'+docs('draft').length+' 篇草稿',live:'博客阅读每天去重'+(state.playsAsOf?' · 抖音播放量截至 '+state.playsAsOf:''),draft:'仅自己可见，发布后才会公开',trash:'可恢复到草稿箱',history:'可恢复整个博客，现有草稿不会改变'})[page];
 if(page==='history'){
  for(const h of state.history){
   const row=make('div','item history'),label=make('div'),n=h.id;
   label.append(make('b','',h.label),make('small','',n.slice(0,4)+'.'+n.slice(4,6)+'.'+n.slice(6,8)+'   '+n.slice(9,11)+':'+n.slice(11,13)+':'+n.slice(13,15)+'  ·  '+h.count+' 篇文章'));
   const go=make('button','','恢复');go.onclick=act(async()=>{
    if(await dialog('恢复这个版本？',label.textContent+'\n这会切换整个博客。当前版本保留，可随时切回。','恢复版本'))await operation('rollback',{version:h.id},'已恢复选定版本')
   });
   row.append(label,h.id===state.current?make('span','badge','当前版本'):go);items.append(row)
  }return
 }
 const list=rows(page).filter(d=>(!$('#filter').value||d.category===$('#filter').value)&&(d.title+' '+d.summary).toLowerCase().includes($('#q').value.trim().toLowerCase()));
 if(!list.length){
  const empty=make('div','empty',rows(page).length?'没有匹配的文章，换个关键词试试。':page==='draft'?'还没有草稿，点击「写文章」开始。':'这里暂时是空的');empty.prepend(icon(FileText));items.append(empty);return
 }
 const cols=make('div','columns');for(const text of ['文章','状态','文章日期','操作'])cols.append(make('span','',text));items.append(cols);
 for(const d of list){
  const row=make('div','item'),b=make('button','doc'),img=make('img'),label=make('div'),actions=make('div','actions');
  img.src='/'+d.cover+'.png';img.alt='';label.append(make('b','',d.title||'未命名草稿'),make('small','',d.category+'   ·   '+d.size+' 字'+readership(d)));b.append(img,label);
  const restore=async()=>{if(await dialog('恢复草稿？',d.title,'恢复'))await operation('restore',d,'已恢复到草稿箱')};
  const open=async()=>{
   if(d.state==='trash')return restore();
   const target=docs('draft').find(x=>x.id===d.id)||d;
   await start(await api('open',target),'rich')
  };
  b.onclick=act(open);
  if(d.state==='trash')actions.append(button('恢复草稿',ArchiveRestore,restore));
  else{
   actions.append(button('编辑文章',Pencil,open));
   if(d.state==='live')actions.append(button('查看线上文章',ExternalLink,()=>window.open(state.site+'/blog/'+d.id+'/','_blank','noreferrer')));
   const off=d.state==='live';
   actions.append(button(off?'下线文章':'移入回收站',off?Archive:Trash2,async()=>{
    if(await dialog(off?'从博客下线？':'移入回收站？',(d.title||'未命名草稿')+'\n'+(off?'线上文章将撤下，草稿保留。':'不会影响已发布的版本。'),off?'确认下线':'移入回收站'))await operation(off?'offline':'trash',d,off?'已下线并保留草稿':'草稿已移入回收站')
   }))
  }
  const badge=d.state==='draft'&&docs('live').some(x=>x.id===d.id)?'修改稿':({draft:'草稿',live:'已发布',trash:'已移除'})[d.state];
  row.append(b,make('span','badge '+d.state,badge),make('time','',d.date),actions);items.append(row)
 }
}
async function operation(a,data,msg){
 await guard(async()=>{note('正在处理…',100000);await api(a,data);await load();note(msg)})
}
for(const b of all('nav button'))b.onclick=()=>select(b.dataset.page);
$('#q').oninput=render;$('#filter').onchange=render;
$('#new').onclick=act(async()=>start(await api('new'),'rich'));
$('#bring').onclick=()=>$('#import').click();
$('#import').onchange=act(async e=>{
 const f=e.target.files[0];e.target.value='';if(!f)return;
 if(f.size>8388608)throw Error('文件不能超过 8 MB');
 await guard(async()=>{
  note('正在导入…',25000);
  const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=reject;r.readAsDataURL(f)});
  const imported=await api('import',{data,kind:f.name.split('.').pop()});
  await start({...await api('new'),...imported,title:f.name.replace(/\.[^.]+$/,'').slice(0,100)},'md');
  dirty();await save();note('已导入为草稿，请检查排版。文档内嵌图片需另外上传。')
 })
});
function read(){
 return {title:$('#title').value,body:doc.body,date:doc.date,category:$('#category').value,summary:$('#summary').value}
}
function status(text,error=false){$('#status').textContent=text;$('#status').classList.toggle('fail',error)}
function preview(){
 $('#count').textContent=doc.body.trim().length+' 字';
 if($('#preview').hidden)return;
 $('#pvtitle').textContent=$('#title').value||'未命名文章';$('#cover').src='/'+covers[$('#category').value]+'.png';
 $('#pvtext').innerHTML=DOMPurify.sanitize(md.render(doc.body));
 for(const a of all('#pvtext a')){a.onclick=e=>e.preventDefault()}
}
function dirty(){
 changed=true;seq++;status('待保存');preview();clearTimeout(auto);auto=setTimeout(()=>save().catch(warn),900)
}
async function save(force=false){
 clearTimeout(auto);
 if(pending)await pending;
 if(!changed&&!force)return;
 const n=seq;status('正在保存…');
 const task=api('save',{id:doc.id,rev:doc.rev,doc:read()}).then(r=>{
  doc.rev=r.rev;
  if(n===seq){changed=false;status('草稿已保存')}else status('待保存')
 }).catch(e=>{changed=true;status('未保存，请重试',true);throw e});
 pending=task;
 try{await task}finally{if(pending===task)pending=null}
}
function setMode(m){
 mode=m;$('#raw').hidden=m!=='md';$('#rich').hidden=m!=='rich';
 for(const b of all('[data-m]'))b.classList.toggle('on',m===b.dataset.m);
 if(m==='rich'){
  editor?.destroy();$('#rich').replaceChildren();
  editor=new Editor({element:$('#rich'),extensions:[StarterKit.configure({link:{openOnClick:false,autolink:false},underline:false}),Markdown,TableKit.configure({table:{resizable:false}}),Picture.configure({inline:true,allowBase64:false})],injectCSS:false,
   content:doc.body,contentType:'markdown',
   editorProps:{attributes:{'aria-label':'富文本正文'},handlePaste:(_,e)=>pasteImage(e),handleDrop:(_,e)=>dropImage(e)},
   onUpdate:({editor})=>{if(mode==='rich'){doc.body=editor.getMarkdown();dirty()}},
   onSelectionUpdate:()=>syncBar()});
 }else{$('#raw').value=doc.body}
 syncBar()
}
async function start(d,m){
 doc=d;seq=0;changed=false;$('#desk').hidden=true;$('#work').hidden=false;
 $('#title').value=d.title;$('#category').value=d.category;$('#summary').value=d.summary;$('#summary').hidden=true;
 split(false);setMode(m);preview();status(d.rev?'草稿已保存':d.title?'修改会存为草稿':'新草稿');window.scrollTo(0,0);
 if(!d.title)$('#title').focus()
}
function split(on){
 $('#preview').hidden=!on;$('#paper').classList.toggle('split',on);$('#split').classList.toggle('on',on);if(on)preview()
}
$('#split').onclick=()=>split($('#preview').hidden);$('#closeprev').onclick=()=>split(false);
for(const b of all('[data-m]'))b.onclick=()=>{if(b.dataset.m!==mode)setMode(b.dataset.m);if(innerWidth<=840)split(false)};
$('#raw').oninput=e=>{doc.body=e.target.value;dirty()};
for(const q of ['#title','#category','#summary'])$(q).oninput=dirty;
$('#details').onclick=()=>{$('#summary').hidden=!$('#summary').hidden;if(!$('#summary').hidden)$('#summary').focus()};
$('#save').onclick=act(async()=>{await save(true);note('草稿已保存')});
async function leave(){
 clearTimeout(auto);editor?.destroy();editor=null;doc=null;changed=false;$('#work').hidden=true;$('#desk').hidden=false;select('all');await load()
}
$('#back').onclick=act(()=>guard(async()=>{await save();await leave()}));
$('#publish').onclick=act(async()=>{
 const d=read();if(!d.title.trim()||!d.body.trim())throw Error('请先填写标题和正文。');
 await save(true);
 const excerpt=d.body.replace(/<[^>]+>/g,' ').replace(/(\x60{3}|~~~)[\s\S]*?\1/g,' ').replace(/!\[.*?\]\(.*?\)/g,'').replace(/[#*>\x60~_]/g,'').replace(/\s+/g,' ').trim().slice(0,68);
 const fields=await dialog('发布到公开博客？',d.title+'\n请确认正文、图片、代码和下方摘要不含私人资料。','确认发布',[['textarea','首页摘要',d.summary||excerpt||'代码笔记',180]]);
 if(!fields)return;
 if(!fields[0])throw Error('请填写摘要。');
 $('#summary').value=fields[0];dirty();
 await guard(async()=>{
  await save();status('正在发布…');note('正在构建并校验…',120000);
  try{await api('publish',{id:doc.id,rev:doc.rev});await leave();note('文章已发布')}catch(e){status('请检查发布状态',true);throw e}
 })
});
window.addEventListener('beforeunload',e=>{if(changed||pending){e.preventDefault();e.returnValue=''}});
document.addEventListener('keydown',e=>{
 if($('#modal').open)return;
 if(doc&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();$('#save').click()}
 if(!doc&&e.key==='/'&&e.target!==$('#q')){e.preventDefault();$('#q').focus()}
});

const tick=String.fromCharCode(96),fence=tick.repeat(3);
function insert(left,right='',fallback=''){
 const t=$('#raw'),a=t.selectionStart,b=t.selectionEnd,s=t.value.slice(a,b)||fallback;
 t.setRangeText(left+s+right,a,b,'end');t.focus();t.setSelectionRange(a+left.length,a+left.length+s.length);
 doc.body=t.value;dirty()
}
function tool(name,i,fn,mark){
 const b=button(name,i,fn);b.onmousedown=e=>e.preventDefault();if(mark)b.dataset.mark=mark;
 $('#bar').append(b)
}
function gap(){$('#bar').append(make('span'))}
function syncBar(){
 for(const b of all('[data-mark]'))b.classList.toggle('on',mode==='rich'&&!!editor?.isActive(b.dataset.mark))
}
function toggle(name,i,cmd,mark,before,after='',example='内容',arg){
 tool(name,i,()=>{
  if(mode==='md')insert(before,after,example);
  else{editor.chain().focus()[cmd](arg).run();syncBar()}
 },mark)
}
tool('撤销',Undo2,()=>mode==='rich'?editor.chain().focus().undo().run():($('#raw').focus(),document.execCommand('undo')));
tool('重做',Redo2,()=>mode==='rich'?editor.chain().focus().redo().run():($('#raw').focus(),document.execCommand('redo')));
gap();
toggle('二级标题',Heading2,'toggleHeading',null,'\n## ','\n','小标题',{level:2});
toggle('三级标题',Heading3,'toggleHeading',null,'\n### ','\n','小标题',{level:3});
toggle('加粗',Bold,'toggleBold','bold','**','**');
toggle('斜体',Italic,'toggleItalic','italic','*','*');
toggle('删除线',Strikethrough,'toggleStrike','strike','~~','~~');
gap();
toggle('项目符号',List,'toggleBulletList','bulletList','\n- ');
toggle('有序列表',ListOrdered,'toggleOrderedList','orderedList','\n1. ');
toggle('引用',Quote,'toggleBlockquote','blockquote','\n> ');
toggle('行内代码',Code,'toggleCode','code',tick,tick,'code');
tool('代码块',SquareCode,async()=>{
 if(mode==='rich'&&editor.isActive('codeBlock')){editor.chain().focus().toggleCodeBlock().run();return}
 const r=await dialog('插入代码块','输入语言名，例如 python、js、go、sql 或 bash。','插入',[['input','编程语言','python',30]]);
 if(!r)return;
 if(!/^[a-z0-9_+.-]{1,30}$/i.test(r[0]))throw Error('请使用简短的语言名称。');
 if(mode==='rich')editor.chain().focus().toggleCodeBlock({language:r[0]}).run();
 else insert('\n'+fence+r[0]+'\n','\n'+fence+'\n','')
},'codeBlock');
gap();
tool('插入链接',Link,async()=>{
 if(mode==='rich'&&editor.isActive('link')){editor.chain().focus().unsetLink().run();return}
 const r=await dialog('插入链接','仅支持 HTTPS 链接。','插入',[['input','https://','',2000]]);
 if(!r)return;
 const url=new URL(r[0]);if(url.protocol!=='https:'||url.username||url.password)throw Error('请使用不含凭据的 HTTPS 链接。');
 if(mode==='md')insert('[',']('+url.href+')','链接');
 else if(editor.state.selection.empty)editor.chain().focus().insertContent({type:'text',text:url.hostname,marks:[{type:'link',attrs:{href:url.href}}]}).run();
 else editor.chain().focus().setLink({href:url.href}).run()
},'link');
tool('插入表格',Table,()=>{if(mode==='rich')editor.chain().focus().insertTable({rows:3,cols:3,withHeaderRow:true}).run();else insert('\n| 项目 | 说明 |\n| --- | --- |\n| 内容 | 示例 |\n')});
tool('上传图片',Image,()=>$('#pic').click());
async function upload(file){
 if(file.size>8388608)throw Error('图片不能超过 8 MB');
 const id=doc.id;note('正在处理图片…',25000);
 const r=await request(file,true);
 if(doc?.id!==id)return;
 if(mode==='rich')editor.chain().focus().setImage({src:r.src,alt:'配图'}).run();
 else insert('\n![配图]('+r.src+')\n');
 note('已插入图片，发布前仅自己可见')
}
function pasteImage(e){const f=e.clipboardData?.files?.[0];if(!f)return false;e.preventDefault();upload(f).catch(warn);return true}
function dropImage(e){const f=e.dataTransfer?.files?.[0];if(!f)return false;e.preventDefault();upload(f).catch(warn);return true}
$('#raw').onpaste=pasteImage;$('#raw').ondrop=dropImage;
$('#pic').onchange=act(async e=>{const file=e.target.files[0];e.target.value='';if(file)await upload(file)});
load().catch(warn);
