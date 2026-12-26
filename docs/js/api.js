/**
 * Unified API Client for GitHub Pages -> Google Apps Script (CORS-Free text/plain POST)
 */
(function () {
  const TOKEN_KEY = 'waged_auth_token';

  window.getWagedToken = function () {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
  };

  window.setWagedToken = function (token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (e) {}
  };

  window.isApiConfigured = function () {
    const url = (window.WAGED_API_URL || '').trim();
    return /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/i.test(url);
  };

  window.wagedApi = async function (action, payload = {}) {
    if (!window.isApiConfigured()) {
      const err = new Error('لم يتم ربط رابط Google Apps Script بعد. أضف رابط /exec في ملف docs/js/config.js');
      err.status = 0;
      throw err;
    }

    const token = window.getWagedToken();
    const body = Object.assign({ action }, payload);
    if (token && !body.token) body.token = token;

    // text/plain avoids CORS OPTIONS preflight requests on Google Apps Script
    const res = await fetch(window.WAGED_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'follow'
    });

    let data = {};
    try {
      data = await res.json();
    } catch (e) {
      throw new Error('استجابة غير صالحة من الخادم، تأكد من نشر Apps Script بصلاحية Anyone');
    }

    if (!data || data.ok === false) {
      const err = new Error((data && data.error) || 'حدث خطأ أثناء تنفيذ الطلب');
      err.status = (data && data.status) || 400;
      err.upgradeRequired = Boolean(data && data.upgradeRequired);
      throw err;
    }
    return data;
  };

  // Client-side QR generator using local qrcode.min.js (zero external API leaks)
  window.generateQrDataUrl = function (text, size = 320) {
    return new Promise((resolve) => {
      try {
        const tmp = document.createElement('div');
        tmp.style.position = 'fixed';
        tmp.style.left = '-9999px';
        document.body.appendChild(tmp);
        new QRCode(tmp, {
          text: String(text),
          width: size,
          height: size,
          colorDark: '#0f172a',
          colorLight: '#ffffff',
          correctLevel: QRCode.CorrectLevel.H
        });
        setTimeout(() => {
          const canvas = tmp.querySelector('canvas');
          const img = tmp.querySelector('img');
          const url = canvas ? canvas.toDataURL('image/png') : (img ? img.src : '');
          tmp.remove();
          resolve(url);
        }, 10);
      } catch (e) {
        resolve('');
      }
    });
  };
})();
