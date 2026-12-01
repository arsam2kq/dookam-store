// Dookam storefront backend. Node.js built-ins only, no npm install required.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { spawn } = require('node:child_process');
const { createStore } = require('./db');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'store.json');
const PASS_FILE = path.join(DATA_DIR, 'admin-password.txt');
const PHONE_FILE = path.join(DATA_DIR, 'admin-phone.txt');
const SEED_FILE = process.env.SEED_FILE || path.join(ROOT, 'product.seed.json');
const PORT = Number(process.env.PORT || 3000);
const SESSION_TTL = 8 * 60 * 60 * 1000;
const MAX_FAILS = 5;
const LOCKOUT_MS = 60 * 1000;
const ORDER_STATUSES = ['pending', 'confirmed', 'sent', 'done', 'canceled'];
const CATEGORIES = ['pod', 'tobacco', 'cartridge', 'salt'];
const BADGES = ['', 'جدید', 'ویژه', 'ناموجود'];
const BADGE_CLASSES = ['', 'badge', 'badge out'];

const MAX_BODY = 2_000_000;
const scryptAsync = promisify(crypto.scrypt);

const sessions = new Map();
const userSessions = new Map();
const failures = new Map();
const rateWindows = new Map();

// Every response gets these. 'unsafe-inline' is needed until the page's inline
// handlers are moved into app.js; the other rules still block remote scripts,
// plugins, framing by other sites and base-tag tricks.
const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "form-action 'self'",
    "img-src 'self' data: https: http:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "connect-src 'self'",
    "manifest-src 'self'",
  ].join('; '),
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Permitted-Cross-Domain-Policies': 'none',
};

/* -------------------------------------------------------------------- digits */

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function normalizePhone(value) {
  const raw = String(value == null ? '' : value);
  let digits = '';
  for (const char of raw) {
    const fa = FA_DIGITS.indexOf(char);
    const ar = AR_DIGITS.indexOf(char);
    if (fa > -1) digits += fa;
    else if (ar > -1) digits += ar;
    else if (char >= '0' && char <= '9') digits += char;
  }
  if (digits.startsWith('0098')) digits = digits.slice(4);
  else if (digits.startsWith('98') && digits.length === 12) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith('9')) digits = '0' + digits;
  return digits;
}

/* --------------------------------------------------------- admin identity */

function loadPassword() {
  if (process.env.ADMIN_PASSWORD) return { value: process.env.ADMIN_PASSWORD, generated: false };
  try {
    const saved = fs.readFileSync(PASS_FILE, 'utf8').trim();
    if (saved) return { value: saved, generated: false };
  } catch {}
  const generated = crypto.randomBytes(9).toString('base64url');
  fs.writeFileSync(PASS_FILE, generated + '\n');
  return { value: generated, generated: true };
}

// The admin also has a phone number so the normal customer login form can be
// used to reach the admin panel. Set ADMIN_PHONE or data/admin-phone.txt.
function loadAdminPhone() {
  if (process.env.ADMIN_PHONE) return normalizePhone(process.env.ADMIN_PHONE);
  try {
    const saved = fs.readFileSync(PHONE_FILE, 'utf8').trim();
    if (saved) return normalizePhone(saved);
  } catch {}
  return '09122722912';
}

fs.mkdirSync(DATA_DIR, { recursive: true });
const loadedPassword = loadPassword();
const ADMIN_PASSWORD = loadedPassword.value;
const ADMIN_PASSWORD_GENERATED = loadedPassword.generated;
const ADMIN_PHONE = loadAdminPhone();

/* ---------------------------------------------------------------------- store */

// Everything lives in data/dookam.db (SQLite). db.js falls back to store.json
// automatically on Node builds without node:sqlite.
const store = createStore({ dataDir: DATA_DIR, jsonFile: DB_FILE });
const readDb = store.readDb;
const writeDb = store.writeDb;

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

/* ------------------------------------------------------------------- accounts */

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scryptAsync(password, salt, 64)).toString('hex');
  return { salt, hash };
}

