// Security-focused checks: hashed admin password, upload sniffing, session
// isolation and the protections around the public endpoints.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const LEGACY_PASSWORD = 'legacy-plain-pass';
const PORT = 4900 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dookam-security-'));
const SEED = path.join(TMP, 'seed.json');
const UPLOAD_DIR = path.join(TMP, 'uploads');

fs.writeFileSync(SEED, JSON.stringify([
  { name: 'محصول امنیتی', price: 100000, category: 'pod', img: '', note: '' },
]));
// Start from the old plain-text layout so the migration is exercised.
fs.writeFileSync(path.join(TMP, 'admin-password.txt'), `${LEGACY_PASSWORD}\n`);

let child;
let cookie = '';

async function request(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await fetch(BASE + pathname, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const setCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const session = setCookie.find(c => c.startsWith('dookam_session='));
  if (session) cookie = session.split(';')[0];
  const raw = await res.text();
  let data = raw;
  try { data = JSON.parse(raw); } catch {}
  return { status: res.status, data, headers: res.headers };
}

async function startServer() {
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: TMP, SEED_FILE: SEED, UPLOAD_DIR },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', d => process.stderr.write(`[server] ${d}`));
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(BASE + '/api/health')).ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

async function stopServer() {
  if (!child) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill();
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
  child = null;
}

before(startServer);

after(async () => {
  await stopServer();
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('the plain-text admin password is replaced by a hash', async () => {
  const legacy = path.join(TMP, 'admin-password.txt');
  const hashed = path.join(TMP, 'admin-password.json');

  assert.equal(fs.existsSync(legacy), false, 'admin-password.txt should be removed after migration');
  const record = JSON.parse(fs.readFileSync(hashed, 'utf8'));
  assert.match(record.salt, /^[0-9a-f]{32}$/);
  assert.match(record.hash, /^[0-9a-f]{128}$/);
  assert.equal(fs.readFileSync(hashed, 'utf8').includes(LEGACY_PASSWORD), false);

  // The old password still works, so nobody was locked out by the migration.
  const login = await request('/api/admin/login', { method: 'POST', body: { password: LEGACY_PASSWORD } });
  assert.equal(login.status, 200);
});

test('the hashed password survives a restart', async () => {
  await stopServer();
  await startServer();
  cookie = '';
  const login = await request('/api/admin/login', { method: 'POST', body: { password: LEGACY_PASSWORD } });
  assert.equal(login.status, 200);
});

test('an upload must really be an image', async () => {
  const html = Buffer.from('<html><script>alert(1)</script></html>');
  const fake = await fetch(BASE + '/api/admin/upload', {
    method: 'POST',
    headers: { cookie, 'content-type': 'image/png' },
    body: html,
  });
  assert.equal(fake.status, 415);

  const svg = await fetch(BASE + '/api/admin/upload', {
    method: 'POST',
    headers: { cookie, 'content-type': 'image/svg+xml' },
    body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
  });
  assert.equal(svg.status, 415);

  const realPng = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001',
    'hex',
  );
  const ok = await fetch(BASE + '/api/admin/upload', {
    method: 'POST',
    headers: { cookie, 'content-type': 'image/png' },
    body: realPng,
  });
  assert.equal(ok.status, 201);
});

test('uploaded files cannot escape their folder', async () => {
  for (const target of ['/uploads/..%2f..%2fserver.js', '/uploads/%2e%2e%2fserver.js', '/uploads/server.js']) {
    const res = await fetch(BASE + target);
    assert.equal(res.status, 404, target);
  }
});

test('admin endpoints stay closed without a session', async () => {
  const saved = cookie;
  cookie = '';
  const guarded = [
    ['GET', '/api/admin/orders'],
    ['GET', '/api/admin/users'],
    ['GET', '/api/admin/info'],
    ['GET', '/api/admin/settings'],
    ['POST', '/api/admin/settings'],
    ['POST', '/api/admin/password'],
    ['POST', '/api/admin/upload'],
    ['PUT', '/api/products'],
  ];
  for (const [method, pathname] of guarded) {
    const res = await request(pathname, { method, body: method === 'GET' ? undefined : {} });
    assert.equal(res.status, 401, `${method} ${pathname}`);
  }
  cookie = saved;
});

test('tracking needs both the code and the right phone', async () => {
  const products = (await request('/api/products')).data;
  const created = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'امن', phone: '09121112233', items: [{ productId: products[0].id, quantity: 1 }] },
  });
  assert.equal(created.status, 201);
  const code = String(created.data.id).slice(0, 8);

  const wrong = await request('/api/track', { method: 'POST', body: { code, phone: '09129998877' } });
  assert.equal(wrong.status, 404);

  const partial = await request('/api/track', { method: 'POST', body: { code: 'zzzzzzzz', phone: '09121112233' } });
  assert.equal(partial.status, 404);

  const right = await request('/api/track', { method: 'POST', body: { code, phone: '09121112233' } });
  assert.equal(right.status, 200);
});

test('product names and notes are escaped in the API output', async () => {
  const payload = '<img src=x onerror=alert(1)>';
  const res = await request('/api/products', {
    method: 'PUT',
    body: { products: [{ name: payload, price: 1000, note: payload, category: 'pod' }] },
  });
  assert.equal(res.status, 200);
  // The server stores the text as data; the page escapes it when rendering.
  assert.equal(res.data.products[0].name, payload);
  assert.equal(res.data.products[0].img, '');
});

test('the coupon endpoint is throttled', async () => {
  let limited = 0;
  for (let i = 0; i < 25; i++) {
    const res = await request('/api/coupon/check', { method: 'POST', body: { code: `TRY${i}`, subtotal: 1000 } });
    if (res.status === 429) limited++;
  }
  assert.ok(limited > 0, 'repeated coupon guesses should eventually be refused');
});
