# Dookam backend

Requires Node.js 18 or newer; no npm packages are needed.

Double-click `start.bat` to run the store on `http://localhost:3000` (it opens the browser too).

In PowerShell, set an admin password and start the server:

```powershell
$env:ADMIN_PASSWORD = 'choose-a-long-unique-password'
node server.js
```

Without `ADMIN_PASSWORD`, a random one is generated on first run and saved in `data/admin-password.txt`.

Open `http://localhost:3000`. Store data is created in `data/store.json` and is excluded from Git.

All product images, the logo and the Vazirmatn font are local: `assets/img`, `tobacco-logo.png`, `assets/fonts`. The page needs no internet to render.

API:

- `GET /api/health` — server status.
- `GET /api/products` — product list.
- `PUT /api/products` — replace products; requires admin session and `{ "products": [...] }`.
- `POST /api/admin/login` — `{ "password": "..." }`; sets an HttpOnly session cookie.
- `POST /api/admin/logout` — ends the current session.
- `POST /api/orders` — create a pending order from `{ "customerName": "...", "phone": "...", "items": [{ "productId": "...", "quantity": 1 }] }`.
- `GET /api/admin/orders` — list orders; requires admin session.

The page loads its product catalog from `GET /api/products` and every admin change (add, edit, delete, restore) is saved with `PUT /api/products`, so all visitors see the same catalog. Without the server (opening `ht.ml.html` directly with `file://`) the page still browses, filters, themes and keeps a cart, but orders and the admin panel are disabled.
