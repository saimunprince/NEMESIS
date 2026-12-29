'use strict';
/**
 * What Jarvis shows in the cockpit's windows, as data (the cockpit draws it).
 * One entry a window: every (how often it is read again while it is open, ms), read() and press().
 * Everything is read through the page's own handlers (page-calls.js), so a refusal there is a line here.
 */
const { named } = require('../assistant-name');
const { about } = require('./abilities');
const text = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const PREFIX = 'jarvis-';
const DAY = 24 * 60 * 60 * 1000;

function createWindows({ call, getWords, getLanguage = () => 'en', health = () => ({}), openLink = () => false, abilities = () => ({ tools: [], unavailable: new Set() }), now = () => Date.now() }) {
  const chosen = new Map(); // window -> the row whose buttons are shown
  const t = (key) => named(getWords()[key] ?? key);
  const when = (ms) => {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const locale = getLanguage() === 'bn' ? 'bn-BD' : 'en-GB';
    const near = new Date(ms).toDateString() === new Date(now()).toDateString();
    return new Intl.DateTimeFormat(locale, near ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(ms);
  };
  const why = (r) => {
    const code = String(r?.code || r?.reason || '');
    if (code === 'locked') return t('locked');
    if (code === 'off') return t('off');
    if (/^(not_ready|engine_off|not_initialised|no_access)$/.test(code)) return t('notReady');
    if (/connect|no_account|not_configured|no_home/.test(code)) return t('notConnected');
    if (/people|not_allowed|denied|identity|refused/.test(code)) return t('refused');
    return t('failed');
  };
  /** A reminder's schedule in words: "9 Dec, 2:30 pm", "every day, 5:00 pm", "Sat, 9:00 am"; "repeats" for the rest. */
  const schedule = (x) => {
    const m = /^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}) (\*|\d{1,2}) (\*|[0-7])$/.exec(String(x.cron || '').trim());
    if (!m) return x.recurring ? t('repeats') : '';
    const [, min, hour, day, month, week] = m;
    const locale = getLanguage() === 'bn' ? 'bn-BD' : 'en-GB';
    const say = (at, options) => new Intl.DateTimeFormat(locale, options).format(at);
    const clock = say(new Date(2024, 0, 1, +hour, +min), { hour: 'numeric', minute: '2-digit', hour12: true });
    if (day !== '*' && month !== '*' && week === '*') return `${say(new Date(2024, +month - 1, +day), { day: 'numeric', month: 'short' })}, ${clock}`;
    if (day === '*' && month === '*') return `${week === '*' ? t('everyDay') : say(new Date(2024, 0, 7 + (+week % 7)), { weekday: 'short' })}, ${clock}`;
    return `${x.recurring ? `${t('repeats')}, ` : ''}${clock}`;
  };
  const rows = (items, extra = {}) => ({ list: { items, empty: t('none'), ...extra } });
  const buttons = (items) => ({ items });
  const problem = (r) => ({ note: '', blocks: { say: { text: why(r) }, list: { items: [], empty: '' }, act: buttons([]) } });
  const good = (note, blocks) => ({ note, blocks: { say: { text: '' }, act: buttons([]), ...blocks } });
  const pick = (id, item) => chosen.set(id, chosen.get(id) === item ? '' : item);

  const defs = {
    /** What Jarvis can do right now: the tools the main window has, the skills and the connections, each as the app itself reports it. */
    abilities: {
      every: 5000, own: true, tabs: [['tools', 'tabTools'], ['skills', 'tabSkills'], ['links', 'tabLinks']],
      async read() {
        const bn = getLanguage() === 'bn'; const { tools, unavailable } = abilities();
        const [skills, servers, mail, home, boards, phones] = await Promise.all(['skills-get-all', 'connectors:list', 'mail-calendar:status', 'home:status', 'boards:status', 'phone:devices'].map((ch) => call(ch)));
        const go = new Map(); this.go = go;
        const row = (id, page, item) => { go.set(id, page); return { id, ...item }; };
        const can = tools.map((name) => ({ name, ...about(name, bn), off: unavailable.has(name) }));
        const learnt = skills?.success === true ? (skills.skills || []).slice(0, 200) : [];
        const link = (id, page, title, on, bad = false) => row(id, page, { title: text(title, 80), value: t(bad ? 'trouble' : on ? 'connected' : 'notLinked'), tone: bad ? 'warn' : on ? 'good' : 'quiet' });
        const links = [
          ...(mail?.ok === true ? mail.providers || [] : []).map((p, i) => link(`m${i}`, 'settings.mail', p.name || p.id, p.connected === true)),
          ...(home?.ok === true ? [link('home', 'settings.home', t('smartHome'), home.configured === true)] : []),
          ...(boards?.ok === true ? [link('boards', 'settings.devices', t('boards'), boards.enabled === true && (boards.boards || []).length > 0)] : []),
          ...(phones?.ok === true ? [link('phone', 'settings.phone', t('remote'), (phones.devices || []).length > 0)] : []),
          ...(servers?.ok === true ? servers.connectors || [] : []).slice(0, 60).map((c, i) => link(`c${i}`, 'settings.connectors', c.name, c.enabled === true && c.status?.state === 'connected', c.enabled === true && c.status?.state === 'error')),
        ];
        return good(`${can.filter((x) => !x.off).length} / ${can.length}`, {
          tools: { items: can.map((x) => row(`t.${x.name}`, x.page, { title: named(x.title), value: t(x.off ? 'needsSetup' : 'usable'), tone: x.off ? 'warn' : 'normal' })) },
          skills: { items: learnt.map((s, i) => row(`s${i}`, 'skills', { title: text(s.name, 100), note: text(String(s.description ?? '').replace(/^[\s*#>_-]+|\*\*/g, ''), 160), value: t(!s.enabled ? 'offWord' : s.usable === false ? 'trouble' : 'on'), tone: !s.enabled ? 'quiet' : s.usable === false ? 'warn' : 'good' })) },
          links: { items: links },
        });
      },
      async press(block, item) { const page = block === 'tab' ? '' : this.go?.get(item); return page ? { ok: true, page } : null; },
    },
    tasks: {
      page: 'desk.work', every: 3000,
      async read() {
        const r = await call('voice-beta:tasks', { action: 'list' });
        if (r?.ok !== true) return problem(r);
        const all = (r.tasks || []).slice(0, 100);
        const live = all.filter((x) => !/^(done|failed|stopped|cancelled|finished)$/.test(x.status));
        const mine = live.find((x) => x.id === chosen.get('tasks'));
        return good(String(live.length), {
          ...rows(all.map((x) => ({ id: x.id, title: text(x.goal, 160), note: text(x.question || x.progress || x.reason, 200), value: text(x.status, 30), tone: x.id === mine?.id ? 'accent' : x.question ? 'warn' : /failed/.test(x.status) ? 'warn' : /done|finished/.test(x.status) ? 'good' : 'normal' }))),
          act: buttons(mine ? [{ id: mine.status === 'paused' ? 'resume' : 'pause', label: t(mine.status === 'paused' ? 'resume' : 'pause') }, { id: 'stop', label: t('stop'), tone: 'warn' }] : []),
        });
      },
      async press(block, item) {
        if (block === 'list') return pick('tasks', item);
        const id = chosen.get('tasks');
        return id && ['pause', 'resume', 'stop'].includes(item) ? call('voice-beta:tasks', { action: item, id }) : null;
      },
    },
    promises: {
      page: 'memory', every: 20000, check: true,
      async read() {
        const r = await call('commitments:list', { limit: 100 });
        if (r?.ok !== true) return problem(r);
        this.items = r.items || [];
        return good(String(this.items.length), rows(this.items.map((x, i) => ({ id: `p${i}`, title: text(getLanguage() === 'bn' ? x.what : x.whatEn || x.what, 200), note: text(x.whoFor, 80), value: x.dueTs ? when(x.dueTs) : t('noTime'), tone: x.due ? 'warn' : 'normal', done: false }))));
      },
      async press(_block, item) {
        const x = this.items?.[Number(String(item).slice(1))];
        return x ? call('commitments:done', { id: x.id, uid: x.uid }) : null;
      },
    },
    routines: {
      page: 'routines', every: 10000,
      async read() {
        const r = await call('routines:list');
        if (r?.ok !== true) return problem(r);
        const mine = (r.routines || []).find((x) => x.id === chosen.get('routines'));
        return good(`${r.today?.runs ?? 0} / ${r.today?.max ?? 0}`, {
          ...rows((r.routines || []).slice(0, 100).map((x) => ({ id: x.id, title: text(x.name, 120), note: text(x.lastError || x.lastResult, 200), value: x.running ? t('running') : x.paused ? t('paused') : x.nextAt ? `${t('next')} ${when(x.nextAt)}` : '', tone: x.id === mine?.id || x.running ? 'accent' : x.lastError ? 'warn' : x.paused ? 'quiet' : 'normal' }))),
          act: buttons(mine && !mine.running ? [{ id: 'run', label: t('runNow') }] : []),
        });
      },
      async press(block, item) {
        if (block === 'list') return pick('routines', item);
        const id = chosen.get('routines');
        return id && item === 'run' ? call('routines:run-now', { id }) : null;
      },
    },
    calendar: {
      page: 'settings.mail', every: 120000,
      async read() {
        const from = new Date(now()); from.setHours(0, 0, 0, 0);
        const r = await call('mail-calendar:calendar', { from: from.toISOString(), to: new Date(from.getTime() + 7 * DAY).toISOString(), max: 50 });
        if (r?.ok !== true) return problem(r);
        if (Array.isArray(r.connected) && !r.connected.length) return problem({ code: 'not_connected' });
        return good(String((r.events || []).length), rows((r.events || []).map((x, i) => ({ id: `e${i}`, title: text(x.title, 160), note: text(x.location, 120), value: x.allDay ? `${new Intl.DateTimeFormat(getLanguage() === 'bn' ? 'bn-BD' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).format(x.start)} · ${t('allDay')}` : when(x.start), tone: x.start <= now() && x.end > now() ? 'accent' : x.end < now() ? 'quiet' : 'normal' })), { press: false }));
      },
    },
    mail: {
      page: 'settings.mail', every: 120000,
      async read() {
        const s = await call('mail-calendar:status');
        if (s?.ok === true && !(s.providers || []).some((p) => p.connected)) return problem({ code: 'not_connected' });
        const r = s?.ok === true ? await call('mail-calendar:search', { max: 15 }) : s;
        if (r?.ok !== true) return problem(r);
        return good(String((r.messages || []).length), rows((r.messages || []).map((x, i) => ({ id: `m${i}`, title: text(x.subject, 160), note: `${text(x.from, 60)}  ${text(x.snippet, 120)}`.trim(), value: when(x.date) })), { press: false }));
      },
    },
    news: {
      page: 'world', every: 300000,
      async read() {
        const r = await call('world-feed:get', {});
        if (r?.ok !== true) return problem(r);
        this.items = (r.items || []).slice(0, 60);
        return good(when(r.fetchedAt), rows(this.items.map((x, i) => ({ id: `n${i}`, title: text(x.title, 200), value: text(x.source, 40), tone: r.stale ? 'quiet' : 'normal' }))));
      },
      async press(_block, item) { const x = this.items?.[Number(String(item).slice(1))]; return x ? openLink(x.url) : null; },
    },
    reminders: {
      page: 'routines', every: 15000,
      async read() {
        const r = await call('voice-beta:reminders');
        if (r?.ok !== true) return problem(r);
        return good(String((r.items || []).length), rows((r.items || []).slice(0, 100).map((x, i) => ({ id: `r${i}`, title: text(x.prompt, 200), value: schedule(x) })), { press: false }));
      },
    },
    home: {
      page: 'settings.home', every: 10000,
      async read() {
        const r = await call('home:state', { max: 60 });
        if (r?.ok !== true) { const no = problem(r); if (no.blocks.say.text === t('notConnected')) no.blocks.say.text = t('noHome'); return no; }
        return good(`${(r.entities || []).length} / ${r.visible ?? 0}`, rows((r.entities || []).map((x, i) => ({ id: `h${i}`, title: text(x.name || x.id, 100), note: text(x.area, 60), value: text(x.state, 40), tone: x.state === 'on' ? 'accent' : x.state === 'unavailable' ? 'quiet' : 'normal' })), { press: false }));
      },
    },
    health: {
      page: 'status', every: 3000,
      async read() {
        const [s, k] = await Promise.all([call('voice-beta:status'), call('voice-beta:tasks', { action: 'list' })]);
        const h = health();
        return good('', { say: { text: s?.error ? text(s.error.message || s.error.code, 300) : '' }, list: { items: [
          { id: 'a', title: t('engine'), value: t(String(s?.state || 'stopped')), tone: s?.state === 'ready' ? 'good' : s?.error ? 'warn' : 'normal' },
          { id: 'b', title: t('voice'), value: t(h.voice ? 'on' : 'offWord'), tone: h.voice ? 'accent' : 'quiet' },
          { id: 'c', title: t('work'), value: t(h.working ? 'yes' : 'no'), tone: h.working ? 'accent' : 'quiet' },
          { id: 'd', title: t('open'), value: String((k?.tasks || []).filter((x) => /running|paused|waiting|queued|needs/.test(x.status)).length) },
        ], empty: '', press: false } });
      },
    },
  };

  const merge = (def, look) => def.tabs ? [
    { type: 'text', key: 'say', tone: 'quiet', text: '', ...look.blocks.say },
    { type: 'tabs', key: 'tab', items: def.tabs.map(([id, word]) => ({ id, label: t(word) })), on: def.tabs[0][0] },
    ...def.tabs.map(([id]) => ({ type: 'list', key: id, tab: id, rows: 10, find: true, press: true, items: [], empty: t('none'), ...look.blocks[id] })),
  ] : [
    { type: 'text', key: 'say', tone: 'quiet', text: '', ...look.blocks.say },
    { type: 'list', key: 'list', rows: 8, check: def.check === true, press: typeof def.press === 'function', items: [], ...look.blocks.list },
    { type: 'buttons', key: 'act', items: [], ...look.blocks.act },
  ];
  // The cockpit has windows of its own ("tasks", ...): Jarvis's carry a prefix, so neither takes the other's place.
  const of = (id) => String(id).slice(PREFIX.length);
  return {
    /** `own`: also what only Jarvis's own cockpit window gets. */
    offers: (own = false) => Object.keys(defs).filter((id) => own || !defs[id].own).map((id) => ({ id: PREFIX + id, title: t(id) })),
    has: (id) => String(id).startsWith(PREFIX) && Object.prototype.hasOwnProperty.call(defs, of(id)),
    ownOnly: (id) => defs[of(id)].own === true,
    every: (id) => defs[of(id)].every,
    lockedLook: () => problem({ code: 'locked' }),
    /** `own`: Jarvis's own cockpit can also open the page a window belongs to, where the rest of it is, or where it is set up. */
    look: async (id, own = false) => {
      const def = defs[of(id)]; const look = await def.read().catch(() => problem({}));
      if (!own || !def.page) return look;
      const act = look.blocks.act?.items || []; const idle = Boolean(look.blocks.say?.text);
      return { ...look, blocks: { ...look.blocks, act: buttons([...act, { id: 'page', label: t(idle ? 'goSetUp' : 'goPage') }]) } };
    },
    spec: (id, look) => ({ id, title: t(of(id)), note: look.note, blocks: merge(defs[of(id)], look) }),
    press: async (id, block, item) => {
      if (block === 'act' && item === 'page' && defs[of(id)].page) return { ok: true, page: defs[of(id)].page };
      const r = await defs[of(id)].press?.(String(block), String(item)); return r && r.ok === false ? { ok: false, message: why(r) } : { ok: true, page: typeof r?.page === 'string' ? r.page : '' };
    },
    forget: () => chosen.clear(),
  };
}

module.exports = { createWindows };
