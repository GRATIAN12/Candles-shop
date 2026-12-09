const STORAGE_CART = 'lumiveda_guest_cart_v1';
const STORAGE_WISH = 'lumiveda_guest_wish_v1';
const STORAGE_RECENT_ORDERS = 'lumiveda_recent_orders_v1';

const ORDER_STAGES = [
  'Order Confirmed',
  'Order Packed',
  'Reached Delivery Hub',
  'Picked by Delivery Partner',
  'Delivered'
];

let activeTrackEventSource = null;

const state = {
  user: null,
  allProducts: [],
  filteredProducts: [],
  cart: [],       // [{ product_id, quantity, name, price, original_price, image, category, weight, stock }]
  wishlist: [],   // [{ product_id, name, price, original_price, image, category, short_desc, weight, stock }]
  couponCode: '',
  filters: {
    category: 'all',
    search: '',
    scent: 'all',
    maxPrice: 3000,
    minRating: 0,
    sort: 'featured'
  },
  activeProductId: null,
  selectedPayment: 'UPI'
};

// ---------- Helpers ----------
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

function categoryLabel(cat) {
  const map = {
    scented: 'Scented',
    decorative: 'Decorative',
    hamper: 'Hamper',
    gift: 'Gift Candle'
  };
  return map[cat] || cat;
}

function renderStars(rating) {
  const rounded = Math.round(Number(rating) || 0);
  let out = '';
  for (let i = 1; i <= 5; i += 1) {
    out += i <= rounded ? '★' : '☆';
  }
  return out;
}

function showToast(message) {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 2800);
}

async function api(url, options = {}) {
  const opts = {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    credentials: 'same-origin',
    ...options
  };
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function readGuestCartRaw() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_CART) || '[]');
  } catch {
    return [];
  }
}

function readGuestWishRaw() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_WISH) || '[]');
  } catch {
    return [];
  }
}

function saveGuestCartFromState() {
  const minimal = state.cart.map((c) => ({ productId: c.product_id, quantity: c.quantity }));
  localStorage.setItem(STORAGE_CART, JSON.stringify(minimal));
}

function saveGuestWishFromState() {
  const ids = state.wishlist.map((w) => w.product_id);
  localStorage.setItem(STORAGE_WISH, JSON.stringify(ids));
}

function hydrateGuestCollections() {
  if (state.user) return;
  const rawCart = readGuestCartRaw();
  const rawWish = readGuestWishRaw();

  state.cart = rawCart
    .map((item) => {
      const p = state.allProducts.find((prod) => prod.id === Number(item.productId));
      if (!p) return null;
      return {
        product_id: p.id,
        quantity: Math.max(1, Math.min(10, Number(item.quantity) || 1)),
        name: p.name,
        price: p.price,
        original_price: p.original_price,
        image: p.image,
        category: p.category,
        weight: p.weight,
        stock: p.stock
      };
    })
    .filter(Boolean);

  state.wishlist = rawWish
    .map((id) => {
      const p = state.allProducts.find((prod) => prod.id === Number(id));
      if (!p) return null;
      return {
        product_id: p.id,
        name: p.name,
        price: p.price,
        original_price: p.original_price,
        image: p.image,
        category: p.category,
        short_desc: p.short_desc,
        weight: p.weight,
        stock: p.stock
      };
    })
    .filter(Boolean);
}

// ---------- Drawer / Modal Management ----------
function closeAllOverlays() {
  document.getElementById('backdrop').hidden = true;
  document.querySelectorAll('.drawer, .modal').forEach((el) => {
    el.hidden = true;
  });
}

function openOverlay(id) {
  closeAllOverlays();
  document.getElementById('backdrop').hidden = false;
  document.getElementById(id).hidden = false;
}

// ---------- Rendering: Account Header ----------
function renderAccountHeader() {
  const wrap = document.getElementById('accountWrap');
  const myOrdersChip = document.getElementById('viewMyOrdersChip');

  if (!state.user) {
    wrap.innerHTML = `
      <div class="account-auth-btns">
        <button type="button" class="btn-outline-sm" id="openLoginBtn">Sign In</button>
        <button type="button" class="btn-primary-sm" id="openRegisterBtn">Sign Up</button>
      </div>
    `;
    document.getElementById('openLoginBtn').addEventListener('click', openLoginModal);
    document.getElementById('openRegisterBtn').addEventListener('click', openRegisterModal);
    if (myOrdersChip) myOrdersChip.hidden = true;
    return;
  }

  if (myOrdersChip) myOrdersChip.hidden = false;
  const initials = state.user.name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  wrap.innerHTML = `
    <button type="button" class="account-pill" id="accountMenuBtn">
      <span class="account-avatar">${escapeHtml(initials)}</span>
      <span>${escapeHtml(state.user.name.split(' ')[0])}</span>
    </button>
    <div class="account-dropdown" id="accountDropdown" hidden>
      <div class="account-dropdown-head">
        <strong>${escapeHtml(state.user.name)}</strong>
        <span>${escapeHtml(state.user.email)}</span>
      </div>
      <button type="button" class="dropdown-item" id="ddOrdersBtn">My Orders</button>
      <button type="button" class="dropdown-item" id="ddWishBtn">Saved Wishlist</button>
      <button type="button" class="dropdown-item danger" id="ddLogoutBtn">Sign Out</button>
    </div>
  `;

  const menuBtn = document.getElementById('accountMenuBtn');
  const dropdown = document.getElementById('accountDropdown');
  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    dropdown.hidden = !dropdown.hidden;
  });
  document.getElementById('ddOrdersBtn').addEventListener('click', () => {
    dropdown.hidden = true;
    openMyOrdersModal();
  });
  document.getElementById('ddWishBtn').addEventListener('click', () => {
    dropdown.hidden = true;
    renderWishlistDrawer();
    openOverlay('wishlistDrawer');
  });
  document.getElementById('ddLogoutBtn').addEventListener('click', handleLogout);
}

// ---------- Rendering: Product Cards ----------
function isWishlisted(productId) {
  return state.wishlist.some((w) => w.product_id === productId);
}

function createProductCardHTML(p) {
  const wishActive = isWishlisted(p.id);
  const discountPct =
    p.original_price && p.original_price > p.price
      ? Math.round(((p.original_price - p.price) / p.original_price) * 100)
      : 0;
  const topNotes = Array.isArray(p.notes) ? p.notes.slice(0, 2) : [];

  return `
    <article class="product-card" data-product-id="${p.id}">
      <div class="product-media" data-open-product="${p.id}">
        <img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" loading="lazy" />
        ${p.badge ? `<span class="product-badge">${escapeHtml(p.badge)}</span>` : ''}
        <button type="button" class="wish-toggle ${wishActive ? 'active' : ''}" data-toggle-wish="${p.id}" aria-label="Toggle wishlist">
          ${wishActive ? '♥' : '♡'}
        </button>
        <span class="quick-view-pill">Quick View</span>
      </div>
      <div class="product-body">
        <div class="product-meta">
          <span>${escapeHtml(categoryLabel(p.category))}</span>
          <span>${escapeHtml(p.burn_time)}</span>
        </div>
        <h3 class="product-title" data-open-product="${p.id}">${escapeHtml(p.name)}</h3>
        <div class="product-rating-row">
          <span class="stars">${renderStars(p.avg_rating)}</span>
          <strong>${p.avg_rating ? p.avg_rating.toFixed(1) : 'New'}</strong>
          <span style="color:var(--ink-muted)">(${p.review_count})</span>
        </div>
        ${topNotes.length ? `<div class="product-notes-mini">${topNotes.map((n) => `<span>${escapeHtml(n)}</span>`).join('')}</div>` : ''}
        <p class="product-short">${escapeHtml(p.short_desc)}</p>
        <div class="product-price-row">
          <span class="price-current">${formatINR(p.price)}</span>
          ${p.original_price ? `<span class="price-mrp">${formatINR(p.original_price)}</span>` : ''}
          ${discountPct > 0 ? `<span class="price-off">${discountPct}% OFF</span>` : ''}
        </div>
        <div class="product-actions">
          <button type="button" class="btn-outline-sm" data-open-product="${p.id}">Details</button>
          <button type="button" class="btn-primary" data-add-cart="${p.id}">Add to Cart</button>
        </div>
      </div>
    </article>
  `;
}

function renderFeatured() {
  const featured = state.allProducts.filter((p) => p.featured).slice(0, 6);
  document.getElementById('featuredGrid').innerHTML = featured.map(createProductCardHTML).join('');
}

