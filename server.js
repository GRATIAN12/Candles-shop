const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { URL } = require('node:url');
const QRCode = require('qrcode');
const { db, hashPassword, verifyPassword } = require('./db');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = 'lumiveda_session';
const ADMIN_COOKIE = 'lumiveda_admin';
const SESSION_TTL_DAYS = 14;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'LumiAdmin@2026';
const ADMIN_SECRET = process.env.ADMIN_SECRET || crypto.randomBytes(32).toString('hex');
const MERCHANT_UPI_ID = process.env.MERCHANT_UPI_ID || '8088236759@superyes';
const MERCHANT_NAME = process.env.MERCHANT_NAME || 'GRATIAN MASCARENHAS';
const SHOP_NAME = process.env.SHOP_NAME || 'Velvet Flames';

// Real-time SSE subscribers keyed by uppercase order_number
const orderSubscribers = new Map();

const ORDER_STAGES = [
  {
    status: 'Order Confirmed',
    location: 'Velvet Flames Fulfillment Hub',
    note: 'Order confirmed at Velvet Flames atelier.'
  },
  {
    status: 'Order Packed',
    location: 'Velvet Flames Fulfillment Hub',
    note: 'Candles packed safely and ready for courier handover.'
  },
  {
    status: 'Reached Delivery Hub',
    location: 'Destination Delivery Hub',
    note: 'Shipment arrived at the nearest delivery hub.'
  },
  {
    status: 'Picked by Delivery Partner',
    location: 'Out for Delivery',
    note: 'Picked up by delivery partner for doorstep delivery.'
  },
  {
    status: 'Delivered',
    location: 'Customer Address',
    note: 'Order delivered to recipient.'
  }
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86400 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expiresAt);
  return { token, expiresAt };
}

function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.socket?.encrypted || proto === 'https');
}

