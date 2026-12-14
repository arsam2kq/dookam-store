/* Dookam storefront scripts. Split from ht.ml.html. */
const WHATSAPP='989122722912';
let cart=JSON.parse(localStorage.getItem('cart'))||[];
let wishlist=JSON.parse(localStorage.getItem('wishlist'))||[];
let adminOrders=[];
let adminUsers=[];
let orderSearch='';
let orderStatusFilter='all';
let currentSaleFilter='all';
const ORDER_STATUS_FLOW=['pending','confirmed','sent','done','canceled'];
const ORDER_STATUS_LABELS={
  pending:'در انتظار',
  confirmed:'تأیید شده',
  sent:'ارسال شده',
  done:'تحویل شده',
  canceled:'لغو شده'
};

/* ---------------------------------------------------------------- api layer */
// The page is served by server.js. Opening the file directly (file://) keeps the
// old local-only behaviour so the page still works without the backend.
const API_ONLINE = location.protocol.startsWith('http');
let serverProducts = [];

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
    body: options.body ? JSON.stringify(options.body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const error = new Error((data && data.error) || 'خطای شبکه');
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

function escapeHtml(value){
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function productImgUrl(img){
  if(!img || img.startsWith('blob:')) return '';
  try {
    const u = new URL(img, location.href);
    return u.origin === location.origin ? u.pathname : u.href;
  } catch(e){
    return '';
  }
}

function productPayloadFromDom(){
  const list = [];
  document.querySelectorAll('.product').forEach((p, i) => {
    const img = p.querySelector('img')?.getAttribute('src') || '';
    const badgeEl = p.querySelector('.badge');
    list.push({
      id: p.dataset.id || '',
      name: p.dataset.name || '',
      price: +p.dataset.price || 0,
      category: p.dataset.category || 'pod',
      img: productImgUrl(img),
      img2: p.dataset.img2 || '',
      img3: p.dataset.img3 || '',
      badge: badgeEl ? badgeEl.innerText.trim() : '',
      badgeClass: badgeEl ? badgeEl.className : '',
      note: p.querySelector('.note')?.innerText.trim() || '',
      description: p.dataset.description || '',
      disabled: !!p.querySelector('.add-cart')?.disabled,
      stock: p.dataset.stock === undefined ? -1 : Number(p.dataset.stock),
      order: i
    });
  });
  return list;
}

function applyProductIds(products){
  const byName = new Map(products.map(p => [p.name, p.id]));
  document.querySelectorAll('.product').forEach(card => {
    const id = byName.get(card.dataset.name);
    if(id) card.dataset.id = id;
  });
}

async function pushProductsToServer(products){
  if(!API_ONLINE) return false;
  const data = await api('/api/products', { method: 'PUT', body: { products } });
  if(data && data.products) applyProductIds(data.products);
  return true;
}

async function syncProductsToServer(){
  if(!API_ONLINE) return false;
  try {
    await pushProductsToServer(productPayloadFromDom());
    return true;
  } catch(e){
    if(e.status === 401){
      isAdminLoggedIn = false;
      showToast('⚠️ برای ذخیره، دوباره وارد پنل شو');
    } else {
      showToast('⚠️ ذخیره روی سرور انجام نشد');
    }
    return false;
  }
}

async function loadProductsFromServer(){
  if(!API_ONLINE) return false;
  // A fast local server answers in a few milliseconds, so the skeleton only
  // appears when the request is actually slow.
  let skeletonTimer = setTimeout(() => showProductSkeleton(8), 250);
  try {
    const list = await api('/api/products');
    if(!Array.isArray(list) || !list.length) return false;
    const container = document.getElementById('products-container');
    container.innerHTML = '';
    list.slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .forEach(p => container.appendChild(createProductCard(p)));
    attachWishlistButtons();
    attachProductClickHandlers();
    attachCartButtons();
    updateWishlistCount();
    resetPaging();
    applyFilters();
    return true;
  } catch(e){
    return false;
  } finally {
    clearTimeout(skeletonTimer);
  }
}

function showProductSkeleton(count){
  const container = document.getElementById('products-container');
  if(!container || container.querySelector('.product')) return;
  container.innerHTML = Array.from({ length: count }, () => `
    <div class="product skeleton-card" aria-hidden="true">
      <div class="skeleton-img"></div>
      <div class="skeleton-line"></div>
      <div class="skeleton-line short"></div>
    </div>`).join('');
}

function skeletonRows(count, className){
  return Array.from({ length: count }, () => `
    <div class="skeleton-row ${className || ''}" aria-hidden="true">
      <div class="skeleton-avatar"></div>
      <div class="skeleton-stack">
        <div class="skeleton-line"></div>
        <div class="skeleton-line short"></div>
      </div>
    </div>`).join('');
}

const DEFAULT_FLAVORS = [
  { emoji: '🍌', name: 'موز' },
  { emoji: '🍓', name: 'توت' },
  { emoji: '🍎', name: 'سیب' },
  { emoji: '🍇', name: 'انگور' },
  { emoji: '🌿', name: 'نعنا' },
  { emoji: '🍑', name: 'هلو' },
  { emoji: '🍋', name: 'لیمو' },
  { emoji: '🍉', name: 'هندوانه' },
];

let selectedFlavor = null;
let currentProduct = null;


function confirmAge(){
  localStorage.setItem('age','1');
  document.getElementById('age-check').style.display='none';
}
if(!localStorage.getItem('age')){
  document.getElementById('age-check').style.display='flex';
} else {
  document.getElementById('age-check').style.display='none';
}


function togglePopup(id){
  const p=document.getElementById(id);
  const trigger = document.getElementById(id === 'cart' ? 'cart-btn' : 'contact-btn');
  const setExpanded = (open) => {
    if(trigger) trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  if(p.style.display==='block'){
    setExpanded(false);
    p.style.transform='scale(0)';
    setTimeout(()=>p.style.display='none',300);
  } else {
    setExpanded(true);
    p.style.display='block';
    setTimeout(()=>p.style.transform='scale(1)',10);
    // Move focus into the panel so keyboard users land where the content is.
    const focusTarget = p.querySelector('input, textarea, button');
    if(focusTarget) setTimeout(() => focusTarget.focus({ preventScroll: true }), 60);
  }
}


let toastTimer;
function showToast(msg){
  let t = document.getElementById('global-toast');
  if(!t){
    t = document.createElement('div');
    t.id = 'global-toast';
    t.className = 'toast';
    t.setAttribute('role', 'status');
    t.setAttribute('aria-live', 'polite');
    document.body.appendChild(t);
  }
  t.innerText = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2500);
}


let activeCategory = 'all';
function showCategory(cat, btn){
  activeCategory = cat;
  document.querySelectorAll('.category-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  resetPaging();
  applyFilters();
}


let priceMin = 0;
let priceMax = Infinity;
let wishlistFilterActive = false;

// The catalogue is rendered in pages so a shop with hundreds of products still
// opens fast. Filters and sorting reset the page back to the first one.
const PRODUCTS_PER_PAGE = 24;
let visibleCount = PRODUCTS_PER_PAGE;

function applyFilters(){
  const search = document.getElementById('search-input').value.trim().toLowerCase();
  const matches = [];

  document.querySelectorAll('.product').forEach(p => {
    const name = (p.dataset.name || '').toLowerCase();
    const price = +p.dataset.price || 0;
    const cat = p.dataset.category;

    const matchSearch = !search || name.includes(search);
    const matchPrice = price >= priceMin && price <= priceMax;

    let matchCat = true;
    if(activeCategory === 'pod') matchCat = (cat === 'pod');
    else if(activeCategory === 'tobacco') matchCat = (cat === 'tobacco');
    else if(activeCategory === 'cartridge') matchCat = (cat === 'cartridge');
    else if(activeCategory === 'salt') matchCat = (cat === 'salt');

    let matchWishlist = true;
    if(wishlistFilterActive){
      matchWishlist = wishlist.includes(p.dataset.name);
    }

    const show = matchSearch && matchPrice && matchCat && matchWishlist;
    if(show) matches.push(p);
    else p.style.display = 'none';
  });

  matches.forEach((p, index) => {
    p.style.display = index < visibleCount ? '' : 'none';
  });

  const visible = matches.length;
  const empty = document.getElementById('no-results');
  if(empty) empty.classList.toggle('show', visible === 0);

  const count = document.getElementById('product-count');
  if(count) count.textContent = visible.toLocaleString('fa-IR') + ' محصول';

  updateLoadMore(visible, Math.min(visibleCount, visible));
}

function updateLoadMore(total, shown){
  const wrap = document.getElementById('load-more-wrap');
  const label = document.getElementById('load-more-count');
  if(!wrap) return;
  const remaining = total - shown;
  wrap.hidden = remaining <= 0;
  if(label) label.textContent = remaining > 0 ? `(${remaining.toLocaleString('fa-IR')} محصول دیگر)` : '';
}

function loadMoreProducts(){
  visibleCount += PRODUCTS_PER_PAGE;
  applySort();
}

// Any change to the filters starts again from the first page.
function resetPaging(){
  visibleCount = PRODUCTS_PER_PAGE;
}

function onSearchInput(){
  resetPaging();
  applyFilters();
}

function applySort(){
  const select = document.getElementById('sort-select');
  const container = document.getElementById('products-container');
  if(!select || !container) return;

  const cards = [...container.querySelectorAll('.product')];
  const value = select.value;
  cards.forEach(card => { card.style.order = ''; });

  // Remember the catalogue order the first time so «پیش‌فرض» can restore it
  // after the list has been sorted.
  cards.forEach((card, index) => {
    if(card.dataset.originalOrder === undefined) card.dataset.originalOrder = String(index);
  });

  if(value !== 'default'){
    const collator = new Intl.Collator('fa');
    cards.sort((a, b) => {
      if(value === 'price-asc' || value === 'price-desc'){
        const diff = (+a.dataset.price || 0) - (+b.dataset.price || 0);
        return value === 'price-asc' ? diff : -diff;
      }
      return collator.compare(a.dataset.name || '', b.dataset.name || '');
    });
  } else {
    cards.sort((a, b) => (+a.dataset.originalOrder || 0) - (+b.dataset.originalOrder || 0));
  }

  // Move the nodes themselves so pagination always shows the first page of the
  // sorted list, not the first page of the original order.
  const fragment = document.createDocumentFragment();
  cards.forEach(card => fragment.appendChild(card));
  container.appendChild(fragment);

  applyFilters();
}

function resetFilters(){
  document.getElementById('search-input').value = '';
  document.getElementById('min-price').value = '';
  document.getElementById('max-price').value = '';
  priceMin = 0;
  priceMax = Infinity;
  wishlistFilterActive = false;
  document.getElementById('wishlist-filter-btn').classList.remove('active');
  activeCategory = 'all';
  resetPaging();
  document.querySelectorAll('.category-btn').forEach(btn => {
    btn.classList.toggle('active', (btn.getAttribute('onclick') || '').includes("'all'"));
  });
  // Re-apply the current sort so «پیش‌فرض» really restores the catalogue order.
  applySort();
}

function togglePriceFilter(e){
  e.stopPropagation();
  const popup = document.getElementById('price-filter-popup');
  const btn = document.getElementById('price-filter-btn');
  popup.classList.toggle('show');
  btn.classList.toggle('active');
}

function applyPriceFilter(){
  const min = document.getElementById('min-price').value;
  const max = document.getElementById('max-price').value;
  priceMin = min ? +min : 0;
  priceMax = max ? +max : Infinity;
  resetPaging();
  applyFilters();
  document.getElementById('price-filter-popup').classList.remove('show');
  document.getElementById('price-filter-btn').classList.remove('active');
  showToast('✓ فیلتر قیمت اعمال شد');
}

function resetPriceFilter(){
  document.getElementById('min-price').value = '';
  document.getElementById('max-price').value = '';
  priceMin = 0;
  priceMax = Infinity;
  resetPaging();
  applyFilters();
  document.getElementById('price-filter-popup').classList.remove('show');
  document.getElementById('price-filter-btn').classList.remove('active');
  showToast('✓ فیلتر حذف شد');
}

document.addEventListener('click', (e) => {
  const popup = document.getElementById('price-filter-popup');
  const btn = document.getElementById('price-filter-btn');
  if(popup && !popup.contains(e.target) && !btn.contains(e.target)){
    popup.classList.remove('show');
    btn.classList.remove('active');
  }
});


function attachWishlistButtons(){
  document.querySelectorAll('.product').forEach(product => {
    const wrap = product.querySelector('.product-img-wrap');
    if(wrap && !wrap.querySelector('.wishlist-btn')){
      const btn = document.createElement('button');
      btn.className = 'wishlist-btn';
      btn.innerHTML = '🤍';
      btn.title = 'افزودن به علاقه‌مندی‌ها';
      btn.setAttribute('aria-label', 'افزودن به علاقه‌مندی‌ها');
      btn.setAttribute('aria-pressed', 'false');
      btn.onclick = (e) => toggleWishlist(e, btn);
      wrap.appendChild(btn);
    }
  });
}

function toggleWishlist(e, btn){
  e.stopPropagation();
  const card = btn.closest('.product');
  const name = card.dataset.name;

  const idx = wishlist.indexOf(name);
  if(idx > -1){
    wishlist.splice(idx, 1);
    btn.classList.remove('active');
    btn.innerHTML = '🤍';
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', 'افزودن به علاقه‌مندی‌ها');
    showToast('از علاقه‌مندی‌ها حذف شد');
  } else {
    wishlist.push(name);
    btn.classList.add('active');
    btn.innerHTML = '❤️';
    btn.setAttribute('aria-pressed', 'true');
    btn.setAttribute('aria-label', 'حذف از علاقه‌مندی‌ها');
    showToast('❤️ به علاقه‌مندی‌ها اضافه شد');
  }

  localStorage.setItem('wishlist', JSON.stringify(wishlist));
  updateWishlistCount();
}

function updateWishlistCount(){
  const count = wishlist.length;
  const badge = document.getElementById('wishlist-count');
  if(badge){
    badge.textContent = count;
    badge.style.display = count > 0 ? 'flex' : 'none';
  }
  const wishlistBtn = document.getElementById('wishlist-btn');
  if(wishlistBtn) wishlistBtn.setAttribute('aria-label', 'علاقه‌مندی‌ها، ' + count + ' محصول');

  document.querySelectorAll('.product').forEach(p => {
    const btn = p.querySelector('.wishlist-btn');
    if(btn){
      if(wishlist.includes(p.dataset.name)){
        btn.classList.add('active');
        btn.innerHTML = '❤️';
        btn.setAttribute('aria-pressed', 'true');
        btn.setAttribute('aria-label', 'حذف از علاقه‌مندی‌ها');
      } else {
        btn.classList.remove('active');
        btn.innerHTML = '🤍';
        btn.setAttribute('aria-pressed', 'false');
        btn.setAttribute('aria-label', 'افزودن به علاقه‌مندی‌ها');
      }
    }
  });
}

function toggleWishlistFilter(){
  wishlistFilterActive = !wishlistFilterActive;
  document.getElementById('wishlist-filter-btn').classList.toggle('active', wishlistFilterActive);
  applyFilters();
  showToast(wishlistFilterActive ? '❤️ فقط علاقه‌مندی‌ها' : '✓ همه محصولات');
}

function openWishlistModal(){
  if(wishlist.length === 0){
    showToast('لیست علاقه‌مندی خالیه');
    return;
  }

  const container = document.getElementById('wishlist-items');
  container.innerHTML = '';

  document.querySelectorAll('.product').forEach(p => {
    if(wishlist.includes(p.dataset.name)){
      const name = p.dataset.name;
      const price = +p.dataset.price;
      const img = p.querySelector('img')?.src || '';

      container.innerHTML += `
        <div style="background:var(--card);border:1px solid var(--border);border-radius:14px;padding:10px;text-align:center">
          <img src="${escapeHtml(img)}" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;margin-bottom:8px">
          <h4 style="font-size:12px;margin-bottom:6px;color:var(--text);min-height:32px">${escapeHtml(name)}</h4>
          <p style="font-size:13px;color:var(--success);font-weight:800;margin-bottom:8px">${price.toLocaleString()} تومان</p>
          <button data-name="${escapeHtml(name)}" onclick="removeFromWishlist(this.dataset.name)" style="background:rgba(239,68,68,.2);border:1px solid #ef4444;color:#fff;padding:6px 12px;border-radius:8px;font-family:inherit;font-size:11px;cursor:pointer;font-weight:700">حذف</button>
        </div>
      `;
    }
  });

  document.getElementById('wishlist-modal').classList.add('show');
  document.body.style.overflow = 'hidden';
}

function closeWishlistModal(){
  document.getElementById('wishlist-modal').classList.remove('show');
  document.body.style.overflow = '';
}

function closeWishlistModalOutside(e){
  if(e.target.id === 'wishlist-modal') closeWishlistModal();
}

function removeFromWishlist(name){
  const idx = wishlist.indexOf(name);
  if(idx > -1) wishlist.splice(idx, 1);
  localStorage.setItem('wishlist', JSON.stringify(wishlist));
  updateWishlistCount();
  openWishlistModal();
  showToast('حذف شد');
}


function openShare(){
  if(!currentProduct) return;
  document.getElementById('share-options').classList.add('show');
}

function closeShare(e){
  if(e && e.target.id !== 'share-options') return;
  document.getElementById('share-options').classList.remove('show');
}

function shareWhatsApp(){
  const text = `🛍️ ${currentProduct.name}\n💰 ${currentProduct.price.toLocaleString()} تومان\n\nاز فروشگاه دوکام ببین:`;
  const url = `https://wa.me/?text=${encodeURIComponent(text + '\n' + window.location.href)}`;
  window.open(url, '_blank');
  closeShare({target:{id:'share-options'}});
}

function shareTelegram(){
  const text = `🛍️ ${currentProduct.name}\n💰 ${currentProduct.price.toLocaleString()} تومان`;
  const url = `https://t.me/share/url?url=${encodeURIComponent(window.location.href)}&text=${encodeURIComponent(text)}`;
  window.open(url, '_blank');
  closeShare({target:{id:'share-options'}});
}

function copyLink(){
  const text = `🛍️ ${currentProduct.name}\n💰 ${currentProduct.price.toLocaleString()} تومان`;
  if(navigator.clipboard){
    navigator.clipboard.writeText(text + '\n' + window.location.href);
    showToast('✓ لینک کپی شد');
    closeShare({target:{id:'share-options'}});
  }
}


function toggleTheme(){
  const body = document.body;
  const btn = document.getElementById('theme-toggle');
  body.classList.toggle('light-theme');

  const isLight = body.classList.contains('light-theme');
  btn.textContent = isLight ? '☀️' : '🌙';
  btn.setAttribute('aria-label', isLight ? 'تغییر به تم تاریک' : 'تغییر به تم روشن');
  localStorage.setItem('theme', isLight ? 'light' : 'dark');
}

if(localStorage.getItem('theme') === 'light'){
  document.body.classList.add('light-theme');
  const themeBtn = document.getElementById('theme-toggle');
  themeBtn.textContent = '☀️';
  themeBtn.setAttribute('aria-label', 'تغییر به تم تاریک');
}


function attachProductClickHandlers(){
  document.querySelectorAll('.product').forEach(card => {
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', 'مشاهده محصول ' + (card.dataset.name || ''));
    if(card.dataset.listenerAttached) return;
    card.dataset.listenerAttached = 'true';
    card.addEventListener('click', function(e){
      if(e.target.closest('.add-cart')) return;
      if(e.target.closest('.wishlist-btn')) return;
      openProductModal(this);
    });
    card.addEventListener('keydown', function(e){
      if(e.key !== 'Enter' && e.key !== ' ') return;
      if(e.target.closest('.add-cart')) return;
      if(e.target.closest('.wishlist-btn')) return;
      e.preventDefault();
      openProductModal(this);
    });
  });
}

function openProductModal(card){
  const name = card.dataset.name || '';
  const price = card.dataset.price || '0';
  const img1 = card.querySelector('img')?.src || '';
  const img2 = card.dataset.img2 || img1;
  const img3 = card.dataset.img3 || img1;

  let flavors = null;
  if(card.dataset.flavors){
    try { flavors = JSON.parse(card.dataset.flavors); } catch(e){}
  }

  currentProduct = {
    id: card.dataset.id || '',
    name,
    price: +price,
    images: [img1, img2, img3],
    flavors,
    stock: card.dataset.stock === undefined ? -1 : Number(card.dataset.stock),
    category: card.dataset.category || 'pod',
    description: card.dataset.description || '',
  };
  selectedFlavor = null;

  document.getElementById('modal-name').innerText = name;
  document.getElementById('modal-price').innerText = Number(price).toLocaleString() + ' تومان';
  document.getElementById('modal-spec-name').innerText = name;
  renderProductDetails(currentProduct);

  const mainImg = document.getElementById('modal-main-img');
  mainImg.src = img1;
  for (let i = 0; i < 3; i++) {
    document.getElementById('modal-thumb-' + i).src = currentProduct.images[i];
  }

  renderFlavors();

  document.querySelectorAll('.modal-thumb').forEach((t, i) => {
    t.classList.toggle('active', i === 0);
  });
  switchModalTab(0, document.querySelector('.modal-tab-btn.active'));

  const modal = document.getElementById('product-modal');
  modal.classList.add('show');
  document.body.style.overflow = 'hidden';
}

const CATEGORY_LABELS = { pod: 'پاد / ویپ', tobacco: 'تنباکو' };

// Shown when a product has no description yet (for example the static cards in
// index.html before the server answers). Mirrors the server's own default.
function defaultProductText(product){
  const name = product.name || 'این محصول';
  if(product.category === 'tobacco'){
    return `${name} از تنباکوهای موجود در فروشگاه دوکام است. این تنباکو برای مصرف قلیان عرضه می‌شود و در بسته‌بندی محرمانه ارسال می‌شود.\n\nاصالت کالا تضمین می‌شود، ارسال به سراسر کشور انجام می‌شود و تا ۲۲ ساعت بعد از دریافت امکان مرجوع کردن کالا داری.`;
  }
  return `${name} یکی از دستگاه‌های پاد موجود در فروشگاه دوکام است. دستگاه پاد با کارتریج و طعم‌های مختلف کار می‌کند؛ طعم دلخواهت را هنگام افزودن به سبد انتخاب کن.\n\nاصالت کالا تضمین می‌شود، ارسال به سراسر کشور انجام می‌شود و تا ۲۲ ساعت بعد از دریافت امکان مرجوع کردن کالا داری.`;
}

function renderProductDetails(product){
  const descEl = document.getElementById('modal-desc');
  if(descEl){
    const body = String(product.description || '').trim();
    descEl.textContent = body || defaultProductText(product);
  }

  const set = (id, value) => {
    const el = document.getElementById(id);
    if(el) el.textContent = value;
  };
  set('modal-spec-category', CATEGORY_LABELS[product.category] || 'سایر');
  set('modal-spec-price', Number(product.price || 0).toLocaleString() + ' تومان');

  const stock = product.stock === undefined || product.stock === null ? -1 : Number(product.stock);
  set('modal-spec-stock', stock === 0 ? 'ناموجود' : (stock > 0 ? faNumber(stock) + ' عدد' : 'موجود'));

  const shippingNote = (typeof storeSettings === 'object' && storeSettings && storeSettings.shippingNote) || '';
  set('modal-spec-shipping', shippingNote || 'سراسر کشور');
}

function renderFlavors(){
  const grid = document.getElementById('flavors-grid');
  grid.innerHTML = '';

  const flavors = (currentProduct && currentProduct.flavors) || DEFAULT_FLAVORS;

  flavors.forEach((flavor) => {
    const card = document.createElement('div');
    card.className = 'flavor-card';
    card.dataset.flavorName = flavor.name;
    card.innerHTML = `
      <span class="flavor-emoji">${escapeHtml(flavor.emoji)}</span>
      <span class="flavor-name">${escapeHtml(flavor.name)}</span>
    `;
    card.onclick = () => selectFlavor(card);
    grid.appendChild(card);
  });
}

function selectFlavor(card){
  const isActive = card.classList.contains('active');
  document.querySelectorAll('.flavor-card').forEach(c => c.classList.remove('active'));

  if(isActive){
    selectedFlavor = null;
  } else {
    card.classList.add('active');
    selectedFlavor = {
      emoji: card.querySelector('.flavor-emoji').innerText,
      name: card.dataset.flavorName
    };
  }
}

function closeModal(){
  const modal = document.getElementById('product-modal');
  modal.classList.remove('show');
  document.body.style.overflow = '';
}

function closeModalOutside(e){
  if(e.target.id === 'product-modal') closeModal();
}

document.addEventListener('keydown', e => {
  if(e.key === 'Escape'){
    closeModal();
    closeWishlistModal();
    closeUserModal();
    closeShare({target:{id:'share-options'}});
    closeAdminPanel();
  }
});

function selectModalImage(index, thumbEl){
  if(!currentProduct) return;
  const mainImg = document.getElementById('modal-main-img');
  mainImg.style.opacity = '0';
  setTimeout(() => {
    mainImg.src = currentProduct.images[index];
    mainImg.style.opacity = '1';
  }, 150);

  document.querySelectorAll('.modal-thumb').forEach(t => t.classList.remove('active'));
  thumbEl.classList.add('active');
}

function switchModalTab(index, btn){
  document.querySelectorAll('.modal-tab-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');

  for (let i = 0; i < 3; i++) {
    const tab = document.getElementById('modal-tab-' + i);
    if (i === index) tab.classList.remove('hidden');
    else tab.classList.add('hidden');
  }

  if(index === 2 && currentProduct) loadReviews(currentProduct.id);
}

/* ---------------------------------------------------------------- reviews */

let reviewStars = 5;

function starsText(stars){
  const full = Math.max(0, Math.min(5, Math.round(Number(stars) || 0)));
  return '★'.repeat(full) + '☆'.repeat(5 - full);
}

function pickReviewStars(value){
  reviewStars = Math.max(1, Math.min(5, Number(value) || 5));
  document.querySelectorAll('#review-stars .review-star').forEach(btn => {
    btn.classList.toggle('active', Number(btn.dataset.star) <= reviewStars);
  });
}

async function loadReviews(productId){
  const box = document.getElementById('modal-reviews');
  const summary = document.getElementById('review-summary');
  const compose = document.getElementById('review-compose');
  const hint = document.getElementById('review-hint');
  if(!box) return;

  if(compose) compose.classList.add('hidden');
  if(hint){ hint.classList.add('hidden'); hint.innerHTML = ''; }
  if(summary) summary.innerHTML = '';

  if(!API_ONLINE || !productId){
    box.innerHTML = '<p class="review-hint">نظرات وقتی سایت به سرور وصل باشد نمایش داده می‌شود.</p>';
    return;
  }

  box.innerHTML = '<p class="review-hint">در حال خواندن نظرات...</p>';
  let data;
  try {
    data = await api('/api/reviews?productId=' + encodeURIComponent(productId));
  } catch(error){
    box.innerHTML = '<p class="review-hint">نظرات خوانده نشد.</p>';
    return;
  }

  const reviews = Array.isArray(data && data.reviews) ? data.reviews : [];
  if(summary && reviews.length){
    summary.innerHTML = `<span class="review-average">${faNumber(String(data.average))}</span>
      <span class="review-average-stars">${starsText(data.average)}</span>
      <span class="review-count">از ${faNumber(reviews.length)} نظر</span>`;
  }

  box.innerHTML = reviews.length
    ? reviews.map(r => `
        <div class="modal-review">
          <div class="modal-review-header">
            <span class="modal-review-name">${escapeHtml(r.name || 'مشتری دوکام')}</span>
            <span class="modal-review-stars">${starsText(r.stars)}</span>
          </div>
          <p class="modal-review-text">${escapeHtml(r.text || '')}</p>
        </div>`).join('')
    : '<p class="review-hint">این محصول هنوز نظری ندارد. اگر خریده باشی، می‌توانی اولین نفر باشی.</p>';

  // The form only makes sense for a signed-in customer; the server checks the
  // purchase itself, so a wrong guess here cannot create a fake review.
  if(currentUser && compose){
    compose.classList.remove('hidden');
    pickReviewStars(reviewStars);
  } else if(hint){
    hint.classList.remove('hidden');
    hint.innerHTML = 'برای ثبت نظر اول <button type="button" class="review-login" onclick="openUserModal(\'login\')">وارد حساب</button> شو.';
  }
}

async function submitReview(event){
  event.preventDefault();
  if(!currentProduct) return;
  if(!currentUser){ showToast('❌ اول وارد حساب کاربری شو'); return; }

  const textEl = document.getElementById('review-text');
  const btn = document.getElementById('review-submit');
  const body = (textEl && textEl.value || '').trim();
  if(body.length < 3){ showToast('❌ متن نظر خیلی کوتاه است'); return; }

  if(btn){ btn.disabled = true; btn.textContent = 'در حال ثبت...'; }
  try {
    await api('/api/reviews', {
      method: 'POST',
      body: { productId: currentProduct.id, stars: reviewStars, text: body },
    });
    if(textEl) textEl.value = '';
    showToast('✓ نظرت ثبت شد، ممنون');
    loadReviews(currentProduct.id);
  } catch(error){
    showToast('❌ ' + (error.message || 'ثبت نظر انجام نشد'));
  } finally {
    if(btn){ btn.disabled = false; btn.textContent = 'ثبت نظر'; }
  }
}

// -1 means the product has no stock limit; 0 means it is sold out.
function stockLimitOf(element){
  if(!element || element.dataset.stock === undefined) return -1;
  const value = Number(element.dataset.stock);
  return Number.isFinite(value) && value >= 0 ? value : -1;
}

function cartQuantityFor(productId, name){
  return cart
    .filter(item => (productId ? item.id === productId : item.name === name))
    .reduce((sum, item) => sum + (Number(item.q) || 0), 0);
}

// Adds one unit and refuses to go past the stock the server reported.
function pushToCart(item, stock){
  const existing = cart.find(entry => entry.name === item.name);
  const already = cartQuantityFor(item.id, item.name);
  if(stock >= 0 && already >= stock){
    showToast(stock === 0 ? 'این محصول ناموجود است' : `فقط ${stock.toLocaleString('fa-IR')} عدد موجود است`);
    return false;
  }
  if(existing) existing.q += 1;
  else cart.push({ ...item, q: 1 });
  saveCart();
  return true;
}

function addToCartFromModal(){
  if(!currentProduct) return;

  const flavorSuffix = selectedFlavor ? ` (${selectedFlavor.emoji} ${selectedFlavor.name})` : '';
  const fullName = currentProduct.name + flavorSuffix;

  const added = pushToCart({
    id: currentProduct.id || '',
    baseName: currentProduct.name,
    name: fullName,
    price: currentProduct.price,
    flavor: selectedFlavor ? selectedFlavor.name : null
  }, currentProduct.stock);
  if(!added) return;

  closeModal();
  togglePopup('cart');

  const msg = selectedFlavor
    ? `✓ ${currentProduct.name} با طعم ${selectedFlavor.emoji} ${selectedFlavor.name} اضافه شد`
    : `✓ ${currentProduct.name} اضافه شد`;
  showToast(msg);
}


function attachCartButtons(){
  document.querySelectorAll('.add-cart').forEach(b=>{
    if(b.dataset.listenerAttached) return;
    b.dataset.listenerAttached = 'true';
    b.onclick=(e)=>{
      e.stopPropagation();
      if(b.disabled)return;
      const p=b.closest('.product');
      const name=p.dataset.name, price=+p.dataset.price, id=p.dataset.id||'';
      const added = pushToCart({id, baseName:name, name, price}, stockLimitOf(p));
      if(!added) return;
      togglePopup('cart');
    };
  });
}

function saveCart(){
  localStorage.setItem('cart',JSON.stringify(cart));
  renderCart();
}
function updateCartCount(){
  const total = cart.reduce((s,i)=>s+i.q,0);
  const badge = document.getElementById('cart-count');
  if(badge){
    const previous = Number(badge.textContent) || 0;
    badge.textContent = total;
    // A short bounce makes adding to the cart feel immediate.
    if(total > previous){
      badge.classList.remove('bump');
      void badge.offsetWidth;
      badge.classList.add('bump');
    }
  }
  const btn = document.getElementById('cart-btn');
  if(btn) btn.setAttribute('aria-label', 'سبد خرید، ' + total + ' کالا');

  // The mobile bottom bar mirrors the same number.
  const navBadge = document.getElementById('nav-cart-count');
  if(navBadge) navBadge.textContent = total;
}
/* ------------------------------------------------------------------- totals */

// Shipping and coupon rules come from the server so the price the customer
// sees in the cart is the price the order is stored with.
let storeSettings = { shippingCost: 0, freeShippingFrom: 0, shippingNote: '', packingNote: '' };
let appliedCoupon = null;

async function loadSettings(){
  if(!API_ONLINE) return;
  try {
    const data = await api('/api/settings');
    if(data && typeof data === 'object') storeSettings = { ...storeSettings, ...data };
  } catch(e){}
  renderCart();
}

function cartSubtotal(){
  return cart.reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.q) || 0), 0);
}

