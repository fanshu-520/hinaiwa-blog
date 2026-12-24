import {timingSafeEqual} from 'node:crypto';
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {request as httpRequest} from 'node:http';
import {promisify} from 'node:util';

export const IMAGE_LIMIT = 8 * 1024 * 1024;

export function studioPort(raw = '8787') {
  if (!/^[1-9][0-9]{3,4}$/.test(raw) || Number(raw) < 1024 || Number(raw) > 65535) {
    throw new Error('STUDIO_PORT 必须是 1024 到 65535 之间的端口。');
  }
  return Number(raw);
}

const host = 'studio.example.org';
const origin = 'https://' + host;
const assertion = 'cf-access-jwt-assertion';
const sensitive = new Set([
  'host', 'x-forwarded-proto', 'origin', 'x-studio', assertion,
  'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest',
  'content-type', 'content-length', 'content-encoding', 'transfer-encoding', 'authorization', 'cookie',
  'cf-access-authenticated-user-email'
]);

// Node may discard, join, or normalize duplicates in IncomingMessage.headers.
function uniqueHeaders(raw) {
  if (!Array.isArray(raw) || raw.length % 2) return null;
  const headers = Object.create(null);
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i].toLowerCase();
    if (!sensitive.has(name)) continue;
    if (Object.hasOwn(headers, name) || typeof raw[i + 1] !== 'string') return null;
    headers[name] = raw[i + 1];
  }
  return headers;
}

function allowedRequest(method, headers, token) {
  if (!headers || headers.host !== host || headers['x-forwarded-proto'] !== 'https') return false;
  const jwt = headers[assertion];
  if (!jwt || jwt.length > 16384 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(jwt)) return false;
  const site = headers['sec-fetch-site'];
  const read = method === 'GET' || method === 'HEAD';
  if (site === 'same-site' || site === 'cross-site') {
    return read && headers['sec-fetch-mode'] === 'navigate' && headers['sec-fetch-dest'] === 'document';
  }
  if (headers.origin !== undefined && headers.origin !== origin) return false;
  if (read) return site === undefined || site === 'same-origin' || site === 'none';
  if (site !== undefined && site !== 'same-origin') return false;
  if (method !== 'POST' || headers.origin !== origin) return false;
  const supplied = headers['x-studio'];
  return typeof supplied === 'string' && /^[0-9a-f]{64}$/.test(supplied)
    && timingSafeEqual(Buffer.from(supplied), Buffer.from(token));
}

const run = promisify(execFile);
async function tunnelAccount() {
  const {stdout} = await run('/usr/bin/getent', ['passwd', 'nezha-tunnel'], {
    timeout: 1500, maxBuffer: 2048, encoding: 'utf8', env: {PATH: '/usr/bin:/bin', LANG: 'C'}
  });
  return stdout;
}

// Match the established CLIENT row, not the listening socket or the server's UID.
async function fromTunnel(sock, port, writerUid, tcpTable, account) {
  if (sock.remoteAddress !== '127.0.0.1' || sock.localAddress !== '127.0.0.1'
      || sock.localPort !== port || !Number.isInteger(sock.remotePort)) return false;
  const endpoint = n => '0100007F:' + n.toString(16).toUpperCase().padStart(4, '0');
  const client = endpoint(sock.remotePort), server = endpoint(port);
  const row = (await tcpTable()).split('\n').map(line => line.trim().split(/\s+/))
    .find(cols => cols[1] === client && cols[2] === server && cols[3] === '01');
  if (!row || !/^[1-9]\d{0,9}$/.test(row[7]) || Number(row[7]) === writerUid) return false;
  const passwd = (await account()).trimEnd().split(':');
  return passwd.length === 7 && passwd[0] === 'nezha-tunnel' && passwd[2] === row[7] && !sock.destroyed;
}

function verifyAssertion(jwt, request) {
  return new Promise(resolve => {
    const client = request({
      socketPath: '/run/naiwa-auth/studio.sock', method: 'GET', path: '/verify',
      headers: {host, [assertion]: jwt}, agent: false, timeout: 6000,
      signal: AbortSignal.timeout(6000)
    }, response => {
      response.once('error', () => resolve(false));
      response.once('aborted', () => resolve(false));
      response.once('end', () => resolve(response.complete && response.statusCode === 204));
      response.resume();
    });
    client.once('error', () => resolve(false));
    client.once('timeout', () => { client.destroy(); resolve(false); });
    client.end();
  });
}

export function studioAccess({port, token, writerUid, request = httpRequest,
                              tcpTable = () => readFile('/proc/net/tcp', 'utf8'),
                              account = tunnelAccount}) {
  // A new TCP connection always resolves the DynamicUser afresh. Only the
  // socket's peer identity may be reused, never a browser's Access assertion.
  const peers = new WeakSet();
  return async function authorize(raw) {
    try {
      const headers = uniqueHeaders(raw.rawHeaders);
      if (!allowedRequest(raw.method, headers, token)) return false;
      const sock = raw.socket;
      if (!peers.has(sock)) {
        if (!await fromTunnel(sock, port, writerUid, tcpTable, account)) return false;
        peers.add(sock);
      }
      return !sock.destroyed && await verifyAssertion(headers[assertion], request);
    } catch {
      // Do not surface raw request headers or local verifier errors.
      return false;
    }
  };
}

export function isImageUpload(type, data) {
  if (type !== 'application/octet-stream' || !Buffer.isBuffer(data) ||
      data.length === 0 || data.length > IMAGE_LIMIT) return false;
  // Only invoke the decoder for supported signatures. It verifies the full data.
  return data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ||
    data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
    (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP');
}
