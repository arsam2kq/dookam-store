// Tests for stock control, shipping, coupons, tracking, uploads and the admin
// password change.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'features-password-1';
const PORT = 4600 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dookam-features-'));
const SEED = path.join(TMP, 'seed.json');
const UPLOAD_DIR = path.join(TMP, 'uploads');

fs.writeFileSync(SEED, JSON.stringify([
  { name: 'پاد موجود', price: 100000, category: 'pod', img: '', note: '', stock: 3 },
  { name: 'پاد نامحدود', price: 200000, category: 'pod', img: '', note: '', stock: -1 },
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
  return { status: res.status, data, contentType: res.headers.get('content-type') || '' };
}

async function login() {
  const res = await request('/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(res.status, 200);
}

before(async () => {
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      ADMIN_PASSWORD: PASSWORD,
      DATA_DIR: TMP,
      SEED_FILE: SEED,
      UPLOAD_DIR: UPLOAD_DIR,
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

test('shipping settings start empty and can be saved by the admin', async () => {
  const initial = await request('/api/settings');
  assert.equal(initial.status, 200);
  assert.equal(initial.data.shippingCost, 0);

  assert.equal((await request('/api/admin/settings', { method: 'POST', body: { settings: { shippingCost: 1000 } } })).status, 401);

  await login();
  const saved = await request('/api/admin/settings', {
    method: 'POST',
    body: { settings: { shippingCost: 50000, freeShippingFrom: 1000000, shippingNote: 'ارسال ۲ روزه' } },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.settings.shippingCost, 50000);

  const publicSettings = await request('/api/settings');
  assert.equal(publicSettings.data.shippingCost, 50000);
  assert.equal(publicSettings.data.shippingNote, 'ارسال ۲ روزه');
});

test('coupons validate, discount the order and count their uses', async () => {
  const saved = await request('/api/admin/settings', {
    method: 'POST',
    body: { coupons: [{ code: 'OFF10', type: 'percent', value: 10, maxUses: 1 }] },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.coupons[0].code, 'OFF10');

  const bad = await request('/api/coupon/check', { method: 'POST', body: { code: 'NOPE', subtotal: 500000 } });
  assert.equal(bad.status, 400);

  const good = await request('/api/coupon/check', { method: 'POST', body: { code: 'off10', subtotal: 500000 } });
  assert.equal(good.status, 200);
  assert.equal(good.data.discount, 50000);

  const products = (await request('/api/products')).data;
  const unlimited = products.find(p => p.name === 'پاد نامحدود');
  const order = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'کوپن', phone: '09120000001', coupon: 'OFF10', items: [{ productId: unlimited.id, quantity: 5 }] },
  });
  assert.equal(order.status, 201);
  // 5 × 200,000 = 1,000,000 → 10% off → 900,000 + 50,000 shipping
  assert.equal(order.data.total, 950000);

  const used = await request('/api/coupon/check', { method: 'POST', body: { code: 'OFF10', subtotal: 500000 } });
  assert.equal(used.status, 400);
  assert.match(used.data.error, /ظرفیت/);
});

test('stock is enforced and reduced by orders', async () => {
  const products = (await request('/api/products')).data;
  const limited = products.find(p => p.name === 'پاد موجود');
  assert.equal(limited.stock, 3);

  const tooMany = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'زیاد', phone: '09120000002', items: [{ productId: limited.id, quantity: 4 }] },
  });
  assert.equal(tooMany.status, 409);

  const ok = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'درست', phone: '09120000003', items: [{ productId: limited.id, quantity: 2 }] },
  });
  assert.equal(ok.status, 201);

  const after = (await request('/api/products')).data.find(p => p.id === limited.id);
  assert.equal(after.stock, 1);

  // Two separate lines of the same product cannot slip past the check.
  const split = await request('/api/orders', {
    method: 'POST',
    body: {
      customerName: 'تقسیم',
      phone: '09120000004',
      items: [{ productId: limited.id, quantity: 1 }, { productId: limited.id, quantity: 1 }],
    },
  });
  assert.equal(split.status, 409);

  const last = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'آخر', phone: '09120000005', items: [{ productId: limited.id, quantity: 1 }] },
  });
  assert.equal(last.status, 201);
  const soldOut = (await request('/api/products')).data.find(p => p.id === limited.id);
  assert.equal(soldOut.stock, 0);
  assert.equal(soldOut.disabled, true);
});

test('guests can track an order with the code and the phone number', async () => {
  const products = (await request('/api/products')).data;
  const unlimited = products.find(p => p.name === 'پاد نامحدود');
  const created = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'پیگیری', phone: '09120000006', items: [{ productId: unlimited.id, quantity: 1 }] },
  });
  assert.equal(created.status, 201);
  const code = String(created.data.id).slice(0, 8);

  const ok = await request('/api/track', { method: 'POST', body: { code, phone: '09120000006' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.id, created.data.id);
  assert.equal(ok.data.items.length, 1);

  const wrongPhone = await request('/api/track', { method: 'POST', body: { code, phone: '09129999999' } });
  assert.equal(wrongPhone.status, 404);

  const missing = await request('/api/track', { method: 'POST', body: { code: '', phone: '' } });
  assert.equal(missing.status, 400);

  const page = await fetch(BASE + '/track', { headers: { accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /پیگیری سفارش/);
});

test('the admin password can be changed from the panel', async () => {
  const wrong = await request('/api/admin/password', {
    method: 'POST',
    body: { currentPassword: 'not-the-password', newPassword: 'brand-new-1' },
  });
  assert.equal(wrong.status, 401);

  const short = await request('/api/admin/password', {
    method: 'POST',
    body: { currentPassword: PASSWORD, newPassword: '123' },
  });
  assert.equal(short.status, 400);

  const changed = await request('/api/admin/password', {
    method: 'POST',
    body: { currentPassword: PASSWORD, newPassword: 'brand-new-1' },
  });
  assert.equal(changed.status, 200);

  cookie = '';
  const oldPassword = await request('/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(oldPassword.status, 401);

  const newPassword = await request('/api/admin/login', { method: 'POST', body: { password: 'brand-new-1' } });
  assert.equal(newPassword.status, 200);
});

test('images upload to disk instead of the database', async () => {
  const png = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001',
    'hex',
  );
  const res = await fetch(BASE + '/api/admin/upload', {
    method: 'POST',
    headers: { cookie, 'content-type': 'image/png' },
    body: png,
  });
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.match(data.url, /^\/uploads\/[a-z0-9-]+\.png$/);

  const served = await fetch(BASE + data.url);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');

  const wrongType = await fetch(BASE + '/api/admin/upload', {
    method: 'POST',
    headers: { cookie, 'content-type': 'text/plain' },
    body: 'not an image',
  });
  assert.equal(wrongType.status, 415);
});

test('the storefront links to the tracking page', async () => {
  const page = await fetch(BASE + '/', { headers: { accept: 'text/html' } });
  const html = await page.text();
  assert.match(html, /href="\/track"/);
  assert.match(html, /id="coupon-input"/);
  assert.match(html, /id="load-more-btn"/);
});
