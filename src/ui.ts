const el=<T extends HTMLElement=HTMLElement>(q:string)=>document.querySelector<T>(q)!;
const all=(q:string)=>[...document.querySelectorAll<HTMLElement>(q)];
const dialog=el<HTMLDialogElement>('dialog'), input=el<HTMLInputElement>('dialog input');
const results=all('.results a');
function search(){
 const words=input.value.trim().toLowerCase().split(/\s+/);
 for(const link of results){
  const text=(link.textContent+' '+link.dataset.info).toLowerCase();
  link.hidden=!words.every(word=>text.includes(word))
 }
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
 if(e.isComposing||e.target instanceof Element&&e.target.closest('input,textarea,select,[contenteditable]'))return;
 if(!dialog.open&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key==='/'){e.preventDefault();openSearch()}
});
const progress=el<HTMLProgressElement>('progress');
if(progress)trackReading(progress);
const canvas=el<HTMLCanvasElement>('canvas');
if(canvas){
 el('.filters').hidden=false;
 const tabs=all('.filters button');
 for(const b of tabs)b.onclick=()=>{
   for(const tab of tabs)tab.setAttribute('aria-pressed',String(tab===b));
   for(const card of all('.card'))card.hidden=b!==tabs[0]&&card.dataset.group!==b.textContent
 };

 startHarbour(canvas,el('.scenery'),el<HTMLButtonElement>('#motion'));
} else {
 try {document.documentElement.classList.toggle('still',localStorage.getItem('naiwa:still')==='yes');} catch {}
}
revealOnScroll('.card,.entry,.prose > *,.next,.about > p');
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
// Apply a small, bounded popularity boost only to pre-selected articles.
function readingScore(content:number, count:unknown){
  const n=typeof count==='number' && Number.isSafeInteger(count) && count>0 ? count : 0;
  return content * (1 + .12 * Math.min(1,Math.log1p(n)/Math.log(101)));
}
function orderRelated(totals:Record<string,unknown>){
  for(const list of all('[data-related]')){
    if(list.matches(':focus-within'))continue;
    const links = [...list.querySelectorAll<HTMLAnchorElement>('[data-candidate]')];
    const score = (a:HTMLAnchorElement)=>readingScore(Number(a.dataset.score),totals[a.dataset.candidate!]);
    const ranked = [...links].sort((a,b)=>score(b)-score(a));
    if(ranked.every((a,i)=>a===links[i]))continue;
    ranked.forEach((a,i)=>{a.hidden=i>=3});
    list.replaceChildren(...ranked);
  }
}

type HomePost = {slug:string; date:string; category:string; ai:boolean};
type Totals = Record<string,unknown>;
type PlaySnapshot = {plays?: Totals; rounded?: string[]; asOf?:string; asOfByPost?: Record<string,string>};

function homeMetric(value:unknown){
  return typeof value==='number' && Number.isSafeInteger(value) && value>=0 ? value : undefined;
}

// Compare unlike metrics on separate scales, using only published cards. Missing
// counts cannot earn points. Reweight globally if the site lacks a whole metric.
function rankHome(posts:HomePost[],reads:Totals,plays:Totals={},now=Date.now()):string[]{
  const day=86400000, today=Math.floor((now+8*3600000)/day);
  let maxReads=0,maxPlays=0;
  const seen=new Set<string>();
  const candidates=posts.flatMap(({slug,date,category,ai})=>{
    if(!slug||seen.has(slug))return [];
    seen.add(slug);
    const r=Math.log1p(homeMetric(reads[slug])??0);
    const p=Math.log1p(homeMetric(plays[slug])??0);
    if(!r&&!p)return [];
    maxReads=Math.max(maxReads,r);
    maxPlays=Math.max(maxPlays,p);
    const stamp=Date.parse(date+'T00:00:00Z');
    const valid=Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===date;
    const published=valid?Math.min(today,stamp/day):-Infinity;
    const freshness=2**(-(today-published)/90);
    return [{slug,category,ai,r,p,published,freshness}];
  });
  const weight=(maxReads?55:0)+(maxPlays?30:0)+15;
  const pool=candidates.map(item=>({
    ...item, score:(55*item.r/(maxReads||1)+30*item.p/(maxPlays||1)+15*item.freshness)/weight
  }));
  const selected:string[]=[], groups=new Map<string,number>();
  let includedAI=false;
  for(let n=0;n<3;n++){
    let winner:typeof pool[number]|undefined, best=-1;
    for(const post of pool){
      if(selected.includes(post.slug)||(includedAI&&post.ai))continue;
      const score=post.score*.92**(groups.get(post.category)??0);
      if(!winner||score>best||(score===best&&(post.published>winner.published||
        (post.published===winner.published&&post.slug<winner.slug)))){
        winner=post;
        best=score;
      }
    }
    if(!winner)break;
    selected.push(winner.slug);
    groups.set(winner.category,(groups.get(winner.category)??0)+1);
    includedAI ||= winner.ai;
  }
  return selected;
}

