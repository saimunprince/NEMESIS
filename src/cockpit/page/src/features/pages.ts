// Jarvis's features as windows of the cockpit, in its own words. A "book" is something the owner keeps (notes, routines, skills): it
// works here by itself and is kept on this computer. The others show what only Jarvis knows, so until it is linked they are empty and say so.
import { Inside, pageHere } from '../inside';
import { getLang } from '../i18n';
import { GB } from '../cockpit/readings';
import { S } from '../strings';
import { sameDay } from '../live/tasks';
import { LX } from '../live/strings';
import type { HubHost, Module } from '../live/hub';
import { all, tx, w } from './text';
import { NX } from './strings';
import { PRESETS, STARTERS } from './ready';
import { Future, Guards } from './future';
import { Moods } from './week';
import { EFFECTS } from '../interact/effect';
import { iso, monthName, streak, weekdayDots, nextStep, stepsOf, tickStep } from './desk';

type Vals = Record<string, unknown>;
export interface Rec { id: string; at: number; on: boolean; v: Vals }
/** `of`: keys of words (or plain words); the key is what is kept. */
interface Ask { id: string; label: string; kind?: 'text' | 'long' | 'number' | 'date' | 'time' | 'choice' | 'multi' | 'slider' | 'switch'; of?: string[]; hint?: string; needed?: boolean; tall?: boolean; max?: number; min?: number; ok?: RegExp; bad?: string; def?: unknown }
interface Book { title: string; icon: string; empty: string; add: string; asks: Ask[]; max: number; /** It does something only Jarvis can do. */ idle?: boolean; switch?: boolean; /** One of them is in use. */ one?: string; /** A press runs it, and changing it is one of its actions. */ run?: string; section?: string; name?: (v: Vals, on: boolean) => string; note?: (v: Vals, on: boolean) => string; /** Not to be read while it is on. */ sealed?: boolean; /** One more thing to do with a record: what it is called and what it leaves behind. With `tap` a press on the row does it. */ more?: { word: string; do: (v: Vals) => Vals; tap?: boolean }; /** What its Copy button copies. */ copy?: string; share?: (v: Vals) => number; good?: (v: Vals) => boolean; /** Stands over the list. */ top?: (l: Rec[]) => unknown[]; value?: (v: Vals) => string; check?: (v: Vals) => [string, string] | null; ready?: { tab: string; items: () => { title: string; note: string; v: Vals }[] } }
interface Wait { title: string; icon: string; empty: string; intro?: string; section?: string; acts?: string[] }

const Http = /^https?:\/\/[^\s]+$/i, str = (v: unknown) => typeof v === 'string' ? v : v == null ? '' : String(v), arr = (v: unknown) => Array.isArray(v) ? v.map(str) : [];
const num = (v: unknown) => Number(v).toLocaleString(getLang() === 'bn' ? 'bn-BD' : 'en-US', { maximumFractionDigits: 2 });
const names = (keys: unknown) => arr(keys).map(k => tx(k)).join(', ');
const days = () => [0, 1, 2, 3, 4, 5, 6].map(d => new Date(2026, 1, 1 + d).toLocaleDateString(getLang() === 'bn' ? 'bn-BD' : 'en-GB', { weekday: 'long' }));
const day = (k: unknown) => days()[Number(str(k).slice(1))] ?? '';
const label = (k: string) => /^d[0-6]$/.test(k) ? day(k) : tx(k);
const perms = () => all('skills.perm.').filter(k => k !== 'skills.perm.none');

