// db/seed.js — run on every boot (each step skips if already done):
// 1. loads the real service catalog from services-catalog.json
// 2. creates a default admin account
// 3. seeds a couple of starter coupon codes
// 4. backfills referral codes for any pre-existing users
const crypto = require('crypto');
const db = require('../db');
const { hashPassword } = require('../auth');

function seedServices() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM services').get().c;
  if (count > 0) {
    console.log(`Services already seeded (${count} rows) — skipping.`);
    return;
  }
  const catalog = require('./services-catalog.json');
  const insert = db.prepare(`
    INSERT INTO services (platform, platform_sym, name, sym, full_label, price_per_1000, min_qty, max_qty, speed)
    VALUES (@platform, @platform_sym, @name, @sym, @full_label, @price_per_1000, @min_qty, @max_qty, @speed)
  `);
  db.exec('BEGIN');
  try {
    for (const row of catalog) insert.run(row);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  console.log(`Seeded ${catalog.length} real services from the supplier catalog.`);
}

function randomReferralCode() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function seedAdmin() {
  const existing = db.prepare('SELECT id FROM users WHERE is_admin = 1').get();
  if (existing) {
    console.log('Admin account already exists — skipping.');
    return;
  }
  const email = process.env.ADMIN_EMAIL || 'admin@example.com';
  const password = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
  const { hash, salt } = hashPassword(password);
  db.prepare(`
    INSERT INTO users (email, password_hash, salt, balance, is_admin, referral_code)
    VALUES (?, ?, ?, ?, 1, ?)
  `).run(email, hash, salt, 5000, randomReferralCode());
  console.log(`Created admin account: ${email} / ${password}`);
  console.log('IMPORTANT: change this password after first login, or set ADMIN_EMAIL / ADMIN_PASSWORD env vars before first run.');
}

// Backfill referral codes for any user created before this feature existed.
function backfillReferralCodes() {
  const rows = db.prepare('SELECT id FROM users WHERE referral_code IS NULL').all();
  if (rows.length === 0) return;
  const update = db.prepare('UPDATE users SET referral_code = ? WHERE id = ?');
  for (const row of rows) {
    let code;
    do { code = randomReferralCode(); }
    while (db.prepare('SELECT id FROM users WHERE referral_code = ?').get(code));
    update.run(code, row.id);
  }
  console.log(`Backfilled referral codes for ${rows.length} user(s).`);
}

function seedCoupons() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM coupons').get().c;
  if (count > 0) {
    console.log(`Coupons already seeded (${count} rows) — skipping.`);
    return;
  }
  const insert = db.prepare(`
    INSERT INTO coupons (code, type, value, max_uses, active) VALUES (?, ?, ?, ?, 1)
  `);
  insert.run('WELCOME10', 'percent', 10, null);   // 10% off, unlimited uses
  insert.run('FLAT50', 'flat', 50, 200);           // ₹50 off, first 200 uses
  console.log('Seeded starter coupons: WELCOME10 (10% off), FLAT50 (₹50 off, first 200 uses).');
}

function seedSettings() {
  const defaults = {
    site_name: 'Social Media Helper',
    tagline: 'Real growth, delivered on schedule.',
    accent_color: '#3ECF8E',
    announcement_enabled: '1',
    announcement_text: '🎉 Use code WELCOME10 for 10% off your first order · Refer a friend for ₹50',
    support_contact: 'support@socialmediahelper.example',
    payment_link: 'https://rzp.io/rzp/SOCIALMEDIAHELPER',
  };
  const existing = db.prepare('SELECT COUNT(*) AS c FROM site_settings').get().c;
  if (existing > 0) {
    console.log(`Site settings already seeded (${existing} keys) — skipping.`);
    return;
  }
  const insert = db.prepare('INSERT INTO site_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaults)) insert.run(k, v);
  console.log('Seeded default site settings.');
}

seedServices();
seedAdmin();
backfillReferralCodes();
seedCoupons();
seedSettings();