function applyFiltersAndRenderCatalog() {
  const { category, search, scent, maxPrice, minRating, sort } = state.filters;
  let list = [...state.allProducts];

  if (category !== 'all') {
    list = list.filter((p) => p.category === category);
  }
  if (scent !== 'all') {
    list = list.filter((p) => p.scent_family === scent);
  }
  if (maxPrice < 3000) {
    list = list.filter((p) => p.price <= maxPrice);
  }
  if (minRating > 0) {
    list = list.filter((p) => p.avg_rating >= minRating);
  }
  if (search.trim()) {
    const q = search.trim().toLowerCase();
    list = list.filter((p) =>
      [p.name, p.category, p.scent_family, p.short_desc, p.description, ...p.notes]
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }

  switch (sort) {
    case 'price_asc':
      list.sort((a, b) => a.price - b.price);
      break;
    case 'price_desc':
      list.sort((a, b) => b.price - a.price);
      break;
    case 'rating_desc':
      list.sort((a, b) => b.avg_rating - a.avg_rating || b.review_count - a.review_count);
      break;
    case 'newest':
      list.sort((a, b) => b.id - a.id);
      break;
    default:
      list.sort((a, b) => Number(b.featured) - Number(a.featured) || b.avg_rating - a.avg_rating);
  }

  state.filteredProducts = list;
  const grid = document.getElementById('catalogGrid');
  const empty = document.getElementById('catalogEmptyState');
  const countText = document.getElementById('catalogCountText');
  const resetBtn = document.getElementById('resetFiltersBtn');

  const isFiltered =
    category !== 'all' || scent !== 'all' || maxPrice < 3000 || minRating > 0 || search.trim() !== '';
  resetBtn.hidden = !isFiltered;

  countText.textContent = `Showing ${list.length} of ${state.allProducts.length} artisan candles`;

  if (list.length === 0) {
    grid.innerHTML = '';
    empty.hidden = false;
  } else {
    empty.hidden = true;
    grid.innerHTML = list.map(createProductCardHTML).join('');
  }
}

function updateCategoryUI(cat) {
  state.filters.category = cat;
  document.querySelectorAll('.cat-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cat === cat);
  });
  applyFiltersAndRenderCatalog();
}

function resetAllFilters() {
  state.filters = {
    category: 'all',
    search: '',
    scent: 'all',
    maxPrice: 3000,
    minRating: 0,
    sort: 'featured'
  };
  document.getElementById('searchInput').value = '';
  document.getElementById('scentFilter').value = 'all';
  document.getElementById('priceRangeFilter').value = '3000';
  document.getElementById('priceCapLabel').textContent = '₹3,000';
  document.getElementById('ratingFilter').value = '0';
  document.getElementById('sortFilter').value = 'featured';
  updateCategoryUI('all');
}

// ---------- Badges & Cart / Wishlist Actions ----------
function updateBadges() {
  const totalCartQty = state.cart.reduce((sum, item) => sum + item.quantity, 0);
  document.getElementById('cartBadge').textContent = String(totalCartQty);
  document.getElementById('wishlistBadge').textContent = String(state.wishlist.length);
}

async function addToCart(productId, quantity = 1) {
  const product = state.allProducts.find((p) => p.id === productId);
  if (!product) return;

  if (state.user) {
    try {
      const data = await api('/api/cart', {
        method: 'POST',
        body: JSON.stringify({ productId, quantity })
      });
      state.cart = data.cart;
    } catch (err) {
      showToast(err.message);
      return;
    }
  } else {
    const existing = state.cart.find((c) => c.product_id === productId);
    if (existing) {
      existing.quantity = Math.min(10, existing.quantity + quantity);
    } else {
      state.cart.unshift({
        product_id: product.id,
        quantity,
        name: product.name,
        price: product.price,
        original_price: product.original_price,
        image: product.image,
        category: product.category,
        weight: product.weight,
        stock: product.stock
      });
    }
    saveGuestCartFromState();
  }

  updateBadges();
  renderCartDrawer();
  showToast(`Added "${product.name}" to your bag`);
}

async function updateCartQty(productId, nextQty) {
  if (state.user) {
    try {
      const data = await api(`/api/cart/${productId}`, {
        method: 'PATCH',
        body: JSON.stringify({ quantity: nextQty })
      });
      state.cart = data.cart;
    } catch (err) {
      showToast(err.message);
      return;
    }
  } else {
    if (nextQty <= 0) {
      state.cart = state.cart.filter((c) => c.product_id !== productId);
    } else {
      const item = state.cart.find((c) => c.product_id === productId);
      if (item) item.quantity = Math.min(10, nextQty);
    }
    saveGuestCartFromState();
  }
  updateBadges();
  renderCartDrawer();
}

async function toggleWishlist(productId) {
  const product = state.allProducts.find((p) => p.id === productId);
  if (!product) return;

  let saved = false;
  if (state.user) {
    try {
      const data = await api('/api/wishlist/toggle', {
        method: 'POST',
        body: JSON.stringify({ productId })
      });
      state.wishlist = data.wishlist;
      saved = data.saved;
    } catch (err) {
      showToast(err.message);
      return;
    }
  } else {
    const exists = state.wishlist.some((w) => w.product_id === productId);
    if (exists) {
      state.wishlist = state.wishlist.filter((w) => w.product_id !== productId);
      saved = false;
    } else {
      state.wishlist.unshift({
        product_id: product.id,
        name: product.name,
        price: product.price,
        original_price: product.original_price,
        image: product.image,
        category: product.category,
        short_desc: product.short_desc,
        weight: product.weight,
        stock: product.stock
      });
      saved = true;
    }
    saveGuestWishFromState();
  }

  updateBadges();
  renderFeatured();
  applyFiltersAndRenderCatalog();
  renderWishlistDrawer();
  if (state.activeProductId === productId) {
    const btn = document.querySelector(`[data-detail-wish="${productId}"]`);
    if (btn) btn.textContent = saved ? '♥ Saved in Wishlist' : '♡ Save to Wishlist';
  }
  showToast(saved ? `Saved "${product.name}" to wishlist` : `Removed "${product.name}" from wishlist`);
}

function computeTotals(paymentMethod = state.selectedPayment) {
  const subtotal = state.cart.reduce((sum, i) => sum + i.price * i.quantity, 0);
  const code = state.couponCode.trim().toUpperCase();
  let discount = 0;
  if (code === 'GLOW10') discount = Math.round(subtotal * 0.1);
  else if (code === 'WELCOME15') discount = Math.min(500, Math.round(subtotal * 0.15));

  const afterDiscount = Math.max(0, subtotal - discount);
  const baseShipping = afterDiscount === 0 ? 0 : afterDiscount >= 999 ? 0 : 79;
  const codFee = paymentMethod === 'COD' && afterDiscount > 0 ? 29 : 0;
  const total = afterDiscount + baseShipping + codFee;
  return { subtotal, discount, afterDiscount, baseShipping, codFee, total };
}

