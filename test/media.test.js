'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchImage } = require('../lib/feed/media.js');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);
const OK_HOST = 'img.example.com';
const ALLOW = [OK_HOST, 'cdn.example.com'];
const URL_OK = `https://${OK_HOST}/a/b.png?sig=SECRETSIG&x=1`;

const img = (body, headers = { 'content-type': 'image/png' }, status = 200) =>
  new Response(body, { status, headers });
const redirect = (loc, status = 302) => new Response(null, { status, headers: { location: loc } });
const once = (res) => async () => res;

function assertNoQuery(r) {
  assert.equal(r.ok, false);
  assert.ok(!/[?]|SECRETSIG|sig=/.test(r.reason), `reason leaks query: ${r.reason}`);
}

test('valid PNG', async () => {
  const r = await fetchImage(URL_OK, { allowlist: ALLOW, fetchImpl: once(img(PNG)) });
  assert.equal(r.ok, true);
  assert.equal(r.ext, 'png');
  assert.ok(r.buffer.equals(PNG));
  assert.match(r.filename, /^[0-9a-f-]{36}\.png$/);
});

test('valid JPEG', async () => {
  const r = await fetchImage(URL_OK, { allowlist: ALLOW, fetchImpl: once(img(JPG, { 'content-type': 'image/jpeg' })) });
  assert.equal(r.ok, true);
  assert.equal(r.ext, 'jpg');
  assert.match(r.filename, /\.jpg$/);
});

test('type judged by magic bytes, not content-type or extension', async () => {
  const r = await fetchImage(URL_OK, { allowlist: ALLOW, fetchImpl: once(img(JPG, { 'content-type': 'image/png' })) });
  assert.equal(r.ok, true);
  assert.equal(r.ext, 'jpg');
});

test('missing content-type is allowed if magic bytes are good', async () => {
  const r = await fetchImage(URL_OK, { allowlist: ALLOW, fetchImpl: once(img(PNG, {})) });
  assert.equal(r.ok, true);
});

test('wrong magic bytes rejected (GIF, HTML, empty)', async () => {
  for (const body of [Buffer.from('GIF89a......'), Buffer.from('<html>hi</html>'), Buffer.alloc(0), Buffer.from([0x89, 0x50])]) {
    const r = await fetchImage(URL_OK, { allowlist: ALLOW, fetchImpl: once(img(body)) });
    assertNoQuery(r);
  }
});

test('http:// rejected without calling fetch', async () => {
  let called = false;
  const r = await fetchImage(`http://${OK_HOST}/a.png?sig=SECRETSIG`, {
    allowlist: ALLOW, fetchImpl: async () => { called = true; return img(PNG); },
  });
  assertNoQuery(r);
  assert.equal(called, false);
});

test('non-allowlisted host rejected without calling fetch; invalid url never throws', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return img(PNG); };
  const r = await fetchImage('https://evil.example.net/a.png?sig=SECRETSIG', { allowlist: ALLOW, fetchImpl });
  assertNoQuery(r);
  assert.equal(called, false);
  // lookalike / subdomain does not match (exact match only)
  assert.equal((await fetchImage(`https://x.${OK_HOST}/a.png`, { allowlist: ALLOW, fetchImpl })).ok, false);
  assert.equal((await fetchImage(`https://${OK_HOST}.evil.com/a.png`, { allowlist: ALLOW, fetchImpl })).ok, false);
  assert.equal((await fetchImage('https://user:pw@img.example.com/a.png', { allowlist: ALLOW, fetchImpl })).ok, false);
  assert.equal((await fetchImage('not a url', { allowlist: ALLOW, fetchImpl })).ok, false);
  assert.equal((await fetchImage(undefined, { allowlist: ALLOW, fetchImpl })).ok, false);
  assert.equal(called, false);
});

test('redirect to non-allowlisted host is rejected', async () => {
  const seen = [];
  const r = await fetchImage(URL_OK, {
    allowlist: ALLOW,
    fetchImpl: async (u) => { seen.push(u); return redirect('https://evil.example.net/x.png?sig=SECRETSIG'); },
  });
  assertNoQuery(r);
  assert.equal(seen.length, 1);
});

test('redirect to http is rejected', async () => {
  const r = await fetchImage(URL_OK, { allowlist: ALLOW, fetchImpl: async () => redirect(`http://${OK_HOST}/x.png`) });
  assert.equal(r.ok, false);
});

test('redirect to allowlisted host is followed (absolute and relative); uses redirect: manual', async () => {
  const calls = [];
  const fetchImpl = async (u, init) => {
    calls.push({ u: String(u), redirect: init.redirect });
    if (calls.length === 1) return redirect('https://cdn.example.com/real.png?token=abc');
    if (calls.length === 2) return redirect('/other/real2.png', 301);
    return img(PNG);
  };
  const r = await fetchImage(URL_OK, { allowlist: ALLOW, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.redirect === 'manual'));
  assert.equal(calls[2].u, 'https://cdn.example.com/other/real2.png');
});

