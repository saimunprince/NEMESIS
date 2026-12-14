/**
 * One private realtime channel of the account, as this PC.
 *
 * The phone page (phone/app.js) and this PC meet on the account's own channel "remote-<user id>".
 * The phone uses the account service's JavaScript client; this is the small part of the same wire
 * protocol the PC needs, written here so the app carries no extra library and loads nothing from
 * the network: join the channel as presence key "desktop", say who this PC is, send and receive
 * broadcast messages, keep the socket alive, and come back after a drop.
 *
 * Wire format (Phoenix channels, JSON, version 1.0.0): every frame is
 * `{ topic, event, payload, ref, join_ref }`. This file knows nothing about calls; see remoteLink.ts.
 */

export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export type ChannelStatus = 'off' | 'connecting' | 'joined' | 'refused' | 'waiting';

export interface ChannelOptions {
  /** The account service's address (https://…) and its public key. */
  url: string;
  apiKey: string;
  /** The signed-in session's token, fresh each time it is asked for; null when signed out. */
  token: () => Promise<string | null>;
  /** The channel's name without the "realtime:" prefix. */
  topic: string;
  presenceKey: string;
  onBroadcast: (event: string, payload: unknown) => void;
  onStatus?: (status: ChannelStatus, reason?: string) => void;
  /** Tests pass their own socket and clock. */
  socket?: (url: string) => SocketLike;
  timers?: { setTimeout: (run: () => void, ms: number) => unknown; clearTimeout: (id: unknown) => void };
}

export const HEARTBEAT_MS = 25_000;
/** The session token lasts about an hour; the channel is told the new one well before that. */
export const TOKEN_REFRESH_MS = 10 * 60_000;
const RETRY_MS = [2_000, 5_000, 10_000, 30_000];

export function socketUrl(url: string, apiKey: string): string {
  const base = url.replace(/^http/i, 'ws').replace(/\/+$/, '');
  return `${base}/realtime/v1/websocket?apikey=${encodeURIComponent(apiKey)}&vsn=1.0.0`;
}

export class RemoteChannel {
  private socket: SocketLike | null = null;
  private status: ChannelStatus = 'off';
  private ref = 0;
  private joinRef = '';
  private closed = true;
  private tries = 0;
  private presence: Record<string, unknown> | null = null;
  private beat: unknown = null;
  private retry: unknown = null;
  private renew: unknown = null;
  private readonly timers: NonNullable<ChannelOptions['timers']>;