function setFeatured(section:HTMLElement,items:HTMLAnchorElement[]){
  section.querySelector<HTMLElement>('.featured-list')!.replaceChildren(...items);
  section.hidden=!items.length;
  section.removeAttribute('aria-busy');
  section.removeAttribute('data-loading');
}

function showFeatured(totals:Totals,snapshot:PlaySnapshot){
  const section=document.querySelector<HTMLElement>('.featured');
  if(!section||section.matches(':focus-within'))return;
  const cards=new Map<string,HTMLAnchorElement>();
  const posts:HomePost[]=[];
  for(const card of document.querySelectorAll<HTMLAnchorElement>('#articles .grid > a.card')){
    const slug=card.querySelector<HTMLElement>('[data-reads]')?.dataset.reads;
    if(!slug||cards.has(slug)||card.getAttribute('href')!=='/blog/'+slug+'/')continue;
    cards.set(slug,card);
    posts.push({slug,date:card.querySelector<HTMLTimeElement>('.meta time')?.dateTime??'',
      category:card.dataset.group??'',ai:!!card.querySelector('.ai-label')});
  }
  const plays=snapshot.plays??{};
  const picks=rankHome(posts,totals,plays);
  const format=new Intl.NumberFormat('zh-CN');
  const items=picks.map(slug=>{
    const source=cards.get(slug)!;
    const link=document.createElement('a');
    link.href=source.href;
    const cover=source.querySelector<HTMLImageElement>('.picture img');
    if(cover){
      const img=cover.cloneNode(false) as HTMLImageElement;
      img.loading='eager';
      link.append(img);
    }
    const text=document.createElement('span');
    text.className='featured-text';
    const kind=document.createElement('span');
    const category=source.querySelector('.meta strong'), ai=source.querySelector('.ai-label');
    if(category)kind.append(category.cloneNode(true));
    if(ai)kind.append(ai.cloneNode(true));
    const title=document.createElement('strong');
    title.textContent=source.querySelector('h3')!.textContent;
    const stats=document.createElement('span');
    stats.className='featured-stats';
    const add=(label:string)=>{
      const value=document.createElement('span');
      value.textContent=label;
      stats.append(value);
    };
    const count=homeMetric(totals[slug]), views=homeMetric(plays[slug]);
    if(count!==undefined)add('阅读 '+format.format(count));
    if(views!==undefined){
      const rounded=Array.isArray(snapshot.rounded)&&snapshot.rounded.includes(slug);
      add('抖音播放 '+(rounded?'约 ':'')+format.format(views));
      const date=snapshot.asOfByPost?.[slug]??snapshot.asOf;
      if(date)stats.title='抖音数据截至 '+date;
    }
    text.append(kind,title,stats);
    link.append(text);
    return link;
  });
  setFeatured(section,items);
}

function showSite(site:Record<string,number|string>){
 const panel=document.querySelector<HTMLElement>('.site-stats');
 if(!panel||!site||!['online','today','measured','total','estimate','initialReads','initialPlays'].every(k=>Number.isSafeInteger(site[k])&&Number(site[k])>=0))return;
 const n=(x:string|number)=>Number(x).toLocaleString('zh-CN');
 for(const node of panel.querySelectorAll<HTMLElement>('[data-stat]')){
  const key=node.dataset.stat!;
  node.textContent=(key==='total'&&site.estimate?'约 ':'')+n(site[key]);
 }
 panel.querySelector<HTMLElement>('[data-estimated]')!.hidden=!site.estimate;
 const history=site.estimate?'历史基数约 '+n(site.estimate)+' 人次。抖音播放 '+n(site.initialPlays)+' ÷ 2（四舍五入）+ 博客阅读 '+n(site.initialReads)+'。':'';
 panel.querySelector('[data-breakdown]')!.textContent=history+'自 '+site.start+' 起，本站累计新增 '+n(site.measured)+' 人次。按香港时间，同一 IP 每天全站只计一次。在线人数统计近 2 分钟的前台访客。';
 panel.hidden=false
}

