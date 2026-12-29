// Data shapes the panels show, ported from Mind/Scene.cs. Shared by every kind: add to it, never rewrite others' types.
// Times arrive as ISO strings over the wire (System.Text.Json writes DateTimeOffset that way), or as Date / epoch ms from local code.

export type When = string | number | Date;
/** Milliseconds since the epoch for any of the forms a time can arrive in. */
export const ms = (t: When): number => t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t);

// ---- Today (agenda + timeline) ----
export interface AgendaItem { Title: string; When: string | null; Note: string | null; Tone: string }
export const agendaItem = (Title: string, When: string | null = null, Note: string | null = null, Tone = 'normal'): AgendaItem => ({ Title, When, Note, Tone });
export interface Agenda { Items: AgendaItem[]; Heading: string | null }
export interface Mark { At: When; Until: When | null; Label: string; Tone: string }
export const mark = (At: When, Until: When | null, Label: string, Tone = 'normal'): Mark => ({ At, Until, Label, Tone });
export interface Timeline { From: When; To: When; Marks: Mark[] }

// ---- Knowledge (facts + portrait) ----
export interface FactItem { Label: string; Value: string }
export const factItem = (Label: string, Value: string): FactItem => ({ Label, Value });
export interface Facts { Items: FactItem[] }
/** Image: a path inside the cockpit's own media cache (a URL the renderer may load); never a remote address. */
export interface Portrait { Image: string; Name: string; Line: string | null; Credit: string }
export interface Headline { Text: string; Sub: string | null }

// ---- Guide (explainer) ----
/** Image: a path inside the cockpit's own media cache; never a remote address. */
export interface GuidePicture { Image: string; Line: string; Credit: string }
/** Label: what it is about; empty for a plain sentence. */
export interface GuideCard { Label: string; Text: string }
export interface GuideTab { Name: string; Cards: GuideCard[] }
/** A topic explained in pictures and short facts, sorted under tabs. Tab and Card say where the cockpit's pointer rests; -1 is nowhere. */
export interface Guide { Title: string; Line: string | null; Pictures: GuidePicture[]; Tabs: GuideTab[]; Tab: number; Card: number }
export const emptyGuide = (): Guide => ({ Title: '', Line: null, Pictures: [], Tabs: [], Tab: 0, Card: -1 });

// ---- The rest of Scene.cs: Comparison, Chart, Progress, Notice, Ask, and the Scene / Reply envelopes ----
export interface Comparison { Columns: string[]; Rows: string[][] }
export interface ChartPoint { Label: string; Value: number }
export interface Chart { Title: string; Points: ChartPoint[]; Unit: string | null }
export interface Progress { Label: string; Fraction: number }
export interface Notice { Text: string; Tone: string }
export interface Ask { ApprovalId: string; Text: string; Detail: string | null; /** Why it is asked, and after how many seconds without an answer it counts as declined. */ Why?: string | null; Seconds?: number | null }
/** C# `abstract record Part` with [JsonPolymorphic(TypeDiscriminatorPropertyName = "type")]: the wire form carries `type`. */
export type Part =
  | ({ type: 'headline' } & Headline) | ({ type: 'facts' } & Facts) | ({ type: 'portrait' } & Portrait) | ({ type: 'agenda' } & Agenda)
  | ({ type: 'timeline' } & Timeline) | ({ type: 'comparison' } & Comparison) | ({ type: 'chart' } & Chart) | ({ type: 'progress' } & Progress)
  | ({ type: 'notice' } & Notice) | ({ type: 'ask' } & Ask) | ({ type: 'guide' } & Guide);
/** Mode is one of Scene.cs Modes; Seconds defaults to 12 (clamped 2..600 by the core). */
export interface Scene { Mode: string; Parts: Part[]; Source: string | null; Seconds: number }
export const SceneModes = ['mission', 'knowledge', 'conversation', 'execution', 'focus', 'research', 'notice'] as const;
export const SceneTones = ['normal', 'warn', 'good', 'quiet'] as const;
export interface Reply { Text: string; Scene: Scene | null; Lang: string; Intent: string; Deep: boolean; Approval: string | null; Ms: number; Ok: boolean }

/** Scene.cs Guide.Plain(): the open tab in the plain parts every screen can draw, for the first look, which has no explainer window. */
export function guidePlain(g: Guide): Part[] {
  const l: Part[] = [{ type: 'headline', Text: g.Title, Sub: g.Line }]; const cards = g.Tabs.length === 0 ? [] : g.Tabs[Math.min(g.Tabs.length - 1, Math.max(0, g.Tab))].Cards;
  if (g.Pictures.length > 0) l.push({ type: 'portrait', Image: g.Pictures[0].Image, Name: g.Pictures[0].Line, Line: null, Credit: g.Pictures[0].Credit });
  const facts = cards.filter(c => c.Label.length > 0 && c.Text.length <= 80).map(c => ({ Label: c.Label, Value: c.Text })); if (facts.length > 0) l.push({ type: 'facts', Items: facts });
  for (const c of cards.filter(c => c.Label.length === 0 || c.Text.length > 80).slice(0, 2)) l.push({ type: 'notice', Text: c.Text, Tone: 'normal' });
  return l;
}

// ---- Answer, Approval, Steps: small builders, and the Guardian's approval (Guardian.cs) ----
export const notice = (Text: string, Tone = 'normal'): Notice => ({ Text, Tone });
export const ask = (ApprovalId: string, Text: string, Detail: string | null = null): Ask => ({ ApprovalId, Text, Detail });
/** Basics.cs Origin, written camelCase over the wire. */
export type Origin = 'owner' | 'system' | 'model' | 'external';
/** Guardian.cs Approval: bound to the exact arguments shown to the owner; expires (10 minutes) and works once. Status: pending, approved, declined, used. */
export interface GuardianApproval { Id: string; Capability: string; Args: string; Summary: string; Reason: string; Origin: Origin; Status: string; Created: When; Expires: When }
