const el=<T extends HTMLElement=HTMLElement>(q:string)=>document.querySelector<T>(q)!;
const all=(q:string)=>[...document.querySelectorAll<HTMLElement>(q)];
const dialog=el<HTMLDialogElement>('dialog'), input=el<HTMLInputElement>('input');
const results=all('.results a');
function search(){
 const query=input.value.trim().toLowerCase();
 for(const link of results)link.hidden=!(link.textContent+' '+link.dataset.info).toLowerCase().includes(query);
 el('.results p').hidden=results.some(link=>!link.hidden)
}
function openSearch(){input.value='';search();dialog.showModal();input.focus()}
el('#find').hidden=false;
el('#find').onclick=openSearch;
input.oninput=search;
input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)results.find(a=>!a.hidden)?.click()};
el('#close').onclick=()=>dialog.close();
dialog.onclick=e=>{if(e.target===dialog&&!(dialog.matches(':hover')))dialog.close()};
document.addEventListener('keydown',e=>{
 if(!dialog.open&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key==='/'){e.preventDefault();openSearch()}
});
const progress=el<HTMLProgressElement>('progress');
if(progress){
 const update=()=>{progress.value=scrollY/Math.max(1,document.documentElement.scrollHeight-innerHeight)};
 update();addEventListener('scroll',update,{passive:true});addEventListener('resize',update)
}
const canvas=el<HTMLCanvasElement>('canvas');
if(canvas){
 el('.filters').hidden=false;
 const tabs=all('.filters button');
 for(const b of tabs)b.onclick=()=>{
   for(const tab of tabs)tab.setAttribute('aria-pressed',String(tab===b));
   for(const card of all('.card'))card.hidden=b!==tabs[0]&&card.dataset.group!==b.textContent
 };
 const ctx=canvas.getContext('2d');
 if(ctx)harbour(ctx)
}
function harbour(ctx:CanvasRenderingContext2D){
 const button=el('#motion'),reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let stopped=reduced.matches,visible=false,frame=0,last=0,w=0,h=0,k=0,left=0,top=0;
 try{if(localStorage.getItem('naiwa:still')==='yes')stopped=true}catch{}
 const light=Array.from({length:125},()=>[Math.random()*1672,Math.random()*300,Math.random()*6.28]);
 const glints=Array.from({length:200},()=>[Math.random()*1100,579+Math.random()*104,Math.random()*6.28]);
 function size(){
   w=canvas.clientWidth;h=canvas.clientHeight;
   const d=Math.min(devicePixelRatio,1.6);
   canvas.width=w*d;canvas.height=h*d;
   const [x,y]=getComputedStyle(el('.scenery')).backgroundPosition.split(' ').map(s=>parseFloat(s)/100);
   k=Math.max(w/1672,h/941);left=(w-1672*k)*x;top=(h-941*k)*y;
   ctx.setTransform(d*k,0,0,d*k,d*left,d*top)
 }
 function draw(ms:number){
   frame=requestAnimationFrame(draw);
   if(ms-last<33)return;
   last=ms;
   const t=ms/1000;
   ctx.clearRect(-left/k,-top/k,w/k,h/k);
   const daytime=document.documentElement.dataset.theme==='light';
   ctx.fillStyle='#fff6d6';
   if(!daytime)for(const [x,y,a] of light){
    ctx.globalAlpha=.46+.43*Math.sin(t*(.9+a/7)+a);
    const r=a>5.8?2.6:1.45;
    ctx.fillRect(x,y,r,r);
    if(a>5.94){ctx.fillRect(x-4,y+1,11,1);ctx.fillRect(x+1,y-4,1,11)}
   }
   for(const [x,y,a] of glints){
    if(x>573&&x<705&&y<635||x<590&&y>639)continue;
    ctx.globalAlpha=.22+.21*Math.sin(t*2.6+a+y);
    ctx.fillStyle=daytime?'#ffffff':a>3?'#ffd696':'#99ddff';
    ctx.fillRect(x+5*Math.sin(t+a),y,3+a*2,1.6)
   }
   const phase=(t+7)%11;
   if(!daytime&&phase<1.35){
    const x=1230-540*phase,y=55+148*phase;
    const tail=ctx.createLinearGradient(x,y,x+136,y-37);
    tail.addColorStop(0,'#fffce4');tail.addColorStop(1,'#d4eaff00');
    ctx.strokeStyle=tail;ctx.lineWidth=2.2;ctx.globalAlpha=Math.sin(phase/1.35*Math.PI);
    ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+136,y-37);ctx.stroke()
   }
 }
 function sync(){
  cancelAnimationFrame(frame);
  document.documentElement.classList.toggle('still',stopped);
  const label=stopped?'开启动效':'暂停动效';
  button.title=label;button.setAttribute('aria-label',label);
  if(!stopped&&visible&&!document.hidden)frame=requestAnimationFrame(draw);
  else ctx.clearRect(-left/k,-top/k,w/k,h/k)
 }
 size();new ResizeObserver(size).observe(canvas);
 new IntersectionObserver(([e])=>{visible=e.isIntersecting;sync()}).observe(canvas);
 document.addEventListener('visibilitychange',sync);
 reduced.onchange=()=>{stopped=reduced.matches;sync()};
 button.hidden=false;button.onclick=()=>{
  stopped=!stopped;try{localStorage.setItem('naiwa:still',stopped?'yes':'no')}catch{}sync()
 };
 sync()
}
for(const button of document.querySelectorAll<HTMLButtonElement>('.copycode')){
 const code=button.closest('.snippet')!.querySelector('code')!;
 button.hidden=false;
 button.onclick=async()=>{
  try{
   await navigator.clipboard.writeText(code.textContent||'');
   button.textContent='已复制';
  }catch{
   const range=document.createRange();range.selectNodeContents(code);
   const selection=getSelection();selection?.removeAllRanges();selection?.addRange(range);
   button.textContent='已选中，请手动复制';
  }
  setTimeout(()=>button.textContent='复制代码',2000)
 };
}
// Browsing a list only reads totals. A foreground article may also qualify as a view.
function showReads(nodes:HTMLElement[]){
 const slug=nodes.find(n=>n.dataset.detail==='yes')?.dataset.reads;
 const format=new Intl.NumberFormat('zh-CN');
 let sequence=0, timer=0, recorded=false;
 async function refresh(article?:string){
  const current=++sequence;
  try{
   const res=await fetch('/blog/reads',{
    credentials:'omit',cache:'no-store',mode:'same-origin',redirect:'error',
    headers:article?{'X-Naiwa-Article':article}:{},signal:AbortSignal.timeout(4000)
   });
   if(!res.ok)return;
   const totals=await res.json();
   if(current!==sequence)return;
   for(const node of nodes){
    const count=totals[node.dataset.reads!];
    if(!Number.isSafeInteger(count)||count<0)continue;
    const number=format.format(count);
    node.querySelector('span')!.textContent=number+(node.dataset.detail?' 次阅读':'');
    node.setAttribute('aria-label',number+' 次阅读');
    node.title=number+' 次阅读 · 每篇每天去重，详见「关于」';
    node.hidden=false
   }
  }catch{/* A statistics outage must not affect reading. */}
 }
 function stop(){clearTimeout(timer)}
 function schedule(){
  stop();
  if(!slug||recorded||document.visibilityState!=='visible')return;
  timer=window.setTimeout(()=>{
   if(document.visibilityState!=='visible')return;
   recorded=true;
   void refresh(slug)
  },5000)
 }
 if(slug)document.addEventListener('visibilitychange',schedule);
 addEventListener('pagehide',stop);
 addEventListener('pageshow',e=>{if(e.persisted){recorded=false;void refresh();schedule()}});
 void refresh();schedule()
}
const readNodes=all('[data-reads]');
if(readNodes.length)showReads(readNodes);