  constructor(private readonly opts: ChannelOptions) {
    this.timers = opts.timers ?? { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>) };
  }

  get state(): ChannelStatus {
    return this.status;
  }

  private get topic(): string {
    return `realtime:${this.opts.topic}`;
  }

  private set(status: ChannelStatus, reason?: string): void {
    this.status = status;
    this.opts.onStatus?.(status, reason);
  }

  private push(event: string, payload: unknown, topic = this.topic): string {
    this.ref += 1;
    const ref = String(this.ref);
    try {
      this.socket?.send(JSON.stringify({ topic, event, payload, ref, join_ref: topic === 'phoenix' ? null : this.joinRef }));
    } catch {
      /* the socket went away; onclose brings it back */
    }
    return ref;
  }

  /** Connect and join. Safe to call again; a signed-out account (no token) stays off. */
  async open(): Promise<void> {
    this.closed = false;
    await this.connect();
  }

  private async connect(): Promise<void> {
    if (this.closed || this.socket) return;
    const token = await this.opts.token().catch(() => null);
    if (this.closed || this.socket) return;
    if (!token) return this.set('off');
    this.set('connecting');
    const make = this.opts.socket ?? ((url: string) => new WebSocket(url) as unknown as SocketLike);
    let socket: SocketLike;
    try {
      socket = make(socketUrl(this.opts.url, this.opts.apiKey));
    } catch {
      return this.later();
    }
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.joinRef = String(this.ref + 1);
      this.push('phx_join', {
        config: { broadcast: { ack: false, self: false }, presence: { key: this.opts.presenceKey }, postgres_changes: [], private: true },
        access_token: token,
      });
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      let frame: { topic?: string; event?: string; payload?: Record<string, unknown>; ref?: string | null };
      try {
        frame = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!frame || frame.topic !== this.topic) return;
      if (frame.event === 'phx_reply' && frame.ref === this.joinRef) {
        const status = (frame.payload as { status?: string })?.status;
        if (status === 'ok') {
          this.tries = 0;
          this.set('joined');
          this.startTimers();
          if (this.presence) this.sendPresence();
        } else {
          const response = (frame.payload as { response?: { reason?: string } })?.response;
          this.set('refused', typeof response?.reason === 'string' ? response.reason.slice(0, 200) : undefined);
          this.drop();
          this.later();
        }
        return;
      }
      if (frame.event === 'broadcast') {
        const body = frame.payload as { event?: unknown; payload?: unknown };
        if (typeof body?.event === 'string') this.opts.onBroadcast(body.event, body.payload);
        return;
      }
      // The server closed the channel (an expired token, a policy change): join again.
      if (frame.event === 'phx_close' || frame.event === 'phx_error') {
        this.drop();
        this.later();
      }
    };
    const gone = () => {
      if (this.socket !== socket) return;
      this.drop();
      this.later();
    };
    socket.onclose = gone;
    socket.onerror = gone;
  }

  private startTimers(): void {
    const beat = () => {
      if (this.status !== 'joined') return;
      this.push('heartbeat', {}, 'phoenix');
      this.beat = this.timers.setTimeout(beat, HEARTBEAT_MS);
    };
    this.beat = this.timers.setTimeout(beat, HEARTBEAT_MS);
    const renew = async () => {
      if (this.status !== 'joined') return;
      const token = await this.opts.token().catch(() => null);
      if (this.status !== 'joined') return;
      if (token) this.push('access_token', { access_token: token });
      this.renew = this.timers.setTimeout(() => void renew(), TOKEN_REFRESH_MS);
    };
    this.renew = this.timers.setTimeout(() => void renew(), TOKEN_REFRESH_MS);
  }

  private stopTimers(): void {
    for (const id of [this.beat, this.renew, this.retry]) if (id != null) this.timers.clearTimeout(id);
    this.beat = null;
    this.renew = null;
    this.retry = null;
  }

  /** Let go of the socket without telling anyone (it is gone, or about to be replaced). */
  private drop(): void {
    const socket = this.socket;
    this.socket = null;
    this.stopTimers();
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try {
        socket.close();
      } catch {
        /* already closed */
      }
    }
  }

  private later(): void {
    if (this.closed) return;
    if (this.status !== 'refused') this.set('waiting');
    const wait = RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)];
    this.tries += 1;
    this.retry = this.timers.setTimeout(() => {
      this.retry = null;
      void this.connect();
    }, wait);
  }

  private sendPresence(): void {
    this.push('presence', { type: 'presence', event: 'track', payload: this.presence });
  }

  /** Say (or say again, when it changed) who this PC is. Kept, and sent again after a reconnect. */
  track(payload: Record<string, unknown>): void {
    this.presence = payload;
    if (this.status === 'joined') this.sendPresence();
  }

  /** A broadcast message to the others on the channel. False when the channel is not joined. */
  send(event: string, payload: unknown): boolean {
    if (this.status !== 'joined') return false;
    this.push('broadcast', { type: 'broadcast', event, payload });
    return true;
  }

  /** Leave: the phone sees this PC go at once. */
  close(): void {
    this.closed = true;
    if (this.socket && this.status === 'joined') {
      this.push('presence', { type: 'presence', event: 'untrack' });
      this.push('phx_leave', {});
    }
    this.drop();
    this.set('off');
  }
}