test('too many redirects', async () => {
  let n = 0;
  const r = await fetchImage(URL_OK, {
    allowlist: ALLOW, maxRedirects: 3,
    fetchImpl: async () => { n++; return redirect(`https://${OK_HOST}/loop?sig=SECRETSIG`); },
  });
  assertNoQuery(r);
  assert.equal(n, 4); // initial + 3 redirects, then give up
});

test('Content-Length over the cap is rejected without reading the body', async () => {
  let pulled = false;
  const body = new ReadableStream({ pull(c) { pulled = true; c.enqueue(PNG); c.close(); } }, { highWaterMark: 0 });
  const r = await fetchImage(URL_OK, {
    allowlist: ALLOW, maxBytes: 1000,
    fetchImpl: once(new Response(body, { headers: { 'content-type': 'image/png', 'content-length': '5000' } })),
  });
  assertNoQuery(r);
  assert.equal(pulled, false);
});

test('streamed body over the cap without Content-Length stops and cancels the reader', async () => {
  let pulls = 0;
  let cancelled = false;
  const chunk = new Uint8Array(1024).fill(7);
  chunk.set(PNG.subarray(0, 8));
  const body = new ReadableStream({
    pull(c) { pulls++; c.enqueue(chunk); if (pulls > 10_000) c.close(); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const r = await fetchImage(URL_OK, {
    allowlist: ALLOW, maxBytes: 4096,
    fetchImpl: once(new Response(body, { headers: { 'content-type': 'image/png' } })),
  });
  assertNoQuery(r);
  assert.equal(cancelled, true);
  assert.ok(pulls <= 6, `read too much: ${pulls} pulls`);
});

test('body exactly at the cap is accepted', async () => {
  const exact = Buffer.concat([PNG, Buffer.alloc(100 - PNG.length)]);
  const r = await fetchImage(URL_OK, { allowlist: ALLOW, maxBytes: 100, fetchImpl: once(img(exact)) });
  assert.equal(r.ok, true);
});

test('non-image content type rejected', async () => {
  for (const ct of ['text/html', 'application/octet-stream', 'application/json']) {
    const r = await fetchImage(URL_OK, { allowlist: ALLOW, fetchImpl: once(img(PNG, { 'content-type': ct })) });
    assertNoQuery(r);
  }
});

test('non-2xx rejected', async () => {
  for (const status of [400, 403, 404, 500, 503]) {
    const r = await fetchImage(URL_OK, { allowlist: ALLOW, fetchImpl: once(img(PNG, {}, status)) });
    assertNoQuery(r);
  }
});

test('timeout via abort signal', async () => {
  const fetchImpl = (u, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  });
  const t0 = Date.now();
  const r = await fetchImage(URL_OK, { allowlist: ALLOW, timeoutMs: 50, fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'timeout');
  assert.ok(Date.now() - t0 < 2000);
});

test('timeout while the body is stalling', async () => {
  let cancelled = false;
  const body = new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  const fetchImpl = async (u, { signal }) => {
    const res = new Response(body, { headers: { 'content-type': 'image/png' } });
    return res;
  };
  const r = await fetchImage(URL_OK, { allowlist: ALLOW, timeoutMs: 50, fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'timeout');
});

test('fetch that throws never throws out; reason has no query', async () => {
  const r = await fetchImage(URL_OK, {
    allowlist: ALLOW, fetchImpl: async (u) => { throw new Error(`boom ${u}`); },
  });
  assertNoQuery(r);
});

test('auth header only goes to authHosts, including across redirects', async () => {
  const seen = [];
  const fetchImpl = async (u, init) => {
    seen.push({ host: new URL(u).hostname, auth: init.headers.authorization });
    if (seen.length === 1) return redirect('https://cdn.example.com/x.png');
    return img(PNG);
  };
  const r = await fetchImage(URL_OK, {
    allowlist: ALLOW, authHeader: 'XBL3.0 x=secret', authHosts: [OK_HOST], fetchImpl,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(seen, [
    { host: OK_HOST, auth: 'XBL3.0 x=secret' },
    { host: 'cdn.example.com', auth: undefined },
  ]);
  // no authHosts at all: never sent
  const seen2 = [];
  await fetchImage(URL_OK, {
    allowlist: ALLOW, authHeader: 'XBL3.0 x=secret',
    fetchImpl: async (u, init) => { seen2.push(init.headers.authorization); return img(PNG); },
  });
  assert.deepEqual(seen2, [undefined]);
});

test('filename never derives from the URL', async () => {
  const u = `https://${OK_HOST}/../../etc/passwd/evil%00name.png?sig=SECRETSIG`;
  const names = new Set();
  for (let i = 0; i < 5; i++) {
    const r = await fetchImage(u, { allowlist: ALLOW, fetchImpl: once(img(PNG)) });
    assert.equal(r.ok, true);
    assert.match(r.filename, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/);
    for (const part of ['evil', 'passwd', 'SECRETSIG', 'etc', OK_HOST]) assert.ok(!r.filename.includes(part));
    names.add(r.filename);
  }
  assert.equal(names.size, 5);
});