function renderCartDrawer() {
  const listEl = document.getElementById('cartItemsList');
  const footerEl = document.getElementById('cartFooter');
  const countEl = document.getElementById('cartDrawerCount');
  const meterText = document.getElementById('shippingMeterText');
  const meterFill = document.getElementById('shippingMeterFill');

  const totalQty = state.cart.reduce((sum, i) => sum + i.quantity, 0);
  countEl.textContent = `${totalQty} ${totalQty === 1 ? 'item' : 'items'}`;

  const { subtotal, discount, afterDiscount, baseShipping } = computeTotals('UPI');
  const progress = Math.min(100, Math.round((afterDiscount / 999) * 100));
  meterFill.style.width = `${progress}%`;

  if (afterDiscount === 0) {
    meterText.textContent = 'Complimentary shipping on orders above ₹999';
  } else if (afterDiscount >= 999) {
    meterText.textContent = 'You unlocked FREE standard delivery!';
  } else {
    meterText.textContent = `Add ${formatINR(999 - afterDiscount)} more for FREE shipping`;
  }

  if (state.cart.length === 0) {
    footerEl.hidden = true;
    listEl.innerHTML = `
      <div class="empty-state" style="margin-top:2rem;">
        <h3>Your candle bag is empty</h3>
        <p>Explore our scented jars, decorative sculptures, and gift hampers.</p>
        <button type="button" class="btn-primary" id="emptyCartShopBtn">Browse Candles</button>
      </div>
    `;
    document.getElementById('emptyCartShopBtn').addEventListener('click', () => {
      closeAllOverlays();
      document.getElementById('catalog').scrollIntoView({ behavior: 'smooth' });
    });
    return;
  }

  footerEl.hidden = false;
  listEl.innerHTML = state.cart
    .map(
      (item) => `
      <div class="drawer-item">
        <img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.name)}" />
        <div>
          <div class="drawer-item-title">${escapeHtml(item.name)}</div>
          <div class="drawer-item-meta">${escapeHtml(categoryLabel(item.category))} &bull; ${formatINR(item.price)}</div>
          <div>
            <span class="qty-controls">
              <button type="button" data-cart-dec="${item.product_id}" aria-label="Decrease quantity">&minus;</button>
              <span>${item.quantity}</span>
              <button type="button" data-cart-inc="${item.product_id}" aria-label="Increase quantity">+</button>
            </span>
            <button type="button" class="remove-link" data-cart-rm="${item.product_id}">Remove</button>
          </div>
        </div>
      </div>
    `
    )
    .join('');

  const summaryLines = document.getElementById('cartSummaryLines');
  summaryLines.innerHTML = `
    <div class="summary-line"><span>Subtotal</span><span>${formatINR(subtotal)}</span></div>
    ${discount > 0 ? `<div class="summary-line" style="color:var(--sage)"><span>Coupon (${escapeHtml(state.couponCode)})</span><span>-${formatINR(discount)}</span></div>` : ''}
    <div class="summary-line"><span>Shipping (UPI)</span><span>${baseShipping === 0 ? 'FREE' : formatINR(baseShipping)}</span></div>
    <div class="summary-line total"><span>Estimated Total</span><span>${formatINR(afterDiscount + baseShipping)}</span></div>
  `;
}

function renderWishlistDrawer() {
  const listEl = document.getElementById('wishlistItemsList');
  document.getElementById('wishlistDrawerCount').textContent = `${state.wishlist.length} saved`;

  if (state.wishlist.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state" style="margin-top:2rem;">
        <h3>No saved candles yet</h3>
        <p>Tap the heart icon on any candle to save it for later gifting or styling.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = state.wishlist
    .map(
      (item) => `
      <div class="drawer-item">
        <img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.name)}" />
        <div>
          <div class="drawer-item-title">${escapeHtml(item.name)}</div>
          <div class="drawer-item-meta">${formatINR(item.price)} &bull; ${escapeHtml(item.weight)}</div>
          <div style="display:flex;gap:0.5rem;align-items:center;margin-top:0.4rem;">
            <button type="button" class="btn-outline-sm" data-move-cart="${item.product_id}">Move to Cart</button>
            <button type="button" class="remove-link" data-wish-rm="${item.product_id}">Remove</button>
          </div>
        </div>
      </div>
    `
    )
    .join('');
}

// ---------- Product Detail Modal & Reviews ----------
async function openProductModal(productId) {
  state.activeProductId = productId;
  const body = document.getElementById('productModalBody');
  body.innerHTML = `<p style="padding:2rem;text-align:center;">Loading candle details...</p>`;
  openOverlay('productModal');

  try {
    const data = await api(`/api/products/${productId}`);
    const { product: p, reviews, breakdown } = data;
    const wishActive = isWishlisted(p.id);
    const totalReviews = reviews.length;

    const breakdownHTML = [5, 4, 3, 2, 1]
      .map((star) => {
        const count = breakdown[star] || 0;
        const pct = totalReviews > 0 ? Math.round((count / totalReviews) * 100) : 0;
        return `
          <div class="breakdown-row">
            <span>${star} ★</span>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
            <span style="text-align:right;color:var(--ink-muted)">${count}</span>
          </div>
        `;
      })
      .join('');

    const reviewsHTML =
      reviews.length === 0
        ? `<p style="color:var(--ink-muted)">Be the first to review this candle!</p>`
        : reviews
            .map(
              (r) => `
            <div class="review-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
                <div>
                  <span class="stars">${renderStars(r.rating)}</span>
                  <strong style="margin-left:0.4rem;">${escapeHtml(r.title)}</strong>
                </div>
                ${r.verified_purchase ? `<span class="verified-tag" style="font-size:0.75rem;">✓ Verified Buyer</span>` : ''}
              </div>
              <p style="margin:0.35rem 0;font-size:0.88rem;color:var(--ink);">${escapeHtml(r.comment)}</p>
              <div style="font-size:0.76rem;color:var(--ink-muted);">
                By <strong>${escapeHtml(r.reviewer_name)}</strong> &bull; ${escapeHtml(String(r.created_at).slice(0, 10))}
              </div>
            </div>
          `
            )
            .join('');

    body.innerHTML = `
      <div class="detail-grid">
        <div class="detail-img">
          <img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" />
        </div>
        <div>
          <span class="eyebrow">${escapeHtml(categoryLabel(p.category))} &bull; ${escapeHtml(p.scent_family)}</span>
          <h2 style="margin-bottom:0.5rem;">${escapeHtml(p.name)}</h2>
          <div class="product-rating-row">
            <span class="stars">${renderStars(p.avg_rating)}</span>
            <strong>${p.avg_rating ? p.avg_rating.toFixed(1) : 'New'}</strong>
            <span style="color:var(--ink-muted)">(${totalReviews} customer reviews)</span>
          </div>

          <div class="product-price-row" style="margin:0.8rem 0;">
            <span class="price-current" style="font-size:1.5rem;">${formatINR(p.price)}</span>
            ${p.original_price ? `<span class="price-mrp">${formatINR(p.original_price)}</span>` : ''}
          </div>

          <p style="color:var(--ink-muted);font-size:0.95rem;margin-bottom:0.85rem;">${escapeHtml(p.description)}</p>

          <div class="notes-list">
            ${p.notes.map((n) => `<span class="note-pill">${escapeHtml(n)}</span>`).join('')}
          </div>

          <div class="specs-grid">
            <div><strong>Burn Time:</strong> ${escapeHtml(p.burn_time)}</div>
            <div><strong>Net Weight:</strong> ${escapeHtml(p.weight)}</div>
            <div><strong>Stock:</strong> ${p.stock > 0 ? `${p.stock} available` : 'Out of stock'}</div>
            <div><strong>Payment:</strong> UPI &amp; COD</div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:0.7rem;align-items:center;">
            <label style="display:flex;align-items:center;gap:0.4rem;font-size:0.86rem;">
              Qty
              <select id="detailQtySelect" style="padding:0.45rem;border-radius:8px;border:1px solid var(--border);background:var(--bg);">
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="3">3</option>
                <option value="4">4</option>
                <option value="5">5</option>
              </select>
            </label>
            <button type="button" class="btn-primary" id="detailAddCartBtn">Add to Cart</button>
            <button type="button" class="btn-outline-sm" data-detail-wish="${p.id}">
              ${wishActive ? '♥ Saved in Wishlist' : '♡ Save to Wishlist'}
            </button>
          </div>
        </div>
      </div>

      <div class="reviews-section">
        <div>
          <h3>Customer Ratings</h3>
          <div style="display:flex;align-items:baseline;gap:0.6rem;margin:0.5rem 0 0.9rem;">
            <span style="font-size:2.2rem;font-weight:700;">${p.avg_rating ? p.avg_rating.toFixed(1) : '0.0'}</span>
            <span class="stars" style="font-size:1.1rem;">${renderStars(p.avg_rating)}</span>
            <span style="font-size:0.84rem;color:var(--ink-muted);">out of 5</span>
          </div>
          ${breakdownHTML}

          <form class="review-form-box" id="newReviewForm">
            <strong style="display:block;margin-bottom:0.4rem;">Write a Review</strong>
            <div class="star-picker" id="starPicker">
              ${[1, 2, 3, 4, 5]
                .map((s) => `<button type="button" class="star-pick-btn active" data-star="${s}">★</button>`)
                .join('')}
            </div>
            <input type="hidden" name="rating" id="reviewRatingInput" value="5" />
            ${
              state.user
                ? `<p style="margin:0 0 0.5rem;font-size:0.8rem;color:var(--ink-muted);">Reviewing as <strong>${escapeHtml(state.user.name)}</strong></p>`
                : `<label class="field" style="margin-bottom:0.5rem;"><span>Full Name</span><input type="text" name="reviewer_name" required placeholder="Full name" /></label>`
            }
            <label class="field" style="margin-bottom:0.5rem;">
              <span>Headline</span>
              <input type="text" name="title" required placeholder="Review headline" />
            </label>
            <label class="field" style="margin-bottom:0.65rem;">
              <span>Your Experience</span>
              <textarea name="comment" rows="3" required placeholder="Write your review"></textarea>
            </label>
            <div class="form-error" id="reviewFormError" hidden></div>
            <button type="submit" class="btn-primary btn-full">Submit Review</button>
          </form>
        </div>

        <div>
          <h3>Recent Reviews (${totalReviews})</h3>
          <div id="productReviewsList">${reviewsHTML}</div>
        </div>
      </div>
    `;

    document.getElementById('detailAddCartBtn').addEventListener('click', () => {
      const qty = Number(document.getElementById('detailQtySelect').value) || 1;
      addToCart(p.id, qty);
    });
    document.querySelector(`[data-detail-wish="${p.id}"]`).addEventListener('click', () => toggleWishlist(p.id));

    // Interactive star picker
    const starBtns = body.querySelectorAll('.star-pick-btn');
    const ratingInput = document.getElementById('reviewRatingInput');
    starBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.star);
        ratingInput.value = String(val);
        starBtns.forEach((b) => b.classList.toggle('active', Number(b.dataset.star) <= val));
      });
    });

    document.getElementById('newReviewForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('reviewFormError');
      errBox.hidden = true;
      const fd = new FormData(e.target);
      try {
        const resp = await api(`/api/products/${p.id}/reviews`, {
          method: 'POST',
          body: JSON.stringify({
            rating: Number(fd.get('rating')),
            reviewer_name: fd.get('reviewer_name') || (state.user ? state.user.name : ''),
            title: fd.get('title'),
            comment: fd.get('comment')
          })
        });
        // Refresh local product rating
        const target = state.allProducts.find((item) => item.id === p.id);
        if (target) {
          target.avg_rating = resp.avg_rating;
          target.review_count = resp.review_count;
        }
        renderFeatured();
        applyFiltersAndRenderCatalog();
        renderReviewsSpotlight();
        showToast('Thank you! Your review has been published.');
        openProductModal(p.id);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.hidden = false;
      }
    });
  } catch (err) {
    body.innerHTML = `<p style="padding:2rem;color:var(--danger);">${escapeHtml(err.message)}</p>`;
  }
}

