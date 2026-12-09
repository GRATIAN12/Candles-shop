const STAGES = [
  'Order Confirmed',
  'Order Packed',
  'Reached Delivery Hub',
  'Picked by Delivery Partner',
  'Delivered',
  'Cancelled'
];

let allOrders = [];
let activeFilter = 'all';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatINR(amount) {
  return '₹' + Number(amount || 0).toLocaleString('en-IN');
}

function showToast(msg) {
  const box = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 2800);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    credentials: 'same-origin',
    ...opts
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

function renderKPIs() {
  const totalOrders = allOrders.length;
  const revenue = allOrders
    .filter((o) => o.status !== 'Cancelled')
    .reduce((sum, o) => sum + o.total, 0);
  const pendingUpi = allOrders.filter(
    (o) => o.payment_method === 'UPI' && o.payment_status.includes('Verifying') && o.status !== 'Cancelled'
  ).length;
  const activeShipments = allOrders.filter(
    (o) => o.status !== 'Delivered' && o.status !== 'Cancelled'
  ).length;

  document.getElementById('adminKpiGrid').innerHTML = `
    <div class="kpi-card"><span>Total Orders</span><strong>${totalOrders}</strong></div>
    <div class="kpi-card"><span>Active Revenue</span><strong>${formatINR(revenue)}</strong></div>
    <div class="kpi-card"><span>UPI Awaiting Check</span><strong>${pendingUpi}</strong></div>
    <div class="kpi-card"><span>Pending Delivery</span><strong>${activeShipments}</strong></div>
  `;
}

