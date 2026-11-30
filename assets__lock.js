/*!
 * 密碼保護：所有頁面圖片、文字與下載檔都以 AES-256-GCM 加密，
 * 金鑰由密碼經 PBKDF2-SHA256 推導，只在讀者的瀏覽器內解密。
 * 沒有啟用密碼時（沒有 window.FLIPBOOK_LOCKED），本檔不做任何事。
 */
(function () {
  'use strict';
  var L = window.FLIPBOOK_LOCKED;
  window.FLIPBOOK_RESOLVE = function (path) { return Promise.resolve(path); };
  if (!L) return;

  var key = null, cache = {}, pending = {};
  var enc = new TextEncoder(), dec = new TextDecoder();
  function b64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function ub64(u) { var s = ''; for (var i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  var MIME = { webp: 'image/webp', jpg: 'image/jpeg', pdf: 'application/pdf', epub: 'application/epub+zip', json: 'application/json' };

  function decrypt(iv, ct) { return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(iv) }, key, b64(ct)); }
  function derive(pw) {
    return crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']).then(function (base) {
      return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(L.salt), iterations: L.iter, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
    });
  }

  // 加密檔以 <script> 載入（file:// 也能用），內容會呼叫 FB_ENC(路徑, iv, 密文)
  window.FB_ENC = function (path, iv, ct) { var p = pending[path]; if (p) { delete pending[path]; p(iv, ct); } };
  // 大檔可拆成多段：FB_ENC_PART(路徑, 第幾段, 總段數, iv, 這段密文)
  var parts = {};
  window.FB_ENC_PART = function (path, i, n, iv, chunk) {
    var o = parts[path] || (parts[path] = { got: 0, c: [] });
    if (o.c[i] == null) { o.c[i] = chunk; o.got++; }
    if (o.got === n) { delete parts[path]; window.FB_ENC(path, iv, o.c.join('')); }
  };
  // 扁平版（所有檔案放在同一層）：pages/hd/p001.webp → pages__hd__p001.webp
  function fileOf(path) { return (L.flat ? path.replace(/\//g, '__') : path) + '.js'; }
  function addScript(src, onerr) {
    var s = document.createElement('script');
    s.src = src; s.onerror = onerr; s.onload = function () { s.remove(); };
    document.head.appendChild(s);
  }
  function loadEnc(path) {
    return new Promise(function (resolve, reject) {
      pending[path] = function (iv, ct) { decrypt(iv, ct).then(resolve, reject); };
      var fail = function () { delete pending[path]; reject(new Error('load ' + path)); };
      var n = L.parts && L.parts[path];
      if (n) for (var i = 0; i < n; i++) addScript(fileOf(path).replace(/\.js$/, '.part' + i + '.js'), fail);
      else addScript(fileOf(path), fail);
    });
  }
  window.FLIPBOOK_RESOLVE = function (path) {
    if (!cache[path]) cache[path] = loadEnc(path).then(function (buf) {
      var ext = path.split('.').pop().toLowerCase();
      return URL.createObjectURL(new Blob([buf], { type: MIME[ext] || 'application/octet-stream' }));
    });
    return cache[path];
  };
  window.FLIPBOOK_RESOLVE_JSON = function (path) {
    return loadEnc(path).then(function (buf) { return JSON.parse(dec.decode(buf)); });
  };

  function unlock(k) {
    key = k;
    return decrypt(L.iv, L.ct).then(function (buf) {
      var o = JSON.parse(dec.decode(buf));
      window.FLIPBOOK_DATA = o.book; window.FLIPBOOK_TEXT = o.text;
      return crypto.subtle.exportKey('raw', k);
    }).then(function (raw) {
      try { sessionStorage.setItem('flipbook.k.' + L.salt, ub64(new Uint8Array(raw))); } catch (e) {}
      var g = document.getElementById('lockGate'); if (g) g.remove();
      document.body.classList.remove('locked');
      window.__flipbookBoot();
    });
  }

  function gate() {
    document.body.classList.add('locked');
    var g = document.createElement('div');
    g.id = 'lockGate'; g.className = 'lockgate';
    g.innerHTML = '<form class="lockbox" autocomplete="off">' +
      '<svg viewBox="0 0 24 24" class="lockico"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>' +
      '<h2></h2><p>此電子書需要密碼才能閱讀</p>' +
      '<label class="sr" for="lockPw">密碼</label>' +
      '<input id="lockPw" type="password" placeholder="請輸入密碼" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go">' +
      '<button type="submit">開啟</button><p class="lockerr" role="alert"></p></form>';
    g.querySelector('h2').textContent = document.title;
    document.body.appendChild(g);
    var f = g.querySelector('form'), inp = g.querySelector('input'), err = g.querySelector('.lockerr'), btn = g.querySelector('button');
    setTimeout(function () { inp.focus(); }, 50);
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var pw = inp.value.trim();
      if (!pw) return;
      btn.disabled = true; btn.textContent = '驗證中…'; err.textContent = '';
      derive(pw).then(unlock).catch(function () {
        err.textContent = '密碼不正確，請再試一次';
        btn.disabled = false; btn.textContent = '開啟'; inp.select();
      });
    });
  }

  function start() {
    if (!window.crypto || !crypto.subtle) {
      document.getElementById('loading').textContent = '此瀏覽器不支援加密內容，請改用新版 Chrome、Safari 或 Edge（網站需為 https）。';
      return;
    }
    var saved = null;
    try { saved = sessionStorage.getItem('flipbook.k.' + L.salt); } catch (e) {}
    if (saved) {
      crypto.subtle.importKey('raw', b64(saved), { name: 'AES-GCM' }, true, ['decrypt']).then(unlock).catch(gate);
    } else gate();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
