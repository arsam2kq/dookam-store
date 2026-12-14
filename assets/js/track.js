/* Order tracking page. Guests have no account, so the order code plus the
   phone number is what unlocks an order. */
const TRACK_STATUS_LABELS = {
  pending: 'در انتظار تأیید',
  confirmed: 'تأیید شده',
  sent: 'ارسال شده',
  done: 'تحویل شده',
  canceled: 'لغو شده',
};
const TRACK_STATUS_STEPS = ['pending', 'confirmed', 'sent', 'done'];

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

let toastTimer;
function showToast(message) {
  const el = $('global-toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function toggleTheme() {
  const light = document.body.classList.toggle('light-theme');
  localStorage.setItem('theme', light ? 'light' : 'dark');
  const btn = $('theme-toggle');
  if (btn) btn.textContent = light ? '☀️' : '🌙';
}

function trackMessage(text, type) {
  const el = $('track-message');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'auth-message' + (text ? ' show ' + (type || 'error') : '');
}

function faDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('fa-IR', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

function renderTracked(order) {
  const box = $('track-result');
  if (!box) return;
  const status = TRACK_STATUS_LABELS[order.status] ? order.status : 'pending';
  const canceled = status === 'canceled';
  const currentStep = TRACK_STATUS_STEPS.indexOf(status);

  const steps = TRACK_STATUS_STEPS.map((step, index) => {
    const state = canceled
      ? 'step'
      : index < currentStep ? 'step done' : index === currentStep ? 'step current' : 'step';
    return `<li class="${state}"><span class="step-dot"></span><span class="step-label">${TRACK_STATUS_LABELS[step]}</span></li>`;
  }).join('');

  const items = (order.items || []).map((item) => `
    <li class="track-item">
      <span>${escapeHtml(item.name)}${item.flavor ? ` <small>(${escapeHtml(item.flavor)})</small>` : ''}</span>
      <span>× ${item.quantity}</span>
      <span>${(Number(item.unitPrice || 0) * Number(item.quantity || 0)).toLocaleString()} تومان</span>
    </li>`).join('');

  box.innerHTML = `
    <div class="track-head">
      <div>
        <div class="track-code" dir="ltr">${escapeHtml(String(order.id).slice(0, 8))}</div>
        <div class="track-date">ثبت: ${faDate(order.createdAt)}</div>
      </div>
      <span class="order-status ${status}">${TRACK_STATUS_LABELS[status]}</span>
    </div>

    ${canceled ? '<p class="track-canceled">این سفارش لغو شده است. برای پیگیری با پشتیبانی تماس بگیر.</p>' : `
    <ol class="track-steps">${steps}</ol>`}

    <ul class="track-items">${items}</ul>

    <div class="track-totals">
      <div class="cart-row"><span>جمع کالاها</span><b>${(Number(order.subtotal) || 0).toLocaleString()} تومان</b></div>
      ${Number(order.discount) ? `<div class="cart-row cart-row-discount"><span>تخفیف</span><b>− ${Number(order.discount).toLocaleString()} تومان</b></div>` : ''}
      <div class="cart-row"><span>هزینه ارسال</span><b>${Number(order.shipping) ? Number(order.shipping).toLocaleString() + ' تومان' : 'رایگان'}</b></div>
      <div class="cart-row cart-row-total"><span>مبلغ کل</span><b>${(Number(order.total) || 0).toLocaleString()} تومان</b></div>
    </div>

    <p class="track-updated">آخرین بروزرسانی: ${faDate(order.updatedAt || order.createdAt)}</p>
    <a class="track-support" href="https://wa.me/989122722912" target="_blank" rel="noopener">💬 سوالی داری؟ واتساپ پشتیبانی</a>
  `;
  box.hidden = false;
}

async function submitTrack(event) {
  event.preventDefault();
  const code = $('track-code').value.trim();
  const phone = $('track-phone').value.trim();
  const btn = $('track-submit');
  const result = $('track-result');

  if (!code || !phone) {
    trackMessage('کد سفارش و شماره موبایل را وارد کن', 'error');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'در حال بررسی...';
  trackMessage('');
  result.hidden = true;

  try {
    const res = await fetch('/api/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, phone }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || 'سفارش پیدا نشد');
    renderTracked(data);
    localStorage.setItem('dookam_last_order', JSON.stringify({ code, phone }));
  } catch (error) {
    trackMessage(error.message || 'سفارش پیدا نشد', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'نمایش وضعیت سفارش';
  }
}

(function init() {
  const savedTheme = localStorage.getItem('theme');
  if (savedTheme === 'light') {
    document.body.classList.add('light-theme');
    const btn = $('theme-toggle');
    if (btn) btn.textContent = '☀️';
  }

  try {
    const last = JSON.parse(localStorage.getItem('dookam_last_order') || 'null');
    if (last && last.code) $('track-code').value = last.code;
    if (last && last.phone) $('track-phone').value = last.phone;
  } catch {}

  const params = new URLSearchParams(location.search);
  if (params.get('code')) $('track-code').value = params.get('code');
  if (params.get('phone')) $('track-phone').value = params.get('phone');
  if (params.get('code') && params.get('phone')) $('track-form').requestSubmit();
})();
