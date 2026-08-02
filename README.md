# Social Media Helper

A working social growth exchange (SMM panel): user accounts, a wallet
balance (in ₹), a live catalog of **185 real services** across Instagram,
YouTube, Facebook, Telegram, TikTok, X/Twitter and WhatsApp, order
placement, order history, an admin panel, and three promotional features:
a **referral program**, **top-up bonus tiers**, and **coupon codes**.

The service catalog in `db/services-catalog.json` was parsed directly
from a real supplier's price list — the names, INR pricing, min/max
order sizes, and speed tiers are the actual ones provided. See "What's
real vs. what's a stub" below for what that does and doesn't mean.

It's a real, working full-stack app — not just a static mockup. It has
**zero external npm dependencies**: it runs on Node's built-in `http`
server, the built-in `node:sqlite` database, and the built-in `crypto`
module for password hashing and sessions. That means no `npm install`
step and nothing to break due to dependency drift.

Requires **Node.js 22.5 or newer** (for `node:sqlite`).

## Run it locally

```bash
node server.js
```

Then open `http://localhost:3000`.

On first boot it automatically:
- creates `data/app.sqlite` and the database tables
- seeds the service catalog (23 listings across 7 platforms)
- creates a default admin account — **change this immediately**:
  - email: `admin@example.com`
  - password: `ChangeMe123!`

To use different admin credentials, copy `.env.example` to `.env` and set
`ADMIN_EMAIL` / `ADMIN_PASSWORD` **before the first run** (the admin
account is only auto-created once).

## Project structure

```
server.js        — HTTP server + all API routes
db.js             — database schema (runs on every boot, safe to re-run)
db/seed.js        — seeds services + default admin (skips if already seeded)
auth.js           — password hashing + session token signing
public/           — all frontend pages (plain HTML/CSS/JS, no build step)
  index.html       — landing page + live exchange floor
  register.html    — sign up
  login.html       — log in
  dashboard.html   — wallet, place orders, order history
  admin.html       — manage all orders + credit user balances
  styles.css       — shared styles
  app.js           — shared client-side helpers (fetch wrapper, nav)
data/              — SQLite database file lives here (created automatically)
```

## What's real vs. what's a stub

This app is fully functional for accounts, balances, and order tracking.
Two things are intentionally left as integration points rather than
built out, because they need decisions only you can make:

**1. Payments.** `POST /api/wallet/topup` currently credits the user's
balance directly — that's a demo stand-in so you can test the whole flow
without a payment account. Before taking real money, replace it with a
real processor (e.g. Stripe Checkout or Payment Intents), and only credit
the balance after a verified payment webhook, not on the client's say-so.
The stub is marked with a `NOTE:` comment in `server.js` where to make
this change.

**2. Delivery / fulfillment.** Placing an order stores it in the database
with `status = 'pending'` and deducts the balance — that part is real.
What actually delivers followers/views/likes to a customer's account is
not included, because that requires connecting to an upstream provider
and is a business decision (which provider, at what markup, what their
API looks like) rather than something to hardcode. In the real SMM panel
industry, panels normally resell from a wholesale supplier via that
supplier's API. The integration point is marked with a `NOTE:` comment
right after the order is created in `server.js`. Until you wire that up,
use the admin panel to manually move orders through
pending → processing → completed as you fulfill them by hand.

**A note on platform terms of service:** services like these usually sell
engagement that most platforms' terms of service prohibit buying. That's
a business/legal decision for you to weigh, not something this code
enforces either way — just flagging it so it's not a surprise later.

## The three "additional offers" features

**Referral program.** Every user gets a unique referral code (shown on
their dashboard, with a one-click copy link). When someone signs up using
that code, they get ₹20 credited immediately and the referrer gets ₹50.
Edit `SIGNUP_BONUS` and `REFERRER_BONUS` near the top of `server.js` to
change the amounts.

**Top-up bonus tiers.** Bigger top-ups earn a bonus on top, automatically
— applied when an admin approves a fund request. Edit the `TOPUP_TIERS`
array in `server.js` to change the thresholds and percentages.

**Coupon codes.** Two starter coupons are seeded: `WELCOME10` (10% off,
unlimited uses) and `FLAT50` (₹50 off, capped at 200 uses). Users apply
a code at checkout on the dashboard; admins create, view, and
enable/disable codes from the admin panel's Coupons section.

## Real payment link + manual approval flow

The wallet no longer credits itself instantly. Instead:

1. The user clicks **Pay now** on their dashboard, which opens your real
   Razorpay payment link (`https://rzp.io/rzp/SOCIALMEDIAHELPER` by
   default — change it any time from the admin Site Settings panel) in a
   new tab.
2. After paying, they come back and click **I've paid — submit for
   review**, entering the amount. This creates a `fund_request` row with
   status `pending` — no balance is credited yet.
3. An admin opens the admin panel's **Pending payment requests** table,
   checks their actual Razorpay dashboard for a matching payment, and
   clicks **Approve** (or **Reject**). Approving credits the wallet,
   including any applicable top-up bonus tier.

