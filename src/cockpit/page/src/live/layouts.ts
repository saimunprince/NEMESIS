// Arrangements of the cockpit the owner has named: what is open, what is pinned and where everything stands.
const Key = 'cockpit.layouts', Most = 24;
export interface Look { open: string[]; pins: string[]; kept: Record<string, number[]> }
export interface Arrangement extends Look { id: string; name: string; at: number }
export class Layouts {
  list: Arrangement[] = [];
  constructor() { try { const l = JSON.parse(localStorage.getItem(Key) ?? '[]'); if (Array.isArray(l)) this.list = l.filter(x => x && typeof x.id === 'string' && typeof x.name === 'string' && Array.isArray(x.open) && Array.isArray(x.pins) && x.kept && typeof x.kept === 'object').slice(0, Most); } catch { /* none */ } }
  private save() { try { localStorage.setItem(Key, JSON.stringify(this.list)); } catch (e) { console.warn('layouts', e); } }
  /** The same name is written over. Null without a name or when the list is full. */
  add(name: string, look: Look, now = Date.now()): Arrangement | null {
    name = name.trim().slice(0, 40); if (!name) return null; const old = this.list.find(x => x.name.toLowerCase() === name.toLowerCase()); if (!old && this.list.length >= Most) return null;
    const a = { ...look, id: old?.id ?? now.toString(36), name, at: now }; this.list = [a, ...this.list.filter(x => x !== old)]; this.save(); return a;
  }
  drop(id: string) { this.list = this.list.filter(x => x.id !== id); this.save(); }
}
