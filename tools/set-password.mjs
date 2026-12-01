// Sets the admin password used by server.js.
// Usage: node tools/set-password.mjs "my-new-password"
// Without an argument it prints the password that is currently active.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const file = path.join(DATA_DIR, 'admin-password.txt');
const given = process.argv.slice(2).join(' ').trim();

fs.mkdirSync(DATA_DIR, { recursive: true });

if (!given) {
  let current = '';
  try { current = fs.readFileSync(file, 'utf8').trim(); } catch {}
  if (current) {
    console.log(`Admin password right now: ${current}`);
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

fs.writeFileSync(file, `${given}\n`);
console.log(`Admin password updated: ${given}`);
console.log(`Saved in ${file}`);
console.log('Restart the server for the change to take effect.');
