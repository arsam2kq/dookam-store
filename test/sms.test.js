// Tests for the customer SMS notifications: every placed order and every
// status change must leave one line in data/sms-outbox.log, and repeating the
// same status must not send a second message.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createNotifier, orderPlacedMessage, statusMessage } = require('../sms');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'sms-password-1';
const PORT = 5300 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dookam-sms-'));
const SEED = path.join(TMP, 'seed.json');
const OUTBOX = path.join(TMP, 'sms-outbox.log');

fs.writeFileSync(SEED, JSON.stringify([
  { name: 'پاد پیامکی', price: 150000, category: 'pod', img: '', note: '', stock: -1 },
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
  return { status: res.status, data };
}

function outboxLines() {
  try {
    return fs.readFileSync(OUTBOX, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch {
    return [];
  }
}

// Notifications are fire-and-forget, so the file is polled for a moment.
async function waitForLines(count) {
  for (let i = 0; i < 60; i++) {
    const lines = outboxLines();
    if (lines.length >= count) return lines;
    await new Promise(r => setTimeout(r, 100));
  }
  return outboxLines();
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
      // Make sure a real provider key from the machine never leaks into tests.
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

test('placing an order writes one SMS to the outbox', async () => {
  const product = (await request('/api/products')).data[0];
  const created = await request('/api/orders', {
    method: 'POST',
    body: { customerName: 'پیامکی', phone: '09121110001', items: [{ productId: product.id, quantity: 1 }] },
  });
  assert.equal(created.status, 201);

  const lines = await waitForLines(1);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].to, '09121110001');
  assert.equal(lines[0].ok, true);
  assert.match(lines[0].message, /سفارش شما ثبت شد/);
  assert.ok(lines[0].message.includes(String(created.data.id).slice(0, 8)));
});

test('changing the status sends a second SMS, repeating it does not', async () => {
  const login = await request('/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(login.status, 200);

  const orders = await request('/api/admin/orders');
  assert.equal(orders.status, 200);
  const order = orders.data[0];

  const patched = await request(`/api/admin/orders/${order.id}`, { method: 'PATCH', body: { status: 'sent' } });
  assert.equal(patched.status, 200);

  let lines = await waitForLines(2);
  assert.equal(lines.length, 2);
  assert.match(lines[1].message, /ارسال شد/);

  const again = await request(`/api/admin/orders/${order.id}`, { method: 'PATCH', body: { status: 'sent' } });
  assert.equal(again.status, 200);
  await new Promise(r => setTimeout(r, 700));
  lines = outboxLines();
  assert.equal(lines.length, 2);
});

test('the notifier never throws on a bad phone number', async () => {
  const notifier = createNotifier({ dataDir: TMP, logger: { log() {}, error() {} } });
  assert.equal(notifier.provider, 'outbox');
  assert.equal(notifier.configured, false);

  const result = await notifier.send('سلام', 'متن');
  assert.equal(result.ok, false);

  const empty = await notifier.notifyOrderPlaced({ id: 'x', total: 1000, phone: '' });
  assert.equal(empty.ok, false);
});

test('message text stays short and readable', () => {
  const placed = orderPlacedMessage({ id: 'abcdef123456', total: 1234567 });
  assert.match(placed, /abcdef12/);
  assert.ok(placed.length < 120);

  const sent = statusMessage({ id: 'abcdef123456', total: 1000, status: 'done' });
  assert.match(sent, /تحویل داده شد/);
});

test('the admin can read the SMS status and send a test message', async () => {
  const status = await request('/api/admin/sms');
  assert.equal(status.status, 200);
  assert.equal(status.data.provider, 'outbox');
  assert.equal(status.data.configured, false);
  assert.ok(status.data.outboxMessages >= 2);

  const before = outboxLines().length;
  const sent = await request('/api/admin/sms/test', { method: 'POST', body: {} });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.ok, true);
  assert.equal(sent.data.simulated, true);

  const lines = await waitForLines(before + 1);
  assert.equal(lines.length, before + 1);
  assert.match(lines[lines.length - 1].message, /آزمایشی/);
});

test('SMS endpoints stay closed to guests', async () => {
  const saved = cookie;
  cookie = '';
  assert.equal((await request('/api/admin/sms')).status, 401);
  assert.equal((await request('/api/admin/sms/test', { method: 'POST', body: {} })).status, 401);
  cookie = saved;
});