// ---------- Separate Login & Sign Up Modals ----------
function openLoginModal() {
  document.getElementById('loginError').hidden = true;
  openOverlay('loginModal');
}

function openRegisterModal() {
  document.getElementById('registerError').hidden = true;
  openOverlay('registerModal');
}

async function handleLogout() {
  await api('/api/auth/logout', { method: 'POST' });
  state.user = null;
  state.cart = [];
  state.wishlist = [];
  hydrateGuestCollections();
  renderAccountHeader();
  updateBadges();
  renderFeatured();
  applyFiltersAndRenderCatalog();
  refreshRealOrderChips();
  showToast('Signed out');
}

// ---------- Checkout Modal (UPI & COD) ----------
function openCheckoutModal() {
  if (state.cart.length === 0) {
    showToast('Add a candle to your bag before checking out.');
    return;
  }

  state.selectedPayment = 'UPI';
  const body = document.getElementById('checkoutModalBody');
  const defaultName = state.user ? state.user.name : '';
  const defaultEmail = state.user ? state.user.email : '';
  const defaultPhone = state.user ? state.user.phone : '';

  body.innerHTML = `
    <span class="eyebrow">Secure Checkout</span>
    <h2 style="margin-bottom:1.2rem;">Delivery &amp; Payment</h2>

    <div class="checkout-grid">
      <form id="checkoutForm" style="display:flex;flex-direction:column;gap:0.85rem;">
        <div class="form-row-2">
          <label class="field">
            <span>Full Name</span>
            <input type="text" name="customerName" required value="${escapeHtml(defaultName)}" placeholder="Full name" />
          </label>
          <label class="field">
            <span>Phone Number</span>
            <input type="tel" name="customerPhone" required value="${escapeHtml(defaultPhone)}" placeholder="Phone number" />
          </label>
        </div>

        <label class="field">
          <span>Email Address</span>
          <input type="email" name="customerEmail" required value="${escapeHtml(defaultEmail)}" placeholder="Email address" />
        </label>

        <label class="field">
          <span>Street Address</span>
          <input type="text" name="shippingAddress" required placeholder="Street address" />
        </label>

        <div class="form-row-2">
          <label class="field">
            <span>City</span>
            <input type="text" name="city" required placeholder="City" />
          </label>
          <label class="field">
            <span>PIN Code</span>
            <input type="text" name="pincode" required pattern="\\d{5,6}" placeholder="PIN code" />
          </label>
        </div>

        <label class="field">
          <span>Gift Message Card (Optional)</span>
          <input type="text" name="giftNote" placeholder="Gift message" />
        </label>

        <div>
          <strong style="font-size:0.9rem;">Select Payment Method</strong>
          <div class="payment-options">
            <div class="payment-card selected" data-pay-opt="UPI">
              <strong>UPI Instant Pay</strong>
              <div style="font-size:0.78rem;color:var(--ink-muted);">GPay, PhonePe, Paytm, BHIM &bull; ₹0 fee</div>
            </div>
            <div class="payment-card" data-pay-opt="COD">
              <strong>Cash on Delivery (COD)</strong>
              <div style="font-size:0.78rem;color:var(--ink-muted);">Pay cash/UPI at doorstep &bull; +₹29 handling</div>
            </div>
          </div>

          <div class="upi-box" id="upiSection">
            <div class="upi-qr-wrap" id="upiQrBox"></div>
            <div>
              <strong style="font-size:0.92rem;">Pay via UPI Scanner or App</strong>
              <div style="font-size:0.8rem;color:var(--ink-muted);margin:0.25rem 0 0.45rem;">
                UPI ID: <strong>8088236759@superyes</strong>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:0.35rem;margin-bottom:0.5rem;">
                <span class="note-pill">Google Pay</span>
                <span class="note-pill">PhonePe</span>
                <span class="note-pill">Paytm</span>
                <span class="note-pill">BHIM</span>
              </div>
              <p style="margin:0;font-size:0.8rem;color:var(--ink-muted);">
                Click <strong>Proceed to UPI Payment</strong> below to open your payment app or scan the exact-amount QR code.
              </p>
            </div>
          </div>

          <div id="codSection" hidden style="background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:0.9rem;font-size:0.85rem;color:var(--ink-muted);">
            Pay in cash or scan our courier partner's QR code when your parcel arrives. A ₹29 COD handling fee applies.
          </div>
        </div>

        <div class="form-error" id="checkoutError" hidden></div>
        <button type="submit" class="btn-primary btn-full" id="placeOrderBtn">Proceed to UPI Payment</button>
      </form>

      <div class="checkout-summary-box" id="checkoutSummaryBox"></div>
    </div>
  `;

  openOverlay('checkoutModal');
  refreshCheckoutSummary();

  body.querySelectorAll('[data-pay-opt]').forEach((card) => {
    card.addEventListener('click', () => {
      state.selectedPayment = card.dataset.payOpt;
      body.querySelectorAll('[data-pay-opt]').forEach((c) => c.classList.toggle('selected', c === card));
      document.getElementById('upiSection').hidden = state.selectedPayment !== 'UPI';
      document.getElementById('codSection').hidden = state.selectedPayment !== 'COD';
      refreshCheckoutSummary();
    });
  });

  document.getElementById('checkoutForm').addEventListener('submit', handleCheckoutStepOne);
}

async function renderDynamicUpiQrInto(containerEl, total, imgStyle = '') {
  if (!containerEl) return;
  containerEl.innerHTML = `<div style="padding:1.5rem 0.5rem;font-size:0.82rem;color:var(--ink-muted);">Generating exact-amount QR...</div>`;
  try {
    const data = await api(`/api/upi-qr?amount=${encodeURIComponent(total)}`);
    containerEl.innerHTML = `
      <div style="font-size:0.74rem;color:var(--ink-muted);margin-bottom:0.25rem;">Scan and Pay using any UPI app</div>
      <img src="${data.qrDataUrl}" alt="UPI QR for ${formatINR(total)}" class="upi-scanner-img" style="${imgStyle}" />
      <div style="font-size:0.74rem;color:var(--ink-muted);margin-top:0.25rem;">UPI ID : ${escapeHtml(data.pa)}</div>
      <div class="upi-amount-pill">Exact Amount: ${formatINR(total)}</div>
    `;
  } catch {
    containerEl.innerHTML = `
      <img src="/images/upi-scanner.jpg" alt="Scan and Pay using any UPI app" class="upi-scanner-img" style="${imgStyle}" />
      <div class="upi-amount-pill">Pay ${formatINR(total)}</div>
    `;
  }
}