// Only visible pages send a heartbeat. The old flat response still works during a rollout.
function showReads(nodes:HTMLElement[]){
 const slug=nodes.find(n=>n.dataset.detail==='yes')?.dataset.reads;
 const format=new Intl.NumberFormat('zh-CN');
 let sequence=0,timer=0,heartbeat=0,recorded=false,ranked=false;
 async function refresh(article?:string,pulse=false){
  if(document.visibilityState!=='visible')return;
  const current=++sequence;
  const headers:Record<string,string>={'X-Naiwa-Stats':pulse?'pulse':'visit'};
  if(article)headers['X-Naiwa-Article']=article;
  try{
   // Only reveal placeholders once this module actually requests the first snapshot.
   if(!slug&&!pulse)document.querySelector('.featured[aria-busy="true"]')?.setAttribute('data-loading','');
   const res=await fetch('/blog/reads',{
    credentials:'omit',cache:'no-store',mode:'same-origin',redirect:'error',
    headers,signal:AbortSignal.timeout(4000)
   });
   if(!res.ok)throw Error();
   const data=await res.json();
   if(current!==sequence||!data||typeof data!=='object')return;
   if(pulse){showSite(data);return}
   showSite(data.site);
   const totals=data.reads&&typeof data.reads==='object'?data.reads:data;
   if(!slug)showFeatured(totals,data);
   if(slug&&!ranked){
    orderRelated(totals);
    ranked=true
   }
   for(const node of nodes){
    const key=node.dataset.reads!, count=totals[key], plays=data.plays?.[key];
    if(!Number.isSafeInteger(count)||count<0)continue;
    const both=Number.isSafeInteger(plays)&&plays>=0&&Number.isSafeInteger(count+plays);
    const approx=both&&data.rounded?.includes(key)?'约 ':'';
    const number=format.format(count);
    const label=both?'阅读与播放 '+approx+format.format(count+plays):number+' 次阅读';
    const split=node.querySelector('small')!;
    split.hidden=!both;
    split.textContent=both?'博客 '+number+' · 抖音 '+approx+format.format(plays):'';
    node.querySelector('span')!.textContent=label;
    node.setAttribute('aria-label',both?label+'，'+split.textContent:label);
    node.title=both?split.textContent+'（抖音数据截至 '+(data.asOfByPost?.[key]??data.asOf)+'）':label+' · 每篇每天去重，详见「关于」';
    node.hidden=false
   }
  }catch{
   if(current===sequence)el('.site-stats').hidden=true
  }finally{
   // Settle a failed first visit without clearing valid picks on later failures.
   if(!slug&&!pulse&&current===sequence){
    const pending=document.querySelector<HTMLElement>('.featured[aria-busy="true"]');
    if(pending)setFeatured(pending,[]);
   }
  }
 }
 function stop(){clearTimeout(timer);clearInterval(heartbeat)}
 function schedule(){
  stop();
  if(document.visibilityState!=='visible')return;
  void refresh();
  heartbeat=window.setInterval(()=>void refresh(undefined,!el('.site-stats').hidden),45000);
  if(!slug||recorded)return;
  timer=window.setTimeout(()=>{
   if(document.visibilityState!=='visible')return;
   recorded=true;
   void refresh(slug)
  },5000)
 }
 document.addEventListener('visibilitychange',schedule);
 addEventListener('pagehide',stop);
 addEventListener('pageshow',e=>{if(e.persisted){recorded=false;schedule()}});
 schedule()
}
showReads(all('[data-reads]'));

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
function trackReading(progress: HTMLProgressElement) {
  const meter = el<HTMLAnchorElement>('.read-meter');
  const percent = el('.read-meter b');
  const arc = document.querySelector<SVGCircleElement>('.read-meter .arc')!;
  const links = all('.chapters a');
  const sections = links.map(link => document.getElementById(link.getAttribute('href')!.slice(1))!);
  let active = 0, value = -1, pending = false;
  meter.hidden = false;
  function update() {
    pending = false;
    const remaining = document.documentElement.scrollHeight - innerHeight;
    const fraction = remaining <= 0 ? 1 : Math.max(0, Math.min(1, scrollY / remaining));
    const line = innerHeight * (.4 + .25 * fraction ** 4);
    let current = 0;
    for (let i = 1; i < sections.length; i++) {
      if (sections[i].getBoundingClientRect().top > line) break;
      current = i;
    }
    // Short posts can have several links that all land at the same scroll limit.
    // Honour an explicit anchor there instead of jumping to the next article link.
    if (remaining - scrollY < 2) {
      const target = links.findIndex(link => link.getAttribute('href') === location.hash);
      current = target > 0 && sections[target].getBoundingClientRect().top >= -2
        ? target : sections.length - 1;
    }
    if (current !== active) {
      links[active].removeAttribute('aria-current');
      active = current;
      links[active].setAttribute('aria-current','location');
    }
    progress.value = fraction;
    const next = Math.round(fraction * 100);
    if (next !== value) {
      value = next;
      percent.textContent = value + '%';
      arc.setAttribute('stroke-dashoffset', String(100 - value));
    }
  }
  function requestUpdate() {
    if (!pending) { pending = true; requestAnimationFrame(update); }
  }
  addEventListener('scroll',requestUpdate,{passive:true});
  addEventListener('hashchange',requestUpdate);
  addEventListener('resize',requestUpdate);
  new ResizeObserver(requestUpdate).observe(el('.story'));
  update();
}

