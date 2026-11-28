// Dookam storefront backend. Node.js built-ins only, no npm install required.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'store.json');
const PASS_FILE = path.join(DATA_DIR, 'admin-password.txt');
const SEED_FILE = process.env.SEED_FILE || path.join(ROOT, 'product.seed.json');
const PORT = Number(process.env.PORT || 3000);
const SESSION_TTL = 8 * 60 * 60 * 1000;
const MAX_FAILS = 5;
const LOCKOUT_MS = 60 * 1000;
const ORDER_STATUSES = ['pending', 'confirmed', 'sent', 'done', 'canceled'];
const CATEGORIES = ['pod', 'tobacco', 'cartridge', 'salt'];
const BADGES = ['', 'جدید', 'ویژه', 'ناموجود'];
const BADGE_CLASSES = ['', 'badge', 'badge out'];

const sessions = new Map();
const failures = new Map();

/* ------------------------------------------------------------------ password */

function loadPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  try {
    const saved = fs.readFileSync(PASS_FILE, 'utf8').trim();
    if (saved) return saved;
  } catch {}
  const generated = crypto.randomBytes(9).toString('base64url');
  fs.writeFileSync(PASS_FILE, generated + '\n');
  console.log(`Admin password generated: ${generated}`);
  console.log(`(saved in ${PASS_FILE})`);
  return generated;
}

fs.mkdirSync(DATA_DIR, { recursive: true });
const ADMIN_PASSWORD = loadPassword();

/* ---------------------------------------------------------------------- store */

function freshDb() {
  return { products: [], orders: [], meta: {} };
}

function readDb() {
  let raw;
  try {
    raw = fs.readFileSync(DB_FILE, 'utf8');
  } catch {
    return freshDb();
  }
  let db;
  try {
    db = JSON.parse(raw);
  } catch {
    // Keep the damaged file instead of silently discarding the shop data.
    const backup = `${DB_FILE}.broken-${Date.now()}`;
    fs.renameSync(DB_FILE, backup);
    console.error(`store.json was invalid, moved to ${backup}`);
    return freshDb();
  }
  if (!db || typeof db !== 'object') return freshDb();
  if (!Array.isArray(db.products)) db.products = [];
  if (!Array.isArray(db.orders)) db.orders = [];
  if (!db.meta || typeof db.meta !== 'object') db.meta = {};
  return db;
}

