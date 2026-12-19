import {timingSafeEqual} from 'node:crypto';

export const IMAGE_LIMIT = 8 * 1024 * 1024;

export function studioPort(raw = '8787') {
  if (!/^[1-9][0-9]{3,4}$/.test(raw) || Number(raw) < 1024 || Number(raw) > 65535) {
    throw new Error('STUDIO_PORT 必须是 1024 到 65535 之间的端口。');
  }
  return Number(raw);
}

// Same-account SSH forwarding is checked separately on the raw TCP socket.
export function allowedRequest(method, headers, port, token) {
  const host = '127.0.0.1:' + port;
  const origin = 'http://' + host;
  const site = headers['sec-fetch-site'];
  if (headers.host !== host || (site !== undefined && !['same-origin', 'none'].includes(site))) return false;
  if (headers.origin !== undefined && headers.origin !== origin) return false;
  if (method === 'GET' || method === 'HEAD') return true;
  if (method !== 'POST' || headers.origin !== origin) return false;
  const supplied = headers['x-studio'];
  return typeof supplied === 'string' && /^[0-9a-f]{64}$/.test(supplied)
    && timingSafeEqual(Buffer.from(supplied), Buffer.from(token));
}

export function isImageUpload(type, data) {
  if (type !== 'application/octet-stream' || !Buffer.isBuffer(data) ||
      data.length === 0 || data.length > IMAGE_LIMIT) return false;
  // Only invoke the decoder for supported signatures. It verifies the full data.
  return data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ||
    data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
    (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP');
}