const Leave = 'nx.leave', proto = (name: string, note: string, v: Vals) => ({ title: tx(name), note: tx(note), v: { name: tx(name), colour: Leave, sound: Leave, motion: Leave, effect: Leave, notices: Leave, cockpit: Leave, timer: Leave, windows: [], clear: false, ...v } });
const guard = (kind: string, limit: number, minutes: number) => ({ title: tx(kind), note: NX.f.rule(limitText(kind, limit), minutes), v: { kind, limit, minutes } });
const limitText = (kind: string, n: unknown) => kind === 'nx.g_net' ? '' : `${/disk|battery/.test(kind) ? '≤' : '≥'} ${n}${kind === 'nx.g_heat' ? ' °C' : kind === 'nx.g_disk' ? ' GB' : ' %'}`;
const BOOKS: Record<string, Book> = {
  protocols: { title: 'nx.protocols', icon: 'action', empty: 'nx.noProtocols', add: 'nx.newProtocol', max: 40, run: 'nx.run', note: v => [v.colour, v.sound, v.motion, v.notices, v.timer].map(str).filter(k => k && k !== Leave).map(k => tx(k)).concat(names(v.windows), v.at ? `${S.clock(new Date('2000-01-01T' + v.at))}${arr(v.on).length ? ` (${arr(v.on).map(day).join(', ')})` : ''}` : '').filter(Boolean).join('  ·  '),
    asks: [{ id: 'name', label: 'nx.name', needed: true, max: 40 }, { id: 'colour', label: 'nx.colour', kind: 'choice', of: [Leave, 'nx.c_blue', 'nx.c_gold', 'nx.c_emerald', 'nx.c_violet', 'nx.c_pink', 'nx.c_crimson'] }, { id: 'sound', label: 'nx.sound', kind: 'choice', of: [Leave, 'nx.silent', 'nx.audible'] }, { id: 'motion', label: 'nx.motion', kind: 'choice', of: [Leave, 'nx.calm', 'nx.lively'] }, { id: 'effect', label: 'nx.effect', kind: 'choice', of: [Leave, ...EFFECTS.map(e => 'nx.fx_' + e)] }, { id: 'notices', label: 'nx.notices', kind: 'choice', of: [Leave, 'nx.held', 'nx.shown'] }, { id: 'cockpit', label: 'nx.cockpit', kind: 'choice', of: [Leave, 'nx.opened'] }, { id: 'clear', label: 'nx.clear', kind: 'switch' },
      { id: 'windows', label: 'nx.windows', kind: 'multi', of: ['tasks', 'notices', 'network', 'device', 'media', 'apps', 'n__notes', 'n__briefing', 'n__guards', 'n__focus', 'n__clock', 'n__blackbox', 'n__calendar', 'n__missions', 'n__scan', 'n__week', 'n__habits', 'n__trends'].map(x => 'nx.w_' + x) }, { id: 'timer', label: 'nx.timer', kind: 'choice', of: [Leave, 'nx.t25', 'nx.t50'] }, { id: 'at', label: 'nx.byItself', kind: 'time' }, { id: 'on', label: 'nx.onDays', kind: 'multi', of: ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6'] }],
    ready: { tab: 'nx.ready', items: () => [proto('nx.p_focus', 'nx.d_focus', { colour: 'nx.c_blue', notices: 'nx.held', motion: 'nx.calm', clear: true, windows: ['nx.w_tasks'], timer: 'nx.t50' }), proto('nx.p_night', 'nx.d_night', { colour: 'nx.c_crimson', sound: 'nx.silent', motion: 'nx.calm', notices: 'nx.held' }), proto('nx.p_war', 'nx.d_war', { cockpit: 'nx.opened', motion: 'nx.lively', effect: 'nx.fx_pulse', sound: 'nx.audible', windows: ['nx.w_device', 'nx.w_network', 'nx.w_n__guards'] }), proto('nx.p_ghost', 'nx.d_ghost', { clear: true, sound: 'nx.silent', notices: 'nx.held', motion: 'nx.calm' }), proto('nx.p_dawn', 'nx.d_dawn', { colour: 'nx.c_gold', sound: 'nx.audible', motion: 'nx.lively', effect: 'nx.fx_scan', notices: 'nx.shown', cockpit: 'nx.opened', windows: ['nx.w_n__briefing'] })] } },
  guards: { title: 'nx.guards', icon: 'eye', empty: 'nx.noGuards', add: 'nx.newGuard', max: 20, switch: true, name: v => tx(str(v.kind)), note: v => NX.f.rule(limitText(str(v.kind), v.limit), Number(v.minutes)).replace(/^, /, ''),
    asks: [{ id: 'kind', label: 'nx.kind', kind: 'choice', of: Guards }, { id: 'limit', label: 'nx.limit', kind: 'number', def: '90', needed: true }, { id: 'minutes', label: 'nx.minutes', kind: 'slider', min: 0, max: 30, def: 2 }], check: v => Number(v.limit) >= 1 && Number(v.limit) <= 1e5 ? null : ['limit', 'nx.badLimit'],
    ready: { tab: 'nx.standard', items: () => [guard('nx.g_heat', 85, 1), guard('nx.g_disk', 5, 0), guard('nx.g_ram', 92, 3), guard('nx.g_cpu', 95, 10), guard('nx.g_battery', 15, 0), guard('nx.g_net', 1, 1)] } },
  letters: { title: 'nx.letters', icon: 'mail', empty: 'nx.noLetters', add: 'nx.newLetter', max: 200, name: (v, on) => on ? `${NX.f.sealed}: ${v.date}` : str(v.text), note: (v, on) => on ? '' : str(v.date), sealed: true,
    asks: [{ id: 'text', label: 'nx.text', kind: 'long', tall: true, needed: true, max: 4000 }, { id: 'date', label: 'nx.date', kind: 'date', needed: true }, { id: 'time', label: 'nx.time', kind: 'time', def: '09:00' }], check: v => new Date(`${v.date}T${v.time || '09:00'}`).getTime() > Date.now() ? null : ['date', 'nx.past'] },
  goals: { title: 'nx.goals', icon: 'target', empty: 'nx.noGoals', add: 'nx.newGoal', max: 100, more: { word: 'nx.plusOne', do: v => ({ ...v, now: String(Number(v.now || 0) + 1) }) }, share: v => Math.min(1, Math.max(0, Number(v.now || 0) / Number(v.target))), good: v => Number(v.now || 0) >= Number(v.target), value: v => `${Math.round(Number(v.now || 0) / Number(v.target) * 100)} %`, note: v => [`${num(v.now || 0)} / ${num(v.target)} ${str(v.unit)}`.trim(), v.date ? S.day(new Date(str(v.date) + 'T12:00')) : ''].filter(Boolean).join('  ·  '),
    asks: [{ id: 'name', label: 'nx.name', needed: true, max: 80 }, { id: 'target', label: 'nx.target', kind: 'number', needed: true, def: '100' }, { id: 'now', label: 'nx.soFar', kind: 'number', def: '0' }, { id: 'unit', label: 'nx.unit', hint: 'nx.unitHint', max: 16 }, { id: 'date', label: 'nx.byDay', kind: 'date' }], check: v => Number(v.target) > 0 ? Number(v.now || 0) >= 0 ? null : ['now', 'nx.badAmount'] : ['target', 'nx.badAmount'] },
  missions: { title: 'nx.missions', icon: 'layout', empty: 'nx.noMissions', add: 'nx.newMission', max: 100, more: { word: 'nx.stepDone', do: v => ({ ...v, steps: tickStep(v.steps) }) }, share: v => { const l = stepsOf(v.steps); return l.filter(s => s.done).length / l.length; }, good: v => !nextStep(v.steps), value: v => { const l = stepsOf(v.steps); return `${l.filter(s => s.done).length} / ${l.length}`; }, note: v => [nextStep(v.steps) || NX.f.allDone, v.date ? S.day(new Date(str(v.date) + 'T12:00')) : ''].filter(Boolean).join('  ·  '),
    asks: [{ id: 'name', label: 'nx.name', needed: true, max: 80 }, { id: 'steps', label: 'nx.stepsOf', kind: 'long', hint: 'nx.stepsHint', needed: true, tall: true, max: 4000 }, { id: 'date', label: 'nx.byDay', kind: 'date' }] },
  habits: { title: 'nx.habits', icon: 'tick', empty: 'nx.noHabits', add: 'nx.newHabit', max: 40, more: { word: 'nx.doneToday', tap: true, do: v => { const d = iso(Date.now()), l = arr(v.days); return { ...v, days: l.includes(d) ? l.filter(x => x !== d) : [...l, d].slice(-800) }; } }, good: v => arr(v.days).includes(iso(Date.now())), value: v => NX.f.daysRun(streak(v.days)), note: v => weekdayDots(v.days),
    asks: [{ id: 'name', label: 'nx.name', hint: 'nx.habitHint', needed: true, max: 80 }] },
  money: { title: 'nx.money', icon: 'number', empty: 'nx.noMoney', add: 'nx.newMoney', max: 3000, good: v => v.kind === 'nx.earned', value: v => `${v.kind === 'nx.earned' ? '+' : '−'}${num(v.amount)}`, note: v => [S.day(new Date(str(v.date) + 'T12:00')), str(v.group)].filter(Boolean).join('  ·  '),
    top: l => { if (!l.length) return []; const m = iso(Date.now()).slice(0, 7), of = (month: string, kind: string) => l.filter(r => r.v.kind === kind && str(r.v.date).startsWith(month)).reduce((s, r) => s + Number(r.v.amount), 0), out = of(m, 'nx.spent'), got = of(m, 'nx.earned'), [y, mm] = m.split('-').map(Number), last = [5, 4, 3, 2, 1, 0].map(k => iso(new Date(y, mm - 1 - k, 15)).slice(0, 7));
      return [{ type: 'facts', key: 'sum', tiles: true, items: [{ label: NX.f.monthOut, value: num(out) }, { label: NX.f.monthIn, value: num(got), tone: 'good' }, { label: NX.f.left, value: num(got - out), tone: got < out ? 'warn' : 'normal' }] }, { type: 'chart', key: 'months', style: 'bars', label: NX.f.spentMonths, text: `${monthName(last[0])} – ${monthName(last[5])}`, values: last.map(x => of(x, 'nx.spent')) }]; },
    asks: [{ id: 'what', label: 'nx.what', needed: true, max: 80 }, { id: 'amount', label: 'nx.amount', kind: 'number', needed: true }, { id: 'kind', label: 'nx.kindOf', kind: 'choice', of: ['nx.spent', 'nx.earned'] }, { id: 'group', label: 'nx.group', hint: 'nx.groupHint', max: 30 }, { id: 'date', label: 'nx.onDay', kind: 'date', needed: true, get def() { return iso(Date.now()); } }], check: v => Number(v.amount) > 0 && Number(v.amount) < 1e12 ? null : ['amount', 'nx.badAmount'] },
  journal: { title: 'nx.journal', icon: 'text', empty: 'nx.noJournal', add: 'nx.newJournal', max: 3000, name: v => str(v.text).replace(/\s+/g, ' ').slice(0, 90), note: v => S.day(new Date(str(v.date) + 'T12:00')), value: v => v.mood ? tx(str(v.mood)) : '', good: v => v.mood === 'nx.m_great',
    top: l => { const d = l.filter(r => r.v.mood).sort((a, b) => str(a.v.date).localeCompare(str(b.v.date))).slice(-14); return d.length < 2 ? [] : [{ type: 'chart', key: 'mood', style: 'line', label: NX.f.mood, text: `${NX.f.m_bad} – ${NX.f.m_great}`, max: 5, keep: d.length, values: d.map(r => Moods.indexOf(str(r.v.mood)) + 1) }]; },
    asks: [{ id: 'text', label: 'nx.journalText', kind: 'long', tall: true, needed: true, max: 8000 }, { id: 'mood', label: 'nx.mood', kind: 'choice', of: ['nx.m_ok', 'nx.m_great', 'nx.m_good', 'nx.m_low', 'nx.m_bad'] }, { id: 'date', label: 'nx.onDay', kind: 'date', needed: true, get def() { return iso(Date.now()); } }] },
  snippets: { title: 'nx.snippets', icon: 'code', empty: 'nx.noSnippets', add: 'nx.newSnippet', max: 300, copy: 'text', note: v => str(v.text).replace(/\s+/g, ' ').slice(0, 160),
    asks: [{ id: 'name', label: 'nx.name', needed: true, max: 80 }, { id: 'text', label: 'nx.words', kind: 'long', tall: true, needed: true, max: 8000 }] },
  notes: { title: w('nav.notes'), icon: 'text', empty: w('notes.empty'), add: w('notes.new'), max: 500, note: v => str(v.text).replace(/\s+/g, ' ').slice(0, 160),
    asks: [{ id: 'title', label: w('notes.title'), hint: w('notes.titlePlaceholder'), max: 120 }, { id: 'text', label: w('notes.text'), kind: 'long', tall: true, max: 8000 }], check: v => str(v.title).trim() || str(v.text).trim() ? null : ['title', w('notes.writeFirst')] },
  routines: { title: w('routines.title'), icon: 'clock', empty: w('routines.empty'), add: w('routines.new'), max: 30, idle: true, switch: true,
    asks: [{ id: 'name', label: w('routines.name'), hint: w('routines.namePh'), needed: true, max: 80 }, { id: 'kind', label: w('routines.kind'), kind: 'choice', of: [w('routines.kindPrompt'), w('routines.kindWatch')] }, { id: 'prompt', label: w('routines.prompt'), kind: 'long', hint: w('routines.promptPh'), max: 1000 }, { id: 'url', label: w('routines.url'), hint: w('routines.urlPh'), max: 300, ok: Http, bad: w('routines.err.url') },
      { id: 'when', label: w('routines.when'), kind: 'choice', of: [w('routines.sDaily'), w('routines.sWeekdays'), w('routines.sWeekly'), w('routines.sHours'), w('routines.sOnce')] }, { id: 'time', label: w('routines.at'), kind: 'time', def: '08:00' }, { id: 'day', label: w('routines.day'), kind: 'choice', of: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd0'] }, { id: 'date', label: w('routines.onDate'), kind: 'date' }, { id: 'every', label: w('routines.every'), kind: 'slider', min: 1, max: 24, def: 4 },
      { id: 'deliver', label: w('routines.deliver'), kind: 'multi', of: [w('routines.dDesktop'), w('routines.dChat'), w('routines.dPhone')], def: ['routines.dDesktop'] }, { id: 'include', label: w('routines.include'), kind: 'multi', of: [w('routines.include.calendar'), w('routines.include.mail'), w('routines.include.reminders')] }],
    check: v => v.kind === 'routines.kindWatch' ? str(v.url) ? late(v) : ['url', w('routines.err.url')] : str(v.prompt).trim() ? late(v) : ['prompt', w('routines.err.prompt')],
    note: v => v.when === 'routines.sHours' ? `${tx('routines.every')}: ${v.every}` : [v.when === 'routines.sWeekly' ? day(v.day) : v.when === 'routines.sOnce' ? str(v.date) : tx(str(v.when)), str(v.time)].filter(Boolean).join(', '),
    ready: { tab: w('routines.briefName'), items: () => [{ title: tx('routines.briefName'), note: tx('routines.briefPrompt'), v: { name: tx('routines.briefName'), kind: 'routines.kindPrompt', prompt: tx('routines.briefPrompt'), when: 'routines.sDaily', time: '08:00', every: 4, deliver: ['routines.dDesktop'], include: ['routines.include.calendar', 'routines.include.mail', 'routines.include.reminders'] } }] } },
  skills: { title: w('nav.skills'), icon: 'action', empty: w('skills.empty'), add: w('skills.new'), max: 200, idle: true, switch: true, note: v => str(v.description), value: v => names(v.permissions).slice(0, 60),
    asks: [{ id: 'name', label: w('routines.name'), hint: w('teach.nameHint'), needed: true, max: 60, ok: /[\p{L}\p{N}]/u, bad: w('skills.err.nameChars') }, { id: 'description', label: w('skills.description'), hint: w('skills.descriptionPlaceholder'), needed: true, max: 300 }, { id: 'whenToUse', label: w('skills.whenToUse'), hint: w('skills.whenPlaceholder'), max: 300 }, { id: 'content', label: w('skills.instructions'), kind: 'long', tall: true, hint: w('skills.instructionsPlaceholder'), needed: true, max: 8000 }, { id: 'permissions', label: w('skills.mayDo'), kind: 'multi', get of() { return perms(); } }, { id: 'version', label: w('skills.version'), max: 20, def: '1.0.0', ok: /^\d+(\.\d+){0,2}$/ }],
    ready: { tab: w('skills.starters'), items: () => STARTERS.map(s => ({ title: s.name, note: s.description, v: { ...s, permissions: s.permissions.map(p => 'skills.perm.' + p) } })) } },
  characters: { title: w('nav.character'), icon: 'chat', empty: w('char.createHint'), add: w('char.newTitle'), max: 24, idle: true, one: w('char.active'), section: 'voice', note: v => str(v.prompt).replace(/\s+/g, ' ').slice(0, 160), value: v => tx(str(v.gender)),
    asks: [{ id: 'name', label: w('routines.name'), hint: w('char.placeholderName'), needed: true, max: 40, ok: /\p{L}\p{M}*\p{L}/u, bad: w('char.errName') }, { id: 'gender', label: w('char.voice'), kind: 'choice', of: [w('char.tabMale'), w('char.tabFemale')] }, { id: 'callsYou', label: w('char.callsYou'), hint: w('char.callsYouPlaceholder'), max: 40 }, { id: 'prompt', label: w('char.prompt'), kind: 'long', tall: true, hint: w('char.promptPlaceholder'), needed: true, max: 4000, ok: /^[\s\S]{20,}$/, bad: w('char.errPrompt') }, { id: 'awareness', label: w('char.awareness'), kind: 'long', hint: w('char.awarenessPlaceholder'), max: 4000 }, { id: 'tools', label: w('char.toolsTitle'), kind: 'multi', get of() { return all('char.tool.'); } }],
    ready: { tab: w('char.templates'), items: () => PRESETS.map(p => ({ title: tx(p.name), note: tx('char.tagline.' + p.id), v: { name: p.name, gender: p.gender === 'male' ? 'char.tabMale' : 'char.tabFemale', prompt: p.prompt, awareness: p.awareness, tools: all('char.tool.') } })) } },
  people: { title: w('people.nav'), icon: 'phone', empty: w('people.intro'), add: w('people.add'), max: 50, idle: true, switch: true, section: 'people', note: v => [str(v.nickname), str(v.relationship), str(v.style)].filter(Boolean).join('  ·  '), value: v => tx(str(v.role)),
    asks: [{ id: 'name', label: w('people.f.name'), needed: true, max: 60 }, { id: 'nickname', label: w('people.f.nickname'), max: 40 }, { id: 'birthday', label: 'nx.birthday', kind: 'date' }, { id: 'relationship', label: w('people.f.relationship'), max: 40 }, { id: 'role', label: w('people.f.role'), kind: 'choice', of: [w('people.role.family'), w('people.role.trusted'), w('people.role.guest'), w('people.role.admin'), w('people.role.owner')] }, { id: 'language', label: w('people.f.language'), kind: 'choice', of: [w('people.lang.same'), w('people.lang.bn'), w('people.lang.en')] }, { id: 'style', label: w('people.f.style'), hint: w('people.f.styleHint'), max: 200 }] },
  workspaces: { title: w('ws.tabs'), icon: 'layout', empty: w('ws.noneOpen'), add: w('ws.new'), max: 30, idle: true, note: v => names(v.panels), value: v => tx(str(v.template)),
    asks: [{ id: 'name', label: w('ws.renameLabel'), needed: true, max: 60 }, { id: 'template', label: w('ws.setUp'), kind: 'choice', of: [w('ws.tpl.general'), w('ws.tpl.research'), w('ws.tpl.coding'), w('ws.tpl.map'), w('ws.tpl.monitoring')] }, { id: 'panels', label: w('ws.addPanel'), kind: 'multi', get of() { return all('ws.panel.'); } }],
    ready: { tab: w('char.templates'), items: () => ([['general', ['visual']], ['research', ['research', 'visual']], ['coding', ['files', 'tasks']], ['map', ['map', 'research']], ['monitoring', ['monitoring', 'tasks']]] as [string, string[]][]).map(([t, p]) => ({ title: tx('ws.tpl.' + t), note: tx(`ws.tpl.${t}Hint`), v: { name: tx('ws.tpl.' + t), template: 'ws.tpl.' + t, panels: p.map(x => 'ws.panel.' + x) } })) } },
  situations: { title: w('cr.title'), icon: 'bell', empty: w('cr.hint'), add: w('common.add'), max: 100, idle: true, switch: true, note: v => tx(str(v.when)) + (v.app ? `  ·  ${v.app}` : ''),
    asks: [{ id: 'text', label: w('notes.text'), needed: true, max: 200 }, { id: 'when', label: w('routines.when'), kind: 'choice', of: [w('cr.back'), w('cr.callEnd'), w('cr.app')] }, { id: 'app', label: w('ws.mon.activeApp'), max: 60 }] },
  connectors: { title: w('conn.nav'), icon: 'link', empty: w('conn.none'), add: w('conn.add'), max: 30, idle: true, switch: true, section: 'connectors', note: v => v.kind === 'conn.kindLocal' ? `${v.command} ${v.args}`.trim() : str(v.url), value: v => tx(str(v.policy)),
    asks: [{ id: 'name', label: w('conn.name'), needed: true, max: 60 }, { id: 'kind', label: w('conn.kind'), kind: 'choice', of: [w('conn.kindRemote'), w('conn.kindLocal')] }, { id: 'url', label: w('conn.url'), hint: w('conn.urlHint'), max: 300, ok: /^(https:\/\/[^\s]+|http:\/\/(localhost|127\.0\.0\.1)([:/][^\s]*)?)$/i, bad: w('conn.urlHint') }, { id: 'command', label: w('conn.command'), hint: 'npx, uvx, node, python', max: 200 }, { id: 'args', label: w('conn.args'), hint: w('conn.argsHint'), max: 400 }, { id: 'policy', label: w('conn.policy'), kind: 'choice', of: [w('conn.policy.ask'), w('conn.policy.reads'), w('conn.policy.all')] }],
    check: v => v.kind === 'conn.kindLocal' ? str(v.command).trim() ? null : ['command', w('conn.commandHint')] : str(v.url) ? null : ['url', w('conn.urlHint')] },
  places: { title: w('geo.places'), icon: 'network', empty: w('geo.none'), add: w('geo.savePlace'), max: 200, section: 'map', note: v => `${v.lat}, ${v.lon}`,
    top: l => l.length ? [{ type: 'map', key: 'map', high: 220, points: l.map(r => ({ id: r.id, label: str(r.v.name), lat: Number(r.v.lat), lon: Number(r.v.lon) })) }] : [],
    asks: [{ id: 'name', label: w('routines.name'), needed: true, max: 60 }, { id: 'lat', label: 'nx.lat', kind: 'number', needed: true }, { id: 'lon', label: 'nx.lon', kind: 'number', needed: true }],
    check: v => Math.abs(Number(v.lat)) > 90 ? ['lat', '-90 … 90'] : Math.abs(Number(v.lon)) > 180 ? ['lon', '-180 … 180'] : null },
};
function late(v: Vals): [string, string] | null {
  if (v.when === 'routines.sHours') return null; if (!/^\d\d:\d\d$/.test(str(v.time))) return ['time', w('routines.err.schedule_time')]; if (v.when !== 'routines.sOnce') return null;
  const t = new Date(`${v.date}T${v.time}`).getTime(); return !Number.isFinite(t) ? ['date', w('routines.err.schedule_at')] : t < Date.now() ? ['date', w('routines.err.schedule_past')] : t > Date.now() + 366 * 86400_000 ? ['date', w('routines.err.schedule_far')] : null;
}

const WAITS: Record<string, Wait> = {
  agents: { title: 'nx.agents', icon: 'layout', empty: w('ws.tasks.none') },
  mail: { title: w('mail.title'), icon: 'mail', empty: w('mail.notConnected'), intro: w('mail.intro'), section: 'mail', acts: [w('mail.connect')] },
  world: { title: w('world.title'), icon: 'network', empty: w('world.tellBody'), intro: w('explore.s.world.b'), section: 'profile' },
  browser: { title: w('br.set.title'), icon: 'window', empty: w('br.noTab'), section: 'safety', acts: [w('br.newTab')] },
  home: { title: w('shome.title'), icon: 'settings', empty: w('shome.notConnected'), intro: w('shome.intro'), section: 'home', acts: [w('shome.test')] },
  boards: { title: w('boards.title'), icon: 'processor', empty: w('boards.none'), section: 'devices', acts: [w('boards.add')] },
  phone: { title: w('settings.nav.phone'), icon: 'phone', empty: w('dev.none'), intro: w('explore.s.remote.b'), section: 'phone', acts: [w('phone.start')] },
  billing: { title: w('bill.setTitle'), icon: 'number', empty: w('bill.navNote'), section: 'billing', acts: [w('bill.title')] },
  visual: { title: w('explore.s.visual.t'), icon: 'picture', empty: w('visual.emptyHint'), intro: w('visual.empty') },
  images: { title: w('images.set.title'), icon: 'colour', empty: w('images.set.intro'), section: 'brain' },
  photos: { title: w('photos.title'), icon: 'picture', empty: w('photos.empty'), section: 'memory' },
  meeting: { title: w('meet.prepTitle'), icon: 'mic', empty: w('meet.set.hint'), intro: w('meet.prepWhat'), section: 'voice', acts: [w('meet.set.startNow')] },
  teach: { title: w('teach.title'), icon: 'video', empty: w('teach.noDrafts'), intro: w('teach.intro'), section: 'teach', acts: [w('teach.start')] },
  interpreter: { title: w('interp.flag'), icon: 'sound', empty: w('interp.startHint'), section: 'voice', acts: [w('skills.turnOn')] },
  documents: { title: w('mydocs.title'), icon: 'folder', empty: w('mydocs.noFolders'), intro: w('mydocs.intro'), section: 'brain', acts: [w('mydocs.reindex')] },
  memory: { title: w('nav.memory'), icon: 'drive', empty: w('memory.empty.current'), intro: w('explore.s.memory.b'), section: 'memory' },
  awareness: { title: w('whatsnew.awareness.t'), icon: 'eye', empty: w('aware.emptyOff'), intro: w('aware.stayHint'), acts: [w('aware.stay')] },
  self: { title: w('self.title'), icon: 'eye', empty: w('pageStrings.stateOff'), intro: w('pageStrings.intro'), section: 'brain' },
  chats: { title: w('history.panel'), icon: 'chat', empty: w('history.earlierEmpty') },
  alerts: { title: w('nr.live.title'), icon: 'bell', empty: w('nr.apps.none'), section: 'notify' },
  console: { title: w('console.title'), icon: 'code', empty: w('console.empty'), intro: w('console.privacy') },
  logs: { title: w('logs.title'), icon: 'list', empty: w('logs.empty') },
  tools: { title: w('tools.title'), icon: 'package', empty: w('tools.none') },
};
const Groups: string[][] = ([['say', 'protocols', 'briefing', 'week', 'scan', 'guards', 'focus', 'clock', 'trends', 'letters', 'blackbox', 'vault', 'agents'], ['calendar', 'missions', 'goals', 'habits', 'money', 'journal', 'snippets', 'sketch', 'notes', 'routines', 'skills', 'characters', 'people', 'workspaces', 'situations'], ['mail', 'world', 'browser', 'places', 'home', 'connectors', 'boards', 'phone', 'billing'], ['visual', 'images', 'photos', 'meeting', 'teach', 'interpreter', 'documents'], ['status', 'problems', 'memory', 'awareness', 'self', 'chats', 'alerts', 'console', 'logs', 'tools', 'news']] as string[][]).map(g => g.filter(pageHere));
const News = ['themes', 'explore', 'awareness', 'todos', 'gesture', 'history', 'chat', 'desktop', 'logs', 'profile'];

const Own: Record<string, [string, string]> = { briefing: ['nx.briefing', 'text'], week: ['nx.week', 'number'], say: ['nx.say', 'chat'], calendar: ['nx.calendar', 'calendar'], trends: ['nx.trends', 'processor'], scan: ['nx.scan', 'tick'], sketch: ['nx.sketch', 'picture'], problems: ['nx.problems', 'bell'], vault: ['nx.vault', 'drive'], focus: ['nx.focus', 'clock'], clock: ['nx.clock', 'clock'], blackbox: ['nx.blackbox', 'drive'] };
/** What stands before the core's own windows in the list. */
const CoreIcons: Record<string, string> = { tasks: 'tick', promises: 'chat', routines: 'clock', calendar: 'calendar', mail: 'mail', news: 'page', reminders: 'bell', home: 'network', health: 'processor' };
const Before = 'n-', titleOf = (id: string) => Own[id] ? tx(Own[id][0]) : id === 'status' ? tx(w('nav.status')) : id === 'news' ? tx(w('whatsnew.title')) : tx((BOOKS[id] ?? WAITS[id]).title), iconOf = (id: string) => Own[id] ? Own[id][1] : id === 'status' ? 'tick' : id === 'news' ? 'page' : (BOOKS[id] ?? WAITS[id]).icon;
/** The ids start with "n-", so a core's own window called "mail" keeps its name. */
export const PAGE_IDS = ['nemesis', ...Groups.flat().map(id => Before + id)];
export const pageTitle = (id: string) => id === 'nemesis' ? NX.all : PAGE_IDS.includes(id) ? titleOf(id.slice(2)) : undefined;

/** The records of one book, on this computer only. */
export class Shelf {
  list: Rec[] = [];
  constructor(readonly key: string) { try { const l = JSON.parse(localStorage.getItem(key) ?? '[]'); if (Array.isArray(l)) this.list = l.filter(r => r && typeof r.id === 'string' && r.v && typeof r.v === 'object'); } catch { /* none */ } }
  /** Puts it down for good; when there is no room, what was there stays and the answer is false. */
  put(next: Rec[]) { try { localStorage.setItem(this.key, JSON.stringify(next)); this.list = next; return true; } catch { return false; } }
}
/** What the form gave, with choices as keys again. An error is [field, words]. */
export function read(b: Pick<Book, 'asks' | 'check'>, given: Vals): { v: Vals; wrong: [string, string] | null } {
  const v: Vals = {}; let wrong: [string, string] | null = null;
  for (const a of b.asks) {
    const g = given[a.id], back = (s: string) => a.of!.find(k => label(k) === s); v[a.id] = a.kind === 'choice' ? back(str(g)) ?? a.of![0] : a.kind === 'multi' ? arr(g).map(back).filter(Boolean) : typeof g === 'string' ? g.trim() : g ?? '';
    if (!wrong && a.ok && v[a.id] && !a.ok.test(str(v[a.id]))) wrong = [a.id, a.bad ? tx(a.bad) : NX.bad];
  }
  if (!wrong && b.check) { const c = b.check(v); if (c) wrong = [c[0], tx(c[1])]; } return { v, wrong };
}

export function pageModules(H: HubHost, again: (id: string) => void): Record<string, Module> {
  const out: Record<string, Module> = {}, say = (t: string, good = false) => H.toast(t, good ? 'good' : 'warn');
  const shelves = Object.fromEntries(Object.keys(BOOKS).map(id => [id, new Shelf('cockpit.features.' + id)]));
  const when = (t: number) => sameDay(t, Date.now()) ? S.clock(new Date(t)) : S.day(new Date(t));
  const peeks: Record<string, (rec: string) => void> = {};
  const future = new Future(H, shelves, again); future.peek = (book, rec) => { peeks[book]?.(rec); H.act('open.live:' + Before + book); }; future.titles = Object.fromEntries(Object.entries(BOOKS).map(([id, b]) => [id, (r: Rec) => ({ group: tx(b.title), title: (b.name ? b.name(r.v, r.on) : str(r.v[b.asks[0].id]) || str(r.v.text)).replace(/\s+/g, ' ').slice(0, 90), words: b.sealed && r.on ? '' : str(r.v.text || r.v.description || r.v.unit || r.v.group).replace(/\s+/g, ' ').slice(0, 200) })])); H.future = future; Object.assign(out, future.modules());
  for (const [id, b] of Object.entries(BOOKS)) {
    const me = Before + id, shelf = shelves[id]; let at = 'list', edit = '', turn = 0, held: Vals | null = null, wrong: [string, string] | null = null;
    peeks[id] = rec => { if (b.sealed && shelf.list.find(r => r.id === rec)?.on) show('list'); else show('edit', rec); };
    const show = (tab: string, rec = '') => { at = tab; edit = rec; turn++; held = null; wrong = null; again(me); }, keep = (next: Rec[]) => { const ok = shelf.put(next); if (!ok) say(NX.notKept); return ok; };
    const add = (v: Vals) => { if (shelf.list.length >= b.max) { say(NX.full); return ''; } const r: Rec = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: Date.now(), on: b.one ? shelf.list.length === 0 : true, v }; return keep([r, ...shelf.list]) ? r.id : ''; };
    const spec = () => {
      const rec = shelf.list.find(r => r.id === edit), v: Vals = held ?? rec?.v ?? {}, first = b.asks[0].id;
      return { id: me, title: tx(b.title), note: shelf.list.length ? String(shelf.list.length) : '', blocks: [
        { type: 'tabs', key: 'tab', on: at, items: [{ id: 'list', label: tx(b.title) }, { id: 'edit', label: rec ? tx(w('common.edit')) : NX.fresh }, ...(b.ready ? [{ id: 'ready', label: tx(b.ready.tab) }] : [])] },
        ...(b.top?.(shelf.list) ?? []).map(x => ({ ...(x as object), tab: 'list' })),
        { type: 'list', key: 'list', tab: 'list', press: true, find: true, rows: 6, lines: 2, icon: b.icon, empty: tx(b.empty), items: shelf.list.map(r => ({ id: r.id, icon: b.more?.tap && !b.good?.(r.v) ? 'ring' : b.icon, title: (b.name ? b.name(r.v, r.on) : str(r.v[first]) || str(r.v.text)).slice(0, 120), note: [b.note?.(r.v, r.on), id === 'notes' ? when(r.at) : ''].filter(Boolean).join('  ·  '), value: b.one && r.on ? tx(b.one) : id === 'guards' ? future.gaugeOf(r.v)?.now ?? '' : b.value?.(r.v) ?? '', tone: b.one && r.on ? 'accent' : b.switch && !r.on ? 'quiet' : b.good?.(r.v) ? 'good' : 'normal', ...(b.share ? { share: b.share(r.v) } : {}), ...(b.switch ? { on: r.on } : {}), acts: [...(b.more ? [{ id: 'more', label: tx(b.more.word) }] : []), ...(b.copy ? [{ id: 'copy', label: NX.f.copy, copy: str(r.v[b.copy]) }] : []), ...(b.run || b.more?.tap ? [{ id: 'edit', label: tx(w('common.edit')) }] : []), ...(b.one && !r.on ? [{ id: 'use', label: LX.use }] : []), { id: 'del', label: tx(w('common.delete')), confirm: NX.sure, tone: 'warn' }] })) },
        { type: 'form', key: `f${turn}`, tab: 'edit', submit: tx(w('common.save')), items: b.asks.map(a => { const x = v[a.id] ?? a.def, o = a.of?.map(label); return { id: a.id, label: tx(a.label), kind: a.kind ?? 'text', options: o, value: a.kind === 'choice' ? label(str(x) || a.of![0]) : a.kind === 'multi' ? arr(x).map(label) : a.kind === 'slider' ? Number(x) : a.kind === 'switch' ? x === true : str(x), hint: a.hint ? tx(a.hint).slice(0, 118) : '', needed: a.needed, max: a.max, min: a.min, tall: a.tall, error: wrong?.[0] === a.id ? wrong[1] : '' }; }) },
        ...(b.ready ? [{ type: 'list', key: 'ready', tab: 'ready', press: true, rows: 6, lines: 2, items: b.ready.items().map((r, i) => ({ id: 'r' + i, icon: b.icon, title: r.title, note: r.note })) }] : []),
        { type: 'buttons', key: 'do', tab: 'list', items: [{ id: 'new', label: tx(b.add), on: !shelf.list.length }, ...(b.section ? [{ id: 'set', label: NX.settings }] : [])] },
        { type: 'text', key: 'say', tone: 'quiet', text: b.idle ? NX.idle : NX.local }] };
    };
    out[me] = { every: 1e9, spec, press: (k, i, vals, act, on) => {
      const rec = shelf.list.find(r => r.id === i);
      if (k === 'tab') { if (i !== at) show(i); } else if (k === 'do') { if (i === 'new') show('edit'); else H.settings('n:' + b.section); }
      else if (k === 'list' && rec) {
        if (typeof on === 'boolean') { keep(shelf.list.map(r => r === rec ? { ...r, on } : r)); again(me); } else if (act === 'del') { keep(shelf.list.filter(r => r !== rec)); show('list'); }
        else if (act === 'use') { keep(shelf.list.map(r => ({ ...r, on: r === rec }))); show('list'); } else if (b.more && (act === 'more' || b.more.tap && !act)) { keep(shelf.list.map(r => r === rec ? { ...r, v: b.more!.do(r.v) } : r)); again(me); } else if (b.run && act !== 'edit') future.run(rec); else if (b.sealed && rec.on) say(`${NX.f.sealed}: ${rec.v.date}`); else show('edit', rec.id);
      } else if (k === 'ready') { const r = b.ready!.items()[Number(i.slice(1))], made = r && add(r.v); if (made) { show('edit', made); say(NX.copied, true); } }
      else if (i === 'submit' && vals) {
        const r = read(b, vals), old = shelf.list.find(x => x.id === edit); if (r.wrong) { held = r.v; wrong = r.wrong; turn++; again(me); say(r.wrong[1]); return; }
        if (old ? keep(shelf.list.map(x => x === old ? { ...x, at: Date.now(), v: { ...x.v, ...r.v } } : x)) : add(r.v)) { show('list'); say(tx(w('common.saved')), true); }
      }
    } };
  }
  for (const [id, p] of Object.entries(WAITS)) out[Before + id] = { every: 1e9,
    spec: () => ({ id: Before + id, title: tx(p.title), blocks: [...(p.intro ? [{ type: 'text', key: 'intro', text: tx(p.intro) }] : []), { type: 'list', key: 'list', rows: 3, icon: p.icon, empty: tx(p.empty), items: [] }, { type: 'buttons', key: 'do', items: [...(p.acts ?? []).map((a, i) => ({ id: 'a' + i, label: tx(a) })), ...(p.section ? [{ id: 'set', label: NX.settings }] : [])] }, { type: 'text', key: 'say', tone: 'quiet', text: NX.needs }] }),
    press: (_k, i) => { if (i === 'set') H.settings('n:' + p.section); else if (i[0] === 'a') say(NX.needs); } };

  // the state of things: what this computer can tell without Jarvis, and nothing more
  const checks = async () => {
    const r = await H.readings(), free = r?.drives.length ? Math.min(...r.drives.map(d => d.Total - d.Used)) / GB : null; let mic = ''; try { mic = (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state; } catch { /* the browser does not say */ }
    const row = (key: string, value: string, tone: string) => ({ label: tx(key), value, tone }), net = navigator.onLine, l = H.link();
    return [{ label: NX.brand, value: tx(l === 'online' ? w('core.idle') : w('status.offline')), tone: l === 'online' ? 'good' : 'warn' }, row(w('doctor.id.network'), net ? NX.yes : NX.no, net ? 'good' : 'warn'), ...(free == null ? [] : [row(w('doctor.id.disk'), NX.free(Math.round(free)), free < 2 ? 'warn' : 'good')]), ...(mic ? [row(w('doctor.id.microphone'), mic === 'granted' ? NX.yes : mic === 'denied' ? NX.no : NX.ask, mic === 'denied' ? 'warn' : 'normal')] : []),
      ...['skills', 'routines', 'notes', 'people'].map(id => ({ label: titleOf(id), value: String(shelves[id].list.length), tone: 'normal' }))];
  };
  out[Before + 'status'] = { every: 5000, spec: () => ({ id: Before + 'status', title: titleOf('status'), blocks: [{ type: 'facts', key: 'facts', items: [] }, { type: 'buttons', key: 'do', items: [{ id: 'link', label: NX.link }, { id: 'set', label: NX.settings }] }, { type: 'text', key: 'say', tone: 'quiet', text: NX.onlyPart }] }), look: async () => ({ blocks: { facts: { items: await checks() } } }), press: (_k, i) => { if (i === 'link') H.act('open.live:link'); else H.settings('n:about'); } };
  out[Before + 'news'] = { every: 1e9, spec: () => ({ id: Before + 'news', title: titleOf('news'), blocks: [{ type: 'doc', key: 'doc', high: 420, text: News.map(n => all('whatsnew.').includes(`whatsnew.${n}.b`) ? `## ${tx(`whatsnew.${n}.t`)}\n${tx(`whatsnew.${n}.b`)}` : '').filter(Boolean).join('\n\n') }] }) };
  out[Before + 'sketch'] = { every: 1e9, spec: () => ({}) };   // its own board (sketch.ts), opened by the hub
  out.nemesis = { every: 1e9, spec: () => ({ id: 'nemesis', title: NX.all, blocks: [{ type: 'tabs', key: 'tab', on: Inside ? 'core' : 't0', items: [...(Inside ? [{ id: 'core', label: NX.brand }] : []), ...Groups.map((g, i) => ({ id: 't' + i, label: NX.tabs[i], n: g.length })).filter(t => t.n).map(({ n: _n, ...t }) => t)] }, ...(Inside ? [{ type: 'list', key: 'core', tab: 'core', press: true, rows: 10, items: H.offers().map(o => ({ id: o.id, icon: CoreIcons[o.id.replace(/^[a-z]+-/, '')] ?? 'app', title: o.title })) }] : []), ...Groups.map((g, i) => ({ type: 'list', key: 'l' + i, tab: 't' + i, press: true, rows: 10, items: g.map(id => ({ id, icon: iconOf(id), title: titleOf(id), value: shelves[id]?.list.length ? String(shelves[id].list.length) : '' })) })), { type: 'buttons', key: 'do', items: [{ id: 'set', label: NX.settings }] }, ...(Inside ? [] : [{ type: 'text', key: 'say', tone: 'quiet', text: NX.apart }])] }),
    press: (k, i) => { if (k === 'tab') return; if (k === 'core') { H.act('show.core:' + i); return; } if (k === 'do') H.settings('n:brain'); else H.act('open.live:' + Before + i); } };
  return out;
}
