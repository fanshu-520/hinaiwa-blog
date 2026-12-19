import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8');
const key = 'hinaiwa-theme';

function fixture(stored = null) {
  const listeners = {};
  const addEventListener = (name, fn) => { listeners[name] = fn; };
  const choice = { addEventListener }, toggle = { addEventListener, setAttribute() {} };
  const nodes = { '#theme-toggle': toggle, '#theme-choice': choice,
    '.theme-control': {hidden: true}, 'meta[name="theme-color"]': {} };
  const state = { hour: 6, stored, blocked: false, timer: null, dataset: {}, choice, toggle, listeners };
  class Clock extends Date { constructor() { super(2026, 0, 1, state.hour, 59, 59, 500); } }
  const document = {documentElement: {dataset: state.dataset}, querySelector: s => nodes[s], addEventListener};
  const localStorage = {
    getItem(k) { assert.equal(k,key); return state.stored; },
    setItem(k,v) { assert.equal(k,key); if (state.blocked) throw Error(); state.stored = v; },
    removeItem(k) { assert.equal(k,key); state.stored = null; }
  };
  runInNewContext(source, {document, window: {addEventListener}, localStorage, Date: Clock,
    setTimeout(fn,ms) { assert.equal(ms,500); state.timer=fn; },
    clearTimeout() { state.timer=null; }
  });
  return state;
}

test('initial palette, both local time boundaries and restoring auto', () => {
  const s = fixture('unknown');
  assert.equal(s.dataset.theme,'dark');
  s.listeners.DOMContentLoaded();
  assert.equal(s.choice.value,'auto');
  s.hour=7; s.timer();
  assert.equal(s.dataset.theme,'light');
  assert.equal(s.toggle.title,'切换到深色');
  s.listeners.click();
  assert.equal(s.stored,'dark');
  assert.equal(s.timer,null);
  assert.equal(fixture(s.stored).dataset.theme,'dark');
  s.choice.value='auto'; s.listeners.change();
  assert.equal(s.stored,null);
  assert.equal(s.dataset.theme,'light');
  s.hour=19; s.timer();
  assert.equal(s.dataset.theme,'dark');
});

test('manual override survives page restore and syncs with navigation tabs', () => {
  const s = fixture('light');
  s.listeners.DOMContentLoaded();
  s.listeners.pageshow();
  assert.equal(s.dataset.theme,'light');
  s.stored='dark'; s.listeners.storage({key});
  assert.equal(s.dataset.theme,'dark');
  s.blocked=true; s.listeners.click(); s.listeners.visibilitychange();
  assert.equal(s.dataset.theme,'light');
});
