import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import Fastify from 'fastify';
import {studioPort, studioAccess, IMAGE_LIMIT, isImageUpload} from '../admin/policy.mjs';
import {checkPost} from '../src/publication.mjs';
import {checkAssets} from '../scripts/assets.mjs';

test('the studio title and masthead use the current brand', () => {
  const html = readFileSync(new URL('../admin/web/index.html', import.meta.url), 'utf8');
  assert.match(html, /<title>奶蛙 · 写作台<\/title>/);
  assert.match(html, /<header>.*奶蛙的博客/);
  assert.doesNotMatch(html, /奶娃/);
});

test('only explicit nonprivileged ports are accepted', () => {
  assert.equal(studioPort(), 8787);
  assert.equal(studioPort('65535'), 65535);
  for (const value of ['0', '443', '65536', '1e4', '']) {
    assert.throws(() => studioPort(value));
  }
});

const host = 'studio.example.org';
const assertion = 'cf-access-jwt-assertion';
const token = 'a'.repeat(64);
const baseHeaders = {host, 'x-forwarded-proto': 'https', [assertion]: 'fake.signed.owner'};
const writeHeaders = {origin: 'https://' + host, 'sec-fetch-site': 'same-origin', 'x-studio': token};
const loopback = {remoteAddress:'127.0.0.1', localAddress:'127.0.0.1', localPort:8787, remotePort:49152};
const tcp = uid => '0: 0100007F:C000 0100007F:2253 01 0:0 0:0 0 ' + uid + ' 0 123\n';

// No real getent process, TCP connection, verifier or credential is used here.
function fixture() {
  const env = {uid:61234, table:tcp(61234), status:204, complete:true, calls:[], lookups:0};
  const authorize = studioAccess({
    port:8787, token, writerUid:1000,
    tcpTable:async () => env.table,
    account:async () => {
      env.lookups++;
      if (!env.uid) throw new Error('Unavailable');
      return 'nezha-tunnel:x:' + env.uid + ':61234:Service:/:/usr/sbin/nologin\n';
    },
    request(options, callback) {
      env.calls.push(options);
      const client = new EventEmitter();
      client.destroy = () => { env.destroyed = true; };
      client.end = () => {
        if (env.status === 'error') return client.emit('error', new Error('Unavailable'));
        if (env.status === 'timeout') return client.emit('timeout');
        const response = Object.assign(Readable.from([]), {statusCode:env.status, complete:env.complete});
        callback(response);
      };
      return client;
    }
  });
  env.authorize = authorize;
  env.allow = (method, overrides = {}, socket = {...loopback}, extra = []) => {
    const headers = {...baseHeaders, ...overrides};
    const rawHeaders = Object.entries(headers).filter(([,v]) => v !== undefined).flat().concat(extra);
    return authorize({method, rawHeaders, socket});
  };
  return env;
}

test('every request uses the private verifier, sending only the fixed host and assertion', async () => {
  const env = fixture();
  const peer = {...loopback};
  assert.ok(await env.allow('GET', {cookie:'example=1', authorization:'unused'}, peer));
  assert.ok(await env.allow('HEAD', {'sec-fetch-site':'none'}, peer));
  assert.ok(await env.allow('POST', writeHeaders, peer));
  env.status = 403;
  assert.equal(await env.allow('POST', {...writeHeaders, [assertion]:'fake.expired.owner'}, peer), false);
  assert.equal(env.lookups, 1);
  assert.equal(env.calls.length, 4);
  for (const [i, call] of env.calls.entries()) {
    assert.equal(call.socketPath, '/run/naiwa-auth/studio.sock');
    assert.equal(call.method, 'GET');
    assert.equal(call.path, '/verify');
    assert.equal(call.agent, false);
    assert.equal(call.timeout, 6000);
    assert.ok(call.signal instanceof AbortSignal);
    assert.deepEqual(call.headers, {host, [assertion]:i === 3 ? 'fake.expired.owner' : baseHeaders[assertion]});
  }
});

test('only a complete 204 from the verifier allows access', async () => {
  const env = fixture();
  for (const status of [200, 302, 401, 403, 500, 'error', 'timeout']) {
    env.status = status;
    assert.equal(await env.allow('GET'), false);
  }
  assert.equal(env.destroyed, true);
  env.status = 204;
  env.complete = false;
  assert.equal(await env.allow('GET'), false);
});