function computeTotals(){
  const subtotal = cartSubtotal();
  let discount = 0;
  let coupon = '';

  if(appliedCoupon){
    const minTotal = Number(appliedCoupon.minTotal) || 0;
    if(minTotal > 0 && subtotal < minTotal){
      appliedCoupon = null;
      couponMessage(`این کد برای سفارش بالای ${minTotal.toLocaleString()} تومان است`, 'error');
    } else {
      discount = appliedCoupon.type === 'percent'
        ? Math.round((subtotal * Number(appliedCoupon.value)) / 100)
        : Number(appliedCoupon.value) || 0;
      discount = Math.min(Math.max(0, discount), subtotal);
      coupon = appliedCoupon.code;
    }
  }

  const goods = subtotal - discount;
  const freeFrom = Number(storeSettings.freeShippingFrom) || 0;
  const free = freeFrom > 0 && goods >= freeFrom;
  const shipping = cart.length === 0 ? 0 : (free ? 0 : Number(storeSettings.shippingCost) || 0);

  return { subtotal, discount, shipping, total: goods + shipping, coupon, free };
}

function money(value){
  return (+value || 0).toLocaleString() + ' تومان';
}

function couponMessage(text, type){
  const el = document.getElementById('coupon-message');
  if(!el) return;
  el.textContent = text || '';
  el.className = 'coupon-message' + (text ? ' show ' + (type || 'ok') : '');
}

