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
//   L. Chat answers: code blocks with a working Copy button, inline code inside the line, links
//      that open in the browser and show their site, tables that scroll sideways.
//   N. Chat messages: Copy under each reply, Retry under the last one, "Jump to latest" on the
//      chat's own scrolled-up pill.
//   P. Settings: "Export diagnostics" beside the version line.
//   Q. Face Lock: one plain status line (looking, not recognised, attempts left, locked out).
//   R. Jarvis Voice: a turn that ends with no answer gets a short card on its message; Retry waits
//      while Jarvis is still speaking.
//   O. A saved chat whose last turn never finished (the app closed mid-turn, the brain hung) opens
//      as "Interrupted" with Retry, not as "Thinking…" forever.
//   M. Bangla: our own words (chips, to-do card, profile-menu cards, Copy) follow the app's
//      language (Settings → Language: Bangla).
(() => {
  'use strict';
  const api = () => window.electronAPI;
  const invoke = (channel, ...args) => { try { return api().invoke(channel, ...args); } catch (err) { return Promise.reject(err); } };
  const el = (tag, props = {}, kids = []) => { const node = document.createElement(tag); Object.assign(node, props); node.append(...kids); return node; };
  const visible = (node) => Boolean(node && node.getClientRects().length);
  // The app's language (main process: language.json, handed over before the page loads). Only an
  // explicit "Always Bangla" turns our words into Bangla; "Auto" starts in English.
  const BN_UI = typeof window !== 'undefined' && Boolean(window.jarvisConfig && window.jarvisConfig.language === 'bn');
  const say = (en, bn) => (BN_UI ? bn : en);

  // ── A. things to say ───────────────────────────────────────────────────────────────────────────
  const IDEAS = BN_UI
    ? ['তুমি কী কী করতে পারো?', 'আমার দিনটা গুছিয়ে দাও', 'আজকের জন্য একটা কাজ যোগ করো', 'আমার সম্পর্কে কিছু মনে রাখো']
    : ['What can you do?', 'Plan my day with me', 'Add a to-do for today', 'Remember something about me'];

  function sendToChat(text) {
    const panel = document.querySelector('[data-tour="right-panel"]');
    const box = panel && [...panel.querySelectorAll('textarea, input[type="text"], input:not([type])')].find(visible);
    if (!box) return false;
    const proto = box.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
    setTimeout(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })), 60);
    return true;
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
    return days < 0 ? say('Late', 'দেরি') : days === 0 ? say('Today', 'আজ') : days === 1 ? say('Tomorrow', 'আগামীকাল') : due.toLocaleDateString(BN_UI ? 'bn-BD' : undefined, { day: 'numeric', month: 'short' });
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
        el('h4', { textContent: say('To-do', 'করণীয়') }),
        ...(tasks.length
          ? tasks.map((t) => { const due = dueText(t); return el('p', {}, [el('i'), el('span', { textContent: t.title }), ...(due ? [el('small', { textContent: due, className: due === say('Late', 'দেরি') ? 'late' : '' })] : [])]); })
          : [el('p', { className: 'none', textContent: say('Nothing to do. Tell Jarvis to add one.', 'কিছু বাকি নেই। Jarvis-কে বলুন একটা যোগ করতে।') })]),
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
    ['none', 'No tools', 'Only talks: uses none of the above. Ignored if another box is ticked.'],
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

  /** "pcuser@local" → the name; anything else stays as it is. */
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
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(box, say('Remember that ', 'মনে রেখো, '));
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
    const button = el('button', { type: 'button', id: 'jv-mem-start', title: say('Opens the chat with "Remember that " typed in for you', 'চ্যাটে "মনে রেখো, " লিখে দেবে') }, [el('i'), say('Tell Jarvis something to remember', 'Jarvis-কে কিছু মনে রাখতে বলুন')]);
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
    if (diff === 1) return `${BN_UI ? 'গতকাল' : 'Yesterday'} ${time}`;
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
      // The Face Lock screen is a full-screen cover, not a window: the window glass would let the
      // app show through behind the lock.
      if (win.classList.contains('fl-root')) { if (win.dataset.jvWin) delete win.dataset.jvWin; continue; }
      if (WINDOWS.includes(name)) tagWindow(win, windowKey(name));
    }
    // Settings is not marked as a dialog: found by its heading.
    for (const h of document.querySelectorAll('h2')) {
      if (h.textContent.trim() !== 'Settings') continue;
      const win = h.closest('[class*="max-w-[98vw]"]');
      if (win) tagWindow(win, 'settings');
    }
  }

  /** The Help (feedback) window is not marked as a dialog: found by its "Sending as" line. */
  function tagHelpWindow() {
    for (const overlay of document.querySelectorAll('.fixed.inset-0')) {
      const panel = [...overlay.children].find((c) => c.matches('.relative.z-10') && /sending as/i.test(c.textContent || ''));
      if (panel) tagWindow(panel, 'help');
    }
  }

  // ── L. chat answers ───────────────────────────────────────────────────────────────────────────
  //   L1. Code blocks: a Copy button that really copies (the app's clipboard channel, else the
  //       browser's), mono text at a readable size, a thin scrollbar for long lines.
  //   L2. Links: open in the browser (https), the site's name beside the words when the words do
  //       not already say it, the full address on hover.
  //   Inline code, tables, quotes and headings are styled in jv-polish.css section L.

  /** A link's site ("nodejs.org") to show beside its words, or '' when the words already say it. */
  function linkDomain(href, text) {
    let host = '';
    try { const u = new URL(String(href || '')); if (!/^https?:$/.test(u.protocol)) return ''; host = u.hostname.replace(/^www\./i, '').toLowerCase(); } catch { return ''; }
    if (!host) return '';
    const words = String(text || '').toLowerCase();
    return words.includes(host) || /^https?:\/\//.test(words.trim()) ? '' : host;
  }

  /** Copies text: the app's clipboard channel first, the browser's clipboard if that fails. */
  async function copyText(text) {
    try { const r = await invoke('clipboard-write', { text }); if (r && r.success) return true; } catch { /* try the browser's */ }
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
  }

  function polishAnswers() {
    const panel = document.querySelector('[data-tour="right-panel"]');
    if (!panel) return;
    for (const pre of panel.querySelectorAll('.markdown-container pre:not([data-jv-code])')) {
      pre.dataset.jvCode = '1';
      const button = el('button', { type: 'button', className: 'jv-copy', textContent: say('Copy', 'কপি'), title: say('Copy the code', 'কোডটা কপি করুন') });
      button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const body = pre.querySelector('.font-mono') || pre;
        const ok = await copyText((body.innerText || body.textContent || '').replace(/\n$/, ''));
        button.textContent = ok ? say('Copied', 'কপি হয়েছে') : say('Could not copy', 'কপি হয়নি');
        button.classList.toggle('done', ok);
        clearTimeout(button.jvT);
        button.jvT = setTimeout(() => { button.textContent = say('Copy', 'কপি'); button.classList.remove('done'); }, 1600);
      });
      pre.append(button);
    }
    for (const a of panel.querySelectorAll('.markdown-container a[href]:not([data-jv-link])')) {
      a.dataset.jvLink = '1';
      const site = linkDomain(a.getAttribute('href'), a.textContent);
      if (site) a.dataset.jvDomain = site;
      if (!a.title) a.title = a.getAttribute('href');
    }
  }

  // Links in answers open in the browser, never inside Jarvis.
  function openAnswerLink(event) {
    const a = event.target && event.target.closest && event.target.closest('.markdown-container a[href]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (!/^https:\/\//i.test(href)) return; // the app's own navigation guard handles the rest
    event.preventDefault();
    invoke('open-external-link', href).catch(() => {});
  }

  // ── N. chat message actions ───────────────────────────────────────────────────────────────────
  //   N1. Copy under each of Jarvis's replies (the words as shown, without markdown marks).
  //   N2. Retry under the last reply: your last message goes again through the chat's own box and
  //       Enter, exactly as if you had typed it (hidden when that message carried a file).
  //   N3. The chat's own pill for a chat scrolled up says what it does: "Jump to latest".

  // Messages the app saves but never shows as yours (the same prefixes it skips itself).
  const NOT_SHOWN = /^\[(RECOVERY|DELEGATION_COMPLETE|SYSTEM_DATA_LOAD|Attached )/;

  /** The text of the last user message the chat shows, from the saved chat ('' when none). */
  function lastUserText(messages) {
    const list = Array.isArray(messages) ? messages : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (!m || m.role !== 'user' || m.isHidden || m.isStreaming || typeof m.text !== 'string') continue;
      const text = m.text.trim();
      if (text && !NOT_SHOWN.test(text)) return text;
    }
    return '';
  }

  /** What Retry sends: the saved words (markdown kept) when they are the bubble's, else the bubble. */
  function retryText(bubble, saved) {
    const shown = String(bubble || '').trim();
    const kept = String(saved || '').trim();
    if (kept && (!shown || bubbleKey(kept).startsWith(bubbleKey(shown).slice(0, 24)))) return kept;
    return shown;
  }

  /** A bubble's words as shown, without our code-block Copy buttons. */
  function shownText(bubble) {
    const box = bubble.querySelector('.markdown-container') || bubble;
    const ours = [...box.querySelectorAll('.jv-copy')];
    ours.forEach((b) => { b.style.display = 'none'; });
    try { return (box.innerText || box.textContent || '').trim(); } finally { ours.forEach((b) => { b.style.display = ''; }); }
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    copy: ['M9 9h10v12H9z', 'M5 15V3h10'],
    retry: ['M3 12a9 9 0 1 0 3-6.7', 'M3 4v5h5'],
    done: ['M5 12.5l4.5 4.5L19 7.5'],
  };
  function icon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name]) { const p = document.createElementNS(SVG_NS, 'path'); p.setAttribute('d', d); svg.append(p); }
    return svg;
  }
  function actButton(kind, label, title, onClick) {
    const b = el('button', { type: 'button', className: `jv-act-${kind}`, title }, [icon(kind), el('span', { textContent: label })]);
    b.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); onClick(b); });
    return b;
  }
  function flashButton(b, kind, label, ok) {
    const span = b.querySelector('span');
    const old = span.textContent;
    span.textContent = label;
    b.classList.toggle('done', ok);
    b.replaceChild(icon(ok ? 'done' : kind), b.firstChild);
    clearTimeout(b.jvT);
    b.jvT = setTimeout(() => { span.textContent = old; b.classList.remove('done'); b.replaceChild(icon(kind), b.firstChild); }, 1600);
  }

  // Still being written: the answer's cursor, a running tool's dot, active reasoning (all pulse).
  // A status line's small dot (w-1) pulses always, so it does not count.
  const STEP_BUSY = '.animate-pulse:not(.w-1), .animate-spin';

  /** The chat's message groups, in screen order: { node, mine, bubble, streaming }. */
  function chatGroups(panel) {
    const out = [];
    for (const node of panel.querySelectorAll('.group.flex-col')) {
      const mine = node.classList.contains('items-end');
      if (!mine && !node.classList.contains('items-start')) continue;
      // A Jarvis Voice reply is drawn as steps: its answer is the last 'response' step, a rounded-xl
      // card (still being written while a step pulses).
      const boxes = node.querySelectorAll('.markdown-container');
      const box = mine ? boxes[0] : boxes[boxes.length - 1];
      let bubble = box && box.closest('.rounded-2xl');
      if (box && (!bubble || !node.contains(bubble))) bubble = box.closest('.rounded-xl');
      if (bubble && !node.contains(bubble)) bubble = null;
      const steps = Boolean(bubble && !bubble.classList.contains('rounded-2xl'));
      const streaming = Boolean(bubble && (bubble.classList.contains('italic') || (steps && node.querySelector(STEP_BUSY))));
      out.push({ node, mine, bubble, streaming });
    }
    return out;
  }

  function retryLast(button) {
    // While Jarvis is still speaking or working, Retry would cut that answer and send the line again.
    if (voiceBusy(betaSession)) { flashButton(button, 'retry', say('Still answering…', 'এখনও উত্তর দিচ্ছে…'), false); return; }
    const panel = document.querySelector('[data-tour="right-panel"]');
    const groups = panel ? chatGroups(panel) : [];
    const mine = [...groups].reverse().find((g) => g.mine && g.bubble);
    const id = localStorage.getItem('jarvis_active_chat_id');
    const chat = chatsCache.list && chatsCache.list.find((c) => c && String(c.id) === String(id));
    const shown = mine ? shownText(mine.bubble) : '';
    const text = retryText(shown, chat ? lastUserText(chat.messages) : '');
    if (!text || !sendToChat(text)) { flashButton(button, 'retry', say('Could not retry', 'আবার পাঠানো গেল না'), false); return; }
    button.disabled = true;
    button.dataset.jvSent = '1';
  }

  function drawMessageActions() {
    const panel = document.querySelector('[data-tour="right-panel"]');
    if (!panel) return;
    const groups = chatGroups(panel);
    const last = groups[groups.length - 1];
    const prevMine = (i) => { for (let j = i - 1; j >= 0; j--) if (groups[j].mine) return groups[j]; return null; };
    groups.forEach((g, i) => {
      const column = g.bubble && g.bubble.parentElement;
      let row = g.node.querySelector('.jv-msg-acts');
      if (g.mine || !column || g.streaming) { if (row) row.remove(); return; }
      const user = g === last ? prevMine(i) : null;
      // Retry only when the message before it was plain words (a file would not go again).
      const canRetry = Boolean(user && user.bubble && !user.bubble.querySelector('img, .flex-wrap'));
      if (!row || row.parentElement !== column) {
        if (row) row.remove();
        row = el('div', { className: 'jv-msg-acts' });
        row.append(actButton('copy', say('Copy', 'কপি'), say('Copy this reply', 'উত্তরটা কপি করুন'), async (b) => {
          const ok = await copyText(shownText(g.bubble));
          flashButton(b, 'copy', ok ? say('Copied', 'কপি হয়েছে') : say('Could not copy', 'কপি হয়নি'), ok);
        }));
      }
      let retry = row.querySelector('.jv-act-retry');
      if (canRetry && !retry) row.append(retry = actButton('retry', say('Retry', 'আবার'), say('Send your last message again', 'আপনার শেষ বার্তাটা আবার পাঠান'), retryLast));
      if (!canRetry && retry) retry.remove();
      if (retry && !retry.dataset.jvSent) {
        const wait = voiceBusy(betaSession);
        retry.disabled = wait;
        retry.title = wait ? say('Wait until Jarvis finishes answering', 'জার্ভিস উত্তর শেষ করা পর্যন্ত অপেক্ষা করুন') : say('Send your last message again', 'আপনার শেষ বার্তাটা আবার পাঠান');
      }
      row.classList.toggle('is-last', g === last);
      if (column.lastElementChild !== row) column.append(row);
    });
  }

  /** The app's pill for a chat scrolled up: named for what it does. */
  function nameJumpPill(node) {
    if (!node || node.nodeType !== 1 || node.tagName !== 'BUTTON' || node.dataset.jvJump) return;
    if (!/^new messages$/i.test(node.textContent.trim())) return;
    node.dataset.jvJump = '1';
    node.title = say('Jump to the latest message', 'সর্বশেষ বার্তায় যান');
    for (const t of node.childNodes) if (t.nodeType === 3 && /new messages/i.test(t.nodeValue)) t.nodeValue = say('Jump to latest', 'সর্বশেষে যান');
  }


  // ── O. turns that never finished ──────────────────────────────────────────────────────────────
  // The app saves a message while it is still being written (isStreaming). If the turn never ends
  // (the app was closed, the brain never answered), the saved chat says "Thinking…" forever and its
  // last reply gets no Retry. When the page loads there is no live turn yet, so every message still
  // marked as streaming is one that was cut off: it is settled here. The app's chat loader calls
  // globalThis.__jvSettleChat for each saved chat (tools/patch-bundle.js, 'stale streaming').
  const INTERRUPTED = say('Interrupted', 'মাঝপথে থেমে গেছে');

  /** One saved message, settled: null when nothing is left to show. */
  function settleMessage(m) {
    if (!m || typeof m !== 'object' || m.isStreaming !== true) return m;
    const text = typeof m.text === 'string' ? m.text : '';
    const out = { ...m, isStreaming: false };
    if (m.role !== 'assistant') return text.trim() || (Array.isArray(m.attachments) && m.attachments.length) ? out : null;
    out.interrupted = true;
    if (Array.isArray(m.steps)) {
      // Steps still marked as running stop running; a reply cut mid-way gets a short note.
      out.steps = m.steps.map((st) => (st && st.isActive ? { ...st, isActive: false } : st));
      // A reply with steps is drawn from its steps alone (its text is not shown). Words that no
      // 'response' step holds yet go in as one, so they show; an empty reply gets "Interrupted" as
      // its answer. Either way there is an answer bubble, and so Copy / Retry under it.
      const stamp = Number(m.timestamp) || Date.now();
      const said = out.steps.some((st) => st && st.type === 'response' && String(st.content ?? '').trim());
      if (!said) out.steps.push({ id: `jv-said-${m.id || stamp}`, type: 'response', content: text.trim() ? text : INTERRUPTED, timestamp: stamp });
      if (text.trim() || said) out.steps.push({ id: `jv-int-${m.id || stamp}`, type: 'status', content: INTERRUPTED, timestamp: stamp });
    }
    // Words written so far stay; an empty reply says it was interrupted (and so gets Copy / Retry).
    if (!text.trim()) out.text = INTERRUPTED;
    return out;
  }

  /** A saved chat with its unfinished messages settled (the same object when there are none). */
  function settleChat(chat) {
    if (!chat || typeof chat !== 'object' || !Array.isArray(chat.messages)) return chat;
    if (!chat.messages.some((m) => m && m.isStreaming === true)) return chat;
    return { ...chat, messages: chat.messages.map(settleMessage).filter(Boolean) };
  }
  if (typeof window !== 'undefined') window.__jvSettleChat = (chat) => { try { return settleChat(chat); } catch { return chat; } };


  // ── R. Jarvis Voice: a turn that ends without an answer says so on its bubble ─────────────────
  // Seen live 7 Dec 2026: a line went to the brain, the turn ended (an error with 0 tokens, or cut
  // by a push-to-talk press) and the message stayed bare: no reply, no card, the voice pill stuck
  // on "Jarvis is thinking". The app's voice session hands every engine message to
  // globalThis.__jvBetaMsg (tools/patch-bundle.js, 'turn card'). When a turn ends and the newest
  // line has no answer after it, a short card goes under it (error / stopped / no answer), which
  // also gets Copy and Retry. The session is also kept for Retry (section N2): Retry waits while
  // Jarvis is still speaking or working, so it cannot cut a live answer and fire the line twice.
  const TURN_CARD = {
    error: { say: say("I couldn't answer that — something went wrong on my side.", 'উত্তর দিতে পারিনি — আমার দিকে একটা সমস্যা হয়েছে।'), note: say('No answer · it stopped with an error. Try again.', 'উত্তর আসেনি · একটা ত্রুটিতে থেমে গেছে। আবার চেষ্টা করুন।') },
    stopped: { say: say('Stopped before I could answer.', 'উত্তর দেওয়ার আগেই থেমে গেছে।'), note: say('No answer · the turn was stopped. Try again.', 'উত্তর আসেনি · মাঝপথে থামানো হয়েছে। আবার চেষ্টা করুন।') },
    empty: { say: say('No answer came back for that.', 'এর কোনো উত্তর আসেনি।'), note: say('No answer · try again.', 'উত্তর আসেনি · আবার চেষ্টা করুন।') },
  };
  // A line sent this recently is the one that cut the turn (barge-in): its own turn is still to come.
  const TURN_CARD_FRESH_MS = 1500;

  /** The messages a transcript owns, in the order it added them ([] when it has none). */
  function ownedList(transcript) {
    const owned = transcript && transcript.owned;
    return owned && typeof owned.values === 'function' ? [...owned.values()] : [];
  }

  /** True when an assistant message has words for the person (an answer step or its text). */
  function hasAnswer(m) {
    if (!m || m.role !== 'assistant') return false;
    if (m.betaQuiet || m.betaVoice) return true; // its own card already says what happened
    if (Array.isArray(m.steps) && m.steps.length) return m.steps.some((st) => st && st.type !== 'thinking' && String(st.content ?? '').trim());
    return Boolean(String(m.text || '').trim());
  }

  /**
   * What to do when a turn ends, from the transcript's own messages (pure: the caller applies it).
   *   { kind, line, into }  kind: 'error' | 'stopped' | 'empty'; into: an assistant message of this
   *                         turn that holds no answer (the card's steps go into it), else null
   *   null                  the newest line was answered, or it was sent just now (its turn is next)
   */
  function turnCardPlan(messages, end, err, now = Date.now()) {
    const list = Array.isArray(messages) ? messages : [];
    let at = -1;
    for (let i = list.length - 1; i >= 0; i--) if (list[i] && list[i].role === 'user' && !list[i].isStreaming) { at = i; break; }
    if (at < 0) return null;
    const after = list.slice(at + 1).filter((m) => m && m.role === 'assistant');
    if (after.some(hasAnswer)) return null;
    const aborted = Boolean(end && end.aborted === true);
    const line = list[at];
    const fresh = now - (Number(line.timestamp) || 0) < TURN_CARD_FRESH_MS;
    if (fresh && (aborted || !err)) return null;
    const kind = err && !aborted ? 'error' : aborted ? 'stopped' : 'empty';
    const into = after.length ? after[after.length - 1] : null;
    return { kind, line, into };
  }

  /** The card for a plan: a new assistant message, or the steps that go into `into`. */
  function turnCardSteps(kind, stamp, seq) {
    const card = TURN_CARD[kind] || TURN_CARD.empty;
    return [
      { id: `jv-turn-say-${stamp}-${seq}`, type: 'response', content: card.say, timestamp: stamp },
      { id: `jv-turn-note-${stamp}-${seq}`, type: 'status', content: card.note, timestamp: stamp },
    ];
  }
  let turnCardSeq = 0;
  function turnCardMessage(kind, stamp) {
    const steps = turnCardSteps(kind, stamp, ++turnCardSeq);
    return { id: `beta-jvc-${stamp.toString(36)}-${turnCardSeq}`, role: 'assistant', text: steps[0].content, timestamp: stamp, isStreaming: false, source: 'voice', voiceLane: 'beta', jvTurnCard: kind, steps };
  }

  /** True while Jarvis Voice is still answering out loud or working (Retry waits then). */
  function voiceBusy(session) {
    if (!session || !session.active) return false;
    const snap = session.snapshot || {};
    return Boolean(session.botSpeaking || session.replyOpen || snap.activity || snap.phase === 'speaking' || snap.phase === 'thinking');
  }

  /** Every engine message of the live voice session passes here (before the app handles it). */
  function onBetaMessage(session, msg, now = Date.now()) {
    if (!session || !msg || typeof msg !== 'object') return null;
    betaSession = session;
    if (msg.type === 'jarvis-error' && typeof msg.code === 'string') {
      session.__jvTurnErr = { code: msg.code, detail: typeof msg.detail === 'string' ? msg.detail : '' };
      return null;
    }
    if (msg.type !== 'jarvis-activity' || msg.state !== 'idle') return null;
    const err = session.__jvTurnErr || null;
    session.__jvTurnErr = null;
    const transcript = session.transcript;
    let plan = null;
    if (transcript && !transcript.closed && typeof transcript.add === 'function') {
      plan = turnCardPlan(ownedList(transcript), msg, err, now);
      if (plan) {
        if (plan.into && typeof transcript.pushStep === 'function') {
          for (const st of turnCardSteps(plan.kind, now, ++turnCardSeq)) transcript.pushStep(plan.into, st);
        } else {
          transcript.add(turnCardMessage(plan.kind, now));
        }
      }
    }
    // A turn that ended with nothing to say left the pill on "Jarvis is thinking": back to listening.
    const snap = session.snapshot || {};
    if (plan && snap.phase === 'thinking' && !session.replyOpen && !session.botSpeaking && typeof session.set === 'function') session.set({ phase: 'listening' });
    return plan;
  }
  let betaSession = null;
  if (typeof window !== 'undefined') window.__jvBetaMsg = (session, msg) => { try { onBetaMessage(session, msg); } catch { /* never break the voice session */ } };


  // ── P. Settings: Export diagnostics ───────────────────────────────────────────────────────────
  // Beside the version line at the foot of Settings (its "about" corner): saves versions, settings
  // and recent logs to a file the person picks (main: diagnostics:export, with a save dialog).
  const DIAG_TIP = 'Saves versions, settings and recent logs to a file. Keys, emails, phone numbers and personal folders are removed.';
  const DIAG_LABEL = 'Export diagnostics';

  /** The label after an export: { text, ok } ('' text means back to normal at once). */
  function diagnosticsOutcome(res) {
    if (res && res.ok) return { text: 'Saved', ok: true };
    if (res && res.code === 'canceled') return { text: '', ok: false };
    return { text: 'Export failed', ok: false };
  }

  async function exportDiagnostics(button) {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = 'Exporting…';
    let res = null;
    try { res = await invoke('diagnostics:export'); } catch { res = null; }
    const out = diagnosticsOutcome(res);
    if (!out.text) { button.textContent = DIAG_LABEL; button.disabled = false; return; }
    button.textContent = out.text;
    button.classList.toggle('done', out.ok);
    button.classList.toggle('bad', !out.ok);
    setTimeout(() => { button.textContent = DIAG_LABEL; button.classList.remove('done', 'bad'); button.disabled = false; }, 2500);
  }

  function drawDiagnostics() {
    const modal = document.querySelector('[data-tour="settings-modal"]');
    let button = document.getElementById('jv-diag');
    if (!modal) { if (button) button.remove(); return; }
    const version = [...modal.querySelectorAll('span.font-mono')].find((n) => /^jarvis os\b/i.test(n.textContent.trim()) && visible(n));
    const host = version ? version.parentElement : button && modal.contains(button) ? button.parentElement : null;
    if (!host) return;
    if (!button) {
      button = el('button', { type: 'button', id: 'jv-diag', textContent: DIAG_LABEL, title: DIAG_TIP });
      button.setAttribute('aria-label', `${DIAG_LABEL}. ${DIAG_TIP}`);
      button.addEventListener('click', () => { exportDiagnostics(button); });
    }
    if (button.parentElement !== host || host.lastElementChild !== button) host.append(button);
  }

  // ── Q. Face Lock: one plain status line ───────────────────────────────────────────────────────
  // The lock screen says what is happening in big two-word headings ("Awaiting operator", "Access
  // denied") with the attempts as small pips at the foot and the lock-out timer inside the dial.
  // One line under the explanation now says it plainly: looking / not recognised / attempts left /
  // locked out and for how long. Read from the screen only: Face Lock itself is not touched.
  const FL_STATES = [
    [/^awaiting operator$/, 'live', 'Looking for your face…', 'আপনার মুখ খোঁজা হচ্ছে…'],
    [/^hold steady$/, 'live', 'Face found. Hold still.', 'মুখ পাওয়া গেছে। স্থির থাকুন।'],
    [/^blink to confirm$/, 'live', 'Blink once to show it is really you.', 'আপনিই কি না বোঝাতে একবার চোখ পলক দিন।'],
    [/^(reading|matching) face print$/, 'live', 'Checking…', 'মিলিয়ে দেখা হচ্ছে…'],
    [/^identity confirmed$/, 'ok', 'Recognised. Unlocking…', 'চেনা গেছে। খোলা হচ্ছে…'],
    [/^access denied$/, 'bad', 'Not recognised.', 'চেনা যায়নি।'],
    [/^security hold$/, 'bad', 'Locked out.', 'আপাতত বন্ধ।'],
    [/^passcode override$/, 'warn', 'Unlocking with your passcode.', 'পাসকোড দিয়ে খোলা হচ্ছে।'],
    [/^optics offline$/, 'warn', 'Camera not available. Use your passcode.', 'ক্যামেরা পাওয়া যাচ্ছে না। পাসকোড ব্যবহার করুন।'],
  ];

  /** What the Face Lock screen shows → { tone, text } for the status line (null: say nothing). */
  function faceLockStatus({ headline, left, max, hold, bn = BN_UI } = {}) {
    const key = String(headline || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const hit = FL_STATES.find(([re]) => re.test(key));
    if (!hit) return null;
    const [, tone, en, bnText] = hit;
    const words = (e, b) => (bn ? b : e);
    let text = words(en, bnText);
    if (/^security hold$/.test(key)) {
      if (hold && /^\d+:\d\d$/.test(String(hold).trim())) text += words(` Try again in ${String(hold).trim()}.`, ` ${String(hold).trim()} পরে আবার চেষ্টা করুন।`);
      return { tone, text };
    }
    // Attempts: said once some are used (a calm first look stays short), and always when denied.
    const l = Number(left); const m = Number(max);
    if (tone !== 'ok' && Number.isFinite(l) && Number.isFinite(m) && m > 0 && l >= 0 && (l < m || tone === 'bad')) {
      text += words(l === 1 ? ' 1 attempt left.' : ` ${l} of ${m} attempts left.`,` ${m}টির মধ্যে ${l}টি চেষ্টা বাকি।`);
    }
    return { tone, text };
  }

  function drawFaceLock() {
    const root = document.querySelector('[data-facelock-host] .fl-root');
    const left = root && root.querySelector('.fl-left');
    const sub = left && left.querySelector(':scope > .fl-sub');
    let line = document.getElementById('jv-fl-status');
    if (!sub) { if (line) line.remove(); return; }
    const head = left.querySelector(':scope > .fl-headline');
    const pips = [...root.querySelectorAll('.fl-bottom .fl-pips > i')];
    const hold = root.querySelector('.fl-core .fl-hold > b');
    const status = faceLockStatus({
      headline: head ? [...head.children].map((n) => n.textContent).join(' ') : '',
      left: pips.length ? pips.filter((p) => p.classList.contains('is-on')).length : NaN,
      max: pips.length || NaN,
      hold: hold ? hold.textContent : '',
    });
    if (!status) { if (line) line.remove(); return; }
    if (!line) {
      line = el('div', { id: 'jv-fl-status' }, [el('i'), el('span')]);
      line.setAttribute('role', 'status');
      line.setAttribute('aria-live', 'polite');
    }
    // Right after the explanation (the app never puts anything of its own between it and the log).
    if (sub.nextElementSibling !== line) sub.after(line);
    const cls = `is-${status.tone}`;
    if (line.className !== cls) line.className = cls;
    const span = line.lastElementChild;
    if (span.textContent !== status.text) span.textContent = status.text;
  }

  // ── M. Bangla for the profile-menu cards drawn by this app (preload.js) ───────────────────────
  const PM_BN = new Map([
    ['Language', 'ভাষা'], ['English first; Bangla when you speak Bangla.', 'শুরুতে ইংরেজি; আপনি বাংলা বললে বাংলা।'],
    ['Always English.', 'সবসময় ইংরেজি।'], ['Always Bangla.', 'সবসময় বাংলা।'], ['Saved — starting a new conversation…', 'সেভ হয়েছে — নতুন কথোপকথন শুরু হচ্ছে…'],
    ['Auto', 'অটো'], ['Off', 'বন্ধ'], ['On', 'চালু'], ['Check', 'যাচাই'], ['Add', 'যোগ করুন'], ['Close', 'বন্ধ করুন'],
    ['Jarvis status', 'Jarvis-এর অবস্থা'], ['AI brain health, quiet hours and the security log.', 'AI ব্রেইনের অবস্থা, নীরব সময় আর নিরাপত্তা লগ।'], ['Open status', 'অবস্থা দেখুন'],
    ['Clipboard quick actions', 'ক্লিপবোর্ডের দ্রুত কাজ'],
    ['When you copy text while Jarvis is open, offer Summarise, Translate, Explain and Fix writing. Copied text is never saved, and is sent to your AI only when you pick an action.',
      'Jarvis খোলা থাকলে কিছু কপি করলে সারাংশ, অনুবাদ, ব্যাখ্যা আর লেখা ঠিক করার অপশন দেখাবে। কপি করা লেখা কখনও সেভ হয় না; আপনি কোনো অপশন বাছলে তবেই আপনার AI-তে যায়।'],
    ['Ask before irreversible actions', 'ফেরানো যায় না এমন কাজের আগে জিজ্ঞেস'], ['Off: clear commands run right away.', 'বন্ধ: স্পষ্ট নির্দেশ সঙ্গে সঙ্গে চলে।'],
    ['Jarvis asks first', 'Jarvis আগে জিজ্ঞেস করে'],
    ['Jarvis asks on screen before shutting down, deleting folders or many files, uninstalling or turning off the network.', 'বন্ধ করা, ফোল্ডার বা অনেক ফাইল মোছা, কিছু আনইনস্টল বা নেটওয়ার্ক বন্ধ করার আগে Jarvis স্ক্রিনে জিজ্ঞেস করে।'],
    ['Could not save — try again.', 'সেভ হয়নি — আবার চেষ্টা করুন।'],
    ['Voice without internet', 'ইন্টারনেট ছাড়া ভয়েস'], ['Cloud', 'ক্লাউড'], ['Offline', 'অফলাইন'],
    ['Cloud: best quality; needs internet and the Gemini key.', 'ক্লাউড: সবচেয়ে ভালো মান; ইন্টারনেট আর Gemini কী লাগে।'],
    ['Auto: switches to the offline voice when the internet or the key is missing, or the brain is local.', 'অটো: ইন্টারনেট বা কী না থাকলে, কিংবা ব্রেইন এই পিসিতে হলে অফলাইন ভয়েসে চলে যায়।'],
    ['Offline: listens and speaks on this PC, no internet. Slower; Bangla listening is weak.', 'অফলাইন: এই পিসিতেই শোনে আর বলে, ইন্টারনেট লাগে না। ধীর; বাংলা শোনা দুর্বল।'],
    ['Offline listening model', 'অফলাইনে শোনার মডেল'], ['Base · fast', 'বেস · দ্রুত'], ['Small · accurate', 'স্মল · নির্ভুল'],
    ['AI brain', 'AI ব্রেইন'], ['Main brain', 'মূল ব্রেইন'], ['Ollama server', 'Ollama সার্ভার'], ['Ollama model', 'Ollama মডেল'],
    ['If it fails, try next', 'না চললে এরপর চেষ্টা করবে'], ['None: if the main brain fails, Jarvis says so.', 'কিছু না: মূল ব্রেইন না চললে Jarvis সেটা জানাবে।'],
    ['Save brain', 'ব্রেইন সেভ করুন'], ['Checking…', 'যাচাই হচ্ছে…'], ['Saving…', 'সেভ হচ্ছে…'], ['Loading…', 'লোড হচ্ছে…'], ['Switching…', 'বদলানো হচ্ছে…'],
    ['Saved. Takes effect from the next conversation.', 'সেভ হয়েছে। পরের কথোপকথন থেকে চালু হবে।'],
    ['Health: no answers from it yet in this session.', 'অবস্থা: এই সেশনে এখনও কোনো উত্তর আসেনি।'],
    ['Press Check to list the models', 'মডেলের তালিকা দেখতে যাচাই চাপুন'], ['Pick an Ollama model (press Check).', 'একটা Ollama মডেল বাছুন (যাচাই চাপুন)।'],
    ['Enter the Ollama server address first.', 'আগে Ollama সার্ভারের ঠিকানা দিন।'], ['Could not reach that address.', 'ওই ঠিকানায় পৌঁছানো গেল না।'],
    ['No answer within 3 seconds. Is the server on and reachable from this PC?', '৩ সেকেন্ডে কোনো উত্তর নেই। সার্ভার কি চালু আর এই পিসি থেকে পৌঁছানো যায়?'],
    ['Reached, but the server has no models yet.', 'পৌঁছানো গেছে, কিন্তু সার্ভারে এখনও কোনো মডেল নেই।'],
    ['No other brain is set up. Add keys in Settings → AI Engine.', 'আর কোনো ব্রেইন সেট করা নেই। Settings → AI Engine-এ কী যোগ করুন।'],
    ['At most 3 spare brains.', 'বড়জোর ৩টি বাড়তি ব্রেইন।'], ['Spare brain to add', 'যোগ করার মতো বাড়তি ব্রেইন'],
    ['Something went wrong — try again.', 'কিছু একটা গোলমাল হয়েছে — আবার চেষ্টা করুন।'],
    ['New interface', 'নতুন ইন্টারফেস'], ['A preview of the redesigned Jarvis: chat and voice. You can come back here any time.', 'নতুন করে সাজানো Jarvis-এর প্রিভিউ: চ্যাট আর ভয়েস। যেকোনো সময় এখানে ফিরে আসতে পারবেন।'],
    ['Try the new interface', 'নতুন ইন্টারফেস চালিয়ে দেখুন'], ['Not available right now.', 'এখন পাওয়া যাচ্ছে না।'],
    ['Jarvis account', 'Jarvis অ্যাকাউন্ট'],
    ['Sign in to sync notes and to-dos and to use Jarvis from your phone. Without an account everything stays on this PC.', 'সাইন ইন করলে নোট আর করণীয় সিঙ্ক হবে, ফোন থেকেও Jarvis ব্যবহার করা যাবে। অ্যাকাউন্ট ছাড়া সবকিছু এই পিসিতেই থাকে।'],
    ['Continue with Google', 'Google দিয়ে চালিয়ে যান'], ['or with email', 'অথবা ইমেইল দিয়ে'], ['Sign in', 'সাইন ইন'], ['Create account', 'অ্যাকাউন্ট খুলুন'],
    ['Sign out', 'সাইন আউট'], ['Email', 'ইমেইল'], ['Password', 'পাসওয়ার্ড'],
    ['Finish signing in in your browser…', 'ব্রাউজারে সাইন ইন শেষ করুন…'], ['Done — reloading…', 'হয়ে গেছে — আবার লোড হচ্ছে…'],
    ['Google sign-in did not work.', 'Google দিয়ে সাইন ইন হয়নি।'],
    // What a card says after you press something (round 10).
    ['Signing in…', 'সাইন ইন হচ্ছে…'], ['Signing out…', 'সাইন আউট হচ্ছে…'], ['Creating your account…', 'আপনার অ্যাকাউন্ট খোলা হচ্ছে…'],
    ['That did not work. Try again.', 'হয়নি। আবার চেষ্টা করুন।'],
    ['That is not a plain server address (like http://192.168.1.20:11434).', 'এটা সাধারণ সার্ভার ঠিকানা নয় (যেমন http://192.168.1.20:11434)।'],
  ]);
  const PM_BN_PATTERNS = [
    [/^Now: (.+?)\. Keys stay in Settings → AI Engine\.$/, (m) => `এখন: ${m[1]}। কী থাকে Settings → AI Engine-এ।`],
    [/^Reached\. (\d+) models? on this server\.$/, (m) => `পৌঁছানো গেছে। এই সার্ভারে ${m[1]}টি মডেল।`],
    [/^Not saved: (.+)$/, (m) => `সেভ হয়নি: ${m[1]}`],
    [/^Could not save \((.+)\)\.$/, (m) => `সেভ হয়নি (${m[1]})।`],
    [/^Could not switch: (.+)$/, (m) => `বদলানো গেল না: ${m[1]}`],
  ];

  /** One of our profile-card lines in Bangla (unknown lines stay as they are). */
  function cardBangla(text) {
    const raw = String(text ?? '');
    const key = raw.trim();
    if (!key) return raw;
    const hit = PM_BN.get(key);
    if (hit) return raw.replace(key, hit);
    for (const [re, make] of PM_BN_PATTERNS) { const m = re.exec(key); if (m) return raw.replace(key, make(m)); }
    return raw;
  }

  function translateCards() {
    if (!BN_UI) return;
    for (const card of document.querySelectorAll('.jv-pm-card, #jv-account-card, #jv-lang-card')) {
      const walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        // Option values stay English (the cards read them back); only what is shown changes.
        if (n.parentElement && n.parentElement.closest('option, select')) continue;
        const next = cardBangla(n.nodeValue);
        if (next !== n.nodeValue) n.nodeValue = next;
      }
      for (const field of card.querySelectorAll('input[placeholder]')) { const next = cardBangla(field.placeholder); if (next !== field.placeholder) field.placeholder = next; }
    }
  }

  // ── keep it all in place while the app redraws itself ─────────────────────────────────────────
  let queued = 0;
  const refresh = () => {
    queued = 0;
    try { drawIdeas(); drawTasks(); drawState(); } catch { /* never break the page */ }
    try { drawSkillPerms(); } catch { /* never break the page */ }
    try { markBangla(); } catch { /* never break the page */ }
    try { loadProfileName(); polishProfileMenu(); polishIdentity(); polishHistory(); flattenBangla(); drawMemoryStart(); drawTimes(); tagWindows(); tagHelpWindow(); } catch { /* never break the page */ }
    try { polishAnswers(); translateCards(); } catch { /* never break the page */ }
    try { drawMessageActions(); } catch { /* never break the page */ }
    try { drawDiagnostics(); } catch { /* never break the page */ }
    try { drawFaceLock(); } catch { /* never break the page */ }
  };
  const queue = () => { if (!queued) queued = setTimeout(refresh, 250); };

  function start() {
    if (!api()?.invoke) return;
    new MutationObserver((records) => {
      // Bubbles are cleaned at once (before the next paint), not on the 250 ms round.
      try { cleanRecords(records); } catch { /* never break the page */ }
      // New windows get the one window style before they paint (section I).
      try { if (records.some((r) => r.addedNodes.length)) { tagWindows(); tagHelpWindow(); } } catch { /* never break the page */ }
      // The chat's scrolled-up pill gets its name before it paints (section N3).
      try { for (const r of records) for (const n of r.addedNodes) nameJumpPill(n); } catch { /* never break the page */ }
      // Our own nodes changing must not start another round.
      if (records.every((r) => { const t = r.target.nodeType === 1 ? r.target : r.target.parentElement; return t && t.closest && t.closest('.jv-msg-acts, #jv-diag, #jv-fl-status, #jv-ideas, #jv-todo, #jv-skill-perms, #jv-mem-start, .jv-time, .jv-copy, #jv-act, #jv-brief, #jv-recent, #jv-bg, .jv-node-sub, #jv-av-fx, #jv-links-fx, #jv-globe-fx, #jv-presence, #jv-task-line'); })) return;
      queue();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', queue);
    if (BN_UI) document.documentElement.classList.add('jv-lang-bn');
    document.addEventListener('click', (e) => { try { openAnswerLink(e); } catch { /* never break the page */ } }, true);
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
    module.exports = { linkDomain, cardBangla, PM_BN, windowKey, cleanReply, NOTICE, samePreview, localName, friendlyIdentity, matchTimes, stampText, versionOk, manifestFromLoad, needsConfirmation, checkManifestForm, buildManifestSave, sameForm, PERMISSIONS, PLATFORMS, lastUserText, retryText, diagnosticsOutcome, DIAG_TIP, settleMessage, settleChat, INTERRUPTED, faceLockStatus, turnCardPlan, turnCardMessage, onBetaMessage, voiceBusy, hasAnswer, TURN_CARD };
  }
  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
