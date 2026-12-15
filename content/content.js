// RoProximity content script for roblox.com profile pages.
// Adds one "Find Connection Path" button (or "Discover Verified Connections" on your own
// profile). It is read-only: it never clicks Roblox controls, reads cookies or changes
// account data. All it sends to the extension is the profile's numeric user ID.

(() => {
  if (window.__roproximityLoaded) return;
  window.__roproximityLoaded = true;

  const BTN_ID = 'roproximity-profile-btn';
  let enabled = true;
  let lastUrl = '';

  const profileIdFromUrl = () => {
    const m = location.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?users\/(\d{1,19})\/profile/i);
    return m ? m[1] : null;
  };

  // Roblox exposes the signed-in user's ID in this meta tag on most pages.
  const signedInId = () => document.querySelector('meta[name="user-data"]')?.getAttribute('data-userid') || null;

  function findAnchor() {
    const selectors = [
      '.profile-header-buttons',
      '.profile-header-details',
      '[class*="profile-header"] [class*="buttons"]',
      '.profile-header .header-caption',
      '.profile-header',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function buildButton(userId, isSelf) {
    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.type = 'button';
    btn.className = 'roproximity-btn';
    btn.dataset.userId = userId;
    const dot = document.createElement('span');
    dot.className = 'roproximity-btn__dot';
    dot.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = isSelf ? 'Discover Verified Connections' : 'Find Connection Path';
    btn.append(dot, label);
    btn.title = 'Open RoProximity (read-only)';
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      chrome.runtime.sendMessage({ type: 'rp:openTarget', targetId: userId, self: isSelf }).catch(() => {});
    });
    return btn;
  }

  function sync() {
    const existing = document.getElementById(BTN_ID);
    const id = enabled ? profileIdFromUrl() : null;
    if (!id) {
      existing?.remove();
      return;
    }
    if (existing && existing.dataset.userId === id && existing.isConnected) return;
    existing?.remove();
    const isSelf = signedInId() === id;
    const btn = buildButton(id, isSelf);
    const anchor = findAnchor();
    if (anchor) {
      const wrap = document.createElement('div');
      wrap.className = 'roproximity-wrap';
      wrap.id = `${BTN_ID}-wrap`;
      document.getElementById(wrap.id)?.remove();
      wrap.append(btn);
      anchor.append(wrap);
    } else {
      btn.classList.add('roproximity-btn--floating');
      document.body.append(btn);
    }
  }

  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (location.href !== lastUrl) lastUrl = location.href;
      sync();
    });
  };

  chrome.storage.sync.get('settings').then(({ settings }) => {
    enabled = settings?.injectProfileButtons !== false;
    schedule();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.settings) {
      enabled = changes.settings.newValue?.injectProfileButtons !== false;
      schedule();
    }
  });

  // Roblox re-renders parts of the page client-side; keep exactly one button present.
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('popstate', schedule);
})();
