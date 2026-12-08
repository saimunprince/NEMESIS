/** Plays one recorded tour line at a time. */
export interface ClipPlayer {
  /** Start a line from the top. `onEnd` when it finishes; `onFail` when it cannot be played. */
  play(src: string, onEnd: () => void, onFail: () => void): void;
  /** Hold the line where it is. */
  pause(): void;
  /** Carry on a held line; false when there is nothing to carry on. */
  resume(onEnd: () => void, onFail: () => void): boolean;
  /** Drop the line. */
  stop(): void;
}

export function createClipPlayer(): ClipPlayer {
  let audio: HTMLAudioElement | null = null;
  let held = false;

  const wire = (el: HTMLAudioElement, onEnd: () => void, onFail: () => void) => {
    el.onended = () => {
      held = false;
      onEnd();
    };
    el.onerror = () => {
      held = false;
      onFail();
    };
  };
  const start = (el: HTMLAudioElement, onFail: () => void) => {
    try {
      const playing = el.play();
      if (playing && typeof playing.catch === 'function') {
        playing.catch(() => {
          // Still the current line? Then it really did not play.
          if (audio === el && !held) onFail();
        });
      }
    } catch {
      onFail();
    }
  };

  const stop = () => {
    const el = audio;
    audio = null;
    held = false;
    if (!el) return;
    el.onended = null;
    el.onerror = null;
    try {
      el.pause();
      el.removeAttribute('src');
    } catch {
      // Already gone.
    }
  };

  return {
    play(src, onEnd, onFail) {
      stop();
      if (typeof Audio === 'undefined') return onFail();
      const el = new Audio();
      audio = el;
      wire(el, onEnd, onFail);
      el.src = src;
      start(el, onFail);
    },
    pause() {
      if (!audio || audio.ended) return;
      held = true;
      audio.pause();
    },
    resume(onEnd, onFail) {
      if (!audio || !held) return false;
      held = false;
      wire(audio, onEnd, onFail);
      start(audio, onFail);
      return true;
    },
    stop,
  };
}
