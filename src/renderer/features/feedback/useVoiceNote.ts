import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * One voice note for the Feedback window: record, stop, keep or delete.
 *
 * The microphone is opened by `start` and closed the moment the recording stops, is discarded, or
 * the window closes: `micOn` is true exactly while its tracks are open. The sound stays in this
 * page's memory until it is sent or deleted.
 */

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'ready';
export type VoiceProblem = '' | 'unsupported' | 'blocked' | 'no-mic' | 'busy' | 'failed' | 'short';

export interface VoiceClip {
  blob: Blob;
  mime: string;
  seconds: number;
  /** For the player; '' where the page cannot make one. */
  url: string;
}

/** The browser parts used (tests pass stand-ins). */
export interface VoiceMedia {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  Recorder: new (stream: MediaStream, options?: MediaRecorderOptions) => MediaRecorder;
}

const MIN_SECONDS = 0.8;
const MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

export function browserMedia(): VoiceMedia | null {
  if (typeof navigator === 'undefined' || typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return null;
  return { getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c), Recorder: MediaRecorder };
}

function problemOf(err: unknown): VoiceProblem {
  const name = (err as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'blocked';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no-mic';
  if (name === 'NotReadableError') return 'busy';
  return 'failed';
}

const stopTracks = (stream: MediaStream | null) => {
  try {
    stream?.getTracks().forEach((track) => track.stop());
  } catch {
    /* already closed */
  }
};

export function useVoiceNote(maxSeconds: number, media: VoiceMedia | null = browserMedia()) {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [clip, setClip] = useState<VoiceClip | null>(null);
  const [problem, setProblem] = useState<VoiceProblem>('');
  const [micOn, setMicOn] = useState(false);

  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const run = useRef(0);
  const discard = useRef(false);
  const alive = useRef(true);
  const kept = useRef<VoiceClip | null>(null);

  const closeMic = useCallback(() => {
    if (timer.current !== null) clearInterval(timer.current);
    timer.current = null;
    stopTracks(stream.current);
    stream.current = null;
    if (alive.current) setMicOn(false);
  }, []);

  const keep = useCallback((next: VoiceClip | null) => {
    const old = kept.current;
    if (old?.url && old !== next) {
      try {
        URL.revokeObjectURL(old.url);
      } catch {
        /* gone */
      }
    }
    kept.current = next;
    if (alive.current) setClip(next);
  }, []);

  const stop = useCallback(() => {
    const rec = recorder.current;
    if (!rec || rec.state === 'inactive') return;
    try {
      rec.stop();
    } catch {
      recorder.current = null;
      closeMic();
      if (alive.current) setPhase('idle');
    }
  }, [closeMic]);

  const start = useCallback(async () => {
    if (recorder.current || stream.current) return;
    keep(null);
    setProblem('');
    setSeconds(0);
    if (!media) {
      setProblem('unsupported');
      return;
    }
    const mine = ++run.current;
    discard.current = false;
    setPhase('starting');
    let got: MediaStream;
    try {
      got = await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (err) {
      if (mine === run.current && alive.current) {
        setProblem(problemOf(err));
        setPhase('idle');
      }
      return;
    }
    // Closed or cancelled while Windows was asking: the microphone is let go at once.
    if (mine !== run.current || !alive.current) {
      stopTracks(got);
      return;
    }
    stream.current = got;
    setMicOn(true);
    const supported = (media.Recorder as unknown as { isTypeSupported?: (type: string) => boolean }).isTypeSupported;
    const mimeType = typeof supported === 'function' ? MIMES.find((m) => supported(m)) : undefined;
    let rec: MediaRecorder;
    try {
      rec = new media.Recorder(got, { ...(mimeType ? { mimeType } : null), audioBitsPerSecond: 32000 });
    } catch (err) {
      closeMic();
      setProblem(problemOf(err));
      setPhase('idle');
      return;
    }
    recorder.current = rec;
    const chunks: Blob[] = [];
    const startedAt = Date.now();
    rec.ondataavailable = (e: BlobEvent) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      const length = Math.min(maxSeconds, (Date.now() - startedAt) / 1000);
      recorder.current = null;
      closeMic();
      if (!alive.current || mine !== run.current) return;
      if (discard.current) {
        setSeconds(0);
        setPhase('idle');
        return;
      }
      const mime = rec.mimeType || mimeType || 'audio/webm';
      const blob = new Blob(chunks, { type: mime });
      if (!blob.size || length < MIN_SECONDS) {
        setSeconds(0);
        setProblem('short');
        setPhase('idle');
        return;
      }
      let url = '';
      try {
        url = URL.createObjectURL(blob);
      } catch {
        url = '';
      }
      keep({ blob, mime, seconds: length, url });
      setSeconds(length);
      setPhase('ready');
    };
    try {
      rec.start();
    } catch (err) {
      recorder.current = null;
      closeMic();
      setProblem(problemOf(err));
      setPhase('idle');
      return;
    }
    setPhase('recording');
    timer.current = setInterval(() => {
      const now = (Date.now() - startedAt) / 1000;
      if (alive.current) setSeconds(Math.min(maxSeconds, now));
      if (now >= maxSeconds) stop();
    }, 200);
  }, [closeMic, keep, maxSeconds, media, stop]);

  /** Throw the recording in progress away (or stop waiting for the microphone). */
  const cancel = useCallback(() => {
    discard.current = true;
    if (recorder.current && recorder.current.state !== 'inactive') {
      stop();
      return;
    }
    run.current += 1;
    recorder.current = null;
    closeMic();
    setSeconds(0);
    setPhase('idle');
  }, [closeMic, stop]);

  /** Delete the finished note. */
  const remove = useCallback(() => {
    keep(null);
    setSeconds(0);
    setProblem('');
    setPhase('idle');
  }, [keep]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      discard.current = true;
      run.current += 1;
      const rec = recorder.current;
      recorder.current = null;
      try {
        if (rec && rec.state !== 'inactive') rec.stop();
      } catch {
        /* closed */
      }
      if (timer.current !== null) clearInterval(timer.current);
      timer.current = null;
      stopTracks(stream.current);
      stream.current = null;
      if (kept.current?.url) {
        try {
          URL.revokeObjectURL(kept.current.url);
        } catch {
          /* gone */
        }
      }
      kept.current = null;
    };
  }, []);

  return { phase, seconds, clip, problem, micOn, start, stop, cancel, remove };
}

/** 75 → "1:15". */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
