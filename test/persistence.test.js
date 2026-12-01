// Proves that accounts live in a real database and survive a server restart.
// Run with: npm test   (or: node --test test/)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'restart-password-1';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dookam-restart-'));
const SEED = path.join(TMP, 'seed.json');
const PORT = 4200 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;

fs.writeFileSync(SEED, JSON.stringify([
  { name: 'محصول آزمایشی', price: 150000, category: 'pod', img: 'a.jpg', img2: '', img3: '', badge: '', badgeClass: '', note: '', disabled: false },
]));

let child = null;

function startServer() {
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), ADMIN_PASSWORD: PASSWORD, DATA_DIR: TMP, SEED_FILE: SEED },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', chunk => process.stderr.write(`[db] ${chunk}`));
  return proc;
}

async function waitForServer() {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('server did not start');
}

function stopServer(proc) {
  return new Promise(resolve => {
    if (!proc || proc.exitCode !== null) return resolve();
    const timer = setTimeout(resolve, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      // Windows releases the database handle a moment after the process ends.
      setTimeout(resolve, 250);
    });
    proc.kill();
  });
}

async function post(pathname, body, cookie) {
  const res = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
    redirect: 'manual',
  });
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, data, headers: res.headers };
}

async function adminCookie() {
  const res = await post('/api/admin/login', { password: PASSWORD });
  assert.equal(res.status, 200);
  return res.headers.getSetCookie().find(c => c.startsWith('dookam_session=')).split(';')[0];
}

before(async () => {
  child = startServer();
  await waitForServer();
});

after(async () => {
  await stopServer(child);
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('accounts are stored in SQLite and survive a restart', async () => {
  const registered = await post('/api/auth/register', {
    name: 'کاربر پایدار',
    phone: '09121234567',
    password: 'persist123',
  });
  assert.equal(registered.status, 201);

  const dbFile = path.join(TMP, 'dookam.db');
  assert.ok(fs.existsSync(dbFile), 'a dookam.db file should be created');
  assert.ok(fs.statSync(dbFile).size > 0, 'the database file should not be empty');

  // Restart the whole server; the account must still be there.
  await stopServer(child);
  child = startServer();
  await waitForServer();

  const login = await post('/api/auth/login', { phone: '09121234567', password: 'persist123' });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.name, 'کاربر پایدار');
  assert.equal(login.data.user.phone, '09121234567');

  const wrong = await post('/api/auth/login', { phone: '09121234567', password: 'totally-wrong' });
  assert.equal(wrong.status, 401);
});

test('the admin panel can list, inspect and remove customers', async () => {
  const cookie = await adminCookie();

  const list = await fetch(`${BASE}/api/admin/users`, { headers: { cookie } }).then(res => res.json());
  assert.equal(list.length, 1);
  assert.equal(list[0].phone, '09121234567');
  assert.equal(list[0].orders, 0);
  assert.equal(typeof list[0].createdAt, 'string');

  const info = await fetch(`${BASE}/api/admin/info`, { headers: { cookie } }).then(res => res.json());
  assert.equal(info.storage, 'sqlite');
  assert.equal(info.users, 1);
  assert.equal(info.orders, 0);
  assert.ok(info.file.endsWith('.db'));

  const removed = await fetch(`${BASE}/api/admin/users/${list[0].id}`, { method: 'DELETE', headers: { cookie } });
  assert.equal(removed.status, 200);

  const left = await fetch(`${BASE}/api/admin/users`, { headers: { cookie } }).then(res => res.json());
  assert.equal(left.length, 0);
});

test('customer endpoints stay private without an admin session', async () => {
  const users = await fetch(`${BASE}/api/admin/users`);
  assert.equal(users.status, 401);
  const info = await fetch(`${BASE}/api/admin/info`);
  assert.equal(info.status, 401);
});