// The layout always contains the real links and text. Move only the painted layer.
function revealOnScroll(selector: string): void {
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  if (!('IntersectionObserver' in window) || reduced.matches || root.classList.contains('still')) return;
  const nodes = [...document.querySelectorAll<HTMLElement>(selector)];
  if (!nodes.length) return;
  const peek: HTMLElement[] = [];
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      entry.target.classList.add('float-in');
    }
  }, {rootMargin:'0px 0px 8px 0px'});
  const positions = nodes.map(node => node.getBoundingClientRect());
  nodes.forEach((node, i) => {
    const box = positions[i];
    if (box.bottom <= 0 || box.top < 0) return;
    if (box.top >= innerHeight + (node.matches('.tile') ? 50 : 0)) {
      observer.observe(node);
    } else if (scrollY < 2 && (node.matches('.tile,.card') || box.bottom > innerHeight - 14)) {
      node.classList.add('peek');
      peek.push(node);
    }
  });
  function release() {
    for (const node of peek) {
      node.classList.remove('peek');
      node.classList.add('float-up');
    }
    peek.length = 0;
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', release);
    document.removeEventListener('focusin', focus);
  }
  function onScroll() { if (scrollY > 1) release(); }
  function focus(e: FocusEvent) {
    // Don't move the link out from under the pointer between down and up.
    if (e.target instanceof Element && e.target.matches(':focus-visible') && e.target.closest('.peek')) release();
  }
  if (peek.length) {
    window.addEventListener('scroll', onScroll, {passive:true});
    window.addEventListener('resize', release);
    document.addEventListener('focusin', focus);
  }
}

// Keep the illustration and canvas in the same "cover" coordinate system.
function startHarbour(canvas: HTMLCanvasElement, background: HTMLElement, button: HTMLButtonElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const key = 'naiwa:still';
  const sky = createSky(ctx);
  const waterfront = createWaterfront(ctx);
  let stopped = reduced.matches, visible = false, frame = 0;
  let last = -1, next = 0, seconds = 0, interval = 1000 / 30;
  let width = 0, height = 0, left = 0, top = 0, scale = 1;
  try { stopped ||= localStorage.getItem(key) === 'yes'; } catch {}

  function fit() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    const position = getComputedStyle(background).backgroundPosition.split(' ');
    const dpr = Math.min(devicePixelRatio, 1.75, Math.sqrt(2400000 / (width * height)));
    scale = Math.max(width / 1672, height / 941);
    left = (width - 1672 * scale) * parseFloat(position[0]) / 100;
    top = (height - 941 * scale) * parseFloat(position[1]) / 100;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx!.setTransform(scale * dpr, 0, 0, scale * dpr, left * dpr, top * dpr);
    ctx!.imageSmoothingEnabled = false;
    interval = 1000 / (width < 720 ? 24 : 30);
  }
  function clear() {
    ctx!.clearRect(-left / scale - 2, -top / scale - 2, width / scale + 4, height / scale + 4);
  }
  function paint(now: number) {
    frame = requestAnimationFrame(paint);
    if (now + .5 < next || !width || !height) return;
    if (last >= 0) seconds += Math.min(now - last, 120) / 1000;
    last = now;
    next = now - next >= interval ? now + interval : next + interval;
    clear();
    const day = root.dataset.theme === 'light';
    ctx!.save();
    sky(seconds, day);
    ctx!.restore();
    ctx!.save();
    waterfront(seconds, day);
    ctx!.restore();
  }
  function schedule() {
    cancelAnimationFrame(frame);
    last = -1;
    next = 0;
    clear();
    root.classList.toggle('still', stopped);
    button.title = stopped ? '开启动效' : '暂停动效';
    button.setAttribute('aria-label', button.title);
    if (!stopped && visible && !document.hidden) frame = requestAnimationFrame(paint);
  }
  new ResizeObserver(fit).observe(background);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; schedule(); }).observe(canvas);
  new MutationObserver(schedule).observe(root, {attributeFilter: ['data-theme']});
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', () => {
    stopped = reduced.matches;
    try { stopped ||= localStorage.getItem(key) === 'yes'; } catch {}
    schedule();
  });
  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    stopped = reduced.matches || event.newValue === 'yes';
    schedule();
  });
  button.hidden = false;
  button.addEventListener('click', () => {
    stopped = !stopped;
    try { localStorage.setItem(key, stopped ? 'yes' : 'no'); } catch {}
    schedule();
  });
  fit();
  schedule();
}

