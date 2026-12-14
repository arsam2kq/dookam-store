// Customer notifications.
//
// The shop works without a provider configured: every message is written to
// data/sms-outbox.log instead, so an order never fails because of a missing API
// key. Set one of these to send real SMS:
//
//   KAVENEGAR_API_KEY + KAVENEGAR_SENDER   (kavenegar.com)
//   IPPANEL_API_KEY   + IPPANEL_SENDER     (ippanel.com)
//
// Both are plain HTTP calls, so nothing extra has to be installed.
const fs = require('node:fs');
const path = require('node:path');

const STATUS_TEXT = {
  pending: 'ثبت شد و در انتظار تأیید است',
  confirmed: 'تأیید شد و آماده‌سازی می‌شود',
  sent: 'ارسال شد',
  done: 'تحویل داده شد',
  canceled: 'لغو شد',
};

const money = (value) => (Number(value) || 0).toLocaleString('en-US');

// Kept short so it stays inside one SMS part (70 Persian characters).
function orderPlacedMessage(order) {
  return `دوکام: سفارش شما ثبت شد. کد ${String(order.id).slice(0, 8)} مبلغ ${money(order.total)} تومان.`;
}

function statusMessage(order) {
  const text = STATUS_TEXT[order.status] || order.status;
  return `دوکام: وضعیت سفارش ${String(order.id).slice(0, 8)} ${text}. مبلغ ${money(order.total)} تومان.`;
}

function createNotifier({ dataDir, logger = console } = {}) {
  const outbox = path.join(dataDir || 'data', 'sms-outbox.log');
  const provider = process.env.KAVENEGAR_API_KEY
    ? 'kavenegar'
    : process.env.IPPANEL_API_KEY
      ? 'ippanel'
      : 'outbox';

  function record(to, message, result) {
    const line = JSON.stringify({
      at: new Date().toISOString(),
      to,
      provider,
      ok: result.ok,
      error: result.error || '',
      message,
    });
    try {
      fs.mkdirSync(path.dirname(outbox), { recursive: true });
      fs.appendFileSync(outbox, line + '\n');
    } catch (error) {
      logger.error(`Could not write the SMS outbox: ${error.message}`);
    }
  }

  async function send(to, message) {
    const digits = String(to || '').replace(/[^\d]/g, '');
    if (!/^0?9\d{9}$/.test(digits)) return { ok: false, error: 'شماره معتبر نیست' };
    const receptor = digits.startsWith('0') ? digits : '0' + digits;

    if (provider === 'outbox') {
      record(receptor, message, { ok: true });
      logger.log(`[sms] ${receptor}: ${message}`);
      return { ok: true, simulated: true };
    }

    try {
      let url;
      if (provider === 'kavenegar') {
        const key = encodeURIComponent(process.env.KAVENEGAR_API_KEY);
        url = `https://api.kavenegar.com/v1/${key}/sms/send.json?receptor=${receptor}&message=${encodeURIComponent(message)}`;
        if (process.env.KAVENEGAR_SENDER) url += `&sender=${encodeURIComponent(process.env.KAVENEGAR_SENDER)}`;
      } else {
        const key = encodeURIComponent(process.env.IPPANEL_API_KEY);
        const sender = encodeURIComponent(process.env.IPPANEL_SENDER || '+983000505');
        url = `https://api2.ippanel.com/api/v1/sms/send/webservice/single/${key}/${sender}/${receptor}/${encodeURIComponent(message)}`;
      }

      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const body = await res.text();
      record(receptor, message, { ok: res.ok, error: res.ok ? '' : `${res.status} ${body.slice(0, 120)}` });
      if (!res.ok) logger.error(`[sms] ${provider} answered ${res.status}`);
      return { ok: res.ok, error: res.ok ? '' : `HTTP ${res.status}` };
    } catch (error) {
      record(receptor, message, { ok: false, error: error.message });
      logger.error(`[sms] ${error.message}`);
      return { ok: false, error: error.message };
    }
  }

  return {
    provider,
    configured: provider !== 'outbox',
    outbox,
    send,
    notifyOrderPlaced: (order) => (order.phone ? send(order.phone, orderPlacedMessage(order)) : Promise.resolve({ ok: false })),
    notifyStatus: (order) => (order.phone ? send(order.phone, statusMessage(order)) : Promise.resolve({ ok: false })),
  };
}

module.exports = { createNotifier, orderPlacedMessage, statusMessage, STATUS_TEXT };
