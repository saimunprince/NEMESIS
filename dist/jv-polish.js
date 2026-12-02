// Jarvis UI polish (2): small additions drawn next to the app's own screen, outside its bundle.
//   A. Chat, when empty: a few things to say, one tap sends them.
//   B. Your World: open to-dos at the bottom of the panel, when the panel has room.
//   C. The avatar's frame glows by state: listening (cyan), thinking (amber), speaking (white).
// Everything here is optional: any failure leaves the app exactly as it was. Remove the <script> in
// index.html to switch it off.
(() => {
  'use strict';
  const api = () => window.electronAPI;
  const invoke = (channel, ...args) => { try { return api().invoke(channel, ...args); } catch (err) { return Promise.reject(err); } };
  const el = (tag, props = {}, kids = []) => { const node = document.createElement(tag); Object.assign(node, props); node.append(...kids); return node; };
  const visible = (node) => Boolean(node && node.getClientRects().length);

  // ── A. things to say ───────────────────────────────────────────────────────────────────────────
  const IDEAS = ['What can you do?', 'Plan my day with me', 'Add a to-do for today', 'Remember something about me'];

  function sendToChat(text) {
    const panel = document.querySelector('[data-tour="right-panel"]');
    const box = panel && [...panel.querySelectorAll('textarea, input[type="text"], input:not([type])')].find(visible);
    if (!box) return;
    const proto = box.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
    setTimeout(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })), 60);
  }

  function drawIdeas() {
    const panel = document.querySelector('[data-tour="right-panel"]');
    const title = panel && [...panel.querySelectorAll('h3')].find((h) => /^system ready$/i.test(h.textContent.trim()) && visible(h));
    const old = document.getElementById('jv-ideas');
    if (!title) { if (old) old.remove(); return; }
    const host = title.parentElement;
    if (old && old.parentElement === host) return;
    if (old) old.remove();
    host.append(el('div', { id: 'jv-ideas' }, IDEAS.map((text) => el('button', { type: 'button', textContent: text, onclick: () => sendToChat(text) }))));
  }

  // ── B. to-dos in Your World ────────────────────────────────────────────────────────────────────
  let tasks = null;        // null = not loaded yet
  let tasksAt = 0;

  async function loadTasks() {
    if (Date.now() - tasksAt < 20000) return;
    tasksAt = Date.now();
    try {
      const [config, auth] = await Promise.all([invoke('jarvis-cloud-supabase-config'), invoke('jarvis-cloud-token')]);
      if (!config?.url || !auth?.token) return;
      const res = await fetch(`${config.url}/rest/v1/tasks?select=*&order=created_at.desc&limit=60`, { headers: { apikey: config.anonKey, Authorization: `Bearer ${auth.token}` } });
      if (!res.ok) return;
      const rows = await res.json();
      tasks = (Array.isArray(rows) ? rows : []).filter((t) => t && t.title && t.status !== 'done' && !t.completed_at && !t.deleted_at).slice(0, 4);
      drawTasks();
    } catch { /* offline: keep what is shown */ }
  }

  const dueText = (task) => {
    if (!task.due_at) return '';
    const due = new Date(task.due_at);
    if (Number.isNaN(due.getTime())) return '';
    const days = Math.round((new Date(due.getFullYear(), due.getMonth(), due.getDate()) - new Date(new Date().setHours(0, 0, 0, 0))) / 86400000);
    return days < 0 ? 'Late' : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : due.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  };

  function drawTasks() {
    const heading = [...document.querySelectorAll('h2')].find((h) => /^your world$/i.test(h.textContent.trim()) && visible(h));
    const panel = heading && heading.closest('[data-tour="your-world"]');
    let card = document.getElementById('jv-todo');
    if (!panel || tasks === null) { if (card) card.remove(); return; }
    if (!card || card.parentElement !== panel) {
      if (card) card.remove();
      card = el('div', { id: 'jv-todo' });
      if (getComputedStyle(panel).position === 'static') panel.style.position = 'relative';
      panel.append(card);
    }
    const signature = JSON.stringify(tasks.map((t) => [t.id, t.title, t.due_at]));
    if (card.dataset.sig !== signature) {
      card.dataset.sig = signature;
      card.replaceChildren(
        el('h4', { textContent: 'To-do' }),
        ...(tasks.length
          ? tasks.map((t) => { const due = dueText(t); return el('p', {}, [el('i'), el('span', { textContent: t.title }), ...(due ? [el('small', { textContent: due, className: due === 'Late' ? 'late' : '' })] : [])]); })
          : [el('p', { className: 'none', textContent: 'Nothing to do. Tell Jarvis to add one.' })]),
      );
    }
    // Right under the panel's own content, and only when it fits there.
    card.style.visibility = 'hidden';
    card.style.display = '';
    const frame = panel.getBoundingClientRect();
    // The lowest thing a person can actually see: words, the globe, buttons. Hidden or see-through
    // parts (a loading skeleton, a faded layer) do not count.
    const seen = (node) => (node.checkVisibility ? node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : visible(node));
    let lowest = 0;
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const host = n.parentElement;
      if (!host || card.contains(host) || !n.nodeValue.trim() || !seen(host)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const box = range.getBoundingClientRect();
      if (box.height > 0 && box.bottom > lowest) lowest = box.bottom;
    }
    for (const node of panel.querySelectorAll('canvas, img, svg, button, [class*="rounded"]')) {
      if (card.contains(node) || !seen(node)) continue;
      const box = node.getBoundingClientRect();
      if (box.height > 0 && box.height < frame.height * 0.9 && box.bottom > lowest) lowest = box.bottom;
    }
    const scale = frame.width / (panel.offsetWidth || frame.width) || 1; // the app may be zoomed by a transform
    const top = (lowest - frame.top) / scale + 22;
    if (top + card.offsetHeight > panel.clientHeight - 14) card.style.display = 'none';
    else card.style.top = `${Math.round(top)}px`;
    card.style.visibility = '';
  }

  // ── C. the avatar's frame shows what Jarvis is doing ────────────────────────────────────────────
  // Read from the card's own status line ("… is listening / is thinking / is speaking").
  function drawState() {
    const card = [...document.querySelectorAll('[data-tour="voice-card"]')].find(visible);
    if (!card) return;
    const text = (card.innerText || '').toLowerCase();
    const state = /is speaking|speaking/.test(text) ? 'speaking'
      : /is thinking|thinking|working on|searching/.test(text) ? 'thinking'
      : /is listening|listening/.test(text) ? 'listening'
      : '';
    if ((card.getAttribute('data-jv-state') || '') !== state) {
      if (state) card.setAttribute('data-jv-state', state); else card.removeAttribute('data-jv-state');
    }
  }

  // ── keep it all in place while the app redraws itself ─────────────────────────────────────────
  let queued = 0;
  const refresh = () => {
    queued = 0;
    try { drawIdeas(); drawTasks(); drawState(); } catch { /* never break the page */ }
  };
  const queue = () => { if (!queued) queued = setTimeout(refresh, 250); };

  function start() {
    if (!api()?.invoke) return;
    new MutationObserver((records) => {
      // Our own nodes changing must not start another round.
      if (records.every((r) => { const t = r.target.nodeType === 1 ? r.target : r.target.parentElement; return t && t.closest && t.closest('#jv-ideas, #jv-todo'); })) return;
      queue();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', queue);
    const tick = () => { loadTasks(); };
    setTimeout(tick, 2500);
    setInterval(tick, 30000);
    queue();
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
