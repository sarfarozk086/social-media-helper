// server.js — the whole app: static file server + JSON API.
// Deliberately zero external dependencies (uses Node's built-in http,
// node:sqlite, and crypto) so `npm install` is not required to run it.
const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

// Tiny built-in .env loader (no dependency needed). Silently does nothing
// if .env doesn't exist — fine for hosts that set env vars in a dashboard.
(function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = val;
  }
})();

const db = require('./db');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./auth');

// Run seed on first boot (safe to call repeatedly — it skips if already seeded)
require('./db/seed');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJSON(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    const val = decodeURIComponent(pair.slice(idx + 1).trim());
    out[key] = val;
  });
  return out;
}

function readJSONBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > 1e6) req.destroy(); // 1MB safety cap
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const payload = verifyToken(cookies.session);
  if (!payload) return null;
  const user = db.prepare('SELECT id, email, balance, is_admin, referral_code FROM users WHERE id = ?').get(payload.uid);
  return user || null;
}

function randomReferralCode() {
  return require('crypto').randomBytes(4).toString('hex').toUpperCase();
}

const SIGNUP_BONUS = 20;    // credited to a new user who signs up with a referral code
const REFERRER_BONUS = 50;  // credited to the referrer once their invitee signs up

// Top-up bonus tiers — bigger top-ups get a percentage bonus on top.
// Edit this table to change the promotion.
const TOPUP_TIERS = [
  { min: 5000, bonusPct: 10 },
  { min: 2000, bonusPct: 7 },
  { min: 1000, bonusPct: 5 },
  { min: 500, bonusPct: 2 },
];
function topupBonusFor(amount) {
  const tier = TOPUP_TIERS.find(t => amount >= t.min);
  if (!tier) return 0;
  return Math.round(amount * (tier.bonusPct / 100) * 100) / 100;
}

// Gamification levels, based on lifetime ₹ spent on completed+pending orders.
// Edit this table to change thresholds or names.
const LEVELS = [
  { name: 'Bronze', min: 0 },
  { name: 'Silver', min: 500 },
  { name: 'Gold', min: 2000 },
  { name: 'Platinum', min: 5000 },
  { name: 'Diamond', min: 10000 },
];
function levelFor(totalSpent) {
  let current = LEVELS[0];
  for (const lvl of LEVELS) if (totalSpent >= lvl.min) current = lvl;
  const idx = LEVELS.indexOf(current);
  const next = LEVELS[idx + 1] || null;
  const progress = next ? Math.min(100, Math.round(((totalSpent - current.min) / (next.min - current.min)) * 100)) : 100;
  return { name: current.name, min: current.min, next: next ? next.name : null, nextAt: next ? next.min : null, progress, totalSpent };
}

const DEFAULT_SETTINGS = {
  site_name: 'Social Media Helper',
  tagline: 'Real growth, delivered on schedule.',
  accent_color: '#3ECF8E',
  announcement_enabled: '1',
  announcement_text: '🎉 Use code WELCOME10 for 10% off your first order · Refer a friend for ₹50',
  support_contact: 'support@socialmediahelper.example',
  payment_link: 'https://rzp.io/rzp/SOCIALMEDIAHELPER',
};
function getSettings() {
  const rows = db.prepare('SELECT key, value FROM site_settings').all();
  const settings = { ...DEFAULT_SETTINGS };
  for (const row of rows) settings[row.key] = row.value;
  return settings;
}

function setSessionCookie(res, userId) {
  const token = signToken({ uid: userId, iat: Date.now() });
  const isProd = process.env.NODE_ENV === 'production';
  res.setHeader('Set-Cookie',
    `session=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${60 * 60 * 24 * 7}; SameSite=Lax${isProd ? '; Secure' : ''}`
  );
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax');
}

// ---------------- API handlers ----------------