function refreshCheckoutSummary() {
  const { subtotal, discount, baseShipping, codFee, total } = computeTotals(state.selectedPayment);
  const qrBox = document.getElementById('upiQrBox');
  if (qrBox && state.selectedPayment === 'UPI') {
    renderDynamicUpiQrInto(qrBox, total);
  }

  const placeBtn = document.getElementById('placeOrderBtn');
  if (placeBtn) {
    placeBtn.textContent =
      state.selectedPayment === 'UPI' ? `Proceed to UPI Payment (${formatINR(total)})` : `Place COD Order (${formatINR(total)})`;
  }

  const summaryBox = document.getElementById('checkoutSummaryBox');
  if (!summaryBox) return;
  summaryBox.innerHTML = `
    <h3 style="margin-bottom:0.8rem;">Order Summary</h3>
    <div style="display:flex;flex-direction:column;gap:0.6rem;margin-bottom:1rem;">
      ${state.cart
        .map(
          (i) => `
        <div style="display:flex;justify-content:space-between;font-size:0.86rem;gap:0.6rem;">
          <span>${escapeHtml(i.name)} &times; ${i.quantity}</span>
          <strong>${formatINR(i.price * i.quantity)}</strong>
        </div>
      `
        )
        .join('')}
    </div>
    <div class="cart-summary-lines" style="margin-bottom:0;">
      <div class="summary-line"><span>Subtotal</span><span>${formatINR(subtotal)}</span></div>
      ${discount > 0 ? `<div class="summary-line" style="color:var(--sage)"><span>Discount (${escapeHtml(state.couponCode)})</span><span>-${formatINR(discount)}</span></div>` : ''}
      <div class="summary-line"><span>Delivery</span><span>${baseShipping === 0 ? 'FREE' : formatINR(baseShipping)}</span></div>
      ${codFee > 0 ? `<div class="summary-line"><span>COD Handling Fee</span><span>${formatINR(codFee)}</span></div>` : ''}
      <div class="summary-line total"><span>Total Payable</span><span>${formatINR(total)}</span></div>
    </div>
  `;
}

function handleCheckoutStepOne(e) {
  e.preventDefault();
  const fd = new FormData(e.target);
  const draft = {
    customerName: String(fd.get('customerName') || '').trim(),
    customerEmail: String(fd.get('customerEmail') || '').trim(),
    customerPhone: String(fd.get('customerPhone') || '').trim(),
    shippingAddress: String(fd.get('shippingAddress') || '').trim(),
    city: String(fd.get('city') || '').trim(),
    pincode: String(fd.get('pincode') || '').trim(),
    giftNote: String(fd.get('giftNote') || '').trim(),
    paymentMethod: state.selectedPayment,
    couponCode: state.couponCode,
    items: state.cart.map((c) => ({ productId: c.product_id, quantity: c.quantity }))
  };

  if (state.selectedPayment === 'COD') {
    finalizeOrderSubmission(draft);
    return;
  }

  openUpiPaymentVerificationStep(draft);
}

const UPI_PAYMENT_APPS = [
  { id: 'gpay', name: 'Google Pay', short: 'G', color: '#1A73E8', scheme: 'tez://upi/pay', androidPkg: 'com.google.android.apps.nbu.paisa.user' },
  { id: 'phonepe', name: 'PhonePe', short: 'Pe', color: '#5F259F', scheme: 'phonepe://pay', androidPkg: 'com.phonepe.app' },
  { id: 'paytm', name: 'Paytm', short: 'Pt', color: '#00BAF2', scheme: 'paytmmp://pay', androidPkg: 'net.one97.paytm' },
  { id: 'bhim', name: 'BHIM UPI', short: 'B', color: '#EA580C', scheme: 'bhim://upi/pay', androidPkg: 'in.org.npci.upiapp' },
  { id: 'any', name: 'Any UPI App', short: '₹', color: '#241C16', scheme: 'upi://pay', androidPkg: '' }
];

function buildUpiAppUrl(app, total) {
  const params = `pa=8088236759%40superyes&pn=GRATIAN%20MASCARENHAS&am=${Number(total).toFixed(2)}&cu=INR&tn=Velvet%20Flames%20Order`;
  const isAndroid = /Android/i.test(navigator.userAgent || '');
  if (isAndroid && app.androidPkg) {
    return `intent://pay?${params}#Intent;scheme=upi;package=${app.androidPkg};end`;
  }
  return `${app.scheme}?${params}`;
}

function openUpiPaymentVerificationStep(draft) {
  const { total } = computeTotals('UPI');
  const body = document.getElementById('checkoutModalBody');

  const appButtonsHTML = UPI_PAYMENT_APPS.map(
    (app) => `
      <a href="${escapeHtml(buildUpiAppUrl(app, total))}" class="upi-app-btn" data-launch-app="${app.id}">
        <span class="upi-app-dot" style="background:${app.color};">${escapeHtml(app.short)}</span>
        <span>${escapeHtml(app.name)}</span>
      </a>
    `
  ).join('');

  body.innerHTML = `
    <span class="eyebrow">Step 2 of 2 &bull; Payment Required</span>
    <h2 style="margin-bottom:0.4rem;">Complete UPI Payment</h2>
    <p style="color:var(--ink-muted);margin:0 0 1.2rem;font-size:0.9rem;">
      Your order is <strong>not confirmed yet</strong>. Choose your UPI payment app or scan the QR code to pay the exact amount <strong>${formatINR(total)}</strong>.
    </p>

    <div class="checkout-grid">
      <div class="upi-qr-wrap" style="padding:1rem;">
        <div id="step2QrContainer"></div>
        <button type="button" class="btn-outline-sm" id="copyUpiIdBtn" style="margin-top:0.75rem;">
          Copy UPI ID (8088236759@superyes)
        </button>
      </div>

      <form id="upiVerifyForm" style="display:flex;flex-direction:column;gap:0.9rem;">
        <div style="background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:0.9rem;">
          <strong style="font-size:0.86rem;">Open Payment App (${formatINR(total)} pre-filled)</strong>
          <div class="upi-apps-grid">
            ${appButtonsHTML}
          </div>
          <div class="upi-launch-status" id="upiLaunchStatus" hidden></div>
        </div>

        <label class="field">
          <span>UPI Transaction ID / UTR (Required)</span>
          <input type="text" name="upiTransactionId" id="upiTxnInput" required minlength="10" maxlength="24" pattern="[A-Za-z0-9]{10,24}" placeholder="Transaction ID / UTR" />
        </label>

        <label class="field">
          <span>Your UPI ID (Optional)</span>
          <input type="text" name="upiId" id="upiIdInput" placeholder="UPI ID" />
        </label>

        <label class="upi-qr-confirm">
          <input type="checkbox" name="paymentConfirmed" id="paymentConfirmedCheckbox" />
          <span>I confirm I have paid ${formatINR(total)} via UPI</span>
        </label>

        <div class="form-error" id="checkoutError" hidden></div>

        <button type="submit" class="btn-primary btn-full" id="placeOrderBtn">
          Verify Payment &amp; Confirm Order
        </button>
        <button type="button" class="btn-secondary btn-full" id="backToShippingBtn">
          &larr; Back to Delivery Details
        </button>
      </form>
    </div>
  `;

  renderDynamicUpiQrInto(document.getElementById('step2QrContainer'), total, 'max-width:240px;');

  body.querySelectorAll('[data-launch-app]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const appId = btn.dataset.launchApp;
      const app = UPI_PAYMENT_APPS.find((a) => a.id === appId);
      body.querySelectorAll('[data-launch-app]').forEach((b) => b.classList.toggle('active', b === btn));
      const statusEl = document.getElementById('upiLaunchStatus');
      statusEl.hidden = false;
      statusEl.innerHTML = `Opening <strong>${escapeHtml(app.name)}</strong> for <strong>${formatINR(total)}</strong>... If your device does not open the app automatically, scan the QR code on the left with ${escapeHtml(app.name)}.`;
      const targetUrl = buildUpiAppUrl(app, total);
      // Allow browser to trigger protocol/intent handler cleanly
      e.preventDefault();
      window.location.href = targetUrl;
    });
  });

  document.getElementById('copyUpiIdBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText('8088236759@superyes');
      showToast('Copied UPI ID: 8088236759@superyes');
    } catch {
      showToast('UPI ID: 8088236759@superyes');
    }
  });

  document.getElementById('backToShippingBtn').addEventListener('click', openCheckoutModal);

  document.getElementById('upiVerifyForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const errBox = document.getElementById('checkoutError');
    errBox.hidden = true;
    const fd = new FormData(e.target);
    const txn = String(fd.get('upiTransactionId') || '').trim();
    const confirmed = Boolean(fd.get('paymentConfirmed'));

    if (!/^[A-Za-z0-9]{10,24}$/.test(txn)) {
      errBox.textContent = 'Please complete your UPI payment and enter a valid 10–24 character Transaction ID / UTR.';
      errBox.hidden = false;
      return;
    }
    if (!confirmed) {
      errBox.textContent = 'Please check the box confirming you have completed the UPI payment.';
      errBox.hidden = false;
      return;
    }

    finalizeOrderSubmission({
      ...draft,
      upiId: String(fd.get('upiId') || '').trim(),
      upiTransactionId: txn,
      paymentConfirmed: true
    });
  });
}

