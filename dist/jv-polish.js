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

  const panelCollapsed = (panel, heading) => panel.offsetWidth < 180 || Boolean(heading && heading.closest('[inert]'));

  function drawTasks() {
    const heading = [...document.querySelectorAll('h2')].find((h) => /^your world$/i.test(h.textContent.trim()) && visible(h));
    const panel = heading && heading.closest('[data-tour="your-world"]');
    let card = document.getElementById('jv-todo');
    // A collapsed panel is a narrow rail (its content is inert): nothing of ours belongs there.
    if (!panel || tasks === null || panelCollapsed(panel, heading)) { if (card) card.remove(); return; }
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
    // parts (a loading skeleton, a faded layer) do not count. The headlines card (jv-home.js) sits
    // under this one, so it does not count either.
    const seen = (node) => (node.checkVisibility ? node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : visible(node));
    let lowest = 0;
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const host = n.parentElement;
      if (!host || card.contains(host) || host.closest('#jv-brief') || !n.nodeValue.trim() || !seen(host)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const box = range.getBoundingClientRect();
      if (box.height > 0 && box.bottom > lowest) lowest = box.bottom;
    }
    for (const node of panel.querySelectorAll('canvas, img, svg, button, [class*="rounded"]')) {
      if (card.contains(node) || node.closest('#jv-brief') || !seen(node)) continue;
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

  // ── D. Skills editor: version, permissions and requirements of the skill ─────────────────────
  // The app's editor has no fields for these, and its Save does not send them (the library then
  // keeps what the skill already has). This section shows them under the editor and saves them
  // with its own button, so the editor's Save stays exactly as it was.
  const PERMISSIONS = [
    ['read_files', 'Read files', 'Open and read your files.'],
    ['write_files', 'Change files', 'Create or change files on this PC.'],
    ['shell', 'Run commands', 'Run programs and commands on this PC.'],
    ['web', 'Internet', 'Search and open web pages.'],
    ['screen', 'Screen', 'See what is on your screen.'],
    ['memory', 'Memory', 'Use what Jarvis remembers about you.'],
    ['messages', 'Messages', 'Read or send your messages.'],
  ];
  const CONFIRM_PERMISSIONS = ['shell', 'write_files'];
  // Stored names (process.platform) ↔ the words the save takes.
  const PLATFORMS = [['win32', 'windows', 'Windows'], ['darwin', 'macos', 'macOS'], ['linux', 'linux', 'Linux']];
  const SEMVER = /^v?\d{1,9}(\.\d{1,9}){0,2}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

  /** '' (no version) or a version like 1.2.0 is fine. */
  const versionOk = (text) => { const t = String(text || '').trim(); return !t || SEMVER.test(t); };

  /** Load result (`skills-load-content`) → what the section shows. */
  function manifestFromLoad(res) {
    const meta = (res && res.metadata) || {};
    const pick = (key) => (res && res[key] !== undefined ? res[key] : meta[key]);
    const requires = pick('requires') || {};
    const version = String(pick('version') || '');
    const permissions = (Array.isArray(pick('permissions')) ? pick('permissions') : []).filter((p) => PERMISSIONS.some(([id]) => id === p));
    return {
      version: version === '0.0.0' ? '' : version,
      permissions,
      platforms: (Array.isArray(requires.platforms) ? requires.platforms : []).filter((p) => PLATFORMS.some(([id]) => id === p)),
      app: String(requires.app || ''),
      problems: Array.isArray(res && res.problems) ? res.problems.map(String) : [],
      warnings: Array.isArray(res && res.warnings) ? res.warnings.map(String) : [],
    };
  }

  const needsConfirmation = (permissions) => (permissions || []).some((p) => CONFIRM_PERMISSIONS.includes(p));

  /** Check the form; returns an error text or ''. */
  function checkManifestForm(form) {
    if (!versionOk(form.version)) return 'The version must look like 1.2.0.';
    if (!versionOk(String(form.app || '').replace(/^>=\s*/, ''))) return 'The minimum Jarvis version must look like 1.2.0.';
    return '';
  }

  /**
   * The full `skills-save` call: the skill's stored text (from a fresh load, so nothing the editor has
   * not saved yet is written) plus the manifest fields from the form.
   */
  function buildManifestSave(name, loaded, form) {
    const meta = (loaded && loaded.metadata) || {};
    return {
      name,
      originalName: name,
      description: String(meta.description || ''),
      whenToUse: String(meta.whenToUse || ''),
      content: String((loaded && loaded.content) || ''),
      version: String(form.version || '').trim(),
      permissions: PERMISSIONS.map(([id]) => id).filter((id) => (form.permissions || []).includes(id)),
      requires: {
        app: String(form.app || '').trim().replace(/^>=\s*/, ''),
        platforms: PLATFORMS.filter(([id]) => (form.platforms || []).includes(id)).map(([, word]) => word),
      },
    };
  }

  const sameForm = (a, b) => JSON.stringify([a.version.trim(), [...a.permissions].sort(), [...a.platforms].sort(), a.app.trim()])
    === JSON.stringify([b.version.trim(), [...b.permissions].sort(), [...b.platforms].sort(), b.app.trim()]);

  /** The open Skills editor, found by its labels (not by class names), or null. */
  function findSkillEditor() {
    for (const dialog of document.querySelectorAll('[role="dialog"]')) {
      if (!visible(dialog)) continue;
      const labels = [...dialog.querySelectorAll('label')];
      const nameLabel = labels.find((l) => /^skill name/i.test(l.textContent.trim()));
      const bodyLabel = labels.find((l) => /^instructions/i.test(l.textContent.trim()));
      if (!nameLabel || !bodyLabel) continue;
      const nameInput = nameLabel.parentElement && nameLabel.parentElement.querySelector('input');
      let form = nameLabel.parentElement;
      while (form && !form.contains(bodyLabel)) form = form.parentElement;
      if (!nameInput || !form || !form.parentElement || !dialog.contains(form.parentElement) || form.parentElement === dialog) continue;
      // A new skill starts with a short "A skill is something you teach Jarvis once" note; an open one has none.
      const intro = form.firstElementChild;
      const isNew = Boolean(intro && intro.tagName === 'P' && /teach jarvis once/i.test(intro.textContent));
      return { dialog, form, host: form.parentElement, nameInput, isNew };
    }
    return null;
  }

  function drawSkillPerms() {
    const editor = findSkillEditor();
    let box = document.getElementById('jv-skill-perms');
    if (!editor) { if (box) box.remove(); return; }
    const name = editor.isNew ? '' : String(editor.nameInput.value || '').trim();
    if (box && (box.parentElement !== editor.host || box.dataset.isNew !== String(editor.isNew))) { box.remove(); box = null; }
    if (box) return;
    box = el('section', { id: 'jv-skill-perms' });
    box.dataset.isNew = String(editor.isNew);
    editor.host.append(box);
    if (editor.isNew) {
      box.append(el('h4', { textContent: 'Permissions' }),
        el('p', { className: 'jv-sp-note', textContent: 'Save the skill first. Then open it again to set its version and what it may do.' }));
      return;
    }
    buildSkillPerms(box, name);
  }

  function buildSkillPerms(box, name) {
    box.dataset.skill = name;
    let saved = null; // the form as stored
    const status = el('p', { className: 'jv-sp-status' });
    const say = (text, tone = '') => { status.textContent = text; status.className = `jv-sp-status ${tone}`; };
    const badge = el('span', { className: 'jv-sp-badge', textContent: 'Needs confirmation', title: 'It can run commands or change files. Jarvis asks you before it does.' });
    const version = el('input', { type: 'text', placeholder: '1.0.0', maxLength: 40, spellcheck: false });
    const app = el('input', { type: 'text', placeholder: 'any', maxLength: 40, spellcheck: false });
    const checks = PERMISSIONS.map(([id, title, text]) => {
      const input = el('input', { type: 'checkbox', value: id });
      return { id, input, row: el('label', { className: 'jv-sp-perm' }, [input, el('span', {}, [el('b', { textContent: title }), el('small', { textContent: text })])]) };
    });
    const chips = PLATFORMS.map(([id, , label]) => el('button', { type: 'button', className: 'jv-sp-chip', textContent: label, value: id }));
    const notes = el('div', { className: 'jv-sp-notes' });
    const save = el('button', { type: 'button', className: 'jv-sp-save', textContent: 'Save permissions' });

    const current = () => ({
      version: version.value,
      app: app.value,
      permissions: checks.filter((c) => c.input.checked).map((c) => c.id),
      platforms: chips.filter((c) => c.classList.contains('on')).map((c) => c.value),
    });
    const update = () => {
      const now = current();
      badge.hidden = !needsConfirmation(now.permissions);
      const changed = saved && !sameForm(now, saved);
      save.disabled = !saved || !changed;
      if (changed) say('Not saved yet. The Save button at the bottom does not save these.', 'dirty');
      else if (status.classList.contains('dirty')) say('');
    };
    const fill = (manifest) => {
      saved = { version: manifest.version, app: manifest.app, permissions: manifest.permissions, platforms: manifest.platforms };
      version.value = manifest.version;
      app.value = manifest.app;
      for (const c of checks) c.input.checked = manifest.permissions.includes(c.id);
      for (const c of chips) c.classList.toggle('on', manifest.platforms.includes(c.value));
      const lines = [
        ...manifest.problems.map((t) => el('p', { className: 'problem', textContent: t })),
        ...manifest.warnings.map((t) => el('p', { className: 'warning', textContent: t })),
      ];
      notes.replaceChildren(...lines);
      notes.hidden = !lines.length;
      update();
    };
    const load = async () => {
      const res = await invoke('skills-load-content', { name });
      if (!res || res.error || !res.success) throw new Error((res && res.error) || 'Could not read the skill.');
      return res;
    };

    for (const c of checks) c.input.addEventListener('change', update);
    for (const c of chips) c.addEventListener('click', () => { c.classList.toggle('on'); update(); });
    version.addEventListener('input', update);
    app.addEventListener('input', update);
    save.addEventListener('click', async () => {
      const form = current();
      const bad = checkManifestForm(form);
      if (bad) { say(bad, 'error'); return; }
      save.disabled = true;
      say('Saving…');
      try {
        // Fresh copy of the stored skill, so its description and steps are written back unchanged.
        const loaded = await load();
        const res = await invoke('skills-save', buildManifestSave(name, loaded, form));
        if (!res || !res.success) { say((res && res.error) || 'Could not save.', res && res.cancelled ? 'dirty' : 'error'); update(); return; }
        fill(manifestFromLoad(await load()));
        say('Saved.', 'ok');
      } catch (err) {
        say(`Could not save: ${err.message || err}`, 'error');
        update();
      }
    });

    box.append(
      el('div', { className: 'jv-sp-head' }, [el('h4', { textContent: 'Permissions' }), badge]),
      el('p', { className: 'jv-sp-note', textContent: 'What this skill may do. Jarvis asks you before a skill runs commands or changes files.' }),
      el('div', { className: 'jv-sp-perms' }, checks.map((c) => c.row)),
      el('div', { className: 'jv-sp-row' }, [
        el('label', { className: 'jv-sp-field' }, [el('span', { textContent: 'Version' }), version]),
        el('label', { className: 'jv-sp-field' }, [el('span', { textContent: 'Needs Jarvis' }), app]),
        el('div', { className: 'jv-sp-field' }, [el('span', { textContent: 'Works on (none = all)' }), el('div', { className: 'jv-sp-chips' }, chips)]),
      ]),
      notes,
      el('div', { className: 'jv-sp-foot' }, [status, save]),
    );
    notes.hidden = true;
    save.disabled = true;
    badge.hidden = true;
    say('Loading…');
    load().then((res) => { if (box.isConnected) { say(''); fill(manifestFromLoad(res)); } })
      .catch((err) => { if (box.isConnected) say(err.message || 'Could not read the skill.', 'error'); });
  }

  // ── keep it all in place while the app redraws itself ─────────────────────────────────────────
  let queued = 0;
  const refresh = () => {
    queued = 0;
    try { drawIdeas(); drawTasks(); drawState(); } catch { /* never break the page */ }
    try { drawSkillPerms(); } catch { /* never break the page */ }
  };
  const queue = () => { if (!queued) queued = setTimeout(refresh, 250); };

  function start() {
    if (!api()?.invoke) return;
    new MutationObserver((records) => {
      // Our own nodes changing must not start another round.
      if (records.every((r) => { const t = r.target.nodeType === 1 ? r.target : r.target.parentElement; return t && t.closest && t.closest('#jv-ideas, #jv-todo, #jv-skill-perms, #jv-brief, #jv-recent, #jv-bg, .jv-node-sub, #jv-av-fx, #jv-links-fx, #jv-globe-fx'); })) return;
      queue();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', queue);
    // Panels open and close without a window resize: watch their size too.
    if (typeof ResizeObserver === 'function') {
      const sizes = new ResizeObserver(queue);
      const watch = () => { for (const p of document.querySelectorAll('[data-tour="your-world"], [data-tour="right-panel"]')) if (!p.dataset.jvSized) { p.dataset.jvSized = '1'; sizes.observe(p); } };
      watch();
      setInterval(watch, 3000);
    }
    const tick = () => { loadTasks(); };
    setTimeout(tick, 2500);
    setInterval(tick, 30000);
    queue();
  }
  // Under Node (tests) there is no page: only hand out the pure helpers.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { versionOk, manifestFromLoad, needsConfirmation, checkManifestForm, buildManifestSave, sameForm, PERMISSIONS, PLATFORMS };
  }
  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
