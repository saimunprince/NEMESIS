/*
 * Jarvis Chrome control: the code that runs INSIDE a tab the user handed to Jarvis.
 *
 * Injected by bridge.js with chrome.scripting into the extension's ISOLATED world: the page's own
 * scripts cannot see these functions or the element list (window.__jarvisRefs lives in this world only).
 * Nothing here evaluates page strings. Same result shapes as electron/services/web-agent.js, so the
 * main process checks them with the same rules (web-safety.js, classifyField).
 *
 * Never types into password / payment / one-time-code fields: refused here AND in Jarvis.
 */
(function install(root) {
  'use strict';
  if (root.__jarvisPage && root.__jarvisPage.v === 1) return;

  const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

  // Same rules as web-agent.js classifyField (kept in step by hand: this file cannot import it).
  function classify(f) {
    const lower = (v) => String(v == null ? '' : v).toLowerCase();
    const type = lower(f && f.type);
    const auto = lower(f && f.autocomplete);
    const words = [f && f.name, f && f.id, f && f.label, f && f.placeholder].map(lower).join(' ');
    if (type === 'password') return 'password';
    if (/\b(current-password|new-password)\b/.test(auto)) return 'password';
    if (/\bcc-[a-z-]+/.test(auto) || /\btransaction-(amount|currency)\b/.test(auto)) return 'payment';
    if (/\bone-time-code\b/.test(auto)) return 'code';
    if (/pass(word|wd|code|phrase)|\bpwd\b/.test(words)) return 'password';
    if (/card.?(number|no\b|num)|\bcc.?(num|number|cvc|cvv|exp)|\bcvc\b|\bcvv2?\b|\bcsc\b|security.?code|expir(y|ation)|\biban\b|routing.?number|sort.?code|account.?number|\bpin\b(?!.?code)/.test(words)) return 'payment';
    if (/\botp\b|one.?time.?(code|password)|verification.?code|2fa|two.?factor/.test(words)) return 'code';
    return '';
  }

  const visible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const st = getComputedStyle(el);
      return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
    } catch (e) { return true; }
  };

  const labelOf = (el) => {
    let t = el.getAttribute('aria-label') || '';
    if (!t && el.id) {
      try { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) t = l.innerText || l.textContent; } catch (e) { /* ignore */ }
    }
    if (!t && el.closest('label')) { const l = el.closest('label'); t = l.innerText || l.textContent; }
    if (!t && (el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'button')) t = el.innerText || el.textContent;
    if (!t && el.tagName === 'INPUT' && /^(submit|button|reset|image)$/i.test(el.getAttribute('type') || '')) t = el.value || el.getAttribute('alt') || '';
    if (!t) t = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '';
    return clean(t, 120);
  };

  const kindOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || el.getAttribute('role') === 'button' || /^(submit|button|reset|image)$/.test(type)) return 'button';
    if (tag === 'select') return 'select';
    if (tag === 'input' && /^(checkbox|radio)$/.test(type)) return type;
    return 'field';
  };

  const fieldOf = (el) => ({
    tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', autocomplete: el.getAttribute('autocomplete') || '',
    name: el.getAttribute('name') || '', id: el.id || '', label: labelOf(el), placeholder: el.getAttribute('placeholder') || '',
  });

  const isBanner = (el) => Boolean(el && el.closest && el.closest(BANNER_TAG));

  function snapshot(opts) {
    const o = opts || {};
    const refs = [];
    const links = [];
    const controls = [];
    for (const a of document.querySelectorAll('a[href]')) {
      if (links.length >= (o.maxLinks || 60)) break;
      if (!/^https?:/i.test(a.href) || isBanner(a) || !visible(a)) continue;
      const text = clean(a.innerText || a.textContent || a.getAttribute('aria-label') || a.title, 120);
      if (!text) continue;
      refs.push(a);
      links.push({ index: refs.length - 1, text, href: String(a.href).slice(0, 500) });
    }
    const sel = 'input:not([type=hidden]), textarea, select, button, [role=button], [contenteditable=""], [contenteditable=true]';
    for (const el of document.querySelectorAll(sel)) {
      if (controls.length >= (o.maxControls || 60)) break;
      if (isBanner(el) || !visible(el) || el.disabled) continue;
      const kind = kindOf(el);
      const f = fieldOf(el);
      const sensitive = kind === 'field' || kind === 'select' ? classify(f) : '';
      refs.push(el);
      const item = { index: refs.length - 1, kind, label: f.label };
      if (kind === 'field') item.type = clean(f.type || f.tag, 20);
      if (sensitive) item.blocked = sensitive;
      if (kind === 'checkbox' || kind === 'radio') item.checked = Boolean(el.checked);
      if (kind === 'select') item.options = Array.from(el.options || []).slice(0, 15).map((op) => clean(op.text, 60));
      controls.push(item);
    }
    root.__jarvisRefs = refs;
    const body = document.body ? (document.body.innerText || document.body.textContent || '') : '';
    const max = o.maxText || 30000;
    return {
      ok: true,
      url: location.href,
      title: clean(document.title, 300),
      text: String(body).replace(/\n{3,}/g, '\n\n').slice(0, max),
      truncated: String(body).length > max,
      links,
      controls,
    };
  }

  const refAt = (index) => {
    const el = (root.__jarvisRefs || [])[index];
    return el && el.isConnected ? el : null;
  };
  const gone = { ok: false, code: 'stale_index', message: 'That element is gone. Read the page again.' };

  /** What a click / typing / Enter would act on: label, kind, text around it, its form, the field's attributes, every other element's label. */
  function inspect(opts) {
    const o = opts || {};
    const refs = root.__jarvisRefs || [];
    const el = o.focused ? document.activeElement : refAt(o.index);
    if (o.focused && (!el || el === document.body || el === document.documentElement)) return { ok: true, none: true, url: location.href };
    if (!el) return { ...gone, url: location.href };
    const label = labelOf(el);
    let context = '';
    let up = el.parentElement;
    for (let i = 0; up && i < 6; i += 1, up = up.parentElement) {
      const text = clean(up.innerText || up.textContent, 400);
      if (text.length > label.length + 10) { context = text.slice(0, 240); break; }
    }
    const tag = el.tagName.toLowerCase();
    const f = fieldOf(el);
    const editable = tag === 'textarea' || tag === 'select' || el.isContentEditable
      || (tag === 'input' && !/^(submit|button|reset|image|checkbox|radio|file|hidden|range|color)$/i.test(f.type));
    const out = {
      ok: true, url: location.href, index: o.focused ? -1 : o.index, label, kind: kindOf(el), context,
      name: f.name, id: f.id, editable, field: f, sensitive: editable ? classify(f) : '',
    };
    const form = el.form || el.closest('form');
    if (form && (o.focused || !label)) {
      const subs = form.querySelectorAll('button:not([type]), button[type=submit], input[type=submit], input[type=image]');
      out.formLabels = Array.from(subs).slice(0, 5).map(labelOf).filter(Boolean);
      out.formName = clean(form.getAttribute('aria-label') || form.getAttribute('name') || form.id || '', 80);
      out.formAction = clean(form.getAttribute('action') ? form.action : '', 300);
    }
    out.others = refs.slice(0, 300).map((r, i) => (i === o.index || !r || !r.isConnected ? null
      : { index: i, label: labelOf(r), kind: kindOf(r), visible: visible(r), enabled: !r.disabled })).filter(Boolean);
    return out;
  }

  function click(opts) {
    const el = refAt(opts && opts.index);
    if (!el) return { ...gone, url: location.href };
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
    try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    el.click();
    return { ok: true, url: location.href };
  }

  function setNativeValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function type(opts) {
    const o = opts || {};
    const el = refAt(o.index);
    if (!el) return { ...gone, url: location.href };
    const f = fieldOf(el);
    const tag = f.tag;
    if (classify(f)) return { ok: false, code: 'sensitive_field', message: 'Jarvis never types into password, payment or code fields.', url: location.href };
    const text = String(o.text == null ? '' : o.text);
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
    if (tag === 'select') {
      const want = text.toLowerCase().trim();
      const opt = Array.from(el.options).find((x) => x.text.toLowerCase().trim() === want || x.value.toLowerCase() === want)
        || Array.from(el.options).find((x) => x.text.toLowerCase().includes(want));
      if (!opt) return { ok: false, code: 'no_option', message: 'No option with that text.', url: location.href };
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, typed: text.length, url: location.href };
    }
    const editable = tag === 'textarea' || el.isContentEditable
      || (tag === 'input' && !/^(submit|button|reset|image|checkbox|radio|file|hidden|range|color)$/i.test(f.type));
    if (!editable) return { ok: false, code: 'not_editable', message: 'That element is not a text field.', url: location.href };
    el.focus();
    let done = false;
    try {
      if (typeof el.select === 'function') el.select();
      else { const range = document.createRange(); range.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
      done = document.execCommand && document.execCommand('insertText', false, text) === true;
    } catch (e) { done = false; }
    const now = el.isContentEditable ? el.textContent : el.value;
    if (!done || now !== text) {
      if (el.isContentEditable) { el.textContent = text; el.dispatchEvent(new Event('input', { bubbles: true })); }
      else setNativeValue(el, text);
    }
    return { ok: true, typed: text.length, url: location.href };
  }

  function press(opts) {
    const key = opts && opts.key;
    const el = document.activeElement && document.activeElement !== document.documentElement ? document.activeElement : document.body;
    const fire = (t) => el.dispatchEvent(new KeyboardEvent(t, { key, code: key, bubbles: true, cancelable: true }));
    const go = fire('keydown');
    if (key === 'Enter') {
      fire('keypress');
      fire('keyup');
      if (go) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'button' || tag === 'a' || el.getAttribute('role') === 'button') el.click();
        else if (tag === 'input' && el.form) {
          if (typeof el.form.requestSubmit === 'function') el.form.requestSubmit(); else el.form.submit();
        }
      }
    } else {
      fire('keyup');
      if (key === 'Tab' && go) {
        const all = Array.from(document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [tabindex]'))
          .filter((x) => !x.disabled && x.tabIndex >= 0 && !isBanner(x));
        const i = all.indexOf(el);
        const next = all[(i + 1) % Math.max(1, all.length)];
        if (next) next.focus();
      }
    }
    return { ok: true, url: location.href };
  }

  function scroll(opts) {
    const dir = opts && opts.direction;
    const h = Math.round(innerHeight * 0.8);
    if (dir === 'top') scrollTo(0, 0);
    else if (dir === 'bottom') scrollTo(0, document.documentElement.scrollHeight);
    else scrollBy(0, dir === 'up' ? -h : h);
    return { ok: true, url: location.href, y: Math.round(scrollY), max: Math.max(0, document.documentElement.scrollHeight - innerHeight) };
  }

  // ── The visible marker inside the tab ──
  const BANNER_TAG = 'jarvis-control-banner';
  let bannerHost = null;

  /** opts: { on, site, stopLabel, text } — a bar at the top of the page while Jarvis uses this tab, with Stop. */
  function banner(opts) {
    const o = opts || {};
    if (!o.on) {
      if (bannerHost) { bannerHost.remove(); bannerHost = null; }
      for (const old of document.querySelectorAll(BANNER_TAG)) old.remove();
      return { ok: true, url: location.href };
    }
    if (bannerHost && bannerHost.isConnected) return { ok: true, url: location.href };
    const host = document.createElement(BANNER_TAG);
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;right:0;z-index:2147483647;display:block;pointer-events:none';
    const shadow = host.attachShadow({ mode: 'closed' });
    const bar = document.createElement('div');
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'pointer-events:auto;display:flex;align-items:center;gap:12px;justify-content:center;padding:6px 12px;'
      + 'background:#7c2d12;color:#fff;font:600 13px/1.3 system-ui,Segoe UI,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35)';
    const text = document.createElement('span');
    text.textContent = clean(o.text, 200) || `Jarvis is controlling this tab (${clean(o.site, 80)}). It asks you before anything is sent, bought or deleted.`;
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.textContent = clean(o.stopLabel, 30) || 'Stop';
    stop.style.cssText = 'cursor:pointer;border:1px solid #fff;background:#fff;color:#7c2d12;border-radius:6px;padding:3px 12px;font:700 13px system-ui,Segoe UI,sans-serif';
    stop.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!e.isTrusted) return; // only the user's own click, never one the page fakes
      try { chrome.runtime.sendMessage({ type: 'stop-from-page' }); } catch (err) { /* extension reloaded */ }
      banner({ on: false });
    });
    bar.append(text, stop);
    shadow.append(bar);
    (document.body || document.documentElement).append(host);
    bannerHost = host;
    return { ok: true, url: location.href };
  }

  root.__jarvisPage = { v: 1, snapshot, inspect, click, type, press, scroll, banner, classify };
}(typeof globalThis !== 'undefined' ? globalThis : window));
