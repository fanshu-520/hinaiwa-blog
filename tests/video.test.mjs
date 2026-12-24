import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseFragment} from 'parse5';
import md from '../src/markdown.mjs';
import {parseVideo,bindVideos} from '../src/video.mjs';

const file = '/blog/media/' + 'a1'.repeat(32);
const youtube = 'https://www.youtube.com/watch?v=7cjVj1ZyzyE';
const bili = 'https://www.bilibili.com/video/BV1B7411m7LV/?p=2';
const douyin = 'https://www.douyin.com/video/7356906132482428172';
const block = url => '@[视频](' + url + ')';
const attrs = node => Object.fromEntries(node.attrs.map(a => [a.name,a.value]));
const figure = url => parseFragment(md.render(block(url))).childNodes[0];

test('only fixed players and IDs survive pasted share links and embed URLs', () => {
  for (const [kind, href, src, aliases] of [
    ['youtube',youtube,'https://www.youtube-nocookie.com/embed/7cjVj1ZyzyE?autoplay=0&playsinline=1',[
      'https://youtu.be/7cjVj1ZyzyE?si=tracking',
      'https://m.youtube.com/shorts/7cjVj1ZyzyE',
      'https://www.youtube.com/embed/7cjVj1ZyzyE?autoplay=1',
      youtube+'&enablejsapi=1&origin=https://example.com'
    ]],
    ['bilibili',bili,'https://player.bilibili.com/player.html?bvid=BV1B7411m7LV&autoplay=0&p=2',[
      'https://m.bilibili.com/video/BV1B7411m7LV?p=2&spm_id_from=track',
      'https://player.bilibili.com/player.html?bvid=BV1B7411m7LV&p=2&autoplay=1&episodeId=1234'
    ]],
    ['bilibili','https://www.bilibili.com/video/av1234/','https://player.bilibili.com/player.html?aid=1234&autoplay=0',[]],
    ['douyin',douyin,'https://open.douyin.com/player/video?vid=7356906132482428172&autoplay=0',[
      'https://www.douyin.com/discover?modal_id=7356906132482428172',
      'https://www.iesdouyin.com/share/video/7356906132482428172/?tracking=1'
    ]]
  ]) {
    for (const input of [href,src,...aliases]) {
      const result = parseVideo(input);
      assert.equal(result?.kind,kind,input);
      assert.equal(result.href,href);
      assert.equal(result.src,src);
    }
  }
});

test('invalid media paths, spoofed domains and unsafe input never produce players', () => {
  for (const url of [
    undefined, {}, '', file+'.mp4?name=x', file+'.MP4', file+'.webp', file+'a.webm',
    '/blog/media/'+'A'.repeat(64)+'.mp4', '/blog/media/../movie.mp4', '//example.com/video.mp4',
    'javascript:alert(1)', 'data:video/mp4,data', 'https://example.com/external.webm',
    'https://www.youtube.com.evil.example/watch?v=7cjVj1ZyzyE',
    'https://user@www.youtube.com/watch?v=7cjVj1ZyzyE',
    'https://youtu.be:9876/7cjVj1ZyzyE', 'http://youtu.be/7cjVj1ZyzyE',
    'https://youtu.be/bad', youtube+'&v=7cjVj1ZyzyE', youtube+'%22', youtube+'" onload="evil',
    'https://b23.tv/not-expanded', bili+'&p=3', bili+'x', 'https://www.bilibili.com/video/BV123/',
    'https://v.douyin.com/not-expanded/', douyin+'9', douyin+'/more'
  ]) {
    assert.equal(parseVideo(url),null, String(url));
    assert.doesNotMatch(md.render(block(url)), /<(?:video|iframe|button)\b/);
  }
});

test('local files use native playback controls and a separate fallback link', () => {
  for (const ext of ['.mp4','.webm']) {
    const url = file + ext;
    assert.equal(parseVideo(url).kind,'local');
    const [player,caption] = figure(url).childNodes;
    assert.equal(player.tagName,'video');
    assert.deepEqual(attrs(player),{controls:'',playsinline:'',preload:'metadata',src:url});
    assert.equal(attrs(caption.childNodes[0]).href,url);
  }
});

test('the public output check rejects private preview paths, including text in feeds', t => {
  const check=fileURLToPath(new URL('../scripts/check.mjs',import.meta.url));
  for (const [name,body] of [['index.html',md.render(block(file+'.mp4'))],['rss.xml',file+'.webm']]) {
    const cwd=mkdtempSync(join(tmpdir(),'blog-video-'));
    t.after(()=>rmSync(cwd,{recursive:true,force:true}));
    mkdirSync(join(cwd,'dist'));
    writeFileSync(join(cwd,'dist',name),body);
    const result=spawnSync(process.execPath,[check,'--studio'],{cwd,encoding:'utf8'});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/含私有视频地址/);
    assert.ok(!result.stderr.includes(file));
  }
});

test('standalone blocks interrupt paragraphs, never code or regular links', () => {
  const sample = block(youtube);
  const html = md.render('前文\n'+sample+'\n'+block(bili)+'\n后文');
  assert.deepEqual(parseFragment(html).childNodes.filter(n=>n.tagName).map(n=>n.tagName),
    ['p','figure','figure','p']);
  for (const line of ['示例 '+sample, sample+' 字', '    '+sample, '`'+sample+'`', '~~~\n'+sample+'\n~~~']) {
    assert.doesNotMatch(md.render(line),/<figure/);
  }
  assert.match(md.render('[视频]('+youtube+')'),/<a href=/);
  assert.match(md.render('<iframe src="'+youtube+'"></iframe>'),/&lt;iframe/);
});

test('external cards make no initial player requests and revalidate the URL on click', () => {
  const callbacks = new Set();
  const root = {addEventListener(name, fn) { assert.equal(name,'click'); callbacks.add(fn); }};
  bindVideos(root);
  bindVideos(root);
  assert.equal(callbacks.size,1);
  const [click] = callbacks;
  let player;
  const button = {
    dataset:{},
    ownerDocument:{createElement(tag) {
      assert.equal(tag,'iframe');
      return {setAttribute(k,v){this[k]=v;},focus(){}};
    }},
    replaceWith(frame){player=frame;}
  };
  const event = {target:{closest(){return button;}}};
  for (const url of [youtube,bili,douyin]) {
    const html = md.render(block(url));
    assert.doesNotMatch(html, /<iframe|\bsrc=|<script|\son\w+=/);
    const [trigger,caption] = figure(url).childNodes;
    assert.equal(trigger.tagName,'button');
    const link = attrs(caption.childNodes[0]);
    assert.equal(link.href,url);
    assert.equal(link.rel,'noopener noreferrer');
    button.dataset.video = attrs(trigger)['data-video'];
    click(event);
    assert.equal(player.src,parseVideo(url).src);
    assert.equal(player.referrerPolicy,'strict-origin-when-cross-origin');
    assert.doesNotMatch(player.allow,/autoplay|camera|microphone/);
    assert.doesNotMatch(player.sandbox,/top-navigation|popups/);
  }
  player = null;
  for (const bad of [file+'.mp4','https://example.com/untrusted']) {
    button.dataset.video = bad;
    click(event);
    assert.equal(player,null);
  }
});