function sessionCookieHeader(token, maxAgeSeconds, req) {
  const secureAttr = req && isSecureRequest(req) ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureAttr}`;
}

function createAdminToken() {
  const exp = Date.now() + 12 * 3600 * 1000;
  const payload = `${exp}`;
  const sig = crypto.createHmac('sha256', ADMIN_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifyAdminToken(token) {
  if (!token || !token.includes('.')) return false;
  const [expStr, sig] = token.split('.');
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = crypto.createHmac('sha256', ADMIN_SECRET).update(expStr).digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isAdminAuthenticated(req) {
  const cookies = parseCookies(req);
  let token = cookies[ADMIN_COOKIE];
  if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }
  return verifyAdminToken(token);
}

function adminCookieHeader(token, maxAgeSeconds, req) {
  const secureAttr = req && isSecureRequest(req) ? '; Secure' : '';
  return `${ADMIN_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureAttr}`;
}

function broadcastOrderUpdate(formattedOrder) {
  const key = String(formattedOrder.order_number || '').toUpperCase();
  const subs = orderSubscribers.get(key);
  if (!subs || subs.size === 0) return;
  const payload = `event: order\ndata: ${JSON.stringify(formattedOrder)}\n\n`;
  for (const res of subs) {
    try {
      res.write(payload);
    } catch {
      subs.delete(res);
    }
  }
}

function getAuthenticatedUser(req) {
  const cookies = parseCookies(req);
  let token = cookies[SESSION_COOKIE];
  if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.slice(7).trim();
  }
  if (!token) return null;

  const row = db.prepare(`
    SELECT u.id, u.name, u.email, u.phone, s.expires_at, s.token
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `).get(token);

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return { id: row.id, name: row.name, email: row.email, phone: row.phone, token: row.token };
}

function formatProductRow(row) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    category: row.category,
    scent_family: row.scent_family,
    price: row.price,
    original_price: row.original_price,
    burn_time: row.burn_time,
    weight: row.weight,
    notes: JSON.parse(row.notes || '[]'),
    short_desc: row.short_desc,
    description: row.description,
    image: row.image,
    badge: row.badge || '',
    featured: Boolean(row.featured),
    stock: row.stock,
    avg_rating: row.avg_rating ? Number(Number(row.avg_rating).toFixed(1)) : 0,
    review_count: Number(row.review_count || 0)
  };
}

function getUserCart(userId) {
  const rows = db.prepare(`
    SELECT c.product_id, c.quantity, p.name, p.slug, p.price, p.original_price, p.image, p.category, p.weight, p.stock
    FROM cart_items c
    JOIN products p ON p.id = c.product_id
    WHERE c.user_id = ?
    ORDER BY c.id DESC
  `).all(userId);
  return rows;
}

function getUserWishlist(userId) {
  const rows = db.prepare(`
    SELECT w.product_id, p.name, p.slug, p.price, p.original_price, p.image, p.category, p.short_desc, p.weight, p.stock
    FROM wishlist_items w
    JOIN products p ON p.id = w.product_id
    WHERE w.user_id = ?
    ORDER BY w.id DESC
  `).all(userId);
  return rows;
}

function syncGuestDataForUser(userId, guestCart = [], guestWishlist = []) {
  if (Array.isArray(guestCart)) {
    const upsertCart = db.prepare(`
      INSERT INTO cart_items (user_id, product_id, quantity)
      VALUES (?, ?, ?)
      ON CONFLICT(user_id, product_id) DO UPDATE SET quantity = MIN(10, cart_items.quantity + excluded.quantity)
    `);
    for (const item of guestCart) {
      const pid = Number(item.productId);
      const qty = Math.max(1, Math.min(10, Number(item.quantity) || 1));
      const exists = db.prepare('SELECT id FROM products WHERE id = ?').get(pid);
      if (exists) upsertCart.run(userId, pid, qty);
    }
  }
  if (Array.isArray(guestWishlist)) {
    const insertWish = db.prepare(`
      INSERT OR IGNORE INTO wishlist_items (user_id, product_id) VALUES (?, ?)
    `);
    for (const rawId of guestWishlist) {
      const pid = Number(rawId);
      const exists = db.prepare('SELECT id FROM products WHERE id = ?').get(pid);
      if (exists) insertWish.run(userId, pid);
    }
  }
}

function formatOrder(orderRow) {
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderRow.id);
  return {
    ...orderRow,
    status_history: JSON.parse(orderRow.status_history || '[]'),
    items
  };
}

function computeDiscount(couponCode, subtotal) {
  const code = String(couponCode || '').trim().toUpperCase();
  if (code === 'GLOW10') {
    return { code: 'GLOW10', discount: Math.round(subtotal * 0.10) };
  }
  if (code === 'WELCOME15') {
    return { code: 'WELCOME15', discount: Math.min(500, Math.round(subtotal * 0.15)) };
  }
  return { code: '', discount: 0 };
}

function nowTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method.toUpperCase();

  // Health
  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: SHOP_NAME });
  }

  // UPI Dynamic Exact-Amount QR Code
  if (method === 'GET' && pathname === '/api/upi-qr') {
    const rawAmount = Number(url.searchParams.get('amount') || 0);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 500000) {
      return sendJson(res, 400, { error: 'Valid payable amount is required.' });
    }
    const formattedAmount = rawAmount.toFixed(2);
    const pa = MERCHANT_UPI_ID;
    const pn = MERCHANT_NAME;
    const upiUri = `upi://pay?pa=${encodeURIComponent(pa)}&pn=${encodeURIComponent(pn)}&am=${formattedAmount}&cu=INR&tn=${encodeURIComponent(`${SHOP_NAME} Order`)}`;
    const qrDataUrl = await QRCode.toDataURL(upiUri, {
      width: 320,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#141824', light: '#FFFFFF' }
    });
    return sendJson(res, 200, {
      pa,
      pn,
      amount: formattedAmount,
      upiUri,
      qrDataUrl
    });
  }

  // AUTH: Register
  if (method === 'POST' && pathname === '/api/auth/register') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const phone = String(body.phone || '').trim();
    const password = String(body.password || '');

    if (name.length < 2) {
      return sendJson(res, 400, { error: 'Please enter your full name (at least 2 characters).' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendJson(res, 400, { error: 'Please enter a valid email address.' });
    }
    if (phone && !/^[0-9+\-\s]{8,15}$/.test(phone)) {
      return sendJson(res, 400, { error: 'Please enter a valid phone number (8–15 digits).' });
    }
    if (password.length < 6) {
      return sendJson(res, 400, { error: 'Password must be at least 6 characters long.' });
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return sendJson(res, 409, { error: 'An account with this email already exists. Please sign in.' });
    }

    const passwordHash = hashPassword(password);
    const result = db.prepare(
      'INSERT INTO users (name, email, phone, password_hash) VALUES (?, ?, ?, ?)'
    ).run(name, email, phone, passwordHash);

    const userId = Number(result.lastInsertRowid);
    syncGuestDataForUser(userId, body.guestCart, body.guestWishlist);

    const { token } = createSession(userId);
    const user = { id: userId, name, email, phone };
    return sendJson(
      res,
      201,
      {
        user,
        token,
        cart: getUserCart(userId),
        wishlist: getUserWishlist(userId)
      },
      { 'Set-Cookie': sessionCookieHeader(token, SESSION_TTL_DAYS * 86400, req) }
    );
  }

  // AUTH: Login
  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!userRow || !verifyPassword(password, userRow.password_hash)) {
      return sendJson(res, 401, { error: 'Invalid email or password.' });
    }

    syncGuestDataForUser(userRow.id, body.guestCart, body.guestWishlist);
    const { token } = createSession(userRow.id);
    const user = { id: userRow.id, name: userRow.name, email: userRow.email, phone: userRow.phone };

    return sendJson(
      res,
      200,
      {
        user,
        token,
        cart: getUserCart(userRow.id),
        wishlist: getUserWishlist(userRow.id)
      },
      { 'Set-Cookie': sessionCookieHeader(token, SESSION_TTL_DAYS * 86400, req) }
    );
  }

  // AUTH: Logout
  if (method === 'POST' && pathname === '/api/auth/logout') {
    const authUser = getAuthenticatedUser(req);
    if (authUser && authUser.token) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(authUser.token);
    }
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': sessionCookieHeader('', 0, req) }
    );
  }

  // AUTH: Me
  if (method === 'GET' && pathname === '/api/auth/me') {
    const authUser = getAuthenticatedUser(req);
    if (!authUser) {
      return sendJson(res, 200, { user: null });
    }
    return sendJson(res, 200, {
      user: { id: authUser.id, name: authUser.name, email: authUser.email, phone: authUser.phone },
      cart: getUserCart(authUser.id),
      wishlist: getUserWishlist(authUser.id)
    });
  }

  // PRODUCTS: List with search, category, scent, price, rating, sort
  if (method === 'GET' && pathname === '/api/products') {
    const category = url.searchParams.get('category') || '';
    const search = (url.searchParams.get('search') || '').trim().toLowerCase();
    const scent = url.searchParams.get('scent') || '';
    const minPrice = Number(url.searchParams.get('minPrice') || 0);
    const maxPrice = Number(url.searchParams.get('maxPrice') || 0);
    const minRating = Number(url.searchParams.get('minRating') || 0);
    const featured = url.searchParams.get('featured');
    const sort = url.searchParams.get('sort') || 'featured';

    const rows = db.prepare(`
      SELECT p.*,
        COALESCE(AVG(r.rating), 0) AS avg_rating,
        COUNT(r.id) AS review_count
      FROM products p
      LEFT JOIN reviews r ON r.product_id = p.id
      GROUP BY p.id
    `).all();

    let items = rows.map(formatProductRow);

    if (category && category !== 'all') {
      items = items.filter((p) => p.category === category);
    }
    if (scent && scent !== 'all') {
      items = items.filter((p) => p.scent_family === scent);
    }
    if (featured === '1' || featured === 'true') {
      items = items.filter((p) => p.featured);
    }
    if (minPrice > 0) {
      items = items.filter((p) => p.price >= minPrice);
    }
    if (maxPrice > 0) {
      items = items.filter((p) => p.price <= maxPrice);
    }
    if (minRating > 0) {
      items = items.filter((p) => p.avg_rating >= minRating);
    }
    if (search) {
      items = items.filter((p) => {
        const haystack = [
          p.name,
          p.category,
          p.scent_family,
          p.short_desc,
          p.description,
          ...p.notes
        ].join(' ').toLowerCase();
        return haystack.includes(search);
      });
    }

    switch (sort) {
      case 'price_asc':
        items.sort((a, b) => a.price - b.price);
        break;
      case 'price_desc':
        items.sort((a, b) => b.price - a.price);
        break;
      case 'rating_desc':
        items.sort((a, b) => b.avg_rating - a.avg_rating || b.review_count - a.review_count);
        break;
      case 'newest':
        items.sort((a, b) => b.id - a.id);
        break;
      case 'featured':
      default:
        items.sort((a, b) => Number(b.featured) - Number(a.featured) || b.avg_rating - a.avg_rating);
        break;
    }

    return sendJson(res, 200, { products: items, total: items.length });
  }

  // PRODUCTS: Detail & Reviews
  const productDetailMatch = pathname.match(/^\/api\/products\/(\d+)$/);
  if (method === 'GET' && productDetailMatch) {
    const productId = Number(productDetailMatch[1]);
    const row = db.prepare(`
      SELECT p.*,
        COALESCE(AVG(r.rating), 0) AS avg_rating,
        COUNT(r.id) AS review_count
      FROM products p
      LEFT JOIN reviews r ON r.product_id = p.id
      WHERE p.id = ?
      GROUP BY p.id
    `).get(productId);

    if (!row) {
      return sendJson(res, 404, { error: 'Candle not found.' });
    }

    const reviews = db.prepare(`
      SELECT id, product_id, reviewer_name, rating, title, comment, verified_purchase, created_at
      FROM reviews
      WHERE product_id = ?
      ORDER BY id DESC
    `).all(productId);

    const breakdown = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    for (const r of reviews) {
      breakdown[r.rating] = (breakdown[r.rating] || 0) + 1;
    }

    return sendJson(res, 200, {
      product: formatProductRow(row),
      reviews,
      breakdown
    });
  }

  // REVIEWS: Add review
  const reviewPostMatch = pathname.match(/^\/api\/products\/(\d+)\/reviews$/);
  if (method === 'POST' && reviewPostMatch) {
    const productId = Number(reviewPostMatch[1]);
    const product = db.prepare('SELECT id FROM products WHERE id = ?').get(productId);
    if (!product) {
      return sendJson(res, 404, { error: 'Product not found.' });
    }

    const body = await readJsonBody(req);
    const authUser = getAuthenticatedUser(req);
    const rating = Number(body.rating);
    const title = String(body.title || '').trim();
    const comment = String(body.comment || '').trim();
    const reviewerName = authUser ? authUser.name : String(body.reviewer_name || '').trim();

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return sendJson(res, 400, { error: 'Please select a star rating from 1 to 5.' });
    }
    if (reviewerName.length < 2) {
      return sendJson(res, 400, { error: 'Please provide your name.' });
    }
    if (title.length < 3) {
      return sendJson(res, 400, { error: 'Please enter a short review headline.' });
    }
    if (comment.length < 8) {
      return sendJson(res, 400, { error: 'Please write at least a few words about your candle experience.' });
    }

    let verifiedPurchase = 0;
    if (authUser) {
      const bought = db.prepare(`
        SELECT oi.id FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE o.user_id = ? AND oi.product_id = ?
        LIMIT 1
      `).get(authUser.id, productId);
      if (bought) verifiedPurchase = 1;
    }

    const insertRes = db.prepare(`
      INSERT INTO reviews (product_id, user_id, reviewer_name, rating, title, comment, verified_purchase)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(productId, authUser ? authUser.id : null, reviewerName, rating, title, comment, verifiedPurchase);

    const newReview = db.prepare(`
      SELECT id, product_id, reviewer_name, rating, title, comment, verified_purchase, created_at
      FROM reviews WHERE id = ?
    `).get(Number(insertRes.lastInsertRowid));

    const stats = db.prepare(`
      SELECT COALESCE(AVG(rating), 0) AS avg_rating, COUNT(id) AS review_count
      FROM reviews WHERE product_id = ?
    `).get(productId);

    return sendJson(res, 201, {
      review: newReview,
      avg_rating: Number(Number(stats.avg_rating).toFixed(1)),
      review_count: Number(stats.review_count)
    });
  }

  // CART endpoints (authenticated)
  if (pathname === '/api/cart' && method === 'GET') {
    const authUser = getAuthenticatedUser(req);
    if (!authUser) return sendJson(res, 401, { error: 'Sign in required.' });
    return sendJson(res, 200, { cart: getUserCart(authUser.id) });
  }

  if (pathname === '/api/cart' && method === 'POST') {
    const authUser = getAuthenticatedUser(req);
    if (!authUser) return sendJson(res, 401, { error: 'Sign in required.' });
    const body = await readJsonBody(req);
    const productId = Number(body.productId);
    const quantity = Math.max(1, Math.min(10, Number(body.quantity) || 1));

    const prod = db.prepare('SELECT id, stock FROM products WHERE id = ?').get(productId);
    if (!prod) return sendJson(res, 404, { error: 'Product not found.' });

    db.prepare(`
      INSERT INTO cart_items (user_id, product_id, quantity)
      VALUES (?, ?, ?)
      ON CONFLICT(user_id, product_id) DO UPDATE SET quantity = MIN(10, cart_items.quantity + excluded.quantity)
    `).run(authUser.id, productId, quantity);

    return sendJson(res, 200, { cart: getUserCart(authUser.id) });
  }

  const cartItemMatch = pathname.match(/^\/api\/cart\/(\d+)$/);
  if (cartItemMatch && method === 'PATCH') {
    const authUser = getAuthenticatedUser(req);
    if (!authUser) return sendJson(res, 401, { error: 'Sign in required.' });
    const productId = Number(cartItemMatch[1]);
    const body = await readJsonBody(req);
    const quantity = Number(body.quantity);

    if (quantity <= 0) {
      db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?').run(authUser.id, productId);
    } else {
      db.prepare('UPDATE cart_items SET quantity = ? WHERE user_id = ? AND product_id = ?')
        .run(Math.min(10, quantity), authUser.id, productId);
    }
    return sendJson(res, 200, { cart: getUserCart(authUser.id) });
  }

  if (cartItemMatch && method === 'DELETE') {
    const authUser = getAuthenticatedUser(req);
    if (!authUser) return sendJson(res, 401, { error: 'Sign in required.' });
    const productId = Number(cartItemMatch[1]);
    db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?').run(authUser.id, productId);
    return sendJson(res, 200, { cart: getUserCart(authUser.id) });
  }

  // WISHLIST endpoints (authenticated)
  if (pathname === '/api/wishlist' && method === 'GET') {
    const authUser = getAuthenticatedUser(req);
    if (!authUser) return sendJson(res, 401, { error: 'Sign in required.' });
    return sendJson(res, 200, { wishlist: getUserWishlist(authUser.id) });
  }

  if (pathname === '/api/wishlist/toggle' && method === 'POST') {
    const authUser = getAuthenticatedUser(req);
    if (!authUser) return sendJson(res, 401, { error: 'Sign in required.' });
    const body = await readJsonBody(req);
    const productId = Number(body.productId);
    const prod = db.prepare('SELECT id FROM products WHERE id = ?').get(productId);
    if (!prod) return sendJson(res, 404, { error: 'Product not found.' });

    const existing = db.prepare('SELECT id FROM wishlist_items WHERE user_id = ? AND product_id = ?')
      .get(authUser.id, productId);
    let saved = false;
    if (existing) {
      db.prepare('DELETE FROM wishlist_items WHERE id = ?').run(existing.id);
    } else {
      db.prepare('INSERT INTO wishlist_items (user_id, product_id) VALUES (?, ?)').run(authUser.id, productId);
      saved = true;
    }
    return sendJson(res, 200, { saved, wishlist: getUserWishlist(authUser.id) });
  }

  // ORDERS: Create order (UPI or COD)
  if (pathname === '/api/orders' && method === 'POST') {
    const authUser = getAuthenticatedUser(req);
    const body = await readJsonBody(req);

    const customerName = String(body.customerName || (authUser ? authUser.name : '')).trim();
    const customerEmail = String(body.customerEmail || (authUser ? authUser.email : '')).trim().toLowerCase();
    const customerPhone = String(body.customerPhone || (authUser ? authUser.phone : '')).trim();
    const shippingAddress = String(body.shippingAddress || '').trim();
    const city = String(body.city || '').trim();
    const pincode = String(body.pincode || '').trim();
    const giftNote = String(body.giftNote || '').trim();
    const paymentMethod = String(body.paymentMethod || '').toUpperCase();
    const upiId = String(body.upiId || '').trim();
    const upiTransactionId = String(body.upiTransactionId || '').trim();
    const paymentConfirmed = Boolean(body.paymentConfirmed);
    const couponCode = String(body.couponCode || '').trim();

    if (customerName.length < 2) return sendJson(res, 400, { error: 'Please enter recipient full name.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) return sendJson(res, 400, { error: 'Please enter a valid email address.' });
    if (!/^[0-9+\-\s]{8,15}$/.test(customerPhone)) return sendJson(res, 400, { error: 'Please enter a valid phone number.' });
    if (shippingAddress.length < 6) return sendJson(res, 400, { error: 'Please enter your complete street address.' });
    if (city.length < 2) return sendJson(res, 400, { error: 'Please enter your city.' });
    if (!/^\d{5,6}$/.test(pincode)) return sendJson(res, 400, { error: 'Please enter a valid 6-digit PIN code.' });

    if (paymentMethod !== 'UPI' && paymentMethod !== 'COD') {
      return sendJson(res, 400, { error: 'Please choose UPI or Cash on Delivery (COD).' });
    }
    const effectiveUpiId = upiId || '8088236759@superyes';
    if (paymentMethod === 'UPI') {
      if (!paymentConfirmed) {
        return sendJson(res, 400, {
          error: 'Payment not verified. Please complete the UPI payment and confirm before placing your order.'
        });
      }
      if (!/^[A-Za-z0-9]{10,24}$/.test(upiTransactionId)) {
        return sendJson(res, 400, {
          error: 'Please enter a valid 10–24 character UPI Transaction ID / UTR reference number.'
        });
      }
      if (upiId && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(upiId)) {
        return sendJson(res, 400, { error: 'Please enter a valid UPI ID.' });
      }
    }

    let requestedItems = Array.isArray(body.items) ? body.items : [];
    if (requestedItems.length === 0 && authUser) {
      requestedItems = getUserCart(authUser.id).map((c) => ({
        productId: c.product_id,
        quantity: c.quantity
      }));
    }
    if (requestedItems.length === 0) {
      return sendJson(res, 400, { error: 'Your cart is empty.' });
    }

    const resolvedItems = [];
    let subtotal = 0;

    for (const item of requestedItems) {
      const pid = Number(item.productId);
      const qty = Math.max(1, Math.min(10, Number(item.quantity) || 1));
      const prod = db.prepare('SELECT id, name, price, image, stock FROM products WHERE id = ?').get(pid);
      if (!prod) {
        return sendJson(res, 400, { error: 'One or more products in your cart could not be found.' });
      }
      if (prod.stock < qty) {
        return sendJson(res, 400, { error: `Only ${prod.stock} left in stock for ${prod.name}.` });
      }
      subtotal += prod.price * qty;
      resolvedItems.push({ prod, qty });
    }

    const { discount } = computeDiscount(couponCode, subtotal);
    const afterDiscount = Math.max(0, subtotal - discount);
    const baseShipping = afterDiscount >= 999 ? 0 : 79;
    const codFee = paymentMethod === 'COD' ? 29 : 0;
    const shippingFee = baseShipping + codFee;
    const total = afterDiscount + shippingFee;

    const orderNumber = `LUM-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const awbNumber = `EKRT${Math.floor(10000000 + Math.random() * 90000000)}`;
    const courierName = 'Ekart Logistics';
    const currentLocation = 'Velvet Flames Fulfillment Hub';
    const paymentStatus = paymentMethod === 'UPI' ? 'UTR Submitted (Verifying)' : 'Pending on Delivery';
    const initialNote =
      paymentMethod === 'UPI'
        ? `Order confirmed with UPI UTR ${upiTransactionId}. Ready for packing.`
        : `Order confirmed with Cash on Delivery (₹${total} payable on delivery).`;

    const history = [
      {
        status: 'Order Confirmed',
        timestamp: nowTimestamp(),
        location: currentLocation,
        note: initialNote
      }
    ];

    const deliveryDate = new Date(Date.now() + 4 * 86400 * 1000).toISOString().slice(0, 10);

    db.exec('BEGIN IMMEDIATE;');
    try {
      const orderRes = db.prepare(`
        INSERT INTO orders (
          order_number, user_id, customer_name, customer_email, customer_phone,
          shipping_address, city, pincode, gift_note, payment_method, upi_id, upi_transaction_id,
          payment_status, subtotal, discount, shipping_fee, total, status,
          courier_name, awb_number, current_location, status_history, estimated_delivery
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        orderNumber,
        authUser ? authUser.id : null,
        customerName,
        customerEmail,
        customerPhone,
        shippingAddress,
        city,
        pincode,
        giftNote,
        paymentMethod,
        paymentMethod === 'UPI' ? effectiveUpiId : '',
        paymentMethod === 'UPI' ? upiTransactionId : '',
        paymentStatus,
        subtotal,
        discount,
        shippingFee,
        total,
        'Order Confirmed',
        courierName,
        awbNumber,
        currentLocation,
        JSON.stringify(history),
        deliveryDate
      );

      const orderId = Number(orderRes.lastInsertRowid);
      const insertItem = db.prepare(`
        INSERT INTO order_items (order_id, product_id, product_name, product_image, unit_price, quantity)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const decStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');

      for (const { prod, qty } of resolvedItems) {
        insertItem.run(orderId, prod.id, prod.name, prod.image, prod.price, qty);
        decStock.run(qty, prod.id);
      }

      if (authUser) {
        db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(authUser.id);
      }

      db.exec('COMMIT;');

      const created = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
      return sendJson(res, 201, { order: formatOrder(created) });
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  // ORDERS: List user's orders
  if (pathname === '/api/orders' && method === 'GET') {
    const authUser = getAuthenticatedUser(req);
    if (!authUser) return sendJson(res, 401, { error: 'Please sign in to view your order history.' });

    const rows = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC').all(authUser.id);
    return sendJson(res, 200, { orders: rows.map(formatOrder) });
  }

  // ORDERS: Track by order number
  const trackMatch = pathname.match(/^\/api\/orders\/track\/([A-Za-z0-9\-]+)$/);
  if (trackMatch && method === 'GET') {
    const code = trackMatch[1].toUpperCase();
    const order = db.prepare('SELECT * FROM orders WHERE UPPER(order_number) = ?').get(code);
    if (!order) {
      return sendJson(res, 404, { error: `No order found with tracking number "${code}".` });
    }
    return sendJson(res, 200, { order: formatOrder(order) });
  }

  // ORDERS: Live SSE Stream for real-time tracking updates
  const streamMatch = pathname.match(/^\/api\/orders\/track\/([A-Za-z0-9\-]+)\/stream$/);
  if (streamMatch && method === 'GET') {
    const code = streamMatch[1].toUpperCase();
    const order = db.prepare('SELECT * FROM orders WHERE UPPER(order_number) = ?').get(code);
    if (!order) {
      return sendJson(res, 404, { error: `Order "${code}" not found.` });
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: order\ndata: ${JSON.stringify(formatOrder(order))}\n\n`);

    if (!orderSubscribers.has(code)) {
      orderSubscribers.set(code, new Set());
    }
    orderSubscribers.get(code).add(res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      const set = orderSubscribers.get(code);
      if (set) {
        set.delete(res);
        if (set.size === 0) orderSubscribers.delete(code);
      }
    });
    return;
  }

  // ORDERS: Customer Cancel Order (before shipping)
  const cancelMatch = pathname.match(/^\/api\/orders\/track\/([A-Za-z0-9\-]+)\/cancel$/);
  if (cancelMatch && method === 'POST') {
    const code = cancelMatch[1].toUpperCase();
    const order = db.prepare('SELECT * FROM orders WHERE UPPER(order_number) = ?').get(code);
    if (!order) {
      return sendJson(res, 404, { error: `Order "${code}" not found.` });
    }
    if (order.status !== 'Order Confirmed' && order.status !== 'Order Packed' && order.status !== 'Order Placed' && order.status !== 'Packed at Atelier') {
      return sendJson(res, 400, {
        error: `Order cannot be cancelled because it is already "${order.status}".`
      });
    }

    const body = await readJsonBody(req);
    const reason = String(body.reason || 'Cancelled by customer before dispatch.').trim();
    const history = JSON.parse(order.status_history || '[]');
    history.push({
      status: 'Cancelled',
      timestamp: nowTimestamp(),
      location: order.current_location || 'Velvet Flames Fulfillment Hub',
      note: reason
    });

    db.exec('BEGIN IMMEDIATE;');
    try {
      const items = db.prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?').all(order.id);
      const incStock = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
      for (const item of items) {
        incStock.run(item.quantity, item.product_id);
      }

      const nextPaymentStatus = order.payment_method === 'UPI' ? 'Refund Initiated' : 'Cancelled';
      db.prepare(`
        UPDATE orders
        SET status = 'Cancelled', payment_status = ?, status_history = ?
        WHERE id = ?
      `).run(nextPaymentStatus, JSON.stringify(history), order.id);

      db.exec('COMMIT;');
      const updated = formatOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id));
      broadcastOrderUpdate(updated);
      return sendJson(res, 200, { order: updated });
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  // ADMIN AUTH
  if (pathname === '/api/admin/login' && method === 'POST') {
    const body = await readJsonBody(req);
    const pwd = String(body.password || '');
    if (pwd !== ADMIN_PASSWORD) {
      return sendJson(res, 401, { error: 'Invalid admin password.' });
    }
    const token = createAdminToken();
    return sendJson(
      res,
      200,
      { ok: true, token },
      { 'Set-Cookie': adminCookieHeader(token, 12 * 3600, req) }
    );
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': adminCookieHeader('', 0, req) });
  }

  if (pathname === '/api/admin/me' && method === 'GET') {
    return sendJson(res, 200, { authenticated: isAdminAuthenticated(req) });
  }

  // ADMIN: List all orders & metrics
  if (pathname === '/api/admin/orders' && method === 'GET') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { error: 'Admin sign in required.' });
    }
    const rows = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
    const orders = rows.map(formatOrder);
    return sendJson(res, 200, { orders });
  }

  // ADMIN: Verify or reject UPI payment
  const adminVerifyMatch = pathname.match(/^\/api\/admin\/orders\/([A-Za-z0-9\-]+)\/verify-payment$/);
  if (adminVerifyMatch && method === 'POST') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { error: 'Admin sign in required.' });
    }
    const code = adminVerifyMatch[1].toUpperCase();
    const order = db.prepare('SELECT * FROM orders WHERE UPPER(order_number) = ?').get(code);
    if (!order) return sendJson(res, 404, { error: 'Order not found.' });

    const body = await readJsonBody(req);
    const action = String(body.action || 'approve').toLowerCase();
    const nextPaymentStatus = action === 'reject' ? 'Payment Failed' : 'Paid';
    const note =
      action === 'reject'
        ? `UPI payment could not be matched for UTR ${order.upi_transaction_id || 'N/A'}.`
        : `UPI payment verified by store (UTR: ${order.upi_transaction_id || 'N/A'}).`;

    const history = JSON.parse(order.status_history || '[]');
    history.push({
      status: order.status,
      timestamp: nowTimestamp(),
      location: order.current_location || 'Velvet Flames Fulfillment Hub',
      note
    });

    db.prepare('UPDATE orders SET payment_status = ?, status_history = ? WHERE id = ?')
      .run(nextPaymentStatus, JSON.stringify(history), order.id);

    const updated = formatOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id));
    broadcastOrderUpdate(updated);
    return sendJson(res, 200, { order: updated });
  }

  // ADMIN: Confirm & Pack together at one time
  const adminConfirmPackMatch = pathname.match(/^\/api\/admin\/orders\/([A-Za-z0-9\-]+)\/confirm-and-pack$/);
  if (adminConfirmPackMatch && method === 'POST') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { error: 'Admin sign in required.' });
    }
    const code = adminConfirmPackMatch[1].toUpperCase();
    const order = db.prepare('SELECT * FROM orders WHERE UPPER(order_number) = ?').get(code);
    if (!order) return sendJson(res, 404, { error: 'Order not found.' });
    if (order.status === 'Cancelled' || order.status === 'Delivered') {
      return sendJson(res, 400, { error: `Cannot pack an order that is already ${order.status}.` });
    }

    const ts = nowTimestamp();
    const history = JSON.parse(order.status_history || '[]');
    if (!history.some((h) => h.status === 'Order Confirmed')) {
      history.push({
        status: 'Order Confirmed',
        timestamp: ts,
        location: 'Velvet Flames Fulfillment Hub',
        note: 'Order confirmed by seller.'
      });
    }
    history.push({
      status: 'Order Packed',
      timestamp: ts,
      location: 'Velvet Flames Fulfillment Hub',
      note: 'Order confirmed and packed together; ready for Ekart hub handover.'
    });

    const nextPaymentStatus =
      order.payment_method === 'UPI' && order.payment_status.includes('Verifying')
        ? 'Paid'
        : order.payment_status;

    db.prepare(`
      UPDATE orders
      SET status = 'Order Packed', current_location = 'Velvet Flames Fulfillment Hub',
          payment_status = ?, status_history = ?
      WHERE id = ?
    `).run(nextPaymentStatus, JSON.stringify(history), order.id);

    const updated = formatOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id));
    broadcastOrderUpdate(updated);
    return sendJson(res, 200, { order: updated });
  }

  // ADMIN: Update shipment stage, courier, AWB, hub location, delivery partner & scan note
  const adminTrackMatch = pathname.match(/^\/api\/admin\/orders\/([A-Za-z0-9\-]+)\/update-tracking$/);
  if (adminTrackMatch && method === 'POST') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { error: 'Admin sign in required.' });
    }
    const code = adminTrackMatch[1].toUpperCase();
    const order = db.prepare('SELECT * FROM orders WHERE UPPER(order_number) = ?').get(code);
    if (!order) return sendJson(res, 404, { error: 'Order not found.' });
    if (order.status === 'Cancelled') {
      return sendJson(res, 400, { error: 'Cancelled orders cannot be moved to another stage.' });
    }

    const body = await readJsonBody(req);
    const allowedStatuses = [
      'Order Confirmed',
      'Order Packed',
      'Reached Delivery Hub',
      'Picked by Delivery Partner',
      'Delivered',
      'Cancelled'
    ];
    const nextStatus = String(body.status || order.status).trim();
    if (!allowedStatuses.includes(nextStatus)) {
      return sendJson(res, 400, { error: 'Invalid shipment status.' });
    }

    const stageDefaults = ORDER_STAGES.find((s) => s.status === nextStatus);
    const defaultHub =
      nextStatus === 'Reached Delivery Hub'
        ? `${order.city} Delivery Hub`
        : stageDefaults?.location || order.current_location || '';
    const location = String(body.location || defaultHub).trim();
    const courierName = String(body.courierName || order.courier_name || 'Ekart Logistics').trim();
    const awbNumber = String(body.awbNumber || order.awb_number || '').trim();
    const estimatedDelivery = String(body.estimatedDelivery || order.estimated_delivery || '').trim();
    const deliveryPartnerName = String(body.deliveryPartnerName ?? order.delivery_partner_name ?? '').trim();
    const deliveryPartnerPhone = String(body.deliveryPartnerPhone ?? order.delivery_partner_phone ?? '').trim();

    let defaultNote = stageDefaults?.note || `Shipment status updated to ${nextStatus}.`;
    if (nextStatus === 'Reached Delivery Hub') {
      defaultNote = `Order reached ${location}.`;
    } else if (nextStatus === 'Picked by Delivery Partner') {
      defaultNote = deliveryPartnerName
        ? `Picked up by delivery partner ${deliveryPartnerName}${deliveryPartnerPhone ? ` (${deliveryPartnerPhone})` : ''}.`
        : 'Order picked up by delivery partner for doorstep delivery.';
    }
    const note = String(body.note || defaultNote).trim();

    const history = JSON.parse(order.status_history || '[]');
    history.push({
      status: nextStatus,
      timestamp: nowTimestamp(),
      location,
      note
    });

    let nextPaymentStatus = order.payment_status;
    if (nextStatus === 'Delivered' && order.payment_method === 'COD') {
      nextPaymentStatus = 'Paid';
    }

    db.prepare(`
      UPDATE orders
      SET status = ?, courier_name = ?, awb_number = ?, current_location = ?,
          delivery_partner_name = ?, delivery_partner_phone = ?,
          estimated_delivery = ?, payment_status = ?, status_history = ?
      WHERE id = ?
    `).run(
      nextStatus,
      courierName,
      awbNumber,
      location,
      deliveryPartnerName,
      deliveryPartnerPhone,
      estimatedDelivery,
      nextPaymentStatus,
      JSON.stringify(history),
      order.id
    );

    const updated = formatOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id));
    broadcastOrderUpdate(updated);
    return sendJson(res, 200, { order: updated });
  }

  // ADMIN: Update product stock
  const adminStockMatch = pathname.match(/^\/api\/admin\/products\/(\d+)\/stock$/);
  if (adminStockMatch && method === 'PATCH') {
    if (!isAdminAuthenticated(req)) {
      return sendJson(res, 401, { error: 'Admin sign in required.' });
    }
    const pid = Number(adminStockMatch[1]);
    const body = await readJsonBody(req);
    const stock = Math.max(0, Number(body.stock) || 0);
    db.prepare('UPDATE products SET stock = ? WHERE id = ?').run(stock, pid);
    return sendJson(res, 200, { ok: true, id: pid, stock });
  }

  return sendJson(res, 404, { error: 'API route not found.' });
}

function serveStatic(req, res, pathname) {
  let reqPath = pathname === '/' ? '/index.html' : pathname === '/admin' ? '/admin.html' : pathname;
  try {
    reqPath = decodeURIComponent(reqPath);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  const safePath = path.normalize(path.join(PUBLIC_DIR, reqPath));
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.stat(safePath, (err, stat) => {
    if (err || !stat.isFile()) {
      const indexFile = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(indexFile, (idxErr, content) => {
        if (idxErr) {
          res.writeHead(404);
          return res.end('Not Found');
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(content);
      });
      return;
    }

    const ext = path.extname(safePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isImage = ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp' || ext === '.svg';
    const cacheControl = isImage ? 'public, max-age=86400' : 'public, max-age=60';
    const isCompressible = ext === '.html' || ext === '.css' || ext === '.js' || ext === '.json' || ext === '.svg';
    const acceptGzip = String(req.headers['accept-encoding'] || '').includes('gzip');

    if (isCompressible && acceptGzip) {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Encoding': 'gzip',
        'Cache-Control': cacheControl
      });
      fs.createReadStream(safePath).pipe(zlib.createGzip()).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': cacheControl
      });
      fs.createReadStream(safePath).pipe(res);
    }
  });
}

function createAppServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }
      serveStatic(req, res, url.pathname);
    } catch (err) {
      console.error('Server error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: err.message || 'Internal server error' });
      }
    }
  });
}

if (require.main === module) {
  const os = require('node:os');
  const server = createAppServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`${SHOP_NAME} storefront running at http://127.0.0.1:${PORT}`);
    const nets = os.networkInterfaces();
    for (const list of Object.values(nets)) {
      for (const iface of list) {
        if (iface.family === 'IPv4' && !iface.internal) {
          console.log(`Mobile / LAN URL: http://${iface.address}:${PORT}`);
        }
      }
    }
  });
}

module.exports = { createAppServer };
