// Comments are untrusted plain text. Only validated article slugs become links.
function element(tag,text,cls){
 const el=document.createElement(tag);
 if(text!=null)el.textContent=text;
 if(cls)el.className=cls;
 return el
}
function button(label,handler,cls){
 const b=element('button',label,cls);b.type='button';b.onclick=handler;return b
}
const statuses={pending:'待审核',approved:'已通过',hidden:'已隐藏'};
const actions={pending:'重新审核',approved:'通过',hidden:'隐藏'};
const dateFormat=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',dateStyle:'short',timeStyle:'short'});
function articleLink(slug){
 const base=document.querySelector('#site')?.href;
 if(!/^[a-z0-9-]{1,64}$/.test(slug)||!base?.startsWith('https://'))return element('span',slug);
 const a=element('a',slug+' ↗');
 a.href=new URL('/blog/'+slug+'/',base).href;a.target='_blank';a.rel='noopener noreferrer';
 return a
}

export function setupModeration({request,note}){
 const trigger=document.querySelector('#moderation');
 const modal=element('dialog',null,'moderation');
 modal.setAttribute('aria-label','评论管理');
 const header=element('header');
 header.append(element('h2','评论管理'),button('关闭',()=>modal.close()));
 const modePanel=element('section',null,'mod-mode');
 const modeLabel=element('strong'),modeInfo=element('small');
 const choice=button('切换审核方式',()=>{
  if(mode==='auto')changeMode('manual');
  else{confirm.hidden=false;cancel.focus()}
 });
 const modeText=element('div');modeText.append(modeLabel,modeInfo);
 modePanel.append(modeText,choice);
 const confirm=element('div',null,'mod-confirm');
 const cancel=button('取消',()=>{confirm.hidden=true;choice.focus()});
 confirm.append(element('strong','自动放行后，新评论无需审核就会公开，可能出现垃圾信息。'),cancel,
  button('确认自动放行',()=>changeMode('auto'),'primary'));
 confirm.hidden=true;
 const filters=element('div',null,'mod-filters');
 const tabs=new Map();
 for(const key of [...Object.keys(statuses),'all']){
  const b=button(statuses[key]||'全部',()=>refresh(key,[]));
  tabs.set(key,b);filters.append(b)
 }
 filters.append(button('刷新',()=>refresh(status,[])));
 const feedback=element('div',null,'mod-feedback');feedback.setAttribute('role','status');
 const list=element('div',null,'mod-list');
 const pager=element('footer');
 const previous=button('上一页',()=>refresh(status,pages.slice(0,-1)));
 const next=button('下一页',()=>refresh(status,[...pages,last]));
 const page=element('span');
 pager.append(previous,page,next);
 modal.append(header,modePanel,confirm,filters,feedback,list,pager);document.body.append(modal);
 let status='pending',mode,pages=[],last,busy=false;
 const call=body=>request(body,'/moderation');
 function changeMode(value){
  return refresh(status,pages,{action:'mode',mode:value})
 }
 function confirmDelete(comment){
  if(busy)return;
  const {id,created}=comment;
  if(!Number.isSafeInteger(id)||id<1||typeof created!=='string'||!created.trim()){
   feedback.textContent='无法确认这条评论，请刷新后重试。';return
  }
  const dialog=element('dialog',null,'mod-delete-dialog');
  dialog.setAttribute('aria-label','永久删除评论');
  const author=element('p');
  author.append(element('bdi',comment.name||'访客'),' · ',element('bdi',comment.slug));
  const buttons=element('div',null,'row');
  const back=button('取消',()=>dialog.close());
  back.autofocus=true;
  buttons.append(back,button('确认永久删除',()=>dialog.close('delete'),'mod-danger'));
  dialog.append(element('h2','永久删除这条评论？'),author,element('blockquote',comment.body),
   element('p','删除后无法恢复。若只想暂时移出公开列表，请使用「隐藏」。'),buttons);
  dialog.onclose=()=>{
   dialog.remove();
   if(dialog.returnValue==='delete'&&modal.open)refresh(status,pages,{action:'delete',id,created})
  };
  document.body.append(dialog);dialog.showModal()
 }
 function card(comment){
  const card=element('article'),line=element('div',null,'mod-line');
  const picture=element('span',null,'mod-avatar');
  picture.dataset.avatar=String(Number.isInteger(comment.avatar)&&comment.avatar>=0&&comment.avatar<6?comment.avatar:0);
  picture.setAttribute('aria-hidden','true');
  line.append(picture);
  const created=new Date(comment.created);
  line.append(element('bdi',comment.name||'访客'));
  if(/^\d{6,}$/.test(comment.discriminator))line.append(element('small','#'+comment.discriminator));
  line.append(element('time',Number.isNaN(+created)?'':dateFormat.format(created)),
   element('span',statuses[comment.status],'badge '+comment.status));
  const source=element('div',null,'mod-source');source.append('所属文章　',articleLink(comment.slug));
  const tools=element('div',null,'mod-actions');
  tools.append(button('删除',()=>confirmDelete(comment),'mod-delete'));
  for(const target of ['approved','hidden','pending']){
   if(comment.status===target)continue;
   tools.append(button(actions[target],()=>refresh(status,pages,{action:'moderate',id:comment.id,status:target}),
    target==='approved'?'primary':''))
  }
  card.append(line,source);
  if(comment.email){
   const contact=element('details',null,'mod-email');
   contact.append(element('summary','查看邮箱（仅博主可见）'),element('bdi',comment.email));
   card.append(contact)
  }
  card.append(element('p',comment.body),tools);
  return card
 }
 async function refresh(filter,cursors,update){
  if(busy)return;
  busy=true;trigger.disabled=true;confirm.hidden=true;
  modal.setAttribute('aria-busy','true');feedback.textContent=update?'正在保存…':'正在读取评论…';
  for(const b of modal.querySelectorAll('button:not(header button)'))b.disabled=true;
  let saved=false;
  try{
   if(update){
    if(!(await call(update)).ok)throw Error('操作未完成。');
    saved=true
   }
   const load=()=>call({action:'list',status:filter,before:cursors.at(-1)});
   let data=await load();
   if(!data.comments.length&&cursors.length){
    cursors=cursors.slice(0,-1);data=await load()
   }
   if(!modal.open)return;
   status=filter;mode=data.mode;pages=cursors;
   modeLabel.textContent=mode==='auto'?'自动放行':'先审后发';
   modeInfo.textContent='只影响新评论，既有评论保持原状态。';
   modePanel.hidden=false;choice.textContent=mode==='auto'?'改为先审后发':'改为自动放行';
   for(const [key,b] of tabs){
    const n=key==='all'?Object.keys(statuses).reduce((sum,k)=>sum+data.counts[k],0):data.counts[key];
    b.textContent=(statuses[key]||'全部')+' '+n;
    b.setAttribute('aria-pressed',String(key===status))
   }
   const rows=data.comments.filter(c=>Object.hasOwn(statuses,c.status));
   list.replaceChildren(...rows.map(card));list.scrollTop=0;
   feedback.textContent=(saved?(update.action==='delete'?'评论已删除。':'已保存。'):'')+
    (rows.length?'':'暂无'+(statuses[status]||'')+'评论。');
   last=data.comments.at(-1)?.id;
   previous.hidden=!pages.length;next.hidden=!data.more||last==null;
   page.textContent='第 '+(pages.length+1)+' 页';pager.hidden=previous.hidden&&next.hidden
  }catch(error){
   const msg=(saved?'更改已保存，列表刷新失败。':'')+error.message;
   if(modal.open)feedback.textContent=msg;else note(msg)
  }finally{
   modal.removeAttribute('aria-busy');trigger.disabled=false;busy=false;
   for(const b of modal.querySelectorAll('button'))b.disabled=false
  }
 }
 trigger.onclick=()=>{
  list.replaceChildren();pager.hidden=modePanel.hidden=true;
  modal.showModal();refresh('pending',[])
 }
}