// Artwork coordinates, 1672 × 941. Build the small pixel sprites just once.
function createSky(ctx: CanvasRenderingContext2D): (t: number, day: boolean) => void {
  let seed = 128;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const sprite = (width: number, height: number) => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c.getContext('2d')!;
  };

  // Thin wisps follow the rising lines of the cloud banks in the illustration.
  const clouds = [0, 1, 2].map(i => {
    const g = sprite(156, 39);
    for (let j = 0; j < 75; j++) {
      const x = 10 + random() * 136;
      const bank = .5 + .5 * Math.sin(x / (10 + 3 * i) + i * 2);
      const height = Math.sin(x * Math.PI / 156) * (4 + bank * 9);
      const y = 35 - x * .14 - random() * height + (j % 8 === 0 ? 3 : 0);
      const w = 2 + random() * 7;
      const h = .5 + random() * height * .42;
      for (let dy = -Math.floor(h); dy <= h; dy++) {
        const half = Math.round(w * Math.sqrt(1 - (dy / h) ** 2));
        g.fillStyle = dy < -h * .35 ? '#fffbe6' : dy < h * .22 ? '#fffdf9' : '#e0efff';
        g.globalAlpha = .5 + random() * .39;
        g.fillRect(Math.round(x + random() * 2) - half, Math.round(y) + dy, 2 * half + 1, 1);
      }
    }
    return g.canvas;
  });
  const banks = [
    // initial x, height, pixel size, drift speed, opacity
    [20, 80, 1.45, 6, .48], [712, 41, 2.3, 10, .81], [1150, 171, 1.64, 7, .5],
    [1370, 10, 1.8, 9, .64], [468, 233, 1.54, 5, .47]
  ];

  // Wing tips trail the elbows on each beat. At rest the wings arch into a glide.
  const gulls = Array.from({length: 13}, (_, pose) => {
    const g = sprite(36, 24);
    const lift = (pose - 6) / 6;
    for (let d = 0; d < 16; d++) {
      const bend = Math.sin(d / 15 * Math.PI);
      const y = Math.round(11 - lift * d * .59 - 3 * bend);
      const h = d >= 13 ? 1 : d < 6 ? 3 : 2;
      for (const x of [17 - d, 18 + d]) {
        g.fillStyle = '#34517a';
        g.fillRect(x, y, 1, h + (d < 11 ? 2 : 1));
        if (d < 13) {
          g.fillStyle = lift < -.3 ? '#c1d9f1' : '#fffef5';
          g.fillRect(x, y, 1, h);
        }
      }
    }
    g.fillStyle = '#385075'; g.fillRect(15, 12, 6, 3);
    g.fillStyle = '#fffef9'; g.fillRect(15, 11, 6, 3); g.fillRect(14, 10, 3, 3);
    g.fillStyle = '#f1a447'; g.fillRect(12, 12, 2, 1);
    return g.canvas;
  });
  const flock = [[0, 0, 1.12], [56, -20, .84], [98, 13, .96], [159, -5, .67]];
  function daylight(t: number, narrow: boolean): void {
    for (let i = 0; i < banks.length; i++) {
      const [x, y, scale, speed, alpha] = banks[i];
      ctx.globalAlpha = alpha;
      ctx.drawImage(clouds[i % 3], (x + 390 + t * speed) % 2080 - 390, y, 156 * scale, 39 * scale);
    }
    for (let lane = 0; lane < 2; lane++) {
      const offset = lane ? 330 + t * 54 : (narrow ? 522 : 876) + t * 68;
      const center = 1710 - offset % (narrow ? 930 : 1280);
      const level = lane ? (narrow ? 333 : 268) : 136;
      for (let i = 0; i < (lane ? 4 : 3); i++) {
        const [dx, dy, size] = flock[i];
        const a = t + i * 1.57 + lane;
        const x = center + dx + 7 * Math.cos(a * .6);
        const fade = Math.min(1, (x - (narrow ? 1010 : 680)) / 125);
        if (fade <= 0 || x > 1700) continue;
        const beat = Math.max(0, Math.sin(a * 1.66));
        const lift = .25 + beat * (.95 * Math.sin(a * 12) - .18);
        const scale = size * (lane ? 1.25 : .9);
        const y = level + dy + Math.sin(.84 * a) * 9 + lift * 2;
        ctx.globalAlpha = fade * (lane ? .98 : .82);
        ctx.drawImage(gulls[Math.round(6 + 6 * lift)], x, y - 12 * scale, 36 * scale, 24 * scale);
      }
    }
  }

  const stars = Array.from({length: 167}, (_, i) => ({
    x: random() * 1672, y: random() * 321, size: i % 7 === 0 ? 3 : 1 + random() * 1.3,
    phase: random() * Math.PI * 2, speed: .94 + random() * 1.7
  })).filter(s => Math.hypot(s.x - 1107, s.y - 136) > 54 && (s.y < 287 || Math.abs(s.x - 950) > 33));
  const halo = sprite(32, 32);
  const glow = halo.createRadialGradient(16, 16, 0, 16, 16, 16);
  glow.addColorStop(0, '#fffcdfc0'); glow.addColorStop(.3, '#cadcff59'); glow.addColorStop(1, '#cbdfff00');
  halo.fillStyle = glow; halo.fillRect(0, 0, 32, 32);
  function spark(x: number, y: number, strength: number): void {
    const r = 6 * strength;
    ctx.globalAlpha = strength * .73;
    ctx.drawImage(halo.canvas, x - 12, y - 12, 24, 24);
    ctx.globalAlpha = strength;
    ctx.fillRect(x - r, y - .75, r * 2, 1.5);
    ctx.fillRect(x - .75, y - r * 1.3, 1.5, r * 2.6);
  }
  function night(t: number): void {
    ctx.fillStyle = '#fff9dd';
    for (const s of stars) {
      const p = (.5 + .5 * Math.sin(s.phase + t * s.speed)) ** 2;
      ctx.globalAlpha = .13 + .8 * p;
      ctx.fillRect(s.x, s.y, s.size, s.size);
      if (s.size === 3 && p > .36) spark(s.x + 1.5, s.y + 1.5, (p - .36) * 1.5);
    }
    // Paths pass either below or to the right of the moon and end before the ridge.
    const cycle = Math.floor((t + .29) / 5.8) % 3;
    const phase = (t + .29) % 5.8 / 1.36;
    if (phase >= 1) return;
    const x = [1540, 1010, 1650][cycle] - 440 * phase;
    const y = [157, 99, 39][cycle] + 158 * phase;
    const power = Math.sin(phase * Math.PI);
    for (let i = 0; i < 43; i++) {
      ctx.globalAlpha = power * (1 - i / 43) ** 2;
      ctx.fillStyle = i < 9 ? '#fffbdd' : '#c7deff';
      ctx.fillRect(x + i * 3, y - i, 4, i < 10 ? 3 : 1.8);
    }
    ctx.fillStyle = '#fff9dd';
    spark(x, y, power);
  }
  return (t, day) => {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    if (day) daylight(t, ctx.canvas.width < 1.1 * ctx.canvas.height);
    else night(t);
    ctx.restore();
  };
}