function renderOrders() {
  const list =
    activeFilter === 'all'
      ? allOrders
      : allOrders.filter((o) => o.status === activeFilter);

  const container = document.getElementById('adminOrdersList');
  if (list.length === 0) {
    container.innerHTML = `<div class="empty-state"><h3>No orders in this stage</h3><p>New customer orders from any mobile or browser will appear here.</p></div>`;
    return;
  }

  container.innerHTML = list
    .map((o) => {
      const needsUpiCheck =
        o.payment_method === 'UPI' &&
        o.payment_status.includes('Verifying') &&
        o.status !== 'Cancelled';
      const isDelivered = o.status === 'Delivered';
      const isCancelled = o.status === 'Cancelled';

      return `
      <article class="admin-order-card" data-order="${escapeHtml(o.order_number)}">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:0.7rem;">
          <div>
            <strong style="font-size:1.15rem;">${escapeHtml(o.order_number)}</strong>
            <span style="margin-left:0.6rem;font-size:0.8rem;color:var(--ink-muted);">${escapeHtml(o.created_at)}</span>
            <div style="font-size:0.84rem;color:var(--ink-muted);margin-top:0.2rem;">
              AWB: <strong>${escapeHtml(o.awb_number || 'N/A')}</strong> &bull;
              Courier: <strong>${escapeHtml(o.courier_name || 'Ekart Logistics')}</strong> &bull;
              Hub: <strong>${escapeHtml(o.current_location || 'Velvet Flames Fulfillment Hub')}</strong>
            </div>
          </div>
          <div style="display:flex;gap:0.5rem;align-items:center;">
            <span class="status-pill ${isDelivered ? 'delivered' : isCancelled ? 'cancelled' : ''}">${escapeHtml(o.status)}</span>
            <a class="btn-outline-sm" href="/?track=${encodeURIComponent(o.order_number)}" target="_blank">Customer View</a>
          </div>
        </div>

        <div class="admin-order-grid">
          <div>
            <div style="font-size:0.88rem;margin-bottom:0.6rem;">
              <strong>${escapeHtml(o.customer_name)}</strong> &bull;
              <a href="tel:${escapeHtml(o.customer_phone)}" style="color:var(--accent);font-weight:600;">${escapeHtml(o.customer_phone)}</a><br />
              <span style="color:var(--ink-muted);">${escapeHtml(o.customer_email)}</span>
            </div>
            <div style="font-size:0.85rem;color:var(--ink-muted);margin-bottom:0.7rem;">
              ${escapeHtml(o.shipping_address)}, ${escapeHtml(o.city)} - ${escapeHtml(o.pincode)}
              ${o.gift_note ? `<div style="margin-top:0.3rem;color:var(--ink);"><strong>Gift Note:</strong> ${escapeHtml(o.gift_note)}</div>` : ''}
            </div>
            <div style="font-size:0.86rem;margin-bottom:0.7rem;">
              <strong>Items:</strong> ${o.items.map((i) => `${escapeHtml(i.product_name)} × ${i.quantity}`).join(', ')}
            </div>
            <div style="background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:0.75rem;font-size:0.84rem;">
              <div><strong>Total:</strong> ${formatINR(o.total)} &bull; <strong>Method:</strong> ${escapeHtml(o.payment_method)}</div>
              <div><strong>Payment Status:</strong> ${escapeHtml(o.payment_status)}</div>
              ${o.upi_transaction_id ? `<div><strong>UPI UTR:</strong> ${escapeHtml(o.upi_transaction_id)}</div>` : ''}
              ${
                needsUpiCheck
                  ? `<div style="display:flex;gap:0.5rem;margin-top:0.6rem;">
                      <button type="button" class="btn-primary-sm" data-verify-pay="${escapeHtml(o.order_number)}" data-action="approve">Verify UPI Paid</button>
                      <button type="button" class="btn-outline-sm" data-verify-pay="${escapeHtml(o.order_number)}" data-action="reject" style="color:var(--danger);">Flag Unpaid</button>
                    </div>`
                  : ''
              }
            </div>
          </div>

          <form class="dispatch-form" data-dispatch-form="${escapeHtml(o.order_number)}">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;">
              <strong style="font-size:0.88rem;">Push Real-Time Tracking Update</strong>
              ${
                o.status === 'Order Confirmed' || o.status === 'Order Placed'
                  ? `<button type="button" class="btn-primary-sm" data-confirm-pack="${escapeHtml(o.order_number)}">Confirm &amp; Pack Now</button>`
                  : ''
              }
            </div>
            <div class="form-row-2">
              <label class="field">
                <span>Shipment Stage</span>
                <select name="status">
                  ${STAGES.map((s) => `<option value="${escapeHtml(s)}" ${s === o.status ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
                </select>
              </label>
              <label class="field">
                <span>Current Hub / City</span>
                <input type="text" name="location" value="${escapeHtml(o.current_location || '')}" placeholder="Hub or city" />
              </label>
            </div>
            <div class="form-row-2">
              <label class="field">
                <span>Delivery Partner Name</span>
                <input type="text" name="deliveryPartnerName" value="${escapeHtml(o.delivery_partner_name || '')}" placeholder="Partner name" />
              </label>
              <label class="field">
                <span>Delivery Partner Phone</span>
                <input type="tel" name="deliveryPartnerPhone" value="${escapeHtml(o.delivery_partner_phone || '')}" placeholder="Partner phone" />
              </label>
            </div>
            <div class="form-row-2">
              <label class="field">
                <span>Courier Partner</span>
                <input type="text" name="courierName" value="${escapeHtml(o.courier_name || 'Ekart Logistics')}" />
              </label>
              <label class="field">
                <span>AWB Tracking No.</span>
                <input type="text" name="awbNumber" value="${escapeHtml(o.awb_number || '')}" />
              </label>
            </div>
            <div class="form-row-2">
              <label class="field">
                <span>Est. Delivery Date</span>
                <input type="date" name="estimatedDelivery" value="${escapeHtml(o.estimated_delivery || '')}" />
              </label>
              <label class="field">
                <span>Scan Note</span>
                <input type="text" name="note" placeholder="Scan update note" />
              </label>
            </div>
            <button type="submit" class="btn-primary">Push Live Update to Customer</button>
          </form>
        </div>
      </article>
    `;
    })
    .join('');

  container.querySelectorAll('[data-verify-pay]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const orderNum = btn.dataset.verifyPay;
      const action = btn.dataset.action;
      btn.disabled = true;
      try {
        await api(`/api/admin/orders/${encodeURIComponent(orderNum)}/verify-payment`, {
          method: 'POST',
          body: JSON.stringify({ action })
        });
        showToast(`Payment updated for ${orderNum}`);
        await loadDashboardData();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-confirm-pack]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const orderNum = btn.dataset.confirmPack;
      btn.disabled = true;
      try {
        await api(`/api/admin/orders/${encodeURIComponent(orderNum)}/confirm-and-pack`, {
          method: 'POST'
        });
        showToast(`${orderNum}: Confirmed & Packed!`);
        await loadDashboardData();
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-dispatch-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const orderNum = form.dataset.dispatchForm;
      const fd = new FormData(form);
      const submitBtn = form.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      try {
        await api(`/api/admin/orders/${encodeURIComponent(orderNum)}/update-tracking`, {
          method: 'POST',
          body: JSON.stringify({
            status: fd.get('status'),
            location: fd.get('location'),
            deliveryPartnerName: fd.get('deliveryPartnerName'),
            deliveryPartnerPhone: fd.get('deliveryPartnerPhone'),
            courierName: fd.get('courierName'),
            awbNumber: fd.get('awbNumber'),
            estimatedDelivery: fd.get('estimatedDelivery'),
            note: fd.get('note')
          })
        });
        showToast(`Live tracking pushed for ${orderNum}!`);
        await loadDashboardData();
      } catch (err) {
        showToast(err.message);
        submitBtn.disabled = false;
      }
    });
  });
}

async function renderStockGrid() {
  const { products } = await api('/api/products');
  document.getElementById('adminStockGrid').innerHTML = products
    .map(
      (p) => `
    <div class="stock-card">
      <div style="font-size:0.84rem;">
        <strong>${escapeHtml(p.name)}</strong>
        <div style="color:var(--ink-muted);">${formatINR(p.price)}</div>
      </div>
      <div style="display:flex;align-items:center;gap:0.4rem;">
        <input type="number" min="0" value="${p.stock}" data-stock-input="${p.id}" style="width:66px;padding:0.35rem;border:1px solid var(--border);border-radius:8px;" />
        <button type="button" class="btn-outline-sm" data-save-stock="${p.id}">Save</button>
      </div>
    </div>
  `
    )
    .join('');

  document.querySelectorAll('[data-save-stock]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.saveStock;
      const val = Number(document.querySelector(`[data-stock-input="${id}"]`).value);
      try {
        await api(`/api/admin/products/${id}/stock`, {
          method: 'PATCH',
          body: JSON.stringify({ stock: val })
        });
        showToast('Stock updated');
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

async function loadDashboardData() {
  const res = await api('/api/admin/orders');
  allOrders = res.orders || [];
  renderKPIs();
  renderOrders();
  await renderStockGrid();
}

async function bootAdmin() {
  try {
    const me = await api('/api/admin/me');
    if (me.authenticated) {
      document.getElementById('adminLoginSection').hidden = true;
      document.getElementById('adminDashboardSection').hidden = false;
      document.getElementById('adminRefreshBtn').hidden = false;
      document.getElementById('adminLogoutBtn').hidden = false;
      await loadDashboardData();
      return;
    }
  } catch {
    // not signed in
  }
  document.getElementById('adminLoginSection').hidden = false;
  document.getElementById('adminDashboardSection').hidden = true;
  document.getElementById('adminRefreshBtn').hidden = true;
  document.getElementById('adminLogoutBtn').hidden = true;
}

document.getElementById('adminLoginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('adminLoginError');
  errEl.hidden = true;
  const fd = new FormData(e.target);
  try {
    await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password: fd.get('password') })
    });
    await bootAdmin();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.hidden = false;
  }
});

document.getElementById('adminLogoutBtn').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST' });
  await bootAdmin();
});

document.getElementById('adminRefreshBtn').addEventListener('click', () => {
  loadDashboardData().then(() => showToast('Refreshed'));
});

document.getElementById('adminStatusTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.cat-tab');
  if (!btn) return;
  activeFilter = btn.dataset.filter;
  document.querySelectorAll('#adminStatusTabs .cat-tab').forEach((b) => {
    b.classList.toggle('active', b === btn);
  });
  renderOrders();
});

bootAdmin();
