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
      disabled: !!p.querySelector('.add-cart')?.disabled,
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
    applyFilters();
    applySort();
    return true;
  } catch(e){
    return false;
  }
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
  if(p.style.display==='block'){
    p.style.transform='scale(0)';
    setTimeout(()=>p.style.display='none',300);
  } else {
    p.style.display='block';
    setTimeout(()=>p.style.transform='scale(1)',10);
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
  applyFilters();
}


let priceMin = 0;
let priceMax = Infinity;
let wishlistFilterActive = false;

function applyFilters(){
  const search = document.getElementById('search-input').value.trim().toLowerCase();
  let visible = 0;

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
    if(show) visible++;
    p.style.display = show ? '' : 'none';
  });

  const empty = document.getElementById('no-results');
  if(empty) empty.classList.toggle('show', visible === 0);

  const count = document.getElementById('product-count');
  if(count) count.textContent = visible.toLocaleString('fa-IR') + ' محصول';
}

function applySort(){
  const select = document.getElementById('sort-select');
  const container = document.getElementById('products-container');
  if(!select || !container) return;

  const cards = [...container.querySelectorAll('.product')];
  const value = select.value;
  if(value === 'default'){
    cards.forEach(card => { card.style.order = ''; });
    return;
  }

  const collator = new Intl.Collator('fa');
  cards.sort((a, b) => {
    if(value === 'price-asc' || value === 'price-desc'){
      const diff = (+a.dataset.price || 0) - (+b.dataset.price || 0);
      return value === 'price-asc' ? diff : -diff;
    }
    return collator.compare(a.dataset.name || '', b.dataset.name || '');
  });
  cards.forEach((card, index) => { card.style.order = String(index); });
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
  document.querySelectorAll('.category-btn').forEach(btn => {
    btn.classList.toggle('active', (btn.getAttribute('onclick') || '').includes("'all'"));
  });
  applyFilters();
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

  currentProduct = { name, price: +price, images: [img1, img2, img3], flavors };
  selectedFlavor = null;

  document.getElementById('modal-name').innerText = name;
  document.getElementById('modal-price').innerText = Number(price).toLocaleString() + ' تومان';
  document.getElementById('modal-spec-name').innerText = name;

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

function renderFlavors(){
  const grid = document.getElementById('flavors-grid');
  grid.innerHTML = '';

  const flavors = (currentProduct && currentProduct.flavors) || DEFAULT_FLAVORS;

  flavors.forEach((flavor) => {
    const card = document.createElement('div');
    card.className = 'flavor-card';
    card.dataset.flavorName = flavor.name;
    card.innerHTML = `
      <span class="flavor-emoji">${flavor.emoji}</span>
      <span class="flavor-name">${flavor.name}</span>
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
    closeAdminLogin();
    document.getElementById('admin-panel').classList.remove('show');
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
}

function addToCartFromModal(){
  if(!currentProduct) return;

  const flavorSuffix = selectedFlavor ? ` (${selectedFlavor.emoji} ${selectedFlavor.name})` : '';
  const fullName = currentProduct.name + flavorSuffix;

  const f = cart.find(i => i.name === fullName);
  f ? f.q++ : cart.push({
    id: currentProduct.id || '',
    baseName: currentProduct.name,
    name: fullName,
    price: currentProduct.price,
    q: 1,
    flavor: selectedFlavor ? selectedFlavor.name : null
  });

  saveCart();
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
      const f=cart.find(i=>i.name===name && !i.flavor);
      f?f.q++:cart.push({id, baseName:name, name, price, q:1});
      saveCart();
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
  if(badge) badge.textContent = total;
  const btn = document.getElementById('cart-btn');
  if(btn) btn.setAttribute('aria-label', 'سبد خرید، ' + total + ' کالا');
}
function renderCart(){
  let t=0, box=document.getElementById('cart-items');
  box.innerHTML='';
  if(cart.length===0){
    box.innerHTML='<p style="text-align:center;color:#9ca3af;font-size:13px;padding:14px 0">سبد خرید خالی است</p>';
  }
  cart.forEach((i,idx)=>{
    t+=i.price*i.q;
    const flavorBadge = i.flavor ? `<span class="cart-item-flavor">🍬 ${escapeHtml(i.flavor)}</span>` : '';
    box.innerHTML+=`<div class="cart-item">
      <span>${escapeHtml(i.name)}${flavorBadge}</span>
      <span>
        <button onclick="changeQty(${idx},-1)">−</button>
        ${i.q}
        <button onclick="changeQty(${idx},1)">+</button>
      </span>
      <span>${(i.price*i.q).toLocaleString()}</span>
    </div>`;
  });
  document.getElementById('cart-total').innerText='جمع: '+t.toLocaleString()+' تومان';
  const btn=document.getElementById('checkout-btn');
  if(btn) btn.disabled = cart.length === 0;
  updateCartCount();
}

function changeQty(idx, delta){
  cart[idx].q += delta;
  if(cart[idx].q < 1) cart.splice(idx,1);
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
  const label=btn.innerText;
  btn.disabled=true; btn.innerText='در حال ثبت...';
  try{
    const note=document.getElementById('co-note').value.trim();
    const created=await api('/api/orders',{method:'POST',body:{customerName:name,phone,note,items:orderItemsPayload()}});
    localStorage.setItem('dookam_customer', JSON.stringify({name, phone}));
    cart=[];
    saveCart();
    showToast('✓ سفارش ثبت شد، به‌زودی تماس می‌گیریم');
    document.getElementById('co-note').value='';
    document.getElementById('cart-items').innerHTML=
      `<div style="text-align:center;padding:18px 8px">
        <div style="font-size:34px;margin-bottom:8px">✅</div>
        <div style="font-weight:800;margin-bottom:6px">سفارش ثبت شد</div>
        <div style="font-size:11px;color:#9ca3af">کد سفارش: ${String(created.id).slice(0,8)}</div>
        <div style="font-size:11px;color:#9ca3af;margin-top:4px">مبلغ: ${Number(created.total).toLocaleString()} تومان</div>
      </div>`;
    if(typeof refreshOrders==='function' && isAdminLoggedIn) refreshOrders();
  }catch(error){
    showToast('❌ '+(error.message||'ثبت سفارش نشد'));
  }finally{
    btn.innerText=label;
    btn.disabled=cart.length===0;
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


function handleImageUpload(event, inputId, previewId){
  const file = event.target.files[0];
  if(!file) return;

  const maxSize = 500 * 1024;
  if(file.size > maxSize){
    compressImage(file, 500, 0.7).then(dataUrl => {
      document.getElementById(inputId).value = dataUrl;
      showImagePreview(dataUrl, previewId);
      showToast('✓ عکس فشرده و آپلود شد');
    });
    return;
  }

  const reader = new FileReader();
  reader.onload = (e) => {
    const dataUrl = e.target.result;
    document.getElementById(inputId).value = dataUrl;
    showImagePreview(dataUrl, previewId);
    showToast('✓ عکس انتخاب شد');
  };
  reader.readAsDataURL(file);
}

function showImagePreview(src, previewId){
  const preview = document.getElementById(previewId);
  if(!preview) return;
  preview.innerHTML = `
    <button type="button" class="remove-img" onclick="removeImage('${previewId}')">✕</button>
    <img src="${src}" alt="">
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
      document.getElementById('admin-login-modal').classList.remove('show');
      document.getElementById('admin-panel').classList.add('show');
      if(typeof renderAdminProducts === 'function') renderAdminProducts();
      if(typeof refreshOrders === 'function') refreshOrders();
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
}

function openAdminLogin(){
  openAdminPanel();
}

/* -------------------------------------------------------------------- admin */

let loginAttempts = 0;
let lockoutUntil = 0;
let lockoutInterval = null;
let isAdminLoggedIn = false;


let secretClicks = 0;
let secretTimer;
document.getElementById('secret-admin-trigger').addEventListener('click', function(e){
  e.preventDefault(); // جلوگیری از اسکرول به پایین
  secretClicks++;
  clearTimeout(secretTimer);
  secretTimer = setTimeout(() => secretClicks = 0, 2000);
  
  if(secretClicks >= 6){
    secretClicks = 0;
    openAdminPanel();
  }
});

function openAdminPanel(){
  if(isAdminLoggedIn){
    document.getElementById('admin-panel').classList.add('show');
    refreshAdminData();
  } else {
    document.getElementById('admin-login-modal').classList.add('show');
    document.getElementById('admin-password').value = '';
    setTimeout(() => document.getElementById('admin-password').focus(), 100);
  }
}

async function checkAdminPassword(){
  if(Date.now() < lockoutUntil){
    showToast('⏳ لطفاً صبر کن');
    return;
  }
  const inputEl = document.getElementById('admin-password');
  const input = inputEl.value;
  if(!input){ showToast('رمز رو وارد کن'); inputEl.focus(); return; }
  if(!API_ONLINE){
    showToast('❌ صفحه را با start.bat باز کن تا سرور فعال شود');
    return;
  }

  const btn = document.getElementById('admin-login-btn');
  btn.disabled = true;
  try {
    await api('/api/admin/login', { method: 'POST', body: { password: input } });
    loginAttempts = 0;
    isAdminLoggedIn = true;
    document.getElementById('admin-login-modal').classList.remove('show');
    document.getElementById('admin-panel').classList.add('show');
    renderAdminProducts();
    if(typeof refreshOrders === 'function') refreshOrders();
    showToast('✓ خوش اومدی ادمین!');
  } catch(error){
    if(error.status === 429){
      lockoutUntil = Date.now() + Number(error.data?.retryAfter || 60) * 1000;
      loginAttempts = 0;
      startLockoutTimer();
      showToast('⛔ تلاش‌های زیاد! یک دقیقه صبر کن');
    } else if(error.status === 401){
      loginAttempts++;
      const left = error.data?.attemptsLeft;
      showToast(left ? `❌ رمز اشتباه (${left} تلاش دیگه)` : '❌ رمز اشتباه');
      inputEl.value = '';
      inputEl.focus();
    } else if(!error.status){
      showToast('❌ سرور در دسترس نیست، start.bat را اجرا کن');
    } else {
      showToast('❌ ' + (error.message || 'ورود انجام نشد'));
    }
  } finally {
    btn.disabled = false;
  }
}

function startLockoutTimer(){
  const timerEl = document.getElementById('lockout-timer');
  const loginBtn = document.getElementById('admin-login-btn');
  const passwordInput = document.getElementById('admin-password');
  
  timerEl.style.display = 'block';
  loginBtn.disabled = true;
  loginBtn.style.opacity = '0.5';
  loginBtn.style.cursor = 'not-allowed';
  passwordInput.disabled = true;
  
  if(lockoutInterval) clearInterval(lockoutInterval);
  
  function updateTimer(){
    const remaining = Math.ceil((lockoutUntil - Date.now()) / 1000);
    
    if(remaining > 0){
      timerEl.innerText = `⏳ ${remaining} ثانیه صبر کن...`;
    } else {
      timerEl.style.display = 'none';
      timerEl.innerText = '';
      loginBtn.disabled = false;
      loginBtn.style.opacity = '1';
      loginBtn.style.cursor = 'pointer';
      passwordInput.disabled = false;
      passwordInput.focus();
      clearInterval(lockoutInterval);
      lockoutInterval = null;
    }
  }
  
  updateTimer();
  lockoutInterval = setInterval(updateTimer, 1000);
}

function closeAdminLogin(){
  document.getElementById('admin-login-modal').classList.remove('show');
}

async function logoutAdmin(){
  try { if(API_ONLINE) await api('/api/admin/logout', { method: 'POST', body: {} }); } catch(e){}
  isAdminLoggedIn = false;
  document.getElementById('admin-panel').classList.remove('show');
  showToast('خارج شدی');
}

const ADMIN_TABS = {
  dashboard: { title: 'داشبورد', sub: 'نمای کلی فروشگاه در یک نگاه' },
  orders: { title: 'سفارش‌ها', sub: 'پیگیری، جست‌وجو و تغییر وضعیت سفارش‌ها' },
  products: { title: 'محصولات', sub: 'مدیریت کاتالوگ فروشگاه' },
  add: { title: 'افزودن محصول', sub: 'یک محصول تازه به فروشگاه اضافه کن' },
  users: { title: 'کاربران', sub: 'حساب‌های ثبت‌نام‌شده در سایت' },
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
  if(name === 'tools') renderAdminInfo();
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

  const badgeText = data.badge || '';
  let badgeClass = data.badgeClass || '';
  if(!badgeClass && badgeText) badgeClass = badgeText === 'ناموجود' ? 'badge out' : 'badge';
  const disabled = data.disabled ? ' disabled' : '';
  // Product text and URLs come from the database, so escape before they enter
  // innerHTML; otherwise an imported product name could inject a script.
  const name = escapeHtml(data.name);
  const note = escapeHtml(data.note);
  const img = escapeHtml(data.img || '');

  card.innerHTML = `
    <div class="product-img-wrap">
      ${badgeText ? `<span class="${escapeHtml(badgeClass)}">${escapeHtml(badgeText)}</span>` : ''}
      <img src="${img}" loading="lazy" decoding="async" alt="${name}">
    </div>
    <h3>${name}</h3>
    <div class="price">${(+data.price).toLocaleString()} تومان</div>
    ${note ? `<div class="note">${note}</div>` : ''}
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
    disabled: badge === 'out'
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

  const newName = prompt('نام جدید:', currentName);
  if(newName === null) return;

  const newPrice = prompt('قیمت جدید (تومان):', currentPrice);
  if(newPrice === null) return;

  product.dataset.name = newName.trim();
  product.dataset.price = newPrice.trim();
  product.querySelector('h3').innerText = newName.trim();
  product.querySelector('.price').innerText = (+newPrice).toLocaleString() + ' تومان';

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

      const isOut = p.badge === 'ناموجود';
      const disabled = p.disabled || isOut ? ' disabled' : '';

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

function exportProducts(){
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
      const products = JSON.parse(e.target.result);
      if(!Array.isArray(products)) throw new Error('فرمت اشتباه');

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

document.addEventListener('click', (e) => {
  if(e.target.id === 'admin-login-modal'){
    closeAdminLogin();
  }
});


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
}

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
refreshUserSession();
refreshAdminSession();
loadProductsFromServer();