async function finalizeOrderSubmission(payload) {
  const errBox = document.getElementById('checkoutError');
  const submitBtn = document.getElementById('placeOrderBtn');
  if (errBox) errBox.hidden = true;

  submitBtn.disabled = true;
  submitBtn.textContent =
    payload.paymentMethod === 'UPI' ? 'Verifying UPI transaction...' : 'Confirming COD order...';

  try {
    if (payload.paymentMethod === 'UPI') {
      await new Promise((r) => setTimeout(r, 550));
    }
    const { order } = await api('/api/orders', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    state.cart = [];
    state.couponCode = '';
    if (!state.user) saveGuestCartFromState();
    updateBadges();
    renderCartDrawer();
    saveRecentOrderNumber(order.order_number);
    refreshRealOrderChips();
    loadProducts();

    document.getElementById('checkoutModalBody').innerHTML = `
      <div class="order-success-box">
        <div class="success-check">✓</div>
        <span class="eyebrow">Order Confirmed</span>
        <h2 style="margin-bottom:0.5rem;">Thank you, ${escapeHtml(order.customer_name)}!</h2>
        <p style="color:var(--ink-muted);max-width:46ch;margin:0 auto 1.2rem;">
          Your order <strong>${escapeHtml(order.order_number)}</strong> has been received.
          Payment: <strong>${escapeHtml(order.payment_method)} (${escapeHtml(order.payment_status)})</strong>
          ${order.upi_transaction_id ? ` &bull; UTR: <strong>${escapeHtml(order.upi_transaction_id)}</strong>` : ''}
          &bull; Total: <strong>${formatINR(order.total)}</strong>
        </p>
        <div style="display:flex;justify-content:center;gap:0.75rem;flex-wrap:wrap;">
          <button type="button" class="btn-primary" id="trackNewOrderBtn">Track Order ${escapeHtml(order.order_number)}</button>
          <button type="button" class="btn-secondary" id="continueShopAfterOrder">Continue Shopping</button>
        </div>
      </div>
    `;

    document.getElementById('trackNewOrderBtn').addEventListener('click', () => {
      closeAllOverlays();
      document.getElementById('trackOrderInput').value = order.order_number;
      lookupOrderTracking(order.order_number);
      document.getElementById('track-section').scrollIntoView({ behavior: 'smooth' });
    });
    document.getElementById('continueShopAfterOrder').addEventListener('click', closeAllOverlays);
  } catch (err) {
    if (errBox) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
    submitBtn.disabled = false;
    submitBtn.textContent =
      payload.paymentMethod === 'UPI' ? 'Verify Payment & Confirm Order' : 'Place COD Order';
  }
}

// ---------- Real Ekart-Style Live Order Tracking ----------
function renderTrackOrderCard(order, isLiveConnected = false) {
  const card = document.getElementById('trackResultCard');
  const isCancelled = order.status === 'Cancelled';
  const stageIdx = ORDER_STAGES.indexOf(order.status);
  const isDelivered = order.status === 'Delivered';
  const canCancel =
    order.status === 'Order Confirmed' ||
    order.status === 'Order Packed' ||
    order.status === 'Order Placed' ||
    order.status === 'Packed at Atelier';

  const stepperHTML = isCancelled
    ? `<div style="background:#FDECEB;color:var(--danger);padding:0.85rem 1rem;border-radius:10px;margin:1rem 0;font-size:0.88rem;font-weight:600;">Order Cancelled &bull; ${escapeHtml(order.payment_status)}</div>`
    : ORDER_STAGES.map((stage, idx) => {
        let cls = '';
        if (idx < stageIdx || isDelivered) cls = 'done';
        else if (idx === stageIdx) cls = 'current';
        return `
          <div class="track-step ${cls}">
            <div class="step-dot">${cls === 'done' ? '✓' : idx + 1}</div>
            <div class="step-label">${escapeHtml(stage)}</div>
          </div>
        `;
      }).join('');

  const historyHTML = [...order.status_history]
    .reverse()
    .map(
      (h) => `
      <div class="history-row">
        <span class="history-time">${escapeHtml(h.timestamp)}</span>
        <div>
          <strong>${escapeHtml(h.status)}</strong>
          ${h.location ? `<span style="color:var(--accent);font-size:0.78rem;margin-left:0.4rem;">&bull; ${escapeHtml(h.location)}</span>` : ''}
          <div style="color:var(--ink-muted);">${escapeHtml(h.note)}</div>
        </div>
      </div>
    `
    )
    .join('');

  card.innerHTML = `
    <div class="track-head">
      <div>
        <span style="font-size:0.78rem;color:var(--ink-muted);text-transform:uppercase;letter-spacing:0.06em;">Order Number</span>
        <h3 style="font-size:1.5rem;">${escapeHtml(order.order_number)}</h3>
        ${isLiveConnected ? `<span class="live-badge"><span class="live-dot"></span>Live tracking connected</span>` : ''}
      </div>
      <span class="status-pill ${isDelivered ? 'delivered' : isCancelled ? 'cancelled' : ''}">${escapeHtml(order.status)}</span>
    </div>

    <div class="courier-banner">
      <span><strong>Courier:</strong> ${escapeHtml(order.courier_name || 'Ekart Logistics')}</span>
      <span><strong>AWB:</strong> ${escapeHtml(order.awb_number || 'Assigning')}</span>
      <span><strong>Current Hub:</strong> ${escapeHtml(order.current_location || 'Velvet Flames Fulfillment Hub')}</span>
      <span><strong>Delivery Partner:</strong> ${
        order.delivery_partner_name
          ? `${escapeHtml(order.delivery_partner_name)}${order.delivery_partner_phone ? ` (${escapeHtml(order.delivery_partner_phone)})` : ''}`
          : order.status === 'Picked by Delivery Partner' || order.status === 'Delivered'
          ? 'Assigned'
          : 'Will be assigned at hub'
      }</span>
    </div>

    <div class="track-stepper">${stepperHTML}</div>

    <div class="track-meta-grid">
      <div><strong>Recipient:</strong> ${escapeHtml(order.customer_name)}</div>
      <div><strong>Est. Delivery:</strong> ${escapeHtml(order.estimated_delivery)}</div>
      <div><strong>Payment:</strong> ${escapeHtml(order.payment_method)} (${escapeHtml(order.payment_status)})</div>
      <div><strong>Order Total:</strong> ${formatINR(order.total)}</div>
      ${order.upi_transaction_id ? `<div style="grid-column:1 / -1;"><strong>UPI Reference / UTR:</strong> ${escapeHtml(order.upi_transaction_id)}</div>` : ''}
      <div style="grid-column:1 / -1;"><strong>Ship To:</strong> ${escapeHtml(order.shipping_address)}, ${escapeHtml(order.city)} - ${escapeHtml(order.pincode)}</div>
    </div>

    <div style="font-size:0.84rem;margin-bottom:0.9rem;">
      <strong>Items:</strong>
      ${order.items.map((i) => `${escapeHtml(i.product_name)} (&times;${i.quantity})`).join(', ')}
    </div>

    <div style="display:flex;flex-wrap:wrap;gap:0.6rem;margin-bottom:0.4rem;">
      <button type="button" class="btn-outline-sm" id="copyTrackLinkBtn">Copy Tracking Link</button>
      ${canCancel ? `<button type="button" class="btn-outline-sm" id="cancelOrderBtn" style="color:var(--danger);border-color:#E7B8B5;">Cancel Order</button>` : ''}
    </div>

    <div class="track-history">
      <strong style="display:block;font-size:0.85rem;margin-bottom:0.5rem;">Shipment Scan History</strong>
      ${historyHTML}
    </div>
  `;

  document.getElementById('copyTrackLinkBtn').addEventListener('click', async () => {
    const shareUrl = `${window.location.origin}/?track=${encodeURIComponent(order.order_number)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Tracking link copied!');
    } catch {
      showToast(shareUrl);
    }
  });

  const cancelBtn = document.getElementById('cancelOrderBtn');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', async () => {
      cancelBtn.disabled = true;
      cancelBtn.textContent = 'Cancelling...';
      try {
        const res = await api(`/api/orders/track/${encodeURIComponent(order.order_number)}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Cancelled by customer.' })
        });
        renderTrackOrderCard(res.order, true);
        showToast(`Order ${order.order_number} cancelled.`);
      } catch (err) {
        showToast(err.message);
        cancelBtn.disabled = false;
        cancelBtn.textContent = 'Cancel Order';
      }
    });
  }
}

