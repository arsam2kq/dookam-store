// Tests for customer reviews (only buyers may write one) and the full backup.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'reviews-password-1';
const PORT = 5700 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dookam-reviews-'));
const SEED = path.join(TMP, 'seed.json');

fs.writeFileSync(SEED, JSON.stringify([
  { name: 'پاد نظردهی', price: 100000, category: 'pod', img: '', note: '', stock: -1 },
  { name: 'پاد دوم', price: 120000, category: 'pod', img: '', note: '', stock: -1 },
]));

let child;
const jars = { guest: {}, user: {}, admin: {} };

async function request(pathname, options = {}) {
  const jar = jars[options.as || 'guest'];
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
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
  for (const line of setCookie) {
    const pair = String(line).split(';')[0];
    const eq = pair.indexOf('=');
    if (eq < 1) continue;
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (value) jar[name] = value;
    else delete jar[name];
  }

  const raw = await res.text();
  let data = raw;
  try { data = JSON.parse(raw); } catch {}
  return { status: res.status, data, raw };
}

async function productIdByName(name) {
  const list = (await request('/api/products')).data;
  const product = list.find(p => p.name === name);
  assert.ok(product, `product ${name} missing`);
  return product.id;
}

before(async () => {
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      ADMIN_PASSWORD: PASSWORD,
      DATA_DIR: TMP,
      SEED_FILE: SEED,
      UPLOAD_DIR: path.join(TMP, 'uploads'),
      KAVENEGAR_API_KEY: '',
      IPPANEL_API_KEY: '',
    },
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
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a guest cannot write a review', async () => {
  const productId = await productIdByName('پاد نظردهی');
  const res = await request('/api/reviews', { method: 'POST', body: { productId, stars: 5, text: 'عالی بود' } });
  assert.equal(res.status, 401);
});

test('the review list is public and starts empty', async () => {
  const productId = await productIdByName('پاد نظردهی');
  const res = await request('/api/reviews?productId=' + encodeURIComponent(productId));
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.reviews, []);
  assert.equal(res.data.count, 0);
});

test('a signed-in customer who has not bought the product is refused', async () => {
  const registered = await request('/api/auth/register', {
    as: 'user',
    method: 'POST',
    body: { name: 'خریدار تست', phone: '09125550001', password: 'secret123' },
  });
  assert.equal(registered.status, 201);

  const productId = await productIdByName('پاد نظردهی');
  const res = await request('/api/reviews', {
    as: 'user',
    method: 'POST',
    body: { productId, stars: 5, text: 'بدون خرید' },
  });
  assert.equal(res.status, 403);
});

test('a buyer can write one review and it shows up for everyone', async () => {
  const productId = await productIdByName('پاد نظردهی');
  const order = await request('/api/orders', {
    as: 'user',
    method: 'POST',
    body: { items: [{ productId, quantity: 1 }] },
  });
  assert.equal(order.status, 201);

  const created = await request('/api/reviews', {
    as: 'user',
    method: 'POST',
    body: { productId, stars: 4, text: 'کیفیتش خوب بود و سریع رسید.' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.review.stars, 4);

  const list = await request('/api/reviews?productId=' + encodeURIComponent(productId));
  assert.equal(list.data.count, 1);
  assert.equal(list.data.average, 4);
  assert.equal(list.data.reviews[0].name, 'خریدار تست');
  assert.match(list.data.reviews[0].text, /کیفیتش خوب بود/);

  const again = await request('/api/reviews', {
    as: 'user',
    method: 'POST',
    body: { productId, stars: 5, text: 'نظر دوم' },
  });
  assert.equal(again.status, 409);
});

test('stars outside 1..5 and very short text are rejected', async () => {
  const second = await productIdByName('پاد دوم');
  const order = await request('/api/orders', {
    as: 'user',
    method: 'POST',
    body: { items: [{ productId: second, quantity: 1 }] },
  });
  assert.equal(order.status, 201);

  const badStars = await request('/api/reviews', {
    as: 'user',
    method: 'POST',
    body: { productId: second, stars: 9, text: 'امتیاز اشتباه' },
  });
  assert.equal(badStars.status, 400);

  const shortText = await request('/api/reviews', {
    as: 'user',
    method: 'POST',
    body: { productId: second, stars: 5, text: 'ب' },
  });
  assert.equal(shortText.status, 400);

  const unknown = await request('/api/reviews', {
    as: 'user',
    method: 'POST',
    body: { productId: 'no-such-product', stars: 5, text: 'محصول ناموجود' },
  });
  assert.equal(unknown.status, 404);
});

test('the admin sees every review and can delete one', async () => {
  assert.equal((await request('/api/admin/reviews')).status, 401);

  const login = await request('/api/admin/login', { as: 'admin', method: 'POST', body: { password: PASSWORD } });
  assert.equal(login.status, 200);

  const list = await request('/api/admin/reviews', { as: 'admin' });
  assert.equal(list.status, 200);
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].productName, 'پاد نظردهی');

  const removed = await request('/api/admin/reviews/' + list.data[0].id, { as: 'admin', method: 'DELETE' });
  assert.equal(removed.status, 200);

  const productId = await productIdByName('پاد نظردهی');
  const after = await request('/api/reviews?productId=' + encodeURIComponent(productId));
  assert.equal(after.data.count, 0);
});

test('the backup file carries orders and customers without password data', async () => {
  assert.equal((await request('/api/admin/backup')).status, 401);

  const res = await request('/api/admin/backup', { as: 'admin' });
  assert.equal(res.status, 200);
  assert.equal(res.data.app, 'dookam');
  assert.ok(Array.isArray(res.data.products) && res.data.products.length === 2);
  assert.ok(Array.isArray(res.data.orders) && res.data.orders.length >= 2);
  assert.ok(Array.isArray(res.data.users) && res.data.users.length === 1);
  assert.equal(res.data.users[0].phone, '09125550001');
  assert.equal(res.data.users[0].hash, undefined);
  assert.equal(res.data.users[0].salt, undefined);
  assert.ok(res.data.settings && typeof res.data.settings === 'object');
});

test('every product gets its own description and the admin can rewrite it', async () => {
  const list = (await request('/api/products')).data;
  assert.ok(list.length >= 2);
  for (const product of list) {
    assert.ok(product.description && product.description.length > 40, `no text for ${product.name}`);
  }
  // Two different products must not show the exact same paragraph.
  assert.notEqual(list[0].description, list[1].description);
  assert.match(list[0].description, new RegExp(list[0].name.slice(0, 10)));

  const custom = 'مشخصات واقعی این محصول را فروشنده نوشته است.';
  const payload = list.map(p => ({ ...p, description: p.id === list[0].id ? custom : p.description }));
  const saved = await request('/api/products', { as: 'admin', method: 'PUT', body: { products: payload } });
  assert.equal(saved.status, 200);

  const after = (await request('/api/products')).data;
  assert.equal(after.find(p => p.id === list[0].id).description, custom);

  // A very long text is cut instead of breaking the page.
  const long = 'ط'.repeat(2000);
  const trimmed = await request('/api/products', {
    as: 'admin',
    method: 'PUT',
    body: { products: list.map(p => ({ ...p, description: p.id === list[0].id ? long : p.description })) },
  });
  assert.equal(trimmed.status, 200);
  const final = (await request('/api/products')).data.find(p => p.id === list[0].id);
  assert.equal(final.description.length, 1200);
});
