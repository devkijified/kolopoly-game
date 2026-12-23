/* Guided iOS / Android Install Banner, Stepper Sheet, PiP Guide & Profile Welcome */
(function () {
  'use strict';

  const DISMISS_KEY = 'whot_install_dismissed_until';
  const INSTALLED_KEY = 'whot_installed';
  const WELCOME_KEY = 'whot_profile_welcome_seen';
  const POSTGAME_DISMISS_KEY = 'whot_postgame_install_dismissed';
  const GAMES_COUNT_KEY = 'whot_games_finished_count';
  const FLOW_STEP_KEY = 'whot_install_flow_step';
  const AWAITING_KEY = 'whot_install_awaiting_return';
  const RETURNED_KEY = 'whot_install_returned_once';
  const LAST_FIN_KEY = 'whot_last_finished_key';
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

  let host = null;
  let guideOpen = false;
  let currentView = 'step1'; // 'step1' | 'step2' | 'step3' | 'optionB'

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, String(v)); } catch (e) {} }
  function ssGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function ssSet(k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, String(v)); } catch (e) {} }

  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function isIosDevice() {
    const ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isIosSafari() {
    if (!isIosDevice()) return false;
    const ua = navigator.userAgent || '';
    // Exclude non-Safari iOS browsers (Chrome, Firefox, Edge, Opera)
    if (/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) return false;
    return true;
  }

  function isInstalled() {
    return lsGet(INSTALLED_KEY) === '1';
  }

  function markInstalled() {
    lsSet(INSTALLED_KEY, '1');
    clearFlowSession();
  }

  function isBannerDismissed() {
    const until = Number(lsGet(DISMISS_KEY) || 0);
    return until > Date.now();
  }

  function dismissBanner() {
    lsSet(DISMISS_KEY, String(Date.now() + SEVEN_DAYS_MS));
  }

  function clearFlowSession() {
    ssSet(FLOW_STEP_KEY, null);
    ssSet(AWAITING_KEY, null);
    ssSet(RETURNED_KEY, null);
  }

  function shouldShowHomeBanner(deferredInstall) {
    if (isStandalone() || isInstalled() || isBannerDismissed()) return false;
    if (isIosSafari()) return true;
    if (!isIosDevice() && deferredInstall) return true;
    return false;
  }

  function homeBannerHtml(deferredInstall) {
    if (!shouldShowHomeBanner(deferredInstall)) return '';
    const ios = isIosSafari();
    const title = ios ? 'Get the Whot app on your iPhone' : 'Get the Whot app';
    const action = ios ? 'open-ios-install' : 'install-banner-android';
    return (
      '<div class="install-banner" id="whot-install-banner" role="region" aria-label="Install Whot">' +
        '<img class="install-banner-icon" src="/icons/apple-touch-icon-180.png" alt="Whot app icon" width="44" height="44">' +
        '<div class="install-banner-copy">' +
          '<div class="install-banner-title">' + title + '</div>' +
          '<div class="install-banner-sub">Full screen, one tap from your Home Screen</div>' +
        '</div>' +
        '<div class="install-banner-actions">' +
          '<button type="button" class="btn btn-gold install-banner-cta" data-action="' + action + '">Install</button>' +
          '<button type="button" class="install-banner-close" data-action="dismiss-install-banner" aria-label="Dismiss install banner">✕</button>' +
        '</div>' +
      '</div>'
    );
  }

  function recordGameFinished(roomKey) {
    if (!roomKey) return;
    if (ssGet(LAST_FIN_KEY) === roomKey) return;
    ssSet(LAST_FIN_KEY, roomKey);
    const n = Number(lsGet(GAMES_COUNT_KEY) || 0) + 1;
    lsSet(GAMES_COUNT_KEY, String(n));
  }

  function shouldShowPostGamePrompt() {
    if (!isIosSafari() || isStandalone() || isInstalled()) return false;
    if (lsGet(POSTGAME_DISMISS_KEY) === '1') return false;
    const count = Number(lsGet(GAMES_COUNT_KEY) || 0);
    return count <= 1;
  }

  function postGamePromptHtml() {
    if (!shouldShowPostGamePrompt()) return '';
    return (
      '<div class="postgame-install-card" id="whot-postgame-install">' +
        '<img class="install-banner-icon" src="/icons/apple-touch-icon-180.png" alt="Whot icon" width="38" height="38">' +
        '<div class="postgame-install-copy">' +
          '<b>Add Whot to your Home Screen</b>' +
          '<span>Full screen, one tap next time you play.</span>' +
        '</div>' +
        '<button type="button" class="btn btn-gold btn-sm" data-action="postgame-open-install">Install</button>' +
        '<button type="button" class="postgame-install-close" data-action="dismiss-postgame-install" aria-label="Dismiss">✕</button>' +
      '</div>'
    );
  }

  function dismissPostGamePrompt() {
    lsSet(POSTGAME_DISMISS_KEY, '1');
  }

  /* ---- Floating Picture-in-Picture Guide Video ---- */
  function ensurePipVideo() {
    let v = document.getElementById('whot-pip-video');
    if (v) return v;
    v = document.createElement('video');
    v.id = 'whot-pip-video';
    v.src = '/install-guide.mp4';
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.setAttribute('muted', '');
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');
    v.setAttribute('loop', '');
    v.setAttribute('autopictureinpicture', '');
    try { v.autoPictureInPicture = true; } catch (e) {}
    try { v.webkitAutoPictureInPicture = true; } catch (e) {}
    v.setAttribute('aria-hidden', 'true');
    v.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:0.01;pointer-events:none;z-index:-1;';
    document.body.appendChild(v);
    return v;
  }

  function startFloatingGuide(opts) {
    const quiet = !!(opts && opts.quiet);
    const v = ensurePipVideo();
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    try { v.autoPictureInPicture = true; } catch (e) {}
    try { v.webkitAutoPictureInPicture = true; } catch (e) {}

    const attempt = { tried: true, method: 'none', played: false, error: null, ts: Date.now() };
    window.__whotPipLastAttempt = attempt;

    try {
      const p = v.play();
      if (p && typeof p.then === 'function') {
        p.then(() => { attempt.played = true; }).catch((err) => {
          attempt.error = err ? String(err.message || err) : 'play-failed';
        });
      } else {
        attempt.played = true;
      }
    } catch (err) {
      attempt.error = err ? String(err.message || err) : 'play-threw';
    }

    // Attempt WebKit PiP synchronously inside the user gesture
    try {
      if (typeof v.webkitSetPresentationMode === 'function') {
        attempt.method = 'webkitSetPresentationMode';
        try {
          v.webkitSetPresentationMode('picture-in-picture');
        } catch (err) {
          attempt.error = err ? String(err.message || err) : 'webkit-pip-err';
          // Retry once metadata is loaded if video was not yet ready
          const retry = () => {
            try { v.webkitSetPresentationMode('picture-in-picture'); } catch (e) {}
          };
          v.addEventListener('loadedmetadata', retry, { once: true });
        }
        return true;
      }
      if (typeof v.requestPictureInPicture === 'function' && document.pictureInPictureEnabled) {
        attempt.method = 'requestPictureInPicture';
        const tryReq = () => {
          try {
            const rp = v.requestPictureInPicture();
            if (rp && typeof rp.catch === 'function') {
              rp.catch((err) => { attempt.error = err ? String(err.message || err) : 'req-pip-err'; });
            }
          } catch (err) {
            attempt.error = err ? String(err.message || err) : 'req-pip-err';
          }
        };
        if (v.readyState >= 1) tryReq();
        else v.addEventListener('loadedmetadata', tryReq, { once: true });
        return true;
      }
      attempt.method = 'unsupported';
      if (!quiet && host && host.toast) {
        host.toast('Follow the steps below to finish installing Whot.');
      }
    } catch (err) {
      attempt.error = err ? String(err.message || err) : 'pip-err';
    }
    return false;
  }

  /* ---- Guided Stepper Sheet Views ---- */
  const GEAR_ICON_SVG =
    '<svg viewBox="0 0 40 40" width="22" height="22" aria-hidden="true">' +
      '<circle cx="20" cy="20" r="12" fill="none" stroke="#E5E5EA" stroke-width="3.5" stroke-dasharray="4.5 3.35"/>' +
      '<circle cx="20" cy="20" r="7.5" fill="none" stroke="#FFFFFF" stroke-width="2.6"/>' +
      '<circle cx="20" cy="20" r="3" fill="#636366"/>' +
    '</svg>';

  const SHARE_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M12 3v12"/>' +
      '<path d="M8 7l4-4 4 4"/>' +
      '<path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>' +
    '</svg>';

  function progressHeaderHtml(stepNum, customLabel) {
    const label = customLabel || ('Step ' + stepNum + ' of 3');
    const segs = [1, 2, 3].map((i) =>
      '<div class="install-progress-seg' + (stepNum >= i ? ' on' : '') + '"></div>'
    ).join('');
    return (
      '<div class="install-sheet-head">' +
        '<div class="install-progress-wrap">' +
          '<div class="install-step-label">' + label + '</div>' +
          (customLabel ? '' : '<div class="install-progress-bar">' + segs + '</div>') +
        '</div>' +
        '<button type="button" class="x-btn" data-action="close-install-guide" aria-label="Close">✕</button>' +
      '</div>'
    );
  }

  function step1Html() {
    return (
      progressHeaderHtml(1) +
      '<div class="install-sheet-body">' +
        '<h2 class="install-title">Download the Whot profile</h2>' +
        '<p class="install-copy">Tap the button below, then tap <b>Allow</b> when Safari asks. A small floating guide will stay on screen to walk you through Settings.</p>' +
        '<div class="ios-mock" aria-hidden="true">' +
          '<div class="ios-mock-alert">' +
            '<div class="ios-mock-alert-body">' +
              '<b>Download configuration profile?</b>' +
              '<p>This website is trying to download a profile for Whot.</p>' +
            '</div>' +
            '<div class="ios-mock-alert-btns">' +
              '<div class="ios-mock-alert-btn">Ignore</div>' +
              '<div class="ios-mock-alert-btn hl">Allow</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="install-actions">' +
          '<a class="btn btn-gold btn-block btn-big" style="min-height:52px;display:flex;align-items:center;justify-content:center;text-decoration:none" href="/install/ios.mobileconfig" data-action="install-download-profile">Download Whot profile</a>' +
          '<button type="button" class="btn btn-block" data-action="install-goto-step" data-step="step2">I already downloaded it →</button>' +
        '</div>' +
        '<button type="button" class="install-link-btn" data-action="install-goto-step" data-step="optionB">Or use Safari\'s Share button → Add to Home Screen</button>' +
      '</div>'
    );
  }

  function step2Html() {
    const returned = ssGet(RETURNED_KEY) === '1';
    return (
      progressHeaderHtml(2) +
      '<div class="install-sheet-body">' +
        '<h2 class="install-title">Now open Settings</h2>' +
        '<p class="install-copy">Leave Safari, open <b>Settings</b>. Tap <b>Profile Downloaded</b> at the top.</p>' +
        '<div class="ios-mock" aria-hidden="true">' +
          '<div class="ios-mock-settings-head">' +
            '<span class="ios-gear-badge">' + GEAR_ICON_SVG + '</span>' +
            '<span class="ios-mock-heading">Settings</span>' +
          '</div>' +
          '<div class="ios-mock-list">' +
            '<div class="ios-mock-row">' +
              '<span class="ios-mock-avatar">Y</span>' +
              '<div class="ios-mock-row-text"><b>Your Name</b><span>Account, iCloud, and more</span></div>' +
              '<span class="ios-mock-chev">›</span>' +
            '</div>' +
          '</div>' +
          '<div class="ios-mock-hl-row">' +
            '<div class="ios-mock-row-text"><b>Profile Downloaded</b><span>Whot — Ready to install</span></div>' +
            '<span class="ios-tap-pill">Tap here</span>' +
          '</div>' +
        '</div>' +
        '<div class="install-note"><b>Don\'t see it?</b> Open Settings → General → VPN &amp; Device Management → Whot.</div>' +
        '<div class="install-actions">' +
          '<button type="button" class="btn btn-gold btn-block btn-big" data-action="install-goto-step" data-step="step3">Next: Tap Install</button>' +
          '<button type="button" class="btn btn-block install-pip-btn" data-action="install-show-pip">Show guide again</button>' +
          '<div class="install-btn-row">' +
            '<button type="button" class="btn btn-green" data-action="install-mark-done">' + (returned ? 'I\'ve installed it' : 'I\'ve installed it') + '</button>' +
            '<button type="button" class="btn" data-action="install-start-over">Start over</button>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="install-link-btn" data-action="install-goto-step" data-step="optionB">Or use Safari\'s Share button → Add to Home Screen</button>' +
      '</div>'
    );
  }

  function step3Html() {
    return (
      progressHeaderHtml(3) +
      '<div class="install-sheet-body">' +
        '<h2 class="install-title">Tap Install to finish</h2>' +
        '<p class="install-copy">Tap <b>Install</b> (top right), enter your passcode, tap <b>Install</b> again, then <b>Done</b>.</p>' +
        '<div class="ios-mock" aria-hidden="true">' +
          '<div class="ios-mock-nav">' +
            '<span class="ios-mock-nav-cancel">Cancel</span>' +
            '<span class="ios-mock-nav-title">Install Profile</span>' +
            '<span class="ios-mock-nav-install">Install</span>' +
          '</div>' +
          '<div class="ios-mock-profile">' +
            '<img src="/icons/apple-touch-icon-180.png" alt="" width="38" height="38">' +
            '<div class="ios-mock-row-text"><b>Whot</b><span>Kolopoly · Home Screen App</span></div>' +
          '</div>' +
          '<div class="ios-mini-steps">' +
            '<div class="ios-mini-step hl">1. Install</div>' +
            '<div class="ios-mini-step">2. Passcode</div>' +
            '<div class="ios-mini-step hl">3. Install</div>' +
            '<div class="ios-mini-step">4. Done</div>' +
          '</div>' +
        '</div>' +
        '<div class="install-note"><b>Whot is now on your Home Screen.</b> Open it from there.</div>' +
        '<div class="install-actions">' +
          '<button type="button" class="btn btn-gold btn-block btn-big" data-action="install-mark-done">I\'ve installed it</button>' +
          '<button type="button" class="btn btn-block install-pip-btn" data-action="install-show-pip">Show guide again</button>' +
          '<div class="install-btn-row">' +
            '<button type="button" class="btn" data-action="install-goto-step" data-step="step2">← Back</button>' +
            '<button type="button" class="btn" data-action="install-start-over">Start over</button>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="install-link-btn" data-action="install-goto-step" data-step="optionB">Or use Safari\'s Share button → Add to Home Screen</button>' +
      '</div>'
    );
  }

  function optionBHtml() {
    return (
      progressHeaderHtml(0, 'Safari Share method') +
      '<div class="install-sheet-body">' +
        '<h2 class="install-title">Add from Safari Share</h2>' +
        '<p class="install-copy"><b>1.</b> Tap the <b>Share</b> button at the bottom of Safari.</p>' +
        '<div class="ios-mock" aria-hidden="true">' +
          '<div class="ios-safari-bar">' +
            '<span>‹</span>' +
            '<span>›</span>' +
            '<span class="ios-share-hl">' + SHARE_ICON_SVG + '</span>' +
            '<span style="display:inline-flex">' + '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>' + '</span>' +
            '<span style="display:inline-flex">' + '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="13" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/></svg>' + '</span>' +
          '</div>' +
        '</div>' +
        '<p class="install-copy"><b>2.</b> Scroll down, tap <b>Add to Home Screen</b>, then tap <b>Add</b>.</p>' +
        '<div class="ios-mock" aria-hidden="true">' +
          '<div class="ios-mock-hl-row">' +
            '<div class="ios-mock-row-text"><b>Add to Home Screen</b><span>Adds the Whot icon directly</span></div>' +
            '<span class="ios-tap-pill">+ Add</span>' +
          '</div>' +
        '</div>' +
        '<div class="install-actions">' +
          '<button type="button" class="btn btn-gold btn-block btn-big" data-action="install-mark-done">I\'ve installed it</button>' +
          '<button type="button" class="btn btn-block" data-action="install-goto-step" data-step="step1">← Back to profile install</button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderGuideSheet() {
    const root = document.getElementById('modal-root');
    if (!root) return;
    guideOpen = true;
    let inner = step1Html();
    if (currentView === 'step2') inner = step2Html();
    else if (currentView === 'step3') inner = step3Html();
    else if (currentView === 'optionB') inner = optionBHtml();
    root.innerHTML =
      '<div class="modal-backdrop install-backdrop" data-action="close-install-guide">' +
        '<div class="sheet sheet-install" role="dialog" aria-modal="true" aria-label="Install Whot on iPhone">' +
          inner +
        '</div>' +
      '</div>';
  }

  function openGuide(opts) {
    const savedStep = ssGet(FLOW_STEP_KEY);
    if (opts && opts.step) currentView = opts.step;
    else if (savedStep === '2') currentView = 'step2';
    else if (savedStep === '3') currentView = 'step3';
    else currentView = 'step1';
    renderGuideSheet();
  }

  function closeGuide() {
    guideOpen = false;
    const root = document.getElementById('modal-root');
    if (root) root.innerHTML = '';
  }

  function showWelcomeSheet() {
    const root = document.getElementById('modal-root');
    if (!root) return;
    root.innerHTML =
      '<div class="modal-backdrop" data-action="backdrop">' +
        '<div class="sheet" role="dialog" aria-modal="true" aria-label="Welcome to Whot">' +
          '<div class="sheet-body">' +
            '<div class="install-welcome">' +
              '<img class="install-welcome-icon" src="/icons/apple-touch-icon-180.png" alt="Whot app icon" width="72" height="72">' +
              '<h2>You\'re all set 🎉</h2>' +
              '<p>Whot is on your Home Screen. Open it anytime for full-screen play.</p>' +
              '<button type="button" class="btn btn-gold btn-block btn-big" style="margin-top:8px" data-action="close-sheet">Let\'s play</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function handleProfileLaunch() {
    const params = new URLSearchParams(location.search);
    if (params.get('src') !== 'profile') return false;
    markInstalled();
    params.delete('src');
    const qs = params.toString();
    const cleanUrl = location.pathname + (qs ? '?' + qs : '') + location.hash;
    try { history.replaceState({}, '', cleanUrl); } catch (e) {}
    if (lsGet(WELCOME_KEY) === '1') return false;
    lsSet(WELCOME_KEY, '1');
    setTimeout(showWelcomeSheet, 180);
    return true;
  }

  function handleReturnToSafari() {
    if (isStandalone() || isInstalled()) return;
    const awaiting = ssGet(AWAITING_KEY) === '1';
    const savedStep = ssGet(FLOW_STEP_KEY);
    if (awaiting) {
      ssSet(AWAITING_KEY, null);
      ssSet(RETURNED_KEY, '1');
      ssSet(FLOW_STEP_KEY, '2');
      currentView = 'step2';
      renderGuideSheet();
      return;
    }
    if (guideOpen && (savedStep === '2' || savedStep === '3')) {
      ssSet(RETURNED_KEY, '1');
      currentView = savedStep === '3' ? 'step3' : 'step2';
      renderGuideSheet();
    }
  }

  function handleAction(action, el, ev) {
    if (action === 'open-ios-install') {
      openGuide();
      return true;
    }
    if (action === 'postgame-open-install') {
      dismissPostGamePrompt();
      openGuide();
      return true;
    }
    if (action === 'dismiss-postgame-install') {
      dismissPostGamePrompt();
      const card = document.getElementById('whot-postgame-install');
      if (card) card.remove();
      return true;
    }
    if (action === 'dismiss-install-banner') {
      dismissBanner();
      const b = document.getElementById('whot-install-banner');
      if (b) b.remove();
      return true;
    }
    if (action === 'install-banner-android') {
      const def = host && host.getDeferredInstall ? host.getDeferredInstall() : null;
      if (def) {
        def.prompt();
        if (def.userChoice && typeof def.userChoice.then === 'function') {
          def.userChoice.then((choice) => {
            if (choice && choice.outcome === 'accepted') {
              markInstalled();
              if (host && host.renderHome) host.renderHome();
            }
          }).catch(() => {});
        }
      }
      return true;
    }
    if (action === 'close-install-guide') {
      if (el && el.classList && el.classList.contains('modal-backdrop')) {
        if (ev && ev.target === el) closeGuide();
        return true;
      }
      closeGuide();
      return true;
    }
    if (action === 'install-download-profile') {
      // Synchronous user gesture: start muted looping guide video + PiP, then let anchor download /install/ios.mobileconfig
      startFloatingGuide({ quiet: true });
      ssSet(FLOW_STEP_KEY, '2');
      ssSet(AWAITING_KEY, '1');
      // Fallback: if Safari stays visible during the system dialog and never blurs, advance gently after 2.8s
      setTimeout(() => {
        if (ssGet(AWAITING_KEY) === '1' && guideOpen && currentView === 'step1') {
          ssSet(AWAITING_KEY, null);
          currentView = 'step2';
          renderGuideSheet();
        }
      }, 2800);
      return true;
    }
    if (action === 'install-show-pip') {
      startFloatingGuide({ quiet: false });
      return true;
    }
    if (action === 'install-goto-step') {
      const next = (el && el.dataset && el.dataset.step) || 'step1';
      currentView = next;
      if (next === 'step2') ssSet(FLOW_STEP_KEY, '2');
      else if (next === 'step3') ssSet(FLOW_STEP_KEY, '3');
      else if (next === 'step1') ssSet(FLOW_STEP_KEY, '1');
      renderGuideSheet();
      return true;
    }
    if (action === 'install-start-over') {
      clearFlowSession();
      currentView = 'step1';
      renderGuideSheet();
      return true;
    }
    if (action === 'install-mark-done') {
      markInstalled();
      closeGuide();
      if (host && host.renderHome) host.renderHome();
      if (host && host.toast) host.toast('All set. Open Whot from your Home Screen.');
      return true;
    }
    return false;
  }

  function init(h) {
    host = h || {};
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') handleReturnToSafari();
    });
    window.addEventListener('focus', () => {
      handleReturnToSafari();
    });
  }

  window.WhotInstall = {
    init,
    isStandalone,
    isIosDevice,
    isIosSafari,
    isInstalled,
    shouldShowHomeBanner,
    homeBannerHtml,
    recordGameFinished,
    postGamePromptHtml,
    openGuide,
    closeGuide,
    showWelcomeSheet,
    handleProfileLaunch,
    handleAction,
    startFloatingGuide,
  };
})();
