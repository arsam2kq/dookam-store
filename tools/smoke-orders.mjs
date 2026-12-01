// Exercises the exact requests the admin order panel makes.
// Usage: node tools/smoke-orders.mjs http://localhost:3000 <admin-password>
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
  if (!res.ok) throw new Error(`${options.method || 'GET'} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  return data;
}

const products = await call('/api/products');
console.log(`products: ${products.length}`);

const placed = await call('/api/orders', {
  method: 'POST',
  body: {
    customerName: 'مشتری آزمایشی',
    phone: '09120000000',
    note: 'تست خودکار',
    items: [{ productId: products[0].id, quantity: 2, flavor: 'موز' }],
  },
});
console.log(`customer order: ${placed.id} total ${placed.total} status ${placed.status}`);

await call('/api/admin/login', { method: 'POST', body: { password } });
const orders = await call('/api/admin/orders');
const order = orders.find(o => o.id === placed.id);
if (!order) throw new Error('the new order is not visible to the admin');
console.log(`admin sees ${orders.length} order(s); items: ${order.items.map(i => `${i.name} x${i.quantity}`).join(', ')}`);

await call(`/api/admin/orders/${placed.id}`, { method: 'PATCH', body: { status: 'confirmed' } });
const patched = (await call('/api/admin/orders')).find(o => o.id === placed.id);
if (patched.status !== 'confirmed') throw new Error('status was not updated');
console.log(`status after patch: ${patched.status}`);

const manual = await call('/api/admin/orders', {
  method: 'POST',
  body: { customerName: 'سفارش دستی', items: [{ productId: products[1].id, quantity: 1 }] },
});
console.log(`manual order: ${manual.id} total ${manual.total}`);

await call(`/api/admin/orders/${manual.id}`, { method: 'DELETE' });
await call(`/api/admin/orders/${placed.id}`, { method: 'DELETE' });
const remaining = await call('/api/admin/orders');
if (remaining.some(o => o.id === manual.id || o.id === placed.id)) throw new Error('test orders were not deleted');
console.log('deleted the test orders');

console.log('OK: order panel flow works end to end');