This exists because a payment *link* (as opposed to embedded Checkout or
Payment Intents with a webhook) doesn't tell your server anything on its
own — there's no signal back to the app when someone pays. The manual
review step is what stands in for that signal. If you want this to be
fully automatic, the real fix is to integrate Razorpay's Orders API +
webhook (signature-verified) so a successful payment credits the wallet
without a human clicking Approve — that's a genuine backend integration
task, not a config change, and the current flow is a safe placeholder
until you build it.

## Gamification: levels

Every user has a level (Bronze → Silver → Gold → Platinum → Diamond)
based on their lifetime ₹ spent on orders. It shows as a badge in the nav
and a progress bar on the dashboard, and:
- placing an order fires a confetti burst
- leveling up shows a toast

Thresholds live in the `LEVELS` array in `server.js`. This is cosmetic —
no discounts or perks are attached to a level by default. If you want
levels to actually unlock something (a coupon, a lower minimum order,
priority support), that logic goes wherever that perk is checked (e.g.
gate a coupon's use on `req.user.level.name`).

## Site customization (admin panel)

The admin panel's **Site settings** section lets you change, live, across
every page, without touching code:
- Site name (nav brand text everywhere)
- Tagline
- Accent color (the app's one green accent — pick anything)
- Support contact string
- The Razorpay payment link
- The announcement banner text, and whether it's shown at all

These are stored in the `site_settings` table and served publicly via
`GET /api/settings`; every page calls `applySiteSettings()` from
`app.js` on load to apply them.

## User-submitted account links

Users can add their own social profile/channel links from their
dashboard (separate from the link they enter per-order) — useful so
support has a stable reference to "this user's Instagram" without
digging through order history. Admins see every submitted link, with the
owning user's email, in the admin panel's **User-submitted account
links** table.

## Currency

Everything is priced and stored in Indian Rupees (₹) to match the real
supplier catalog. If you need a different currency, the conversion touches
three places: the `fmtMoney()` helper in `public/app.js`, the hardcoded ₹
symbols scattered through the HTML pages, and the top-up bounds check in
`server.js`'s `handleTopUp`.

## Deploying it

Because there are no dependencies to install, deployment is just "run
`node server.js` somewhere with Node 22.5+ and a persistent disk for the
SQLite file." A few good options:

### Option A — Railway (easiest, has a free trial)

1. Push this folder to a GitHub repo.
2. Go to [railway.app](https://railway.app) → New Project → Deploy from
   GitHub repo → pick your repo.
3. Railway auto-detects Node and runs `npm start` (which runs
   `node server.js`).
4. Add a **Volume** in the service settings and mount it at `/app/data`
   so your SQLite database survives redeploys.
5. In the Variables tab, set `SESSION_SECRET`, `ADMIN_EMAIL`,
   `ADMIN_PASSWORD`, and `NODE_ENV=production`.
6. Railway gives you a public URL automatically.

### Option B — Render

1. Push this folder to a GitHub repo.
2. Go to [render.com](https://render.com) → New → Web Service → connect
   your repo.
3. Build command: leave blank (nothing to build). Start command:
   `node server.js`.
4. Add a **Disk** (Render's persistent storage) mounted at `/opt/render/project/src/data`
   so the database isn't wiped on redeploy.
5. Add environment variables as in Option A.
6. Set the Node version to 22 or newer under Environment → Node Version.

### Option C — A basic VPS (DigitalOcean, Hetzner, EC2, etc.)

1. SSH in, install Node 22+:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
   sudo apt-get install -y nodejs
   ```
2. Copy this project to the server (`git clone` or `scp`).
3. Copy `.env.example` to `.env` and fill in real values.
4. Run it persistently with a process manager:
   ```bash
   sudo npm install -g pm2
   pm2 start server.js --name social-media-helper
   pm2 save
   pm2 startup   # follow the printed instructions so it survives reboots
   ```
5. Put Nginx in front of it as a reverse proxy and get a free TLS cert:
   ```nginx
   server {
     listen 80;
     server_name yourdomain.com;
     location / {
       proxy_pass http://localhost:3000;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
     }
   }
   ```
   Then run `sudo certbot --nginx` to enable HTTPS.

### Before going live, change these

- [ ] Set a real `SESSION_SECRET` (32+ random bytes — see `.env.example`
      for the command to generate one)
- [ ] Change the default admin password (or set `ADMIN_EMAIL` /
      `ADMIN_PASSWORD` before first boot)
- [ ] Set `NODE_ENV=production` so session cookies get the `Secure` flag
      (requires HTTPS, which every option above gives you)
- [ ] Make sure your host's disk for `data/app.sqlite` is actually
      persistent — several platforms wipe local disk on every deploy
      unless you explicitly attach a volume
- [ ] Replace the wallet top-up stub with a real payment processor
- [ ] Decide on and wire up your fulfillment/delivery integration

## Notes on the database

SQLite is a single file (`data/app.sqlite`) — great for getting started,
fine for low-to-moderate traffic. If you outgrow it, the queries in
`server.js` are plain SQL and would need only moderate rework to point at
Postgres/MySQL instead (swap `node:sqlite` for a client library and
adjust the few SQLite-specific bits like `datetime('now')`).