const minute=60_000, hour=60*minute;
function editLabel(age:number){
 const hours=Math.floor(age/hour), days=Math.floor(hours/24);
 if(age<minute)return '刚刚编辑';
 const parts=[];
 if(days)parts.push(days+' 天');
 if(hours%24)parts.push(hours%24+' 小时');
 if(!hours)parts.push(Math.floor(age/minute)+' 分钟');
 return '上次编辑于 '+parts.join(' ')+'前';
}
function showEditTimes(elements:HTMLTimeElement[]){
 const entries=elements.map(node=>({node,at:Date.parse(node.dateTime)})).filter(e=>Number.isFinite(e.at));
 let timer=0;
 function update(){
  clearTimeout(timer);
  if(document.hidden||!entries.length)return;
  const now=Date.now();
  let delay=hour;
  for(const {node,at} of entries){
   const age=now-at;
   // If the reader's clock is behind, keep an absolute time until it catches up.
   if(age<0){
    node.textContent='上次编辑于 '+node.title;
    delay=Math.min(delay,-age);
    continue;
   }
   const text=editLabel(age);
   if(node.textContent!==text)node.textContent=text;
   const unit=age<hour?minute:hour;
   delay=Math.min(delay,unit-age%unit);
  }
  timer=window.setTimeout(update,delay);
 }
 document.addEventListener('visibilitychange',update);
 addEventListener('pageshow',update);
 addEventListener('pagehide',()=>clearTimeout(timer));
 update();
}
const editTimes=[...document.querySelectorAll<HTMLTimeElement>('time[data-edited]')];
if(editTimes.length)showEditTimes(editTimes);
export {};
