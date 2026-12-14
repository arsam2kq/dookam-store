// Storage layer for the Dookam backend.
//
// The shop keeps its data in a real SQLite database (data/dookam.db) using the
// SQLite engine that ships inside Node.js itself, so no npm package is needed.
// On a Node version without node:sqlite the same functions transparently fall
// back to the original JSON file, so the shop never refuses to start.
const fs = require('node:fs');
const path = require('node:path');

function freshDb() {
  return { products: [], orders: [], users: [], meta: {} };
}

function normalizeShape(db) {
  if (!db || typeof db !== 'object') return freshDb();
  if (!Array.isArray(db.products)) db.products = [];
  if (!Array.isArray(db.orders)) db.orders = [];
  if (!Array.isArray(db.users)) db.users = [];
  if (!db.meta || typeof db.meta !== 'object') db.meta = {};
  return db;
}

/* -------------------------------------------------------------- json fallback */

function createJsonStore(file) {
  function readDb() {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return freshDb();
    }
    let db;
    try {
      db = JSON.parse(raw);
    } catch {
      // Keep the damaged file instead of silently discarding the shop data.
      const backup = `${file}.broken-${Date.now()}`;
      try { fs.renameSync(file, backup); } catch {}
      console.error(`store.json was invalid, moved to ${backup}`);
      return freshDb();
    }
    return normalizeShape(db);
  }

  function writeDb(db) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(normalizeShape(db), null, 2));
    fs.renameSync(tmp, file);
  }

  return { kind: 'json', file, readDb, writeDb, close() {} };
}

