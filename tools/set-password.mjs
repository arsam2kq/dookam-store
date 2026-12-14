// Sets the admin password used by server.js.
// Usage: node tools/set-password.mjs "my-new-password"
// The password is stored as a scrypt hash in data/admin-password.json; the plain
// text is never written to disk.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const file = path.join(DATA_DIR, 'admin-password.json');
const legacyFile = path.join(DATA_DIR, 'admin-password.txt');
const given = process.argv.slice(2).join(' ').trim();

fs.mkdirSync(DATA_DIR, { recursive: true });

if (!given) {
  let hashed = false;
  try { hashed = !!JSON.parse(fs.readFileSync(file, 'utf8')).hash; } catch {}
  if (hashed) {
    console.log('An admin password hash exists in data/admin-password.json.');
    console.log('The password itself cannot be read back; set a new one if you forgot it.');
  } else if (fs.existsSync(legacyFile)) {
    console.log('A legacy plain-text password still exists; the next server start will hash it.');
  } else {
    console.log('No password file yet. The server will create one on first start.');
  }
  console.log('');
  console.log('To change it:  node tools/set-password.mjs "your-new-password"');
  process.exit(0);
}

if (given.length < 4) {
  console.error('Password is too short; use at least 4 characters.');
  process.exit(1);
}

if (given.length < 8) {
  console.warn('Note: a longer password is safer.');
}

const salt = crypto.randomBytes(16).toString('hex');
const hash = crypto.scryptSync(given, salt, 64).toString('hex');
const tmp = `${file}.tmp`;
fs.writeFileSync(tmp, JSON.stringify({ salt, hash, updatedAt: new Date().toISOString() }, null, 2) + '\n');
fs.renameSync(tmp, file);
try { fs.rmSync(legacyFile, { force: true }); } catch {}

console.log('Admin password updated (stored as a hash).');
console.log(`Saved in ${file}`);
console.log('Restart the server for the change to take effect.');
