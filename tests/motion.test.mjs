import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Exercise the compiled scheduler without running either site's other UI code.
const nav = new URL('../dist/main.js', import.meta.url);
const file = existsSync(nav) ? nav : new URL('../public/ui.js', import.meta.url);
const source = readFileSync(file, 'utf8').match(/^function startHarbour\([\s\S]*?^}/m)?.[0];
assert.ok(source, 'Missing startHarbour in ' + file.pathname);

function scene(reduced = false) {
  const frames = new Map(), events = {}, paints = {sky: [], water: []};
  let id = 0, now = 0, saved = null;
  const listen = (type, fn) => { events[type] = fn; };
  const observer = type => class {
    constructor(fn) { listen(type, fn); }
    observe() {}
  };
  const button = {hidden: true, addEventListener: listen, setAttribute() {}};
  const media = {matches: reduced, addEventListener: listen};
  const root = {dataset: {theme: 'light'}, classList: {toggle() {}}};
  const document = {documentElement: root, hidden: false, addEventListener: listen};
  const background = {clientWidth: 960, clientHeight: 540};
  const canvas = {...background, getContext: () => ctx};
  const ctx = {clearRect() {}, setTransform() {}, save() {}, restore() {}};
  const env = {
    document, canvas, background, button, addEventListener: listen, devicePixelRatio: 1,
    matchMedia: () => media, getComputedStyle: () => ({backgroundPosition: '78% 76%'}),
    localStorage: {getItem: () => saved, setItem: (_, value) => { saved = value; }},
    ResizeObserver: observer('resize'), IntersectionObserver: observer('intersect'),
    MutationObserver: observer('theme'),
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(n) { frames.delete(n); },
    createSky: () => (t, day) => paints.sky.push([t, day]),
    createWaterfront: () => (t, day) => paints.water.push([t, day])
  };
  runInNewContext(source + '\nstartHarbour(canvas, background, button);', {...env, window: env});
  const inView = value => events.intersect([{isIntersecting: value}]);
  inView(true);
  return {
    inView, paints, frames,
    click() { events.click(); },
    sync(value) { saved = value; events.storage({key: 'naiwa:still', newValue: value}); },
    reduce(value) { media.matches = value; events.change(); },
    theme(value) { root.dataset.theme = value; events.theme(); },
    hidden(value) { document.hidden = value; events.visibilitychange(); },
    advance() {
      for (let i = 0; i < 5; i++) {
        assert.equal(frames.size, 1, 'expected a single animation loop');
        const [key, fn] = frames.entries().next().value;
        frames.delete(key);
        fn(now += 250);
      }
    }
  };
}

test('both layers move by day and by night after changing themes', () => {
  const s = scene();
  for (const theme of ['light', 'dark']) {
    s.theme(theme);
    s.advance();
    for (const layer of Object.values(s.paints)) {
      const [a, b] = layer.slice(-2);
      assert.equal(b[1], theme === 'light');
      assert.ok(b[0] > a[0], 'animation time should advance');
    }
  }
});

test('pause survives theme changes and the loop sleeps in hidden or offscreen tabs', () => {
  const s = scene();
  s.click();
  s.theme('dark');
  assert.equal(s.frames.size, 0);
  s.click();
  s.advance();
  s.hidden(true);
  assert.equal(s.frames.size, 0);
  s.inView(false);
  s.hidden(false);
  assert.equal(s.frames.size, 0);
  s.inView(true);
  s.advance();
  s.inView(false);
  assert.equal(s.frames.size, 0);
});

test('cross-tab changes and system motion preference are both respected', () => {
  const s = scene(true);
  assert.equal(s.frames.size, 0);
  s.reduce(false);
  s.advance();
  s.sync('yes');
  assert.equal(s.frames.size, 0);
  s.sync('no');
  s.advance();
  s.reduce(true);
  assert.equal(s.frames.size, 0);
});