async function handleRegister(req, res) {
  const body = await readJSONBody(req);
  const email = (body.email || '').trim().toLowerCase();
  const password = body.password || '';
  const refCode = (body.referral_code || '').trim().toUpperCase();
  if (!email || !email.includes('@') || password.length < 8) {
    return sendJSON(res, 400, { error: 'Enter a valid email and a password of at least 8 characters.' });
  }
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return sendJSON(res, 409, { error: 'An account with that email already exists.' });

  let referrer = null;
  if (refCode) {
    referrer = db.prepare('SELECT id FROM users WHERE referral_code = ?').get(refCode);
    if (!referrer) return sendJSON(res, 400, { error: 'That referral code was not recognized.' });
  }

  const { hash, salt } = hashPassword(password);
  let myCode;
  do { myCode = randomReferralCode(); }
  while (db.prepare('SELECT id FROM users WHERE referral_code = ?').get(myCode));

  const startingBalance = referrer ? SIGNUP_BONUS : 0;
  const info = db.prepare(`
    INSERT INTO users (email, password_hash, salt, balance, referral_code, referred_by)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(email, hash, salt, startingBalance, myCode, referrer ? referrer.id : null);

  if (referrer) {
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(REFERRER_BONUS, referrer.id);
  }

  setSessionCookie(res, Number(info.lastInsertRowid));
  sendJSON(res, 201, {
    id: Number(info.lastInsertRowid), email, balance: startingBalance, is_admin: 0, referral_code: myCode,
    signup_bonus_applied: !!referrer,
  });
}

async function handleLogin(req, res) {
  const body = await readJSONBody(req);
  const email = (body.email || '').trim().toLowerCase();
  const password = body.password || '';
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !verifyPassword(password, user.password_hash, user.salt)) {
    return sendJSON(res, 401, { error: 'Incorrect email or password.' });
  }
  setSessionCookie(res, user.id);
  sendJSON(res, 200, { id: user.id, email: user.email, balance: user.balance, is_admin: user.is_admin, referral_code: user.referral_code });
}

function handleLogout(req, res) {
  clearSessionCookie(res);
  sendJSON(res, 200, { ok: true });
}

function handleMe(req, res) {
  const user = getSessionUser(req);
  if (!user) return sendJSON(res, 200, { user: null });
  const spentRow = db.prepare("SELECT COALESCE(SUM(total_price),0) AS total FROM orders WHERE user_id = ? AND status != 'canceled'").get(user.id);
  const level = levelFor(spentRow.total);
  sendJSON(res, 200, { user: { ...user, level } });
}

function handleServices(req, res) {
  const rows = db.prepare('SELECT * FROM services ORDER BY platform, price_per_1000').all();
  sendJSON(res, 200, { services: rows });
}

async function handleCreateOrder(req, res) {
  const user = getSessionUser(req);
  if (!user) return sendJSON(res, 401, { error: 'Sign in to place an order.' });

  const body = await readJSONBody(req);
  const serviceId = Number(body.service_id);
  const quantity = Number(body.quantity);
  const link = (body.link || '').trim();
  const couponCode = (body.coupon_code || '').trim().toUpperCase();

  const service = db.prepare('SELECT * FROM services WHERE id = ?').get(serviceId);
  if (!service) return sendJSON(res, 404, { error: 'That listing no longer exists.' });
  if (!link) return sendJSON(res, 400, { error: 'Add a profile or post link.' });
  if (!Number.isInteger(quantity) || quantity < service.min_qty || quantity > service.max_qty) {
    return sendJSON(res, 400, { error: `Quantity must be between ${service.min_qty} and ${service.max_qty}.` });
  }

  const subtotal = Math.round((service.price_per_1000 / 1000) * quantity * 100) / 100;

  let discount = 0;
  let coupon = null;
  if (couponCode) {
    coupon = db.prepare('SELECT * FROM coupons WHERE code = ? AND active = 1').get(couponCode);
    if (!coupon) return sendJSON(res, 400, { error: 'That coupon code is invalid or no longer active.' });
    if (coupon.max_uses !== null && coupon.used_count >= coupon.max_uses) {
      return sendJSON(res, 400, { error: 'That coupon has reached its usage limit.' });
    }
    discount = coupon.type === 'percent'
      ? Math.round(subtotal * (coupon.value / 100) * 100) / 100
      : Math.min(coupon.value, subtotal);
  }

  const total = Math.round((subtotal - discount) * 100) / 100;
  if (total > user.balance) {
    return sendJSON(res, 402, { error: 'Insufficient balance. Add funds before placing this order.' });
  }

  db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(total, user.id);
  const info = db.prepare(`
    INSERT INTO orders (user_id, service_id, link, quantity, total_price, discount_amount, coupon_code, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')
  `).run(user.id, service.id, link, quantity, total, discount, coupon ? coupon.code : null);

  if (coupon) {
    db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE id = ?').run(coupon.id);
  }

  // NOTE: this is where a real panel would call out to an upstream
  // fulfillment/supplier API to actually start delivery. That integration
  // is intentionally left as a stub — see README "Connecting real delivery".

  sendJSON(res, 201, { id: Number(info.lastInsertRowid), subtotal, discount, total_price: total, status: 'pending' });
}

async function handleCouponCheck(req, res) {
  const body = await readJSONBody(req);
  const code = (body.code || '').trim().toUpperCase();
  const coupon = db.prepare('SELECT * FROM coupons WHERE code = ? AND active = 1').get(code);
  if (!coupon) return sendJSON(res, 404, { error: 'Invalid or inactive coupon.' });
  if (coupon.max_uses !== null && coupon.used_count >= coupon.max_uses) {
    return sendJSON(res, 400, { error: 'That coupon has reached its usage limit.' });
  }
  sendJSON(res, 200, { code: coupon.code, type: coupon.type, value: coupon.value });
}

function handleMyOrders(req, res) {
  const user = getSessionUser(req);
  if (!user) return sendJSON(res, 401, { error: 'Sign in to view your orders.' });
  const rows = db.prepare(`
    SELECT orders.*, services.name AS service_name, services.platform, services.sym, services.platform_sym, services.full_label
    FROM orders JOIN services ON services.id = orders.service_id
    WHERE orders.user_id = ?
    ORDER BY orders.created_at DESC
  `).all(user.id);
  sendJSON(res, 200, { orders: rows });
}

function handleTopupTiers(req, res) {
  sendJSON(res, 200, { tiers: TOPUP_TIERS });
}

function handleSettings(req, res) {
  sendJSON(res, 200, { settings: getSettings() });
}

// ---- Fund requests (real payment link + manual admin approval) ----

async function handleCreateFundRequest(req, res) {
  const user = getSessionUser(req);
  if (!user) return sendJSON(res, 401, { error: 'Sign in to submit a payment for review.' });
  const body = await readJSONBody(req);
  const amount = Number(body.amount);
  const reference = (body.reference || '').trim().slice(0, 200);
  if (!(amount > 0) || amount > 200000) {
    return sendJSON(res, 400, { error: 'Enter an amount between ₹1 and ₹200,000.' });
  }
  const info = db.prepare(`
    INSERT INTO fund_requests (user_id, amount, reference, status) VALUES (?, ?, ?, 'pending')
  `).run(user.id, amount, reference || null);
  sendJSON(res, 201, { id: Number(info.lastInsertRowid), status: 'pending' });
}

function handleMyFundRequests(req, res) {
  const user = getSessionUser(req);
  if (!user) return sendJSON(res, 401, { error: 'Sign in to view your payment requests.' });
  const rows = db.prepare('SELECT * FROM fund_requests WHERE user_id = ? ORDER BY created_at DESC').all(user.id);
  sendJSON(res, 200, { requests: rows });
}

function handleAdminFundRequests(req, res) {
  if (!requireAdmin(req, res)) return;
  const rows = db.prepare(`
    SELECT fund_requests.*, users.email
    FROM fund_requests JOIN users ON users.id = fund_requests.user_id
    ORDER BY fund_requests.created_at DESC
  `).all();
  sendJSON(res, 200, { requests: rows });
}

async function handleAdminApproveFundRequest(req, res, id) {
  if (!requireAdmin(req, res)) return;
  const reqRow = db.prepare('SELECT * FROM fund_requests WHERE id = ?').get(id);
  if (!reqRow) return sendJSON(res, 404, { error: 'Request not found.' });
  if (reqRow.status !== 'pending') return sendJSON(res, 400, { error: 'This request has already been decided.' });
  const bonus = topupBonusFor(reqRow.amount);
  const credited = Math.round((reqRow.amount + bonus) * 100) / 100;
  db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(credited, reqRow.user_id);
  db.prepare(`UPDATE fund_requests SET status = 'approved', bonus = ?, decided_at = datetime('now') WHERE id = ?`).run(bonus, id);
  db.prepare('INSERT INTO topups (user_id, amount, bonus) VALUES (?, ?, ?)').run(reqRow.user_id, reqRow.amount, bonus);
  sendJSON(res, 200, { ok: true, credited, bonus });
}

async function handleAdminRejectFundRequest(req, res, id) {
  if (!requireAdmin(req, res)) return;
  const reqRow = db.prepare('SELECT * FROM fund_requests WHERE id = ?').get(id);
  if (!reqRow) return sendJSON(res, 404, { error: 'Request not found.' });
  if (reqRow.status !== 'pending') return sendJSON(res, 400, { error: 'This request has already been decided.' });
  db.prepare(`UPDATE fund_requests SET status = 'rejected', decided_at = datetime('now') WHERE id = ?`).run(id);
  sendJSON(res, 200, { ok: true });
}

// ---- User social account links ----

async function handleAddUserLink(req, res) {
  const user = getSessionUser(req);
  if (!user) return sendJSON(res, 401, { error: 'Sign in to add a link.' });
  const body = await readJSONBody(req);
  const platform = (body.platform || '').trim().slice(0, 40);
  const linkUrl = (body.url || '').trim().slice(0, 400);
  if (!platform || !linkUrl) return sendJSON(res, 400, { error: 'Enter a platform and a link.' });
  const info = db.prepare('INSERT INTO user_links (user_id, platform, url) VALUES (?, ?, ?)').run(user.id, platform, linkUrl);
  sendJSON(res, 201, { id: Number(info.lastInsertRowid), platform, url: linkUrl });
}

function handleMyLinks(req, res) {
  const user = getSessionUser(req);
  if (!user) return sendJSON(res, 401, { error: 'Sign in to view your links.' });
  const rows = db.prepare('SELECT * FROM user_links WHERE user_id = ? ORDER BY created_at DESC').all(user.id);
  sendJSON(res, 200, { links: rows });
}

function handleDeleteUserLink(req, res, id) {
  const user = getSessionUser(req);
  if (!user) return sendJSON(res, 401, { error: 'Sign in to remove a link.' });
  const link = db.prepare('SELECT * FROM user_links WHERE id = ?').get(id);
  if (!link || link.user_id !== user.id) return sendJSON(res, 404, { error: 'Link not found.' });
  db.prepare('DELETE FROM user_links WHERE id = ?').run(id);
  sendJSON(res, 200, { ok: true });
}

function handleAdminLinks(req, res) {
  if (!requireAdmin(req, res)) return;
  const rows = db.prepare(`
    SELECT user_links.*, users.email
    FROM user_links JOIN users ON users.id = user_links.user_id
    ORDER BY user_links.created_at DESC
  `).all();
  sendJSON(res, 200, { links: rows });
}

function requireAdmin(req, res) {
  const user = getSessionUser(req);
  if (!user || !user.is_admin) {
    sendJSON(res, 403, { error: 'Admin access required.' });
    return null;
  }
  return user;
}

function handleAdminOrders(req, res) {
  if (!requireAdmin(req, res)) return;
  const rows = db.prepare(`
    SELECT orders.*, users.email, services.name AS service_name, services.platform
    FROM orders
    JOIN users ON users.id = orders.user_id
    JOIN services ON services.id = orders.service_id
    ORDER BY orders.created_at DESC
  `).all();
  sendJSON(res, 200, { orders: rows });
}

async function handleAdminOrderStatus(req, res, orderId) {
  if (!requireAdmin(req, res)) return;
  const body = await readJSONBody(req);
  const status = body.status;
  const allowed = ['pending', 'processing', 'completed', 'partial', 'canceled'];
  if (!allowed.includes(status)) return sendJSON(res, 400, { error: 'Invalid status.' });
  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, orderId);
  sendJSON(res, 200, { ok: true });
}

function handleAdminUsers(req, res) {
  if (!requireAdmin(req, res)) return;
  const rows = db.prepare(`
    SELECT users.id, users.email, users.balance, users.is_admin, users.created_at,
      COALESCE((SELECT SUM(total_price) FROM orders WHERE orders.user_id = users.id AND orders.status != 'canceled'), 0) AS total_spent
    FROM users ORDER BY users.created_at DESC
  `).all();
  const withLevel = rows.map(u => ({ ...u, level: levelFor(u.total_spent) }));
  sendJSON(res, 200, { users: withLevel });
}

async function handleAdminCredit(req, res, userId) {
  if (!requireAdmin(req, res)) return;
  const body = await readJSONBody(req);
  const amount = Number(body.amount);
  if (!amount) return sendJSON(res, 400, { error: 'Enter a nonzero amount.' });
  db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, userId);
  sendJSON(res, 200, { ok: true });
}

function handleAdminCoupons(req, res) {
  if (!requireAdmin(req, res)) return;
  const rows = db.prepare('SELECT * FROM coupons ORDER BY created_at DESC').all();
  sendJSON(res, 200, { coupons: rows });
}

async function handleAdminCreateCoupon(req, res) {
  if (!requireAdmin(req, res)) return;
  const body = await readJSONBody(req);
  const code = (body.code || '').trim().toUpperCase();
  const type = body.type === 'flat' ? 'flat' : 'percent';
  const value = Number(body.value);
  const maxUses = body.max_uses ? Number(body.max_uses) : null;
  if (!code || !(value > 0)) return sendJSON(res, 400, { error: 'Enter a code and a positive value.' });
  const existing = db.prepare('SELECT id FROM coupons WHERE code = ?').get(code);
  if (existing) return sendJSON(res, 409, { error: 'A coupon with that code already exists.' });
  db.prepare('INSERT INTO coupons (code, type, value, max_uses) VALUES (?, ?, ?, ?)').run(code, type, value, maxUses);
  sendJSON(res, 201, { ok: true });
}

async function handleAdminToggleCoupon(req, res, couponId) {
  if (!requireAdmin(req, res)) return;
  const coupon = db.prepare('SELECT * FROM coupons WHERE id = ?').get(couponId);
  if (!coupon) return sendJSON(res, 404, { error: 'Coupon not found.' });
  db.prepare('UPDATE coupons SET active = ? WHERE id = ?').run(coupon.active ? 0 : 1, couponId);
  sendJSON(res, 200, { ok: true });
}

function handleAdminGetSettings(req, res) {
  if (!requireAdmin(req, res)) return;
  sendJSON(res, 200, { settings: getSettings() });
}

async function handleAdminUpdateSettings(req, res) {
  if (!requireAdmin(req, res)) return;
  const body = await readJSONBody(req);
  const allowedKeys = Object.keys(DEFAULT_SETTINGS);
  const upsert = db.prepare(`
    INSERT INTO site_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      upsert.run(key, String(body[key]));
    }
  }
  sendJSON(res, 200, { settings: getSettings() });
}