function connectLiveOrderStream(orderNumber) {
  if (activeTrackEventSource) {
    activeTrackEventSource.close();
    activeTrackEventSource = null;
  }
  if (typeof EventSource === 'undefined') return;

  const es = new EventSource(`/api/orders/track/${encodeURIComponent(orderNumber)}/stream`);
  activeTrackEventSource = es;

  es.addEventListener('order', (evt) => {
    try {
      const updatedOrder = JSON.parse(evt.data);
      renderTrackOrderCard(updatedOrder, true);
    } catch {
      // ignore malformed event
    }
  });

  es.onerror = () => {
    // EventSource auto-reconnects when server is reachable
  };
}

async function lookupOrderTracking(orderNumber) {
  const code = String(orderNumber || '').trim().toUpperCase();
  if (!code) return;
  if (activeTrackEventSource) {
    activeTrackEventSource.close();
    activeTrackEventSource = null;
  }

  const card = document.getElementById('trackResultCard');
  card.innerHTML = `<p style="padding:2rem;text-align:center;">Looking up ${escapeHtml(code)}...</p>`;

  try {
    const { order } = await api(`/api/orders/track/${encodeURIComponent(code)}`);
    renderTrackOrderCard(order, true);
    connectLiveOrderStream(order.order_number);
  } catch (err) {
    card.innerHTML = `
      <div class="track-placeholder">
        <h3>Order not found</h3>
        <p>${escapeHtml(err.message)}</p>
      </div>
    `;
  }
}

