#!/usr/bin/env node
/* Scheduled emails + Shared with you — portal side.   RUN: node tests/portal_items_render_test.js
 *
 * What can go wrong HERE:
 *   - "couldn't read the mail log" is drawn as "you're on no emails";
 *   - a non-https URL in the data becomes a clickable link (javascript:, http:);
 *   - a title or note from the data is drawn as HTML instead of text;
 *   - a failed or refused call leaves "Loading…" on screen forever, or a refused session stays signed in.
 * Runs the real functions out of portal.js against a stub document. */
'use strict';
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const ok = (c, l) => { c ? (pass++, console.log('  PASS  ' + l)) : (fail++, console.log('  FAIL  ' + l)); };
const js = fs.readFileSync(path.join(__dirname, '..', 'portal.js'), 'utf8');

function pick(name) {
  const i = js.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('missing ' + name);
  let d = 0, j = js.indexOf('{', i);
  for (; j < js.length; j++) { if (js[j] === '{') d++; else if (js[j] === '}' && --d === 0) break; }
  return js.slice(i, j + 1);
}

function load(answer, opts) {
  const hosts = { ptEmails: { innerHTML: 'Loading…' }, ptShared: { innerHTML: 'Loading…' } };
  const state = { signedOut: false };
  const document = { getElementById: id => hosts[id] || null };
  const GX = { jsonp: () => (opts && opts.reject) ? Promise.reject(new Error('net')) : Promise.resolve(answer) };
  const signOut = () => { state.signedOut = true; };
  const src = [pick('esc'), pick('refused'), pick('shortDay'), pick('rowHtml'), pick('renderEmails'),
               pick('renderShared'), pick('renderItemsError'), pick('loadItems'),
               'return { loadItems: loadItems };'].join('\n');
  const api = new Function('document', 'GX', 'signOut', src)(document, GX, signOut);
  return { run: () => api.loadItems({ token: 't' }).then(() => ({ hosts, state })) };
}

(async () => {
  console.log('\n1. the lists draw, links only for https');
  {
    const { hosts } = await load({ ok: true, mail_days: 30,
      emails: [{ title: 'Daily recap', schedule: 'Daily', last_sent: '2026-12-09T15:00:00Z', sends: 9, url: '' },
               { title: 'Bad link', schedule: '', last_sent: '', sends: 0, url: 'javascript:alert(1)' }],
      artifacts: [{ title: 'Ops <b>Board</b>', url: 'https://claude.ai/artifact/abc', notes: 'x', added: '2026-12-08' },
                  { title: 'Plain', url: 'http://claude.ai/artifact/def', notes: '', added: '' }] }).run();
    ok(/Daily recap/.test(hosts.ptEmails.innerHTML) && /Last sent Dec 9/.test(hosts.ptEmails.innerHTML), 'an email shows its last-sent day');
    ok(/9× in 30 days/.test(hosts.ptEmails.innerHTML), 'and how often it went out');
    ok(!/javascript:/.test(hosts.ptEmails.innerHTML), 'a javascript: URL is never a link');
    ok(/href="https:\/\/claude\.ai\/artifact\/abc"/.test(hosts.ptShared.innerHTML), 'an https artifact is a link');
    ok(!/href="http:\/\/claude/.test(hosts.ptShared.innerHTML), 'an http one is not');
    ok(/Ops &lt;b&gt;Board&lt;\/b&gt;/.test(hosts.ptShared.innerHTML), 'titles are text, not HTML');
    ok(/rel="noopener"/.test(hosts.ptShared.innerHTML), 'links open with noopener');
  }

  console.log('\n2. empty means empty, and "couldn\'t read" says so');
  {
    const e = await load({ ok: true, emails: [], artifacts: [] }).run();
    ok(/not on any scheduled emails/.test(e.hosts.ptEmails.innerHTML), 'truly empty → "not on any"');
    ok(/Nothing has been shared/.test(e.hosts.ptShared.innerHTML), 'no artifacts → plain note');
    const u = await load({ ok: true, emails: [], artifacts: [], mail_log: 'unavailable' }).run();
    ok(/Couldn't check the email log/.test(u.hosts.ptEmails.innerHTML) && !/not on any/.test(u.hosts.ptEmails.innerHTML), 'log unreadable → says so, never "not on any"');
    const n = await load({ ok: true, emails: [], artifacts: [], mail_log: 'no_email_on_file' }).run();
    ok(/No email address is on file/.test(n.hosts.ptEmails.innerHTML), 'no email on file → says so');
  }

  console.log('\n3. failures never leave "Loading…" up');
  {
    const r = await load({ ok: false, error: 'Unknown action' }).run();
    ok(/Couldn't load/.test(r.hosts.ptEmails.innerHTML) && /Couldn't load/.test(r.hosts.ptShared.innerHTML), 'a not-ok answer → both say couldn\'t load');
    const x = await load(null, { reject: true }).run();
    ok(/Couldn't load/.test(x.hosts.ptEmails.innerHTML), 'a network failure → same');
    const s = await load({ ok: false, code: 'session_expired' }).run();
    ok(s.state.signedOut, 'an expired session signs out');
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
