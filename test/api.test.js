// API contract tests for the Dookam backend.
// Run with: npm test   (or: node --test test/)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const httpRequest = require('node:http');
const fs = require('node:fs');
const zlib = require('node:zlib');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'test-password-123';
const PORT = 3800 + Math.floor(Math.random() * 150);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dookam-test-'));
const SEED = path.join(TMP, 'seed.json');

fs.writeFileSync(SEED, JSON.stringify([
  { name: 'پاد تست', price: 100000, category: 'pod', img: 'a.jpg', img2: '', img3: '', badge: '', badgeClass: '', note: 'توضیح', disabled: false },
  { name: 'سالت تست', price: 250000, category: 'salt', img: 'b.jpg', img2: '', img3: '', badge: 'جدید', badgeClass: 'badge', note: '', disabled: false },
]));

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
    redirect: 'manual',
  });
  const setCookie = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  const session = setCookie.find(c => c.startsWith('dookam_session='));
  if (session) {
    const pair = session.split(';')[0];
    cookie = pair.endsWith('dookam_session=') ? '' : pair;
  }
  const raw = await res.text();
  let data = raw;
  try { data = JSON.parse(raw); } catch {}
  return { status: res.status, data, headers: res.headers, contentType: res.headers.get('content-type') || '' };
}

before(async () => {
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), ADMIN_PASSWORD: PASSWORD, DATA_DIR: TMP, SEED_FILE: SEED },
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
});