function writeDb(db) {
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function seedProducts(db) {
  if (db.meta.seeded || db.products.length || !fs.existsSync(SEED_FILE)) return db;
  try {
    const list = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
    if (Array.isArray(list) && list.length) {
      db.products = list.map(normalizeProduct).filter(Boolean);
      db.meta.seeded = new Date().toISOString();
      writeDb(db);
      console.log(`Seeded ${db.products.length} products from product.seed.json`);
    }
  } catch (error) {
    console.error('Could not read product.seed.json:', error.message);
  }
  return db;
}

/* ---------------------------------------------------------------- validation */

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function safeUrl(value) {
  const url = text(value, 2000);
  if (!url) return '';
  if (/^(https?:\/\/|\/|data:image\/(png|jpe?g|webp|gif|svg\+xml)[;,])/i.test(url)) return url;
  return '';
}

function normalizeProduct(input, index = 0) {
  if (!input || typeof input !== 'object') return null;
  const name = text(input.name, 120);
  const price = Number(input.price);
  if (!name || !Number.isFinite(price) || price < 0 || price > 1e12) return null;
  const category = CATEGORIES.includes(input.category) ? input.category : 'pod';
  const badge = BADGES.includes(text(input.badge, 20)) ? text(input.badge, 20) : '';
  const badgeClass = BADGE_CLASSES.includes(text(input.badgeClass, 30))
    ? text(input.badgeClass, 30)
    : (badge ? (badge === 'ناموجود' ? 'badge out' : 'badge') : '');
  return {
    id: text(input.id, 40) || `p_${crypto.createHash('sha1').update(name).digest('hex').slice(0, 10)}`,
    name,
    price: Math.round(price),
    category,
    img: safeUrl(input.img),
    img2: safeUrl(input.img2),
    img3: safeUrl(input.img3),
    badge,
    badgeClass,
    note: text(input.note, 200),
    disabled: input.disabled === true || badge === 'ناموجود',
    order: Number.isFinite(Number(input.order)) ? Number(input.order) : index,
  };
}

function uniqueIds(products) {
  const seen = new Set();
  for (const product of products) {
    let id = product.id;
    while (seen.has(id)) id = `p_${crypto.randomBytes(5).toString('hex')}`;
    product.id = id;
    seen.add(id);
  }
  return products;
}

function buildOrderItems(db, rawItems) {
  return rawItems.map(raw => {
    const id = text(raw?.productId, 40);
    const name = text(raw?.productName, 120);
    const product = id
      ? db.products.find(p => p.id === id)
      : db.products.find(p => p.name === name);
    if (!product) throw httpError(400, 'محصول پیدا نشد');
    if (product.disabled) throw httpError(400, `«${product.name}» موجود نیست`);
    const quantity = Number(raw?.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) throw httpError(400, 'تعداد نامعتبر است');
    const item = { productId: product.id, name: product.name, unitPrice: product.price, quantity };
    const flavor = text(raw?.flavor, 40);
    if (flavor) item.flavor = flavor;
    return item;
  });
}

function makeOrder(db, data, { allowStatus, requirePhone = true } = {}) {
  const customerName = text(data.customerName, 120);
  const phone = text(data.phone, 40);
  if (!customerName) throw httpError(400, 'نام مشتری لازم است');
  if (requirePhone && !phone) throw httpError(400, 'شماره تماس لازم است');
  if (!Array.isArray(data.items) || !data.items.length || data.items.length > 50) {
    throw httpError(400, 'سبد خرید خالی است');
  }
  const items = buildOrderItems(db, data.items);
  const status = allowStatus && ORDER_STATUSES.includes(data.status) ? data.status : 'pending';
  return {
    id: crypto.randomUUID(),
    customerName,
    phone,
    items,
    total: items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0),
    status,
    note: text(data.note, 300),
    createdAt: new Date().toISOString(),
  };
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/* ---------------------------------------------------------------------- http */

function json(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = error => {
      if (done) return;
      done = true;
      req.destroy();
      reject(error);
    };
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > 2_000_000) return fail(httpError(413, 'حجم درخواست زیاد است'));
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(httpError(400, 'داده ارسالی معتبر نیست'));
      }
    });
    req.on('error', fail);
  });
}

function clientIp(req) {
  return req.socket.remoteAddress || 'unknown';
}

