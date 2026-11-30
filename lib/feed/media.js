'use strict';

// The only code that downloads images (spec section 8, item 9). Hostile input assumed.
// https only, host allowlist re-checked on every redirect hop, size and time capped,
// type judged by magic bytes only, no decoding, bot-generated file name.

const crypto = require('node:crypto');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function fail(reason) {
  return { ok: false, reason };
}

// Host-only description for reasons: never a path, query or fragment.
function hostOf(u) {
  return u.hostname.slice(0, 100);
}

function detectExt(buf) {
  if (buf.length >= PNG_MAGIC.length && buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) return 'png';
  if (buf.length >= JPEG_MAGIC.length && buf.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC)) return 'jpg';
  return null;
}

function checkUrl(u, allowSet) {
  if (u.protocol !== 'https:') return 'not https';
  if (u.username || u.password) return 'credentials in url';
  if (u.port && u.port !== '443') return 'port not allowed';
  if (!allowSet.has(u.hostname.toLowerCase())) return `host not allowed: ${hostOf(u)}`;
  return null;
}

async function fetchImage(url, opts = {}) {
  const {
    allowlist = [],
    maxBytes = 8_000_000,
    timeoutMs = 15_000,
    maxRedirects = 3,
    authHeader,
    authHosts = [],
    fetchImpl = globalThis.fetch,
  } = opts;
  const allowSet = new Set(allowlist.map((h) => String(h).toLowerCase()));
  const authSet = new Set(authHosts.map((h) => String(h).toLowerCase()));
  const signal = AbortSignal.timeout(timeoutMs);
  let reader = null;
  // Rejects when the deadline passes, so a stalled body read cannot hang past timeoutMs
  // even if the fetch implementation does not tie the body stream to the signal.
  const aborted = new Promise((_, reject) => {
    const fire = () => reject(new Error('aborted'));
    if (signal.aborted) fire();
    else signal.addEventListener('abort', fire, { once: true });
  });
  aborted.catch(() => {});

  try {
    let current;
    try {
      current = new URL(String(url));
    } catch {
      return fail('invalid url');
    }

    let res;
    for (let hop = 0; ; hop++) {
      const bad = checkUrl(current, allowSet);
      if (bad) return fail(hop === 0 ? bad : `redirect rejected: ${bad}`);

      const headers = { accept: 'image/png,image/jpeg' };
      if (authHeader && authSet.has(current.hostname.toLowerCase())) headers.authorization = authHeader;

      res = await fetchImpl(current.href, { method: 'GET', redirect: 'manual', headers, signal });

      if (REDIRECT_STATUSES.has(res.status)) {
        try { await res.body?.cancel(); } catch { /* ignore */ }
        if (hop >= maxRedirects) return fail('too many redirects');
        const loc = res.headers.get('location');
        if (!loc) return fail('redirect without location');
        try {
          current = new URL(loc, current);
        } catch {
          return fail('invalid redirect location');
        }
        continue;
      }
      break;
    }

    if (res.status < 200 || res.status > 299) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return fail(`http status ${res.status}`);
    }

    const ctype = res.headers.get('content-type');
    if (ctype && !/^\s*image\//i.test(ctype)) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return fail('content-type is not an image');
    }

    const declared = res.headers.get('content-length');
    if (declared !== null && declared !== '') {
      const n = Number(declared);
      if (Number.isFinite(n) && n > maxBytes) {
        try { await res.body?.cancel(); } catch { /* ignore */ }
        return fail('content-length over limit');
      }
    }

    if (!res.body) return fail('empty body');
    reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        reader = null;
        return fail('body over limit');
      }
      chunks.push(value);
    }
    reader = null;

    const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
    const ext = detectExt(buffer);
    if (!ext) return fail('not a png or jpeg (magic bytes)');
    return { ok: true, buffer, ext, filename: `${crypto.randomUUID()}.${ext}` };
  } catch (err) {
    if (reader) {
      try { await reader.cancel(); } catch { /* ignore */ }
    }
    if (signal.aborted) return fail('timeout');
    // Never put err.message in the reason: it can embed the full URL.
    return fail(`fetch failed: ${err && err.name ? String(err.name).slice(0, 50) : 'error'}`);
  }
}

module.exports = { fetchImage };