// Landmarks are anchored to the original 1672 × 941 harbour painting.
function createWaterfront(ctx: CanvasRenderingContext2D): (t: number, day: boolean) => void {
  let seed = 41;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const colors = ['#ffb46f', '#ff90b6', '#ffe7a5', '#8fdfff', '#ddd1ff'];
  const ripples = Array.from({length: 245}, (_, i) => {
    const x = i < 215 ? random() * 1126 : 1567 + random() * 103;
    const deep = x < 180 || x > 1500 ? 50 : x < 590 ? 86 : 104;
    const y = 579 + random() * deep;
    return {x, y, len: 3 + random() * 14, phase: random() * 6.28,
      speed: 1.5 + random() * 2, color: colors[Math.floor(x / 46) % colors.length]};
  }).filter(r => r.x < 565 || r.x > 690 || r.y > 638);
  const towers = [
    [59, 527], [159, 502], [239, 453], [333, 511], [405, 451], [459, 475],
    [566, 461], [620, 457], [663, 465], [719, 464], [816, 462], [853, 471],
    [939, 341], [946, 390], [950, 449], [1015, 465], [1062, 477], [1101, 497],
    [1140, 437], [1198, 503], [1484, 477], [1509, 492], [1575, 508], [1612, 471]
  ];
  const windows = towers.flatMap(([x, y], i) => Array.from({length: 5}, (_, j) => ({
    x: x + Math.floor(random() * 3) * 5, y: y + j * 9,
    phase: random() * 6.28, speed: .45 + random() * .74, ink: colors[(i + j) % 5]
  })));
  function glint(x: number, y: number, size: number, alpha: number, tint: string) {
    ctx.fillStyle = tint;
    ctx.globalAlpha = alpha * .22;
    ctx.fillRect(x - size * .55, y - size * .55, size * 1.1, size * 1.1);
    ctx.globalAlpha = alpha;
    ctx.fillRect(x - 1, y - size, 2, 2 * size);
    ctx.fillRect(x - size, y - 1, 2 * size, 2);
    ctx.fillStyle = '#fffef4';
    ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
  }
  // A two-deck ferry moves through the channel in front of the red junk.
  function ferry(t: number, day: boolean) {
    const x = 1050 - (t * 23 + 133) % 975;
    const y = 662 + Math.sin(t * 2.7) * 1.5;
    const fade = Math.min(1, (1050 - x) / 70, (x - 75) / 70);
    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    for (let i = 0; i < 29; i++) {
      const offset = (i * 7 + t * 30) % 98;
      ctx.globalAlpha = fade * (.8 - offset * .008);
      ctx.fillStyle = day ? '#fffef0' : '#91dbff';
      ctx.fillRect(27 + offset, (i % 5 - 2) * (1.1 + offset * .035), 5 + i % 7, 1.6);
    }
    for (let i = 0; i < 7; i++) {
      ctx.globalAlpha = fade * (.55 - .065 * i);
      ctx.fillStyle = day ? '#136c7d' : '#ffd994';
      ctx.fillRect(-25 + Math.sin(i + t * 4) * 8, 2 + i * 3, 46 - 3 * i, 2);
    }
    ctx.globalAlpha = fade;
    ctx.fillStyle = day ? '#175869' : '#171f46';
    ctx.fillRect(-38,-9,75,5); ctx.fillRect(-34,-4,67,4);
    ctx.fillRect(-21,-22,47,3); ctx.fillRect(4,-28,7,7); ctx.fillRect(-15,-26,2,5);
    ctx.fillStyle = day ? '#f4f2d9' : '#9ba5ca';
    ctx.fillRect(-32,-15,63,7); ctx.fillRect(-21,-20,46,5);
    ctx.fillStyle = day ? '#163f5a' : '#ffda83';
    for (let i = -28; i < 29; i += 6) {
      ctx.fillRect(i,-13,4,3);
      if (i >= -17 && i < 22) ctx.fillRect(i,-19,4,3);
    }
    ctx.fillStyle = day ? '#45a488' : '#38678d';
    ctx.fillRect(-26,-16,54,2); ctx.fillRect(-36,-8,72,2);
    ctx.fillStyle = day ? '#fff' : '#fff4bd';
    ctx.fillRect(-40,-2,14,2); ctx.fillRect(-37,-4,5,2);
    if (!day) glint(-15,-26,3,fade,'#ff9b51');
    ctx.restore();
  }
  return (t, day) => {
    if (!day) {
      for (const w of windows) {
        const lit = Math.sin(t * w.speed + w.phase);
        ctx.fillStyle = lit > 0 ? w.ink : '#222053';
        ctx.globalAlpha = Math.abs(lit) ** 3 * .92;
        ctx.fillRect(w.x, w.y, 4, 3);
        ctx.fillRect(w.x + 5, w.y, 2, 3);
      }
      for (const [x,y] of [[600,364],[764,342],[777,342],[949,310],[1145,431],[1618,464]]) {
        const pulse = (.5 + .5 * Math.sin(t * 2.5 + x * .12)) ** 4;
        glint(x,y,3 + 4 * pulse,.15 + .8 * pulse,'#ff6c70');
      }
    }
    // The observation wheel carries twelve tiny cabins around a fixed hub.
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6 + t * .155;
      const x = 1029 + 23.5 * Math.cos(a), y = 546 + 23.5 * Math.sin(a);
      ctx.fillStyle = day ? '#c74462' : (i % 2 ? '#ff75ae' : '#fff0bb');
      ctx.globalAlpha = .93;
      ctx.fillRect(x - 2.4, y - 1.8, 4.8, 4.2);
      if (!day && i % 3 === 0) glint(x,y,4,.75,'#ffb5ff');
    }
    for (const r of ripples) {
      const wave = Math.sin(t * r.speed + r.phase), strength = (.5 + .5 * wave) ** 3;
      const x = r.x + Math.sin(t * 1.4 + r.phase) * 7;
      ctx.globalAlpha = .09 + strength * (day ? .85 : .72);
      ctx.fillStyle = day ? '#fffef6' : r.color;
      ctx.fillRect(x, r.y + wave, r.len * (.58 + strength), 1.7);
      if (r.len > 14 && strength > .5) glint(x,r.y,5 * strength,(strength - .5) * 1.75,day ? '#fffdf0' : r.color);
    }
    ferry(t, day);
    // Small highlights remain visible even when the portrait crop hides the ferry.
    const shine = (.5 + .5 * Math.sin(t * 1.85)) ** 3;
    glint(1228, 617, 8 + shine * 14, .1 + .75 * shine, '#ffeb8b');
    const ice = Math.max(0, Math.sin(t * 1.42 - 1.6)) ** 5;
    if (ice > .01) glint(1548,610,ice * 8,.93 * ice,'#fffdf0');
    for (const x of [1275,1359]) {
      ctx.fillStyle = '#fffed9';
      ctx.globalAlpha = .73 + .21 * Math.sin(t * 2.2);
      ctx.fillRect(x - 5 + 1.6 * Math.sin(t * .92), 435 + Math.cos(t * .86), 3.7, 3.7);
    }
  };
}

