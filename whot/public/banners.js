/* Whot by Kolopoly — Home Banner Carousel (public + shared card renderer) */
(function () {
  'use strict';

  const DISMISS_KEY = 'whot_dismissed_banners';
  const ASSET_RE = /^\/banner-assets\/[a-f0-9]{16,64}\.(png|jpg|webp|gif)$/;
  const AUTO_MS = 6000;

  let cachedBanners = [];
  let loaded = false;
  let fetchPromise = null;
  let navHandler = null;
  let activeTimer = null;
  let activeContainer = null;
  let visListener = null;

  /* Built-in static Whot-themed SVG art (never constructed from user input) */
  const BUILT_IN_SVG = {
    trophy: '<svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<circle cx="40" cy="42" r="32" fill="#FFB800" fill-opacity="0.18"/>' +
      '<path d="M24 18h32v14c0 10-7 17-16 17s-16-7-16-17V18Z" fill="#FFD34D" stroke="#10201c" stroke-width="3" stroke-linejoin="round"/>' +
      '<path d="M24 23H14c0 9 4 15 11 16" stroke="#FFB800" stroke-width="4" stroke-linecap="round"/>' +
      '<path d="M56 23h10c0 9-4 15-11 16" stroke="#FFB800" stroke-width="4" stroke-linecap="round"/>' +
      '<rect x="35" y="49" width="10" height="10" fill="#e09e00" stroke="#10201c" stroke-width="2.5"/>' +
      '<rect x="26" y="59" width="28" height="8" rx="4" fill="#10201c"/>' +
      '<path d="M40 24l2.7 5.5 6.1.9-4.4 4.3 1 6.1L40 38l-5.4 2.8 1-6.1-4.4-4.3 6.1-.9L40 24Z" fill="#fffdf6" stroke="#10201c" stroke-width="1.8" stroke-linejoin="round"/>' +
      '</svg>',
    cards: '<svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<g transform="rotate(-12 30 44)"><rect x="13" y="18" width="32" height="46" rx="7" fill="#fffdf6" stroke="#10201c" stroke-width="3"/><circle cx="29" cy="41" r="9" fill="none" stroke="#d92b2b" stroke-width="4.5"/></g>' +
      '<g transform="rotate(10 50 42)"><rect x="35" y="16" width="32" height="46" rx="7" fill="#FFB800" stroke="#10201c" stroke-width="3"/><path d="M51 28l3.2 6.5 7.2 1-5.2 5.1 1.2 7.2L51 44.3l-6.4 3.5 1.2-7.2-5.2-5.1 7.2-1L51 28Z" fill="#10201c"/></g>' +
      '</svg>',
    coins: '<svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<ellipse cx="32" cy="58" rx="18" ry="6" fill="#e09e00" stroke="#10201c" stroke-width="2.5"/>' +
      '<ellipse cx="32" cy="51" rx="18" ry="6" fill="#FFB800" stroke="#10201c" stroke-width="2.5"/>' +
      '<ellipse cx="32" cy="44" rx="18" ry="6" fill="#FFD34D" stroke="#10201c" stroke-width="2.5"/>' +
      '<circle cx="52" cy="34" r="18" fill="#FFD34D" stroke="#10201c" stroke-width="3"/>' +
      '<circle cx="52" cy="34" r="12" fill="#FFB800" stroke="#10201c" stroke-width="1.8"/>' +
      '<text x="52" y="40" text-anchor="middle" font-family="Fredoka,sans-serif" font-weight="800" font-size="18" fill="#10201c">&#8358;</text>' +
      '</svg>',
    bolt: '<svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<circle cx="40" cy="40" r="30" fill="#FFB800" fill-opacity="0.22"/>' +
      '<path d="M45 10L18 44h18l-4 26 30-36H44l1-24Z" fill="#FFD34D" stroke="#10201c" stroke-width="3" stroke-linejoin="round"/>' +
      '</svg>',
    crown: '<svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<circle cx="40" cy="42" r="30" fill="#FFD34D" fill-opacity="0.18"/>' +
      '<path d="M14 54L19 26l14 13 7-18 7 18 14-13 5 28H14Z" fill="#FFD34D" stroke="#10201c" stroke-width="3" stroke-linejoin="round"/>' +
      '<rect x="15" y="54" width="50" height="9" rx="4.5" fill="#FFB800" stroke="#10201c" stroke-width="3"/>' +
      '<circle cx="40" cy="18" r="4" fill="#d92b2b" stroke="#10201c" stroke-width="2"/>' +
      '</svg>',
    gift: '<svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<rect x="16" y="34" width="48" height="32" rx="6" fill="#d92b2b" stroke="#10201c" stroke-width="3"/>' +
      '<rect x="12" y="25" width="56" height="12" rx="5" fill="#FFD34D" stroke="#10201c" stroke-width="3"/>' +
      '<rect x="35" y="25" width="10" height="41" fill="#FFB800" stroke="#10201c" stroke-width="2.5"/>' +
      '<path d="M40 25c-4-9-15-9-15-2s9 2 15 2Z" fill="#fffdf6" stroke="#10201c" stroke-width="2.5"/>' +
      '<path d="M40 25c4-9 15-9 15-2s-9 2-15 2Z" fill="#fffdf6" stroke="#10201c" stroke-width="2.5"/>' +
      '</svg>'
  };

  function readDismissed() {
    try {
      const raw = localStorage.getItem(DISMISS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function markDismissed(id, version) {
    try {
      const map = readDismissed();
      map[String(id)] = String(version || '1');
      localStorage.setItem(DISMISS_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function isDismissed(b) {
    if (!b || !b.id) return true;
    const map = readDismissed();
    return map[String(b.id)] === String(b.version || '1');
  }

  function visibleBanners() {
    return cachedBanners.filter((b) => !isDismissed(b));
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function appendHighlightedText(parent, lineText, highlightText) {
    const line = String(lineText || '');
    const hl = String(highlightText || '').trim();
    if (!hl) {
      parent.textContent = line;
      return;
    }
    const idx = line.toLowerCase().indexOf(hl.toLowerCase());
    if (idx < 0) {
      parent.textContent = line;
      return;
    }
    if (idx > 0) parent.appendChild(document.createTextNode(line.slice(0, idx)));
    const span = document.createElement('span');
    span.className = 'bnr-hl';
    span.textContent = line.slice(idx, idx + hl.length);
    parent.appendChild(span);
    const rest = line.slice(idx + hl.length);
    if (rest) parent.appendChild(document.createTextNode(rest));
  }

  function createArtNode(illustration) {
    const box = document.createElement('div');
    box.className = 'bnr-art';
    box.setAttribute('aria-hidden', 'true');
    const key = String(illustration || 'cards');
    if (ASSET_RE.test(key)) {
      const img = document.createElement('img');
      img.src = key;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      box.appendChild(img);
    } else {
      const svg = BUILT_IN_SVG[key] || BUILT_IN_SVG.cards;
      box.innerHTML = svg;
    }
    return box;
  }

  function openDestination(dest) {
    const d = String(dest || '').trim();
    if (!d) return;
    if (/^https?:\/\//i.test(d)) {
      try {
        const u = new URL(d);
        if (u.protocol === 'https:' || u.protocol === 'http:') {
          window.open(u.toString(), '_blank', 'noopener,noreferrer');
        }
      } catch (e) {}
      return;
    }
    if (typeof navHandler === 'function') {
      navHandler(d);
    }
  }

  function renderCardElement(banner, opts) {
    const o = opts || {};
    const accent = ['felt', 'gold', 'cream'].includes(banner.accent) ? banner.accent : 'felt';
    const card = document.createElement('div');
    card.className = 'bnr-card bnr-' + accent;
    card.setAttribute('data-banner-id', String(banner.id || 'preview'));

    const copy = document.createElement('div');
    copy.className = 'bnr-copy';

    const title = document.createElement('div');
    title.className = 'bnr-title';
    title.textContent = String(banner.title || '');
    copy.appendChild(title);

    const line = document.createElement('div');
    line.className = 'bnr-line';
    appendHighlightedText(line, banner.line || '', banner.highlight || '');
    copy.appendChild(line);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bnr-cta';
    const btnText = document.createElement('span');
    btnText.textContent = String(banner.buttonText || 'Open');
    const chev = document.createElement('span');
    chev.className = 'bnr-chev';
    chev.setAttribute('aria-hidden', 'true');
    chev.textContent = '\u203A';
    btn.appendChild(btnText);
    btn.appendChild(chev);
    if (!o.preview) {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openDestination(banner.destination);
      });
    }
    copy.appendChild(btn);

    card.appendChild(copy);
    card.appendChild(createArtNode(banner.illustration));

    if (!o.preview) {
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'bnr-close';
      close.setAttribute('aria-label', 'Dismiss banner');
      close.textContent = '\u00D7';
      close.addEventListener('click', (ev) => {
        ev.stopPropagation();
        markDismissed(banner.id, banner.version);
        if (typeof o.onDismiss === 'function') o.onDismiss(banner);
      });
      card.appendChild(close);
    }

    return card;
  }

  function stopAuto() {
    if (activeTimer) {
      clearInterval(activeTimer);
      activeTimer = null;
    }
    if (visListener) {
      document.removeEventListener('visibilitychange', visListener);
      visListener = null;
    }
  }

  function mount(container) {
    stopAuto();
    activeContainer = container || null;
    if (!container) return;

    const list = visibleBanners();
    container.textContent = '';

    if (!list.length) {
      container.hidden = true;
      return;
    }
    container.hidden = false;

    const track = document.createElement('div');
    track.className = 'bnr-track';
    track.setAttribute('role', 'region');
    track.setAttribute('aria-roledescription', 'carousel');
    track.setAttribute('aria-label', 'Featured highlights');

    for (const b of list) {
      const slide = document.createElement('div');
      slide.className = 'bnr-slide';
      slide.appendChild(renderCardElement(b, {
        onDismiss: () => mount(container)
      }));
      track.appendChild(slide);
    }
    container.appendChild(track);

    let currentIdx = 0;
    const dotBtns = [];

    function updateDots(idx) {
      currentIdx = Math.max(0, Math.min(list.length - 1, idx));
      for (let i = 0; i < dotBtns.length; i++) {
        dotBtns[i].classList.toggle('on', i === currentIdx);
        dotBtns[i].setAttribute('aria-current', i === currentIdx ? 'true' : 'false');
      }
    }

    function scrollToSlide(idx) {
      const target = Math.max(0, Math.min(list.length - 1, idx));
      const slideEl = track.children[target];
      if (!slideEl) return;
      track.scrollTo({
        left: slideEl.offsetLeft - track.offsetLeft,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth'
      });
      updateDots(target);
    }

    if (list.length > 1) {
      const dots = document.createElement('div');
      dots.className = 'bnr-dots';
      dots.setAttribute('aria-label', 'Banner slides');
      for (let i = 0; i < list.length; i++) {
        const d = document.createElement('button');
        d.type = 'button';
        d.className = 'bnr-dot' + (i === 0 ? ' on' : '');
        d.setAttribute('aria-label', 'Slide ' + (i + 1) + ' of ' + list.length);
        d.setAttribute('aria-current', i === 0 ? 'true' : 'false');
        const slideIndex = i;
        d.addEventListener('click', () => {
          pausedUntil = Date.now() + 10000;
          scrollToSlide(slideIndex);
        });
        dotBtns.push(d);
        dots.appendChild(d);
      }
      container.appendChild(dots);
    }

    let scrollTimer = null;
    track.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        const w = track.clientWidth || 1;
        const idx = Math.round(track.scrollLeft / w);
        updateDots(idx);
      }, 60);
    }, { passive: true });

    let paused = false;
    let pausedUntil = 0;
    const pauseNow = () => { paused = true; pausedUntil = Date.now() + 10000; };
    const resumeLater = () => { paused = false; pausedUntil = Date.now() + 4000; };

    track.addEventListener('touchstart', pauseNow, { passive: true });
    track.addEventListener('touchend', resumeLater, { passive: true });
    track.addEventListener('pointerdown', pauseNow, { passive: true });
    track.addEventListener('pointerup', resumeLater, { passive: true });
    track.addEventListener('mouseenter', pauseNow);
    track.addEventListener('mouseleave', resumeLater);
    track.addEventListener('focusin', pauseNow);
    track.addEventListener('focusout', resumeLater);

    if (list.length > 1 && !prefersReducedMotion()) {
      const tick = () => {
        if (!document.body.contains(container)) { stopAuto(); return; }
        if (document.hidden || paused || Date.now() < pausedUntil) return;
        scrollToSlide((currentIdx + 1) % list.length);
      };
      activeTimer = setInterval(tick, AUTO_MS);
      visListener = () => {
        if (!document.hidden) pausedUntil = Date.now() + 2500;
      };
      document.addEventListener('visibilitychange', visListener);
    }
  }

  async function load(force) {
    if (fetchPromise && !force) return fetchPromise;
    fetchPromise = fetch('/api/banners', { credentials: 'same-origin', cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : { ok: false, banners: [] }))
      .then((data) => {
        cachedBanners = Array.isArray(data && data.banners) ? data.banners : [];
        loaded = true;
        if (activeContainer && document.body.contains(activeContainer)) {
          mount(activeContainer);
        }
        return cachedBanners;
      })
      .catch(() => {
        loaded = true;
        return cachedBanners;
      })
      .finally(() => {
        fetchPromise = null;
      });
    return fetchPromise;
  }

  function mountHome() {
    const slot = document.getElementById('home-banners-slot');
    if (!slot) { stopAuto(); return; }
    if (loaded) {
      mount(slot);
    } else {
      activeContainer = slot;
      slot.hidden = true;
      load(false);
    }
  }

  window.WhotBanners = {
    load,
    mount,
    mountHome,
    stopAuto,
    renderCardElement,
    setNavHandler(fn) { navHandler = fn; },
    getSvg(id) { return BUILT_IN_SVG[id] || BUILT_IN_SVG.cards; },
    BUILT_IN_SVG
  };
})();
