# Dookam backend

Requires Node.js 18 or newer; no npm packages are needed.

Double-click `start.bat` to run the store on `http://localhost:3000` (it opens the browser too).

In PowerShell, set an admin password and start the server:

```powershell
$env:ADMIN_PASSWORD = 'choose-a-long-unique-password'
node server.js
```

Without `ADMIN_PASSWORD`, a random one is generated on first run and saved in `data/admin-password.txt`.

The admin also has a phone number, read from `ADMIN_PHONE` or `data/admin-phone.txt` (default `09122722912`). With it, the admin can log in to the panel from the normal customer login form by entering the admin phone and password. Show or change both with `node tools/set-admin.mjs`.

Open `http://localhost:3000`. Store data lives in `data/dookam.db`, a real SQLite database created with the engine built into Node (`node:sqlite`, Node 22.5+). No npm package is involved and the file is excluded from Git. If `data/store.json` already exists it is imported into the database once on first start and left untouched; on Node builds without `node:sqlite` the server transparently keeps using `store.json`.

All product images, the logo and the Vazirmatn font are local: `assets/img`, `tobacco-logo.png`, `assets/fonts`. The page needs no internet to render.

API:

- `GET /api/health` — server status.
- `GET /api/products` — product list.
- `PUT /api/products` — replace products; requires admin session and `{ "products": [...] }`.
- `POST /api/admin/login` — `{ "password": "..." }`; sets an HttpOnly session cookie. An optional `"phone"` is accepted and, when present, must match the admin phone number.
- `POST /api/admin/logout` — ends the current session.
- `GET /api/admin/session` — whether the current browser is signed in as admin.
- `GET /api/admin/info` — storage backend, database file name, Node version and record counts; requires admin session.
- `GET /api/admin/users` — registered customers with join date, last login, order count and total spend; requires admin session.
- `DELETE /api/admin/users/:id` — delete a customer account (their orders stay, but lose the customer link); requires admin session.
- `POST /api/orders` — create a pending order from `{ "customerName": "...", "phone": "...", "items": [{ "productId": "...", "quantity": 1 }] }`. Name and phone may be omitted when a customer is signed in.
- `GET /api/admin/orders` — list orders; requires admin session.
- `POST /api/admin/orders` — record an order by hand; requires admin session.
- `PATCH /api/admin/orders/:id` — `{ "status": "confirmed" }`; requires admin session.
- `DELETE /api/admin/orders/:id` — requires admin session.

Customer accounts (`dookam_user` cookie, separate from the admin cookie):

- `POST /api/auth/register` — `{ "name": "...", "phone": "09...", "password": "..." }`.
- `POST /api/auth/login` — `{ "phone": "...", "password": "..." }`. When the phone and password are the admin's, the admin `dookam_session` cookie is set and the reply is `{ "ok": true, "admin": true }` instead of a customer; this lets the admin sign in to the panel from the normal login form.
- `POST /api/auth/logout` — ends the customer session.
- `GET /api/auth/session` — `{ "user": {...} | null }`.
- `GET /api/auth/orders` — the signed-in customer's own orders.

Passwords are stored as `scrypt` hashes with a random salt. Phone numbers accept
Latin, Persian or Arabic digits and `+98` / `0098` prefixes; they are stored in
the local `09xxxxxxxxx` form. Login attempts are rate limited per IP, separately
for admins and customers.

Products, orders and customer accounts are mirrored in SQLite tables
(`products`, `orders`, `users`, `meta`) inside `data/dookam.db`, so a restart or
a crash never loses a signed-up account.

The page loads its product catalog from `GET /api/products` and every admin change (add, edit, delete, restore) is saved with `PUT /api/products`, so all visitors see the same catalog. Without the server (opening `ht.ml.html` directly with `file://`) the page still browses, filters, themes and keeps a cart, but orders and the admin panel are disabled.
