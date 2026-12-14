// Structural check for the split storefront: files exist, tags stay separated,
// ids and inline handlers resolve, and the script parses.
// Run with: npm run verify
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

const html = read('index.html');
const css = read('assets/css/style.css');
const js = read('assets/js/app.js');
const problems = [];
const check = (ok, message) => { if (!ok) problems.push(message); };

check(html.includes('<link rel="stylesheet" href="assets/css/style.css">'), 'index.html does not link assets/css/style.css');
check(html.includes('<script src="assets/js/app.js"></script>'), 'index.html does not load assets/js/app.js');
check(!html.includes('<style>'), 'index.html still contains an inline <style> block');
check(!/<script>/.test(html), 'index.html still contains an inline <script> block');
check(/^<!DOCTYPE html>/i.test(html), 'index.html is missing the doctype');
check(/lang="fa"/.test(html) && /dir="rtl"/.test(html), 'index.html is missing lang="fa" or dir="rtl"');
check(/<meta name="description"/.test(html), 'index.html has no meta description');
check(/<meta name="viewport"/.test(html), 'index.html has no viewport meta tag');
check(/rel="icon"/.test(html), 'index.html has no favicon link');

const braces = { open: (css.match(/{/g) || []).length, close: (css.match(/}/g) || []).length };
check(braces.open === braces.close, `style.css braces are unbalanced (${braces.open} open vs ${braces.close} close)`);
check(css.length > 1000, 'style.css looks empty');
check(js.length > 1000, 'app.js looks empty');

try {
  new vm.Script(js, { filename: 'app.js' });
} catch (error) {
  problems.push(`app.js does not parse: ${error.message}`);
}

const localRefs = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)]
  .map(m => m[1])
  .filter(ref => !/^(https?:|data:|mailto:|tel:|javascript:)/.test(ref));
for (const ref of new Set(localRefs)) {
  // Absolute paths like /track are served by server.js, not files on disk.
  if (ref.startsWith('/')) {
    const route = ref.split('?')[0];
    check(
      read('server.js').includes(`'${route}'`),
      `index.html links to ${route}, which server.js does not route`
    );
    continue;
  }
  const target = path.join(ROOT, ref.split('?')[0]);
  check(fs.existsSync(target), `index.html references a missing file: ${ref}`);
}

// Elements the script builds itself (for example #global-toast) are not in the HTML.
const runtimeIds = new Set([...js.matchAll(/\.id\s*=\s*'([^']+)'/g)].map(m => m[1]));
const ids = new Set(
  [...js.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]).filter(id => !runtimeIds.has(id))
);
for (const id of ids) {
  check(html.includes(`id="${id}"`), `app.js reads #${id}, which index.html does not define`);
}
check(ids.size > 20, 'app.js barely touches the DOM; did the split lose the script?');

const handlers = new Set(
  [...html.matchAll(/\son[a-z]+="([^"]*)"/g)]
    .flatMap(m => [...m[1].matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].map(x => x[1]))
    .filter(name => !['if', 'for', 'while', 'typeof', 'getElementById', 'stopPropagation', 'click', 'event', 'this'].includes(name))
);
for (const name of handlers) {
  check(new RegExp(`function\\s+${name}\\s*\\(`).test(js), `inline handler ${name}() has no matching function`);
}

const counts = tag => ({
  open: (html.match(new RegExp(`<${tag}\\b`, 'g')) || []).length,
  close: (html.match(new RegExp(`</${tag}>`, 'g')) || []).length,
});
for (const tag of ['div', 'button', 'section', 'form']) {
  const { open, close } = counts(tag);
  check(open === close, `<${tag}> tags are unbalanced (${open} open vs ${close} close)`);
}

if (problems.length) {
  for (const problem of problems) console.log('FAIL:', problem);
  process.exit(1);
}

console.log(`OK: index.html ${html.length} bytes, style.css ${css.length} bytes, app.js ${js.length} bytes`);
console.log(`OK: ${new Set(localRefs).size} local references, ${ids.size} element ids and ${handlers.size} inline handlers all resolve`);
