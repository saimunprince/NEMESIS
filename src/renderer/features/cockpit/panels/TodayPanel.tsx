/**
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project: the Today panel's measures are those of `Today` in
 * `src/Itachi.Spatial/Kinds.cs` (440 wide, rows from 60 down, the first title 24, the others 17.5,
 * the time 15.5 above the title, at least 170 high).
 */
import { useEffect, useState } from 'react';
import { dateFormat, language } from '../../../i18n';
import type { IpcClient } from '../../../services/ipc';
import { listTodoItems, type TodoItem } from '../../../services/personalData';
import { dueKind } from '../../../services/todos';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { ck } from '../strings';
import type { Slot } from './slot';

export const TODAY_W = 440;
/** How many rows the panel shows; the rest are on the to-do page. */
export const TODAY_ROWS = 4;

export interface TodayRow {
  id: string;
  title: string;
  /** The time it is due, "Overdue", or nothing for a whole-day item. */
  when: string;
  late: boolean;
}

/** The open to-dos due today or overdue, the overdue and the earliest first. */
export function todayRows(items: readonly TodoItem[], now = new Date()): TodayRow[] {
  const time = dateFormat({ hour: 'numeric', minute: '2-digit' });
  const rows: (TodayRow & { at: number })[] = [];
  for (const item of items) {
    const kind = dueKind({ id: item.id, title: item.title, focus: item.focus, dueAt: item.dueAt, allDay: item.allDay }, now);
    if (kind !== 'today' && kind !== 'overdue') continue;
    const at = item.dueAt ? Date.parse(item.dueAt) : 0;
    const late = kind === 'overdue';
    rows.push({ id: item.id, title: item.title, when: late ? ck('todayOverdue') : item.allDay || !item.dueAt ? '' : time.format(new Date(at)), late, at });
  }
  rows.sort((a, b) => Number(b.late) - Number(a.late) || a.at - b.at);
  return rows.map(({ at: _at, ...row }) => row);
}

/** Lines a title takes at its size in the panel (a count, not a measurement: the row clamps to it). */
const titleLines = (title: string, first: boolean): number => Math.max(1, Math.min(first ? 3 : 2, Math.ceil(title.length / (first ? 27 : 38))));

/** Where each row starts and how high it is, and the panel's height (ITACHI's `Build`). */
export function todayLayout(rows: readonly TodayRow[]): { rows: { y: number; lines: number }[]; height: number } {
  let y = 60;
  const out = rows.slice(0, TODAY_ROWS).map((row, i) => {
    const lines = titleLines(row.title, i === 0);
    const h = lines * (i === 0 ? 29 : 22) + 4 + (row.when ? 23 : 0);
    const at = { y, lines };
    y += h + (i === 0 ? 30 : 22);
    return at;
  });
  return { rows: out, height: Math.max(170, y + 18) };
}

export interface TodayData {
  rows: TodayRow[] | null;
  error: string;
}

/** The day's to-dos, read when shown and once a minute after. */
export function useToday(ipc: IpcClient | null, on: boolean): TodayData {
  const [data, setData] = useState<TodayData>({ rows: null, error: '' });
  useEffect(() => {
    if (!ipc || !on) return;
    let gone = false;
    const read = async () => {
      try {
        const got = await listTodoItems(ipc, 'open');
        if (gone) return;
        setData(got.ok ? { rows: todayRows(got.value), error: '' } : { rows: null, error: got.error || 'failed' });
      } catch (err) {
        if (!gone) setData({ rows: null, error: err instanceof Error ? err.message : 'failed' });
      }
    };
    void read();
    const timer = setInterval(() => void read(), 60000);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [ipc, on]);
  return data;
}

/** Today: what is due today, the first one large. Honest when the list is empty or could not be read. */
export function TodayPanel({ data, ...slot }: Slot & { data: TodayData }) {
  const title = ck('todayTitle');
  const rows = data.rows ?? [];
  const layout = todayLayout(rows);
  const more = rows.length - TODAY_ROWS;
  return (
    <Panel title={title} note={dateFormat({ weekday: 'short', day: 'numeric', month: 'short' }).format(new Date())} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      {data.rows === null && <p {...arrive(0.2, 'ck-hint ck-today-empty')}>{data.error ? ck('todayError') : ck('noReading')}</p>}
      {data.rows !== null && !rows.length && <p {...arrive(0.2, 'ck-hint ck-today-empty')}>{ck('todayNone')}</p>}
      {rows.slice(0, TODAY_ROWS).map((row, i) => (
        <div key={row.id} {...arrive(0.4 + i * 0.11, 'ck-today-row')} data-first={i === 0 ? 'true' : undefined} data-late={row.late ? 'true' : undefined} style={{ top: layout.rows[i].y }}>
          {row.when && <div className="ck-today-when">{row.when}</div>}
          <div className="ck-today-title" style={{ WebkitLineClamp: layout.rows[i].lines }} title={row.title}>
            {row.title}
          </div>
        </div>
      ))}
      {more > 0 && <p className="ck-hint ck-today-more">{ck('todayMore', { n: more })}</p>}
    </Panel>
  );
}
