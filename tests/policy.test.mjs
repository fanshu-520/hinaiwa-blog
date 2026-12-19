import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {studioPort, allowedRequest, IMAGE_LIMIT, isImageUpload} from '../admin/policy.mjs';
import {checkPost} from '../src/publication.mjs';
import {checkAssets} from '../scripts/assets.mjs';

test('only explicit nonprivileged ports are accepted', () => {
  assert.equal(studioPort(), 8787);
  assert.equal(studioPort('65535'), 65535);
  for (const value of ['0', '443', '65536', '1e4', '']) {
    assert.throws(() => studioPort(value));
  }
});

test('writes require the exact loopback origin and a current token', () => {
  const host = '127.0.0.1:8787';
  const token = 'a'.repeat(64);
  const headers = {host, origin: 'http://' + host, 'x-studio': token};
  const allow = (method, h) => allowedRequest(method, h, 8787, token);
  assert.ok(allow('GET', {host}));
  assert.ok(allow('HEAD', {host}));
  assert.ok(allow('POST', headers));
  assert.ok(!allow('PUT', headers));
  assert.ok(!allow('POST', {host}));
  assert.ok(!allow('POST', {...headers, origin: undefined}));
  assert.ok(!allow('POST', {...headers, 'x-studio': 'b'.repeat(64)}));
  assert.ok(!allow('GET', {host: 'example.org'}));
  assert.ok(!allow('GET', {host, 'sec-fetch-site': 'cross-site'}));
});

test('the image decoder only receives bounded binary image data', () => {
  const type = 'application/octet-stream';
  const bytes = Buffer.from('89504e470d0a1a0a','hex');
  assert.ok(isImageUpload(type, bytes));
  assert.ok(isImageUpload(type, Buffer.from('ffd8ff', 'hex')));
  assert.ok(isImageUpload(type, Buffer.from('RIFF1234WEBP')));
  assert.ok(!isImageUpload(type, 'photo.jpg'));
  assert.ok(!isImageUpload(type, {name: 'photo.png'}));
  assert.ok(!isImageUpload('application/json', bytes));
  assert.ok(!isImageUpload(type, Buffer.alloc(0)));
  assert.ok(!isImageUpload(type, Buffer.alloc(IMAGE_LIMIT + 1)));
});

test('public posts reject reserved paths and likely private material', () => {
  checkPost('first-post', '笔记 https://example.org');
  for (const slug of ['admin', 'about', 'media', 'archive', 'x'.repeat(65)]) {
    assert.throws(() => checkPost(slug, '笔记'));
  }
  for (const sample of ['password=' + 'x'.repeat(18), 'ss' + '://example.org']) {
    assert.throws(() => checkPost('first-post', sample), /凭据/);
  }
});

test('public assets have a closed file list, including the media directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blog-policy-'));
  try {
    for (const asset of ['ui.js', 'theme.js', 'harbour-day.webp']) writeFileSync(join(dir, asset), '');
    const media = join(dir, 'media');
    mkdirSync(media);
    writeFileSync(join(media, 'f'.repeat(64) + '.webp'), '');
    checkAssets(dir);
    const photo = join(media, 'draft.webp');
    writeFileSync(photo, '');
    assert.throws(() => checkAssets(dir));
    rmSync(photo);
    writeFileSync(join(dir, 'backup.zip'), '');
    assert.throws(() => checkAssets(dir));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
