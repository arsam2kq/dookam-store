// Splits the single-file page (ht.ml.html) into index.html + assets/css/style.css + assets/js/app.js.
// Run with: node tools/split-page.js
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'ht.ml.html');
const src = fs.readFileSync(SOURCE, 'utf8');

const styleOpen = src.indexOf('<style>');
const styleClose = src.indexOf('</style>', styleOpen);
const scriptOpen = src.indexOf('<script>');
const scriptClose = src.indexOf('</script>', scriptOpen);

if (styleOpen < 0 || styleClose < 0) throw new Error('<style> block not found');
if (scriptOpen < 0 || scriptClose < 0) throw new Error('<script> block not found');
if (src.includes('<script src')) throw new Error('page already references an external script');

const css = src.slice(styleOpen + '<style>'.length, styleClose).replace(/^\n/, '').replace(/\s*$/, '\n');
const js = src.slice(scriptOpen + '<script>'.length, scriptClose).replace(/^\n/, '').replace(/\s*$/, '\n');

const head = src.slice(0, styleOpen);
const body = src.slice(styleClose + '</style>'.length, scriptOpen);
const tail = src.slice(scriptClose + '</script>'.length);

const html = head + '<link rel="stylesheet" href="assets/css/style.css">\n' + body + '<script src="assets/js/app.js"></script>' + tail;

const cssFile = path.join(ROOT, 'assets', 'css', 'style.css');
const jsFile = path.join(ROOT, 'assets', 'js', 'app.js');
fs.mkdirSync(path.dirname(cssFile), { recursive: true });
fs.mkdirSync(path.dirname(jsFile), { recursive: true });

fs.writeFileSync(cssFile, `/* Dookam storefront styles. Split from ht.ml.html. */\n${css}`);
fs.writeFileSync(jsFile, `/* Dookam storefront scripts. Split from ht.ml.html. */\n${js}`);
fs.writeFileSync(path.join(ROOT, 'index.html'), html);

console.log(`index.html        ${html.length} bytes`);
console.log(`assets/css/style.css ${css.length} bytes`);
console.log(`assets/js/app.js     ${js.length} bytes`);