after(async () => {
  if (child) {
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
  }
  // Windows keeps a handle on files for a moment after the process ends.
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('health reports counts', async () => {
  const res = await request('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { ok: true, products: 2, orders: 0 });
});

test('serves the storefront as HTML with an ETag', async () => {
  const res = await request('/');
  assert.equal(res.status, 200);
  assert.match(res.contentType, /text\/html/);
  assert.match(res.data, /products-container/);
  assert.ok(res.headers.get('etag'));
  const again = await request('/', { headers: { 'if-none-match': res.headers.get('etag') } });
  assert.equal(again.status, 304);
});

test('gzip compresses the page', async () => {
  const raw = await new Promise((resolve, reject) => {
    httpRequest.get(`${BASE}/`, { headers: { 'accept-encoding': 'identity' } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  const zipped = await new Promise((resolve, reject) => {
    httpRequest.get(`${BASE}/`, { headers: { 'accept-encoding': 'gzip' } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.ok(zipped.body.length < raw.body.length / 2);
  assert.match(zlib.gunzipSync(zipped.body).toString('utf8'), /products-container/);
  assert.equal(raw.headers['content-encoding'], undefined);
});

test('does not expose source, data or seed files', async () => {
  for (const p of ['/data/store.json', '/server.js', '/product.seed.json', '/package.json', '/BACKEND.md', '/.gitignore', '/../server.js', '/tools/extract-seed.js']) {
    const res = await request(p);
    assert.equal(res.status, 404, p);
  }
});

test('seeds products with numeric prices and ids', async () => {
  const res = await request('/api/products');
  assert.equal(res.status, 200);
  assert.equal(res.data.length, 2);
  assert.equal(res.data[0].name, 'پاد تست');
  assert.equal(res.data[0].price, 100000);
  assert.equal(typeof res.data[0].price, 'number');
  assert.ok(res.data[0].id);
  assert.equal(res.data[1].badge, 'جدید');
});

test('product writes require a session', async () => {
  const res = await request('/api/products', { method: 'PUT', body: { products: [] } });
  assert.equal(res.status, 401);
});

test('logs in and reports the session', async () => {
  const res = await request('/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(res.status, 200);
  const setCookie = res.headers.getSetCookie()[0];
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.deepEqual((await request('/api/admin/session')).data, { admin: true });
});

test('admin login accepts the admin phone and rejects a wrong one', async () => {
  const wrong = await request('/api/admin/login', { method: 'POST', body: { password: PASSWORD, phone: '09120000000' } });
  assert.equal(wrong.status, 401);

  const right = await request('/api/admin/login', { method: 'POST', body: { password: PASSWORD, phone: '09122722912' } });
  assert.equal(right.status, 200);
  assert.deepEqual((await request('/api/admin/session')).data, { admin: true });
});

test('replaces products, keeps ids by name and validates input', async () => {
  const list = (await request('/api/products')).data;
  const updated = [{ ...list[0], price: 120000 }, { ...list[1], name: 'سالت تست ۲' }];
  const res = await request('/api/products', { method: 'PUT', body: { products: updated } });
  assert.equal(res.status, 200);
  assert.equal(res.data.count, 2);
  assert.equal(res.data.products[0].id, list[0].id);
  assert.equal(res.data.products[0].price, 120000);

  const after = (await request('/api/products')).data;
  assert.equal(after[0].price, 120000);
  assert.equal(after[1].name, 'سالت تست ۲');

  assert.equal((await request('/api/products', { method: 'PUT', body: { products: [{ name: '', price: -1 }] } })).status, 400);
  assert.equal((await request('/api/products', { method: 'PUT', body: { products: 'x' } })).status, 400);
});

test('sanitizes product urls and badges', async () => {
  const list = (await request('/api/products')).data;
  const res = await request('/api/products', {
    method: 'PUT',
    body: { products: [{ ...list[0], img: 'javascript:alert(1)', badgeClass: 'x" onclick="alert(1)', badge: 'هک' }, list[1]] },
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.products[0].img, '');
  assert.equal(res.data.products[0].badge, '');
  assert.equal(res.data.products[0].badgeClass, '');
});

test('creates orders with server-side prices and stores them', async () => {
  const products = (await request('/api/products')).data;
  const res = await request('/api/orders', {
    method: 'POST',
    body: {
      customerName: 'علی',
      phone: '09120000000',
      items: [
        { productId: products[0].id, quantity: 2, price: 1, flavor: 'موز' },
        { productId: products[1].id, quantity: 1 },
      ],
    },
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.total, 120000 * 2 + 250000);
  assert.equal(res.data.status, 'pending');

  const orders = await request('/api/admin/orders');
  assert.equal(orders.status, 200);
  assert.equal(orders.data.length, 1);
  assert.equal(orders.data[0].items[0].unitPrice, 120000);
  assert.equal(orders.data[0].items[0].flavor, 'موز');
  assert.equal(orders.data[0].customerName, 'علی');
  assert.equal(orders.data[0].phone, '09120000000');
});

test('resolves legacy cart items by product name', async () => {
  const res = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'مریم', phone: '0935', items: [{ productName: 'سالت تست ۲', quantity: 1 }] },
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.total, 250000);
});

test('rejects invalid orders', async () => {
  const products = (await request('/api/products')).data;
  const cases = [
    { customerName: '', phone: '0912', items: [{ productId: products[0].id, quantity: 1 }] },
    { customerName: 'x', phone: '  ', items: [{ productId: products[0].id, quantity: 1 }] },
    { customerName: 'x', phone: '0912', items: [] },
    { customerName: 'x', phone: '0912', items: [{ productId: products[0].id, quantity: 0 }] },
    { customerName: 'x', phone: '0912', items: [{ productId: products[0].id, quantity: 1.5 }] },
    { customerName: 'x', phone: '0912', items: [{ productId: products[0].id, quantity: 100 }] },
    { customerName: 'x', phone: '0912', items: [{ productId: 'missing', quantity: 1 }] },
  ];
  for (const body of cases) {
    const res = await request('/api/orders', { method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.ok(res.data.error);
  }
});

test('admin can add a manual order, change status and delete it', async () => {
  const products = (await request('/api/products')).data;
  const created = await request('/api/admin/orders', {
    method: 'POST',
    body: { customerName: 'دستی', items: [{ productId: products[0].id, quantity: 3 }] },
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.total, 360000);

  const patched = await request(`/api/admin/orders/${created.data.id}`, { method: 'PATCH', body: { status: 'done' } });
  assert.equal(patched.status, 200);
  const listed = (await request('/api/admin/orders')).data.find(o => o.id === created.data.id);
  assert.equal(listed.status, 'done');

  assert.equal((await request(`/api/admin/orders/${created.data.id}`, { method: 'PATCH', body: { status: 'weird' } })).status, 400);
  assert.equal((await request('/api/admin/orders/does-not-exist', { method: 'PATCH', body: { status: 'done' } })).status, 404);

  const removed = await request(`/api/admin/orders/${created.data.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await request('/api/admin/orders')).data.find(o => o.id === created.data.id), undefined);
});

test('rejects malformed JSON without crashing', async () => {
  const res = await fetch(BASE + '/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(res.status, 400);
  assert.equal((await request('/api/health')).status, 200);
});

test('logout ends the session', async () => {
  assert.equal((await request('/api/admin/logout', { method: 'POST', body: {} })).status, 200);
  assert.equal((await request('/api/admin/orders')).status, 401);
  assert.deepEqual((await request('/api/admin/session')).data, { admin: false });
});

test('locks out repeated wrong passwords', async () => {
  const first = await request('/api/admin/login', { method: 'POST', body: { password: 'nope' } });
  assert.equal(first.status, 401);
  assert.ok(first.data.attemptsLeft >= 1);
  let last;
  for (let i = 0; i < 6; i++) last = await request('/api/admin/login', { method: 'POST', body: { password: 'nope' } });
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
  assert.match(last.data.error, /صبر/);
});

/* ---------------------------------------------------------------- accounts */

let userCookie = '';

async function asUser(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (userCookie) headers.cookie = userCookie;
  const res = await fetch(BASE + pathname, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: 'manual',
  });
  const setCookie = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  const session = setCookie.find(c => c.startsWith('dookam_user='));
  if (session) {
    const pair = session.split(';')[0];
    userCookie = pair.endsWith('dookam_user=') ? '' : pair;
  }
  const raw = await res.text();
  let data = raw;
  try { data = JSON.parse(raw); } catch {}
  return { status: res.status, data, headers: res.headers };
}

test('nobody is signed in at the start', async () => {
  const res = await asUser('/api/auth/session');
  assert.equal(res.status, 200);
  assert.equal(res.data.user, null);
});

test('registration rejects weak input', async () => {
  const cases = [
    { name: 'ع', phone: '09121110000', password: 'secret123' },
    { name: 'علی تست', phone: '12345', password: 'secret123' },
    { name: 'علی تست', phone: '09121110000', password: '123' },
  ];
  for (const body of cases) {
    const res = await asUser('/api/auth/register', { method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.ok(res.data.error);
  }
});

test('registers a customer and opens a session', async () => {
  const res = await asUser('/api/auth/register', {
    method: 'POST',
    body: { name: 'علی تست', phone: '09121110000', password: 'secret123' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.user.name, 'علی تست');
  assert.equal(res.data.user.phone, '09121110000');
  assert.ok(res.data.user.id);
  assert.equal(res.data.user.hash, undefined);
  assert.match(res.headers.getSetCookie()[0], /HttpOnly/);

  const session = await asUser('/api/auth/session');
  assert.equal(session.data.user.phone, '09121110000');
});

test('rejects a duplicate phone number', async () => {
  const res = await asUser('/api/auth/register', {
    method: 'POST',
    body: { name: 'کسی دیگر', phone: '09121110000', password: 'another123' },
  });
  assert.equal(res.status, 409);
});

test('logs out and logs back in', async () => {
  assert.equal((await asUser('/api/auth/logout', { method: 'POST', body: {} })).status, 200);
  assert.equal((await asUser('/api/auth/session')).data.user, null);

  const wrong = await asUser('/api/auth/login', { method: 'POST', body: { phone: '09121110000', password: 'nope-nope' } });
  assert.equal(wrong.status, 401);

  const ok = await asUser('/api/auth/login', { method: 'POST', body: { phone: '09121110000', password: 'secret123' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.name, 'علی تست');
  assert.equal((await asUser('/api/auth/session')).data.user.phone, '09121110000');
});

test('accepts Persian digits and +98 phone numbers', async () => {
  const registered = await asUser('/api/auth/register', {
    method: 'POST',
    body: { name: 'مینا', phone: '۰۹۱۲۳۳۳۴۴۴۴', password: 'persian123' },
  });
  assert.equal(registered.status, 201);
  assert.equal(registered.data.user.phone, '09123334444');

  assert.equal((await asUser('/api/auth/logout', { method: 'POST', body: {} })).status, 200);
  const login = await asUser('/api/auth/login', { method: 'POST', body: { phone: '+989123334444', password: 'persian123' } });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.phone, '09123334444');
});

test('orders placed while signed in are linked to the customer', async () => {
  const products = (await request('/api/products')).data;
  const placed = await asUser('/api/orders', {
    method: 'POST',
    body: { items: [{ productId: products[0].id, quantity: 1 }] },
  });
  assert.equal(placed.status, 201);

  const mine = await asUser('/api/auth/orders');
  assert.equal(mine.status, 200);
  assert.equal(mine.data.length, 1);
  assert.equal(mine.data[0].id, placed.data.id);
  assert.equal(mine.data[0].customerName, 'مینا');
  assert.equal(mine.data[0].phone, '09123334444');
  assert.ok(mine.data[0].userId);
});

test('a customer cannot see somebody else orders', async () => {
  assert.equal((await asUser('/api/auth/logout', { method: 'POST', body: {} })).status, 200);
  const login = await asUser('/api/auth/login', { method: 'POST', body: { phone: '09121110000', password: 'secret123' } });
  assert.equal(login.status, 200);
  const mine = await asUser('/api/auth/orders');
  assert.equal(mine.status, 200);
  assert.equal(mine.data.length, 0);
});

test('guest orders never appear in a customer account', async () => {
  const products = (await request('/api/products')).data;
  const guest = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'مهمان', phone: '09129999999', items: [{ productId: products[0].id, quantity: 1 }] },
  });
  assert.equal(guest.status, 201);
  const mine = await asUser('/api/auth/orders');
  assert.equal(mine.data.length, 0);
});

test('the customer login form signs the admin into the panel', async () => {
  const wrong = await asUser('/api/auth/login', { method: 'POST', body: { phone: '09120000000', password: PASSWORD } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.admin, undefined);

  const res = await request('/api/auth/login', { method: 'POST', body: { phone: '09122722912', password: PASSWORD } });
  assert.equal(res.status, 200);
  assert.equal(res.data.admin, true);
  assert.equal(res.data.user, undefined);
  const sessionCookie = res.headers.getSetCookie().find(c => c.startsWith('dookam_session='));
  assert.ok(sessionCookie, 'admin session cookie must be set');
  assert.match(sessionCookie, /HttpOnly/);

  assert.deepEqual((await request('/api/admin/session')).data, { admin: true });
  assert.equal((await request('/api/admin/orders')).status, 200);
  assert.equal((await request('/api/admin/logout', { method: 'POST', body: {} })).status, 200);
});

test('security headers protect pages and api answers', async () => {
  const page = await request('/');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(page.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.match(page.headers.get('content-security-policy') || '', /default-src 'self'/);
  assert.match(page.headers.get('content-security-policy') || '', /object-src 'none'/);

  const api = await request('/api/products');
  assert.match(api.headers.get('content-security-policy') || '', /frame-ancestors 'self'/);
});

test('state-changing endpoints reject non-json bodies', async () => {
  const res = await fetch(BASE + '/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ name: 'CSRF تست', phone: '09123334455', password: 'secret123' }),
  });
  assert.equal(res.status, 415);
  const text = await res.text();
  assert.ok(!/09123334455/.test(text));
});

test('private files and traversal paths are not served', async () => {
  for (const pathname of ['/data/admin-password.txt', '/data/dookam.db', '/server.js', '/..%2f..%2fserver.js', '/%2e%2e/%2e%2e/Windows/win.ini']) {
    const res = await request(pathname);
    assert.equal(res.status, 404, pathname);
  }
});

test('registering a guest phone does not expose that guest order', async () => {
  const products = (await request('/api/products')).data;
  const phone = '09127770011';
  const guest = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'مهمان', phone, note: 'نشانی خصوصی', items: [{ productId: products[0].id, quantity: 1 }] },
  });
  assert.equal(guest.status, 201);

  const registered = await asUser('/api/auth/register', {
    method: 'POST',
    body: { name: 'کاربر جدید', phone, password: 'secret123' },
  });
  assert.equal(registered.status, 201);
  const mine = await asUser('/api/auth/orders');
  assert.equal(mine.status, 200);
  assert.equal(mine.data.length, 0);
});

test('oversized request bodies get a 413 answer', async () => {
  const res = await fetch(BASE + '/api/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ customerName: 'x', phone: '1', items: [], pad: 'a'.repeat(2_100_000) }),
  });
  assert.equal(res.status, 413);
});