function lockedFor(req) {
  const entry = failures.get(clientIp(req));
  if (!entry) return 0;
  const left = entry.until - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

function noteFailure(req) {
  const ip = clientIp(req);
  const entry = failures.get(ip) || { count: 0, until: 0 };
  entry.count += 1;
  if (entry.count >= MAX_FAILS) {
    entry.until = Date.now() + LOCKOUT_MS;
    entry.count = 0;
  }
  failures.set(ip, entry);
}

function sessionToken(req) {
  const match = req.headers.cookie?.match(/(?:^|; )dookam_session=([^;]+)/);
  return match ? match[1] : '';
}

function isAdmin(req) {
  const token = sessionToken(req);
  if (!token) return false;
  const expiry = sessions.get(token);
  if (!expiry || expiry < Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

function requireAdmin(req, res) {
  if (isAdmin(req)) return true;
  json(res, 401, { error: 'ورود ادمین لازم است' });
  return false;
}

/* -------------------------------------------------------------------- static */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const BLOCKED_DIRS = new Set(['data', 'tools', 'test', 'node_modules', '.git']);
const BLOCKED_FILES = new Set(['server.js', 'package.json', 'package-lock.json', 'product.seed.json', 'BACKEND.md', 'README.md', 'START.cmd']);

function serveFile(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return json(res, 400, { error: 'آدرس نامعتبر است' });
  }
  const relative = decoded === '/' || decoded === '' ? 'ht.ml.html' : decoded.replace(/^\/+/, '');
  const file = path.resolve(ROOT, relative);
  if (!file.startsWith(ROOT + path.sep)) return json(res, 404, { error: 'Not found' });

  const segments = path.relative(ROOT, file).split(path.sep);
  if (segments.some(part => part.startsWith('.') || BLOCKED_DIRS.has(part)) || BLOCKED_FILES.has(segments.at(-1))) {
    return json(res, 404, { error: 'Not found' });
  }

  const ext = path.extname(file).toLowerCase();
  if (!MIME[ext]) return json(res, 404, { error: 'Not found' });
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return json(res, 404, { error: 'Not found' });
  }
  if (!stat.isFile()) return json(res, 404, { error: 'Not found' });

  const etag = `W/"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag });
    return res.end();
  }

  const type = MIME[ext];
  const compressible = /^(text\/|application\/(json|javascript))/.test(type) && stat.size > 1024;
  const gzip = compressible && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const headers = {
    'Content-Type': type,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ETag: etag,
  };

  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    return res.end();
  }

  if (gzip) {
    const body = zlib.gzipSync(fs.readFileSync(file));
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': body.length, Vary: 'Accept-Encoding' });
    return res.end(body);
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  fs.createReadStream(file).pipe(res);
}

/* -------------------------------------------------------------------- routes */

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  res.on('finish', () => {
    if (process.env.LOG_REQUESTS) {
      console.log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`);
    }
  });

  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    return json(res, 400, { error: 'آدرس نامعتبر است' });
  }

  try {
    const { pathname } = url;

    if (pathname.startsWith('/api/')) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { Allow: 'GET,POST,PUT,PATCH,DELETE,OPTIONS' });
        return res.end();
      }
    }

    if (pathname === '/api/health' && req.method === 'GET') {
      const db = readDb();
      return json(res, 200, { ok: true, products: db.products.length, orders: db.orders.length });
    }

    if (pathname === '/api/products' && req.method === 'GET') {
      return json(res, 200, readDb().products.filter(p => !p.hidden));
    }

    if (pathname === '/api/products' && req.method === 'PUT') {
      if (!requireAdmin(req, res)) return;
      const data = await readBody(req);
      if (!Array.isArray(data.products) || data.products.length > 500) {
        return json(res, 400, { error: 'products باید آرایه‌ای با حداکثر ۵۰۰ مورد باشد' });
      }
      const db = readDb();
      const byName = new Map(db.products.map(p => [p.name, p.id]));
      const products = [];
      for (const [index, raw] of data.products.entries()) {
        const product = normalizeProduct(raw, index);
        if (!product) return json(res, 400, { error: 'هر محصول به نام و قیمت معتبر نیاز دارد' });
        if (!raw.id && byName.has(product.name)) product.id = byName.get(product.name);
        products.push(product);
      }
      db.products = uniqueIds(products);
      writeDb(db);
      return json(res, 200, { ok: true, count: db.products.length, products: db.products });
    }

    if (pathname === '/api/orders' && req.method === 'POST') {
      const data = await readBody(req);
      const db = readDb();
      const order = makeOrder(db, data);
      db.orders.push(order);
      writeDb(db);
      return json(res, 201, { id: order.id, total: order.total, status: order.status });
    }

    if (pathname === '/api/admin/session' && req.method === 'GET') {
      return json(res, 200, { admin: isAdmin(req) });
    }

    if (pathname === '/api/admin/login' && req.method === 'POST') {
      const wait = lockedFor(req);
      if (wait) {
        return json(res, 429, { error: `تلاش‌های زیاد. ${wait} ثانیه صبر کن.`, retryAfter: wait }, { 'Retry-After': String(wait) });
      }
      const data = await readBody(req);
      const given = Buffer.from(String(data.password || ''));
      const expected = Buffer.from(ADMIN_PASSWORD);
      const ok = given.length === expected.length && crypto.timingSafeEqual(given, expected);
      if (!ok) {
        noteFailure(req);
        const wait = lockedFor(req);
        if (wait) {
          return json(res, 429, { error: `تلاش‌های زیاد. ${wait} ثانیه صبر کن.`, retryAfter: wait }, { 'Retry-After': String(wait) });
        }
        return json(res, 401, { error: 'رمز عبور اشتباه است', attemptsLeft: MAX_FAILS - (failures.get(clientIp(req))?.count ?? 0) });
      }
      failures.delete(clientIp(req));
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, Date.now() + SESSION_TTL);
      const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
      return json(res, 200, { ok: true }, {
        'Set-Cookie': `dookam_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL / 1000}${secure}`,
      });
    }

    if (pathname === '/api/admin/logout' && req.method === 'POST') {
      const token = sessionToken(req);
      if (token) sessions.delete(token);
      return json(res, 200, { ok: true }, {
        'Set-Cookie': 'dookam_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
      });
    }

    if (pathname === '/api/admin/orders' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return json(res, 200, readDb().orders);
    }

    if (pathname === '/api/admin/orders' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const data = await readBody(req);
      const db = readDb();
      const order = makeOrder(db, data, { allowStatus: true, requirePhone: false });
      db.orders.push(order);
      writeDb(db);
      return json(res, 201, { id: order.id, total: order.total, status: order.status });
    }

    const orderMatch = pathname.match(/^\/api\/admin\/orders\/([\w-]{1,64})$/);
    if (orderMatch) {
      if (!requireAdmin(req, res)) return;
      const db = readDb();
      const index = db.orders.findIndex(o => o.id === orderMatch[1]);
      if (index === -1) return json(res, 404, { error: 'سفارش پیدا نشد' });

      if (req.method === 'PATCH') {
        const data = await readBody(req);
        if (!ORDER_STATUSES.includes(data.status)) {
          return json(res, 400, { error: 'وضعیت نامعتبر است' });
        }
        db.orders[index].status = data.status;
        db.orders[index].updatedAt = new Date().toISOString();
        writeDb(db);
        return json(res, 200, { ok: true, order: db.orders[index] });
      }
      if (req.method === 'DELETE') {
        const [removed] = db.orders.splice(index, 1);
        writeDb(db);
        return json(res, 200, { ok: true, id: removed.id });
      }
    }

    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'مسیر پیدا نشد' });

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return json(res, 405, { error: 'Method not allowed' }, { Allow: 'GET,HEAD' });
    }
    return serveFile(req, res, pathname);
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    if (res.headersSent) return res.end();
    json(res, status, { error: error.message || 'خطای سرور' });
  }
});

/* --------------------------------------------------------------------- start */

setInterval(() => {
  const now = Date.now();
  for (const [token, expiry] of sessions) if (expiry < now) sessions.delete(token);
  for (const [ip, entry] of failures) if (entry.until && entry.until < now) failures.delete(ip);
}, 10 * 60 * 1000).unref();

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Close the other server or run: $env:PORT=3001; npm start`);
    process.exit(1);
  }
  throw error;
});

server.listen(PORT, () => {
  seedProducts(readDb());
  const url = `http://localhost:${PORT}`;
  console.log('');
  console.log(`  Dookam is running at ${url}`);
  console.log(`  Admin password: ${ADMIN_PASSWORD}`);
  console.log('  (click "درباره ما" 6 times to open the admin panel)');
  console.log('');
  if (process.env.OPEN_BROWSER === '1') {
    const cmd = process.platform === 'win32' ? 'cmd' : 'open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    try {
      spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } catch {}
  }
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = server;
