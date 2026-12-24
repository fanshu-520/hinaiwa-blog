import nicknames from './nicknames.json' with {type:'json'};
import {sources,loadSources,hashComponents} from '@fingerprintjs/fingerprintjs';
const pick = length => Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 2**32 * length);
const endpoint = '/blog/discussion';
const likeKey = 'naiwa:discussion-visitor';
const identityKey = 'naiwa:comment-identity';
const apiUrl = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptPolicy;

// Collect locally on submit only. Do not start the library's full agent or monitoring.
async function commentFingerprint() {
  const selection = ['languages','platform','vendor','hardwareConcurrency','screenResolution',
    'touchSupport','colorDepth','colorGamut','timezone','math','deviceMemory','webGlBasics'];
  const local = Object.fromEntries(selection.map(key => [key,sources[key]]));
  const components = await loadSources(local,{cache:{},debug:false},[])();
  const day = new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  const scoped = ['naiwa-comment',window.location.origin,day,hashComponents(components)].join('|');
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scoped));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

// Likes and comments have separate random IDs. Neither is derived from email.
function visitor(key, create = false) {
  try {
    const saved = localStorage.getItem(key);
    if (/^[a-f0-9]{32}$/.test(saved)) return saved;
  } catch {}
  if (!create) return '';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const id = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  try { localStorage.setItem(key, id); } catch {}
  return id;
}

async function request(path, options) {
  const res = await fetch(endpoint + path, {
    mode:'same-origin', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(15000),
    ...options
  });
  if (!res.ok) {
    const code = res.status === 429 ? (await res.json().catch(()=>null))?.code : null;
    throw Object.assign(new Error(),{status:res.status,code});
  }
  return res.json();
}

function turnstileApi() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    if (window.trustedTypes) {
      scriptPolicy ??= window.trustedTypes.createPolicy('naiwa-turnstile', {
        createScriptURL(url) {
          if (url !== apiUrl) throw new TypeError();
          return url;
        }
      });
    }
    script.src = scriptPolicy ? scriptPolicy.createScriptURL(apiUrl) : apiUrl;
    script.async = true;
    const timer = setTimeout(fail, 15000);
    function fail() {
      clearTimeout(timer);
      script.remove();
      reject(new Error());
    }
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timer);
      if (window.turnstile) resolve(window.turnstile);
      else fail();
    };
    document.head.append(script);
  });
}

function commentNode({name,body,created,avatar,discriminator}) {
  const row = document.createElement('li');
  row.setAttribute('data-avatar',String(Number.isInteger(avatar) && avatar >= 0 && avatar < 6 ? avatar : 0));
  const author = document.createElement('bdi');
  // Do not render a full email address even if a server returns it by mistake.
  const masked = /^[a-z]?\*{3}@[a-z]?\*{3}\.(?:[a-z]{2,4}|\*{3})$/i.test(name);
  author.textContent = masked || nicknames.includes(name) ? name : '匿名';
  row.append(author);
  if (typeof discriminator === 'string' && /^\d{6,}$/.test(discriminator)) {
    const number = document.createElement('span');
    number.className = 'comment-number';
    number.textContent = '#' + discriminator;
    row.append(number);
  }
  const time = document.createElement('time');
  time.dateTime = created;
  time.textContent = new Date(created).toLocaleString('zh-CN', {dateStyle:'medium',timeStyle:'short'});
  const text = document.createElement('div');
  text.dir = 'auto';
  text.textContent = body;
  row.append(time,text);
  return row;
}

