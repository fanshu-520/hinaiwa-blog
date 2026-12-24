// Always rebuild both URLs from the video ID. Never forward arbitrary embed
// options, shared-link tracking parameters or author-supplied iframe markup.
export function parseVideo(input) {
  if (typeof input !== 'string' || input.length > 4096 || /[\s\x00-\x1f\x7f\\"'<>\x60()]/u.test(input)) return null;
  if (/^\/blog\/media\/[a-f0-9]{64}\.(?:mp4|webm)$/.test(input)) {
    return {kind:'local', label:'本站', src:input, href:input};
  }
  if (!/^https:\/\/[a-z0-9.-]+\//i.test(input)) return null;
  let url;
  try { url = new URL(input); } catch { return null; }
  const {hostname:host, pathname:path, searchParams:params} = url;
  const param = key => params.getAll(key).length === 1 ? params.get(key) : null;

  let youtube;
  if (host === 'youtu.be') {
    youtube = path.match(/^\/([^/]+)\/?$/)?.[1];
  } else if (['youtube.com','www.youtube.com','m.youtube.com'].includes(host)) {
    youtube = path === '/watch' ? param('v') : path.match(/^\/(?:shorts|live|embed)\/([^/]+)\/?$/)?.[1];
  } else if (host === 'www.youtube-nocookie.com') {
    youtube = path.match(/^\/embed\/([^/]+)\/?$/)?.[1];
  }
  if (youtube && /^[\w-]{11}$/.test(youtube)) {
    return {
      kind:'youtube', label:'YouTube',
      src:`https://www.youtube-nocookie.com/embed/${youtube}?autoplay=0&playsinline=1`,
      href:`https://www.youtube.com/watch?v=${youtube}`
    };
  }

  let bili;
  if (['bilibili.com','www.bilibili.com','m.bilibili.com'].includes(host)) {
    bili = path.match(/^\/video\/([^/]+)\/?$/)?.[1];
  } else if (host === 'player.bilibili.com' && path === '/player.html') {
    bili = params.has('bvid') ? param('bvid') : 'av' + param('aid');
  }
  if (bili && /^(?:BV[0-9A-Za-z]{10}|av[1-9]\d{0,18})$/.test(bili)) {
    const key = bili.startsWith('av') ? 'aid=' + bili.slice(2) : 'bvid=' + bili;
    const page = param('p');
    if (params.has('p') && !/^[1-9]\d{0,4}$/.test(page)) return null;
    return {
      kind:'bilibili', label:'哔哩哔哩',
      src:`https://player.bilibili.com/player.html?${key}&autoplay=0` + (page ? '&p=' + page : ''),
      href:`https://www.bilibili.com/video/${bili}/` + (page ? '?p=' + page : '')
    };
  }

  let douyin;
  if (['www.douyin.com','douyin.com'].includes(host)) {
    douyin = path.match(/^\/video\/(\d+)\/?$/)?.[1] ?? param('modal_id');
  } else if (host === 'www.iesdouyin.com') {
    douyin = path.match(/^\/share\/video\/(\d+)\/?$/)?.[1];
  } else if (host === 'open.douyin.com' && path === '/player/video') {
    douyin = param('vid');
  }
  if (douyin && /^[1-9]\d{18}$/.test(douyin)) {
    return {
      kind:'douyin', label:'抖音',
      src:`https://open.douyin.com/player/video?vid=${douyin}&autoplay=0`,
      href:`https://www.douyin.com/video/${douyin}`
    };
  }
  return null;
}

function loadVideo(event) {
  const button = event.target.closest?.('.post-video button.video-load[data-video]');
  if (!button) return;
  const video = parseVideo(button.dataset.video);
  if (!video || video.kind === 'local') return;
  const frame = button.ownerDocument.createElement('iframe');
  frame.title = video.label + '视频播放器';
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.allow = 'fullscreen; picture-in-picture; encrypted-media';
  frame.allowFullscreen = true;
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
  frame.src = video.src;
  button.replaceWith(frame);
  frame.focus({preventScroll:true});
}

// Event delegation also covers freshly rendered previews. A stable listener
// lets callers bind the same root again without adding duplicate handlers.
export function bindVideos(root = document) {
  root.addEventListener('click', loadVideo);
}