export {};
const years = document.querySelector('[data-years]');
if (years) {
  const year = new Intl.DateTimeFormat('en', {year: 'numeric', timeZone: 'Asia/Hong_Kong'}).format(new Date());
  if (Number(year) > 2026) years.textContent = '2026–' + year;
}

const backTop = document.querySelector('#back-top');
if (backTop instanceof HTMLButtonElement) {
  const syncBackTop = () => {
    const pastIntro = window.scrollY >= Math.min(300, window.innerHeight * .45);
    const atEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    const hide = !pastIntro && !atEnd;
    if (backTop.hidden !== hide) backTop.hidden = hide;
  };
  window.addEventListener('scroll', syncBackTop, {passive: true});
  window.addEventListener('resize', syncBackTop);
  window.addEventListener('pageshow', syncBackTop);
  backTop.addEventListener('click', () => {
    const logo = document.querySelector('header .logo');
    if (logo instanceof HTMLElement) logo.focus({preventScroll: true});
    const still = document.documentElement.classList.contains('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({top: 0, behavior: still ? 'instant' : 'smooth'});
  });
  syncBackTop();
}

// Archive tabs
function setupArchive(archive: HTMLElement) {
  const bar = archive.querySelector<HTMLElement>('.archive-bar')!;
  const rail = bar.querySelector<HTMLElement>('.archive-rail')!;
  const tabs = bar.querySelector<HTMLElement>('.archive-tabs')!;
  const slider = tabs.querySelector<HTMLElement>('.archive-slider')!;
  const status = bar.querySelector<HTMLElement>('.archive-status')!;
  const buttons = [...tabs.querySelectorAll<HTMLButtonElement>('button[data-filter]')];
  const list = archive.querySelector<HTMLElement>('#archive-list')!;
  const sections = [...list.querySelectorAll<HTMLElement>('.archive-year')].map(year => ({
    year, count: year.querySelector<HTMLElement>('h2 span')!,
    rows: [...year.querySelectorAll<HTMLElement>('.archive-item')].map(item => ({
      item, tag: item.querySelector<HTMLButtonElement>('.archive-tag')!,
      category: item.dataset.category!
    }))
  }));
  let selected = buttons[0];

  function positionSlider() {
    slider.style.width = selected.offsetWidth + 'px';
    slider.style.transform = 'translateX(' + selected.offsetLeft + 'px)';
    slider.dataset.tone = selected.dataset.tone;
    // Keep row-tag changes visible without scrolling the article vertically.
    if (rail.scrollWidth > rail.clientWidth) {
      const frame = rail.getBoundingClientRect();
      const tab = selected.getBoundingClientRect();
      if (tab.left < frame.left || tab.width > frame.width) rail.scrollLeft += tab.left - frame.left;
      else if (tab.right > frame.right) rail.scrollLeft += tab.right - frame.right;
    }
  }
  function filter(button: HTMLButtonElement, anchor?: HTMLElement) {
    const filterBy = button.dataset.filter!;
    const changed = selected !== button;
    list.classList.remove('archive-in');
    const oldTop = anchor?.getBoundingClientRect().top;
    selected = button;
    tabs.dataset.moving = '';
    for (const tab of buttons) tab.setAttribute('aria-pressed', String(tab === button));
    let total = 0;
    for (const {year, rows, count} of sections) {
      let visible = 0;
      for (const {item, tag, category} of rows) {
        const active = category === filterBy;
        item.hidden = Boolean(filterBy) && !active;
        if (!item.hidden) visible++;
        tag.setAttribute('aria-pressed', String(active));
        tag.title = active ? '再点一次显示全部文章' : '只看' + category + '文章';
      }
      year.hidden = visible === 0;
      count.textContent = visible + ' 篇';
      total += visible;
    }
    status.textContent = (filterBy || '全部') + '，共 ' + total + ' 篇文章';
    positionSlider();

    // A row tag keeps the reader on that article. A sticky-bar selection starts
    // at the newest result, without moving the page if the title is still visible.
    if (anchor && oldTop !== undefined) {
      const adjustment = anchor.getBoundingClientRect().top - oldTop;
      if (Math.abs(adjustment) > .5) window.scrollBy({top: adjustment, behavior: 'instant'});
    } else if (list.getBoundingClientRect().top < bar.getBoundingClientRect().bottom - 1) {
      list.scrollIntoView({block: 'start', behavior: 'instant'});
    }
    if (changed) list.classList.add('archive-in');
  }
  for (const [index, button] of buttons.entries()) {
    button.addEventListener('click', () => filter(button));
    button.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const size = buttons.length;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? size - 1 :
        event.key === 'ArrowRight' ? (index + 1) % size :
        event.key === 'ArrowLeft' ? (index - 1 + size) % size : -1;
      if (next < 0) return;
      event.preventDefault();
      buttons[next].focus({preventScroll:true});
      buttons[next].scrollIntoView({block:'nearest', inline:'nearest', behavior:'instant'});
      filter(buttons[next]);
    });
  }
  for (const {rows} of sections) {
    for (const {item, tag, category} of rows) {
      const target = buttons.find(b => b.dataset.filter === category);
      if (!target) continue;
      tag.disabled = false;
      tag.title = '只看' + category + '文章';
      tag.addEventListener('click', () => filter(target === selected ? buttons[0] : target, item));
    }
  }
  bar.hidden = false;
  positionSlider();
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(positionSlider);
    observer.observe(rail);
    for (const button of buttons) observer.observe(button);
  } else window.addEventListener('resize', positionSlider);
}
const archiveRoot = document.querySelector<HTMLElement>('#archive');
if (archiveRoot) setupArchive(archiveRoot);

function setupOwnerLink(link: HTMLAnchorElement) {
  const hint = 'naiwa.owner.hint';
  let generation = 0;
  function reset() {
    generation++;
    link.href = '/account/';
    link.textContent = '站长登录';
  }
  async function refresh() {
    reset();
    if (document.visibilityState !== 'visible') return;
    const request = generation;
    try {
      // The hint only avoids a session request for ordinary visitors.
      if (localStorage.getItem(hint) !== '1') return;
      const response = await fetch('/account/owner/session', {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin',
        cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(5000)
      });
      if (response.status !== 200 || (await response.json())?.role !== 'owner') return;
      if (request !== generation || localStorage.getItem(hint) !== '1') return;
      link.href = '/account/owner/';
      link.textContent = '站长中心';
    } catch { /* Storage blocked, signed out or offline. Keep the public link. */ }
  }
  window.addEventListener('pageshow', refresh);
  window.addEventListener('pagehide', reset);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('storage', event => {
    if (event.key === null || (event.key === hint && event.newValue !== '1')) reset();
  });
}
const ownerLink = document.querySelector<HTMLAnchorElement>('[data-owner-link]');
if (ownerLink) setupOwnerLink(ownerLink);
