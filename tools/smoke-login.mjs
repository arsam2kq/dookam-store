// Replays exactly what the browser does when an admin logs in from the modal.
// Usage: node tools/smoke-login.mjs http://localhost:3000 <admin-password>
const base = process.argv[2] || 'http://localhost:3000';
const password = process.argv[3] || '';

let cookie = '';

async function call(path, options = {}) {
  const res = await fetch(base + path, {
    method: options.method || 'GET',
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const session = setCookie.find(c => c.startsWith('dookam_session='));
  if (session) cookie = session.split(';')[0];
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data };
}

const before = await call('/api/admin/session');
console.log(`before login: admin=${before.data.admin}`); 

const login = await call('/api/admin/login', { method: 'POST', body: { password } });
console.log(`login: ${login.status} ${JSON.stringify(login.data)}`);
if (login.status !== 200) {
  console.error('Login failed. Check the password printed by: node tools/set-password.mjs');
  process.exit(1);
}
console.log(`cookie stored: ${cookie ? 'yes' : 'no'}`);

const after = await call('/api/admin/session');
console.log(`after login: admin=${after.data.admin}`);
if (after.data.admin !== true) throw new Error('session was not accepted');

const orders = await call('/api/admin/orders');
console.log(`orders endpoint: ${orders.status} (${Array.isArray(orders.data) ? orders.data.length : 0} orders)`);

const products = await call('/api/products');
console.log(`products endpoint: ${products.status} (${products.data.length} products)`);

const logout = await call('/api/admin/logout', { method: 'POST', body: {} });
console.log(`logout: ${logout.status}`);

console.log('OK: admin login works end to end');