export function bindDiscussion(root = document.querySelector('[data-discussion]')) {
  if (!root) return;
  const slug = root.dataset.discussion;
  const el = name => root.querySelector('[data-' + name + ']');
  const like = el('like'), more = el('more'), submit = el('submit');
  const body = el('body'), email = el('email'), message = el('message');
  const masked = el('masked'), random = el('random'), shuffle = el('shuffle');
  const hint = document.createElement('span');
  hint.className = 'comment-number-hint';
  hint.textContent = '署名后的编号由系统自动分配。';
  el('signature').parentElement.append(hint);
  let nicknameId;
  function signature(id) {
    nicknameId = id;
    masked.setAttribute('aria-pressed',String(id === undefined));
    random.setAttribute('aria-pressed',String(id !== undefined));
    el('signature').hidden = id === undefined;
    el('chosen').textContent = nicknames[id] || '';
  }
  masked.onclick = () => signature();
  random.onclick = () => signature(nicknameId ?? pick(nicknames.length));
  shuffle.onclick = () => {
    const next = pick(nicknames.length - 1);
    signature(next >= nicknameId ? next + 1 : next);
  };
  const list = el('comments'), listMessage = el('list-message');
  let domains = [];
  const verifyMessage = el('verify-message'), retry = el('verify-retry');
  let client = visitor(likeKey), identity, liked = false, cursor, ready = false, reading = false, posting = false;
  let siteKey = '', token = '', widget, verifying = false, closed = false;
  function setClosed(value) {
    closed = value;
    el('closed').hidden = !closed;
    // If a writer closes the article mid-composition, keep the text available for copying.
    el('editor').hidden = closed && !body.value.trim();
    if (closed) {
      token = '';
      if (widget !== undefined) window.turnstile?.remove(widget);
      widget = undefined;
      retry.hidden = true;
      verifyMessage.textContent = '';
    }
  }
  const post = data => request('', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({slug,...data})
  });
  const mine = el('mine'), pending = el('pending-list'), mineMore = el('mine-more');
  const mineMessage = el('mine-message');
  let mineRequest = 0, mineCursor;
  function resetMine() {
    mineRequest++;
    mine.hidden = true;
    pending.replaceChildren();
    mineMore.hidden = true;
    mineMessage.textContent = '';
    mineCursor = undefined;
  }
  function updateEmpty() {
    listMessage.textContent = list.childElementCount || pending.childElementCount || closed ? '' : '还没有评论。';
  }
  async function loadMine(before) {
    // The comment identity is a private capability, never a public URL parameter.
    if (!before) resetMine();
    identity ||= visitor(identityKey);
    if (!identity) return;
    const ticket = ++mineRequest;
    mineMore.disabled = true;
    try {
      const data = await post({action:'mine',identity,before});
      if (ticket !== mineRequest) return;
      const rows = data.pending.map(item => {
        const node = commentNode(item);
        const badge = document.createElement('span');
        badge.className = 'pending-badge';
        badge.textContent = '待审核';
        node.append(badge);
        return node;
      });
      pending.append(...rows);
      mine.hidden = !pending.childElementCount;
      mineMessage.textContent = mine.hidden ? '' : '其他读者看不到这些留言。清除本站数据或更换浏览器后，将无法查看待审核留言。';
      mineCursor = data.pending.at(-1)?.id;
      mineMore.hidden = !data.more || !mineCursor;
      mineMore.textContent = '加载更多待审核评论';
      updateEmpty();
    } catch {
      if (ticket !== mineRequest) return;
      mine.hidden = false;
      mineMessage.textContent = '暂时无法查看自己的待审核评论。';
      mineCursor = before;
      mineMore.hidden = false;
      mineMore.textContent = '重新加载待审核评论';
    } finally {
      if (ticket === mineRequest) mineMore.disabled = false;
    }
  }
  mineMore.onclick = () => loadMine(mineCursor);
  window.addEventListener?.('pagehide',resetMine);
  window.addEventListener?.('pageshow',event=>{if(event.persisted) load()});
  window.addEventListener?.('storage',event=>{
    if(event.key === identityKey || event.key === null) {
      identity = undefined;
      resetMine();
    }
  });
  function sync() {
    more.disabled = reading || posting;
    submit.disabled = closed || !ready || reading || posting || !body.value.trim() || Boolean(siteKey && !token);
    submit.textContent = posting ? '正在提交…' : '发表评论';
    email.readOnly = body.readOnly = posting || closed;
    masked.disabled = random.disabled = shuffle.disabled = posting || closed;
    el('length').textContent = body.value.length + ' / 800';
  }
  function showLikes(data) {
    if (!Number.isSafeInteger(data.likes) || data.likes < 0 || typeof data.liked !== 'boolean') throw new Error();
    liked = data.liked;
    like.setAttribute('aria-pressed',String(liked));
    like.title = liked ? '取消点赞' : '点赞';
    el('like-label').textContent = liked ? '已赞' : '点赞';
    el('like-count').textContent = data.likes.toLocaleString('zh-CN');
  }
  like.onclick = async () => {
    if (like.disabled) return;
    like.disabled = true;
    const status = el('like-message');
    status.textContent = '';
    try {
      client ||= visitor(likeKey,true);
      showLikes(await post({action:'like',liked:!liked,client}));
    } catch (err) {
      status.textContent = err.status === 429 ? '操作太频繁，请稍后再试。' : '点赞状态未能更新，请重试。';
    } finally { like.disabled = false; }
  };

  async function load(before) {
    if (reading) return;
    reading = true;
    sync();
    listMessage.textContent = '正在加载评论…';
    const query = new URLSearchParams({slug});
    if (before) query.set('before',before);
    try {
      const data = await request('?' + query, {headers:client ? {'X-Visitor':client} : {}});
      const rows = data.comments.map(commentNode);
      if (!ready || closed !== (data.commentsEnabled === false)) {
        // Anonymous reads carry no X-Visitor and omit the per-browser flag.
        showLikes({liked:false,...data});
        siteKey = data.siteKey || '';
        domains = Array.isArray(data.allowedDomains) ? data.allowedDomains : [];
        el('domains').textContent = domains.length ? '仅支持 ' + domains.map(d=>'@'+d).join(' 和 ') + '，请勿使用 + 标签别名。' : '';
        el('notice').textContent = (data.mode === 'auto' ? '评论将直接公开。' : '评论审核通过后公开。')
          + (siteKey ? '留言时会加载 Cloudflare 验证。' : '');
        ready = true;
        setClosed(data.commentsEnabled === false);
        like.disabled = false;
      }
      if (before) list.append(...rows);
      else list.replaceChildren(...rows);
      cursor = data.comments.at(-1)?.id;
      more.hidden = !data.more || !cursor;
      more.textContent = '加载更多评论';
      updateEmpty();
      if (!before) await loadMine();
    } catch {
      listMessage.textContent = '评论暂时无法加载。';
      cursor = before;
      more.textContent = '重新加载';
      more.hidden = false;
    } finally {
      reading = false;
      sync();
    }
  }
  more.onclick = () => load(cursor);

  function verificationFailed() {
    token = '';
    verifyMessage.textContent = '验证未完成或已过期，请重试。';
    retry.hidden = false;
    sync();
    return true;
  }
  async function verify(reset = false) {
    if (closed || !siteKey || verifying || (!reset && widget !== undefined)) return;
    verifying = true;
    token = '';
    retry.hidden = true;
    verifyMessage.textContent = '正在验证…';
    sync();
    try {
      const api = await turnstileApi();
      if (closed) return;
      const container = el('verification');
      if (widget !== undefined) {
        api.reset(widget);
      } else {
        widget = api.render(container, {
          sitekey:siteKey, action:'comment', cData:'article_' + slug, 'response-field':false,
          theme:document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
          size:body.clientWidth < 300 ? 'compact' : 'flexible', retry:'never',
          'refresh-expired':'manual', 'refresh-timeout':'manual',
          callback(value) {
            token = value;
            verifyMessage.textContent = '';
            retry.hidden = true;
            sync();
          },
          'expired-callback':verificationFailed, 'error-callback':verificationFailed,
          'timeout-callback':verificationFailed, 'unsupported-callback':verificationFailed
        });
        if (widget === undefined) verificationFailed();
      }
    } catch {
      widget = undefined;
      el('verification').replaceChildren();
      verificationFailed();
    } finally { verifying = false; }
  }
  retry.onclick = () => verify(true);
  body.onfocus = email.onfocus = () => verify();
  body.oninput = email.oninput = () => { message.textContent = ''; sync(); };
  submit.onclick = async () => {
    if (submit.disabled) return;
    email.setCustomValidity?.('');
    if (!email.reportValidity()) {
      message.textContent = '请填写有效的邮箱地址。';
      return;
    }
    const [account, domain = ''] = email.value.trim().split('@');
    if (domains.length && (!domains.includes(domain.toLowerCase()) || account.includes('+'))) {
      message.textContent = '请使用上方支持的邮箱后缀，去掉 + 标签。';
      // On phones that line is off screen once the field has focus, so say it at the field too.
      email.setCustomValidity?.(message.textContent);
      email.reportValidity();
      return;
    }
    posting = true;
    message.textContent = '';
    sync();
    try {
      identity ||= visitor(identityKey,true);
      const fingerprint = await commentFingerprint();
      const result = await post({action:'comment', identity, fingerprint, email:email.value.trim(), nicknameId, body:body.value.trim(), token});
      if (!['pending','approved'].includes(result.status)) throw new Error();
      body.value = email.value = '';
      signature();
      if (result.status === 'pending') {
        message.textContent = '评论已提交，审核通过后公开。';
        await loadMine();
      }
      else {
        message.textContent = '评论已发表。';
        await load();
      }
    } catch (err) {
      if (err.status === 409) setClosed(true);
      message.textContent = closed ? '评论已关闭，留言未提交。你可以复制保存。'
        : err.code === 'daily_limit' ? '此网络或浏览器今天已提交过评论，请在北京时间零点后再试。'
        : err.status === 429 ? '提交太频繁，请稍后重试。'
        : err.status === 400 ? '请检查邮箱格式，留言只填写纯文字。'
        : err.status === 403 && siteKey ? '验证失败，请重新验证后提交。' : '提交未确认，留言已保留，请稍后重试。';
    } finally {
      posting = false;
      // A token is single-use, even when a response is lost.
      if (siteKey) verify(true);
      sync();
    }
  };
  root.hidden = false;
  return load();
}