function renderCart(){
  const box=document.getElementById('cart-items');
  if(!box) return;
  box.innerHTML='';
  if(cart.length===0){
    box.innerHTML='<p style="text-align:center;color:#9ca3af;font-size:13px;padding:14px 0">سبد خرید خالی است</p>';
  }
  cart.forEach((i,idx)=>{
    const flavorBadge = i.flavor ? `<span class="cart-item-flavor">🍬 ${escapeHtml(i.flavor)}</span>` : '';
    box.innerHTML+=`<div class="cart-item">
      <span>${escapeHtml(i.name)}${flavorBadge}</span>
      <span class="cart-qty">
        <button type="button" onclick="changeQty(${idx},-1)" aria-label="کاهش تعداد">−</button>
        <span>${i.q}</span>
        <button type="button" onclick="changeQty(${idx},1)" aria-label="افزایش تعداد">+</button>
      </span>
      <span>${(i.price*i.q).toLocaleString()}</span>
    </div>`;
  });

  const totals = computeTotals();

  const subtotalEl = document.getElementById('sum-subtotal');
  if(subtotalEl) subtotalEl.textContent = money(totals.subtotal);

  const discountRow = document.getElementById('sum-discount-row');
  const discountEl = document.getElementById('sum-discount');
  if(discountRow) discountRow.hidden = totals.discount <= 0;
  if(discountEl) discountEl.textContent = '− ' + money(totals.discount);

  const shippingEl = document.getElementById('sum-shipping');
  if(shippingEl){
    if(cart.length === 0) shippingEl.textContent = '—';
    else if(totals.shipping === 0) shippingEl.textContent = totals.free ? 'رایگان 🎉' : 'رایگان';
    else shippingEl.textContent = money(totals.shipping);
  }

  const totalEl = document.getElementById('sum-total');
  if(totalEl) totalEl.textContent = money(totals.total);

  const noteEl = document.getElementById('cart-shipping-note');
  if(noteEl){
    const notes = [storeSettings.shippingNote, storeSettings.packingNote].filter(Boolean);
    noteEl.textContent = notes.join(' · ');
    noteEl.hidden = notes.length === 0;
  }

  const couponInput = document.getElementById('coupon-input');
  const couponBtn = document.getElementById('coupon-btn');
  if(couponInput) couponInput.value = appliedCoupon ? appliedCoupon.code : '';
  if(couponBtn) couponBtn.textContent = appliedCoupon ? 'حذف' : 'اعمال';
  if(couponInput) couponInput.readOnly = !!appliedCoupon;

  const btn=document.getElementById('checkout-btn');
  if(btn){
    btn.disabled = cart.length === 0;
    if(cart.length) btn.textContent = `ثبت سفارش — ${money(totals.total)}`;
    else btn.textContent = 'ثبت سفارش';
  }
  updateCartCount();
}

function couponKeydown(event){
  if(event.key === 'Enter'){
    event.preventDefault();
    applyCoupon();
  }
}

async function applyCoupon(){
  const input = document.getElementById('coupon-input');
  if(!input) return;

  if(appliedCoupon){
    appliedCoupon = null;
    couponMessage('');
    renderCart();
    return;
  }

  const code = input.value.trim().toUpperCase();
  if(!code){ couponMessage('کد تخفیف را وارد کن', 'error'); return; }
  if(cart.length === 0){ couponMessage('اول محصول به سبد اضافه کن', 'error'); return; }
  if(!API_ONLINE){ couponMessage('برای استفاده از کد، سایت را از طریق سرور باز کن', 'error'); return; }

  const btn = document.getElementById('coupon-btn');
  if(btn){ btn.disabled = true; btn.textContent = '...'; }
  try {
    const data = await api('/api/coupon/check', {
      method: 'POST',
      body: { code, subtotal: cartSubtotal() },
    });
    appliedCoupon = {
      code: data.code,
      type: data.type || 'percent',
      value: Number(data.value) || 0,
      minTotal: Number(data.minTotal) || 0,
      label: data.label,
    };
    couponMessage(`✓ ${data.label} اعمال شد`, 'ok');
    showToast(`✓ ${data.label} اعمال شد`);
  } catch(error){
    appliedCoupon = null;
    couponMessage(error.message || 'کد تخفیف معتبر نیست', 'error');
  } finally {
    if(btn) btn.disabled = false;
    renderCart();
  }
}

function changeQty(idx, delta){
  const item = cart[idx];
  if(!item) return;

  if(delta > 0){
    const card = [...document.querySelectorAll('.product')].find(p =>
      (item.id && p.dataset.id === item.id) || p.dataset.name === (item.baseName || item.name));
    const stock = stockLimitOf(card);
    if(stock >= 0 && cartQuantityFor(item.id, item.name) >= stock){
      showToast(`فقط ${stock.toLocaleString('fa-IR')} عدد موجود است`);
      return;
    }
  }

  item.q += delta;
  if(item.q < 1) cart.splice(idx,1);
  saveCart();
}

function orderItemsPayload(){
  return cart.map(i => ({
    productId: i.id || '',
    productName: i.baseName || i.name,
    quantity: i.q,
    flavor: i.flavor || ''
  }));
}

function orderMessage(){
  let m='سفارش من:\n';
  cart.forEach(i=>{
    m += `- ${i.name}`;
    if(i.flavor && !i.name.includes(i.flavor)) m += ` [طعم: ${i.flavor}]`;
    m += ` × ${i.q}\n`;
  });
  const name=document.getElementById('co-name')?.value.trim();
  const phone=document.getElementById('co-phone')?.value.trim();
  const note=document.getElementById('co-note')?.value.trim();
  if(name) m += `\nنام: ${name}`;
  if(phone) m += `\nشماره: ${phone}`;
  if(note) m += `\nتوضیح: ${note}`;
  return m;
}

async function sendOrder(){
  if(cart.length===0){ showToast('سبد خرید خالی است'); return; }
  const nameEl=document.getElementById('co-name');
  const phoneEl=document.getElementById('co-phone');
  if(currentUser){
    if(!nameEl.value.trim()) nameEl.value = currentUser.name;
    if(!phoneEl.value.trim()) phoneEl.value = currentUser.phone;
  }
  const name=nameEl.value.trim();
  const phone=phoneEl.value.trim();
  if(!name){ showToast('نامت رو وارد کن'); nameEl.focus(); return; }
  if(!/^[0-9۰-۹+\-\s()]{7,}$/.test(phone)){ showToast('شماره تماس معتبر وارد کن'); phoneEl.focus(); return; }
  if(!API_ONLINE){ showToast('برای ثبت سفارش، سایت را از طریق سرور باز کن'); return; }

  const btn=document.getElementById('checkout-btn');
  btn.disabled=true; btn.innerText='در حال ثبت...';
  try{
    const note=document.getElementById('co-note').value.trim();
    const created=await api('/api/orders',{method:'POST',body:{
      customerName:name,
      phone,
      note,
      coupon:appliedCoupon ? appliedCoupon.code : '',
      items:orderItemsPayload()
    }});
    localStorage.setItem('dookam_customer', JSON.stringify({name, phone}));
    const orderCode = String(created.id).slice(0, 8);
    localStorage.setItem('dookam_last_order', JSON.stringify({ code: orderCode, phone }));
    cart=[];
    appliedCoupon=null;
    couponMessage('');
    saveCart();
    showToast('✓ سفارش ثبت شد، به‌زودی تماس می‌گیریم');
    document.getElementById('co-note').value='';
    document.getElementById('cart-items').innerHTML=
      `<div style="text-align:center;padding:18px 8px">
        <div style="font-size:34px;margin-bottom:8px">✅</div>
        <div style="font-weight:800;margin-bottom:6px">سفارش ثبت شد</div>
        <div style="font-size:11px;color:#9ca3af">کد سفارش: <b dir="ltr">${escapeHtml(orderCode)}</b></div>
        <div style="font-size:11px;color:#9ca3af;margin-top:4px">مبلغ: ${Number(created.total).toLocaleString()} تومان</div>
        <a class="track-link" href="/track?code=${encodeURIComponent(orderCode)}&phone=${encodeURIComponent(phone)}">🔎 پیگیری سفارش</a>
      </div>`;
    if(typeof refreshOrders==='function' && isAdminLoggedIn) refreshOrders();
  }catch(error){
    showToast('❌ '+(error.message||'ثبت سفارش نشد'));
  }finally{
    // The cart was just emptied, so restore the idle button without redrawing
    // the panel (that would wipe the "order placed" message above).
    btn.textContent = cart.length ? `ثبت سفارش — ${money(computeTotals().total)}` : 'ثبت سفارش';
    btn.disabled = cart.length===0;
  }
}

