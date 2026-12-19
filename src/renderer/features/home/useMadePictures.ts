import { useEffect, useMemo, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { Message } from '../../state/chatMachine';
import { previewDoc } from '../../services/docFiles';
import { ORBIT_MAX } from './orbitShelf';

/** The newest pictures Jarvis made in this chat (file paths, oldest first), at most ORBIT_MAX. */
export function madePicturePaths(messages: readonly Message[]): string[] {
  const out: string[] = [];
  for (let i = messages.length - 1; i >= 0 && out.length < ORBIT_MAX; i -= 1) {
    const file = messages[i].file;
    if (file && file.kind === 'png' && !out.includes(file.path)) out.push(file.path);
  }
  return out.reverse();
}

/**
 * The previews of those pictures, for the orb's ring (orbitShelf.ts). Read once each through main
 * (docs:preview: only a PNG inside Documents\Jarvis\Images, as a data: URI); a picture that is gone
 * or cannot be read is left out. A new chat starts with none.
 */
export function useMadePictures(ipc: IpcClient | undefined, messages: readonly Message[]): string[] {
  const paths = madePicturePaths(messages);
  const key = paths.join('\n');
  const cache = useRef(new Map<string, string>());
  const [version, setVersion] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!ipc) return;
    for (const path of key ? key.split('\n') : []) {
      if (cache.current.has(path)) continue;
      cache.current.set(path, '');
      void previewDoc(ipc, path)
        .then((res) => {
          if (!res.ok) return;
          cache.current.set(path, res.dataUrl);
          if (mounted.current) setVersion((n) => n + 1);
        })
        .catch(() => undefined);
    }
  }, [ipc, key]);

  return useMemo(
    () => (key ? key.split('\n') : []).map((path) => cache.current.get(path) || '').filter(Boolean),
    // `version` bumps when a preview arrives; the cache itself is a ref.
    [key, version],
  );
}
