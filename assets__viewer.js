/*!
 * PDF 翻頁電子書閱讀器
 * 翻頁效果：StPageFlip（MIT License, © Nodlik）— 見 LICENSE-StPageFlip.txt
 * 本檔不使用 ES module 與 fetch，因此可直接以 file:// 開啟。
 */
window.__flipbookBoot = function () {
  'use strict';

  var D = window.FLIPBOOK_DATA;
  var TEXT = window.FLIPBOOK_TEXT || [];
  if (!D) {
    document.getElementById('loading').innerHTML = '這是轉檔工具內的「範本」，不是電子書。<br>請打開轉檔後產生的資料夾（例如「臺灣人路第148期」）裡的 index.html。';
    document.getElementById('loading').style.textAlign = 'center';
    return;
  }

  var N = D.pageCount;
  var RATIO = D.pageWidth / D.pageHeight;
  var LINKS = D.links || {};
  var RES = window.FLIPBOOK_RESOLVE || function (p) { return Promise.resolve(p); };
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var stage = $('#stage'), wrap = $('#bookWrap'), sv = $('#scrollView');
  var isTouch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;

  var cur = 0;                 // 目前（左側或唯一）頁 index
  var view = null;             // 'double' | 'single' | 'scroll'
  var userView = false;        // 使用者是否手動選擇過版面
  var pf = null;               // StPageFlip 實例
  var pageEls = [];            // 翻頁模式的頁面元素
  var scrollEls = [];          // 捲動模式的頁面元素
  var layoutKey = '';
  var query = '', results = [], resIdx = -1, byPage = {};

  // ------------------------------------------------------------ 共用工具
  function pad(i) { var s = String(i + 1); while (s.length < 3) s = '0' + s; return s; }
  function src(i, kind) { return 'pages/' + (kind ? kind + '/' : '') + 'p' + pad(i) + '.' + D.ext; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function esc(s) { return s.replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function narrow() { return window.innerWidth < 720; }
  var toastTimer;
  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('on'); }, 2200);
  }
  function pageRatio(i) { var s = D.sizes && D.sizes[i]; return s ? s[0] / s[1] : RATIO; }

  function makePage(i, cls, kind, withLinks) {
    var el = document.createElement('div');
    el.className = cls; el.dataset.i = i;
    // 左右頁的裝訂邊：奇數頁在左、偶數頁在右（封面單獨在右，不加）
    if (i > 0) el.classList.add(i % 2 === 1 ? 'pl' : 'pr');
    var im = document.createElement('img');
    im.className = 'pimg'; im.alt = '第 ' + (i + 1) + ' 頁'; im.decoding = 'async'; im.draggable = false;
    im.dataset.src = src(i, kind);
    el.appendChild(im);
    var layer = document.createElement('div'); layer.className = 'layer';
    if (withLinks) (LINKS[i] || []).forEach(function (l) {
      var a = document.createElement('a'); a.className = 'hot';
      a.style.left = l[0] / 100 + '%'; a.style.top = l[1] / 100 + '%';
      a.style.width = l[2] / 100 + '%'; a.style.height = l[3] / 100 + '%';
      if (typeof l[4] === 'number') {
        var t = l[4];
        a.href = '#p=' + (t + 1); a.title = '前往第 ' + (t + 1) + ' 頁'; a.setAttribute('aria-label', a.title);
        a.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); goTo(t); });
      } else {
        a.href = l[4]; a.target = '_blank'; a.rel = 'noopener'; a.title = l[4];
      }
      layer.appendChild(a);
    });
    el.appendChild(layer);
    return el;
  }
  function loadImg(el) {
    if (!el) return;
    var im = el.querySelector('.pimg');
    if (im && !im.dataset.req) {
      im.dataset.req = 1;
      im.style.visibility = 'hidden';
      im.onload = function () { im.style.visibility = ''; $('#loading').style.display = 'none'; };
      RES(im.dataset.src).then(function (u) { im.src = u; });
    }
  }

  // ------------------------------------------------------------ 版面計算
  function stageSize() { return { w: stage.clientWidth, h: stage.clientHeight }; }
  function autoView() {
    var s = stageSize();
    return (s.w >= 720 && (s.w - 140) / 2 / RATIO >= (s.h - 40) * 0.72) ? 'double' : 'single';
  }
  function computeLayout(mode) {
    var s = stageSize(), nr = s.w < 720;
    var padX = nr ? 6 : 64, padY = nr ? 8 : 18;
    var cols = mode === 'double' ? 2 : 1;
    var ph = Math.min(s.h - padY * 2, (s.w - padX * 2) / cols / RATIO);
    ph = Math.max(120, Math.floor(ph));
    var pw = Math.floor(ph * RATIO);
    return { pw: pw, ph: ph, cols: cols };
  }

  // ------------------------------------------------------------ 翻頁模式
  function buildFlip() {
    var target = cur;
    if (pf) { try { pf.destroy(); } catch (e) {} pf = null; }
    wrap.innerHTML = '';
    var L = computeLayout(view);
    layoutKey = view + L.pw + 'x' + L.ph;
    wrap.style.width = L.pw * L.cols + 'px';
    wrap.style.height = L.ph + 'px';
    var host = document.createElement('div');
    wrap.appendChild(host);
    pageEls = [];
    for (var i = 0; i < N; i++) {
      var el = makePage(i, 'page', '', true);
      if (i === 0 || i === N - 1) el.dataset.density = 'hard';
      host.appendChild(el); pageEls.push(el);
    }
    preload(target);
    pf = new St.PageFlip(host, {
      width: L.pw, height: L.ph, size: 'fixed',
      showCover: true, usePortrait: L.cols === 1, autoSize: false,
      maxShadowOpacity: 0.35, flippingTime: 700, startPage: target,
      mobileScrollSupport: false, showPageCorners: !isTouch, swipeDistance: 25
    });
    pf.loadFromHTML(pageEls);
    pf.on('flip', function (e) { setCur(e.data); });
    pf.on('changeState', function (e) { if (e.data !== 'read') preload(cur); });
    setCur(pf.getCurrentPageIndex());
  }

  function visiblePages() {
    if (view === 'scroll' || !pf) return [cur];
    if (pf.getOrientation && pf.getOrientation() === 'portrait') return [cur];
    if (cur === 0) return [0];
    var l = cur % 2 === 1 ? cur : cur - 1;
    return l + 1 < N ? [l, l + 1] : [l];
  }

  function preload(i) {
    for (var k = i - 3; k <= i + 4; k++) if (k >= 0 && k < N) loadImg(pageEls[k]);
  }

  function setCur(i) {
    cur = clamp(i | 0, 0, N - 1);
    var vis = visiblePages();
    var inp = $('#pageInput');
    if (document.activeElement !== inp) inp.value = vis.length > 1 ? (vis[0] + 1) + '-' + (vis[1] + 1) : String(vis[0] + 1);
    $$('[data-act=prev]').forEach(function (b) { b.disabled = vis[0] <= 0; });
    $$('[data-act=next]').forEach(function (b) { b.disabled = vis[vis.length - 1] >= N - 1; });
    if (view !== 'scroll') {
      preload(cur);
      for (var k = cur - 2; k <= cur + 3; k++) if (pageEls[k]) drawHL(pageEls[k]);
    }
    markThumb();
    try { history.replaceState(null, '', '#p=' + (cur + 1)); } catch (e) {}
  }

  // ------------------------------------------------------------ 捲動模式
  var io = null, scrollTick = false;
  function buildScroll() {
    if (!scrollEls.length) {
      for (var i = 0; i < N; i++) {
        var el = makePage(i, 'spage', '', true);
        var sz = D.sizes && D.sizes[i];
        el.style.aspectRatio = sz ? sz[0] + ' / ' + sz[1] : D.pageWidth + ' / ' + D.pageHeight;
        var no = document.createElement('span'); no.className = 'pno'; no.textContent = i + 1; el.appendChild(no);
        sv.appendChild(el); scrollEls.push(el);
      }
      if ('IntersectionObserver' in window) {
        io = new IntersectionObserver(function (ents) {
          ents.forEach(function (en) { if (en.isIntersecting) { loadImg(en.target); drawHL(en.target); } });
        }, { root: sv, rootMargin: '1200px 0px' });
        scrollEls.forEach(function (el) { io.observe(el); });
      } else scrollEls.forEach(loadImg);
      sv.addEventListener('scroll', function () {
        if (scrollTick) return; scrollTick = true;
        requestAnimationFrame(function () { scrollTick = false; trackScroll(); });
      }, { passive: true });
      sv.addEventListener('dblclick', function (e) {
        var p = e.target.closest && e.target.closest('.spage'); if (p) openZoom([+p.dataset.i]);
      });
    }
  }
  function trackScroll() {
    var line = sv.scrollTop + sv.clientHeight * 0.35;
    var lo = 0, hi = N - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (scrollEls[mid].offsetTop <= line) lo = mid; else hi = mid - 1; }
    if (lo !== cur) setCur(lo);
  }
  function scrollToPage(p, smooth) {
    var el = scrollEls[p]; if (!el) return;
    loadImg(el);
    var top = el.offsetTop - 12;
    if (smooth && Math.abs(p - cur) <= 3 && sv.scrollTo) sv.scrollTo({ top: top, behavior: 'smooth' });
    else sv.scrollTop = top;
    setCur(p);
  }

  // ------------------------------------------------------------ 版面切換
  function setView(v, byUser) {
    if (byUser) { userView = true; try { localStorage.setItem('flipbook.view', v); } catch (e) {} }
    var prev = view; view = v;
    document.body.classList.toggle('mode-scroll', v === 'scroll');
    document.body.classList.toggle('mode-double', v === 'double');
    $$('.seg .ib').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.act === 'view-' + v ? 'true' : 'false'); });
    if (v === 'scroll') {
      if (pf) { try { pf.destroy(); } catch (e) {} pf = null; }
      wrap.innerHTML = ''; wrap.hidden = true; sv.hidden = false;
      stage.style.touchAction = 'pan-y';
      buildScroll();
      var c = cur; requestAnimationFrame(function () { scrollToPage(c); });
    } else {
      sv.hidden = true; wrap.hidden = false; stage.style.touchAction = 'none';
      buildFlip();
    }
    if (byUser && prev && prev !== v) toast({ double: '左右頁（雙頁）', single: '單頁', scroll: '上下捲動' }[v]);
  }

  // ------------------------------------------------------------ 導覽
  function goTo(p, opt) {
    opt = opt || {};
    p = clamp(p | 0, 0, N - 1);
    if (view === 'scroll') { scrollToPage(p, !opt.instant); return; }
    if (!pf) return;
    preload(p);
    if (visiblePages().indexOf(p) >= 0) { setCur(cur); return; }
    if (opt.instant || pf.getState() !== 'read') { pf.turnToPage(p); setCur(pf.getCurrentPageIndex()); }
    else pf.flip(p);
  }
  function next() {
    if (view === 'scroll') { scrollToPage(Math.min(N - 1, cur + 1), true); return; }
    if (pf) pf.flipNext();
  }
  function prev() {
    if (view === 'scroll') { scrollToPage(Math.max(0, cur - 1), true); return; }
    if (pf) pf.flipPrev();
  }

  // ------------------------------------------------------------ 搜尋
  var NORM = [];
  var SKIP = /[\s\u0000-\u001f­​﻿￾￿]/;
  function normChar(c) {
    var code = c.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) c = String.fromCharCode(code - 0xfee0); // 全形英數 → 半形
    return c.toLowerCase();
  }
  function normPage(i) {
    if (NORM[i]) return NORM[i];
    var t = TEXT[i] || '', s = '', map = [];
    for (var k = 0; k < t.length; k++) {
      var c = t[k];
      if (SKIP.test(c)) continue;
      var n = normChar(c);
      s += n; for (var j = 0; j < n.length; j++) map.push(k);
    }
    return (NORM[i] = { s: s, map: map });
  }
  function normQuery(q) {
    var s = ''; for (var k = 0; k < q.length; k++) if (!SKIP.test(q[k])) s += normChar(q[k]); return s;
  }
  function snippet(i, s, e) {
    var t = TEXT[i] || '';
    var a = Math.max(0, s - 22), b = Math.min(t.length, e + 1 + 34);
    function cl(x) { return esc(x.replace(/[\r\n]+/g, '').replace(/\s+/g, ' ')); }
    return (a > 0 ? '…' : '') + cl(t.slice(a, s)) + '<mark>' + cl(t.slice(s, e + 1)) + '</mark>' + cl(t.slice(e + 1, b)) + (b < t.length ? '…' : '');
  }
  function runSearch(q) {
    query = q.trim(); results = []; resIdx = -1; byPage = {};
    var info = $('#searchInfo'), list = $('#searchResults');
    list.innerHTML = '';
    if (!query) { info.textContent = '輸入文字搜尋內文，或輸入頁碼跳頁。'; refreshHL(); return; }
    var html = [];
    var pm = query.match(/^(?:p\.?|第)?\s*(\d{1,4})\s*頁?$/i);
    if (pm && +pm[1] >= 1 && +pm[1] <= N) {
      html.push('<li><button data-page="' + (pm[1] - 1) + '"><span class="rp">跳到第 ' + pm[1] + ' 頁</span></button></li>');
    }
    var nq = normQuery(query);
    if (nq) {
      for (var i = 0; i < N && results.length < 500; i++) {
        var P = normPage(i), from = 0, idx;
        while ((idx = P.s.indexOf(nq, from)) >= 0 && results.length < 500) {
          var r = { p: i, s: P.map[idx], e: P.map[idx + nq.length - 1] };
          (byPage[i] = byPage[i] || []).push(results.length);
          results.push(r);
          from = idx + nq.length;
        }
      }
    }
    results.forEach(function (r, k) {
      html.push('<li><button data-res="' + k + '"><span class="rp">第 ' + (r.p + 1) + ' 頁</span><span class="rs">' + snippet(r.p, r.s, r.e) + '</span></button></li>');
    });
    list.innerHTML = html.join('');
    var pages = Object.keys(byPage).length;
    info.textContent = results.length
      ? '「' + query + '」共 ' + (results.length >= 500 ? '500+' : results.length) + ' 筆，分布於 ' + pages + ' 頁'
      : (pm ? '' : '找不到「' + query + '」');
    refreshHL();
  }
  function goToResult(k) {
    if (!results.length) return;
    resIdx = (k + results.length) % results.length;
    var r = results[resIdx];
    $$('#searchResults button').forEach(function (b) { b.classList.toggle('cur', +b.dataset.res === resIdx); });
    var btn = $('#searchResults button[data-res="' + resIdx + '"]');
    if (btn && btn.scrollIntoView) btn.scrollIntoView({ block: 'nearest' });
    goTo(r.p);
    refreshHL();
  }

  var BOXES = {};
  function loadBoxes(i) {
    if (BOXES[i]) return BOXES[i];
    if (window.FLIPBOOK_RESOLVE_JSON) {
      return (BOXES[i] = window.FLIPBOOK_RESOLVE_JSON('data/boxes/p' + pad(i) + '.json').catch(function () { return []; }));
    }
    return (BOXES[i] = new Promise(function (resolve) {
      var s = document.createElement('script');
      s.src = 'data/boxes/p' + pad(i) + '.js';
      s.onload = function () { resolve((window.FLIPBOOK_BOXES || {})[i] || []); };
      s.onerror = function () { resolve([]); };
      document.head.appendChild(s);
    }));
  }
  function rectsFor(b, s, e) {
    var out = [], r = null;
    for (var k = s; k <= e; k++) {
      var x = b[k * 4], y = b[k * 4 + 1], w = b[k * 4 + 2], h = b[k * 4 + 3];
      if (!w || !h) continue;
      if (r && Math.abs(y - r.y) < r.h * 0.6 && x <= r.x + r.w + r.h * 1.5 && x + w >= r.x - r.h * 0.5) {
        var nx = Math.min(r.x, x), ny = Math.min(r.y, y);
        r.w = Math.max(r.x + r.w, x + w) - nx; r.h = Math.max(r.y + r.h, y + h) - ny; r.x = nx; r.y = ny;
      } else { r = { x: x, y: y, w: w, h: h }; out.push(r); }
    }
    return out;
  }
  function drawHL(el) {
    if (!el) return;
    var i = +el.dataset.i, key = query + '|' + resIdx;
    if (el._hl === key) return;
    el._hl = key;
    var layer = el.querySelector('.layer');
    Array.prototype.slice.call(layer.querySelectorAll('.hl')).forEach(function (x) { x.remove(); });
    var list = byPage[i];
    if (!query || !list) return;
    loadBoxes(i).then(function (b) {
      if (el._hl !== key) return;
      list.forEach(function (ri) {
        var r = results[ri];
        rectsFor(b, r.s, r.e).forEach(function (q) {
          var d = document.createElement('div');
          d.className = 'hl' + (ri === resIdx ? ' cur' : '');
          var padY = q.h * 0.18;
          d.style.left = q.x / 100 + '%'; d.style.top = (q.y - padY) / 100 + '%';
          d.style.width = q.w / 100 + '%'; d.style.height = (q.h + padY * 2) / 100 + '%';
          layer.insertBefore(d, layer.firstChild);
        });
      });
    });
  }
  function refreshHL() {
    pageEls.forEach(function (el) { el._hl = null; });
    scrollEls.forEach(function (el) { el._hl = null; });
    if (view === 'scroll') {
      for (var k = cur - 2; k <= cur + 3; k++) if (scrollEls[k]) drawHL(scrollEls[k]);
    } else for (var j = cur - 2; j <= cur + 3; j++) if (pageEls[j]) drawHL(pageEls[j]);
    $$('#zContent .zpage').forEach(function (el) { el._hl = null; drawHL(el); });
  }

  // ------------------------------------------------------------ 側欄
  var thumbsBuilt = false;
  function openPanel(tab) {
    var p = $('#panel');
    if (!p.hidden && p.dataset.tab === tab) { closePanel(); return; }
    p.hidden = false; p.dataset.tab = tab;
    $$('.ptabs [role=tab]').forEach(function (b) { b.setAttribute('aria-selected', b.dataset.tab === tab ? 'true' : 'false'); });
    $$('.pbody [data-pane]').forEach(function (d) { d.classList.toggle('on', d.dataset.pane === tab); });
    $$('[data-act=panel-toc],[data-act=panel-thumbs]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.act === 'panel-' + tab ? 'true' : 'false'); });
    if (tab === 'thumbs') { buildThumbs(); markThumb(true); }
  }
  function closePanel() {
    $('#panel').hidden = true;
    $$('[data-act=panel-toc],[data-act=panel-thumbs]').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
  }
  function afterPick() { if (narrow() || window.innerHeight <= 500) { closePanel(); document.body.classList.remove('showtop'); } }
  function buildToc() {
    var box = $('#tocList'), h = [];
    if (D.tocPage != null) h.push('<button class="toc-item tocjump" data-page="' + D.tocPage + '">前往目錄頁<span class="tp">' + (D.tocPage + 1) + '</span></button>');
    h.push('<button class="toc-item" data-page="0">封面<span class="tp">1</span></button>');
    (D.toc || []).forEach(function (t) {
      h.push('<button class="toc-item l' + Math.min(2, t.l || 0) + '" data-page="' + t.p + '">' + esc(t.t) + '<span class="tp">' + (t.p + 1) + '</span></button>');
    });
    h.push('<button class="toc-item" data-page="' + (N - 1) + '">封底<span class="tp">' + N + '</span></button>');
    if (!(D.toc || []).length) h.push('<p class="toc-empty">本期未提供目錄書籤。</p>');
    box.innerHTML = h.join('');
  }
  function buildThumbs() {
    if (thumbsBuilt) return; thumbsBuilt = true;
    var h = [];
    for (var i = 0; i < N; i++) {
      h.push('<button class="thumb" data-page="' + i + '" style="--ar:' + pageRatio(i) + '"><img loading="lazy" alt="" data-src="' + src(i, 'thumb') + '">' + (i + 1) + '</button>');
    }
    $('#thumbGrid').innerHTML = h.join('');
    $$('#thumbGrid img').forEach(function (im) { RES(im.dataset.src).then(function (u) { im.src = u; }); });
  }
  function markThumb(scroll) {
    if (!thumbsBuilt) return;
    var vis = visiblePages();
    $$('#thumbGrid .thumb').forEach(function (b) { b.classList.toggle('cur', vis.indexOf(+b.dataset.page) >= 0); });
    if (scroll || !$('#panel').hidden) {
      var c = $('#thumbGrid .thumb.cur'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'nearest' });
    }
  }

  // ------------------------------------------------------------ 放大檢視
  var Z = { pages: [], s: 1, fit: 1, tx: 0, ty: 0, cw: 0, ch: 0 };
  var zArea = $('#zArea'), zc = $('#zContent');
  function openZoom(pages) {
    Z.pages = pages || visiblePages();
    zc.innerHTML = '';
    var H = 1000, x = 0;
    Z.pages.forEach(function (i) {
      var w = Math.round(H * pageRatio(i));
      var el = makePage(i, 'zpage', '', false);
      el.style.width = w + 'px'; el.style.height = H + 'px';
      var im = el.querySelector('.pimg');
      RES(src(i, '')).then(function (u) { if (!im.dataset.hd) im.src = u; });   // 先顯示一般解析度
      RES(src(i, 'hd')).then(function (u) {                                     // 再換成高解析度
        var hd = new Image(); hd.onload = function () { im.dataset.hd = 1; im.src = u; }; hd.src = u;
      });
      zc.appendChild(el); x += w;
    });
    Z.cw = x; Z.ch = H;
    zc.style.width = x + 'px'; zc.style.height = H + 'px';
    $('#zoom').hidden = false;
    var vis = Z.pages.map(function (p) { return p + 1; }).join('-');
    $('#zPage').textContent = vis + ' / ' + N;
    zFit();
    $$('#zContent .zpage').forEach(drawHL);
    var hint = $('.zhint'); hint.style.opacity = 1; setTimeout(function () { hint.style.opacity = 0; }, 2500);
  }
  function closeZoom() { $('#zoom').hidden = true; zc.innerHTML = ''; }
  function zFit() {
    var aw = zArea.clientWidth, ah = zArea.clientHeight;
    Z.fit = Math.min(aw / Z.cw, ah / Z.ch) * 0.96;
    Z.s = Z.fit; Z.tx = (aw - Z.cw * Z.s) / 2; Z.ty = (ah - Z.ch * Z.s) / 2;
    zApply();
  }
  function zClamp() {
    var aw = zArea.clientWidth, ah = zArea.clientHeight, cw = Z.cw * Z.s, ch = Z.ch * Z.s;
    Z.tx = cw <= aw ? (aw - cw) / 2 : clamp(Z.tx, aw - cw, 0);
    Z.ty = ch <= ah ? (ah - ch) / 2 : clamp(Z.ty, ah - ch, 0);
  }
  function zApply() {
    zClamp();
    zc.style.transform = 'translate(' + Z.tx + 'px,' + Z.ty + 'px) scale(' + Z.s + ')';
    $('#zPct').textContent = Math.round(Z.s / Z.fit * 100) + '%';
  }
  function zoomAt(ns, cx, cy) {
    ns = clamp(ns, Z.fit, Z.fit * 6);
    Z.tx = cx - (cx - Z.tx) * (ns / Z.s);
    Z.ty = cy - (cy - Z.ty) * (ns / Z.s);
    Z.s = ns; zApply();
  }
  function zCenterZoom(f) { zoomAt(Z.s * f, zArea.clientWidth / 2, zArea.clientHeight / 2); }
  function zStep(dir) {
    var first = Z.pages[0], last = Z.pages[Z.pages.length - 1], np;
    if (Z.pages.length > 1 || (view === 'double' && first > 0)) {
      np = dir > 0 ? last + 1 : first - 2;
      if (dir < 0 && first === 1) np = 0;
    } else np = first + dir;
    np = clamp(np, 0, N - 1);
    goTo(np, { instant: true });
    openZoom(view === 'scroll' ? [np] : visiblePages());
  }
  (function zoomGestures() {
    var ptrs = {}, count = 0, pinch = null, moved = 0, lastTap = 0, downAt = 0;
    function rel(e) { var r = zArea.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function pts() { return Object.keys(ptrs).map(function (k) { return ptrs[k]; }); }
    zArea.addEventListener('pointerdown', function (e) {
      try { zArea.setPointerCapture(e.pointerId); } catch (err) {}
      ptrs[e.pointerId] = rel(e); count = Object.keys(ptrs).length;
      if (count === 1) { moved = 0; downAt = Date.now(); }
      if (count === 2) {
        var p = pts(), mx = (p[0].x + p[1].x) / 2, my = (p[0].y + p[1].y) / 2;
        pinch = { d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1, s: Z.s, px: (mx - Z.tx) / Z.s, py: (my - Z.ty) / Z.s };
        moved = 99;
      }
      zArea.classList.add('drag');
    });
    zArea.addEventListener('pointermove', function (e) {
      if (!ptrs[e.pointerId]) return;
      var prevP = ptrs[e.pointerId], np = rel(e);
      ptrs[e.pointerId] = np;
      if (pinch && Object.keys(ptrs).length >= 2) {
        var p = pts(), mx = (p[0].x + p[1].x) / 2, my = (p[0].y + p[1].y) / 2;
        var d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
        Z.s = clamp(pinch.s * d / pinch.d, Z.fit, Z.fit * 6);
        Z.tx = mx - pinch.px * Z.s; Z.ty = my - pinch.py * Z.s; zApply();
      } else {
        Z.tx += np.x - prevP.x; Z.ty += np.y - prevP.y; zApply();
        moved += Math.abs(np.x - prevP.x) + Math.abs(np.y - prevP.y);
      }
    });
    function up(e) {
      if (!ptrs[e.pointerId]) return;
      var p = ptrs[e.pointerId];
      delete ptrs[e.pointerId];
      var left = Object.keys(ptrs).length;
      if (left < 2) pinch = null;
      if (!left) {
        zArea.classList.remove('drag');
        if (moved < 8 && Date.now() - downAt < 350) {
          var now = Date.now();
          if (now - lastTap < 320) {
            if (Z.s > Z.fit * 1.05) zFit(); else zoomAt(Z.fit * 2.5, p.x, p.y);
            lastTap = 0;
          } else lastTap = now;
        }
      }
    }
    zArea.addEventListener('pointerup', up);
    zArea.addEventListener('pointercancel', up);
    zArea.addEventListener('wheel', function (e) {
      e.preventDefault();
      var r = rel(e), k = e.ctrlKey ? 0.012 : 0.0018;
      if (e.deltaMode === 1) k *= 30;
      zoomAt(Z.s * Math.exp(-e.deltaY * k), r.x, r.y);
    }, { passive: false });
  })();

  // 主畫面上：雙指捏合或 Ctrl+滾輪 → 開啟放大檢視
  stage.addEventListener('touchstart', function (e) {
    if (e.touches.length === 2 && view !== 'scroll') { e.preventDefault(); openZoom(); }
  }, { passive: false });
  sv.addEventListener('touchstart', function (e) {
    if (e.touches.length === 2) {
      var p = e.target.closest && e.target.closest('.spage');
      e.preventDefault(); openZoom([p ? +p.dataset.i : cur]);
    }
  }, { passive: false });
  stage.addEventListener('wheel', function (e) {
    if (e.ctrlKey && $('#zoom').hidden) { e.preventDefault(); openZoom(); }
  }, { passive: false });

  // ------------------------------------------------------------ 列印
  function parseRange(s) {
    var out = [];
    s.replace(/[，、;；\s]+/g, ',').split(',').forEach(function (part) {
      var m = part.match(/^(\d+)(?:[-~–至](\d+))?$/);
      if (!m) return;
      var a = +m[1], b = m[2] ? +m[2] : a;
      if (a > b) { var t = a; a = b; b = t; }
      for (var i = a; i <= b; i++) if (i >= 1 && i <= N && out.indexOf(i - 1) < 0) out.push(i - 1);
    });
    return out;
  }
  function openPrint() {
    if (!D.print) return;
    var vis = visiblePages();
    $('#prCur').textContent = '第 ' + vis.map(function (p) { return p + 1; }).join('、') + ' 頁';
    $('#printDlg').hidden = false;
  }
  function doPrint(list) {
    var area = $('#printArea');
    area.innerHTML = '';
    toast(list.length > 20 ? '正在準備 ' + list.length + ' 頁，請稍候…' : '正在準備列印…');
    var waits = list.map(function (i) {
      var d = document.createElement('div'); d.className = 'pp';
      var im = new Image(); im.alt = '第 ' + (i + 1) + ' 頁';
      d.appendChild(im); area.appendChild(d);
      return new Promise(function (res) { im.onload = im.onerror = res; RES(src(i, 'hd')).then(function (u) { im.src = u; }, res); });
    });
    var done = false;
    function go() {
      if (done) return; done = true;
      setTimeout(function () { window.print(); }, 50);
    }
    Promise.all(waits).then(go);
    setTimeout(go, 45000);
  }
  window.addEventListener('afterprint', function () { setTimeout(function () { $('#printArea').innerHTML = ''; }, 500); });

  // ------------------------------------------------------------ 全螢幕
  function fsEnabled() { return document.fullscreenEnabled || document.webkitFullscreenEnabled; }
  function toggleFs() {
    var d = document, el = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    else (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
  }

  // ------------------------------------------------------------ 事件繫結
  var actions = {
    prev: prev, next: next,
    first: function () { goTo(0); },
    last: function () { goTo(N - 1); },
    tocpage: function () { if (D.tocPage != null) goTo(D.tocPage); else openPanel('toc'); },
    'panel-toc': function () { openPanel('toc'); },
    'panel-thumbs': function () { openPanel('thumbs'); },
    'panel-close': closePanel,
    'view-menu': function () { $('#viewSeg').classList.toggle('open'); },
    'toggle-top': function () {
      var on = document.body.classList.toggle('showtop');
      if (on) setTimeout(function () { sInput.focus(); }, 220);
    },
    'view-double': function () { setView('double', true); },
    'view-single': function () { setView('single', true); },
    'view-scroll': function () { setView('scroll', true); },
    zoom: function () { openZoom(); },
    zin: function () { zCenterZoom(1.4); }, zout: function () { zCenterZoom(1 / 1.4); }, zfit: zFit,
    zclose: closeZoom, zprev: function () { zStep(-1); }, znext: function () { zStep(1); },
    print: openPrint,
    'print-cancel': function () { $('#printDlg').hidden = true; },
    fullscreen: toggleFs
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-act]');
    if (!b || b.dataset.act !== 'view-menu') $('#viewSeg').classList.remove('open');
    if (b && actions[b.dataset.act]) { e.preventDefault(); actions[b.dataset.act](); return; }
    var pg = e.target.closest && e.target.closest('#panel [data-page]');
    if (pg) { goTo(+pg.dataset.page); afterPick(); return; }
    var rs = e.target.closest && e.target.closest('#searchResults [data-res]');
    if (rs) { goToResult(+rs.dataset.res); afterPick(); return; }
    var tab = e.target.closest && e.target.closest('.ptabs [data-tab]');
    if (tab) openPanel(tab.dataset.tab);
  });

  $('#pageForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var inp = $('#pageInput'), v = parseInt(inp.value, 10);
    if (v >= 1 && v <= N) { goTo(v - 1); inp.blur(); }
    else toast('請輸入 1 – ' + N + ' 的頁碼');
  });
  $('#pageInput').addEventListener('focus', function () { this.select(); });
  $('#pageInput').addEventListener('blur', function () { setCur(cur); });

  var sTimer;
  var sInput = $('#searchInput');
  sInput.addEventListener('input', function () {
    clearTimeout(sTimer);
    sTimer = setTimeout(function () {
      runSearch(sInput.value);
      if (sInput.value.trim() && !narrow()) openPanelTab('search');
    }, 250);
  });
  function openPanelTab(tab) { var p = $('#panel'); if (p.hidden || p.dataset.tab !== tab) openPanel(tab); }
  $('#searchForm').addEventListener('submit', function (e) {
    e.preventDefault();
    clearTimeout(sTimer);
    var q = sInput.value.trim();
    if (q !== query) runSearch(q);
    if (!q) return;
    var pm = q.match(/^(?:p\.?|第)?\s*(\d{1,4})\s*頁?$/i);
    if (pm && !results.length) {
      var n = +pm[1];
      if (n >= 1 && n <= N) { goTo(n - 1); sInput.blur(); return; }
    }
    if (results.length) {
      goToResult(resIdx + 1);
      if (narrow()) { sInput.blur(); openPanelTab('search'); }
      else openPanelTab('search');
    } else { toast('找不到「' + q + '」'); openPanelTab('search'); }
  });

  $('#printForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var mode = (document.querySelector('input[name=pr]:checked') || {}).value, list;
    if (mode === 'all') list = Array.apply(null, Array(N)).map(function (_, i) { return i; });
    else if (mode === 'range') list = parseRange($('#prRange').value);
    else list = visiblePages();
    if (!list.length) { toast('請輸入正確的頁碼範圍'); return; }
    $('#printDlg').hidden = true;
    doPrint(list);
  });
  $('#prRange').addEventListener('focus', function () { document.querySelector('input[name=pr][value=range]').checked = true; });

  document.addEventListener('keydown', function (e) {
    var tag = (e.target.tagName || '').toLowerCase();
    if (e.key === 'Escape') {
      if (!$('#printDlg').hidden) $('#printDlg').hidden = true;
      else if (!$('#zoom').hidden) closeZoom();
      else if (!$('#panel').hidden) closePanel();
      return;
    }
    if (tag === 'input' || tag === 'textarea' || e.ctrlKey || e.metaKey || e.altKey) return;
    var zoomOpen = !$('#zoom').hidden;
    switch (e.key) {
      case 'ArrowLeft': case 'PageUp': zoomOpen ? zStep(-1) : prev(); break;
      case 'ArrowRight': case 'PageDown': zoomOpen ? zStep(1) : next(); break;
      case 'Home': goTo(0); break;
      case 'End': goTo(N - 1); break;
      case '+': case '=': zoomOpen ? zCenterZoom(1.4) : openZoom(); break;
      case '-': if (zoomOpen) zCenterZoom(1 / 1.4); break;
      default: return;
    }
    e.preventDefault();
  });

  var rTimer, pendingResize = false;
  function onResize() {
    var a = document.activeElement;
    if (a && a.tagName === 'INPUT' && isTouch) { pendingResize = true; return; } // 手機鍵盤彈出時先不重排
    if (!$('#zoom').hidden) zFit();
    if (view === 'scroll') return;
    var v = userView ? view : autoView();
    var L = computeLayout(v);
    if (v !== view) setView(v, false);
    else if (v + L.pw + 'x' + L.ph !== layoutKey) buildFlip();
  }
  window.addEventListener('resize', function () { clearTimeout(rTimer); rTimer = setTimeout(onResize, 180); });
  window.addEventListener('orientationchange', function () { clearTimeout(rTimer); rTimer = setTimeout(onResize, 350); });
  window.addEventListener('hashchange', function () {
    var m = location.hash.match(/p=(\d+)/);
    if (m && +m[1] - 1 !== cur) goTo(+m[1] - 1);
  });
  document.addEventListener('focusout', function () {
    if (pendingResize) { pendingResize = false; clearTimeout(rTimer); rTimer = setTimeout(onResize, 300); }
  });

  // ------------------------------------------------------------ 初始化
  function init() {
    $('#pageTotal').textContent = '/ ' + N;
    var dl = $('#downloadBtn');
    if (D.pdf) { dl.href = D.pdf; dl.setAttribute('download', D.pdf.split('/').pop()); dl.title = '下載 PDF'; dl.querySelector('span').textContent = 'PDF'; $('#prPdf').href = D.pdf; }
    else { dl.hidden = true; $('#prPdfNote').hidden = true; }
    if (D.tocPage == null && !(D.toc || []).length) $('#tocPageBtn').hidden = true;
    if (!fsEnabled()) $('#fsBtn').hidden = true;
    if (D.epub) { var eb = $('#epubBtn'); eb.href = D.epub; eb.setAttribute('download', D.epub.split('/').pop()); eb.hidden = false; }
    if (window.FLIPBOOK_LOCKED) [dl, $('#epubBtn'), $('#prPdf')].forEach(function (a) {
      if (!a || a.hidden) return;
      var real = a.getAttribute('href'), name = real && real.split('/').pop();
      a.addEventListener('click', function (e) {
        if (a.dataset.ready) return;
        e.preventDefault(); e.stopPropagation();
        toast('正在準備檔案…');
        RES(real).then(function (u) {
          a.href = u; if (a.hasAttribute('download')) a.setAttribute('download', name);
          a.dataset.ready = 1; a.click();
        }, function () { toast('檔案載入失敗'); });
      }, true);
    });
    if (!D.print) $$('[data-act=print]').forEach(function (b) { b.hidden = true; });
    buildToc();
    runSearch('');

    var m = location.hash.match(/p=(\d+)/);
    if (m) cur = clamp(+m[1] - 1, 0, N - 1);
    var q = location.hash.match(/[#&]q=([^&]+)/);

    var saved = null;
    try { saved = localStorage.getItem('flipbook.view'); } catch (e) {}
    if (saved === 'double' || saved === 'single' || saved === 'scroll') { userView = true; setView(saved, false); }
    else setView(autoView(), false);

    if (q) { sInput.value = decodeURIComponent(q[1]); runSearch(sInput.value); }
  }
  if (typeof St === 'undefined' || !St.PageFlip) {
    $('#loading').textContent = '翻頁元件載入失敗（assets/page-flip.browser.js）'; return;
  }
  init();

  // 給測試用
  window.flipbook = {
    goTo: goTo, search: runSearch, setView: setView, openZoom: openZoom,
    state: function () { return { cur: cur, view: view, visible: visiblePages(), results: results.length, orientation: pf && pf.getOrientation() }; }
  };
};
if (!window.FLIPBOOK_LOCKED) window.__flipbookBoot();
