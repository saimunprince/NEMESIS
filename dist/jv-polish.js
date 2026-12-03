// Jarvis UI polish (2): small additions drawn next to the app's own screen, outside its bundle.
//   A. Chat, when empty: a few things to say, one tap sends them.
//   B. Your World: open to-dos at the bottom of the panel, when the panel has room.
//   C. The avatar's frame glows by state: listening (cyan), thinking (amber), speaking (white).
//   F. Jarvis's chat bubbles: tool calls written as text and raw block notices are taken out;
//      Bangla bubbles get more line height.
//   H. The rest of the app: profile menu fields wrap and our cards line up, local account names,
//      no repeated history previews, Bangla without letter spacing, a start button in an empty
//      Memory, full words on hover for cut-off text, when each chat message was said.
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

  // ── F. Jarvis's chat bubbles: no tool calls written as text, no raw error codes ─────────────────
  // A model sometimes writes a tool call into its reply ("<default_api:Read file_path=…/>") or a
  // stray speaking tag ("[for-me]"). The engine takes these out before speaking (gemini_relay.py,
  // pseudo_calls.py); this pass covers older chats and any other route. Google's raw block notice
  // becomes one short line in the reply's language.
  const NOTICE = {
    blocked: ['Sorry, Google blocked that reply. Could you say it a little differently?', 'দুঃখিত, Google এই উত্তরটা আটকে দিয়েছে। একটু অন্যভাবে বলবেন?'],
    badCall: ['Sorry, I could not start that step. Please ask once more.', 'দুঃখিত, কাজটা শুরু করতে পারলাম না। আরেকবার বলবেন?'],
  };
  const BLOCK_TAGS = 'tool_calls?|tool_code|tool_use|function_calls?|functioncall';
  const LEAK_TEST = new RegExp(`default_api|<\\s*\\/?\\s*(?:${BLOCK_TAGS})\\b|[\\[<]\\s*\\/?\\s*for[\\s_-]*me\\s*\\/?\\s*[\\]>]|Google's safety filter stopped this reply|Gemini could not form the next action`, 'i');
  const BENGALI = /[ঀ-৿]/;

  /** Index just past the ")" closing the "(" at `open` (quotes respected); -1 when it never closes. */
  function closeParen(s, open) {
    let depth = 0; let quote = '';
    for (let i = open; i < s.length; i++) {
      const c = s[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) { depth--; if (!depth) return i + 1; }
    }
    return -1;
  }

  /** A finished reply text without tool calls written as text; `bangla` picks the notice language. */
  function cleanReply(text, bangla) {
    const raw = String(text ?? '');
    if (!LEAK_TEST.test(raw)) return raw;
    const bn = bangla === undefined ? BENGALI.test(raw) : Boolean(bangla);
    let out = raw
      .replace(/```[^\n`]*\n?[\s\S]*?(?:```|$)/g, (m) => (/default_api/.test(m) || new RegExp(`^\`\`\`\\s*(?:${BLOCK_TAGS})\\b`, 'i').test(m) ? '' : m))
      .replace(new RegExp(`<\\s*(${BLOCK_TAGS})\\b[^>]*>[\\s\\S]*?(?:<\\s*\\/\\s*\\1\\s*>|$)`, 'gi'), '')
      .replace(new RegExp(`<\\s*\\/\\s*(?:${BLOCK_TAGS})\\s*>`, 'gi'), '');
    // default_api.NAME( … ) and print(default_api.NAME( … ))
    const py = /(print\s*\(\s*)?default_api\s*\.\s*[A-Za-z_]\w*\s*\(/;
    for (let m = py.exec(out), guard = 0; m && guard < 20; m = py.exec(out), guard++) {
      let end = closeParen(out, m.index + m[0].length - 1);
      if (end < 0) end = out.length;
      else if (m[1]) { const after = /^\s*\)/.exec(out.slice(end)); if (after) end += after[0].length; }
      out = out.slice(0, m.index) + out.slice(end);
    }
    out = out
      // A cut-off tag ends at its line: the notice below it stays.
      .replace(/<\s*\/?\s*default_api\b(?:"[^"]*"|'[^']*'|[^>"'\n])*(?:>|(?=\n)|$)/gi, '')
      .replace(/\s*\(Google's safety filter stopped this reply: [A-Z_]+\.?\)/g, () => ` ${NOTICE.blocked[bn ? 1 : 0]}`)
      .replace(/\s*\(Gemini could not form the next action\. Ask again to continue\.?\)/g, () => ` ${NOTICE.badCall[bn ? 1 : 0]}`)
      .replace(/[\[<]\s*\/?\s*for[\s_-]*me\s*\/?\s*[\]>]/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n');
    return /^\s/.test(raw) ? out : out.replace(/^\s+/, '');
  }

  /** One text node inside a Jarvis bubble. */
  function cleanBubbleText(node) {
    const value = node.nodeValue;
    if (!value || !LEAK_TEST.test(value)) return;
    const box = node.parentElement && node.parentElement.closest('.markdown-container');
    if (!box || !box.closest('.items-start')) return; // the user's own bubbles stay as typed
    const next = cleanReply(value, BENGALI.test(box.textContent));
    if (next === value) return;
    node.nodeValue = next;
    const para = node.parentElement;
    if (para !== box && !para.textContent.trim()) { para.dataset.jvEmpty = '1'; para.style.display = 'none'; }
  }

  function cleanBubbles(root) {
    if (!root) return;
    if (root.nodeType === 3) { cleanBubbleText(root); return; }
    if (root.nodeType !== 1 || !LEAK_TEST.test(root.textContent || '')) return;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const found = [];
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (LEAK_TEST.test(n.nodeValue)) found.push(n);
    found.forEach(cleanBubbleText);
  }

  function cleanRecords(records) {
    for (const r of records) {
      if (r.type === 'characterData') {
        cleanBubbleText(r.target);
        const para = r.target.parentElement;
        if (para && para.dataset.jvEmpty && para.textContent.trim()) { delete para.dataset.jvEmpty; para.style.display = ''; }
      } else {
        for (const n of r.addedNodes) cleanBubbles(n);
      }
    }
  }

  /** Bubbles written in Bangla get a little more line height (jv-polish.css .jv-bn). */
  function markBangla() {
    for (const box of document.querySelectorAll('[data-tour="right-panel"] .markdown-container')) {
      const bn = BENGALI.test(box.textContent || '');
      if (bn !== box.classList.contains('jv-bn')) box.classList.toggle('jv-bn', bn);
    }
  }

  // ── H. the rest of the app, made consistent ───────────────────────────────────────────────────
  //   H1. Profile menu: tagged so jv-polish.css can let its fields wrap and line our cards up.
  //   H2. "name@local" (an account that exists only on this PC) shows as the person's name.
  //   H3. Chat history: a preview line that only repeats the title is hidden.
  //   H4. Bangla in spaced-out HUD labels keeps normal letter spacing.
  //   H5. Memory, nothing kept yet: a button that starts telling Jarvis something to remember.
  //   H6. Cut-off text ("…") shows its full words on hover.

  /** "Explain how Wi-Fi works…" and "explain how wi-fi works" are the same line. */
  const lineKey = (text) => String(text || '').toLowerCase().replace(/[\s….]+$/u, '').replace(/\s+/g, ' ').trim();

  /** True when a chat's preview only repeats its title. */
  const samePreview = (title, preview) => Boolean(lineKey(title)) && lineKey(title) === lineKey(preview);

  /** The name to show for a local-only account: the profile name, else the part before "@local". */
  function localName(email, profileName) {
    const name = String(profileName || '').trim().replace(/\s+/g, ' ');
    if (name) return name.slice(0, 40);
    const m = /^([^\s@]+)@local$/i.exec(String(email || '').trim());
    return m ? m[1] : '';
  }

  /** "sanmu@local" → the name; anything else stays as it is. */
  const friendlyIdentity = (text, profileName) => {
    const raw = String(text ?? '');
    return /^\s*[^\s@]+@local\s*$/i.test(raw) ? localName(raw, profileName) || raw : raw;
  };

  let profileName = null; // null = not read yet
  async function loadProfileName() {
    if (profileName !== null) return;
    profileName = '';
    try {
      const p = await invoke('load-user-profile');
      profileName = String((p && (p.name || p.fullName)) || localStorage.getItem('jarvis_onboarding_name') || '').trim();
    } catch { /* the local part of the address is used */ }
    queue();
  }

  function setIdentity(node) {
    const raw = node.dataset.jvRaw || node.textContent;
    if (!/@local\s*$/i.test(raw)) return;
    const next = friendlyIdentity(raw, profileName);
    if (next === raw || node.textContent === next) return;
    node.dataset.jvRaw = raw.trim();
    node.title = `Account on this PC only (${raw.trim()}). Sign in under Jarvis account to sync.`;
    node.textContent = next;
  }

  function polishProfileMenu() {
    const label = [...document.querySelectorAll('label')].find((l) => /^full name$/i.test(l.textContent.trim()) && visible(l));
    const menu = label && label.closest('[class*="w-72"]');
    if (!menu) return;
    if (!menu.classList.contains('jv-pm')) menu.classList.add('jv-pm');
    for (const card of menu.querySelectorAll('div[style]')) {
      const head = card.firstElementChild;
      if (!card.classList.contains('jv-pm-card') && head && head.tagName === 'H4' && /border-radius/.test(card.getAttribute('style') || '')) card.classList.add('jv-pm-card');
    }
    for (const h of menu.querySelectorAll('h4')) if (!h.children.length) setIdentity(h);
  }

  function polishIdentity() {
    // Help window: "Sending as name@local".
    for (const span of document.querySelectorAll('[role="dialog"] span, .fixed span')) {
      if (span.children.length || !span.previousSibling || span.previousSibling.nodeType !== 3) continue;
      if (/^\s*sending as\s*$/i.test(span.previousSibling.nodeValue)) setIdentity(span);
    }
  }

  function polishHistory() {
    const panel = document.querySelector('[data-tour="right-panel"]');
    if (!panel) return;
    for (const h of panel.querySelectorAll('.custom-scrollbar h4')) {
      const p = h.nextElementSibling;
      if (!p || p.tagName !== 'P') continue;
      const dup = samePreview(h.textContent, p.textContent);
      if (dup !== p.classList.contains('jv-dup')) p.classList.toggle('jv-dup', dup);
    }
  }

  function flattenBangla() {
    for (const node of document.querySelectorAll('[class*="tracking-"], .uppercase, .font-mono, #jv-todo h4, #jv-brief h4, #jv-recent h4, #jv-act span, .jv-win-title')) {
      const bn = BENGALI.test(node.textContent || '');
      if (bn !== node.classList.contains('jv-bn-flat')) node.classList.toggle('jv-bn-flat', bn);
    }
  }

  /** Close the open window (its X), then put "Remember that " in the chat box, ready to finish. */
  function startRemember(dialog) {
    const close = [...dialog.querySelectorAll('button')].find((b) => b.querySelector('svg.lucide-x'));
    if (close) close.click();
    setTimeout(() => {
      const panel = document.querySelector('[data-tour="right-panel"]');
      const box = panel && [...panel.querySelectorAll('textarea, input[type="text"], input:not([type])')].find(visible);
      if (!box) return;
      const proto = box.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(box, 'Remember that ');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.focus();
      try { box.setSelectionRange(box.value.length, box.value.length); } catch { /* not a text field */ }
    }, 120);
  }

  function drawMemoryStart() {
    const old = document.getElementById('jv-mem-start');
    let host = null;
    for (const dialog of document.querySelectorAll('[role="dialog"]')) {
      if (!visible(dialog) || !/what jarvis knows about you/i.test(dialog.textContent || '')) continue;
      const empty = [...dialog.querySelectorAll('p, div, span')].find((n) => !n.children.length && /^nothing yet\. as you talk/i.test(n.textContent.trim()));
      if (empty) host = { dialog, empty };
    }
    if (!host) { if (old) old.remove(); return; }
    if (old && old.previousElementSibling === host.empty) return;
    if (old) old.remove();
    const button = el('button', { type: 'button', id: 'jv-mem-start', title: 'Opens the chat with "Remember that " typed in for you' }, [el('i'), 'Tell Jarvis something to remember']);
    button.addEventListener('click', () => startRemember(host.dialog));
    host.empty.after(button);
  }

  // Cut-off text: the full words as a tooltip, set on the first hover only.
  function titleOnHover(event) {
    let node = event.target;
    for (let i = 0; node && node.nodeType === 1 && i < 3; i++, node = node.parentElement) {
      if (node.title || node.dataset.jvTip) continue;
      const style = getComputedStyle(node);
      const clipped = (style.textOverflow === 'ellipsis' && node.scrollWidth > node.clientWidth + 1)
        || (style.webkitLineClamp && style.webkitLineClamp !== 'none' && node.scrollHeight > node.clientHeight + 1);
      if (!clipped) continue;
      node.dataset.jvTip = '1';
      const text = (node.innerText || '').trim().replace(/\s+/g, ' ');
      if (text) node.title = text.slice(0, 300);
      return;
    }
  }

  //   H7. Chat: each message shows when it was said, next to "You" / "Jarvis" (from the saved chat).

  /** Words to compare a saved message with its bubble: no markdown marks, no spacing, lower case. */
  const bubbleKey = (text) => String(text || '').replace(/[*_`#>~|[\]()!-]/g, '').replace(/\s+/g, '').toLowerCase().slice(0, 32);

  /**
   * Bubble texts (in screen order) + the chat's saved messages → a timestamp (or null) per bubble.
   * Walks both lists once; a saved message with no bubble (empty, or a tool step) is passed over.
   */
  function matchTimes(bubbles, messages) {
    const list = (Array.isArray(messages) ? messages : []).filter((m) => m && typeof m.text === 'string' && m.text.trim());
    let at = 0;
    return (bubbles || []).map((text) => {
      const key = bubbleKey(text);
      if (!key) return null;
      for (let i = at; i < list.length && i < at + 6; i++) {
        const saved = bubbleKey(list[i].text);
        if (saved && (saved.startsWith(key.slice(0, 16)) || key.startsWith(saved.slice(0, 16)))) {
          at = i + 1;
          const ts = Number(list[i].timestamp);
          return Number.isFinite(ts) && ts > 0 ? ts : null;
        }
      }
      return null;
    });
  }

  /** 6:42 PM today, "Yesterday 6:42 PM", "3 Dec, 6:42 PM" (with the year when it is another year). */
  function stampText(ts, now = Date.now()) {
    const d = new Date(ts);
    if (!Number.isFinite(d.getTime())) return '';
    const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const n = new Date(now);
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(n) - day(d)) / 86400000);
    if (diff === 0) return time;
    if (diff === 1) return `Yesterday ${time}`;
    const opts = d.getFullYear() === n.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' };
    return `${d.toLocaleDateString('en-GB', opts)}, ${time}`;
  }

  let chatsCache = { at: 0, list: null, busy: false };
  /** Reads the saved chats (at most every 3 s); true when a read started. */
  function loadChats() {
    if (chatsCache.busy) return false;
    const wait = 3000 - (Date.now() - chatsCache.at);
    if (wait > 0) { if (!chatsCache.later) chatsCache.later = setTimeout(() => { chatsCache.later = 0; queue(); }, wait + 50); return false; }
    chatsCache.busy = true;
    readChats();
    return true;
  }
  async function readChats() {
    try {
      const res = await invoke('load-chats');
      chatsCache.list = Array.isArray(res) ? res : Array.isArray(res && res.chats) ? res.chats : null;
    } catch { /* no times then */ }
    chatsCache.at = Date.now();
    chatsCache.busy = false;
    queue();
  }

  function drawTimes() {
    const panel = document.querySelector('[data-tour="right-panel"]');
    const boxes = panel ? [...panel.querySelectorAll('.markdown-container')].filter((b) => b.closest('.group') && visible(b)) : [];
    if (!boxes.length) return;
    const id = localStorage.getItem('jarvis_active_chat_id');
    const chat = chatsCache.list && chatsCache.list.find((c) => c && String(c.id) === String(id));
    const sig = `${id}|${boxes.length}|${chat ? (chat.messages || []).length : -1}`;
    if (panel.dataset.jvTimes === sig) return;
    // The app saves the open chat (and its id) a moment after it shows it: read again a few times.
    if (!chat || (chat.messages || []).length < boxes.length) {
      const tries = panel.dataset.jvTimesTry === sig ? Number(panel.dataset.jvTimesTries || 0) : 0;
      panel.dataset.jvTimesTry = sig;
      if (tries < 4) { if (loadChats()) panel.dataset.jvTimesTries = String(tries + 1); return; }
      if (!chat) return;
    }
    panel.dataset.jvTimes = sig;
    const times = matchTimes(boxes.map((b) => b.textContent), chat.messages);
    boxes.forEach((box, i) => {
      const label = box.closest('.group').firstElementChild;
      const row = label && label.querySelector('span') && label.querySelector('span').parentElement;
      if (!row) return;
      let stamp = row.querySelector('.jv-time');
      if (!times[i]) { if (stamp) stamp.remove(); return; }
      if (!stamp) { stamp = el('time', { className: 'jv-time' }); row.append(stamp); }
      const text = stampText(times[i]);
      if (stamp.textContent !== text) stamp.textContent = text;
      stamp.dateTime = new Date(times[i]).toISOString();
      stamp.title = new Date(times[i]).toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short' });
    });
  }

  // ── I. one window style ───────────────────────────────────────────────────────────────────────
  // The app's windows were drawn by different hands (Memory grey, Skills black, Settings with a
  // green light, Characters in the HUD style). They are tagged here and jv-polish.css section I
  // gives them all the Characters look. Runs inside the mutation callback, so a window never
  // paints in its old style first.
  const WINDOWS = ['Memory', 'Skills', 'Thoughts', 'Characters', 'Face Lock', 'Edit to-do', 'Choose her look'];
  const SECONDARY = /^(close|change|customize a copy)$/i;

  /** "Face Lock" → "face-lock" (the data-jv-win value). */
  const windowKey = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, '-');

  function tagWindow(win, key) {
    if (win.dataset.jvWin !== key) win.dataset.jvWin = key;
    const title = win.querySelector('h2');
    if (title && !title.classList.contains('jv-win-title')) title.classList.add('jv-win-title');
    for (const b of win.querySelectorAll('button')) {
      if (b.classList.contains('jv-win-x') || b.classList.contains('jv-btn2')) continue;
      const icon = b.firstElementChild;
      // The close button: an X icon alone, in the window's top strip.
      if (b.childElementCount === 1 && icon && icon.matches('svg.lucide-x') && !b.textContent.trim() && b.getBoundingClientRect().top - win.getBoundingClientRect().top < 110) b.classList.add('jv-win-x');
      else if (SECONDARY.test(b.textContent.trim()) && /\bborder\b/.test(b.className) && !/(^|\s)(bg-white|bg-j-cyan)(\s|$)/.test(b.className)) b.classList.add('jv-btn2');
    }
  }

  function tagWindows() {
    for (const win of document.querySelectorAll('[role="dialog"][aria-label]')) {
      const name = win.getAttribute('aria-label');
      if (WINDOWS.includes(name)) tagWindow(win, windowKey(name));
    }
    // Settings is not marked as a dialog: found by its heading.
    for (const h of document.querySelectorAll('h2')) {
      if (h.textContent.trim() !== 'Settings') continue;
      const win = h.closest('[class*="max-w-[98vw]"]');
      if (win) tagWindow(win, 'settings');
    }
  }

  // ── keep it all in place while the app redraws itself ─────────────────────────────────────────
  let queued = 0;
  const refresh = () => {
    queued = 0;
    try { drawIdeas(); drawTasks(); drawState(); } catch { /* never break the page */ }
    try { drawSkillPerms(); } catch { /* never break the page */ }
    try { markBangla(); } catch { /* never break the page */ }
    try { loadProfileName(); polishProfileMenu(); polishIdentity(); polishHistory(); flattenBangla(); drawMemoryStart(); drawTimes(); tagWindows(); } catch { /* never break the page */ }
  };
  const queue = () => { if (!queued) queued = setTimeout(refresh, 250); };

  function start() {
    if (!api()?.invoke) return;
    new MutationObserver((records) => {
      // Bubbles are cleaned at once (before the next paint), not on the 250 ms round.
      try { cleanRecords(records); } catch { /* never break the page */ }
      // New windows get the one window style before they paint (section I).
      try { if (records.some((r) => r.addedNodes.length)) tagWindows(); } catch { /* never break the page */ }
      // Our own nodes changing must not start another round.
      if (records.every((r) => { const t = r.target.nodeType === 1 ? r.target : r.target.parentElement; return t && t.closest && t.closest('#jv-ideas, #jv-todo, #jv-skill-perms, #jv-mem-start, .jv-time, #jv-brief, #jv-recent, #jv-bg, .jv-node-sub, #jv-av-fx, #jv-links-fx, #jv-globe-fx, #jv-presence, #jv-task-line'); })) return;
      queue();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', queue);
    document.addEventListener('mouseover', (e) => { try { titleOnHover(e); } catch { /* never break the page */ } }, { passive: true });
    // Panels open and close without a window resize: watch their size too.
    if (typeof ResizeObserver === 'function') {
      const sizes = new ResizeObserver(queue);
      const watch = () => { for (const p of document.querySelectorAll('[data-tour="your-world"], [data-tour="right-panel"]')) if (!p.dataset.jvSized) { p.dataset.jvSized = '1'; sizes.observe(p); } };
      watch();
      setInterval(watch, 3000);
    }
    try { cleanBubbles(document.body); } catch { /* never break the page */ }
    const tick = () => { loadTasks(); };
    setTimeout(tick, 2500);
    setInterval(tick, 30000);
    queue();
  }
  // Under Node (tests) there is no page: only hand out the pure helpers.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { windowKey, cleanReply, NOTICE, samePreview, localName, friendlyIdentity, matchTimes, stampText, versionOk, manifestFromLoad, needsConfirmation, checkManifestForm, buildManifestSave, sameForm, PERMISSIONS, PLATFORMS };
  }
  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
