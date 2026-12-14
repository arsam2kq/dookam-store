// Dookam storefront backend. Node.js built-ins only, no npm install required.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { spawn } = require('node:child_process');
const { createStore } = require('./db');
const { createNotifier } = require('./sms');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'store.json');
const PASS_FILE = path.join(DATA_DIR, 'admin-password.txt');
const PASS_JSON = path.join(DATA_DIR, 'admin-password.json');
const PHONE_FILE = path.join(DATA_DIR, 'admin-phone.txt');
const SEED_FILE = process.env.SEED_FILE || path.join(ROOT, 'product.seed.json');
// Uploaded product photos live outside the database. Tests point this at a
// temporary folder so a test run never deletes real shop images.
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(ROOT, 'assets', 'img', 'uploads');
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

// The admin password is kept as a scrypt hash, never as plain text. Older
// installs still have data/admin-password.txt; it is hashed into
// data/admin-password.json on the first start and then removed.
function hashSecretSync(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function writePasswordRecord(record) {
  const payload = JSON.stringify({ ...record, updatedAt: new Date().toISOString() }, null, 2);
  const tmp = `${PASS_JSON}.tmp`;
  fs.writeFileSync(tmp, payload + '\n');
  fs.renameSync(tmp, PASS_JSON);
  try { fs.rmSync(PASS_FILE, { force: true }); } catch {}
}

function readPasswordRecord() {
  try {
    const parsed = JSON.parse(fs.readFileSync(PASS_JSON, 'utf8'));
    if (parsed && typeof parsed.salt === 'string' && typeof parsed.hash === 'string') return parsed;
  } catch {}
  return null;
}

function loadPassword() {
  if (process.env.ADMIN_PASSWORD) {
    const record = hashSecretSync(process.env.ADMIN_PASSWORD);
    return { record, generated: false, plaintext: '' };
  }

  const saved = readPasswordRecord();
  if (saved) return { record: saved, generated: false, plaintext: '' };

  // Migrate the old plain-text file once.
  let legacy = '';
  try { legacy = fs.readFileSync(PASS_FILE, 'utf8').trim(); } catch {}
  if (legacy) {
    const record = hashSecretSync(legacy);
    try {
      writePasswordRecord(record);
      console.log('Admin password moved from admin-password.txt to a hashed admin-password.json');
    } catch (error) {
      console.error(`Could not store the hashed admin password: ${error.message}`);
    }
    return { record, generated: false, plaintext: '' };
  }

  const generated = crypto.randomBytes(9).toString('base64url');
  const record = hashSecretSync(generated);
  try { writePasswordRecord(record); } catch (error) {
    console.error(`Could not store the admin password: ${error.message}`);
  }
  return { record, generated: true, plaintext: generated };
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
let adminPasswordRecord = loadedPassword.record;
const ADMIN_PASSWORD_GENERATED = loadedPassword.generated;
const ADMIN_PASSWORD_ONCE = loadedPassword.plaintext || '';
const ADMIN_PHONE = loadAdminPhone();

// Changing the password stores a fresh hash and swaps the in-memory copy, so no
// restart is needed and the plain password never touches the disk.
function saveAdminPassword(value) {
  const record = hashSecretSync(value);
  try {
    writePasswordRecord(record);
  } catch (error) {
    console.error(`Could not save the admin password: ${error.message}`);
    return false;
  }
  adminPasswordRecord = record;
  return true;
}

function verifyAdminPassword(given) {
  return verifyPassword(String(given == null ? '' : given), adminPasswordRecord);
}

/* ---------------------------------------------------------------------- store */

// Everything lives in data/dookam.db (SQLite). db.js falls back to store.json
// automatically on Node builds without node:sqlite.
const store = createStore({ dataDir: DATA_DIR, jsonFile: DB_FILE });
const readDb = store.readDb;
const writeDb = store.writeDb;

// Order notifications. Without an API key every message is written to
// data/sms-outbox.log, so checkout keeps working either way.
const notifier = createNotifier({ dataDir: DATA_DIR });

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

/* ------------------------------------------------------- settings & coupons */

const DEFAULT_SETTINGS = {
  shippingCost: 0,
  freeShippingFrom: 0,
  shippingNote: '',
  packingNote: '',
};

function readSettings(db) {
  const raw = db.meta && db.meta.settings;
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SETTINGS };
    return {
      shippingCost: Math.max(0, Math.round(Number(parsed.shippingCost) || 0)),
      freeShippingFrom: Math.max(0, Math.round(Number(parsed.freeShippingFrom) || 0)),
      shippingNote: text(parsed.shippingNote, 200),
      packingNote: text(parsed.packingNote, 200),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function readCoupons(db) {
  const raw = db.meta && db.meta.coupons;
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.map(normalizeCoupon).filter(Boolean) : [];
  } catch {
    return [];
  }
}

// Reviews live in meta as JSON too, so no migration is needed for them.
function readReviews(db) {
  const raw = db.meta && db.meta.reviews;
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter(r => r && typeof r === 'object' && r.id && r.productId);
  } catch {
    return [];
  }
}

function saveReviews(db, reviews) {
  db.meta.reviews = JSON.stringify(reviews.slice(-2000));
}

// Reviews are shown as-is (the admin can delete one), so the text is trimmed
// hard and the stars are clamped to 1..5.
function normalizeReview(input, user, productId) {
  const stars = Math.round(Number(input && input.stars));
  if (!Number.isFinite(stars) || stars < 1 || stars > 5) return null;
  const body = text(input && input.text, 500);
  if (body.length < 3) return null;
  return {
    id: crypto.randomUUID(),
    productId,
    userId: user.id,
    name: user.name || 'مشتری دوکام',
    stars,
    text: body,
    createdAt: new Date().toISOString(),
  };
}

// Coupons are stored inside meta as JSON, so adding one never needs a migration.
function normalizeCoupon(input) {
  if (!input || typeof input !== 'object') return null;
  const code = text(input.code, 30).toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return null;
  const type = input.type === 'amount' ? 'amount' : 'percent';
  const value = Math.round(Number(input.value));
  if (!Number.isFinite(value) || value <= 0) return null;
  if (type === 'percent' && value > 90) return null;
  return {
    code,
    type,
    value,
    minTotal: Math.max(0, Math.round(Number(input.minTotal) || 0)),
    maxUses: Math.max(0, Math.round(Number(input.maxUses) || 0)),
    uses: Math.max(0, Math.round(Number(input.uses) || 0)),
    active: input.active !== false,
    expiresAt: text(input.expiresAt, 30),
    note: text(input.note, 120),
  };
}

function couponState(coupon) {
  if (!coupon.active) return 'غیرفعال است';
  if (coupon.expiresAt) {
    const until = Date.parse(coupon.expiresAt);
    if (Number.isFinite(until) && until < Date.now()) return 'منقضی شده است';
  }
  if (coupon.maxUses > 0 && coupon.uses >= coupon.maxUses) return 'ظرفیت استفاده پر شده است';
  return '';
}

function findCoupon(db, code) {
  const wanted = text(code, 30).toUpperCase().replace(/\s+/g, '');
  if (!wanted) return null;
  return readCoupons(db).find(c => c.code === wanted) || null;
}

function couponLabel(coupon) {
  return coupon.type === 'percent'
    ? `${coupon.value}٪ تخفیف`
    : `${coupon.value.toLocaleString('en-US')} تومان تخفیف`;
}

// Turns a cart subtotal plus an optional coupon into the full price breakdown.
function priceOrder(db, subtotal, couponCode) {
  const settings = readSettings(db);
  const base = Math.max(0, Math.round(Number(subtotal) || 0));
  let discount = 0;
  let coupon = null;
  if (couponCode) {
    const found = findCoupon(db, couponCode);
    if (!found) throw httpError(400, 'کد تخفیف پیدا نشد');
    const problem = couponState(found);
    if (problem) throw httpError(400, `کد تخفیف ${problem}`);
    if (found.minTotal > 0 && base < found.minTotal) {
      throw httpError(400, `این کد برای سفارش بالای ${found.minTotal.toLocaleString('en-US')} تومان است`);
    }
    discount = found.type === 'percent'
      ? Math.round((base * found.value) / 100)
      : found.value;
    discount = Math.min(Math.max(0, discount), base);
    coupon = found;
  }
  const goods = base - discount;
  const free = settings.freeShippingFrom > 0 && goods >= settings.freeShippingFrom;
  const shipping = free ? 0 : settings.shippingCost;
  return {
    subtotal: base,
    discount,
    shipping,
    total: goods + shipping,
    coupon: coupon ? coupon.code : '',
    couponLabel: coupon ? couponLabel(coupon) : '',
  };
}

// -1 means "unlimited", 0 means "out of stock", anything above is the count.
function stockOf(product) {
  if (!product || product.stock === undefined || product.stock === null) return -1;
  const value = Math.round(Number(product.stock));
  return Number.isFinite(value) && value >= 0 ? value : -1;
}

function stockLeft(product) {
  return stockOf(product);
}

// A product with zero stock is unavailable even when the stored flag still says
// otherwise, so the storefront and the order endpoint always agree.
function publicProduct(product) {
  const stock = stockOf(product);
  return {
    ...product,
    stock,
    disabled: product.disabled === true || stock === 0,
    description: text(product.description, 1200) || defaultDescription(product),
  };
}

// Every product needs its own text, even when the shop owner has not written
// one yet. Only facts we actually know go in here: the model name, the
// category and the shop's own delivery rules.
const CATEGORY_TEXT = {
  pod: {
    label: 'پاد',
    intro: (name) => `${name} یکی از دستگاه‌های پاد موجود در فروشگاه دوکام است.`,
    body: 'دستگاه پاد با کارتریج و طعم‌های مختلف کار می‌کند؛ طعم دلخواهت را هنگام افزودن به سبد انتخاب کن.',
  },
  tobacco: {
    label: 'تنباکو',
    intro: (name) => `${name} از تنباکوهای موجود در فروشگاه دوکام است.`,
    body: 'این تنباکو برای مصرف قلیان عرضه می‌شود و در بسته‌بندی محرمانه ارسال می‌شود.',
  },
};

function defaultDescription(product) {
  const info = CATEGORY_TEXT[product.category] || CATEGORY_TEXT.pod;
  const name = text(product.name, 120) || 'این محصول';
  return [
    info.intro(name),
    info.body,
    'اصالت کالا تضمین می‌شود، ارسال به سراسر کشور انجام می‌شود و تا ۲۲ ساعت بعد از دریافت امکان مرجوع کردن کالا داری.',
  ].join(' ');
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
    description: text(input.description, 1200),
    stock: (() => {
      if (input.stock === undefined || input.stock === null || input.stock === '') return -1;
      const value = Math.round(Number(input.stock));
      if (!Number.isFinite(value)) return -1;
      return Math.min(100000, Math.max(-1, value));
    })(),
    disabled: input.disabled === true || badge === 'ناموجود' || Number(input.stock) === 0,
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

  // Group the order lines per product so two lines of the same product cannot
  // slip past the stock check individually.
  const wanted = new Map();
  for (const item of items) {
    wanted.set(item.productId, (wanted.get(item.productId) || 0) + item.quantity);
  }
  for (const [productId, quantity] of wanted) {
    const product = db.products.find(p => p.id === productId);
    const available = stockLeft(product);
    if (available >= 0 && quantity > available) {
      throw httpError(409, available === 0
        ? `«${product.name}» موجود نیست`
        : `موجودی «${product.name}» ${available} عدد است`);
    }
  }

  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const pricing = priceOrder(db, subtotal, data.coupon);
  const status = allowStatus && ORDER_STATUSES.includes(data.status) ? data.status : 'pending';

  // Take the sold quantities out of stock so the shop cannot oversell.
  for (const [productId, quantity] of wanted) {
    const product = db.products.find(p => p.id === productId);
    if (stockOf(product) > 0) product.stock = stockOf(product) - quantity;
  }
  if (pricing.coupon) {
    const list = readCoupons(db);
    const match = list.find(c => c.code === pricing.coupon);
    if (match) {
      match.uses += 1;
      db.meta.coupons = JSON.stringify(list);
    }
  }

  return {
    id: crypto.randomUUID(),
    customerName,
    phone,
    items,
    subtotal: pricing.subtotal,
    discount: pricing.discount,
    shipping: pricing.shipping,
    coupon: pricing.coupon,
    total: pricing.total,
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

// Raw bytes for the image upload; the JSON reader above would reject a JPEG.
function readRawBody(req, limit) {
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
      if (size > limit) {
        done = true;
        chunks.length = 0;
        req.removeAllListeners('data');
        req.resume();
        return reject(httpError(413, 'حجم عکس زیاد است'));
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', fail);
  });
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
        // The image upload is the one endpoint that takes raw bytes instead of
        // JSON, so it is allowed through with an image content type.
        const isUpload = pathname === '/api/admin/upload' && /^image\/[a-z0-9.+-]+$/.test(type);
        if (type !== 'application/json' && !isUpload) {
          return json(res, 415, { error: 'بدنه درخواست باید JSON باشد' });
        }
      }
    }

    if (pathname === '/api/health' && req.method === 'GET') {
      const db = readDb();
      return json(res, 200, { ok: true, products: db.products.length, orders: db.orders.length });
    }

    if (pathname === '/api/products' && req.method === 'GET') {
      return json(res, 200, readDb().products.filter(p => !p.hidden).map(publicProduct));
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
      // Fire and forget: a slow SMS provider must never delay the checkout.
      notifier.notifyOrderPlaced(order).catch(() => {});
      return json(res, 201, { id: order.id, total: order.total, status: order.status });
    }

    /* -------------------------------------------------------------- reviews */

    if (pathname === '/api/reviews' && req.method === 'GET') {
      const productId = text(url.searchParams.get('productId'), 64);
      if (!productId) return json(res, 400, { error: 'شناسهٔ محصول لازم است' });
      const reviews = readReviews(readDb())
        .filter(r => r.productId === productId)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, 50)
        .map(r => ({ id: r.id, name: r.name, stars: r.stars, text: r.text, createdAt: r.createdAt }));
      const average = reviews.length
        ? Math.round((reviews.reduce((sum, r) => sum + r.stars, 0) / reviews.length) * 10) / 10
        : 0;
      return json(res, 200, { reviews, average, count: reviews.length });
    }

    if (pathname === '/api/reviews' && req.method === 'POST') {
      const wait = rateLimit(req, 'review', 10, 60 * 60 * 1000);
      if (wait) return rateLimited(res, wait);
      const user = currentUser(req);
      if (!user) return json(res, 401, { error: 'برای ثبت نظر اول وارد حساب کاربری شو' });

      const data = await readBody(req);
      const productId = text(data.productId, 64);
      const db = readDb();
      if (!db.products.some(p => p.id === productId)) {
        return json(res, 404, { error: 'محصول پیدا نشد' });
      }

      // Only a real buyer can review, otherwise the shop fills up with spam.
      const bought = db.orders.some(order => order.userId === user.id
        && order.status !== 'canceled'
        && (order.items || []).some(item => item.productId === productId));
      if (!bought) {
        return json(res, 403, { error: 'فقط کسانی که این محصول را خریده‌اند می‌توانند نظر بدهند' });
      }

      const reviews = readReviews(db);
      if (reviews.some(r => r.userId === user.id && r.productId === productId)) {
        return json(res, 409, { error: 'قبلاً برای این محصول نظر داده‌ای' });
      }

      const review = normalizeReview(data, user, productId);
      if (!review) return json(res, 400, { error: 'امتیاز ۱ تا ۵ و متن حداقل ۳ کاراکتر لازم است' });

      reviews.push(review);
      saveReviews(db, reviews);
      writeDb(db);
      return json(res, 201, { ok: true, review: { id: review.id, stars: review.stars, text: review.text } });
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
      if (phone && phone === ADMIN_PHONE && await verifyAdminPassword(data.password)) {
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
      const ok = (await verifyAdminPassword(data.password)) && (!givenPhone || givenPhone === ADMIN_PHONE);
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
      notifier.notifyOrderPlaced(order).catch(() => {});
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
        const previousStatus = db.orders[index].status;
        db.orders[index].status = data.status;
        db.orders[index].updatedAt = new Date().toISOString();
        writeDb(db);
        // Only tell the customer when the status actually changed.
        if (previousStatus !== data.status) notifier.notifyStatus(db.orders[index]).catch(() => {});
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

    /* ------------------------------------------------- settings & delivery */

    // The storefront needs the shipping price before anyone signs in.
    if (pathname === '/api/settings' && req.method === 'GET') {
      return json(res, 200, readSettings(readDb()));
    }

    // Live preview of a coupon while the cart is still open, so a typo is
    // caught before the order is submitted.
    if (pathname === '/api/coupon/check' && req.method === 'POST') {
      // Short codes are guessable, so this endpoint is throttled tightly.
      const wait = rateLimit(req, 'coupon', 20, 10 * 60 * 1000);
      if (wait) return rateLimited(res, wait);
      const data = await readBody(req);
      const db = readDb();
      const pricing = priceOrder(db, Number(data.subtotal) || 0, data.code);
      if (!pricing.coupon) return json(res, 400, { error: 'کد تخفیف را وارد کن' });
      const found = findCoupon(db, pricing.coupon);
      return json(res, 200, {
        ok: true,
        code: pricing.coupon,
        label: pricing.couponLabel,
        type: found ? found.type : 'percent',
        value: found ? found.value : 0,
        minTotal: found ? found.minTotal : 0,
        discount: pricing.discount,
        shipping: pricing.shipping,
        total: pricing.total,
      });
    }

    // Guests have no account, so the order code plus the phone number is the
    // only pair that can unlock an order. A rate limit keeps it from being
    // used to guess codes.
    if (pathname === '/api/track' && req.method === 'POST') {
      const wait = rateLimit(req, 'track', 30, 10 * 60 * 1000);
      if (wait) return rateLimited(res, wait);
      const data = await readBody(req);
      const phone = normalizePhone(data.phone);
      const code = text(data.code, 64).replace(/[^A-Za-z0-9-]/g, '');
      if (!phone || !code) return json(res, 400, { error: 'کد سفارش و شماره تماس لازم است' });

      const db = readDb();
      const matches = db.orders.filter(order => {
        if (normalizePhone(order.phone) !== phone) return false;
        const id = String(order.id);
        return id === code || id.replace(/-/g, '').startsWith(code.toLowerCase());
      });
      if (!matches.length) return json(res, 404, { error: 'سفارشی با این مشخصات پیدا نشد' });
      if (matches.length > 1) {
        return json(res, 400, { error: 'چند سفارش پیدا شد؛ کد کامل سفارش را وارد کن' });
      }
      const order = matches[0];
      return json(res, 200, {
        id: order.id,
        status: order.status,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt || '',
        total: Number(order.total) || 0,
        subtotal: Number(order.subtotal) || Number(order.total) || 0,
        discount: Number(order.discount) || 0,
        shipping: Number(order.shipping) || 0,
        note: order.note || '',
        customerName: order.customerName || '',
        items: (order.items || []).map(item => ({
          name: item.name,
          quantity: item.quantity,
          flavor: item.flavor || '',
          unitPrice: item.unitPrice,
        })),
      });
    }

    if (pathname === '/api/admin/settings' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const db = readDb();
      return json(res, 200, { settings: readSettings(db), coupons: readCoupons(db) });
    }

    if (pathname === '/api/admin/settings' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const data = await readBody(req);
      const db = readDb();

      const incoming = data.settings && typeof data.settings === 'object' ? data.settings : {};
      // Only touch the delivery settings when the request actually carries
      // them; saving coupons alone must not wipe the shipping price.
      if (data.settings && typeof data.settings === 'object') {
        db.meta.settings = JSON.stringify({
          shippingCost: Math.max(0, Math.round(Number(incoming.shippingCost) || 0)),
          freeShippingFrom: Math.max(0, Math.round(Number(incoming.freeShippingFrom) || 0)),
          shippingNote: text(incoming.shippingNote, 200),
          packingNote: text(incoming.packingNote, 200),
        });
      }

      if (Array.isArray(data.coupons)) {
        if (data.coupons.length > 50) return json(res, 400, { error: 'حداکثر ۵۰ کد تخفیف' });
        const coupons = [];
        for (const raw of data.coupons) {
          const coupon = normalizeCoupon(raw);
          if (!coupon) return json(res, 400, { error: 'کد تخفیف نامعتبر است (حروف انگلیسی، عدد، - و _)' });
          coupons.push(coupon);
        }
        const codes = new Set(coupons.map(c => c.code));
        if (codes.size !== coupons.length) return json(res, 400, { error: 'کد تخفیف تکراری است' });
        db.meta.coupons = JSON.stringify(coupons);
      }

      writeDb(db);
      return json(res, 200, { ok: true, settings: readSettings(db), coupons: readCoupons(db) });
    }

    /* --------------------------------------------------------- admin reviews */

    if (pathname === '/api/admin/reviews' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const db = readDb();
      const names = new Map(db.products.map(p => [p.id, p.name]));
      const list = readReviews(db)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .map(r => ({ ...r, productName: names.get(r.productId) || 'محصول حذف‌شده' }));
      return json(res, 200, list);
    }

    const reviewMatch = pathname.match(/^\/api\/admin\/reviews\/([\w-]{1,64})$/);
    if (reviewMatch && req.method === 'DELETE') {
      if (!requireAdmin(req, res)) return;
      const db = readDb();
      const reviews = readReviews(db);
      const next = reviews.filter(r => r.id !== reviewMatch[1]);
      if (next.length === reviews.length) return json(res, 404, { error: 'نظر پیدا نشد' });
      saveReviews(db, next);
      writeDb(db);
      return json(res, 200, { ok: true });
    }

    /* ---------------------------------------------------------------- backup */

    // One file with everything the shop owns, so a broken laptop does not mean
    // a lost order history. Password hashes are stripped from the export.
    if (pathname === '/api/admin/backup' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const db = readDb();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      return json(res, 200, {
        app: 'dookam',
        version: 2,
        createdAt: new Date().toISOString(),
        products: db.products,
        orders: db.orders,
        users: (db.users || []).map(user => Object.fromEntries(
          Object.entries(user).filter(([key]) => !/pass|salt|hash|token/i.test(key)),
        )),
        settings: readSettings(db),
        coupons: readCoupons(db),
      }, { 'Content-Disposition': `attachment; filename="dookam-backup-${stamp}.json"` });
    }

    /* ------------------------------------------------------------------- sms */

    if (pathname === '/api/admin/sms' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      let sent = 0;
      try {
        const raw = fs.readFileSync(notifier.outbox, 'utf8');
        sent = raw.split('\n').filter(Boolean).length;
      } catch {}
      return json(res, 200, {
        provider: notifier.provider,
        configured: notifier.configured,
        adminPhone: ADMIN_PHONE,
        outboxMessages: sent,
      });
    }

    if (pathname === '/api/admin/sms/test' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const data = await readBody(req);
      const target = normalizePhone(data.phone) || ADMIN_PHONE;
      if (!/^09\d{9}$/.test(target)) return json(res, 400, { error: 'شمارهٔ موبایل معتبر نیست' });
      const result = await notifier.send(target, 'دوکام: پیامک آزمایشی از پنل مدیریت.');
      return json(res, 200, {
        ok: !!result.ok,
        simulated: !!result.simulated,
        provider: notifier.provider,
        configured: notifier.configured,
        error: result.error || '',
      });
    }

    /* -------------------------------------------------------- admin security */

    if (pathname === '/api/admin/password' && req.method === 'POST') {
      const wait = lockedFor(req);
      if (wait) {
        return json(res, 429, { error: `تلاش‌های زیاد. ${wait} ثانیه صبر کن.`, retryAfter: wait }, { 'Retry-After': String(wait) });
      }
      if (!requireAdmin(req, res)) return;
      const data = await readBody(req);
      const current = typeof data.currentPassword === 'string' ? data.currentPassword : '';
      const next = typeof data.newPassword === 'string' ? data.newPassword : '';

      if (!await verifyAdminPassword(current)) {
        noteFailure(req);
        return json(res, 401, { error: 'رمز فعلی درست نیست' });
      }
      if (next.length < 6) return json(res, 400, { error: 'رمز جدید حداقل ۶ کاراکتر باشد' });
      if (next.length > 200) return json(res, 400, { error: 'رمز جدید خیلی طولانی است' });
      if (await verifyAdminPassword(next)) return json(res, 400, { error: 'رمز جدید با رمز فعلی یکی است' });
      if (!/[A-Za-z0-9]/.test(next)) return json(res, 400, { error: 'رمز جدید باید حرف یا عدد داشته باشد' });

      if (!saveAdminPassword(next)) return json(res, 500, { error: 'ذخیرهٔ رمز انجام نشد' });
      failures.delete(`admin:${clientIp(req)}`);

      // Every other admin session is dropped, so an old tab cannot stay open
      // with the previous password.
      const keep = sessionToken(req);
      for (const token of [...sessions.keys()]) if (token !== keep) sessions.delete(token);
      return json(res, 200, { ok: true });
    }

    /* -------------------------------------------------------------- uploads */

    const IMAGE_TYPES = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/jpg': '.jpg',
      'image/webp': '.webp',
      'image/gif': '.gif',
    };
    const MAX_IMAGE = 5 * 1024 * 1024;

    // A file's name and Content-Type are both supplied by the browser, so the
    // first bytes are checked too. Without this an HTML page could be uploaded
    // as a "PNG".
    function looksLikeImage(buffer, type) {
      const starts = (...bytes) => bytes.every((byte, index) => buffer[index] === byte);
      if (type === 'image/png') return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
      if (type === 'image/jpeg' || type === 'image/jpg') return starts(0xff, 0xd8, 0xff);
      if (type === 'image/gif') return starts(0x47, 0x49, 0x46, 0x38);
      if (type === 'image/webp') {
        return buffer.length > 12
          && buffer.toString('ascii', 0, 4) === 'RIFF'
          && buffer.toString('ascii', 8, 12) === 'WEBP';
      }
      return false;
    }

    if (pathname === '/api/admin/upload' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const ext = IMAGE_TYPES[type];
      if (!ext) return json(res, 415, { error: 'فقط عکس PNG، JPG، WEBP یا GIF قبول می‌شود' });

      const body = await readRawBody(req, MAX_IMAGE);
      if (!body.length) return json(res, 400, { error: 'فایل خالی است' });
      if (!looksLikeImage(body, type)) {
        return json(res, 415, { error: 'محتوای فایل با فرمت عکس نمی‌خواند' });
      }

      const uploadDir = UPLOAD_DIR;
      fs.mkdirSync(uploadDir, { recursive: true });
      const name = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}${ext}`;
      fs.writeFileSync(path.join(uploadDir, name), body);
      return json(res, 201, { ok: true, url: `/uploads/${name}`, bytes: body.length });
    }

    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'مسیر پیدا نشد' });

    // The single-file page was split into index.html + assets; keep old links working.
    if (pathname === '/ht.ml.html' || pathname === '/ht.ml') {
      res.writeHead(301, { Location: '/' });
      return res.end();
    }

    if (pathname === '/track' || pathname === '/track/') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return json(res, 405, { error: 'Method not allowed' }, { Allow: 'GET,HEAD' });
      }
      return serveFile(req, res, '/track.html');
    }

    // Product photos uploaded from the panel.
    const uploadMatch = pathname.match(/^\/uploads\/([A-Za-z0-9._-]{1,120})$/);
    if (uploadMatch) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return json(res, 405, { error: 'Method not allowed' }, { Allow: 'GET,HEAD' });
      }
      const name = uploadMatch[1];
      const ext = path.extname(name).toLowerCase();
      const type = MIME[ext];
      if (!type || name.includes('..') || !/^image\//.test(type)) return sendNotFound(req, res);
      let stat;
      try {
        stat = fs.statSync(path.join(UPLOAD_DIR, name));
      } catch {
        return sendNotFound(req, res);
      }
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=604800',
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(path.join(UPLOAD_DIR, name)).pipe(res);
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
    console.log(`  Admin password (new): ${ADMIN_PASSWORD_ONCE}`);
    console.log('  (this is shown once; it is stored only as a hash in data/admin-password.json)');
  } else {
    console.log('  Admin password: from ADMIN_PASSWORD or the hash in data/admin-password.json');
  }
  console.log('  (admin: sign in from the normal login form with the admin phone and password)');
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
