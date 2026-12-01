// Walks the customer account flow: register, order, see the order, log out, log in.
// Usage: node tools/smoke-account.mjs http://localhost:3000 <admin-password>
import crypto from 'node:crypto';

const base = process.argv[2] || 'http://localhost:3000';
const adminPassword = process.argv[3] || '';

function client() {
  const jar = new Map();
  const cookies = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  return async function call(path, options = {}) {
    const res = await fetch(base + path, {
      method: options.method || 'GET',
      headers: {
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(jar.size ? { cookie: cookies() } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    for (const raw of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
      const pair = raw.split(';')[0];
      const [name, value] = pair.split('=');
      if (!name.startsWith('dookam_')) continue;
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    const body = await res.text();
    let data = body;
    try { data = JSON.parse(body); } catch {}
    return { status: res.status, data };
  };
}

const customer = client();
const admin = client();
const phone = '09' + String(crypto.randomInt(100000000, 999999999));
const password = 'smoke-pass-123';

const products = (await customer('/api/products')).data;
console.log(`products: ${products.length}`);

const registered = await customer('/api/auth/register', {
  method: 'POST',
  body: { name: 'کاربر آزمایشی', phone, password },
});
console.log(`register: ${registered.status} ${JSON.stringify(registered.data.user || registered.data)}`);
if (registered.status !== 201) throw new Error('registration failed');

const session = await customer('/api/auth/session');
console.log(`session after register: ${session.data.user ? session.data.user.phone : 'none'}`);

const placed = await customer('/api/orders', {
  method: 'POST',
  body: { items: [{ productId: products[0].id, quantity: 1, flavor: 'نعنا' }] },
});
console.log(`order placed without typing a name: ${placed.status} total ${placed.data.total}`);

const mine = await customer('/api/auth/orders');
console.log(`my orders: ${mine.data.length}`);
if (mine.data.length !== 1) throw new Error('the order is not listed in the account');

await customer('/api/auth/logout', { method: 'POST', body: {} });
console.log(`after logout: ${(await customer('/api/auth/session')).data.user ? 'still signed in' : 'signed out'}`);

const relogin = await customer('/api/auth/login', { method: 'POST', body: { phone, password } });
console.log(`login again: ${relogin.status}`);
if (relogin.status !== 200) throw new Error('login failed');

await admin('/api/admin/login', { method: 'POST', body: { password: adminPassword } });
const adminOrders = await admin('/api/admin/orders');
const seen = adminOrders.data.find(o => o.id === placed.data.id);
console.log(`admin sees the order: ${seen ? `yes (member=${Boolean(seen.userId)})` : 'no'}`);
if (!seen) throw new Error('admin cannot see the order');

console.log('OK: customer account flow works end to end');