test('Fastify checks the raw headers before reading uploads or handling nested routes', async t => {
  const env = fixture();
  const app = Fastify({logger:false});
  t.after(() => app.close());
  let parsed = 0;
  app.addHook('onRequest', async (req, reply) => {
    Object.assign(req.raw.socket, loopback);
    if (!await env.authorize(req.raw)) return reply.code(403).send();
  });
  app.get('/', async () => 'editor');
  app.register(async child => {
    child.addContentTypeParser('application/octet-stream', {parseAs:'buffer'}, (req, bytes, done) => {
      parsed++;
      done(null, bytes);
    });
    child.post('/video/chunk', async req => ({size:req.body.length}));
  });
  const get = headers => app.inject({method:'GET', url:'/', headers});
  assert.equal((await get(baseHeaders)).statusCode, 200);
  assert.equal((await get({...baseHeaders, host:[host, host]})).statusCode, 403);
  const post = headers => app.inject({
    method:'POST', url:'/video/chunk', payload:Buffer.from('test'),
    headers:{...baseHeaders, ...writeHeaders, 'content-type':'application/octet-stream', ...headers}
  });
  assert.equal((await post({'x-studio':[token, token]})).statusCode, 403);
  assert.equal((await post({origin:'https://other.example.test'})).statusCode, 403);
  env.status = 401;
  assert.equal((await post({})).statusCode, 403);
  assert.equal(parsed, 0);
  env.status = 204;
  const result = await post({});
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.json(), {size:4});
  assert.equal(parsed, 1);
});

test('the public HTTPS host, a single assertion and unambiguous headers are mandatory', async () => {
  const env = fixture();
  for (const overrides of [
    {host:'127.0.0.1:8787'}, {host:'localhost:8787'}, {host:'other.example.test'},
    {'x-forwarded-proto':undefined}, {'x-forwarded-proto':'http'}, {'x-forwarded-proto':'https, http'},
    {[assertion]:undefined, 'cf-access-authenticated-user-email':'owner@example.test'},
    {[assertion]:''}, {[assertion]:'a.b.c, a.b.c'}, {[assertion]:'a.b.' + 'x'.repeat(16384)}
  ]) assert.equal(await env.allow('GET', overrides), false);
  const fields = {...baseHeaders, ...writeHeaders, 'sec-fetch-mode':'cors', 'content-type':'application/json'};
  for (const [key, value] of Object.entries(fields)) {
    assert.equal(await env.allow('POST', fields, {...loopback}, [key.toUpperCase(), value]), false, key);
  }
  assert.equal(env.calls.length, 0);
});

test('cross-site reads are restricted to top-level document navigation', async () => {
  const env = fixture();
  for (const site of ['same-site', 'cross-site']) {
    const nav = {'sec-fetch-site':site, 'sec-fetch-mode':'navigate', 'sec-fetch-dest':'document'};
    assert.ok(await env.allow('GET', nav));
    assert.ok(await env.allow('HEAD', nav));
    for (const dest of ['iframe', 'script', 'image', 'video', 'empty', undefined]) {
      assert.equal(await env.allow('GET', {...nav, 'sec-fetch-dest':dest}), false);
    }
    assert.equal(await env.allow('GET', {...nav, 'sec-fetch-mode':'cors'}), false);
    assert.equal(await env.allow('POST', {...writeHeaders, ...nav}), false);
  }
  assert.equal(await env.allow('GET', {origin:'https://other.example.test'}), false);
  assert.ok(await env.allow('GET', {'sec-fetch-site':'same-origin', 'sec-fetch-dest':'video'}));
});

test('writes require POST, exact same-origin HTTPS and the current process token', async () => {
  const env = fixture();
  for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    assert.equal(await env.allow(method, writeHeaders), false);
  }
  for (const overrides of [
    {origin:undefined}, {origin:'null'}, {origin:'http://127.0.0.1:8787'},
    {origin:'http://' + host}, {origin:'https://example.org'}, {origin:'https://' + host + '/'},
    {'x-studio':undefined}, {'x-studio':'b'.repeat(64)}, {'x-studio':'short'},
    {'sec-fetch-site':'none'}, {'sec-fetch-site':'cross-site'}
  ]) assert.equal(await env.allow('POST', {...writeHeaders, ...overrides}), false);
  assert.equal(env.calls.length, 0);
  for (const type of ['application/json', 'application/octet-stream', 'video/mp4']) {
    assert.ok(await env.allow('POST', {...writeHeaders, 'content-type':type}));
  }
});

test('the established client must be the active tunnel UID, never the writer or listener', async () => {
  const env = fixture();
  for (const socket of [{remoteAddress:'192.0.2.1'}, {localPort:8788}, {remotePort:49153}, {destroyed:true}]) {
    assert.equal(await env.allow('GET', {}, {...loopback, ...socket}), false);
  }
  for (const table of ['', tcp(0), tcp(1000), tcp(61235), tcp(61234).replace(' 01 ', ' 0A '),
                       tcp(61234).replace('C000 0100007F:2253', '2253 0100007F:C000')]) {
    env.table = table;
    assert.equal(await env.allow('GET'), false);
  }
  env.uid = 1000;
  env.table = tcp(1000);
  assert.equal(await env.allow('GET'), false);
  env.uid = null;
  env.table = tcp(61234);
  assert.equal(await env.allow('GET'), false);
  assert.equal(env.calls.length, 0);
  env.uid = 61234;
  assert.ok(await env.allow('GET'));
  env.uid = 61235;
  assert.equal(await env.allow('GET'), false);
  env.table = tcp(61235);
  assert.ok(await env.allow('GET'));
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
