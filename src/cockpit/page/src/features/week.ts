// The last seven days beside the seven before them, counted from what was really kept: tasks ticked, focus, habits, money, the journal.
import { iso, shift } from './desk';
import type { Rec } from './pages';

export interface Kept { closed: { at: number; title: string }[]; focus: { at: number; min: number }[]; habits: Rec[]; money: Rec[]; journal: Rec[] }
export interface Sum { now: number; before: number }
export const Moods = ['nx.m_bad', 'nx.m_low', 'nx.m_ok', 'nx.m_good', 'nx.m_great'];
export function review(k: Kept, today = iso(Date.now())) {
  const days = [6, 5, 4, 3, 2, 1, 0].map(n => shift(today, -n)), prior = days.map(d => shift(d, -7)), ran = (h: Rec) => Array.isArray(h.v.days) ? h.v.days as string[] : [];
  const both = <T,>(l: T[], day: (x: T) => string, much: (x: T) => number): Sum => ({ now: l.reduce((s, x) => days.includes(day(x)) ? s + much(x) : s, 0), before: l.reduce((s, x) => prior.includes(day(x)) ? s + much(x) : s, 0) });
  const spent = k.money.filter(r => r.v.kind === 'nx.spent'), felt = k.journal.filter(r => days.includes(String(r.v.date))).map(r => Moods.indexOf(String(r.v.mood)) + 1).filter(n => n > 0);
  return { days, tasks: both(k.closed, x => iso(x.at), () => 1), perDay: days.map(d => k.closed.filter(x => iso(x.at) === d).length), focus: both(k.focus, x => iso(x.at), x => x.min), spent: both(spent, r => String(r.v.date), r => Number(r.v.amount) || 0),
    habits: k.habits.map(h => ({ id: h.id, name: String(h.v.name), n: ran(h).filter(d => days.includes(d)).length })).sort((a, b) => b.n - a.n), ticks: both(k.habits.flatMap(ran), d => d, () => 1),
    mood: felt.length ? Math.round(felt.reduce((a, b) => a + b) / felt.length) : 0, finished: k.closed.filter(x => days.includes(iso(x.at))).slice(-8).reverse() };
}