async function openMyOrdersModal() {
  if (!state.user) {
    openLoginModal();
    return;
  }
  const body = document.getElementById('ordersModalBody');
  body.innerHTML = `<p style="padding:2rem;text-align:center;">Loading your orders...</p>`;
  openOverlay('ordersModal');

  try {
    const { orders } = await api('/api/orders');
    if (orders.length === 0) {
      body.innerHTML = `
        <div class="empty-state">
          <h3>No orders yet</h3>
          <p>When you place an order via UPI or COD, it will appear right here with live tracking.</p>
        </div>
      `;
      return;
    }

    body.innerHTML = `
      <span class="eyebrow">Order History</span>
      <h2 style="margin-bottom:1rem;">My Orders</h2>
      <div style="display:flex;flex-direction:column;gap:0.9rem;">
        ${orders
          .map(
            (o) => `
          <div style="border:1px solid var(--border);border-radius:14px;padding:1rem;background:var(--bg);">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;">
              <strong>${escapeHtml(o.order_number)}</strong>
              <span class="status-pill ${o.status === 'Delivered' ? 'delivered' : ''}">${escapeHtml(o.status)}</span>
            </div>
            <div style="font-size:0.83rem;color:var(--ink-muted);margin:0.4rem 0;">
              ${o.items.map((i) => `${escapeHtml(i.product_name)} × ${i.quantity}`).join(', ')}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:0.55rem;font-size:0.86rem;">
              <span><strong>${formatINR(o.total)}</strong> &bull; ${escapeHtml(o.payment_method)} (${escapeHtml(o.payment_status)})</span>
              <button type="button" class="btn-outline-sm" data-jump-track="${escapeHtml(o.order_number)}">Track</button>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    `;

    body.querySelectorAll('[data-jump-track]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const num = btn.dataset.jumpTrack;
        closeAllOverlays();
        document.getElementById('trackOrderInput').value = num;
        lookupOrderTracking(num);
        document.getElementById('track-section').scrollIntoView({ behavior: 'smooth' });
      });
    });
  } catch (err) {
    body.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
  }
}

// ---------- Reviews Spotlight ----------
async function renderReviewsSpotlight() {
  const grid = document.getElementById('reviewsSpotlightGrid');
  const picks = state.allProducts.slice(0, 3);
  const cards = [];

  for (const prod of picks) {
    try {
      const detail = await api(`/api/products/${prod.id}`);
      if (detail.reviews && detail.reviews[0]) {
        cards.push({ product: prod, review: detail.reviews[0] });
      }
    } catch {
      // ignore
    }
  }

  grid.innerHTML = cards
    .map(
      ({ product, review }) => `
      <article class="testimonial-card">
        <div class="stars">${renderStars(review.rating)}</div>
        <strong>${escapeHtml(review.title)}</strong>
        <p>“${escapeHtml(review.comment)}”</p>
        <div class="testimonial-foot">
          <div>
            <strong>${escapeHtml(review.reviewer_name)}</strong>
            <div style="color:var(--ink-muted);font-size:0.75rem;">${escapeHtml(product.name)}</div>
          </div>
          <button type="button" class="chip-btn" data-open-product="${product.id}">Read Reviews</button>
        </div>
      </article>
    `
    )
    .join('');
}

// ---------- Data Boot ----------
async function loadProducts() {
  const { products } = await api('/api/products');
  state.allProducts = products;
  hydrateGuestCollections();
  renderFeatured();
  applyFiltersAndRenderCatalog();
  updateBadges();
}

async function initApp() {
  try {
    const me = await api('/api/auth/me');
    if (me.user) {
      state.user = me.user;
      state.cart = me.cart || [];
      state.wishlist = me.wishlist || [];
    }
  } catch {
    state.user = null;
  }

  renderAccountHeader();
  await loadProducts();
  renderReviewsSpotlight();
  refreshRealOrderChips();

  const urlTrack = new URLSearchParams(window.location.search).get('track');
  if (urlTrack) {
    document.getElementById('trackOrderInput').value = urlTrack;
    lookupOrderTracking(urlTrack);
    document.getElementById('track-section').scrollIntoView({ behavior: 'smooth' });
  }
}

function getLocalRecentOrders() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_RECENT_ORDERS) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveRecentOrderNumber(orderNumber) {
  if (!orderNumber) return;
  const list = getLocalRecentOrders().filter((n) => n !== orderNumber);
  list.unshift(orderNumber);
  localStorage.setItem(STORAGE_RECENT_ORDERS, JSON.stringify(list.slice(0, 5)));
}

async function refreshRealOrderChips() {
  const labelEl = document.getElementById('recentOrdersLabel');
  const chipsEl = document.getElementById('recentOrdersChips');
  const topBtn = document.getElementById('quickTrackBarBtn');

  let orderNumbers = getLocalRecentOrders();
  if (state.user) {
    try {
      const { orders } = await api('/api/orders');
      const accountNums = (orders || [])
        .map((o) => o.order_number)
        .filter((n) => n !== 'LUM-2026-1001');
      orderNumbers = [...new Set([...accountNums, ...orderNumbers])];
    } catch {
      // ignore
    }
  }

  if (topBtn) {
    if (orderNumbers.length > 0) {
      topBtn.textContent = `Track Order: ${orderNumbers[0]} →`;
      topBtn.dataset.latestOrder = orderNumbers[0];
    } else {
      topBtn.textContent = 'Track Your Order →';
      delete topBtn.dataset.latestOrder;
    }
  }

  if (chipsEl && labelEl) {
    if (orderNumbers.length > 0) {
      labelEl.hidden = false;
      chipsEl.innerHTML = orderNumbers
        .slice(0, 4)
        .map((num) => `<button type="button" class="chip-btn" data-track="${escapeHtml(num)}">${escapeHtml(num)}</button>`)
        .join(' ');
    } else {
      labelEl.hidden = true;
      chipsEl.innerHTML = '';
    }
  }
}

// ---------- Global Event Delegation ----------
document.addEventListener('click', (e) => {
  const dd = document.getElementById('accountDropdown');
  if (dd && !e.target.closest('#accountWrap')) {
    dd.hidden = true;
  }

  const openProdBtn = e.target.closest('[data-open-product]');
  if (openProdBtn) {
    openProductModal(Number(openProdBtn.dataset.openProduct));
    return;
  }

  const addCartBtn = e.target.closest('[data-add-cart]');
  if (addCartBtn) {
    addToCart(Number(addCartBtn.dataset.addCart), 1);
    return;
  }

  const wishToggleBtn = e.target.closest('[data-toggle-wish]');
  if (wishToggleBtn) {
    toggleWishlist(Number(wishToggleBtn.dataset.toggleWish));
    return;
  }

  const catCard = e.target.closest('.category-card, .bento-cat-card');
  if (catCard) {
    updateCategoryUI(catCard.dataset.category);
    document.getElementById('catalog').scrollIntoView({ behavior: 'smooth' });
    return;
  }

  const catTab = e.target.closest('.cat-tab');
  if (catTab) {
    updateCategoryUI(catTab.dataset.cat);
    return;
  }

  const footerCat = e.target.closest('[data-footer-cat]');
  if (footerCat) {
    updateCategoryUI(footerCat.dataset.footerCat);
    return;
  }

  const cartInc = e.target.closest('[data-cart-inc]');
  if (cartInc) {
    const pid = Number(cartInc.dataset.cartInc);
    const item = state.cart.find((c) => c.product_id === pid);
    if (item) updateCartQty(pid, item.quantity + 1);
    return;
  }

  const cartDec = e.target.closest('[data-cart-dec]');
  if (cartDec) {
    const pid = Number(cartDec.dataset.cartDec);
    const item = state.cart.find((c) => c.product_id === pid);
    if (item) updateCartQty(pid, item.quantity - 1);
    return;
  }

  const cartRm = e.target.closest('[data-cart-rm]');
  if (cartRm) {
    updateCartQty(Number(cartRm.dataset.cartRm), 0);
    return;
  }

  const moveCartBtn = e.target.closest('[data-move-cart]');
  if (moveCartBtn) {
    const pid = Number(moveCartBtn.dataset.moveCart);
    addToCart(pid, 1);
    toggleWishlist(pid);
    return;
  }

  const wishRm = e.target.closest('[data-wish-rm]');
  if (wishRm) {
    toggleWishlist(Number(wishRm.dataset.wishRm));
    return;
  }

  if (e.target.closest('[data-close-drawer]') || e.target.closest('[data-close-modal]') || e.target.id === 'backdrop') {
    closeAllOverlays();
    return;
  }

  const trackHint = e.target.closest('[data-track]');
  if (trackHint) {
    const code = trackHint.dataset.track;
    document.getElementById('trackOrderInput').value = code;
    lookupOrderTracking(code);
  }
});

// Wire static UI controls
document.getElementById('openCartBtn').addEventListener('click', () => {
  renderCartDrawer();
  openOverlay('cartDrawer');
});

document.getElementById('openWishlistBtn').addEventListener('click', () => {
  renderWishlistDrawer();
  openOverlay('wishlistDrawer');
});

document.getElementById('headerSearchBtn').addEventListener('click', () => {
  document.getElementById('catalog').scrollIntoView({ behavior: 'smooth' });
  setTimeout(() => document.getElementById('searchInput').focus(), 350);
});

document.getElementById('heroHampersBtn').addEventListener('click', () => {
  updateCategoryUI('hamper');
  document.getElementById('catalog').scrollIntoView({ behavior: 'smooth' });
});

document.getElementById('mobileMenuBtn').addEventListener('click', () => {
  const m = document.getElementById('mobileNav');
  m.hidden = !m.hidden;
});
document.querySelectorAll('.mobile-nav-link').forEach((link) => {
  link.addEventListener('click', () => {
    document.getElementById('mobileNav').hidden = true;
  });
});

document.getElementById('quickTrackBarBtn').addEventListener('click', (e) => {
  const latest = e.currentTarget.dataset.latestOrder;
  if (latest) {
    document.getElementById('trackOrderInput').value = latest;
    lookupOrderTracking(latest);
  }
  document.getElementById('track-section').scrollIntoView({ behavior: 'smooth' });
});

document.getElementById('viewMyOrdersChip').addEventListener('click', openMyOrdersModal);
document.getElementById('footerMyOrdersBtn').addEventListener('click', openMyOrdersModal);
document.getElementById('footerLoginBtn').addEventListener('click', openLoginModal);
document.getElementById('footerRegisterBtn').addEventListener('click', openRegisterModal);

// Filter inputs
document.getElementById('searchInput').addEventListener('input', (e) => {
  state.filters.search = e.target.value;
  applyFiltersAndRenderCatalog();
});
document.getElementById('scentFilter').addEventListener('change', (e) => {
  state.filters.scent = e.target.value;
  applyFiltersAndRenderCatalog();
});
document.getElementById('priceRangeFilter').addEventListener('input', (e) => {
  const val = Number(e.target.value);
  state.filters.maxPrice = val;
  document.getElementById('priceCapLabel').textContent = formatINR(val);
  applyFiltersAndRenderCatalog();
});
document.getElementById('ratingFilter').addEventListener('change', (e) => {
  state.filters.minRating = Number(e.target.value);
  applyFiltersAndRenderCatalog();
});
document.getElementById('sortFilter').addEventListener('change', (e) => {
  state.filters.sort = e.target.value;
  applyFiltersAndRenderCatalog();
});

document.getElementById('resetFiltersBtn').addEventListener('click', resetAllFilters);
document.getElementById('emptyResetBtn').addEventListener('click', resetAllFilters);

// Coupon & Checkout
document.getElementById('couponForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = document.getElementById('couponInput').value.trim().toUpperCase();
  if (code === 'GLOW10' || code === 'WELCOME15') {
    state.couponCode = code;
    renderCartDrawer();
    showToast(`Coupon ${code} applied!`);
  } else if (!code) {
    state.couponCode = '';
    renderCartDrawer();
  } else {
    showToast('Try GLOW10 (10% off) or WELCOME15 (15% off).');
  }
});

document.getElementById('proceedCheckoutBtn').addEventListener('click', openCheckoutModal);

// Track Order Form
document.getElementById('trackOrderForm').addEventListener('submit', (e) => {
  e.preventDefault();
  lookupOrderTracking(document.getElementById('trackOrderInput').value);
});

// Separate Login & Sign Up switches
document.getElementById('switchToRegisterBtn').addEventListener('click', openRegisterModal);
document.getElementById('switchToLoginBtn').addEventListener('click', openLoginModal);

document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = document.getElementById('loginError');
  errBox.hidden = true;
  const fd = new FormData(e.target);

  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: fd.get('email'),
        password: fd.get('password'),
        guestCart: readGuestCartRaw(),
        guestWishlist: readGuestWishRaw()
      })
    });
    localStorage.removeItem(STORAGE_CART);
    localStorage.removeItem(STORAGE_WISH);
    state.user = res.user;
    state.cart = res.cart;
    state.wishlist = res.wishlist;
    renderAccountHeader();
    updateBadges();
    renderFeatured();
    applyFiltersAndRenderCatalog();
    refreshRealOrderChips();
    closeAllOverlays();
    showToast(`Welcome back, ${res.user.name}!`);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
  }
});

document.getElementById('registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = document.getElementById('registerError');
  errBox.hidden = true;
  const fd = new FormData(e.target);

  try {
    const res = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: fd.get('name'),
        email: fd.get('email'),
        phone: fd.get('phone'),
        password: fd.get('password'),
        guestCart: readGuestCartRaw(),
        guestWishlist: readGuestWishRaw()
      })
    });
    localStorage.removeItem(STORAGE_CART);
    localStorage.removeItem(STORAGE_WISH);
    state.user = res.user;
    state.cart = res.cart;
    state.wishlist = res.wishlist;
    renderAccountHeader();
    updateBadges();
    renderFeatured();
    applyFiltersAndRenderCatalog();
    refreshRealOrderChips();
    closeAllOverlays();
    showToast(`Account created! Welcome to Velvet Flames, ${res.user.name}.`);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAllOverlays();
});

initApp();
