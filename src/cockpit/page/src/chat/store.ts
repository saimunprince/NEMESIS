// Past chats, kept in this computer's own browser database and nowhere else.
export type State = 'waiting' | 'streaming' | 'done' | 'stopped' | 'failed' | 'unsent';
export interface Message { id: string; role: 'owner' | 'cockpit'; text: string; at: number; state: State; files?: { name: string; size: number }[]; step?: string; cards?: Card[] }
/** Something that came with a reply: a file it made, a picture, a memory it used. */
export interface Card { id: string; title: string; note: string; img: string; acts: { id: string; label: string }[] }
export interface Chat { id: string; title: string; used: number; messages: Message[]; /** Kept by the core, not here. */ far?: boolean }
let db: Promise<IDBDatabase | null> | null = null;
const opened = () => db ??= new Promise(ok => { try { const r = indexedDB.open('cockpit-chat', 1); r.onupgradeneeded = () => r.result.createObjectStore('chats', { keyPath: 'id' }); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); } catch { ok(null); } });
async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const d = await opened(); if (!d) return null;
  return new Promise(ok => { try { const r = f(d.transaction('chats', mode).objectStore('chats')); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); } catch (e) { console.warn('chat store', e); ok(null); } });
}
export const Store = {
  /** Newest first. */
  all: async (): Promise<Chat[]> => ((await run('readonly', s => s.getAll())) as Chat[] | null ?? []).sort((a, b) => b.used - a.used),
  put: (c: Chat) => run('readwrite', s => s.put(c)),
  remove: (id: string) => run('readwrite', s => s.delete(id)),
};
