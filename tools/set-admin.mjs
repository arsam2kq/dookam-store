// Shows or sets the admin phone number and password used by server.js.
// Usage:
//   node tools/set-admin.mjs                        -> show the current phone + password
//   node tools/set-admin.mjs 0912xxxxxxx            -> change only the phone
//   node tools/set-admin.mjs 0912xxxxxxx new-pass   -> change both
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const phoneFile = path.join(DATA_DIR, 'admin-phone.txt');
const passFile = path.join(DATA_DIR, 'admin-password.json');
const legacyPassFile = path.join(DATA_DIR, 'admin-password.txt');
const DEFAULT_PHONE = '09122722912';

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

const readFile = file => {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; }
};

const args = process.argv.slice(2).map(part => part.trim()).filter(Boolean);
const [phoneArg, ...passParts] = args;
const passArg = passParts.join(' ').trim();

fs.mkdirSync(DATA_DIR, { recursive: true });

if (!phoneArg) {
  console.log(`Admin phone:    ${readFile(phoneFile) || DEFAULT_PHONE}`);
  const hashed = (() => { try { return !!JSON.parse(readFile(passFile)).hash; } catch { return false; } })();
  console.log(`Admin password: ${hashed ? '(stored as a hash in admin-password.json)' : '(not created yet - the server makes one on first run)'}`);
  console.log('');
  console.log('Change phone:  node tools/set-admin.mjs 0912xxxxxxx');
  console.log('Change both:   node tools/set-admin.mjs 0912xxxxxxx "new-password"');
  process.exit(0);
}

const phone = normalizePhone(phoneArg);
if (!/^0\d{9,10}$/.test(phone)) {
  console.error(`Phone must look like 09xxxxxxxxx (got "${phoneArg}").`);
  process.exit(1);
}
fs.writeFileSync(phoneFile, `${phone}\n`);
console.log(`Admin phone updated: ${phone}`);

if (passArg) {
  if (passArg.length < 4) {
    console.error('Password is too short; use at least 4 characters.');
    process.exit(1);
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(passArg, salt, 64).toString('hex');
  const tmp = `${passFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ salt, hash, updatedAt: new Date().toISOString() }, null, 2) + '\n');
  fs.renameSync(tmp, passFile);
  try { fs.rmSync(legacyPassFile, { force: true }); } catch {}
  console.log('Admin password updated (stored as a hash).');
}

console.log(`Saved in ${DATA_DIR}`);
console.log('Restart the server for the change to take effect.');
