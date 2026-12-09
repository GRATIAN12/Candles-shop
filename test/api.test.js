const test = require('node:test');
const assert = require('node:assert/strict');
const { createAppServer } = require('../server');
const { db } = require('../db');

let server;
let baseUrl;
const createdTestEmails = [];

test.before(async () => {
  server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  for (const email of createdTestEmails) {
    db.prepare('DELETE FROM orders WHERE customer_email = ?').run(email);
    db.prepare('DELETE FROM users WHERE email = ?').run(email);
  }
  db.prepare('DELETE FROM reviews WHERE title = ?').run('Automated test rave review');

  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

async function jsonReq(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const body = await res.json();
  return { status: res.status, headers: res.headers, body };
}

test('serves Velvet Flames homepage, admin portal, health, images, and dynamic UPI QR', async () => {
  const health = await jsonReq('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.service, 'Velvet Flames');

  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.ok(html.includes('Velvet Flames'));

  const adminPage = await fetch(`${baseUrl}/admin.html`);
  assert.equal(adminPage.status, 200);
  const adminHtml = await adminPage.text();
  assert.ok(adminHtml.includes('Velvet Flames'));

  const img = await fetch(`${baseUrl}/images/hero-candles.jpg`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');

  const badQr = await jsonReq('/api/upi-qr?amount=0');
  assert.equal(badQr.status, 400);

  const qr = await jsonReq('/api/upi-qr?amount=899');
  assert.equal(qr.status, 200);
  assert.ok(qr.body.qrDataUrl.startsWith('data:image/png;base64,'));
  assert.ok(qr.body.upiUri.includes('am=899.00'));
  assert.ok(qr.body.upiUri.includes('8088236759%40superyes'));
});

test('catalog supports all 4 categories, search, scent, price, rating, and sorting', async () => {
  const all = await jsonReq('/api/products');
  assert.equal(all.status, 200);
  assert.equal(all.body.products.length, 12);

  for (const cat of ['scented', 'decorative', 'hamper', 'gift']) {
    const res = await jsonReq(`/api/products?category=${cat}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.products.length, 3);
    assert.ok(res.body.products.every((p) => p.category === cat));
  }

  const searchRes = await jsonReq('/api/products?search=sandalwood');
  assert.ok(searchRes.body.products.some((p) => p.slug === 'amber-sandalwood-apothecary'));

  const cheapRes = await jsonReq('/api/products?maxPrice=800&sort=price_asc');
  assert.ok(cheapRes.body.products.every((p) => p.price <= 800));

  const ratedRes = await jsonReq('/api/products?minRating=4&sort=rating_desc');
  assert.ok(ratedRes.body.products.every((p) => p.avg_rating >= 4));
});

test('enforces validation on registration, login, checkout, reviews, and admin endpoints', async () => {
  const badName = await jsonReq('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'A', email: 'valid@example.com', password: 'Password123' })
  });
  assert.equal(badName.status, 400);

  const badEmail = await jsonReq('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Tester', email: 'not-an-email', password: 'Password123' })
  });
  assert.equal(badEmail.status, 400);

  const badPhone = await jsonReq('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Tester', email: 'valid@example.com', phone: '123', password: 'Password123' })
  });
  assert.equal(badPhone.status, 400);

  const badPass = await jsonReq('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Tester', email: 'valid@example.com', password: '123' })
  });
  assert.equal(badPass.status, 400);

  const badLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'missing@example.com', password: 'wrong' })
  });
  assert.equal(badLogin.status, 401);

  const unauthAdmin = await jsonReq('/api/admin/orders');
  assert.equal(unauthAdmin.status, 401);

  const badAdminLogin = await jsonReq('/api/admin/login', {
    method: 'POST',
    body: JSON.stringify({ password: 'wrong-admin-password' })
  });
  assert.equal(badAdminLogin.status, 401);

  const badReview = await jsonReq('/api/products/1/reviews', {
    method: 'POST',
    body: JSON.stringify({ reviewer_name: 'Tester', rating: 6, title: 'Hi', comment: 'short' })
  });
  assert.equal(badReview.status, 400);

  const missingTrack = await jsonReq('/api/orders/track/LUM-0000-0000');
  assert.equal(missingTrack.status, 404);
});

test('full end-to-end flow: auth, cart, wishlist, UPI/COD checkout, Ekart tracking, cancel, and reviews', async () => {
  const email = `test_${Date.now()}@example.com`;
  createdTestEmails.push(email);

  const reg = await jsonReq('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Riya Tester',
      email,
      phone: '9876543211',
      password: 'Password123',
      guestCart: [{ productId: 1, quantity: 2 }],
      guestWishlist: [2]
    })
  });
  assert.equal(reg.status, 201);
  assert.ok(reg.body.token);
  assert.equal(reg.body.cart.length, 1);
  assert.equal(reg.body.cart[0].quantity, 2);
  assert.equal(reg.body.wishlist.length, 1);

  // Duplicate email rejected
  const dupReg = await jsonReq('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Riya Tester', email, password: 'Password123' })
  });
  assert.equal(dupReg.status, 409);

  const authHeader = { Authorization: `Bearer ${reg.body.token}` };

  // Cart & wishlist checks
  const addCart = await jsonReq('/api/cart', {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({ productId: 4, quantity: 1 })
  });
  assert.equal(addCart.status, 200);
  assert.equal(addCart.body.cart.length, 2);

  const wishToggle = await jsonReq('/api/wishlist/toggle', {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({ productId: 3 })
  });
  assert.equal(wishToggle.status, 200);
  assert.equal(wishToggle.body.saved, true);

  // Reject bad PIN code & unpaid UPI orders
  const badPin = await jsonReq('/api/orders', {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({
      customerName: 'Riya Tester',
      customerEmail: email,
      customerPhone: '9876543211',
      shippingAddress: '14 Lotus Residency, MG Road',
      city: 'Jaipur',
      pincode: '12',
      paymentMethod: 'COD'
    })
  });
  assert.equal(badPin.status, 400);

  const unpaidUpi = await jsonReq('/api/orders', {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({
      customerName: 'Riya Tester',
      customerEmail: email,
      customerPhone: '9876543211',
      shippingAddress: '14 Lotus Residency, MG Road',
      city: 'Jaipur',
      pincode: '302001',
      paymentMethod: 'UPI',
      upiId: 'riya@okaxis'
    })
  });
  assert.equal(unpaidUpi.status, 400);

  const badUtr = await jsonReq('/api/orders', {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({
      customerName: 'Riya Tester',
      customerEmail: email,
      customerPhone: '9876543211',
      shippingAddress: '14 Lotus Residency, MG Road',
      city: 'Jaipur',
      pincode: '302001',
      paymentMethod: 'UPI',
      upiTransactionId: '123',
      paymentConfirmed: true
    })
  });
  assert.equal(badUtr.status, 400);

  // Place verified UPI order
  const upiOrder = await jsonReq('/api/orders', {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({
      customerName: 'Riya Tester',
      customerEmail: email,
      customerPhone: '9876543211',
      shippingAddress: '14 Lotus Residency, MG Road',
      city: 'Jaipur',
      pincode: '302001',
      paymentMethod: 'UPI',
      upiId: 'riya@okaxis',
      upiTransactionId: '412345678901',
      paymentConfirmed: true,
      couponCode: 'GLOW10'
    })
  });
  assert.equal(upiOrder.status, 201);
  assert.equal(upiOrder.body.order.payment_method, 'UPI');
  assert.equal(upiOrder.body.order.payment_status, 'UTR Submitted (Verifying)');
  assert.equal(upiOrder.body.order.upi_transaction_id, '412345678901');
  assert.ok(upiOrder.body.order.awb_number.startsWith('EKRT'));
  assert.ok(upiOrder.body.order.order_number.startsWith('LUM-'));

  // Admin logs in, verifies UPI payment, and pushes Ekart tracking updates
  const adminLogin = await jsonReq('/api/admin/login', {
    method: 'POST',
    body: JSON.stringify({ password: process.env.ADMIN_PASSWORD || 'LumiAdmin@2026' })
  });
  assert.equal(adminLogin.status, 200);
  const adminHeader = { Authorization: `Bearer ${adminLogin.body.token}` };

  const verifyUpi = await jsonReq(`/api/admin/orders/${upiOrder.body.order.order_number}/verify-payment`, {
    method: 'POST',
    headers: adminHeader,
    body: JSON.stringify({ action: 'approve' })
  });
  assert.equal(verifyUpi.status, 200);
  assert.equal(verifyUpi.body.order.payment_status, 'Paid');

  // Place COD order & advance tracking through all Ekart stages until Delivered
  const codOrder = await jsonReq('/api/orders', {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({
      customerName: 'Riya Tester',
      customerEmail: email,
      customerPhone: '9876543211',
      shippingAddress: '14 Lotus Residency, MG Road',
      city: 'Jaipur',
      pincode: '302001',
      paymentMethod: 'COD',
      items: [{ productId: 5, quantity: 1 }]
    })
  });
  assert.equal(codOrder.status, 201);
  assert.equal(codOrder.body.order.payment_method, 'COD');
  assert.equal(codOrder.body.order.payment_status, 'Pending on Delivery');

  const orderNo = codOrder.body.order.order_number;

  // Connect to live SSE tracking stream and verify real-time push on Admin update
  const sseAbort = new AbortController();
  const sseRes = await fetch(`${baseUrl}/api/orders/track/${orderNo}/stream`, {
    signal: sseAbort.signal
  });
  assert.equal(sseRes.status, 200);
  assert.ok(sseRes.headers.get('content-type').includes('text/event-stream'));

  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';

  async function readUntil(substr) {
    const deadline = Date.now() + 3000;
    while (!sseBuffer.includes(substr) && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
    }
    assert.ok(sseBuffer.includes(substr), `Expected SSE stream to include ${substr}`);
  }

  await readUntil('"status":"Order Confirmed"');

  const packRes = await jsonReq(`/api/admin/orders/${orderNo}/confirm-and-pack`, {
    method: 'POST',
    headers: adminHeader
  });
  assert.equal(packRes.status, 200);
  assert.equal(packRes.body.order.status, 'Order Packed');
  await readUntil('"status":"Order Packed"');

  const hubRes = await jsonReq(`/api/admin/orders/${orderNo}/update-tracking`, {
    method: 'POST',
    headers: adminHeader,
    body: JSON.stringify({ status: 'Reached Delivery Hub', location: 'Jaipur Delivery Hub' })
  });
  assert.equal(hubRes.status, 200);
  await readUntil('"status":"Reached Delivery Hub"');

  // Cannot cancel once order reached delivery hub
  const cancelAtHub = await jsonReq(`/api/orders/track/${orderNo}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Too late' })
  });
  assert.equal(cancelAtHub.status, 400);

  const pickRes = await jsonReq(`/api/admin/orders/${orderNo}/update-tracking`, {
    method: 'POST',
    headers: adminHeader,
    body: JSON.stringify({
      status: 'Picked by Delivery Partner',
      location: 'Out for Delivery',
      deliveryPartnerName: 'Ramesh',
      deliveryPartnerPhone: '9876543219'
    })
  });
  assert.equal(pickRes.status, 200);
  assert.equal(pickRes.body.order.delivery_partner_name, 'Ramesh');
  await readUntil('"delivery_partner_name":"Ramesh"');

  const delivRes = await jsonReq(`/api/admin/orders/${orderNo}/update-tracking`, {
    method: 'POST',
    headers: adminHeader,
    body: JSON.stringify({ status: 'Delivered', location: 'Customer Address' })
  });
  assert.equal(delivRes.status, 200);
  await readUntil('"status":"Delivered"');
  await reader.cancel().catch(() => {});
  sseAbort.abort();

  const tracked = await jsonReq(`/api/orders/track/${orderNo}`);
  assert.equal(tracked.body.order.status, 'Delivered');
  assert.equal(tracked.body.order.payment_status, 'Paid');
  assert.equal(tracked.body.order.delivery_partner_name, 'Ramesh');

  // Cannot cancel already delivered order
  const cancelDelivered = await jsonReq(`/api/orders/track/${orderNo}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Too late' })
  });
  assert.equal(cancelDelivered.status, 400);

  // Customer cancels unshipped order before dispatch
  const cancelRes = await jsonReq(`/api/orders/track/${upiOrder.body.order.order_number}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Changed delivery address' })
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.order.status, 'Cancelled');
  assert.equal(cancelRes.body.order.payment_status, 'Refund Initiated');

  // Submit review & verify rating update
  const rev = await jsonReq('/api/products/1/reviews', {
    method: 'POST',
    headers: authHeader,
    body: JSON.stringify({
      rating: 5,
      title: 'Automated test rave review',
      comment: 'Warm sandalwood scent lasted all evening with clean soy burn.'
    })
  });
  assert.equal(rev.status, 201);
  assert.equal(rev.body.review.verified_purchase, 1);

  // Logout & verify session cleared
  const logout = await jsonReq('/api/auth/logout', { method: 'POST', headers: authHeader });
  assert.equal(logout.status, 200);

  const meAfterLogout = await jsonReq('/api/auth/me', { headers: authHeader });
  assert.equal(meAfterLogout.body.user, null);
});
