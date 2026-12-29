/**
 * A stand-in for the cockpit's core, used by the settings window when no backend is connected. It answers the same calls the
 * C# window makes (settings, ai, parts, connectors, capabilities, grants, memory, audio, status, history, usage...)
 * with sample data, and keeps every choice in the SettingsStore. Secrets are never kept: only that one was saved.
 * Replace it by connecting a real backend; nothing else changes.
 */
import type { SettingsStore } from './store';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const providers = [
  { id: 'gemini', name: 'Gemini', cost: "Free within Google's limits, then paid by use.", keyPage: 'https://aistudio.google.com/apikey', models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'] },
  { id: 'openai', name: 'ChatGPT', cost: 'Paid by use, on your OpenAI account.', keyPage: 'https://platform.openai.com/api-keys', models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini'] },
  { id: 'anthropic', name: 'Claude', cost: 'Paid by use, on your Anthropic account.', keyPage: 'https://console.anthropic.com/settings/keys', models: ['claude-sonnet-4-5', 'claude-haiku-4-5'] },
  { id: 'openrouter', name: 'OpenRouter', cost: 'Many models under one key. Some are free.', keyPage: 'https://openrouter.ai/keys', models: ['openrouter/auto', 'meta-llama/llama-3.3-70b-instruct:free'] },
  { id: 'groq', name: 'Groq', cost: 'Fast. A free tier with daily limits.', keyPage: 'https://console.groq.com/keys', models: ['llama-3.3-70b-versatile', 'qwen/qwen3-32b'] },
  { id: 'custom', name: 'A server of your own', cost: 'Ollama, LM Studio or anything that speaks the OpenAI format.', keyPage: '', models: ['llama3.1:8b', 'qwen2.5:14b'] },
];

const capabilities = [
  { id: 'memory.remember', what: 'remember something', risk: 'reversible' },
  { id: 'tasks.organize', what: 'organize your tasks', risk: 'reversible' },
  { id: 'sheets.sponsorships', what: 'update sponsorship records', risk: 'reversible' },
  { id: 'screen.show', what: 'show something on screen', risk: 'reversible' },
  { id: 'voice.speak', what: 'speak', risk: 'reversible' },
  { id: 'apps.open', what: 'open an app', risk: 'reversible' },
  { id: 'web.open', what: 'open a page', risk: 'reversible' },
  { id: 'windows.arrange', what: 'move or minimize a window', risk: 'reversible' },
  { id: 'media.pause', what: 'pause playback', risk: 'reversible' },
  { id: 'audio.volume', what: 'change the volume', risk: 'reversible' },
  { id: 'input.type', what: 'click and type in an app', risk: 'consequential' },
  { id: 'gmail.draft', what: 'write a reply draft in Gmail', risk: 'consequential' },
  { id: 'calendar.add', what: 'add something to your calendar', risk: 'consequential' },
  { id: 'files.delete', what: 'delete a file', risk: 'irreversible' },
  { id: 'apps.close', what: 'close an app without saving', risk: 'irreversible' },
  { id: 'system.shutdown', what: 'shut down this PC', risk: 'irreversible', ownerOnly: true },
];

const parts = [
  { id: 'voice', name: 'Offline voice', what: 'Speaks without the internet.', needs: '', size: 0.34e9, gpuGb: 0 },
  { id: 'hearing', name: 'Offline hearing', what: 'Understands you without the internet.', needs: 'Works best with a graphics card.', size: 1.6e9, gpuGb: 0 },
  { id: 'mind.small', name: 'Offline AI, small', what: 'Quick answers.', needs: 'Needs a card with 6 GB.', size: 2.5e9, gpuGb: 6 },
  { id: 'mind.medium', name: 'Offline AI, medium', what: 'Better answers.', needs: 'Needs a card with 10 GB.', size: 5.8e9, gpuGb: 10 },
  { id: 'mind.large', name: 'Offline AI, large', what: 'The best it can do here.', needs: 'Needs a card with 16 GB.', size: 9.6e9, gpuGb: 16 },
];

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

function hex(n: number): string {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export class DemoCore {
  private grants: { capability: string; scope: string; mode: string }[] = [];
  private memory = [
    { id: 'm1', entity: 'you', key: 'name', value: 'Alex', certainty: 'certain', source: 'you told me', updated: ago(60 * 26) },
    { id: 'm2', entity: 'you', key: 'works on', value: 'a voice assistant', certainty: 'likely', source: 'conversation', updated: ago(90) },
    { id: 'm3', entity: 'sponsor', key: 'rate asked', value: 'Tuesday', certainty: 'certain', source: 'Gmail', updated: ago(60 * 50) },
  ];
  private workflows: { name: string; steps: string[] }[] = [];
  private download: { id: string; got: number; total: number; at: number } | null = null;
  private installed = new Set<string>();
  private failed: Record<string, string> = {};
  private folder = 'C:\\the cockpit\\parts';

  constructor(private readonly store: SettingsStore) {
    try { this.installed = new Set(JSON.parse(localStorage.getItem('cockpit.demo.parts') ?? '[]') as string[]); } catch { /* none */ }
  }

  private v(k: string, d = ''): string { return this.store.get(k, d); }
  private hasKey(name: string): boolean { return this.store.get('secret.' + name) === 'saved'; }
  private keyName(id: string): string { return id === 'gemini' ? 'gemini' : 'ai.' + id; }
  private saveParts(): void { try { localStorage.setItem('cockpit.demo.parts', JSON.stringify([...this.installed])); } catch { /* memory only */ } }

  async call(method: string, a: Json = {}): Promise<Json> {
    switch (method) {
      case 'settings': return this.store.all();
      case 'settings.set': this.store.set(String(a.key), String(a.value ?? '')); return {};
      case 'secret.set': this.store.set('secret.' + a.name, a.value ? 'saved' : ''); return {};
      case 'ai': return this.ai();
      case 'ai.models': {
        const p = providers.find((x) => x.id === a.id);
        if (!p) throw new Error('No such service.');
        if (p.id !== 'custom' && !this.hasKey(this.keyName(p.id))) throw new Error('No key is saved for ' + p.name + '. Paste one and press Enter.');
        if (p.id === 'custom' && !this.v('cloud.url')) throw new Error('Type the address of your server first.');
        return { models: p.models, suggested: p.models[0] };
      }
      case 'ai.try': {
        const p = providers.find((x) => x.id === a.id);
        if (!p) throw new Error('No such service.');
        return { model: this.v('cloud.model.' + p.id, p.models[0]), ms: 1400, tools: true };
      }
      case 'status': return this.status();
      case 'audio': return this.audio();
      case 'connectors': return this.connectors();
      case 'connectors.sync': return {};
      case 'google.signin': case 'google.signout': throw new Error("Signing in to Google needs the cockpit's core. Connect a backend under Connections.");
      case 'phone.pair': {
        this.store.set('phone.url', String(a.url));
        const pc = hex(16), phone = hex(16);
        return { link: `${a.url}#pair=${hex(24)}`, pcHash: pc, phoneHash: phone };
      }
      case 'phone.unpair': this.store.set('phone.url', ''); return {};
      case 'chats': return [];
      case 'chats.import': return { added: 0, updated: 0 };
      case 'capabilities': return capabilities;
      case 'grants': return this.grants;
      case 'grants.set': {
        const scope = a.scope ?? '*';
        this.grants = this.grants.filter((g) => !(g.capability === a.capability && g.scope === scope));
        if (a.mode !== 'ask') this.grants.push({ capability: a.capability, scope, mode: a.mode });
        return {};
      }
      case 'memory': {
        const q = String(a.query ?? '').toLowerCase();
        return this.memory.filter((f) => !q || `${f.entity} ${f.key} ${f.value}`.toLowerCase().includes(q));
      }
      case 'memory.correct': { const f = this.memory.find((x) => x.id === a.id); if (f) { f.value = a.value; f.source = 'you told me'; f.updated = ago(0); } return {}; }
      case 'memory.forget': this.memory = this.memory.filter((x) => x.id !== a.id); return {};
      case 'workflows': return this.workflows;
      case 'workflows.forget': this.workflows = this.workflows.filter((w) => w.name !== a.name); return {};
      case 'history': return [
        { action: 'a3', seq: 6, objective: 'Pause the video', capability: 'media.pause', origin: 'owner', phase: 'verified', at: ago(12) },
        { action: 'a2', seq: 4, objective: 'Open Chrome', capability: 'apps.open', origin: 'model', phase: 'done-unverified', at: ago(70) },
        { action: 'a1', seq: 2, objective: '', capability: 'files.delete', origin: 'model', phase: 'denied', at: ago(60 * 30) },
      ].slice(0, a.limit ?? 80);
      case 'usage': return [];
      case 'parts': return this.parts();
      case 'parts.get': {
        const p = parts.find((x) => x.id === a.id);
        if (!p) throw new Error('No such piece.');
        delete this.failed[p.id];
        this.download = { id: p.id, got: 0, total: p.size, at: performance.now() };
        return {};
      }
      case 'parts.stop': this.download = null; return {};
      case 'parts.remove': this.installed.delete(a.id); this.saveParts(); return this.parts();
      case 'parts.folder': this.folder = String(a.folder); return {};
      case 'startup.set': this.store.set('startup.login', a.on ? 'true' : 'false'); return {};
      default: throw new Error("That needs the cockpit's core, and it isn't connected.");
    }
  }

  private ai(): Json {
    const chosen = this.v('cloud.provider', 'gemini');
    const list = providers.map((p) => {
      const key = this.hasKey(this.keyName(p.id));
      const model = this.v('cloud.model.' + p.id);
      return { id: p.id, name: p.name, cost: p.cost, keyPage: p.keyPage, key, model: model || null, ready: (key || (p.id === 'custom' && !!this.v('cloud.url'))) && !!model };
    });
    const on = this.v('mind.cloud', 'false') === 'true';
    const local = this.v('mind.local', 'true') === 'true' && [...this.installed].some((x) => x.startsWith('mind.'));
    const cloudReady = on && list.some((p) => p.id === chosen && p.ready);
    const voice = this.hasKey('gemini') && this.v('voice.provider', 'gemini') === 'gemini' ? 'gemini' : 'local';
    return { ready: cloudReady || local, on, local, chosen, voice, providers: list };
  }

  private status(): Json {
    const gemini = this.hasKey('gemini') && this.v('voice.provider', 'gemini') === 'gemini';
    return {
      voice: { provider: gemini ? 'gemini-live' : 'local', fallback: null },
      historyIntact: true,
      memoryMb: 182,
      localModel: { running: false },
      connectors: this.connectors().map((c) => ({ id: c.id, state: c.state })),
    };
  }

  private async audio(): Promise<Json> {
    const out = { microphones: [] as Json[], speakers: [] as Json[] };
    try {
      // Some browsers never answer without a permission prompt; don't let the page wait for it.
      const all = await Promise.race([navigator.mediaDevices.enumerateDevices(), new Promise<MediaDeviceInfo[]>((r) => setTimeout(() => r([]), 600))]);
      for (const d of all) {
        if (d.deviceId === 'default' || d.deviceId === 'communications' || !d.deviceId) continue;
        const item = { id: d.deviceId, name: d.label || (d.kind === 'audioinput' ? 'Microphone' : 'Speakers') };
        if (d.kind === 'audioinput') out.microphones.push(item);
        else if (d.kind === 'audiooutput') out.speakers.push(item);
      }
    } catch { /* no devices to list */ }
    return out;
  }

  private connectors(): Json[] {
    const google = this.hasKey('google.client') && this.hasKey('google.secret');
    return [
      { id: 'gmail', name: 'Gmail', state: google ? 'waiting' : 'setup', detail: google ? 'Sign in to finish.' : 'Needs your own Google client.', abilities: [{ what: 'read your mail' }, { what: 'write reply drafts' }], synced: null },
      { id: 'calendar', name: 'Google Calendar', state: google ? 'waiting' : 'setup', detail: '', abilities: [{ what: 'read your calendar' }], synced: null },
      { id: 'github', name: 'GitHub', state: this.hasKey('github') ? 'connected' : 'setup', detail: '', abilities: [{ what: 'read your repositories and issues' }], synced: this.hasKey('github') ? ago(5) : null },
      { id: 'phone', name: 'Phone', state: this.v('phone.url') ? 'limited' : 'setup', detail: this.v('phone.url') ? 'Paired.' : '', abilities: [{ what: 'send you notes on your phone' }], synced: null },
      { id: 'weather', name: 'Weather', state: this.v('city') ? 'connected' : 'waiting', detail: this.v('city') ? `For ${this.v('city')}.` : 'Set your city under You.', abilities: [{ what: 'tell you the weather' }], synced: this.v('city') ? ago(20) : null },
    ];
  }

  private parts(): Json {
    let busy = false;
    const d = this.download;
    if (d) {
      const secs = (performance.now() - d.at) / 1000;
      d.got = Math.min(d.total, secs * 45e6);
      if (d.got >= d.total) { this.installed.add(d.id); this.saveParts(); this.download = null; }
      else busy = true;
    }
    return {
      gpu: null,
      folder: this.folder,
      free: 212e9,
      runtime: true,
      busy,
      parts: parts.map((p) => {
        const mine = busy && d?.id === p.id;
        const have = this.installed.has(p.id);
        return { id: p.id, name: p.name, what: p.what, needs: p.needs, installed: have, busy: mine, doing: mine ? 'Downloading' : null, got: mine ? d!.got : 0, total: p.size, left: have ? 0 : p.size, gpuGb: p.gpuGb, failed: this.failed[p.id] ?? null };
      }),
    };
  }
}
