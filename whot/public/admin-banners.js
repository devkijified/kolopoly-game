/* Whot Admin Desk — Self-contained Banners Tab Module */
(function () {
  'use strict';

  const ART_LIST = [
    { id: 'trophy', label: 'Trophy' },
    { id: 'cards', label: 'Whot Cards' },
    { id: 'coins', label: 'Coins' },
    { id: 'bolt', label: 'Quick Bolt' },
    { id: 'crown', label: 'Crown' },
    { id: 'gift', label: 'Gift' }
  ];

  const ACCENTS = [
    { id: 'felt', label: 'Felt Green' },
    { id: 'gold', label: 'Kolopoly Gold' },
    { id: 'cream', label: 'Card Cream' }
  ];

  const st = {
    loaded: false,
    showWeeklyCup: true,
    cupEnabled: true,
    cupPreview: null,
    banners: [],
    editing: null, // null | form object
    busy: false,
    uploading: false
  };

  let host = null; // { req, paint, setFlash, esc }

  function esc(v) {
    if (host && host.esc) return host.esc(v);
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function msToLagosInput(ms) {
    if (ms == null || !Number.isFinite(Number(ms))) return '';
    const d = new Date(Number(ms) + 3600000); // WAT = UTC+1
    const pad = (n) => String(n).padStart(2, '0');
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) +
      'T' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
  }

  function fmtLagosShort(ms) {
    if (ms == null) return 'Anytime';
    try {
      return new Intl.DateTimeFormat('en-NG', {
        timeZone: 'Africa/Lagos',
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
      }).format(new Date(ms)) + ' WAT';
    } catch (e) {
      return msToLagosInput(ms).replace('T', ' ') + ' WAT';
    }
  }

  function statusOf(b) {
    if (!b.enabled) return { text: 'Off', cls: 'adm-pill-muted' };
    const now = Date.now();
    if (b.startAt != null && now < b.startAt) return { text: 'Scheduled', cls: 'adm-pill-warn' };
    if (b.endAt != null && now > b.endAt) return { text: 'Expired', cls: 'adm-pill-err' };
    return { text: 'Active', cls: 'adm-pill-ok' };
  }

  function splitDestination(dest) {
    const d = String(dest || 'cup');
    if (['cup', 'wallet', 'topup', 'quick-match'].includes(d)) return { kind: d, tableCode: '', url: '' };
    if (d.startsWith('table:')) return { kind: 'table', tableCode: d.slice(6), url: '' };
    if (/^https?:\/\//i.test(d)) return { kind: 'url', tableCode: '', url: d };
    return { kind: 'cup', tableCode: '', url: '' };
  }

  function joinDestination(f) {
    if (f.destKind === 'table') return 'table:' + String(f.destTable || '').trim().toUpperCase();
    if (f.destKind === 'url') return String(f.destUrl || '').trim();
    return f.destKind || 'cup';
  }

  function blankForm() {
    return {
      id: null,
      title: '',
      line: '',
      highlight: '',
      buttonText: 'Play now',
      destKind: 'quick-match',
      destTable: '',
      destUrl: '',
      illustration: 'cards',
      accent: 'felt',
      startAtInput: '',
      endAtInput: '',
      enabled: true
    };
  }

  function formFromBanner(b) {
    const d = splitDestination(b.destination);
    return {
      id: b.id,
      title: b.title || '',
      line: b.line || '',
      highlight: b.highlight || '',
      buttonText: b.buttonText || 'Open',
      destKind: d.kind,
      destTable: d.tableCode,
      destUrl: d.url,
      illustration: b.illustration || 'cards',
      accent: b.accent || 'felt',
      startAtInput: msToLagosInput(b.startAt),
      endAtInput: msToLagosInput(b.endAt),
      enabled: b.enabled !== false
    };
  }

  function previewObjectFromForm(f) {
    return {
      id: f.id || 'preview',
      title: f.title || 'Banner title',
      line: f.line || 'Short description with a highlighted word.',
      highlight: f.highlight || '',
      buttonText: f.buttonText || 'Open',
      destination: joinDestination(f),
      illustration: f.illustration || 'cards',
      accent: f.accent || 'felt'
    };
  }

  function mountPreviews() {
    if (!window.WhotBanners) return;
    const cupSlot = document.getElementById('adm-bnr-cup-preview');
    if (cupSlot && st.cupPreview) {
      cupSlot.textContent = '';
      cupSlot.appendChild(window.WhotBanners.renderCardElement(st.cupPreview, { preview: true }));
    }
    const edSlot = document.getElementById('adm-bnr-live-preview');
    if (edSlot && st.editing) {
      edSlot.textContent = '';
      edSlot.appendChild(window.WhotBanners.renderCardElement(previewObjectFromForm(st.editing), { preview: true }));
    }
  }

  async function load() {
    if (!host) return;
    const data = await host.req('GET', '/api/admin/banners');
    st.loaded = true;
    st.showWeeklyCup = !!data.showWeeklyCup;
    st.cupEnabled = !!data.cupEnabled;
    st.cupPreview = data.cupPreview || null;
    st.banners = Array.isArray(data.banners) ? data.banners : [];
  }

  function renderEditor() {
    const f = st.editing;
    const tLen = f.title.length;
    const lLen = f.line.length;
    const hLen = f.highlight.length;
    const bLen = f.buttonText.length;
    const isUploaded = String(f.illustration || '').startsWith('/banner-assets/');

    return '<div class="adm-card adm-bnr-section">' +
      '<div class="adm-bnr-head">' +
        '<div><h3>' + (f.id ? 'Edit banner' : 'New campaign banner') + '</h3><p class="adm-bnr-sub">Changes show live in the phone preview below.</p></div>' +
        '<button type="button" class="adm-btn-sm" data-adm-bnr="cancel">Back to list</button>' +
      '</div>' +

      '<div class="adm-bnr-preview-stage">' +
        '<div class="adm-bnr-preview-label">Phone preview (360px)</div>' +
        '<div id="adm-bnr-live-preview"></div>' +
      '</div>' +

      '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>Title</span><em class="adm-bnr-char' + (tLen > 40 ? ' over' : '') + '" id="adm-bnr-c-title">' + tLen + '/40</em></span>' +
        '<input class="adm-bnr-input" type="text" id="adm-bnr-title" maxlength="40" placeholder="e.g. Weekend Whot Showdown" value="' + esc(f.title) + '"></label>' +

      '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>Short line</span><em class="adm-bnr-char' + (lLen > 70 ? ' over' : '') + '" id="adm-bnr-c-line">' + lLen + '/70</em></span>' +
        '<input class="adm-bnr-input" type="text" id="adm-bnr-line" maxlength="70" placeholder="e.g. Play 3 games today and climb the table." value="' + esc(f.line) + '"></label>' +

      '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>Highlighted word or number (optional)</span><em class="adm-bnr-char' + (hLen > 30 ? ' over' : '') + '" id="adm-bnr-c-hl">' + hLen + '/30</em></span>' +
        '<input class="adm-bnr-input" type="text" id="adm-bnr-hl" maxlength="30" placeholder="e.g. 3 games" value="' + esc(f.highlight) + '"></label>' +

      '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>Button text</span><em class="adm-bnr-char' + (bLen > 18 ? ' over' : '') + '" id="adm-bnr-c-btn">' + bLen + '/18</em></span>' +
        '<input class="adm-bnr-input" type="text" id="adm-bnr-btn" maxlength="18" placeholder="e.g. Play now" value="' + esc(f.buttonText) + '"></label>' +

      '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>Button destination</span></span>' +
        '<select class="adm-bnr-input" id="adm-bnr-dest-kind">' +
          '<option value="cup"' + (f.destKind === 'cup' ? ' selected' : '') + '>Weekly Cup leaderboard</option>' +
          '<option value="quick-match"' + (f.destKind === 'quick-match' ? ' selected' : '') + '>Quick Match</option>' +
          '<option value="topup"' + (f.destKind === 'topup' ? ' selected' : '') + '>Wallet Top-Up</option>' +
          '<option value="wallet"' + (f.destKind === 'wallet' ? ' selected' : '') + '>Wallet</option>' +
          '<option value="table"' + (f.destKind === 'table' ? ' selected' : '') + '>Join a specific table code</option>' +
          '<option value="url"' + (f.destKind === 'url' ? ' selected' : '') + '>External link (https://)</option>' +
        '</select></label>' +

      (f.destKind === 'table'
        ? '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>Table code</span></span><input class="adm-bnr-input" type="text" id="adm-bnr-dest-table" maxlength="8" placeholder="e.g. KOLO7" value="' + esc(f.destTable) + '"></label>'
        : '') +
      (f.destKind === 'url'
        ? '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>Link URL (https://)</span></span><input class="adm-bnr-input" type="url" id="adm-bnr-dest-url" maxlength="300" placeholder="https://..." value="' + esc(f.destUrl) + '"></label>'
        : '') +

      '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>Theme accent</span></span>' +
        '<select class="adm-bnr-input" id="adm-bnr-accent">' +
          ACCENTS.map((a) => '<option value="' + a.id + '"' + (f.accent === a.id ? ' selected' : '') + '>' + esc(a.label) + '</option>').join('') +
        '</select></label>' +

      '<div class="adm-bnr-field"><span class="adm-bnr-label"><span>Illustration</span></span>' +
        '<div class="adm-bnr-art-grid">' +
          ART_LIST.map((a) =>
            '<button type="button" class="adm-bnr-art-opt' + (f.illustration === a.id ? ' on' : '') + '" data-adm-bnr="pick-art" data-art="' + a.id + '">' +
              (window.WhotBanners ? window.WhotBanners.getSvg(a.id) : '') +
              '<span>' + esc(a.label) + '</span>' +
            '</button>'
          ).join('') +
        '</div>' +
        '<div class="adm-bnr-actions-bar">' +
          '<label class="adm-btn-sm" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">' +
            '<span>' + (st.uploading ? 'Uploading...' : 'Upload image (PNG/JPG/WebP)') + '</span>' +
            '<input type="file" id="adm-bnr-file" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none">' +
          '</label>' +
          (isUploaded ? '<span class="adm-bnr-sub" style="margin:0">Custom image attached</span><button type="button" class="adm-btn-sm" data-adm-bnr="clear-art">Use built-in</button>' : '') +
        '</div>' +
      '</div>' +

      '<div class="adm-bnr-dates">' +
        '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>Start date/time (Lagos WAT)</span></span>' +
          '<input class="adm-bnr-input" type="datetime-local" id="adm-bnr-start" value="' + esc(f.startAtInput) + '"></label>' +
        '<label class="adm-bnr-field"><span class="adm-bnr-label"><span>End date/time (Lagos WAT)</span></span>' +
          '<input class="adm-bnr-input" type="datetime-local" id="adm-bnr-end" value="' + esc(f.endAtInput) + '"></label>' +
      '</div>' +

      '<label class="adm-bnr-check">' +
        '<input type="checkbox" id="adm-bnr-enabled"' + (f.enabled ? ' checked' : '') + '> ' +
        '<span>Banner is ON (visible on Home during its window)</span>' +
      '</label>' +

      '<div class="adm-bnr-actions-bar">' +
        '<button type="button" class="adm-bnr-primary" data-adm-bnr="save"' + (st.busy ? ' disabled' : '') + '>' + (st.busy ? 'Saving...' : (f.id ? 'Save changes' : 'Create banner')) + '</button>' +
        '<button type="button" class="adm-btn-sm" data-adm-bnr="cancel">Cancel</button>' +
      '</div>' +
    '</div>';
  }

  function render() {
    if (st.editing) return renderEditor();

    const rows = st.banners.length
      ? st.banners.map((b, idx) => {
          const s = statusOf(b);
          const win = (b.startAt != null || b.endAt != null)
            ? fmtLagosShort(b.startAt) + ' → ' + fmtLagosShort(b.endAt)
            : 'Always on (no dates set)';
          return '<div class="adm-bnr-row">' +
            '<div class="adm-bnr-row-info">' +
              '<div class="adm-bnr-row-title"><span>' + (idx + 1) + '. ' + esc(b.title) + '</span><span class="adm-pill ' + s.cls + '">' + esc(s.text) + '</span></div>' +
              '<div class="adm-bnr-row-meta">' + esc(b.line) + '</div>' +
              '<div class="adm-bnr-row-meta">Button: <b>' + esc(b.buttonText) + '</b> → ' + esc(b.destination) + ' · ' + esc(win) + '</div>' +
            '</div>' +
            '<div class="adm-bnr-row-actions">' +
              '<button type="button" class="adm-btn-sm" data-adm-bnr="move" data-id="' + esc(b.id) + '" data-dir="up"' + (idx === 0 ? ' disabled' : '') + ' aria-label="Move up">↑</button>' +
              '<button type="button" class="adm-btn-sm" data-adm-bnr="move" data-id="' + esc(b.id) + '" data-dir="down"' + (idx === st.banners.length - 1 ? ' disabled' : '') + ' aria-label="Move down">↓</button>' +
              '<button type="button" class="adm-btn-sm" data-adm-bnr="toggle" data-id="' + esc(b.id) + '">' + (b.enabled ? 'Turn off' : 'Turn on') + '</button>' +
              '<button type="button" class="adm-btn-sm" data-adm-bnr="edit" data-id="' + esc(b.id) + '">Edit</button>' +
              '<button type="button" class="adm-btn-sm adm-btn-danger" data-adm-bnr="delete" data-id="' + esc(b.id) + '">Delete</button>' +
            '</div>' +
          '</div>';
        }).join('')
      : '<p class="adm-bnr-sub" style="margin:8px 0">No campaign banners yet. Tap <b>+ New banner</b> to add one.</p>';

    return '<div class="adm-card adm-bnr-section">' +
      '<div class="adm-bnr-head">' +
        '<div><h3>Weekly Cup banner</h3><p class="adm-bnr-sub">Generated automatically from your live Weekly Cup settings.</p></div>' +
        '<button type="button" class="' + (st.showWeeklyCup ? 'adm-bnr-primary' : 'adm-btn-sm') + '" data-adm-bnr="toggle-cup">' +
          (st.showWeeklyCup ? 'Shown on Home' : 'Hidden on Home') +
        '</button>' +
      '</div>' +
      (st.cupPreview
        ? '<div class="adm-bnr-preview-stage">' +
            '<div class="adm-bnr-preview-label">Live Weekly Cup card' + (st.showWeeklyCup ? '' : ' (currently hidden)') + '</div>' +
            '<div id="adm-bnr-cup-preview"></div>' +
          '</div>'
        : '<p class="adm-bnr-sub" style="margin-top:8px">Weekly Cup is currently turned off in the Weekly Cup tab, so this banner will not show.</p>') +
    '</div>' +
    '<div class="adm-card adm-bnr-section">' +
      '<div class="adm-bnr-head">' +
        '<div><h3>Campaign banners</h3><p class="adm-bnr-sub">Swipeable cards shown on Home above Open tables.</p></div>' +
        '<button type="button" class="adm-bnr-primary" data-adm-bnr="new">+ New banner</button>' +
      '</div>' +
      rows +
    '</div>';
  }

  function updateCounter(id, len, max) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = len + '/' + max;
    el.classList.toggle('over', len > max);
  }

  function handleInput(ev) {
    if (!st.editing || !ev.target) return false;
    const t = ev.target;
    const f = st.editing;
    if (t.id === 'adm-bnr-title') { f.title = t.value; updateCounter('adm-bnr-c-title', f.title.length, 40); mountPreviews(); return true; }
    if (t.id === 'adm-bnr-line') { f.line = t.value; updateCounter('adm-bnr-c-line', f.line.length, 70); mountPreviews(); return true; }
    if (t.id === 'adm-bnr-hl') { f.highlight = t.value; updateCounter('adm-bnr-c-hl', f.highlight.length, 30); mountPreviews(); return true; }
    if (t.id === 'adm-bnr-btn') { f.buttonText = t.value; updateCounter('adm-bnr-c-btn', f.buttonText.length, 18); mountPreviews(); return true; }
    if (t.id === 'adm-bnr-dest-table') { f.destTable = t.value; return true; }
    if (t.id === 'adm-bnr-dest-url') { f.destUrl = t.value; return true; }
    if (t.id === 'adm-bnr-start') { f.startAtInput = t.value; return true; }
    if (t.id === 'adm-bnr-end') { f.endAtInput = t.value; return true; }
    return false;
  }

  async function handleChange(ev) {
    if (!st.editing || !ev.target) return false;
    const t = ev.target;
    const f = st.editing;
    if (t.id === 'adm-bnr-dest-kind') { f.destKind = t.value; host.paint(); mountPreviews(); return true; }
    if (t.id === 'adm-bnr-accent') { f.accent = t.value; mountPreviews(); return true; }
    if (t.id === 'adm-bnr-enabled') { f.enabled = !!t.checked; return true; }
    if (t.id === 'adm-bnr-file') {
      const file = t.files && t.files[0];
      if (!file) return true;
      st.uploading = true;
      host.paint();
      mountPreviews();
      try {
        const res = await fetch('/api/admin/banners/upload', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'x-file-name': encodeURIComponent(file.name)
          },
          body: file
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) throw new Error(data.message || 'Image upload failed.');
        f.illustration = data.url;
        host.setFlash(true, 'Image uploaded.');
      } catch (e) {
        host.setFlash(false, e.message || 'Image upload failed.');
      } finally {
        st.uploading = false;
        host.paint();
        mountPreviews();
      }
      return true;
    }
    return false;
  }

  async function handleClick(ev) {
    const el = ev.target && ev.target.closest ? ev.target.closest('[data-adm-bnr]') : null;
    if (!el || !host) return false;
    const act = el.getAttribute('data-adm-bnr');
    try {
      if (act === 'new') {
        st.editing = blankForm();
        host.paint();
        mountPreviews();
        return true;
      }
      if (act === 'cancel') {
        st.editing = null;
        host.paint();
        mountPreviews();
        return true;
      }
      if (act === 'edit') {
        const b = st.banners.find((x) => x.id === el.getAttribute('data-id'));
        if (!b) return true;
        st.editing = formFromBanner(b);
        host.paint();
        mountPreviews();
        return true;
      }
      if (act === 'pick-art' && st.editing) {
        st.editing.illustration = el.getAttribute('data-art') || 'cards';
        host.paint();
        mountPreviews();
        return true;
      }
      if (act === 'clear-art' && st.editing) {
        st.editing.illustration = 'cards';
        host.paint();
        mountPreviews();
        return true;
      }
      if (act === 'toggle-cup') {
        const next = !st.showWeeklyCup;
        const data = await host.req('PUT', '/api/admin/banners/settings', { showWeeklyCup: next });
        st.showWeeklyCup = !!data.showWeeklyCup;
        st.cupPreview = data.cupPreview || st.cupPreview;
        host.setFlash(true, st.showWeeklyCup ? 'Weekly Cup banner is now shown on Home.' : 'Weekly Cup banner hidden on Home.');
        host.paint();
        mountPreviews();
        return true;
      }
      if (act === 'move') {
        const id = el.getAttribute('data-id');
        const dir = el.getAttribute('data-dir');
        const data = await host.req('POST', '/api/admin/banners/' + encodeURIComponent(id) + '/move', { direction: dir });
        st.banners = data.banners || st.banners;
        host.paint();
        mountPreviews();
        return true;
      }
      if (act === 'toggle') {
        const id = el.getAttribute('data-id');
        const b = st.banners.find((x) => x.id === id);
        if (!b) return true;
        const payload = {
          title: b.title,
          line: b.line,
          highlight: b.highlight || '',
          buttonText: b.buttonText,
          destination: b.destination,
          illustration: b.illustration,
          accent: b.accent,
          startAt: b.startAt,
          endAt: b.endAt,
          enabled: !b.enabled
        };
        const data = await host.req('PUT', '/api/admin/banners/' + encodeURIComponent(id), payload);
        st.banners = data.banners || st.banners;
        host.setFlash(true, payload.enabled ? 'Banner turned on.' : 'Banner turned off.');
        host.paint();
        mountPreviews();
        return true;
      }
      if (act === 'delete') {
        const id = el.getAttribute('data-id');
        const data = await host.req('DELETE', '/api/admin/banners/' + encodeURIComponent(id));
        st.banners = data.banners || [];
        host.setFlash(true, 'Banner deleted.');
        host.paint();
        mountPreviews();
        return true;
      }
      if (act === 'save' && st.editing) {
        const f = st.editing;
        st.busy = true;
        host.paint();
        mountPreviews();
        const payload = {
          title: f.title,
          line: f.line,
          highlight: f.highlight,
          buttonText: f.buttonText,
          destination: joinDestination(f),
          illustration: f.illustration,
          accent: f.accent,
          startAt: f.startAtInput || null,
          endAt: f.endAtInput || null,
          enabled: !!f.enabled
        };
        try {
          let data;
          if (f.id) {
            data = await host.req('PUT', '/api/admin/banners/' + encodeURIComponent(f.id), payload);
          } else {
            data = await host.req('POST', '/api/admin/banners', payload);
          }
          st.banners = data.banners || st.banners;
          st.editing = null;
          host.setFlash(true, f.id ? 'Banner updated.' : 'Banner created.');
        } finally {
          st.busy = false;
        }
        host.paint();
        mountPreviews();
        return true;
      }
    } catch (e) {
      host.setFlash(false, e.message || 'Could not update banner.');
      host.paint();
      mountPreviews();
      return true;
    }
    return false;
  }

  window.WhotAdminBanners = {
    init(h) { host = h; },
    load,
    render,
    afterPaint: mountPreviews,
    handleInput,
    handleChange,
    handleClick
  };
})();
