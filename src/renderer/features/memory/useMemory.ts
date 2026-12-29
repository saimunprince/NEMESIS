import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { MemoryStatusOn, MemoryStatusResult } from '../../types/ipc';
import { applyFilter, errorOf, fromRecall, fromRow, listArgs, type Filter, type MemoryView } from './logic';

export type MemoryState =
  | { kind: 'loading' }
  | { kind: 'off'; reason: string }
  | { kind: 'error'; text: string }
  | { kind: 'ready'; status: MemoryStatusOn };

export interface SearchInfo {
  query: string;
  /** true when the meaning search (embeddings) helped. */
  semantic: boolean;
  /** Memory is paused: the search ran over the loaded list, word by word. */
  local: boolean;
}

function isOn(s: MemoryStatusResult): s is MemoryStatusOn {
  return Boolean(s && s.ok === true && 'enabled' in s && s.enabled === true);
}

/** The memory service as the page sees it: status, the current list, search, and refresh on change. */
export function useMemory(ipc: IpcClient) {
  const [state, setState] = useState<MemoryState>({ kind: 'loading' });
  const [filter, setFilter] = useState<Filter>('current');
  const [items, setItems] = useState<MemoryView[]>([]);
  const [listError, setListError] = useState('');
  const [search, setSearch] = useState<SearchInfo | null>(null);
  const [searching, setSearching] = useState(false);
  const latest = useRef({ filter, search });
  const seq = useRef(0);
  latest.current = { filter, search };

  const loadStatus = useCallback(async () => {
    const s = await ipc.invoke('memory:status');
    if (isOn(s)) setState({ kind: 'ready', status: s });
    else if (s && (s as { ok?: boolean }).ok === true) setState({ kind: 'off', reason: String((s as { reason?: string }).reason || '') });
    else {
      const r = s as { enabled?: boolean; reason?: string };
      if (r.enabled === false) setState({ kind: 'off', reason: String(r.reason || '') });
      else setState({ kind: 'error', text: errorOf(s, t('memory.readError')) });
    }
    return s;
  }, [ipc]);

  const loadList = useCallback(
    async (which: Filter) => {
      const mine = ++seq.current;
      // A search this list overtakes drops its own answer, so it can no longer end "searching" itself.
      setSearching(false);
      const res = await ipc.invoke('memory:list', listArgs(which));
      // A newer list or search was asked for meanwhile: its answer is the one to show.
      if (mine !== seq.current) return;
      if (res && res.ok === true) {
        setItems(applyFilter(res.items.map(fromRow), which));
        setListError('');
      } else {
        setItems([]);
        setListError(errorOf(res, t('memory.listError')));
      }
    },
    [ipc],
  );

  const runSearch = useCallback(
    async (query: string, paused: boolean) => {
      const q = query.trim();
      if (!q) {
        setSearch(null);
        await loadList(latest.current.filter);
        return;
      }
      const mine = ++seq.current;
      setSearching(true);
      try {
        if (paused) {
          // The service does not search while paused; look through what is listed instead.
          const res = await ipc.invoke('memory:list', listArgs('current'));
          if (mine !== seq.current) return;
          const words = q.toLowerCase().split(/\s+/).filter(Boolean);
          const all = res && res.ok === true ? res.items.map(fromRow) : [];
          setItems(all.filter((m) => words.every((w) => m.text.toLowerCase().includes(w))));
          setSearch({ query: q, semantic: false, local: true });
          setListError(res && res.ok === true ? '' : errorOf(res));
          return;
        }
        const res = await ipc.invoke('memory:recall', { query: q, kinds: ['memory'], k: 20, mind: 'voice' });
        if (mine !== seq.current) return;
        if (res && res.ok !== false && Array.isArray((res as { items?: unknown }).items)) {
          const found = ((res as { items: Parameters<typeof fromRecall>[0][] }).items).map(fromRecall).filter((m): m is MemoryView => m !== null);
          setItems(found);
          setSearch({ query: q, semantic: (res as { semantic?: boolean }).semantic === true, local: false });
          setListError('');
        } else {
          setItems([]);
          setSearch({ query: q, semantic: false, local: false });
          setListError(errorOf(res, t('memory.searchError')));
        }
      } finally {
        if (mine === seq.current) setSearching(false);
      }
    },
    [ipc, loadList],
  );

  const refresh = useCallback(async () => {
    const s = await loadStatus();
    const cur = latest.current;
    if (cur.search) await runSearch(cur.search.query, isOn(s) && s.paused);
    else await loadList(cur.filter);
  }, [loadStatus, loadList, runSearch]);

  useEffect(() => {
    void refresh();
    // The service broadcasts every change (a conversation saved something, an import finished…).
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = ipc.on('memory:event', () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 400);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipc]);

  const changeFilter = useCallback(
    (next: Filter) => {
      setFilter(next);
      setSearch(null);
      void loadList(next);
    },
    [loadList],
  );

  return { state, filter, items, listError, search, searching, changeFilter, runSearch, refresh, loadStatus };
}
