// app.js — shared helpers used across pages.

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

async function getCurrentUser() {
  const { user } = await api('/api/me');
  return user;
}

function fmtMoney(n) {
  return '₹' + Number(n).toFixed(2);
}

// Applies admin-customizable site settings: page title, accent color,
// and the announcement banner. Safe to call on every page.
async function applySiteSettings() {
  try {
    const { settings } = await api('/api/settings');
    if (settings.site_name) {
      document.title = document.title.replace(/Social Media Helper/i, settings.site_name);
      document.querySelectorAll('[data-site-name]').forEach(el => el.textContent = settings.site_name);
    }
    if (settings.tagline) {
      document.querySelectorAll('[data-tagline]').forEach(el => el.textContent = settings.tagline);
    }
    if (settings.accent_color) {
      document.documentElement.style.setProperty('--green', settings.accent_color);
    }
    const bannerHost = document.getElementById('announcementBanner');
    if (bannerHost) {
      if (settings.announcement_enabled === '1' && settings.announcement_text) {
        bannerHost.textContent = settings.announcement_text;
        bannerHost.style.display = 'block';
      } else {
        bannerHost.style.display = 'none';
      }
    }
    window._siteSettings = settings;
    return settings;
  } catch {
    return null;
  }
}

// ---------------- Gamification: level badge + confetti ----------------

const LEVEL_COLORS = {
  Bronze: '#C68A4A', Silver: '#B9C0CC', Gold: '#E7B93E', Platinum: '#7FE0D6', Diamond: '#7FB8FF',
};

function levelBadgeHTML(level) {
  if (!level) return '';
  const color = LEVEL_COLORS[level.name] || 'var(--green)';
  return `
    <div class="level-badge" title="${level.progress}% to ${level.next || 'max level'}">
      <span class="level-dot" style="background:${color}; box-shadow:0 0 8px ${color};"></span>
      <span class="mono" style="font-size:11.5px;">${level.name}</span>
    </div>
  `;
}

function levelBarHTML(level) {
  if (!level) return '';
  const color = LEVEL_COLORS[level.name] || 'var(--green)';
  const nextLabel = level.next ? `${level.next} at ₹${level.nextAt}` : 'Max level reached';
  return `
    <div class="level-bar-wrap">
      <div style="display:flex; justify-content:space-between; font-size:11px; color:var(--muted); margin-bottom:6px;">
        <span>${level.name} · ₹${level.totalSpent.toFixed(0)} spent</span>
        <span>${nextLabel}</span>
      </div>
      <div class="level-bar-track">
        <div class="level-bar-fill" style="width:${level.progress}%; background:${color};"></div>
      </div>
    </div>
  `;
}

// Lightweight canvas confetti burst — no dependencies.
function fireConfetti() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:fixed; inset:0; z-index:9999; pointer-events:none;';
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const colors = ['#3ECF8E', '#5B8DEF', '#F5A623', '#EF5B6B', '#C6A15B'];
  const pieces = Array.from({ length: 90 }, () => ({
    x: canvas.width / 2 + (Math.random() - 0.5) * 200,
    y: canvas.height * 0.35,
    vx: (Math.random() - 0.5) * 9,
    vy: Math.random() * -9 - 4,
    size: Math.random() * 7 + 4,
    color: colors[Math.floor(Math.random() * colors.length)],
    rot: Math.random() * 360,
    vrot: (Math.random() - 0.5) * 14,
  }));
  let frame = 0;
  function tick() {
    frame++;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    pieces.forEach(p => {
      p.vy += 0.28;
      p.x += p.vx; p.y += p.vy; p.rot += p.vrot;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate((p.rot * Math.PI) / 180);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
      ctx.restore();
    });
    if (frame < 110) requestAnimationFrame(tick);
    else canvas.remove();
  }
  tick();
}

function showLevelUpToast(level) {
  const el = document.createElement('div');
  el.className = 'levelup-toast';
  el.innerHTML = `🎉 Level up! You're now <b>${level.name}</b>`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 400); }, 3200);
}

// Renders the right-hand side of the nav depending on session state.
async function mountNav() {
  const el = document.getElementById('navcta');
  if (!el) return;
  const user = await getCurrentUser().catch(() => null);
  if (user) {
    el.innerHTML = `
      ${levelBadgeHTML(user.level)}
      <span class="mono" style="font-size:13px; color:var(--muted);">${fmtMoney(user.balance)}</span>
      <a href="/dashboard.html" class="btn">Dashboard</a>
      ${user.is_admin ? '<a href="/admin.html" class="btn">Admin</a>' : ''}
      <button class="btn" id="logoutBtn">Log out</button>
    `;
    document.getElementById('logoutBtn').onclick = async () => {
      await api('/api/logout', { method: 'POST' });
      window.location.href = '/';
    };
  } else {
    el.innerHTML = `
      <a href="/login.html" class="btn">Log in</a>
      <a href="/register.html" class="btn btn-solid">Sign up</a>
    `;
  }
}

applySiteSettings();