function sendOrderToWhatsapp(){
  if(cart.length===0){ showToast('سبد خرید خالی است'); return; }
  window.open(`https://wa.me/${WHATSAPP}?text=${encodeURIComponent(orderMessage())}`);
}

function sendContact(){
  const cName=document.getElementById('c-name').value.trim();
  const cPhone=document.getElementById('c-phone').value.trim();
  const cMsg=document.getElementById('c-msg').value.trim();
  if(!cName||!cPhone||!cMsg){alert('لطفا همه فیلدها را پر کنید');return;}
  const message=`نام: ${cName}\nشماره: ${cPhone}\nپیام: ${cMsg}`;
  window.open(`https://wa.me/${WHATSAPP}?text=${encodeURIComponent(message)}`);
}


// Images are stored as real files under assets/img/uploads when the server is
// running. Keeping megabytes of base64 inside the database made the shop slow,
// so the browser only falls back to base64 when the page is opened from disk.
async function handleImageUpload(event, inputId, previewId){
  const file = event.target.files[0];
  if(!file) return;

  if(!file.type.startsWith('image/')){
    showToast('❌ فقط فایل عکس قبول می‌شود');
    return;
  }
  if(file.size > 5 * 1024 * 1024){
    showToast('❌ حجم عکس بیشتر از ۵ مگابایت است');
    return;
  }

  const preview = document.getElementById(previewId);
  if(preview){
    preview.classList.add('show');
    preview.innerHTML = '<div class="img-uploading">⏳ در حال آپلود...</div>';
  }

  if(API_ONLINE && isAdminLoggedIn){
    try {
      const res = await fetch('/api/admin/upload', {
        method: 'POST',
        headers: { 'Content-Type': file.type },
        body: file,
        credentials: 'same-origin',
      });
      const data = await res.json().catch(() => null);
      if(!res.ok) throw new Error((data && data.error) || 'آپلود انجام نشد');
      document.getElementById(inputId).value = data.url;
      showImagePreview(data.url, previewId);
      showToast('✓ عکس آپلود شد');
      return;
    } catch(error){
      showToast('❌ ' + (error.message || 'آپلود انجام نشد'));
      removeImage(previewId);
      return;
    }
  }

  // Offline preview: shrink the picture so localStorage does not overflow.
  const dataUrl = file.size > 500 * 1024
    ? await compressImage(file, 800, 0.75)
    : await readAsDataUrl(file);
  document.getElementById(inputId).value = dataUrl;
  showImagePreview(dataUrl, previewId);
  showToast('✓ عکس انتخاب شد');
}

function readAsDataUrl(file){
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(e.target.result);
    reader.readAsDataURL(file);
  });
}

function showImagePreview(src, previewId){
  const preview = document.getElementById(previewId);
  if(!preview) return;
  const safeSrc = escapeHtml(src);
  preview.innerHTML = `
    <button type="button" class="remove-img" onclick="removeImage('${previewId}')">✕</button>
    <img src="${safeSrc}" alt="">
  `;
  preview.classList.add('show');
}

function removeImage(previewId){
  const inputMap = {'preview-1':'new-img','preview-2':'new-img2','preview-3':'new-img3'};
  const fileMap = {'preview-1':'file-img-1','preview-2':'file-img-2','preview-3':'file-img-3'};
  const inputId = inputMap[previewId];
  if(inputId) document.getElementById(inputId).value = '';
  const fileId = fileMap[previewId];
  if(fileId) document.getElementById(fileId).value = '';
  const preview = document.getElementById(previewId);
  if(preview){preview.classList.remove('show');preview.innerHTML = '';}
}

function clearAllPreviews(){
  ['preview-1', 'preview-2', 'preview-3'].forEach(id => {
    const el = document.getElementById(id);
    if(el){el.classList.remove('show');el.innerHTML = '';}
  });
}

