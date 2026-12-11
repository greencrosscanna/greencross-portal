"use strict";
/* Green Cross staff portal — one sign-in, a Launch tile for every app you hold, and a plain
   green/yellow/red Status strip. All GX Core traffic goes through GXClient.

   The portal has no backend of its own. It signs in with Google ONLY (GX Core google_login, app
   'portal') — GX Core lets anyone with at least one app grant in — then asks two token-gated routes:
     my_apps        the apps this person holds (Command Center is listed for Sky only, server-side)
     portal_status  lights for Dutchie / Sales data / Inventory sync (+ QuickBooks for Shawn and admins)
     my_portal_items  the scheduled emails this person is on and the Claude artifacts shared with them
   Nothing here decides who sees what: the server filters, this file only draws. */
(function () {
  var GXCORE_URL = 'https://script.google.com/macros/s/AKfycbx9mjeCBbDpxNYaqBv2hyZaO1hpbGG6PZM9AebFdwl0UwkdtRCGSWrH-8ohEtdF1K_6/exec';
  var VERSION = 'v1.113';
  window.PORTAL_VERSION = VERSION;
  var SESSION_KEY = 'portal_session';
  var STATUS_EVERY_MS = 60000;
  // The registry has no URL for Command Center (it is served by GX Core itself).
  var CC_FALLBACK_URL = GXCORE_URL;
  /* Sign in with Google — the portal's only sign-in. The SAME string as GX_GOOGLE_CLIENT_ID in GX Core's
     gx_core.gs — Core checks every Google token's audience against its own copy, so a mismatch here
     fails closed (Core refuses with wrong_audience). Not a secret. */
  var GOOGLE_CLIENT_ID = '929857310040-3nt8cnqags1n0bvpntokdnssiplvs4va.apps.googleusercontent.com';
  var GOOGLE_DOMAIN = 'greencrosscanna.com';

  var GX = GXClient(GXCORE_URL, { retries: 3 });
  var root = document.getElementById('app');
  var timer = null;
  var navHooked = false;

  /* Bug reporter (shared gx-bugreport.js). The portal has no backend, so it files straight to GX Core's
     token-gated file_bug route. The server forces app=portal and takes the reporter from the token —
     what is sent here for those is ignored on purpose. The shared form's field names (desc, priority,
     appVer) are mapped to the route's (detail, severity, app_version). No screenshot upload: the route
     takes none. fab:false — the trigger is the user-menu item, which only exists once signed in. */
  if (window.GXBugReport) {
    GXBugReport.init({
      app: 'portal',
      fab: false,
      version: function () { return VERSION; },
      context: function () { return { tab: 'portal' }; },
      submit: function (payload) {
        var s = getSession();
        if (!s) return Promise.resolve({ ok: false, error: 'Your session expired — sign in again, then report it.' });
        return GX.jsonp('file_bug', {
          token: s.token, title: payload.title, detail: payload.desc, severity: payload.priority,
          app_version: payload.appVer, context: payload.context,
        }, { retries: 1, timeoutMs: 20000 });
      },
    });
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* localStorage (Sky, 2026-11-23): a sign-in lasts until GX Core's expiry (30 days) and survives
     closing the tab. Sessions saved by the older sessionStorage build are moved over once, on read,
     then removed from sessionStorage; sign-out clears both.
     GX Core's login returns expiresAt as an ISO string (a number elsewhere in the suite), so accept
     both. An expiry that parses to neither is treated as expired — fail closed. */
  function expiryMs(v) {
    var n = Number(v);
    if (isFinite(n) && n > 0) return n;
    var t = Date.parse(v);
    return isNaN(t) ? 0 : t;
  }
  function migrateSession() {
    try {
      if (localStorage.getItem(SESSION_KEY)) return;
      var old = sessionStorage.getItem(SESSION_KEY);
      if (!old) return;
      localStorage.setItem(SESSION_KEY, old);
      sessionStorage.removeItem(SESSION_KEY);   // only once the copy has landed
    } catch (e) {}
  }
  function getSession() {
    migrateSession();
    try {
      var s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (s && s.token && (!s.expiresAt || expiryMs(s.expiresAt) > Date.now())) return s;
    } catch (e) {}
    return null;
  }
  function setSession(s) { try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) {} }
  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
  }

  /* The burning-joint cover (joint-loader.js). Up from the moment someone signs in (or reopens the
     page signed in) until their app tiles are drawn. One at a time; hideLoader(true) finishes the
     burn, hideLoader(false) drops it at once for a failure the page is about to explain. */
  var loader = null;
  function showLoader() {
    if (!loader && window.GXJointLoader) loader = GXJointLoader.screen({ appName: 'Apps' });
    return loader;
  }
  function hideLoader(finish) {
    var l = loader; loader = null;
    if (l) { if (finish) l.done(); else l.cancel(); }
  }

  function signOut() {
    hideLoader(false);
    clearSession();
    // Stop Google from silently picking the same account on the next visit to this sign-in screen.
    try { if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect(); } catch (e) {}
    if (timer) { clearInterval(timer); timer = null; }
    renderGate('');
  }

  // ─── sign-in ────────────────────────────────────────────────────────────────────────────────
  function renderGate(errMsg) {
    document.body.classList.add('is-gated');
    var top = document.getElementById('topnav'); if (top) top.style.display = 'none';
    root.innerHTML =
      '<div class="gx-login"><div class="gx-login-card">' +
        '<div class="gx-login-head">' +
          '<img class="gx-login-mark" src="https://greencrosscanna.github.io/greencross-gx-theme/gx-logo.png" alt="Green Cross">' +
          '<div class="gx-login-sub">Apps</div>' +
        '</div>' +
        /* GOOGLE ONLY (Sky, 2026-11-16). Everyone signs into the portal with their Green Cross Google
           account; there is no username/password form here. Passwords still work inside each app. */
        '<div class="pt-google">' +
          '<div class="pt-google-h">Sign in with your Green Cross Google account</div>' +
          '<div id="gBtn"></div>' +
          '<div class="gx-login-err" id="gErr">' + esc(errMsg) + '</div>' +
        '</div>' +
      '</div></div>';
    mountGoogle();
  }

  // ─── Sign in with Google ────────────────────────────────────────────────────────────────────
  // The page never decides anything about the Google token: it hands Google's credential to GX Core,
  // which checks signature, audience, domain, freshness and the person's app access, and answers with
  // the same session a password sign-in gets (plus `assurance`, which Command Center can later require).
  var gisLoading = null;
  function loadGis() {
    if (window.google && google.accounts && google.accounts.id) return Promise.resolve();
    if (gisLoading) return gisLoading;
    gisLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { gisLoading = null; reject(new Error('Google sign-in could not load')); };
      document.head.appendChild(s);
    });
    return gisLoading;
  }

  function googleMsg(r) {
    var c = r && r.code;
    if (c === 'wrong_domain') return 'Use your Green Cross Google account (@greencrosscanna.com).';
    if (c === 'unknown_account') return 'That Google account is not linked to a Green Cross user. Ask Sky.';
    if (c === 'no_access') return 'Your account is not set up for any apps yet. Ask Sky to add you.';
    if (c === 'google_unavailable') return "Couldn't reach Google just now. Please try again.";
    return (r && r.error) || 'Google sign-in failed. Please try again.';
  }

  function onGoogleCredential(resp) {
    var errEl = document.getElementById('gErr');
    if (errEl) errEl.textContent = 'Signing in…';
    showLoader();
    // retries:1 is replay-safe: a second attempt with the same credential only mints another session
    // for the same person (Core writes nothing else), and a refusal is JSON so it never retries.
    GX.postJSON('google_login', { credential: resp && resp.credential, app: 'portal' }, { retries: 1, timeoutMs: 30000 })
      .then(function (r) {
        if (!r || !r.ok) throw new Error(googleMsg(r));
        setSession({ user: r.user, name: r.displayName || r.user, role: r.role,
                     token: r.token, expiresAt: r.expiresAt, amr: r.amr, assurance: r.assurance });
        start();
      })
      .catch(function (e) {
        hideLoader(false);
        var el = document.getElementById('gErr');
        if (el) el.textContent = (e && e.message) || 'Google sign-in failed. Please try again.';
      });
  }

  function mountGoogle() {
    loadGis().then(function () {
      var host = document.getElementById('gBtn');
      if (!host) return;   // the gate was replaced while the script loaded
      google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: onGoogleCredential,
        hd: GOOGLE_DOMAIN,          // a hint for Google's account picker only; GX Core enforces the domain
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      google.accounts.id.renderButton(host, { theme: 'filled_black', size: 'large', shape: 'pill',
        text: 'signin_with', width: 280 });
    }).catch(function () {
      var el = document.getElementById('gErr');
      if (el) el.textContent = 'Google sign-in could not load. Check your connection and reload the page.';
    });
  }

  // ─── the page ───────────────────────────────────────────────────────────────────────────────
  function renderShell(sess) {
    document.body.classList.remove('is-gated');
    var top = document.getElementById('topnav'); if (top) top.style.display = '';
    if (window.GXTopNav) {
      try { GXTopNav.startClock(); } catch (e) {}
      GXTopNav.renderUser(document.getElementById('userSlot'), {
        name: sess.name, role: sess.role,
        items: [{ action: 'version', label: 'Version', value: VERSION },
                { action: 'bug', label: 'Report a bug' },
                { action: 'logout', label: 'Sign out', danger: true }],
      });
      if (!navHooked) {
        navHooked = true;
        document.addEventListener('gx-topnav:action', function (ev) {
          var a = ev && ev.detail && ev.detail.action;
          if (a === 'logout') signOut();
          if (a === 'bug' && window.GXBugReport) GXBugReport.open();
        });
      }
    }
    root.innerHTML =
      '<div class="pt-wrap">' +
        '<div class="pt-h">Status</div><div class="pt-status" id="ptStatus"><div class="pt-note">Checking…</div></div>' +
        '<div class="pt-h">Your apps</div><div id="ptApps"><div class="pt-note">Loading your apps…</div></div>' +
        '<div class="pt-h">Scheduled emails</div><div id="ptEmails"><div class="pt-note">Loading…</div></div>' +
        '<div class="pt-h">Shared with you</div><div id="ptShared"><div class="pt-note">Loading…</div></div>' +
      '</div>';
  }

  // ─── Scheduled emails + Shared with you ─────────────────────────────────────────────────────
  /* Both lists come from one route. Emails sent through GX Core's mail service appear on their own;
     artifacts (and any email sent some other way) are registered by the Claude session that made them.
     A link is drawn only for an https:// URL — anything else in the data shows as plain text. */
  function shortDay(iso) {
    var t = Date.parse(iso || '');
    if (isNaN(t)) return '';
    try { return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' }); }
    catch (e) { return ''; }
  }
  function rowHtml(icon, title, sub, tag, url) {
    var link = /^https:\/\//.test(String(url || ''));
    var tagName = link ? 'a' : 'div';
    var href = link ? ' href="' + esc(url) + '" target="_blank" rel="noopener"' : '';
    return '<' + tagName + ' class="gx-card pt-row"' + href + '>' +
      '<span class="pt-row-ic" aria-hidden="true">' + icon + '</span>' +
      '<span class="pt-row-main"><b>' + esc(title) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span>' +
      (tag ? '<span class="pt-row-tag">' + esc(tag) + '</span>' : '') +
      '</' + tagName + '>';
  }
  function renderEmails(r) {
    var host = document.getElementById('ptEmails'); if (!host) return;
    var list = (r && r.emails) || [];
    var days = (r && r.mail_days) || 30;
    if (!list.length) {
      // Never let "couldn't read" look like "you're on nothing".
      var why = r && r.mail_log === 'unavailable' ? "Couldn't check the email log just now. Try again in a minute."
              : r && r.mail_log === 'no_email_on_file' ? 'No email address is on file for you. Ask Sky to add it.'
              : 'You are not on any scheduled emails.';
      host.innerHTML = '<div class="pt-note">' + esc(why) + '</div>';
      return;
    }
    host.innerHTML = '<div class="pt-list">' + list.map(function (e) {
      var bits = [];
      if (e.schedule) bits.push(e.schedule);
      if (e.last_sent) bits.push('Last sent ' + shortDay(e.last_sent));
      else if (e.schedule) bits.push('Not sent in the last ' + days + ' days');
      if (e.notes) bits.push(e.notes);
      var tag = e.sends > 1 ? e.sends + '× in ' + days + ' days' : '';
      return rowHtml('✉️', e.title, bits.join(' · '), tag, e.url);
    }).join('') + '</div>';
  }
  function renderShared(r) {
    var host = document.getElementById('ptShared'); if (!host) return;
    var list = (r && r.artifacts) || [];
    if (!list.length) { host.innerHTML = '<div class="pt-note">Nothing has been shared with you yet.</div>'; return; }
    host.innerHTML = '<div class="pt-list">' + list.map(function (a) {
      return rowHtml('📄', a.title, a.notes, a.added ? 'Added ' + shortDay(a.added + 'T12:00:00Z') : '', a.url);
    }).join('') + '</div>';
  }
  function renderItemsError() {
    ['ptEmails', 'ptShared'].forEach(function (id) {
      var host = document.getElementById(id);
      if (host) host.innerHTML = '<div class="pt-note">Couldn\'t load this list right now. Pull down to retry.</div>';
    });
  }
  function loadItems(sess) {
    return GX.jsonp('my_portal_items', { token: sess.token }).then(function (r) {
      if (refused(r)) { signOut(); return; }
      if (!r || !r.ok) { renderItemsError(); return; }
      renderEmails(r);
      renderShared(r);
    }).catch(renderItemsError);
  }

  // Returns true when the session was refused (expired / revoked) so the caller can bounce to sign-in.
  function refused(r) {
    return r && r.ok === false && (r.code === 'invalid_session' || r.code === 'session_expired' || r.code === 'no_access');
  }

  /* Whoever GX Core says holds Command Center (core-admin — Sky only, enforced server-side) lands there
     after sign-in instead of on this page. Based on the app list, never a user name. Command Center's
     "Portal" tile opens /?view=portal, which means "show me the staff view": that sets a per-tab flag
     (sessionStorage) so clicking around here does not bounce them back. Returns true when it navigated. */
  var STAFF_VIEW_KEY = 'portal_staff_view';
  function goToCommandCenter(r) {
    try {
      if (/(?:^|[?&])view=portal(?:&|$)/.test(location.search)) sessionStorage.setItem(STAFF_VIEW_KEY, '1');
      if (sessionStorage.getItem(STAFF_VIEW_KEY) === '1') return false;
    } catch (e) { return false; }
    var cc = ((r && r.apps) || []).filter(function (a) { return a.slug === 'core-admin'; })[0];
    if (!cc) return false;
    var url = cc.url || CC_FALLBACK_URL;
    handoffUrl('core-admin', url).then(function (u) { location.replace(u); });
    return true;
  }

  /* OPEN AN APP ALREADY SIGNED IN. The apps live on other origins, so this page's session cannot reach
     them; GX Core mints a 60-second, single-use code for (this person, that app) and the app trades it
     for its own normal session — the person's real grant there, never more (handoff_code /
     handoff_exchange in gx_core.gs). The code rides in the URL FRAGMENT, which is never sent to a
     server, and the app wipes it from the address bar on load. The session token itself never goes in
     a URL. Any failure here opens the plain URL: the app's own sign-in form is still there.
     The Google assurance stamp is passed along so a Google sign-in stays a Google sign-in in the app;
     GX Core re-checks it rather than believing it. */
  function handoffUrl(slug, url) {
    var s = getSession();
    if (!s || !slug || !url) return Promise.resolve(url);
    return GX.postJSON('handoff_code', { token: s.token, app: slug, assurance: s.assurance || '' },
      { retries: 1, timeoutMs: 20000 })   // a retried mint only leaves an unused code to expire
      .then(function (r) {
        if (!r || !r.ok || !/^h1\.[A-Za-z0-9_-]+$/.test(String(r.code || ''))) return url;
        return url.split('#')[0] + '#gxcode=' + r.code;
      })
      .catch(function () { return url; });
  }

  /* ?open=<app key> — THE WAY BACK FROM AN APP. Every app's sign-in screen has a "Sign in with Google"
     button (gx-theme) that sends the person here with ?open=<its key>. Once they are signed in here
     (already, or by signing in now) and hold that app, they are handed straight back to it signed in.
     - The key is checked against OPEN_KEYS, this file's own list. Anything else is ignored — never
       echoed, never used to build a URL.
     - The URL opened is the one GX Core's my_apps lists for that app (the same URL its tile uses),
       never anything from the address bar. Not in my_apps = no access: the portal shows as normal.
     - open= is wiped from the address bar the moment the page loads, and the request is a one-shot
       held in memory: it fires on the first app list that comes back, then is gone. A reload, a
       sign-out and sign-in, or a later visit cannot fire it again. */
  var OPEN_KEYS = ['inventory', 'sales', 'performance', 'pricecards', 'spiff', 'crew', 'displayshop', 'core-admin'];
  function validOpenKey(k) {
    return (typeof k === 'string' && OPEN_KEYS.indexOf(k) >= 0) ? k : null;
  }
  function readOpenParam() {
    var key = null;
    try {
      var params = new URLSearchParams(location.search);
      if (!params.has('open')) return null;
      key = validOpenKey(params.get('open'));
      params.delete('open');
      var q = params.toString();
      history.replaceState(history.state, '', location.pathname + (q ? '?' + q : '') + location.hash);
    } catch (e) {}
    return key;
  }
  var pendingOpen = readOpenParam();

  // Returns true when it is leaving for the requested app.
  function openRequestedApp(r) {
    var key = pendingOpen;
    pendingOpen = null;   // one shot, whatever happens next
    if (!key) return false;
    var app = ((r && r.apps) || []).filter(function (a) { return a && a.slug === key; })[0];
    if (!app) return false;   // they do not hold it: show the portal
    var url = app.url || (key === 'core-admin' ? CC_FALLBACK_URL : '');
    if (!/^https:\/\//.test(String(url))) return false;
    handoffUrl(key, url).then(function (u) { location.replace(u); });
    return true;
  }

  /* A tile click. The new tab is opened INSIDE the click (a tab opened after an await is a popup, and
     browsers block those), shows a holding line while the code is fetched, then is sent on. Modified
     clicks (new window, background tab, middle button) keep the plain link: no code is minted for a tab
     nobody may look at within the minute. */
  function onTileClick(ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('a.pt-tile[data-slug]') : null;
    if (!el) return;
    if (ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault();
    var url = el.getAttribute('href'), slug = el.getAttribute('data-slug'), name = el.getAttribute('data-name') || 'the app';
    var w = null;
    try { w = window.open('', '_blank'); } catch (e) { w = null; }
    if (w) {
      try {
        // The joint burns in the new tab while the code is fetched (CSS only: the tab runs none of our
        // scripts). Plain text if the loader file did not load.
        if (window.GXJointLoader) {
          w.document.open();
          w.document.write(GXJointLoader.tabHtml('Opening ' + name + '…'));
          w.document.close();
        } else {
          w.document.title = 'Opening ' + name + '…';
          w.document.body.style.cssText = 'font:16px system-ui,sans-serif;background:#0b1410;color:#e6f2ea;display:flex;align-items:center;justify-content:center;height:100vh;margin:0';
          w.document.body.textContent = 'Opening ' + name + '…';
        }
      } catch (e) {}
    }
    handoffUrl(slug, url).then(function (u) {
      if (w && !w.closed) { try { w.opener = null; } catch (e) {} w.location.replace(u); }
      else location.href = u;   // popup blocked: open it here instead of not at all
    });
  }

  function renderApps(r) {
    var host = document.getElementById('ptApps'); if (!host) return;
    var apps = (r && r.apps) || [];
    if (!apps.length) { host.innerHTML = '<div class="pt-note">No apps are set up for you yet. Ask Sky to add you.</div>'; return; }
    if (!host.__gxHandoff) { host.addEventListener('click', onTileClick); host.__gxHandoff = true; }
    host.innerHTML = '<div class="pt-grid">' + apps.map(function (a) {
      var url = a.url || (a.slug === 'core-admin' ? CC_FALLBACK_URL : '');
      var tag = url ? 'a' : 'div';
      var href = url ? ' href="' + esc(url) + '" target="_blank" rel="noopener" data-slug="' + esc(a.slug) + '" data-name="' + esc(a.name) + '"' : '';
      return '<' + tag + ' class="gx-card pt-tile"' + href + '>' +
        '<span class="pt-ic" style="background:' + esc(a.color || '#4ade80') + '">' + esc(String(a.name || '?').charAt(0)) + '</span>' +
        '<span><b>' + esc(a.name) + '</b><small>' + esc(a.tagline || '') + '</small></span></' + tag + '>';
    }).join('') + '</div>';
  }

  function renderStatus(r) {
    var host = document.getElementById('ptStatus'); if (!host) return;
    var items = (r && r.items) || [];
    if (!items.length) { host.innerHTML = '<div class="pt-note">Status is unavailable right now.</div>'; return; }
    host.innerHTML = items.map(function (i) {
      var st = (i.status === 'green' || i.status === 'yellow' || i.status === 'red') ? i.status : 'yellow';
      return '<div class="gx-card pt-light" title="' + esc(i.label) + ': ' + esc(i.text) + '">' +
        '<span class="pt-dot ' + st + '"></span><span><b>' + esc(i.label) + '</b><small>' + esc(i.text) + '</small></span></div>';
    }).join('');
  }

  function loadStatus(sess) {
    return GX.jsonp('portal_status', { token: sess.token }).then(function (r) {
      if (refused(r)) { signOut(); return; }
      renderStatus(r);
    }).catch(function () {
      // Core unreachable: say so, never leave the last (possibly green) answer on screen.
      renderStatus({ items: [{ label: 'GX Core', status: 'yellow', text: "Can't reach it right now" }] });
    });
  }

  function start() {
    var sess = getSession();
    if (!sess) { hideLoader(false); renderGate(''); return; }
    showLoader();
    renderShell(sess);
    GX.jsonp('my_apps', { token: sess.token }).then(function (r) {
      if (refused(r)) { signOut(); return; }
      if (openRequestedApp(r)) return;    // back to the app that sent them here (?open=): keep the joint lit
      if (goToCommandCenter(r)) return;   // leaving for Command Center: keep the joint lit until the page goes
      renderApps(r);
      hideLoader(true);
    }).catch(function () {
      var host = document.getElementById('ptApps');
      if (host) host.innerHTML = '<div class="pt-note">Could not load your apps. Pull down to retry.</div>';
      hideLoader(true);
    });
    loadStatus(sess);
    loadItems(sess);
    if (timer) clearInterval(timer);
    timer = setInterval(function () { if (!document.hidden) loadStatus(sess); }, STATUS_EVERY_MS);
  }

  start();
})();