// ---------------- Static file serving ----------------

function serveStatic(req, res, pathname) {
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.join(PUBLIC_DIR, path.normalize(filePath).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        // SPA-style fallback for clean routes like /dashboard
        fs.readFile(path.join(PUBLIC_DIR, pathname.replace(/\/$/, '') + '.html'), (err2, content2) => {
          if (err2) { res.writeHead(404); return res.end('Not found'); }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(content2);
        });
        return;
      }
      res.writeHead(500); return res.end('Server error');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

// ---------------- Router ----------------

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;

  try {
    if (pathname === '/api/register' && req.method === 'POST') return await handleRegister(req, res);
    if (pathname === '/api/login' && req.method === 'POST') return await handleLogin(req, res);
    if (pathname === '/api/logout' && req.method === 'POST') return handleLogout(req, res);
    if (pathname === '/api/me' && req.method === 'GET') return handleMe(req, res);
    if (pathname === '/api/services' && req.method === 'GET') return handleServices(req, res);
    if (pathname === '/api/orders' && req.method === 'POST') return await handleCreateOrder(req, res);
    if (pathname === '/api/orders' && req.method === 'GET') return handleMyOrders(req, res);
    if (pathname === '/api/wallet/topup-tiers' && req.method === 'GET') return handleTopupTiers(req, res);
    if (pathname === '/api/coupons/check' && req.method === 'POST') return await handleCouponCheck(req, res);
    if (pathname === '/api/settings' && req.method === 'GET') return handleSettings(req, res);

    if (pathname === '/api/fund-requests' && req.method === 'POST') return await handleCreateFundRequest(req, res);
    if (pathname === '/api/fund-requests' && req.method === 'GET') return handleMyFundRequests(req, res);

    if (pathname === '/api/me/links' && req.method === 'POST') return await handleAddUserLink(req, res);
    if (pathname === '/api/me/links' && req.method === 'GET') return handleMyLinks(req, res);
    const myLinkDeleteMatch = pathname.match(/^\/api\/me\/links\/(\d+)$/);
    if (myLinkDeleteMatch && req.method === 'DELETE') return handleDeleteUserLink(req, res, Number(myLinkDeleteMatch[1]));

    if (pathname === '/api/admin/orders' && req.method === 'GET') return handleAdminOrders(req, res);
    if (pathname === '/api/admin/users' && req.method === 'GET') return handleAdminUsers(req, res);
    if (pathname === '/api/admin/coupons' && req.method === 'GET') return handleAdminCoupons(req, res);
    if (pathname === '/api/admin/coupons' && req.method === 'POST') return await handleAdminCreateCoupon(req, res);
    if (pathname === '/api/admin/settings' && req.method === 'GET') return handleAdminGetSettings(req, res);
    if (pathname === '/api/admin/settings' && req.method === 'POST') return await handleAdminUpdateSettings(req, res);
    if (pathname === '/api/admin/fund-requests' && req.method === 'GET') return handleAdminFundRequests(req, res);
    if (pathname === '/api/admin/links' && req.method === 'GET') return handleAdminLinks(req, res);
    const orderStatusMatch = pathname.match(/^\/api\/admin\/orders\/(\d+)\/status$/);
    if (orderStatusMatch && req.method === 'POST') return await handleAdminOrderStatus(req, res, Number(orderStatusMatch[1]));
    const creditMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/credit$/);
    if (creditMatch && req.method === 'POST') return await handleAdminCredit(req, res, Number(creditMatch[1]));
    const couponToggleMatch = pathname.match(/^\/api\/admin\/coupons\/(\d+)\/toggle$/);
    if (couponToggleMatch && req.method === 'POST') return await handleAdminToggleCoupon(req, res, Number(couponToggleMatch[1]));
    const fundApproveMatch = pathname.match(/^\/api\/admin\/fund-requests\/(\d+)\/approve$/);
    if (fundApproveMatch && req.method === 'POST') return await handleAdminApproveFundRequest(req, res, Number(fundApproveMatch[1]));
    const fundRejectMatch = pathname.match(/^\/api\/admin\/fund-requests\/(\d+)\/reject$/);
    if (fundRejectMatch && req.method === 'POST') return await handleAdminRejectFundRequest(req, res, Number(fundRejectMatch[1]));

    if (pathname.startsWith('/api/')) return sendJSON(res, 404, { error: 'Unknown endpoint.' });

    return serveStatic(req, res, pathname);
  } catch (err) {
    console.error(err);
    sendJSON(res, 500, { error: 'Something went wrong on our end.' });
  }
});

server.listen(PORT, () => {
  console.log(`Social Media Helper running at http://localhost:${PORT}`);
});