function compressImage(file, maxWidth, quality){
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        if(width > maxWidth){
          height = (height * maxWidth) / width;
          width = maxWidth;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ------------------------------------------------------------------ account */

let currentUser = null;

function authMessage(message, type){
  const el = document.getElementById('auth-message');
  if(!el) return;
  el.textContent = message || '';
  el.className = 'auth-message' + (message ? ' show ' + (type || 'error') : '');
}

function switchAuthTab(tab){
  const isLogin = tab !== 'register';
  document.getElementById('auth-tab-login').classList.toggle('active', isLogin);
  document.getElementById('auth-tab-register').classList.toggle('active', !isLogin);
  document.getElementById('login-form').style.display = isLogin ? '' : 'none';
  document.getElementById('register-form').style.display = isLogin ? 'none' : '';
  document.getElementById('auth-switch').innerHTML = isLogin
    ? 'حساب نداری؟ <button type="button" onclick="switchAuthTab(\'register\')">ثبت‌نام کن</button>'
    : 'حساب داری؟ <button type="button" onclick="switchAuthTab(\'login\')">وارد شو</button>';
  authMessage('');
}

function setUserButton(user){
  const btn = document.getElementById('account-btn');
  const label = document.getElementById('account-label');
  if(!btn || !label) return;
  if(user){
    btn.classList.add('signed-in');
    label.textContent = String(user.name || 'حساب من').split(' ')[0];
    btn.title = 'حساب ' + user.name;
  } else {
    btn.classList.remove('signed-in');
    label.textContent = 'ورود / ثبت‌نام';
    btn.title = 'حساب کاربری';
  }
}

function openUserModal(tab){
  const modal = document.getElementById('user-modal');
  if(!modal) return;
  modal.classList.add('show');
  syncAdminResume();
  if(currentUser){
    showAccountView();
    return;
  }
  document.getElementById('user-auth-view').style.display = '';
  document.getElementById('user-account-view').style.display = 'none';
  switchAuthTab(tab || 'login');
  const focusId = tab === 'register' ? 'register-name' : 'login-phone';
  setTimeout(() => document.getElementById(focusId)?.focus(), 120);
}

// A signed-in admin can jump back into the panel from the same login window.
function syncAdminResume(){
  const btn = document.getElementById('admin-resume-btn');
  if(btn) btn.style.display = isAdminLoggedIn ? '' : 'none';
}

function closeUserModal(){
  const modal = document.getElementById('user-modal');
  if(!modal) return;
  modal.classList.remove('show');
  authMessage('');
}

function closeUserModalOutside(e){
  if(e.target.id === 'user-modal') closeUserModal();
}

function showAccountView(){
  const authView = document.getElementById('user-auth-view');
  const accountView = document.getElementById('user-account-view');
  if(!authView || !accountView) return;
  authView.style.display = 'none';
  accountView.style.display = '';
  document.getElementById('account-name').textContent = currentUser?.name || 'کاربر';
  document.getElementById('account-phone').textContent = currentUser?.phone || '';
  loadMyOrders();
}

async function loadMyOrders(){
  const container = document.getElementById('my-orders');
  if(!container) return;
  container.innerHTML = '<div style="text-align:center;color:var(--text-dim);font-size:12px;padding:16px">در حال بارگذاری...</div>';
  if(!API_ONLINE){ container.innerHTML = ''; return; }
  try {
    const orders = await api('/api/auth/orders');
    if(!Array.isArray(orders) || !orders.length){
      container.innerHTML = '<div style="text-align:center;color:var(--text-dim);font-size:12px;padding:16px">هنوز سفارشی ثبت نکردی</div>';
      return;
    }
    container.innerHTML = orders.map(order => {
      const status = ORDER_STATUS_LABELS[order.status] ? order.status : 'pending';
      const date = order.createdAt ? new Date(order.createdAt) : null;
      const dateStr = date ? date.toLocaleDateString('fa-IR', { year:'numeric', month:'2-digit', day:'2-digit' }) : '';
      const items = (order.items || []).map(item => `${escapeHtml(item.name)}${item.flavor ? ` (${escapeHtml(item.flavor)})` : ''} × ${item.quantity}`).join('<br>');
      return `
        <div class="my-order">
          <div class="my-order-top">
            <span class="order-status ${status}">${ORDER_STATUS_LABELS[status]}</span>
            <span class="my-order-total">${orderTotal(order).toLocaleString()} تومان</span>
          </div>
          <div class="my-order-items">${items || '—'}</div>
          <div style="font-size:10px;color:var(--text-dim);margin-top:6px">${dateStr}</div>
        </div>
      `;
    }).join('');
  } catch(error){
    if(error.status === 401){
      currentUser = null;
      setUserButton(null);
      authMessage('نشست منقضی شده، دوباره وارد شو');
    } else {
      container.innerHTML = '<div style="text-align:center;color:#f87171;font-size:12px;padding:16px">سفارش‌ها بارگذاری نشد</div>';
    }
  }
}

function userSignedIn(message){
  setUserButton(currentUser);
  document.getElementById('login-password').value = '';
  document.getElementById('register-password').value = '';
  prefillCheckout();
  showAccountView();
  authMessage('');
  showToast(message || '✓ وارد شدی');
}

async function submitUserLogin(event){
  event.preventDefault();
  const phone = document.getElementById('login-phone').value.trim();
  const password = document.getElementById('login-password').value;
  const btn = document.getElementById('login-submit');
  if(!API_ONLINE){ authMessage('سرور فعال نیست؛ صفحه را با start.bat باز کن'); return; }
  btn.disabled = true;
  btn.textContent = 'در حال ورود...';
  authMessage('');
  try {
    const data = await api('/api/auth/login', { method: 'POST', body: { phone, password } });
    if(data && data.admin){
      currentUser = null;
      setUserButton(null);
      closeUserModal();
      isAdminLoggedIn = true;
      document.getElementById('admin-panel').classList.add('show');
      if(typeof renderAdminProducts === 'function') renderAdminProducts();
      if(typeof refreshOrders === 'function') refreshOrders();
      if(typeof startOrderPolling === 'function') startOrderPolling();
      showToast('✓ خوش اومدی ادمین!');
      return;
    }
    currentUser = data.user;
    userSignedIn('✓ خوش اومدی');
  } catch(error){
    authMessage(error.message || 'ورود انجام نشد', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'ورود به حساب';
  }
}

async function submitUserRegister(event){
  event.preventDefault();
  const name = document.getElementById('register-name').value.trim();
  const phone = document.getElementById('register-phone').value.trim();
  const password = document.getElementById('register-password').value;
  const btn = document.getElementById('register-submit');
  if(!API_ONLINE){ authMessage('سرور فعال نیست؛ صفحه را با start.bat باز کن'); return; }
  btn.disabled = true;
  btn.textContent = 'در حال ساخت حساب...';
  authMessage('');
  try {
    const data = await api('/api/auth/register', { method: 'POST', body: { name, phone, password } });
    currentUser = data.user;
    userSignedIn('✓ حساب ساخته شد');
  } catch(error){
    authMessage(error.message || 'ثبت‌نام انجام نشد', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'ساخت حساب';
  }
}

async function logoutUser(){
  try { if(API_ONLINE) await api('/api/auth/logout', { method: 'POST', body: {} }); } catch(e){}
  currentUser = null;
  setUserButton(null);
  closeUserModal();
  showToast('از حساب خارج شدی');
}

async function refreshUserSession(){
  if(!API_ONLINE){ setUserButton(null); return; }
  try {
    const data = await api('/api/auth/session');
    currentUser = data && data.user ? data.user : null;
  } catch(e){
    currentUser = null;
  }
  setUserButton(currentUser);
  if(currentUser) prefillCheckout();
}

async function refreshAdminSession(){
  if(!API_ONLINE) return;
  try {
    const data = await api('/api/admin/session');
    isAdminLoggedIn = !!(data && data.admin);
  } catch(e){
    isAdminLoggedIn = false;
  }
  syncAdminResume();
}

/* -------------------------------------------------------------------- admin */

let isAdminLoggedIn = false;

// The admin panel has exactly one way in: the normal «ورود / ثبت‌نام» form.
// Entering the admin phone number and the admin password there opens the panel.
function openAdminPanel(){
  if(isAdminLoggedIn){
    document.getElementById('admin-panel').classList.add('show');
    refreshAdminData();
    startOrderPolling();
    return;
  }
  closeAdminPanel();
  openUserModal('login');
  authMessage('برای ورود به پنل مدیریت، شماره و رمز ادمین را وارد کن', 'info');
}

function closeAdminPanel(){
  const panel = document.getElementById('admin-panel');
  if(panel) panel.classList.remove('show');
  stopOrderPolling();
}

async function logoutAdmin(){
  try { if(API_ONLINE) await api('/api/admin/logout', { method: 'POST', body: {} }); } catch(e){}
  isAdminLoggedIn = false;
  closeAdminPanel();
  syncAdminResume();
  showToast('خارج شدی');
}

const ADMIN_TABS = {
  dashboard: { title: 'داشبورد', sub: 'نمای کلی فروشگاه در یک نگاه' },
  orders: { title: 'سفارش‌ها', sub: 'پیگیری، جست‌وجو و تغییر وضعیت سفارش‌ها' },
  products: { title: 'محصولات', sub: 'مدیریت کاتالوگ فروشگاه' },
  add: { title: 'افزودن محصول', sub: 'یک محصول تازه به فروشگاه اضافه کن' },
  users: { title: 'کاربران', sub: 'حساب‌های ثبت‌نام‌شده در سایت' },
  settings: { title: 'ارسال و تخفیف', sub: 'هزینهٔ ارسال، ارسال رایگان و کدهای تخفیف' },
  tools: { title: 'ابزارها', sub: 'پشتیبان‌گیری، بازیابی و اطلاعات سیستم' },
};

function switchAdminTab(name, btn){
  // Older markup used a number here; keep it working just in case.
  if(typeof name === 'number') name = ['products', 'add', 'dashboard'][name] || 'dashboard';
  const meta = ADMIN_TABS[name] || ADMIN_TABS.dashboard;

  document.querySelectorAll('.admin-nav-btn').forEach(t => t.classList.remove('active'));
  const target = btn || document.querySelector(`.admin-nav-btn[data-admin-tab="${name}"]`);
  if(target) target.classList.add('active');

  document.querySelectorAll('.admin-view').forEach(view => view.classList.add('hidden'));
  const view = document.getElementById('admin-view-' + name);
  if(view) view.classList.remove('hidden');

  const titleEl = document.getElementById('admin-page-title');
  const subEl = document.getElementById('admin-page-sub');
  if(titleEl) titleEl.textContent = meta.title;
  if(subEl) subEl.textContent = meta.sub;

  if(name === 'users') refreshAdminUsers();
  if(name === 'orders'){ loadProductOptions(); attachSaleFormListeners(); refreshOrders(); }
  if(name === 'products' || name === 'add') renderAdminProducts();
  if(name === 'dashboard') renderSalesViews();
  if(name === 'settings') loadAdminSettings();
  if(name === 'tools'){ renderAdminInfo(); loadAdminSms(); loadAdminReviews(); }
}

function openAdminTab(name){
  switchAdminTab(name, null);
}

function renderAdminProducts(filter = ''){
  const container = document.getElementById('admin-products-list');
  const products = document.querySelectorAll('.product');

  let html = '';
  let count = 0;

  const catNames = {
    'pod': 'پاد',
    'tobacco': 'تنباکو',
    'cartridge': 'کارتریج',
    'salt': 'سالت'
  };

  products.forEach((p, index) => {
    const name = p.dataset.name || '';
    const price = +p.dataset.price || 0;
    const cat = p.dataset.category || '';
    const img = p.querySelector('img')?.src || '';
    const catName = catNames[cat] || cat;
    const stock = p.dataset.stock === undefined ? -1 : Number(p.dataset.stock);
    const stockText = stock < 0
      ? '<span class="stock-chip unlimited">نامحدود</span>'
      : stock === 0
        ? '<span class="stock-chip out">ناموجود</span>'
        : `<span class="stock-chip${stock <= 5 ? ' low' : ''}">${stock.toLocaleString('fa-IR')} عدد</span>`;

    if(filter && !name.toLowerCase().includes(filter.toLowerCase())) return;

    count++;
    html += `
      <div class="admin-product-item">
        <img src="${escapeHtml(img)}" alt="" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2260%22 height=%2260%22><rect fill=%22%23333%22 width=%2260%22 height=%2260%22/></svg>'">
        <div class="admin-product-info">
          <div class="admin-product-name">${escapeHtml(name)}</div>
          <div class="admin-product-meta">
            <span class="admin-product-price">${price.toLocaleString()} تومان</span>
            <span class="admin-product-cat">${catName}</span>
            ${stockText}
          </div>
        </div>
        <div class="admin-product-actions">
          <button class="admin-edit-btn" onclick="editProduct(${index})" title="ویرایش">✏️</button>
          <button class="admin-delete-btn" onclick="deleteProduct(${index})" title="حذف">🗑️</button>
        </div>
      </div>
    `;
  });

  if(count === 0){
    container.innerHTML = `
      <div class="admin-empty">
        <span class="emoji">📭</span>
        ${filter ? 'محصولی با این نام پیدا نشد' : 'هنوز محصولی اضافه نکردی'}
      </div>
    `;
  } else {
    container.innerHTML = html;
  }
}

function filterAdminProducts(value){
  renderAdminProducts(value);
}

function createProductCard(data){
  const card = document.createElement('div');
  card.className = 'product';
  card.dataset.name = data.name;
  card.dataset.price = data.price;
  card.dataset.category = data.category || 'pod';
  if(data.id) card.dataset.id = data.id;
  if(data.img2) card.dataset.img2 = data.img2;
  if(data.img3) card.dataset.img3 = data.img3;
  if(data.description) card.dataset.description = data.description;
  if(data.stock !== undefined && data.stock !== null) card.dataset.stock = data.stock;

  const badgeText = data.badge || '';
  let badgeClass = data.badgeClass || '';
  if(!badgeClass && badgeText) badgeClass = badgeText === 'ناموجود' ? 'badge out' : 'badge';
  const stock = data.stock === undefined || data.stock === null ? -1 : Number(data.stock);
  const outOfStock = stock === 0;
  const disabled = (data.disabled || outOfStock) ? ' disabled' : '';
  // Product text and URLs come from the database, so escape before they enter
  // innerHTML; otherwise an imported product name could inject a script.
  const name = escapeHtml(data.name);
  const note = escapeHtml(data.note);
  const img = escapeHtml(data.img || '');
  const shownBadge = outOfStock ? 'ناموجود' : badgeText;
  const shownBadgeClass = outOfStock ? 'badge out' : badgeClass;
  const stockHint = stock > 0 && stock <= 5
    ? `<div class="stock-hint low">${stock.toLocaleString('fa-IR')} عدد باقی مانده</div>`
    : '';

  card.innerHTML = `
    <div class="product-img-wrap">
      ${shownBadge ? `<span class="${escapeHtml(shownBadgeClass)}">${escapeHtml(shownBadge)}</span>` : ''}
      <img src="${img}" loading="lazy" decoding="async" alt="${name}">
    </div>
    <h3>${name}</h3>
    <div class="price">${(+data.price).toLocaleString()} تومان</div>
    ${note ? `<div class="note">${note}</div>` : ''}
    ${stockHint}
    <button class="add-cart"${disabled}>افزودن</button>
  `;

  return card;
}

function addNewProduct(e){
  e.preventDefault();

  const name = document.getElementById('new-name').value.trim();
  const price = document.getElementById('new-price').value.trim();
  const category = document.getElementById('new-category').value;
  const badge = document.getElementById('new-badge').value;
  const img = document.getElementById('new-img').value.trim();
  const img2 = document.getElementById('new-img2').value.trim();
  const img3 = document.getElementById('new-img3').value.trim();
  const note = document.getElementById('new-note').value.trim();
  const descEl = document.getElementById('new-desc');
  const description = descEl ? descEl.value.trim() : '';
  const stockRaw = document.getElementById('new-stock') ? document.getElementById('new-stock').value.trim() : '';
  const stock = stockRaw === '' ? -1 : Math.max(0, parseInt(stockRaw, 10) || 0);

  if(!name || !price){
    showToast('❌ نام و قیمت اجباریه');
    return;
  }
  if(!img){
    showToast('❌ عکس اصلی رو انتخاب کن');
    return;
  }

  const badgeMap = { new: 'جدید', special: 'ویژه', out: 'ناموجود' };
  const card = createProductCard({
    name,
    price,
    category,
    img,
    img2,
    img3,
    badge: badgeMap[badge] || '',
    badgeClass: badge === 'out' ? 'badge out' : (badge ? 'badge' : ''),
    note,
    description,
    stock,
    disabled: badge === 'out' || stock === 0
  });

  document.getElementById('products-container').appendChild(card);
  attachWishlistButtons();
  attachProductClickHandlers();
  attachCartButtons();

  saveCustomProducts();
  showToast('✓ محصول اضافه شد');
  e.target.reset();
  clearAllPreviews();
  renderAdminProducts();
  applyFilters();
  applySort();
  updateWishlistCount();
  syncProductsToServer();
}

function deleteProduct(index){
  const products = document.querySelectorAll('.product');
  const product = products[index];
  if(!product) return;

  const name = product.dataset.name;
  if(!confirm(`آیا از حذف "${name}" مطمئنی؟`)) return;

  product.remove();
  saveCustomProducts();
  renderAdminProducts();
  applyFilters();
  showToast('✓ محصول حذف شد');
  syncProductsToServer();
}

function editProduct(index){
  const products = document.querySelectorAll('.product');
  const product = products[index];
  if(!product) return;

  const currentName = product.dataset.name;
  const currentPrice = product.dataset.price;
  const currentStock = product.dataset.stock === undefined ? '-1' : product.dataset.stock;

  const newName = prompt('نام جدید:', currentName);
  if(newName === null) return;

  const newPrice = prompt('قیمت جدید (تومان):', currentPrice);
  if(newPrice === null) return;

  const newStock = prompt('موجودی انبار (خالی یا -1 یعنی نامحدود، ۰ یعنی ناموجود):', currentStock);
  if(newStock === null) return;

  const newDesc = prompt('توضیحات کامل محصول (خالی بگذاری، متن پیش‌فرض می‌آید):', product.dataset.description || '');
  if(newDesc === null) return;

  product.dataset.name = newName.trim();
  product.dataset.price = newPrice.trim();
  product.dataset.description = newDesc.trim();
  const stockValue = newStock.trim() === '' ? -1 : Math.max(-1, parseInt(newStock, 10) || 0);
  product.dataset.stock = String(stockValue);
  product.querySelector('h3').innerText = newName.trim();
  product.querySelector('.price').innerText = (+newPrice).toLocaleString() + ' تومان';

  // Keep the card's badge and button in step with the new stock count.
  const addBtn = product.querySelector('.add-cart');
  if(addBtn) addBtn.disabled = stockValue === 0;
  let badge = product.querySelector('.badge');
  if(stockValue === 0 && !badge){
    badge = document.createElement('span');
    badge.className = 'badge out';
    product.querySelector('.product-img-wrap')?.prepend(badge);
  }
  if(badge) badge.innerText = stockValue === 0 ? 'ناموجود' : (badge.innerText === 'ناموجود' ? '' : badge.innerText);
  if(badge && !badge.innerText) badge.remove();

  saveCustomProducts();
  renderAdminProducts();
  applyFilters();
  showToast('✓ ویرایش شد');
  syncProductsToServer();
}

function saveCustomProducts(){
  const products = [];
  document.querySelectorAll('.product').forEach(p => {
    const img = p.querySelector('img')?.src || '';
    products.push({
      name: p.dataset.name,
      price: p.dataset.price,
      category: p.dataset.category,
      img2: p.dataset.img2 || '',
      img3: p.dataset.img3 || '',
      img: img,
      badge: p.querySelector('.badge')?.innerText || '',
      badgeClass: p.querySelector('.badge')?.className || '',
      note: p.querySelector('.note')?.innerText || '',
      description: p.dataset.description || '',
      stock: p.dataset.stock === undefined ? -1 : Number(p.dataset.stock),
      disabled: p.querySelector('.add-cart')?.disabled || false
    });
  });

  try {
    localStorage.setItem('customProducts', JSON.stringify(products));
  } catch(e){
    console.warn('حجم محصولات زیاده', e);
    showToast('⚠️ حجم ذخیره پر شده');
  }
}

function loadCustomProducts(){
  const saved = localStorage.getItem('customProducts');
  if(!saved) return;

  try {
    const products = JSON.parse(saved);
    if(!products.length) return;

    const container = document.getElementById('products-container');
    container.innerHTML = '';

    products.forEach(p => {
      const card = document.createElement('div');
      card.className = 'product';
      card.dataset.name = p.name;
      card.dataset.price = p.price;
      card.dataset.category = p.category;
      if(p.img2) card.dataset.img2 = p.img2;
      if(p.img3) card.dataset.img3 = p.img3;
      if(p.stock !== undefined) card.dataset.stock = p.stock;

      const isOut = p.badge === 'ناموجود';
      const outOfStock = Number(p.stock) === 0;
      const disabled = p.disabled || isOut || outOfStock ? ' disabled' : '';

      card.innerHTML = `
        <div class="product-img-wrap">
          ${p.badge && p.badgeClass ? `<span class="${escapeHtml(p.badgeClass)}">${escapeHtml(p.badge)}</span>` : ''}
          <img src="${escapeHtml(p.img || '')}" loading="lazy" alt="${escapeHtml(p.name)}">
        </div>
        <h3>${escapeHtml(p.name)}</h3>
        <div class="price">${(+p.price).toLocaleString()} تومان</div>
        ${p.note ? `<div class="note">${escapeHtml(p.note)}</div>` : ''}
        <button class="add-cart"${disabled}>افزودن</button>
      `;

      container.appendChild(card);
    });
  } catch(e){
    console.warn('خطا در بارگذاری', e);
  }
}

// Full backup straight from the server: products, orders, customers, settings
// and coupons in one file. Falls back to the page contents when the API is off.
async function exportProducts(){
  if(API_ONLINE && isAdminLoggedIn){
    try {
      const res = await fetch('/api/admin/backup', { credentials: 'same-origin' });
      if(res.ok){
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `dookam-backup-${new Date().toISOString().split('T')[0]}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('✓ پشتیبان کامل (محصولات، سفارش‌ها، کاربران) ذخیره شد');
        return;
      }
    } catch(e){}
  }

  const products = [];
  document.querySelectorAll('.product').forEach(p => {
    products.push({
      name: p.dataset.name,
      price: p.dataset.price,
      category: p.dataset.category,
      img2: p.dataset.img2 || '',
      img3: p.dataset.img3 || '',
      img: p.querySelector('img')?.src || '',
      badge: p.querySelector('.badge')?.innerText || '',
      badgeClass: p.querySelector('.badge')?.className || '',
      note: p.querySelector('.note')?.innerText || '',
      stock: p.dataset.stock === undefined ? -1 : Number(p.dataset.stock),
      disabled: p.querySelector('.add-cart')?.disabled || false
    });
  });

  const dataStr = JSON.stringify(products, null, 2);
  const blob = new Blob([dataStr], {type: 'application/json'});
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = `dookam-backup-${new Date().toISOString().split('T')[0]}.json`;
  a.click();

  URL.revokeObjectURL(url);
  showToast('✓ پشتیبان‌گیری انجام شد');
}

function importProducts(event){
  const file = event.target.files[0];
  if(!file) return;

  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const parsed = JSON.parse(e.target.result);
      // Both the old product-only array and the new full backup are accepted.
      const products = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.products) ? parsed.products : null);
      if(!products) throw new Error('فرمت اشتباه');

      localStorage.setItem('customProducts', JSON.stringify(products));
      loadCustomProducts();
      reinitProductHandlers();
      renderAdminProducts();
      applyFilters();
      showToast('✓ محصولات بازیابی شد');
      syncProductsToServer();
    } catch(err){
      showToast('❌ فایل نامعتبر');
    }
  };
  reader.readAsText(file);
}

function reinitProductHandlers(){
  attachWishlistButtons();
  attachProductClickHandlers();
  attachCartButtons();
  updateWishlistCount();
}

function loadProductOptions(){
  const select = document.getElementById('sale-product');
  if(!select) return;
  select.innerHTML = '<option value="">محصول رو انتخاب کن...</option>';
  document.querySelectorAll('.product').forEach(p => {
    const name = p.dataset.name;
    if(!name || !p.dataset.price) return;
    const option = document.createElement('option');
    option.value = name;
    option.dataset.id = p.dataset.id || '';
    option.textContent = name;
    select.appendChild(option);
  });
}

function attachSaleFormListeners(){
  const productSelect = document.getElementById('sale-product');
  if(productSelect && !productSelect.dataset.listenerAttached){
    productSelect.dataset.listenerAttached = 'true';
    productSelect.addEventListener('change', function(){
      if(this.value){
        this.classList.add('has-value');
      } else {
        this.classList.remove('has-value');
      }
    });
  }

  const nameInput = document.getElementById('sale-name');
  if(nameInput && !nameInput.dataset.listenerAttached){
    nameInput.dataset.listenerAttached = 'true';
    nameInput.addEventListener('input', function(){
      if(this.value.trim()){
        this.classList.add('has-value');
      } else {
        this.classList.remove('has-value');
      }
    });
  }

  const qtyInput = document.getElementById('sale-qty');
  if(qtyInput && !qtyInput.dataset.listenerAttached){
    qtyInput.dataset.listenerAttached = 'true';
    qtyInput.addEventListener('input', function(){
      if(this.value && this.value !== '1'){
        this.classList.add('has-value');
      } else {
        this.classList.remove('has-value');
      }
    });
  }
}

async function refreshOrders(){
  if(!isAdminLoggedIn){
    adminOrders = [];
    renderSalesViews();
    return;
  }
  if(!API_ONLINE) return;
  const listEl = document.getElementById('sales-list');
  if(listEl && !adminOrders.length) listEl.innerHTML = skeletonRows(4, 'skeleton-order');
  try {
    const list = await api('/api/admin/orders');
    adminOrders = Array.isArray(list) ? list : [];
  } catch(error){
    adminOrders = [];
    if(error.status === 401){
      isAdminLoggedIn = false;
      showToast('⚠️ نشست ادمین منقضی شده، دوباره وارد شو');
    } else {
      showToast('❌ سفارش‌ها بارگذاری نشد');
    }
  }
  renderSalesViews();
  checkNewOrders();
}

/* ------------------------------------------------------- new order alerts */

let lastPendingCount = -1;
let orderPollTimer = null;

function checkNewOrders(){
  const pending = adminOrders.filter(o => o.status === 'pending').length;
  if(lastPendingCount >= 0 && pending > lastPendingCount){
    const diff = pending - lastPendingCount;
    showToast(`🔔 ${diff.toLocaleString('fa-IR')} سفارش جدید رسید`);
    notifyTitle(diff);
  }
  lastPendingCount = pending;
}

function notifyTitle(count){
  if(document.hidden){
    document.title = `(${count.toLocaleString('fa-IR')}) سفارش جدید — دوکام`;
  }
}

function startOrderPolling(){
  if(orderPollTimer || !API_ONLINE) return;
  orderPollTimer = setInterval(() => {
    if(!isAdminLoggedIn){ stopOrderPolling(); return; }
    if(!document.getElementById('admin-panel')?.classList.contains('show')) return;
    refreshOrders();
  }, 30000);
}

function stopOrderPolling(){
  if(orderPollTimer){ clearInterval(orderPollTimer); orderPollTimer = null; }
  lastPendingCount = -1;
}

document.addEventListener('visibilitychange', () => {
  if(!document.hidden) document.title = 'فروشگاه آنلاین دوکام';
});

function renderSalesViews(){
  renderSalesStats();
  renderSalesList();
  renderTopProducts();
}

function orderTotal(order){
  if(Number.isFinite(Number(order.total))) return Number(order.total);
  return (order.items || []).reduce((sum, item) => sum + (Number(item.unitPrice) || 0) * (Number(item.quantity) || 0), 0);
}

function orderItemSummary(order){
  const items = order.items || [];
  if(!items.length) return 'سفارش بدون آیتم';
  return items.map(item => {
    const flavor = item.flavor ? ` (${item.flavor})` : '';
    return `${item.name || 'محصول'}${flavor} × ${item.quantity}`;
  }).join(' + ');
}

async function addSaleManual(){
  const nameEl = document.getElementById('sale-name');
  const selectEl = document.getElementById('sale-product');
  const qtyEl = document.getElementById('sale-qty');
  const name = nameEl.value.trim();
  const option = selectEl.options[selectEl.selectedIndex];
  const productName = option ? option.value : '';
  const productId = option && option.dataset ? (option.dataset.id || '') : '';
  const qty = parseInt(qtyEl.value, 10) || 1;

  if(!name){ showToast('❌ نام مشتری رو وارد کن'); nameEl.focus(); return; }
  if(!productName){ showToast('❌ محصول رو انتخاب کن'); return; }
  if(qty < 1 || qty > 99){ showToast('❌ تعداد باید بین ۱ تا ۹۹ باشد'); return; }
  if(!API_ONLINE || !isAdminLoggedIn){ showToast('❌ برای ثبت سفارش وارد پنل شو'); return; }

  try {
    await api('/api/admin/orders', {
      method: 'POST',
      body: {
        customerName: name,
        items: [{ productId, productName, quantity: qty }]
      }
    });
    nameEl.value = '';
    selectEl.value = '';
    qtyEl.value = '1';
    nameEl.classList.remove('has-value');
    selectEl.classList.remove('has-value');
    qtyEl.classList.remove('has-value');
    await refreshOrders();
    showToast('✓ سفارش ثبت شد');
  } catch(error){
    showToast('❌ ' + (error.message || 'ثبت سفارش نشد'));
  }
}

async function setOrderStatus(orderId, nextStatus){
  if(!API_ONLINE || !isAdminLoggedIn) return;
  try {
    await api('/api/admin/orders/' + encodeURIComponent(orderId), {
      method: 'PATCH',
      body: { status: nextStatus }
    });
    const order = adminOrders.find(o => o.id === orderId);
    if(order) order.status = nextStatus;
    renderSalesViews();
    showToast('✓ وضعیت: ' + (ORDER_STATUS_LABELS[nextStatus] || nextStatus));
  } catch(error){
    showToast('❌ ' + (error.message || 'تغییر وضعیت انجام نشد'));
  }
}

function cycleOrderStatus(orderId){
  const order = adminOrders.find(o => o.id === orderId);
  if(!order) return;
  const index = ORDER_STATUS_FLOW.indexOf(order.status);
  const next = ORDER_STATUS_FLOW[(index + 1) % ORDER_STATUS_FLOW.length];
  setOrderStatus(orderId, next);
}

function kpiCard(icon, label, value, extra, tone){
  return `<div class="kpi-card${tone ? ' ' + tone : ''}">
    <div class="kpi-top"><span class="kpi-icon">${icon}</span><span class="kpi-label">${label}</span></div>
    <div class="kpi-value">${value}</div>
    ${extra ? `<div class="kpi-extra">${extra}</div>` : ''}
  </div>`;
}

function faNumber(value){
  return (+value || 0).toLocaleString('fa-IR');
}

function adminStats(){
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekStart = new Date(todayStart.getTime() - 6 * 86400000);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const at = order => new Date(order.createdAt || 0);

  const active = adminOrders.filter(o => o.status !== 'canceled');
  const todayOrders = active.filter(o => at(o) >= todayStart);
  const weekOrders = active.filter(o => at(o) >= weekStart);
  const monthOrders = active.filter(o => at(o) >= monthStart);

  return {
    todayStart, weekStart, monthStart, at, active, todayOrders, weekOrders, monthOrders,
    totalRevenue: active.reduce((sum, o) => sum + orderTotal(o), 0),
    todayRevenue: todayOrders.reduce((sum, o) => sum + orderTotal(o), 0),
    monthRevenue: monthOrders.reduce((sum, o) => sum + orderTotal(o), 0),
    pending: adminOrders.filter(o => o.status === 'pending').length,
    inProgress: adminOrders.filter(o => o.status === 'confirmed' || o.status === 'sent').length,
    done: adminOrders.filter(o => o.status === 'done').length,
    canceled: adminOrders.filter(o => o.status === 'canceled').length,
    products: document.querySelectorAll('.product').length,
  };
}

function renderSalesStats(){
  const container = document.getElementById('stats-grid');
  if(!container) return;

  const s = adminStats();
  const money = value => (+value).toLocaleString();

  container.innerHTML = [
    kpiCard('💰', 'کل درآمد', `${money(s.totalRevenue)} <small>تومان</small>`, `${faNumber(s.active.length)} سفارش فعال`, 'kpi-gold'),
    kpiCard('📅', 'فروش امروز', `${money(s.todayRevenue)} <small>تومان</small>`, `${faNumber(s.todayOrders.length)} سفارش امروز`, 'kpi-green'),
    kpiCard('🗓️', 'فروش این ماه', `${money(s.monthRevenue)} <small>تومان</small>`, `${faNumber(s.monthOrders.length)} سفارش در ماه`, ''),
    kpiCard('🧾', 'سفارش‌های فعال', faNumber(s.active.length), `${faNumber(s.pending)} در انتظار`, 'kpi-purple'),
    kpiCard('✅', 'تحویل شده', faNumber(s.done), `${faNumber(s.inProgress)} در جریان`, ''),
    kpiCard('👥', 'کاربران', faNumber(adminUsers.length), 'حساب ثبت‌نام‌شده', 'kpi-blue'),
    kpiCard('📦', 'محصولات', faNumber(s.products), 'در کاتالوگ', ''),
  ].join('');

  renderDashboardChart(s);
  renderStatusBreakdown(s);
  renderRecentOrders(s);
  renderNavBadges();
}

function renderNavBadges(){
  const ordersBadge = document.getElementById('nav-orders-badge');
  if(ordersBadge) ordersBadge.textContent = faNumber(adminOrders.filter(o => o.status === 'pending').length);

  const usersBadge = document.getElementById('nav-users-badge');
  if(usersBadge) usersBadge.textContent = faNumber(adminUsers.length);

  const hint = document.getElementById('orders-count-hint');
  if(hint) hint.textContent = `${faNumber(adminOrders.length)} سفارش`;
}

function renderDashboardChart(stats){
  const container = document.getElementById('admin-chart');
  if(!container) return;
  const s = stats || adminStats();
  const days = [];
  for(let i = 6; i >= 0; i--){
    const start = new Date(s.todayStart.getTime() - i * 86400000);
    const end = new Date(start.getTime() + 86400000);
    const total = s.active
      .filter(order => { const when = s.at(order); return when >= start && when < end; })
      .reduce((sum, order) => sum + orderTotal(order), 0);
    days.push({
      total,
      label: start.toLocaleDateString('fa-IR', { weekday: 'short' }),
      date: start.toLocaleDateString('fa-IR', { month: '2-digit', day: '2-digit' }),
    });
  }
  const max = Math.max(1, ...days.map(day => day.total));
  container.innerHTML = days.map(day => {
    const height = Math.max(day.total ? 8 : 2, Math.round((day.total / max) * 100));
    return `<div class="chart-col" title="${day.date} — ${day.total.toLocaleString()} تومان">
      <div class="chart-bar"><div class="chart-fill" style="height:${height}%"></div></div>
      <div class="chart-label">${day.label}</div>
    </div>`;
  }).join('');
}

function renderStatusBreakdown(stats){
  const container = document.getElementById('status-breakdown');
  if(!container) return;
  const s = stats || adminStats();
  const rows = [
    ['pending', 'در انتظار', s.pending],
    ['confirmed', 'تأیید شده', adminOrders.filter(o => o.status === 'confirmed').length],
    ['sent', 'ارسال شده', adminOrders.filter(o => o.status === 'sent').length],
    ['done', 'تحویل شده', s.done],
    ['canceled', 'لغو شده', s.canceled],
  ];
  const total = Math.max(1, adminOrders.length);
  container.innerHTML = rows.map(([key, label, count]) => `
    <div class="status-row">
      <span class="status-dot ${key}"></span>
      <span class="status-name">${label}</span>
      <span class="status-bar"><i class="${key}" style="width:${Math.round(count / total * 100)}%"></i></span>
      <span class="status-count">${faNumber(count)}</span>
    </div>
  `).join('');
}

function renderRecentOrders(stats){
  const container = document.getElementById('admin-recent-orders');
  if(!container) return;
  const s = stats || adminStats();
  const recent = [...s.active].sort((a, b) => s.at(b) - s.at(a)).slice(0, 5);

  if(!recent.length){
    container.innerHTML = '<div class="admin-empty"><span class="emoji">🧾</span>هنوز سفارشی ثبت نشده</div>';
    return;
  }

  container.innerHTML = recent.map(order => {
    const status = ORDER_STATUS_LABELS[order.status] ? order.status : 'pending';
    const date = s.at(order).toLocaleDateString('fa-IR', { month: '2-digit', day: '2-digit' });
    return `<div class="recent-order">
      <div class="recent-order-main">
        <div class="recent-order-name">${escapeHtml(order.customerName || 'مهمان')}</div>
        <div class="recent-order-items">${escapeHtml(orderItemSummary(order))}</div>
      </div>
      <div class="recent-order-side">
        <span class="order-status ${status}">${ORDER_STATUS_LABELS[status]}</span>
        <span class="recent-order-total">${orderTotal(order).toLocaleString()}</span>
        <span class="recent-order-date">${date}</span>
      </div>
    </div>`;
  }).join('');
}

function renderSalesList(){
  const container = document.getElementById('sales-list');
  if(!container) return;
  const s = adminStats();

  let filtered = adminOrders;
  if(currentSaleFilter === 'today') filtered = adminOrders.filter(o => s.at(o) >= s.todayStart);
  else if(currentSaleFilter === 'week') filtered = adminOrders.filter(o => s.at(o) >= s.weekStart);
  else if(currentSaleFilter === 'month') filtered = adminOrders.filter(o => s.at(o) >= s.monthStart);

  if(orderStatusFilter && orderStatusFilter !== 'all'){
    filtered = filtered.filter(o => (ORDER_STATUS_LABELS[o.status] ? o.status : 'pending') === orderStatusFilter);
  }

  const search = orderSearch.trim().toLowerCase();
  if(search){
    filtered = filtered.filter(o => {
      const haystack = [o.customerName, o.phone, ...(o.items || []).map(item => item.name)]
        .join(' ')
        .toLowerCase();
      return haystack.includes(search);
    });
  }

  filtered = [...filtered].sort((a, b) => s.at(b) - s.at(a));

  if(filtered.length === 0){
    container.innerHTML = `<div class="sales-empty">
      <span class="emoji">🔍</span>
      ${adminOrders.length ? 'سفارشی با این مشخصات پیدا نشد' : 'هنوز سفارشی ثبت نشده'}
    </div>`;
    return;
  }

  container.innerHTML = filtered.map(order => {
    const date = s.at(order);
    const dateStr = date.toLocaleDateString('fa-IR', { year: 'numeric', month: '2-digit', day: '2-digit' });
    const timeStr = date.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    const status = ORDER_STATUS_LABELS[order.status] ? order.status : 'pending';
    const phone = order.phone ? `<span>📞 ${escapeHtml(order.phone)}</span>` : '';
    const note = order.note ? `<span title="${escapeHtml(order.note)}">📝 یادداشت</span>` : '';
    const member = order.userId ? '<span title="کاربر ثبت‌نام‌شده">✅ عضو سایت</span>' : '';
    const options = ORDER_STATUS_FLOW
      .map(key => `<option value="${key}"${key === status ? ' selected' : ''}>${ORDER_STATUS_LABELS[key]}</option>`)
      .join('');

    return `
      <div class="sale-item">
        <div class="sale-item-info">
          <div class="sale-product-name">${escapeHtml(orderItemSummary(order))}</div>
          <div class="sale-meta">
            <span>👤 ${escapeHtml(order.customerName || 'مهمان')}</span>
            ${phone}
            ${member}
            ${note}
          </div>
        </div>
        <div class="sale-amount">${orderTotal(order).toLocaleString()}</div>
        <div class="sale-date">${dateStr}<br>${timeStr}</div>
        <select class="order-status-select" onchange="setOrderStatus('${order.id}', this.value)">${options}</select>
        <button class="sale-print" onclick="printInvoice('${order.id}')" title="چاپ فاکتور">🧾</button>
        <button class="sale-delete" onclick="deleteSale('${order.id}')" title="حذف سفارش">🗑️</button>
      </div>
    `;
  }).join('');
}

function filterSales(filter, btn){
  currentSaleFilter = filter;
  document.querySelectorAll('.sales-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderSalesList();
}

function deleteSale(id){
  if(!confirm('این سفارش کامل حذف بشه؟')) return;
  if(!API_ONLINE || !isAdminLoggedIn){ showToast('❌ برای حذف وارد پنل شو'); return; }
  api('/api/admin/orders/' + encodeURIComponent(id), { method: 'DELETE' })
    .then(() => { adminOrders = adminOrders.filter(o => o.id !== id); renderSalesViews(); showToast('✓ سفارش حذف شد'); })
    .catch(error => showToast('❌ ' + (error.message || 'حذف انجام نشد')));
}

// Printable invoice for one order. It opens a small window with its own styles,
// so the admin panel layout is never disturbed by printing.
function printInvoice(orderId){
  const order = adminOrders.find(o => o.id === orderId);
  if(!order){ showToast('❌ سفارش پیدا نشد'); return; }

  const items = Array.isArray(order.items) ? order.items : [];
  const lineTotal = item => (Number(item.unitPrice) || 0) * (Number(item.quantity) || 0);
  const subtotal = Number(order.subtotal) > 0
    ? Number(order.subtotal)
    : items.reduce((sum, item) => sum + lineTotal(item), 0);
  const shipping = Number(order.shipping) || 0;
  const discount = Number(order.discount) || 0;
  const total = orderTotal(order);

  const when = new Date(order.createdAt || Date.now());
  const dateStr = when.toLocaleDateString('fa-IR', { year: 'numeric', month: '2-digit', day: '2-digit' });
  const timeStr = when.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  const code = String(order.id || '').slice(0, 8);
  const statusLabel = ORDER_STATUS_LABELS[order.status] || 'در انتظار تأیید';

  const rows = items.length
    ? items.map((item, index) => `
        <tr>
          <td>${faNumber(index + 1)}</td>
          <td>${escapeHtml(item.name || 'محصول')}${item.flavor ? ' — ' + escapeHtml(item.flavor) : ''}</td>
          <td>${faNumber(item.quantity)}</td>
          <td>${(Number(item.unitPrice) || 0).toLocaleString()}</td>
          <td>${lineTotal(item).toLocaleString()}</td>
        </tr>`).join('')
    : '<tr><td colspan="5" class="empty">این سفارش آیتمی ندارد</td></tr>';

  const html = `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<title>فاکتور ${escapeHtml(code)} — دوکام</title>
<link href="/assets/fonts/vazirmatn.css" rel="stylesheet">
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:28px;font-family:Vazirmatn,Tahoma,sans-serif;color:#111827;background:#fff;font-size:13px}
  .head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #8b5cf6;padding-bottom:14px;margin-bottom:18px}
  .brand{font-size:22px;font-weight:900;color:#7c3aed}
  .brand small{display:block;font-size:11px;font-weight:600;color:#6b7280;margin-top:4px}
  .doc{text-align:left;font-size:12px;color:#374151;line-height:1.9}
  .doc b{color:#111827}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:18px}
  .box{border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;line-height:2}
  .box span{color:#6b7280;font-size:11px;display:block}
  table{width:100%;border-collapse:collapse;margin-bottom:16px}
  th,td{border:1px solid #e5e7eb;padding:8px 10px;text-align:right}
  th{background:#f3f4f6;font-size:12px}
  td.empty{text-align:center;color:#9ca3af}
  .totals{margin-right:auto;width:60%;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden}
  .totals div{display:flex;justify-content:space-between;padding:8px 12px;border-bottom:1px solid #f3f4f6}
  .totals div:last-child{border-bottom:none;background:#f5f3ff;font-weight:900;font-size:14px}
  .note{margin-top:14px;font-size:12px;color:#374151;border-right:3px solid #8b5cf6;padding-right:10px}
  .foot{margin-top:26px;border-top:1px dashed #d1d5db;padding-top:10px;font-size:11px;color:#6b7280;display:flex;justify-content:space-between}
  @page{size:A4;margin:14mm}
</style>
</head>
<body>
  <div class="head">
    <div class="brand">دوکام<small>فروشگاه آنلاین پاد و تنباکو</small></div>
    <div class="doc">
      <b>فاکتور فروش</b><br>
      شماره: ${escapeHtml(code)}<br>
      تاریخ: ${escapeHtml(dateStr)} — ${escapeHtml(timeStr)}<br>
      وضعیت: ${escapeHtml(statusLabel)}
    </div>
  </div>

  <div class="grid">
    <div class="box"><span>مشتری</span>${escapeHtml(order.customerName || 'مهمان')}</div>
    <div class="box"><span>شماره تماس</span>${escapeHtml(order.phone || '—')}</div>
  </div>

  <table>
    <thead>
      <tr><th style="width:40px">#</th><th>کالا</th><th style="width:70px">تعداد</th><th style="width:110px">قیمت واحد</th><th style="width:120px">جمع</th></tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="totals">
    <div><span>جمع کالاها</span><span>${subtotal.toLocaleString()} تومان</span></div>
    <div><span>هزینهٔ ارسال</span><span>${shipping ? shipping.toLocaleString() + ' تومان' : 'رایگان'}</span></div>
    ${discount ? `<div><span>تخفیف${order.coupon ? ' (' + escapeHtml(order.coupon) + ')' : ''}</span><span>− ${discount.toLocaleString()} تومان</span></div>` : ''}
    <div><span>مبلغ نهایی</span><span>${total.toLocaleString()} تومان</span></div>
  </div>

  ${order.note ? `<div class="note">یادداشت سفارش: ${escapeHtml(order.note)}</div>` : ''}

  <div class="foot">
    <span>از خرید شما ممنونیم 🌿</span>
    <span>ضمانت مرجوعی تا ۲۲ ساعت پس از دریافت</span>
  </div>
</body>
</html>`;

  const win = window.open('', '_blank');
  if(!win){ showToast('❌ مرورگر پنجرهٔ چاپ را باز نکرد؛ اجازهٔ pop-up بده'); return; }
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => { try { win.print(); } catch(e){} }, 400);
}

function renderTopProducts(){
  const container = document.getElementById('top-products-list');
  if(!container) return;

  const productCounts = {};
  adminOrders.forEach(order => {
    if(order.status === 'canceled') return;
    (order.items || []).forEach(item => {
      const name = item.name || 'محصول';
      const quantity = Number(item.quantity) || 0;
      productCounts[name] = productCounts[name] || { count: 0, total: 0 };
      productCounts[name].count += quantity;
      productCounts[name].total += (Number(item.unitPrice) || 0) * quantity;
    });
  });

  const sorted = Object.entries(productCounts)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 5);

  if(sorted.length === 0){
    container.innerHTML = `
      <div class="sales-empty">
        <span class="emoji">📊</span>
        هنوز فروشی ثبت نشده
      </div>
    `;
    return;
  }

  container.innerHTML = sorted.map(([name, data], index) => {
    const rankClass = index === 0 ? 'rank-1' :
                      index === 1 ? 'rank-2' :
                      index === 2 ? 'rank-3' : 'rank-other';
    const medal = index === 0 ? '🥇' :
                  index === 1 ? '🥈' :
                  index === 2 ? '🥉' : (index + 1);

    return `
      <div class="top-product-item">
        <div class="top-product-rank ${rankClass}">${medal}</div>
        <div class="top-product-info">
          <div class="top-product-name">${escapeHtml(name)}</div>
          <div class="top-product-stats">
            ${data.total.toLocaleString()} تومان درآمد
          </div>
        </div>
        <div class="top-product-count">${data.count} عدد</div>
      </div>
    `;
  }).join('');
}

function filterOrdersList(value){
  orderSearch = value || '';
  renderSalesList();
}

function filterOrdersStatus(value){
  orderStatusFilter = value || 'all';
  renderSalesList();
}

async function refreshAdminData(){
  if(!isAdminLoggedIn) return;
  await Promise.all([refreshOrders(), refreshAdminUsers()]);
  renderAdminProducts();
  renderSalesViews();
  renderAdminInfo();
}

let adminUserSearch = '';

async function refreshAdminUsers(){
  if(!API_ONLINE || !isAdminLoggedIn){
    adminUsers = [];
    renderAdminUsers();
    return;
  }
  const listEl = document.getElementById('admin-users-list');
  if(listEl && !adminUsers.length) listEl.innerHTML = skeletonRows(4, 'skeleton-user');
  try {
    const list = await api('/api/admin/users');
    adminUsers = Array.isArray(list) ? list : [];
  } catch(error){
    adminUsers = [];
    if(error.status === 401){
      isAdminLoggedIn = false;
      showToast('⚠️ نشست ادمین منقضی شده، دوباره وارد شو');
    }
  }
  renderAdminUsers();
  renderNavBadges();
  renderSalesStats();
}

function renderAdminUsers(filter){
  const container = document.getElementById('admin-users-list');
  if(!container) return;

  if(filter !== undefined) adminUserSearch = filter;
  const term = adminUserSearch.trim().toLowerCase();
  const list = term
    ? adminUsers.filter(user => [user.name, user.phone].join(' ').toLowerCase().includes(term))
    : adminUsers;

  const hint = document.getElementById('users-count-hint');
  if(hint) hint.textContent = `${faNumber(adminUsers.length)} کاربر`;

  if(!list.length){
    container.innerHTML = `<div class="admin-empty">
      <span class="emoji">👥</span>
      ${adminUsers.length ? 'کاربری با این مشخصات پیدا نشد' : 'هنوز کسی در سایت ثبت‌نام نکرده'}
    </div>`;
    return;
  }

  const faDate = value => value
    ? new Date(value).toLocaleDateString('fa-IR', { year: 'numeric', month: '2-digit', day: '2-digit' })
    : '—';

  container.innerHTML = list.map(user => {
    const initial = escapeHtml(String(user.name || '?').trim().charAt(0) || '?');
    return `<div class="admin-user-item">
      <div class="admin-user-avatar">${initial}</div>
      <div class="admin-user-info">
        <div class="admin-user-name">${escapeHtml(user.name || 'کاربر')}</div>
        <div class="admin-user-meta">
          <span>📱 ${escapeHtml(user.phone || '')}</span>
          <span>🗓️ عضویت: ${faDate(user.createdAt)}</span>
          <span>🕒 آخرین ورود: ${faDate(user.lastLoginAt)}</span>
        </div>
      </div>
      <div class="admin-user-stats">
        <div class="admin-user-stat"><b>${faNumber(user.orders || 0)}</b><span>سفارش</span></div>
        <div class="admin-user-stat"><b>${(+user.spent || 0).toLocaleString()}</b><span>تومان</span></div>
      </div>
      <button class="admin-delete-btn" onclick="deleteAdminUser('${user.id}')" title="حذف کاربر">🗑️</button>
    </div>`;
  }).join('');
}

function filterAdminUsers(value){
  renderAdminUsers(value);
}

function deleteAdminUser(id){
  const user = adminUsers.find(item => item.id === id);
  if(!confirm(`حساب ${user ? user.name : 'این کاربر'} حذف بشه؟`)) return;
  if(!API_ONLINE || !isAdminLoggedIn){ showToast('❌ برای حذف وارد پنل شو'); return; }
  api('/api/admin/users/' + encodeURIComponent(id), { method: 'DELETE' })
    .then(() => {
      adminUsers = adminUsers.filter(item => item.id !== id);
      renderAdminUsers();
      renderNavBadges();
      renderSalesStats();
      showToast('✓ کاربر حذف شد');
    })
    .catch(error => showToast('❌ ' + (error.message || 'حذف انجام نشد')));
}

async function renderAdminInfo(){
  const container = document.getElementById('admin-info-list');
  if(!container) return;
  container.innerHTML = '<div class="admin-info-row"><span>در حال خواندن اطلاعات...</span></div>';

  let info = null;
  try { info = await api('/api/admin/info'); } catch(e){}

  const storage = info
    ? (info.storage === 'sqlite' ? `دیتابیس SQLite — ${info.file}` : `فایل JSON — ${info.file}`)
    : '—';
  const rows = [
    ['🗄️ ذخیره‌سازی', storage],
    ['📦 محصولات', faNumber(document.querySelectorAll('.product').length)],
    ['🧾 سفارش‌ها', faNumber(adminOrders.length)],
    ['👥 کاربران', faNumber(adminUsers.length)],
    ['🟢 نسخهٔ Node', info ? info.node : '—'],
    ['🔐 نشست ادمین', 'فعال'],
  ];
  container.innerHTML = rows
    .map(([label, value]) => `<div class="admin-info-row"><span>${label}</span><b>${escapeHtml(String(value))}</b></div>`)
    .join('');
}

/* ------------------------------------------------------- shipping & coupons */

let adminCoupons = [];

/* ------------------------------------------------------------------- sms */

async function loadAdminSms(){
  const box = document.getElementById('admin-sms-info');
  if(!box) return;
  if(!API_ONLINE || !isAdminLoggedIn) return;

  const badge = document.getElementById('sms-status-badge');
  try {
    const data = await api('/api/admin/sms');
    const configured = !!data.configured;
    if(badge){
      badge.textContent = configured ? '✓ آمادهٔ ارسال' : 'فقط ثبت در فایل';
      badge.classList.toggle('sms-badge-on', configured);
      badge.classList.toggle('sms-badge-off', !configured);
    }
    const rows = [
      ['📡 سرویس', configured ? data.provider : 'تنظیم نشده'],
      ['📱 شمارهٔ ادمین', data.adminPhone || '—'],
      ['🗂️ پیام‌های ثبت‌شده', faNumber(data.outboxMessages || 0)],
    ];
    box.innerHTML = rows
      .map(([label, value]) => `<div class="admin-info-row"><span>${label}</span><b>${escapeHtml(String(value))}</b></div>`)
      .join('');
  } catch(error){
    box.innerHTML = '<div class="admin-info-row"><span>وضعیت پیامک خوانده نشد</span></div>';
  }
}

async function loadAdminReviews(){
  const box = document.getElementById('admin-reviews-list');
  const count = document.getElementById('admin-reviews-count');
  if(!box) return;
  if(!API_ONLINE || !isAdminLoggedIn) return;

  box.innerHTML = '<div class="admin-info-row"><span>در حال خواندن نظرات...</span></div>';
  try {
    const list = await api('/api/admin/reviews');
    const reviews = Array.isArray(list) ? list : [];
    if(count) count.textContent = reviews.length ? `${faNumber(reviews.length)} نظر` : 'بدون نظر';
    if(!reviews.length){
      box.innerHTML = '<div class="admin-info-row"><span>هنوز هیچ نظری ثبت نشده</span></div>';
      return;
    }
    box.innerHTML = reviews.map(r => `
      <div class="admin-review-row">
        <div class="admin-review-head">
          <b>${escapeHtml(r.name || 'مشتری')}</b>
          <span class="admin-review-stars">${starsText(r.stars)}</span>
        </div>
        <span class="admin-review-product">${escapeHtml(r.productName || '')}</span>
        <p class="admin-review-text">${escapeHtml(r.text || '')}</p>
        <button type="button" class="admin-link admin-review-del" onclick="deleteAdminReview('${escapeHtml(r.id)}')">🗑️ حذف نظر</button>
      </div>`).join('');
  } catch(error){
    box.innerHTML = '<div class="admin-info-row"><span>نظرات خوانده نشد</span></div>';
  }
}

async function deleteAdminReview(id){
  if(!API_ONLINE || !isAdminLoggedIn) return;
  if(!confirm('این نظر حذف شود؟')) return;
  try {
    await api('/api/admin/reviews/' + encodeURIComponent(id), { method: 'DELETE' });
    showToast('✓ نظر حذف شد');
    loadAdminReviews();
  } catch(error){
    showToast('❌ ' + (error.message || 'حذف نشد'));
  }
}

async function sendSmsTest(){
  if(!API_ONLINE || !isAdminLoggedIn){ showToast('❌ وارد پنل شو'); return; }
  const btn = document.getElementById('sms-test-btn');
  if(btn){ btn.disabled = true; btn.textContent = 'در حال ارسال...'; }
  try {
    const data = await api('/api/admin/sms/test', { method: 'POST', body: {} });
    if(data && data.ok){
      showToast(data.simulated ? '✓ پیامک آزمایشی در فایل ثبت شد (سرویس تنظیم نشده)' : '✓ پیامک آزمایشی ارسال شد');
    } else {
      showToast('❌ ' + ((data && data.error) || 'ارسال نشد'));
    }
    loadAdminSms();
  } catch(error){
    showToast('❌ ' + (error.message || 'ارسال نشد'));
  } finally {
    if(btn){ btn.disabled = false; btn.textContent = '📤 ارسال پیامک آزمایشی'; }
  }
}

async function loadAdminSettings(){
  if(!API_ONLINE || !isAdminLoggedIn) return;
  try {
    const data = await api('/api/admin/settings');
    const s = (data && data.settings) || {};
    storeSettings = { ...storeSettings, ...s };
    adminCoupons = Array.isArray(data && data.coupons) ? data.coupons : [];

    const set = (id, value) => {
      const el = document.getElementById(id);
      if(el) el.value = value === undefined || value === null ? '' : value;
    };
    set('set-shipping', s.shippingCost || 0);
    set('set-free-from', s.freeShippingFrom || 0);
    set('set-shipping-note', s.shippingNote || '');
    set('set-packing-note', s.packingNote || '');

    renderCoupons();
    renderCart();
  } catch(error){
    showToast('❌ ' + (error.message || 'تنظیمات بارگذاری نشد'));
  }
}

async function saveShippingSettings(event){
  event.preventDefault();
  if(!API_ONLINE || !isAdminLoggedIn){ showToast('❌ وارد پنل شو'); return; }
  const btn = document.getElementById('shipping-submit');
  if(btn){ btn.disabled = true; btn.textContent = 'در حال ذخیره...'; }
  try {
    const data = await api('/api/admin/settings', {
      method: 'POST',
      body: {
        settings: {
          shippingCost: Number(document.getElementById('set-shipping').value) || 0,
          freeShippingFrom: Number(document.getElementById('set-free-from').value) || 0,
          shippingNote: document.getElementById('set-shipping-note').value,
          packingNote: document.getElementById('set-packing-note').value,
        },
        coupons: adminCoupons,
      },
    });
    storeSettings = { ...storeSettings, ...(data.settings || {}) };
    adminCoupons = Array.isArray(data.coupons) ? data.coupons : adminCoupons;
    renderCoupons();
    renderCart();
    showToast('✓ تنظیمات ارسال ذخیره شد');
  } catch(error){
    showToast('❌ ' + (error.message || 'ذخیره نشد'));
  } finally {
    if(btn){ btn.disabled = false; btn.textContent = '💾 ذخیرهٔ تنظیمات ارسال'; }
  }
}

async function persistCoupons(){
  const data = await api('/api/admin/settings', {
    method: 'POST',
    body: { coupons: adminCoupons },
  });
  adminCoupons = Array.isArray(data.coupons) ? data.coupons : adminCoupons;
  renderCoupons();
}

async function addCoupon(event){
  event.preventDefault();
  if(!API_ONLINE || !isAdminLoggedIn){ showToast('❌ وارد پنل شو'); return; }

  const code = document.getElementById('coupon-code').value.trim().toUpperCase();
  const type = document.getElementById('coupon-type').value;
  const value = Number(document.getElementById('coupon-value').value) || 0;
  const minTotal = Number(document.getElementById('coupon-min').value) || 0;
  const maxUses = Number(document.getElementById('coupon-max').value) || 0;

  if(!/^[A-Z0-9_-]{3,30}$/.test(code)){
    showToast('❌ کد فقط حروف انگلیسی، عدد، - و _ باشد');
    return;
  }
  if(value <= 0){ showToast('❌ مقدار تخفیف را وارد کن'); return; }
  if(type === 'percent' && value > 90){ showToast('❌ درصد تخفیف حداکثر ۹۰ است'); return; }
  if(adminCoupons.some(c => c.code === code)){ showToast('❌ این کد قبلاً ساخته شده'); return; }

  adminCoupons = [...adminCoupons, { code, type, value, minTotal, maxUses, uses: 0, active: true }];
  try {
    await persistCoupons();
    event.target.reset();
    showToast('✓ کد تخفیف ساخته شد');
  } catch(error){
    adminCoupons = adminCoupons.filter(c => c.code !== code);
    showToast('❌ ' + (error.message || 'ذخیره نشد'));
  }
}

async function toggleCoupon(code){
  adminCoupons = adminCoupons.map(c => (c.code === code ? { ...c, active: !c.active } : c));
  try { await persistCoupons(); } catch(error){ showToast('❌ ' + (error.message || 'ذخیره نشد')); }
}

async function removeCoupon(code){
  if(!confirm(`کد تخفیف ${code} حذف شود؟`)) return;
  const before = adminCoupons;
  adminCoupons = adminCoupons.filter(c => c.code !== code);
  try {
    await persistCoupons();
    showToast('✓ کد حذف شد');
  } catch(error){
    adminCoupons = before;
    renderCoupons();
    showToast('❌ ' + (error.message || 'حذف نشد'));
  }
}

function renderCoupons(){
  const box = document.getElementById('coupon-list');
  const hint = document.getElementById('coupons-count-hint');
  if(hint) hint.textContent = `${adminCoupons.length.toLocaleString('fa-IR')} کد`;
  if(!box) return;

  if(!adminCoupons.length){
    box.innerHTML = '<div class="admin-empty"><span class="emoji">🎟️</span>هنوز کد تخفیفی نساخته‌ای</div>';
    return;
  }

  box.innerHTML = adminCoupons.map(coupon => {
    const label = coupon.type === 'percent'
      ? `${coupon.value}٪`
      : `${Number(coupon.value).toLocaleString()} تومان`;
    const limit = coupon.maxUses > 0 ? `${coupon.uses}/${coupon.maxUses}` : `${coupon.uses} استفاده`;
    const min = coupon.minTotal > 0 ? `حداقل ${Number(coupon.minTotal).toLocaleString()} تومان` : 'بدون حداقل خرید';
    return `<div class="coupon-item${coupon.active ? '' : ' inactive'}">
      <div class="coupon-item-main">
        <b dir="ltr">${escapeHtml(coupon.code)}</b>
        <span class="coupon-amount">${escapeHtml(label)}</span>
      </div>
      <div class="coupon-item-meta">
        <span>${escapeHtml(min)}</span>
        <span>${escapeHtml(limit)}</span>
      </div>
      <div class="coupon-item-actions">
        <button type="button" class="admin-btn-ghost" onclick="toggleCoupon('${escapeHtml(coupon.code)}')">${coupon.active ? 'غیرفعال' : 'فعال'}</button>
        <button type="button" class="admin-delete-btn" onclick="removeCoupon('${escapeHtml(coupon.code)}')" title="حذف">🗑️</button>
      </div>
    </div>`;
  }).join('');
}

/* ------------------------------------------------------------- admin password */

async function changeAdminPassword(event){
  event.preventDefault();
  const current = document.getElementById('pw-current').value;
  const next = document.getElementById('pw-new').value;
  const repeat = document.getElementById('pw-repeat').value;
  const btn = document.getElementById('pw-submit');

  if(next !== repeat){ showToast('❌ تکرار رمز جدید یکسان نیست'); return; }
  if(next.length < 6){ showToast('❌ رمز جدید حداقل ۶ کاراکتر باشد'); return; }

  btn.disabled = true;
  btn.textContent = 'در حال ذخیره...';
  try {
    await api('/api/admin/password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
    event.target.reset();
    showToast('✓ رمز ادمین عوض شد');
  } catch(error){
    showToast('❌ ' + (error.message || 'تغییر رمز انجام نشد'));
  } finally {
    btn.disabled = false;
    btn.textContent = '🔐 ذخیرهٔ رمز جدید';
  }
}

function prefillCheckout(){
  let saved = null;
  if(currentUser) saved = { name: currentUser.name, phone: currentUser.phone };
  else {
    try { saved = JSON.parse(localStorage.getItem('dookam_customer') || 'null'); } catch(e){ saved = null; }
  }
  if(!saved) return;
  const nameEl = document.getElementById('co-name');
  const phoneEl = document.getElementById('co-phone');
  if(nameEl && !nameEl.value && saved.name) nameEl.value = saved.name;
  if(phoneEl && !phoneEl.value && saved.phone) phoneEl.value = saved.phone;
}

if(!API_ONLINE) loadCustomProducts();
attachWishlistButtons();
attachProductClickHandlers();
attachCartButtons();
document.querySelector('.category-btn.active').click();
updateWishlistCount();
renderCart();
prefillCheckout();
loadSettings();
refreshUserSession();
refreshAdminSession();
loadProductsFromServer();

/* ------------------------------------------------------- modern polish */
// Header tightens after the first scroll and sections fade in as they arrive.
(function initModernPolish(){
  const header = document.querySelector('header');
  if(header){
    const sync = () => header.classList.toggle('scrolled', window.scrollY > 24);
    window.addEventListener('scroll', sync, { passive: true });
    sync();
  }

  const reduceMotion = window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if(reduceMotion || !('IntersectionObserver' in window)) return;

  const targets = document.querySelectorAll(
    '#products-section .section-head, #about-us, .site-footer, .hero-trust'
  );
  if(!targets.length) return;

  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if(!entry.isIntersecting) return;
      entry.target.classList.add('reveal-in');
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });

  targets.forEach(el => {
    el.classList.add('reveal-ready');
    observer.observe(el);
  });
})();

/* ------------------------------------------------------- bottom nav (mobile) */
(function initBottomNav(){
  const nav = document.querySelector('.bottom-nav');
  if(!nav) return;

  const items = nav.querySelectorAll('.bottom-nav-item');
  const setActive = (key) => {
    items.forEach(el => el.classList.toggle('active', el.dataset.nav === key));
  };

  items.forEach(el => {
    el.addEventListener('click', () => {
      const key = el.dataset.nav;
      if(key === 'home' || key === 'products' || key === 'cart') setActive(key);
    });
  });

  // Highlight "محصولات" while the catalogue is on screen.
  const products = document.getElementById('products-section');
  if(products && 'IntersectionObserver' in window){
    new IntersectionObserver((entries) => {
      entries.forEach(entry => setActive(entry.isIntersecting ? 'products' : 'home'));
    }, { threshold: 0.12 }).observe(products);
  }
})();

/* ---------------------------------------------------- pointer spotlight */
(function initSpotlight(){
  const reduce = window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia && window.matchMedia('(pointer: fine)').matches;
  if(reduce || !finePointer) return;

  let frame = 0;
  let lastX = 0;
  let lastY = 0;

  window.addEventListener('pointermove', (event) => {
    lastX = event.clientX;
    lastY = event.clientY;
    if(frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const root = document.documentElement;
      root.style.setProperty('--mx', lastX + 'px');
      root.style.setProperty('--my', lastY + 'px');
    });
  }, { passive: true });
})();
