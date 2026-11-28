// Reads the product cards out of ht.ml.html and writes product.seed.json.
// Run with: node tools/extract-seed.js
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'ht.ml.html'), 'utf8');

const start = html.indexOf('id="products-container"');
if (start === -1) throw new Error('products container not found');
const end = html.indexOf('</section>', start);
const block = html.slice(start, end === -1 ? html.length : end);

const chunks = block.split(/\r?\n {4}<\/div>\r?\n/);
const products = [];

for (const chunk of chunks) {
  const open = chunk.match(/<div class="product"([^>]*)>/);
  if (!open) continue;
  const inner = chunk.slice(open.index + open[0].length);
  const attr = name => (open[1].match(new RegExp(`data-${name}="([^"]*)"`)) || [])[1] || '';
  const img = (inner.match(/<img[^>]+src="([^"]*)"/) || [])[1] || '';
  const badgeEl = inner.match(/<span class="([^"]*\bbadge\b[^"]*)">([^<]*)<\/span>/);
  const note = (inner.match(/<div class="note">([\s\S]*?)<\/div>/) || [])[1] || '';
  const name = attr('name');

  products.push({
    id: 'p_' + crypto.createHash('sha1').update(name).digest('hex').slice(0, 10),
    name,
    price: Number(attr('price')) || 0,
    category: attr('category'),
    img,
    img2: attr('img2'),
    img3: attr('img3'),
    badge: badgeEl ? badgeEl[2].trim() : '',
    badgeClass: badgeEl ? badgeEl[1].trim() : '',
    note: note.trim(),
    disabled: /<button class="add-cart"\s+disabled/.test(inner),
  });
}

fs.writeFileSync(path.join(ROOT, 'product.seed.json'), JSON.stringify(products, null, 2) + '\n');
console.log(`wrote ${products.length} products`);