async function verifyPassword(password, record) {
  if (!record || !record.salt || !record.hash) return false;
  let computed;
  try {
    computed = await scryptAsync(password, record.salt, 64);
  } catch {
    return false;
  }
  const stored = Buffer.from(record.hash, 'hex');
  if (stored.length !== computed.length) return false;
  return crypto.timingSafeEqual(stored, computed);
}

// Unknown phone numbers go through the same scrypt work as real accounts, so
// response timing does not reveal which numbers are registered.
const DUMMY_SALT = crypto.randomBytes(16).toString('hex');
const DUMMY_RECORD = {
  salt: DUMMY_SALT,
  hash: crypto.scryptSync(crypto.randomBytes(18).toString('hex'), DUMMY_SALT, 64).toString('hex'),
};

// Compare a plain secret without leaking its length through timing.
function secretMatches(given, expected) {
  return crypto.timingSafeEqual(
    crypto.createHash('sha256').update(String(given == null ? '' : given)).digest(),
    crypto.createHash('sha256').update(String(expected == null ? '' : expected)).digest(),
  );
}

function publicUser(user) {
  return { id: user.id, name: user.name, phone: user.phone, createdAt: user.createdAt };
}

function userToken(req) {
  const match = req.headers.cookie?.match(/(?:^|; )dookam_user=([^;]+)/);
  return match ? match[1] : '';
}

function currentUser(req) {
  const token = userToken(req);
  if (!token) return null;
  const session = userSessions.get(token);
  if (!session) return null;
  if (session.expiry < Date.now()) {
    userSessions.delete(token);
    return null;
  }
  const db = readDb();
  return db.users.find(u => u.id === session.userId) || null;
}

function userCookie(token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return {
    'Set-Cookie': `dookam_user=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL / 1000}${secure}`,
  };
}