/* -------------------------------------------------------------------- sqlite */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  price      INTEGER NOT NULL,
  category   TEXT NOT NULL DEFAULT 'pod',
  img        TEXT NOT NULL DEFAULT '',
  img2       TEXT NOT NULL DEFAULT '',
  img3       TEXT NOT NULL DEFAULT '',
  badge      TEXT NOT NULL DEFAULT '',
  badge_class TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  disabled   INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  hidden     INTEGER NOT NULL DEFAULT 0,
  stock      INTEGER NOT NULL DEFAULT -1
);
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  phone         TEXT NOT NULL UNIQUE,
  salt          TEXT NOT NULL DEFAULT '',
  hash          TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT '',
  last_login_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS orders (
  id            TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  items         TEXT NOT NULL DEFAULT '[]',
  total         INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'pending',
  note          TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT '',
  user_id       TEXT,
  subtotal      INTEGER NOT NULL DEFAULT 0,
  shipping      INTEGER NOT NULL DEFAULT 0,
  discount      INTEGER NOT NULL DEFAULT 0,
  coupon        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users (phone);
`;

function str(value, fallback = '') {
  return value === undefined || value === null ? fallback : String(value);
}

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number) : fallback;
}

function createSqliteStore(dir, jsonFile, sqlite) {
  const file = path.join(dir, 'dookam.db');
  const db = new sqlite.DatabaseSync(file);
  db.exec(SCHEMA);

  // Databases created by an older version are missing the columns added for
  // stock control, shipping, coupons and discounts. Add them in place so no
  // shop data is ever dropped by an upgrade.
  function ensureColumn(table, column, definition) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (columns.some(c => c.name === column)) return;
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      console.log(`Added ${table}.${column} to the database`);
    } catch (error) {
      console.error(`Could not add ${table}.${column}: ${error.message}`);
    }
  }
  ensureColumn('products', 'stock', 'INTEGER NOT NULL DEFAULT -1');
  ensureColumn('products', 'description', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('orders', 'subtotal', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('orders', 'shipping', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('orders', 'discount', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('orders', 'coupon', "TEXT NOT NULL DEFAULT ''");

  const insertProduct = db.prepare(`INSERT INTO products
    (id, name, price, category, img, img2, img3, badge, badge_class, note, description, disabled, sort_order, hidden, stock)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertUser = db.prepare(`INSERT INTO users
    (id, name, phone, salt, hash, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const insertOrder = db.prepare(`INSERT INTO orders
    (id, customer_name, phone, items, total, status, note, created_at, user_id, subtotal, shipping, discount, coupon)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');

  function readDb() {
    const products = db
      .prepare('SELECT * FROM products ORDER BY sort_order ASC, rowid ASC')
      .all()
      .map(row => {
        const product = {
          id: row.id,
          name: row.name,
          price: int(row.price),
          category: row.category || 'pod',
          img: row.img || '',
          img2: row.img2 || '',
          img3: row.img3 || '',
          badge: row.badge || '',
          badgeClass: row.badge_class || '',
          note: row.note || '',
          description: row.description || '',
          disabled: !!row.disabled,
          order: int(row.sort_order),
          stock: row.stock === null || row.stock === undefined ? -1 : int(row.stock, -1),
        };
        if (row.hidden) product.hidden = true;
        return product;
      });

    const orders = db
      .prepare('SELECT * FROM orders ORDER BY created_at ASC, rowid ASC')
      .all()
      .map(row => {
        let items = [];
        try { items = JSON.parse(row.items || '[]'); } catch {}
        const order = {
          id: row.id,
          customerName: row.customer_name || '',
          phone: row.phone || '',
          items: Array.isArray(items) ? items : [],
          total: int(row.total),
          status: row.status || 'pending',
          note: row.note || '',
          createdAt: row.created_at || '',
          subtotal: int(row.subtotal),
          shipping: int(row.shipping),
          discount: int(row.discount),
          coupon: row.coupon || '',
        };
        if (row.user_id) order.userId = row.user_id;
        return order;
      });

    const users = db
      .prepare('SELECT * FROM users ORDER BY created_at ASC, rowid ASC')
      .all()
      .map(row => ({
        id: row.id,
        name: row.name,
        phone: row.phone,
        salt: row.salt || '',
        hash: row.hash || '',
        createdAt: row.created_at || '',
        lastLoginAt: row.last_login_at || '',
      }));

    const meta = {};
    for (const row of db.prepare('SELECT key, value FROM meta').all()) meta[row.key] = row.value;

    return { products, orders, users, meta };
  }

  function writeDb(next) {
    const data = normalizeShape(next);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM products; DELETE FROM orders; DELETE FROM users; DELETE FROM meta;');
      for (const [index, item] of data.products.entries()) {
        insertProduct.run(
          str(item.id, `p_${index}`),
          str(item.name),
          int(item.price),
          str(item.category, 'pod'),
          str(item.img),
          str(item.img2),
          str(item.img3),
          str(item.badge),
          str(item.badgeClass),
          str(item.note),
          str(item.description),
          item.disabled ? 1 : 0,
          int(item.order, index),
          item.hidden ? 1 : 0,
          item.stock === undefined || item.stock === null ? -1 : int(item.stock, -1),
        );
      }
      for (const user of data.users) {
        insertUser.run(
          str(user.id),
          str(user.name),
          str(user.phone),
          str(user.salt),
          str(user.hash),
          str(user.createdAt),
          str(user.lastLoginAt),
        );
      }
      for (const order of data.orders) {
        insertOrder.run(
          str(order.id),
          str(order.customerName),
          str(order.phone),
          JSON.stringify(Array.isArray(order.items) ? order.items : []),
          int(order.total),
          str(order.status, 'pending'),
          str(order.note),
          str(order.createdAt),
          order.userId ? str(order.userId) : null,
          int(order.subtotal, int(order.total)),
          int(order.shipping),
          int(order.discount),
          str(order.coupon),
        );
      }
      for (const [key, value] of Object.entries(data.meta)) insertMeta.run(String(key), String(value));
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  // Move an existing store.json into the database the first time the SQLite
  // store starts, so nobody loses the products, users or orders they had.
  const counts = db
    .prepare('SELECT (SELECT COUNT(*) FROM products) AS p, (SELECT COUNT(*) FROM orders) AS o, (SELECT COUNT(*) FROM users) AS u')
    .get();
  if (!counts.p && !counts.o && !counts.u && fs.existsSync(jsonFile)) {
    try {
      const legacy = normalizeShape(JSON.parse(fs.readFileSync(jsonFile, 'utf8')));
      if (legacy.products.length || legacy.orders.length || legacy.users.length || Object.keys(legacy.meta).length) {
        writeDb(legacy);
        console.log(
          `Imported ${legacy.products.length} products, ${legacy.users.length} users ` +
          `and ${legacy.orders.length} orders from store.json into dookam.db`,
        );
      }
    } catch (error) {
      console.error('Could not import store.json:', error.message);
    }
  }

  function close() {
    try { db.close(); } catch {}
  }

  return { kind: 'sqlite', file, readDb, writeDb, close };
}

/* -------------------------------------------------------------------- public */

function createStore({ dataDir, jsonFile }) {
  fs.mkdirSync(dataDir, { recursive: true });
  let sqlite = null;
  try {
    sqlite = require('node:sqlite');
  } catch {
    sqlite = null;
  }
  if (sqlite && typeof sqlite.DatabaseSync === 'function') {
    try {
      return createSqliteStore(dataDir, jsonFile, sqlite);
    } catch (error) {
      console.error(`SQLite is unavailable (${error.message}); using store.json instead.`);
    }
  }
  return createJsonStore(jsonFile);
}

module.exports = { createStore, freshDb };
