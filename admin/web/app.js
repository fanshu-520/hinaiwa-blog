import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {Markdown} from '@tiptap/markdown';
import {Image as Picture} from '@tiptap/extension-image';
import {TableKit} from '@tiptap/extension-table';
import DOMPurify from 'dompurify';
import md from '../../src/markdown.mjs';
import {bindVideos,parseVideo} from '../../src/video.mjs';
import {VideoBlock,insertVideo} from './video-editor.js';
import {setupModeration} from './moderation.js';
import {studioClient,sendVideo} from './studio-client.js';
import {FileVideo,Clapperboard} from 'lucide';
import {createElement,Files,NotepadText,BookOpen,History,Trash2,Globe,ArrowUpRight,Upload,Plus,Search,ShieldCheck,ArrowLeft,Columns2,Send,X,Pencil,ArchiveRestore,Archive,ExternalLink,Bold,Italic,Heading2,Heading3,List,ListOrdered,Quote,Code,SquareCode,Link,Image,Undo2,Redo2,Table,Strikethrough,FileText} from 'lucide';
const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
const icons={Files,NotepadText,BookOpen,History,Trash2,Globe,ArrowUpRight,Upload,Plus,Search,ShieldCheck,ArrowLeft,Columns2,Send,X};
const icon=i=>createElement(i);
for(const i of all('[data-i]'))i.replaceWith(icon(icons[i.dataset.i]));
function make(tag,cls,text){
 const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node
}
let state,page='all',doc,mode='rich',editor,changed=false,seq=0,pending,auto,alertTimer,locked=false;
function note(msg,duration=4300){
 clearTimeout(alertTimer);$('#toast').textContent=msg;$('#toast').hidden=false;
 alertTimer=setTimeout(()=>$('#toast').hidden=true,duration)
}
const sessionDialog=$('#session-dialog'),sessionFeedback=$('#session-feedback'),checkLogin=$('#session-check');
let manualSave=false;
function showLogin(){
 if(sessionDialog.open)return;
 sessionFeedback.hidden=true;
 sessionDialog.showModal()
}
const client=studioClient($('meta[name=studio]').content,()=>{
 clearTimeout(auto);
 if(doc&&(changed||pending)){manualSave=true;status('未保存，请登录',true)}
 for(const b of all('.session-retry'))b.hidden=false;
 showLogin()
});
const {request}=client;
for(const b of all('.session-retry'))b.onclick=showLogin;
$('#session-dismiss').onclick=()=>sessionDialog.close();
checkLogin.onclick=async()=>{
 if(checkLogin.disabled)return;
 checkLogin.disabled=true;sessionFeedback.hidden=false;sessionFeedback.textContent='正在检查登录…';
 try{
  await client.refresh();
  for(const b of all('.session-retry'))b.hidden=true;
  sessionDialog.close();
  if(doc&&changed){manualSave=true;status('待手动保存',true)}
  note(doc&&changed?'已恢复登录，请检查内容并点击「存草稿」。':'已恢复登录，请核对上次操作的结果后继续。',7000)
 }catch(error){sessionFeedback.textContent=error.message}
 finally{checkLogin.disabled=false}
};
const api=(action,opt={})=>request({action,current:state?.current,...opt});
setupModeration({request,note});
function warn(e){note(e.message,7000)}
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
const categoryModal=$('#category-modal'),categoryForm=$('#category-form');
function updateCategories(categories){
 const filter=$('#filter'),choice=$('#category'),previous=filter.value;
 state.categories=categories;
 const options=()=>Object.keys(categories).map(name=>new Option(name,name));
 filter.replaceChildren(new Option('全部分类',''),...options());
 if(Object.hasOwn(categories,previous))filter.value=previous;
 choice.replaceChildren(...options());
 for(const button of all('.add-category,#manage-defaults'))button.disabled=false
}
const existing=$('#existing-category-field select'),gallery=$('#default-gallery');
function showDefault(key,art,label){
 if(!isMedia(art.thumb))return;
 const box=make('label','uploaded'),radio=make('input'),img=make('img');
 radio.type='radio';radio.name='cover';radio.value=key;
 img.loading='lazy';img.alt='';img.src=art.thumb;
 box.append(radio,img,document.createTextNode(label));
 gallery.prepend(box)
}
function selectDefault(key){
 const chosen=all('#default-gallery input').find(r=>r.value===key);
 if(chosen){chosen.checked=true;chosen.closest('label').scrollIntoView({block:'nearest'})}
}
existing.onchange=()=>selectDefault(state.categoryDefaults[existing.value]);
function categoryDialog(manage){
 categoryForm.reset();
 $('#category-error').hidden=$('#default-status').hidden=true;
 $('#new-category-field').hidden=$('#new-category-field input').disabled=manage;
 $('#existing-category-field').hidden=existing.disabled=!manage;
 existing.replaceChildren(...Object.keys(state.categories).map(n=>new Option(n,n)));
 if($('#filter').value)existing.value=$('#filter').value;
 $('#category-heading').textContent=manage?'分类默认封面':'新增分类';
 $('#category-guide').textContent=manage?'选择已有分类，上传图片或复用下方封面。发布后，该分类中使用默认封面的文章会一起更新。':'输入分类名，可直接上传自己的默认封面。发布首篇文章后，分类才会出现在博客上。';
 $('#category-form button[type=submit]').textContent=manage?'发布默认封面':'创建分类';
 for(const node of all('#default-gallery .uploaded'))node.remove();
 for(const [key,art] of Object.entries(state.coverLibrary||{}))showDefault(key,art,art.name);
 categoryModal.showModal();
 selectDefault(manage?state.categoryDefaults[existing.value]:'signal')
}
for(const button of all('.add-category'))button.onclick=act(()=>categoryDialog(false));
$('#manage-defaults').onclick=act(()=>categoryDialog(true));
$('#upload-default').onclick=act(()=>$('#category-file').click());
function busyCategory(on){
 for(const el of all('#category-form button,#default-gallery input'))el.disabled=on;
 categoryForm.inert=on
}
$('#category-file').onchange=act(async e=>{
 const file=e.target.files[0];e.target.value='';if(!file)return;
 const progress=$('#default-status'),error=$('#category-error');
 error.hidden=true;progress.hidden=false;progress.textContent='正在处理封面…';
 await guard(async()=>{
  busyCategory(true);
  try{
   const {coverChoice,art}=await uploadCover(file);
   if(!all('#default-gallery input').some(r=>r.value===coverChoice))showDefault(coverChoice,art,'本次上传');
   selectDefault(coverChoice);
   progress.textContent='已选中上传的图片，确认后保存。'
  }catch(err){progress.hidden=true;error.hidden=false;error.textContent=err.message}
  finally{busyCategory(false)}
 })
});
$('#category-cancel').onclick=()=>categoryModal.close();
categoryModal.oncancel=e=>{if(locked)e.preventDefault()};
categoryForm.onsubmit=async e=>{
 e.preventDefault();
 const fields=new FormData(categoryForm),error=$('#category-error');
 if(locked)return;
 busyCategory(true);
 try{
  await guard(async()=>{
   if(!existing.disabled){
    $('#default-status').hidden=false;$('#default-status').textContent='正在发布分类封面…';
    await api('setCategoryCover',{name:fields.get('existing'),cover:fields.get('cover')});
    categoryModal.close();await load();note('分类默认封面已更新');return
   }
   const result=await api('addCategory',{name:fields.get('name'),cover:fields.get('cover')});
   if(result.categoryDefaults)state.categoryDefaults=result.categoryDefaults;
   if(result.coverLibrary)state.coverLibrary=result.coverLibrary;
   updateCategories(result.categories);
   categoryModal.close();
   if(doc){$('#category').value=result.name;dirty()}
   note('已新增分类「'+result.name+'」')
  })
 }catch(err){$('#default-status').hidden=true;error.textContent=err.message;error.hidden=false}
 finally{busyCategory(false)}
};
const isMedia=src=>typeof src==='string'&&/^\/blog\/media\/[a-f0-9]{64}\.webp$/.test(src);
function setCover(img,src,cover){
 const fallback='/'+cover+'.png';
 const custom=isMedia(src);
 const url=custom?src:fallback;
 img.onerror=custom?()=>setCover(img,null,cover):null;
 img.classList.toggle('custom-cover',custom);
 if(img.getAttribute('src')!==url)img.src=url
}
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
 const history=site.estimate?'历史基数约 '+n(site.estimate)+' 人次。抖音播放 '+n(site.initialPlays)+' ÷ 2（四舍五入）+ 博客阅读 '+n(site.initialReads)+'。':'';
 panel.querySelector('[data-breakdown]').textContent=history+'自 '+site.start+' 起，本站累计新增 '+n(site.measured)+' 人次。按香港时间，同一 IP 每天全站只计一次。在线人数统计近 2 分钟的前台访客。';
 panel.hidden=false
}
async function pollSite(){
 if(!state||document.hidden||$('#desk').hidden||locked||client.paused)return;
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
 try{state=await api('list')}
 catch(error){
  if(!state)$('#new').disabled=$('#bring').disabled=true;
  $('#retry-list').hidden=false;$('#sub').textContent='文章列表未更新';throw error
 }
 $('#retry-list').hidden=true;$('#new').disabled=$('#bring').disabled=false;
 updateCategories(state.categories);showSite(state.siteStats);$('#site').href=state.site+'/blog/';
 for(const b of all('nav button[data-page] span'))b.textContent=rows(b.parentNode.dataset.page).length;
 render()
}
$('#retry-list').onclick=act(()=>guard(load));
function select(p){
 page=p;$('#q').value='';$('#filter').value='';
 for(const b of all('nav button'))b.classList.toggle('on',b.dataset.page===page);
 if(state)render()
}
function render(){
 if(!state)return;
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
  img.loading='lazy';img.decoding='async';img.alt='';setCover(img,d.thumb,d.cover);
  label.append(make('b','',d.title||'未命名草稿'),make('small','',d.category+'   ·   '+d.size+' 字'+readership(d)));b.append(img,label);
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
for(const b of all('nav button[data-page]'))b.onclick=()=>select(b.dataset.page);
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
 const fields={title:$('#title').value,body:doc.body,date:doc.date,category:$('#category').value,summary:$('#summary').value};
 if(doc.coverChoice)fields.coverChoice=doc.coverChoice;
 return fields
}
function status(text,error=false){$('#status').textContent=text;$('#status').classList.toggle('fail',error)}
const previewBody=$('#pvtext');
bindVideos(previewBody);
let renderedBody;
function clearPreview(){
 for(const v of all('#pvtext video')){v.pause();v.removeAttribute('src');v.load()}
 previewBody.replaceChildren();renderedBody=undefined
}
function preview(){
 $('#count').textContent=doc.body.trim().length+' 字';
 const art=doc.art,category=$('#category').value,fallback=state.categories[category];
 const active=doc.coverChoice!=='default'&&art&&(!art.original||doc.body.includes(art.original));
 const current=active?art:state.coverLibrary?.[state.categoryDefaults?.[category]];
 setCover($('#cover-thumb'),current?.thumb,fallback);
 $('#choose-cover span').textContent=active?'更换封面':'上传封面';
 $('#reset-cover').hidden=!active;
 if($('#preview').hidden)return;
 $('#pvtitle').textContent=$('#title').value||'未命名文章';
 setCover($('#cover'),current?.large,fallback);
 if(renderedBody===doc.body)return;
 clearPreview();
 previewBody.innerHTML=DOMPurify.sanitize(md.render(doc.body),{FORBID_TAGS:['iframe'],ADD_ATTR:['playsinline','preload']});
 renderedBody=doc.body;
 for(const a of all('#pvtext a')){
  const video=parseVideo(a.getAttribute('href'));
  if(video&&(a.closest('.post-video')||(video.kind!=='local'&&a.textContent.startsWith('备用播放 · ')))){
   a.href=video.href;a.target='_blank';a.rel='noopener noreferrer'
  }else a.onclick=e=>e.preventDefault()
 }
}
function dirty(){
 changed=true;seq++;preview();clearTimeout(auto);
 if(client.paused)manualSave=true;
 if(manualSave){status(client.paused?'未保存，请登录':'待手动保存',true);return}
 status('待保存');auto=setTimeout(()=>save().catch(warn),900)
}
async function save(force=false,cover=null){
 clearTimeout(auto);
 while(pending)await pending;
 if(!changed&&!force)return;
 if(manualSave&&!force&&!client.paused)throw Error('请先检查内容并点击「存草稿」。');
 const n=seq,fields=read();status('正在保存…');
 // Commit the cover to the editor only after its draft revision has been accepted.
 if(cover)fields.coverChoice=cover.coverChoice;
 const task=api('save',{id:doc.id,rev:doc.rev,doc:fields}).then(r=>{
  doc.rev=r.rev;
  if(cover){doc.coverChoice=cover.coverChoice;doc.art=cover.art;preview()}
  if(n===seq){changed=manualSave=false;status('草稿已保存')}
  else status(manualSave?'待手动保存':'待保存',manualSave)
 }).catch(e=>{
  if(!cover)changed=true;
  if(changed){manualSave=true;clearTimeout(auto)}
  status(changed?'未保存，请重试':'封面未保存',true);throw e
 });
 pending=task;
 try{await task}finally{if(pending===task)pending=null}
}
async function uploadCover(file){
 if(file.size>8388608)throw Error('封面不能超过 8 MB');
 if(!file.size||(file.type&&!['image/jpeg','image/png','image/webp'].includes(file.type)))throw Error('请选择静态 JPG、PNG 或 WebP 图片。');
 const cover=await request(file,'/cover');
 if(typeof cover.coverChoice!=='string'||!/^[a-f0-9]{64}$/.test(cover.coverChoice)||!isMedia(cover.art?.large)||!isMedia(cover.art?.thumb))throw Error('封面处理失败，请重试。');
 return cover
}
$('#choose-cover').onclick=act(()=>$('#cover-file').click());
$('#cover-file').onchange=act(async e=>{
 const file=e.target.files[0];e.target.value='';
 if(!file)return;
 await guard(async()=>{
  note('正在处理封面…',30000);
  const cover=await uploadCover(file);
  await save(true,cover);
  note('封面已存入草稿，发布后生效。')
 })
});
$('#reset-cover').onclick=act(()=>guard(async()=>{
 if(!await dialog('恢复分类默认封面？','将使用当前分类的默认图，正文配图会保留。发布后才会更新博客。','恢复默认'))return;
 await save(true,{coverChoice:'default',art:null});
 note('已将分类默认封面存入草稿。')
}));
function setMode(m){
 mode=m;$('#raw').hidden=m!=='md';$('#rich').hidden=m!=='rich';
 for(const b of all('[data-m]'))b.classList.toggle('on',m===b.dataset.m);
 if(m==='rich'){
  editor?.destroy();$('#rich').replaceChildren();
  editor=new Editor({element:$('#rich'),extensions:[StarterKit.configure({link:{openOnClick:false,autolink:false},underline:false}),Markdown,VideoBlock,TableKit.configure({table:{resizable:false}}),Picture.configure({inline:true,allowBase64:false})],injectCSS:false,
   content:doc.body,contentType:'markdown',
   editorProps:{attributes:{'aria-label':'富文本正文'},handlePaste:(_,e)=>pasteImage(e),handleDrop:(_,e)=>dropImage(e)},
   onUpdate:({editor})=>{if(mode==='rich'){doc.body=editor.getMarkdown();dirty()}},
   onSelectionUpdate:()=>syncBar()});
 }else{$('#raw').value=doc.body}
 syncBar()
}
const commentSwitch=$('#allow-comments'),commentRetry=$('#comment-retry'),commentStatus=$('#comment-status');
const policyWrites=new Map();
async function commentPolicy(article,enabled){
 const slug=article.id,writing=typeof enabled==='boolean';
 commentSwitch.disabled=true;commentRetry.hidden=true;
 commentStatus.classList.remove('fail');
 commentStatus.textContent=writing?'正在更新…':'正在读取…';
 if(!writing){
  commentSwitch.checked=false;
  // Reopening this article must read the state after any outstanding write.
  if(policyWrites.has(slug))await policyWrites.get(slug).catch(()=>{});
  if(doc!==article)return
 }
 try{
  const body={action:'commentPolicy',slug};
  if(writing)body.enabled=enabled;
  const task=request(body,'/moderation',AbortSignal.timeout(10000));
  if(writing)policyWrites.set(slug,task);
  const result=await task;
  if(doc!==article)return;
  if(typeof result.enabled!=='boolean'||(writing&&result.enabled!==enabled))throw Error();
  commentSwitch.checked=result.enabled;commentSwitch.disabled=false;
  commentStatus.textContent=writing?(enabled?'已开启评论':'已关闭评论'):''
 }catch{
  if(doc!==article)return;
  // Restore the previous switch position. A disconnected write may have reached the server.
  if(writing)commentSwitch.checked=!enabled;
  commentStatus.classList.add('fail');
  commentStatus.textContent=writing?'未能确认更改，请重新读取。':'暂时无法读取评论设置。';
  commentRetry.hidden=false
 }finally{if(writing)policyWrites.delete(slug)}
}
commentSwitch.onchange=()=>{if(doc&&!commentSwitch.disabled)commentPolicy(doc,commentSwitch.checked)};
commentRetry.onclick=()=>{if(doc)commentPolicy(doc)};
async function start(d,m){
 doc=d;seq=0;changed=manualSave=false;$('#desk').hidden=true;$('#work').hidden=false;
 commentPolicy(d);
 $('#title').value=d.title;$('#category').value=d.category;$('#summary').value=d.summary;$('#summary').hidden=true;
 split(false);setMode(m);preview();status(d.rev?'草稿已保存':d.title?'修改会存为草稿':'新草稿');window.scrollTo(0,0);
 if(!d.title)$('#title').focus()
}
function split(on){
 $('#preview').hidden=!on;$('#paper').classList.toggle('split',on);$('#split').classList.toggle('on',on);if(on)preview();else clearPreview()
}
$('#split').onclick=()=>split($('#preview').hidden);$('#closeprev').onclick=()=>split(false);
for(const b of all('[data-m]'))b.onclick=()=>{if(b.dataset.m!==mode)setMode(b.dataset.m);if(innerWidth<=840)split(false)};
$('#raw').oninput=e=>{doc.body=e.target.value;dirty()};
for(const q of ['#title','#category','#summary'])$(q).oninput=dirty;
$('#details').onclick=()=>{$('#summary').hidden=!$('#summary').hidden;if(!$('#summary').hidden)$('#summary').focus()};
$('#save').onclick=act(async()=>{await save(true);note('草稿已保存')});
async function leave(){
 clearTimeout(auto);clearPreview();editor?.destroy();editor=null;doc=null;changed=false;$('#work').hidden=true;$('#desk').hidden=false;select('all');await load()
}
$('#back').onclick=act(()=>guard(async()=>{await save();await leave()}));
function checkPrivateVideo(text){
 if(/\/blog\/media\/[a-f0-9]{64}\.(?:mp4|webm)/i.test(text))throw Error('上传的视频仅供私密预览。请替换为视频平台链接或移除视频后再发布。')
}
$('#publish').onclick=act(()=>guard(async()=>{
 const d=read();if(!d.title.trim()||!d.body.trim())throw Error('请先填写标题和正文。');
 await save(true);
 checkPrivateVideo([d.title,d.body,d.summary].join('\n'));
 const excerpt=d.body.replace(/<[^>]+>/g,' ').replace(/(\x60{3}|~~~)[\s\S]*?\1/g,' ').replace(/(?:!\[.*?\]|@\[视频\]|\[备用播放 · [^\]]+\])\(.*?\)/g,'').replace(/[#*>\x60~_]/g,'').replace(/\s+/g,' ').trim().slice(0,68);
 const fields=await dialog('发布到公开博客？',d.title+'\n请确认正文、图片、代码和下方摘要不含私人资料。','确认发布',[['textarea','首页摘要',d.summary||excerpt||'代码笔记',180]]);
 if(!fields)return;
 if(!fields[0])throw Error('请填写摘要。');
 checkPrivateVideo(fields[0]);
 $('#summary').value=fields[0];dirty();
 await save();status('正在发布…');note('正在构建并校验…',120000);
 try{await api('publish',{id:doc.id,rev:doc.rev});await leave();note('文章已发布')}catch(e){status('请检查发布状态',true);throw e}
}));
window.addEventListener('beforeunload',e=>{if(changed||pending||videoRequest){e.preventDefault();e.returnValue=''}});
document.addEventListener('keydown',e=>{
 if($('#modal').open||categoryModal.open||videoDialog.open||sessionDialog.open)return;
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
const videoDialog=$('#video-upload'),videoFile=$('#video-file'),videoStatus=$('#video-status'),progress=$('#video-progress');
let videoRequest,videoRange;
function addVideo(video,backup){
 if(mode==='rich'){
  if(!insertVideo(editor,video.href,backup?.href))throw Error('请将光标移到正文段落再插入视频。')
 }else{
  const t=$('#raw'),block='@[视频]('+video.href+')'+(backup?'\n\n[备用播放 · '+backup.label+']('+backup.href+')':'');
  const [start,end]=videoRange,before=start?'\n\n':'',after=end<t.value.length?'\n\n':'\n';
  t.setRangeText(before+block+after,start,end,'end');
  doc.body=t.value;dirty();t.focus()
 }
}
function videoTool(label,icon,fn){
 const b=button(label,icon,async()=>{
  if(mode==='rich'&&editor.isActive('codeBlock'))throw Error('请将光标移到代码块外再插入视频。');
  // Native dialogs can reset the textarea selection as focus returns.
  if(mode==='md')videoRange=[$('#raw').selectionStart,$('#raw').selectionEnd];
  await fn()
 });
 b.className='video-tool';b.append(label);b.onmousedown=e=>e.preventDefault();$('#bar').append(b)
}
videoTool('上传视频',FileVideo,()=>{
 videoFile.value='';videoStatus.hidden=true;progress.hidden=true;videoDialog.showModal()
});
videoTool('嵌入视频',Clapperboard,async()=>{
 const answer=dialog('嵌入视频','粘贴 YouTube、哔哩哔哩或抖音的视频页面链接。读者点击播放后才会连接平台。可另填一个备用播放链接。','插入视频',
  [['input','视频链接','',4096],['input','备用播放链接（可选）','',4096]]);
 const [main,other]=all('#extra input');
 other.required=false;
 function validate(){
  const video=parseVideo(main.value.trim()),backup=parseVideo(other.value.trim());
  main.setCustomValidity(!video||video.kind==='local'?'请输入支持的视频平台链接。':'');
  other.setCustomValidity(!other.value.trim()?'':!backup||backup.kind==='local'?'请输入支持的平台链接，或留空。':backup.href===video?.href?'备用链接需与主链接不同。':'')
 }
 main.oninput=other.oninput=validate;validate();
 const fields=await answer;
 if(!fields)return;
 const video=parseVideo(fields[0]),backup=parseVideo(fields[1]);
 if(!video||video.kind==='local'||(fields[1]&&(!backup||backup.kind==='local'||backup.href===video.href)))throw Error('请检查视频链接。');
 addVideo(video,backup)
});
function videoProgress(value,message){
 if(value==null)progress.removeAttribute('value');else progress.value=value;
 videoStatus.textContent=message+(value>0&&value<100?' · '+value+'%':'')
}
$('#video-cancel').onclick=()=>{videoRequest?.abort();videoDialog.close()};
videoDialog.oncancel=()=>videoRequest?.abort();
$('#video-form').onsubmit=async e=>{
 e.preventDefault();
 const file=videoFile.files[0],submit=$('#video-form button[type=submit]');
 if(!file||locked)return;
 const type=/\.mp4$/i.test(file.name)?'video/mp4':/\.webm$/i.test(file.name)?'video/webm':'';
 videoStatus.hidden=false;
 await guard(async()=>{
  videoFile.disabled=submit.disabled=true;progress.hidden=false;progress.value=0;
  videoRequest=new AbortController();
  try{
   const result=await sendVideo(file,type,request,videoRequest.signal,videoProgress);
   if(videoRequest.signal.aborted||!videoDialog.open)return;
   const video=parseVideo(result.src);
   if(video?.kind!=='local')throw Error('视频上传失败，请检查格式和大小。');
   addVideo(video);videoDialog.close();
   await save();note('视频已存入草稿，仅供私密预览。')
  }catch(error){
   if(videoRequest.signal.aborted)return;
   if(videoDialog.open)videoStatus.textContent=error.message;
   else warn(error)
  }finally{
   videoRequest=null;videoFile.disabled=submit.disabled=false;progress.hidden=true
  }
 })
};
async function upload(file){
 if(file.size>8388608)throw Error('图片不能超过 8 MB');
 const id=doc.id;note('正在处理图片…',25000);
 const r=await request(file,'/image');
 if(doc?.id!==id)return;
 if(mode==='rich')editor.chain().focus().setImage({src:r.src,alt:'配图'}).run();
 else insert('\n![配图]('+r.src+')\n');
 note('已插入图片，发布前仅自己可见')
}
function pasteImage(e){const f=e.clipboardData?.files?.[0];if(!f)return false;e.preventDefault();upload(f).catch(warn);return true}
function dropImage(e){const f=e.dataTransfer?.files?.[0];if(!f)return false;e.preventDefault();upload(f).catch(warn);return true}
$('#raw').onpaste=pasteImage;$('#raw').ondrop=dropImage;
$('#pic').onchange=act(async e=>{const file=e.target.files[0];e.target.value='';if(file)await upload(file)});
guard(load).catch(warn);