function safeUrl(value) {
  const url = text(value, 2000);
  if (!url) return '';
  // Quotes, angle brackets, backslashes and control characters would let a URL
  // break out of the attribute it is placed in.
  if (/[\u0000-\u001f\u007f"'<>`\\\s]/.test(url)) return '';
  if (url.startsWith('//')) return '';
  if (/^(https?:\/\/|\/|data:image\/(png|jpe?g|webp|gif)[;,])/i.test(url)) return url;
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
    // Stop buffering as soon as the limit is crossed, but keep draining the
    // socket so the client can still receive the 413 answer.
    const tooLarge = () => {
      if (done) return;
      done = true;
      chunks.length = 0;
      req.removeAllListeners('data');
      req.resume();
      reject(httpError(413, 'حجم درخواست زیاد است'));
    };
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY) return tooLarge();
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

// Sliding fixed-window counter for cheap endpoints that have no password check
// (registration, guest orders) so they cannot be used to flood the shop.
function rateLimit(req, scope, max, windowMs) {
  const key = `${scope}:${clientIp(req)}`;
  const now = Date.now();
  let entry = rateWindows.get(key);
  if (!entry || entry.reset <= now) {
    entry = { count: 0, reset: now + windowMs };
    rateWindows.set(key, entry);
  }
  entry.count += 1;
  return entry.count > max ? Math.ceil((entry.reset - now) / 1000) : 0;
}

function rateLimited(res, seconds) {
  return json(res, 429, {
    error: `درخواست‌های زیاد. ${seconds} ثانیه صبر کن.`,
    retryAfter: seconds,
  }, { 'Retry-After': String(seconds) });
}

function lockedFor(req) {
  return lockedForScope(req, 'admin');
}

function lockedForScope(req, scope) {
  const entry = failures.get(`${scope}:${clientIp(req)}`);
  if (!entry) return 0;
  const left = entry.until - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

function noteFailure(req) {
  return noteFailureScope(req, 'admin');
}

function noteFailureScope(req, scope) {
  const key = `${scope}:${clientIp(req)}`;
  const entry = failures.get(key) || { count: 0, until: 0 };
  entry.count += 1;
  if (entry.count >= MAX_FAILS) {
    entry.until = Date.now() + LOCKOUT_MS;
    entry.count = 0;
  }
  failures.set(key, entry);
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
  '.txt': 'text/plain; charset=utf-8',
};
const BLOCKED_DIRS = new Set(['data', 'tools', 'test', 'node_modules', '.git']);
const BLOCKED_FILES = new Set(['server.js', 'db.js', 'package.json', 'package-lock.json', 'product.seed.json', 'BACKEND.md', 'README.md', 'start.bat', 'ht.ml.html']);
const HOME_PAGE = 'index.html';

// Browsers get a styled 404 page; API and asset requests keep the JSON answer.
function sendNotFound(req, res) {
  const acceptsHtml = req.method === 'GET' && /\btext\/html\b/.test(req.headers.accept || '');
  if (!acceptsHtml) return json(res, 404, { error: 'Not found' });
  try {
    const body = fs.readFileSync(path.join(ROOT, '404.html'));
    res.writeHead(404, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    return res.end(body);
  } catch {
    return json(res, 404, { error: 'Not found' });
  }
}

function serveFile(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return json(res, 400, { error: 'آدرس نامعتبر است' });
  }
  const relative = decoded === '/' || decoded === '' ? HOME_PAGE : decoded.replace(/^\/+/, '');
  const file = path.resolve(ROOT, relative);
  if (!file.startsWith(ROOT + path.sep)) return sendNotFound(req, res);

  const segments = path.relative(ROOT, file).split(path.sep);
  if (segments.some(part => part.startsWith('.') || BLOCKED_DIRS.has(part)) || BLOCKED_FILES.has(segments.at(-1))) {
    return sendNotFound(req, res);
  }

  const ext = path.extname(file).toLowerCase();
  if (!MIME[ext]) return sendNotFound(req, res);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return sendNotFound(req, res);
  }
  if (!stat.isFile()) return sendNotFound(req, res);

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
    // Code files must revalidate so a browser never runs a stale page after an
    // update; images and fonts are safe to keep for a day.
    'Cache-Control': /^\.(html|css|js)$/.test(ext) ? 'no-cache' : 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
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

  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);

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
      // A plain HTML form or a text/plain fetch cannot produce this header, so
      // requiring it blocks the usual cross-site request-forgery shapes.
      if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (type !== 'application/json') {
          return json(res, 415, { error: 'بدنه درخواست باید JSON باشد' });
        }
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
      const wait = rateLimit(req, 'order', 60, 5 * 60 * 1000);
      if (wait) return rateLimited(res, wait);
      const data = await readBody(req);
      const db = readDb();
      const user = currentUser(req);
      // A signed-in customer does not need to retype their name and phone.
      const payload = { ...data };
      if (user) {
        if (!text(payload.customerName, 120)) payload.customerName = user.name;
        if (!text(payload.phone, 40)) payload.phone = user.phone;
      }
      const order = makeOrder(db, payload);
      if (user) order.userId = user.id;
      db.orders.push(order);
      writeDb(db);
      return json(res, 201, { id: order.id, total: order.total, status: order.status });
    }

    /* ------------------------------------------------------------- accounts */

    if (pathname === '/api/auth/session' && req.method === 'GET') {
      const user = currentUser(req);
      return json(res, 200, { user: user ? publicUser(user) : null });
    }

    if (pathname === '/api/auth/register' && req.method === 'POST') {
      const wait = rateLimit(req, 'register', 20, 10 * 60 * 1000);
      if (wait) return rateLimited(res, wait);
      const data = await readBody(req);
      const name = text(data.name, 60);
      const phone = normalizePhone(data.phone);
      const password = typeof data.password === 'string' ? data.password : '';

      if (name.length < 2) return json(res, 400, { error: 'نام را کامل وارد کن' });
      if (!/^0\d{9,10}$/.test(phone)) return json(res, 400, { error: 'شماره موبایل معتبر وارد کن' });
      if (password.length < 6) return json(res, 400, { error: 'رمز عبور حداقل ۶ کاراکتر باشد' });
      if (password.length > 200) return json(res, 400, { error: 'رمز عبور خیلی طولانی است' });

      const db = readDb();
      if (db.users.some(u => u.phone === phone)) {
        return json(res, 409, { error: 'این شماره قبلاً ثبت‌نام کرده است' });
      }
      const { salt, hash } = await hashPassword(password);
      const now = new Date().toISOString();
      const user = {
        id: crypto.randomUUID(),
        name,
        phone,
        salt,
        hash,
        createdAt: now,
        lastLoginAt: now,
      };
      db.users.push(user);
      writeDb(db);

      const token = crypto.randomBytes(32).toString('hex');
      userSessions.set(token, { userId: user.id, expiry: Date.now() + SESSION_TTL });
      return json(res, 201, { ok: true, user: publicUser(user) }, userCookie(token));
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const wait = lockedForScope(req, 'user');
      if (wait) {
        return json(res, 429, { error: `تلاش‌های زیاد. ${wait} ثانیه صبر کن.`, retryAfter: wait }, { 'Retry-After': String(wait) });
      }
      const data = await readBody(req);
      const phone = normalizePhone(data.phone);
      const password = typeof data.password === 'string' ? data.password : '';
      // The admin can sign in to the panel straight from the customer login
      // form by using the admin phone number and admin password.
      if (phone && phone === ADMIN_PHONE && secretMatches(data.password, ADMIN_PASSWORD)) {
        failures.delete(`user:${clientIp(req)}`);
        const adminToken = crypto.randomBytes(32).toString('hex');
        sessions.set(adminToken, Date.now() + SESSION_TTL);
        const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
        return json(res, 200, { ok: true, admin: true }, {
          'Set-Cookie': `dookam_session=${adminToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL / 1000}${secure}`,
        });
      }
      const db = readDb();
      const user = db.users.find(u => u.phone === phone);

      // Run the password hash even for unknown numbers so timing is the same.
      const passwordOk = user
        ? await verifyPassword(password, user)
        : (await verifyPassword(password, DUMMY_RECORD), false);
      if (!passwordOk) {
        noteFailureScope(req, 'user');
        const retry = lockedForScope(req, 'user');
        if (retry) {
          return json(res, 429, { error: `تلاش‌های زیاد. ${retry} ثانیه صبر کن.`, retryAfter: retry }, { 'Retry-After': String(retry) });
        }
        return json(res, 401, {
          error: 'شماره یا رمز عبور اشتباه است',
          attemptsLeft: MAX_FAILS - (failures.get(`user:${clientIp(req)}`)?.count ?? 0),
        });
      }

      failures.delete(`user:${clientIp(req)}`);
      user.lastLoginAt = new Date().toISOString();
      writeDb(db);
      const token = crypto.randomBytes(32).toString('hex');
      userSessions.set(token, { userId: user.id, expiry: Date.now() + SESSION_TTL });
      return json(res, 200, { ok: true, user: publicUser(user) }, userCookie(token));
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const token = userToken(req);
      if (token) userSessions.delete(token);
      return json(res, 200, { ok: true }, {
        'Set-Cookie': 'dookam_user=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
      });
    }

    if (pathname === '/api/auth/orders' && req.method === 'GET') {
      const user = currentUser(req);
      if (!user) return json(res, 401, { error: 'برای دیدن سفارش‌ها وارد شو' });
      const orders = readDb().orders
        .filter(o => o.userId === user.id)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return json(res, 200, orders);
    }

    if (pathname === '/api/admin/session' && req.method === 'GET') {
      return json(res, 200, { admin: isAdmin(req) });
    }

    if (pathname === '/api/admin/info' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const db = readDb();
      return json(res, 200, {
        storage: store.kind,
        file: path.basename(store.file),
        node: process.version,
        products: db.products.length,
        orders: db.orders.length,
        users: db.users.length,
      });
    }

    if (pathname === '/api/admin/login' && req.method === 'POST') {
      const wait = lockedFor(req);
      if (wait) {
        return json(res, 429, { error: `تلاش‌های زیاد. ${wait} ثانیه صبر کن.`, retryAfter: wait }, { 'Retry-After': String(wait) });
      }
      const data = await readBody(req);
      // The phone is optional here: the dedicated admin modal only asks for the
      // password, but the customer login form sends both.
      const givenPhone = data.phone === undefined ? '' : normalizePhone(data.phone);
      const ok = secretMatches(data.password, ADMIN_PASSWORD) && (!givenPhone || givenPhone === ADMIN_PHONE);
      if (!ok) {
        noteFailure(req);
        const wait = lockedFor(req);
        if (wait) {
          return json(res, 429, { error: `تلاش‌های زیاد. ${wait} ثانیه صبر کن.`, retryAfter: wait }, { 'Retry-After': String(wait) });
        }
        return json(res, 401, { error: 'رمز عبور اشتباه است', attemptsLeft: MAX_FAILS - (failures.get(`admin:${clientIp(req)}`)?.count ?? 0) });
      }
      failures.delete(`admin:${clientIp(req)}`);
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

    if (pathname === '/api/admin/users' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const db = readDb();
      const spent = new Map();
      const counted = new Map();
      for (const order of db.orders) {
        if (!order.userId) continue;
        counted.set(order.userId, (counted.get(order.userId) || 0) + 1);
        if (order.status === 'canceled') continue;
        spent.set(order.userId, (spent.get(order.userId) || 0) + (Number(order.total) || 0));
      }
      const users = db.users.map(user => ({
        id: user.id,
        name: user.name,
        phone: user.phone,
        createdAt: user.createdAt || '',
        lastLoginAt: user.lastLoginAt || '',
        orders: counted.get(user.id) || 0,
        spent: spent.get(user.id) || 0,
      }));
      return json(res, 200, users);
    }

    const userMatch = pathname.match(/^\/api\/admin\/users\/([\w-]{1,64})$/);
    if (userMatch && req.method === 'DELETE') {
      if (!requireAdmin(req, res)) return;
      const db = readDb();
      const index = db.users.findIndex(u => u.id === userMatch[1]);
      if (index === -1) return json(res, 404, { error: 'کاربر پیدا نشد' });
      db.users.splice(index, 1);
      for (const order of db.orders) if (order.userId === userMatch[1]) delete order.userId;
      writeDb(db);
      return json(res, 200, { ok: true });
    }

    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'مسیر پیدا نشد' });

    // The single-file page was split into index.html + assets; keep old links working.
    if (pathname === '/ht.ml.html' || pathname === '/ht.ml') {
      res.writeHead(301, { Location: '/' });
      return res.end();
    }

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
  for (const [token, session] of userSessions) if (session.expiry < now) userSessions.delete(token);
  for (const [ip, entry] of failures) if (entry.until && entry.until < now) failures.delete(ip);
  for (const [key, entry] of rateWindows) if (entry.reset < now) rateWindows.delete(key);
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
  const storage = store.kind === 'sqlite'
    ? `SQLite database (${path.basename(store.file)})`
    : `JSON file (${path.basename(store.file)})`;
  console.log('');
  console.log(`  Dookam is running at ${url}`);
  console.log(`  Storage: ${storage}`);
  if (ADMIN_PASSWORD_GENERATED) {
    console.log(`  Admin password (new): ${ADMIN_PASSWORD}`);
    console.log(`  (saved in ${PASS_FILE})`);
  } else {
    console.log('  Admin password: from ADMIN_PASSWORD or data/admin-password.txt');
  }
  console.log('  (admin login is the button at the bottom of the page)');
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
  server.close(() => {
    store.close();
    process.exit(0);
  });
  setTimeout(() => {
    store.close();
    process.exit(0);
  }, 3000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = server;
