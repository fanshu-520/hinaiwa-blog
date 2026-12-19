import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = read('public/ui.js').match(/^function setupArchive\([\s\S]*?^}/m)?.[0];
assert.ok(source, 'Run npm run prepare-ui before testing archive controls');

function fixture() {
  let scroll = 0, focused;
  class Element {
    constructor(dataset = {}, children = {}) {
      Object.assign(this, {dataset, children, style: {}, events: {}, attrs: {}, hidden: false});
      const classes = new Set();
      this.classList = {add: key => classes.add(key), remove: key => classes.delete(key)};
    }
    querySelector(q) { return this.children[q]; }
    querySelectorAll(q) { return this.children[q]; }
    addEventListener(name, callback) { this.events[name] = callback; }
    setAttribute(name, value) { this.attrs[name] = value; }
    focus() { focused = this; }
    scrollIntoView() {}
    click() { this.events.click(); }
    press(key) { this.events.keydown({key, preventDefault() {}}); }
  }
  const slider = new Element(), status = new Element();
  const buttons = ['', '生活', '技术', '旅行'].map((filter, i) =>
    Object.assign(new Element({filter, tone:['all','coffee','signal','train'][i]}),
      {offsetLeft: 4 + 90 * i, offsetWidth: 86}));
  const tabs = new Element({}, {'.archive-slider': slider, 'button[data-filter]': buttons});
  const rail = Object.assign(new Element(), {scrollWidth: 364, clientWidth: 364, scrollLeft: 0});
  rail.getBoundingClientRect = () => ({left: 32, right: 32 + rail.clientWidth, width: rail.clientWidth});
  for (const button of buttons) {
    button.getBoundingClientRect = () => {
      const left = 32 + button.offsetLeft - rail.scrollLeft;
      return {left, right: left + button.offsetWidth, width: button.offsetWidth};
    };
  }
  const bar = new Element({}, {'.archive-rail': rail, '.archive-tabs': tabs, '.archive-status': status});
  bar.hidden = true;
  bar.getBoundingClientRect = () => ({bottom: 76});
  const rows = [];
  const sections = [['生活', '技术', '旅行'], ['旅行', '生活', '旅行']].map(categories => {
    const items = categories.map(category => {
      const item = new Element({category}, {'.archive-tag': new Element()});
      item.getBoundingClientRect = () => ({
        top: rows.slice(0, rows.indexOf(item)).filter(x => !x.hidden).length * 100 - scroll
      });
      rows.push(item);
      return item;
    });
    return new Element({}, {'h2 span': new Element(), '.archive-item': items});
  });
  const list = new Element({}, {'.archive-year': sections});
  list.getBoundingClientRect = () => ({top: 76 - scroll});
  list.scrollIntoView = () => { scroll = 0; };
  const archive = new Element({}, {'.archive-bar': bar, '#archive-list': list});
  const window = {addEventListener() {}, scrollBy: ({top}) => { scroll += top; }};
  runInNewContext(source + '\nsetupArchive(archive)', {archive, window});
  return {buttons, slider, status, bar, rail, sections, rows,
    tag: i => rows[i].querySelector('.archive-tag'),
    visible: () => rows.filter(x => !x.hidden).map(x => x.dataset.category),
    focus: () => focused, setScroll: value => { scroll = value; }, getScroll: () => scroll};
}

test('archive filters count matches by year and restore the entire list', () => {
  const f = fixture();
  assert.equal(f.bar.hidden, false);
  f.buttons[2].click();
  assert.deepEqual(f.visible(), ['技术']);
  assert.equal(f.sections[0].querySelector('h2 span').textContent, '1 篇');
  assert.equal(f.sections[1].hidden, true);
  assert.equal(f.status.textContent, '技术，共 1 篇文章');
  assert.equal(f.slider.dataset.tone, 'signal');
  assert.equal(f.slider.style.transform, 'translateX(184px)');
  assert.equal(f.buttons[2].attrs['aria-pressed'], 'true');
  assert.equal(f.tag(1).attrs['aria-pressed'], 'true');
  f.buttons[0].click();
  assert.equal(f.visible().length, 6);
  assert.equal(f.sections[1].hidden, false);
  assert.equal(f.tag(1).attrs['aria-pressed'], 'false');
});

test('a row click keeps that article in view, a second click clears the filter', () => {
  const f = fixture();
  f.setScroll(300);
  const position = () => f.rows[5].getBoundingClientRect().top;
  const before = position();
  f.tag(5).click();
  assert.deepEqual(f.visible(), ['旅行', '旅行', '旅行']);
  assert.equal(position(), before);
  f.tag(5).click();
  assert.equal(position(), before);
  assert.equal(f.visible().length, 6);
  f.buttons[1].click();
  assert.equal(f.getScroll(), 0);
});

test('row tags reveal an offscreen filter in either direction without losing the article', () => {
  const f = fixture();
  f.rail.clientWidth = 180;
  f.setScroll(300);
  const position = f.rows[5].getBoundingClientRect().top;
  const frame = f.rail.getBoundingClientRect();
  for (const index of [3, 0]) {
    const button = f.buttons[index];
    const before = button.getBoundingClientRect();
    assert.ok(before.right > frame.right || before.left < frame.left);
    f.tag(5).click();
    assert.equal(button.attrs['aria-pressed'], 'true');
    const after = button.getBoundingClientRect();
    assert.ok(after.left >= frame.left && after.right <= frame.right);
    assert.equal(f.rows[5].getBoundingClientRect().top, position);
  }
});

test('keyboard selection wraps in both directions and follows Home and End', () => {
  const f = fixture();
  for (const [from, key, to] of [[0, 'ArrowLeft', 3], [3, 'ArrowRight', 0], [0, 'End', 3], [3, 'Home', 0]]) {
    f.buttons[from].press(key);
    assert.equal(f.focus(), f.buttons[to]);
    assert.equal(f.buttons[to].attrs['aria-pressed'], 'true');
  }
});

test('archive keeps post metadata and independent tag buttons, including without scripts', () => {
  const page = read('src/pages/archive.astro');
  const link = page.match(/<a class="entry archive-link"[^]*?<\/a>/)?.[0];
  assert.ok(link);
  assert.match(link, /<PostInfo post=\{p\}/);
  assert.match(link, /src=\{p.thumb\}/);
  assert.doesNotMatch(link, /<button/);
  assert.match(page, /class="archive-tag"[^>]+disabled/);
  const css = read('src/style.css').split('/* Archive tabs */')[1];
  assert.match(css, /prefers-reduced-motion:no-preference/);
  assert.match(css, /:root:not\(\.still\).*\.archive-slider/);
});
