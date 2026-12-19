import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import * as THREE from 'three';
import { createShelf, orbitPictures, ORBIT_MAX, ORBIT_RADIUS, slotAngle } from './orbitShelf';
import { madePicturePaths, useMadePictures } from './useMadePictures';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import type { Message } from '../../state/chatMachine';

const pic = (n: number) => `data:image/png;base64,${'A'.repeat(n)}=`;

/** A loader that answers at once with a texture of the given size. */
const instantLoad = (w = 200, h = 100) => vi.fn((_url: string, done: (t: THREE.Texture) => void) => {
  const texture = new THREE.Texture();
  texture.image = { width: w, height: h } as unknown as HTMLImageElement;
  done(texture);
});

describe('pictures circling the orb', () => {
  it('only data: pictures, each once, the newest few', () => {
    expect(orbitPictures(['https://evil.example/a.png', 'file:///etc/passwd', 'data:image/svg+xml;base64,PHN2Zz4=', 'javascript:alert(1)'])).toEqual([]);
    expect(orbitPictures([pic(1), pic(1), pic(2)])).toEqual([pic(1), pic(2)]);
    const many = Array.from({ length: 9 }, (_, i) => pic(i + 1));
    expect(orbitPictures(many)).toEqual(many.slice(-ORBIT_MAX));
    expect(slotAngle(1, 4)).toBeCloseTo(Math.PI / 2);
  });

  it('cards fade in on the ring, glide to make room, and are let go when they leave', () => {
    const root = new THREE.Group();
    const load = instantLoad();
    const shelf = createShelf(root, load);
    shelf.set([pic(1)]);
    expect(shelf.count()).toBe(1);
    const group = root.children[0];
    const first = group.children[0] as THREE.Sprite;
    expect(first.scale.x).toBeCloseTo(first.scale.y * 2); // keeps the picture's shape
    for (let i = 0; i < 60; i += 1) shelf.step(0.05, false, 1);
    const material = first.material as THREE.SpriteMaterial;
    expect(material.opacity).toBeGreaterThan(0.4);
    expect(Math.hypot(first.position.x, first.position.z)).toBeCloseTo(ORBIT_RADIUS);

    shelf.set([pic(1), pic(2)]);
    expect(shelf.count()).toBe(2);
    expect(load).toHaveBeenCalledTimes(2); // the first picture is not loaded again

    const dispose = vi.spyOn(material, 'dispose');
    shelf.set([pic(2)]);
    for (let i = 0; i < 60; i += 1) shelf.step(0.05, false, 1);
    expect(dispose).toHaveBeenCalled();
    expect(group.children).toHaveLength(1);

    shelf.dispose();
    expect(root.children).toHaveLength(0);
  });

  it('holds still with reduced motion, and shows nothing while the orb is still gathering', () => {
    const root = new THREE.Group();
    const shelf = createShelf(root, instantLoad());
    shelf.set([pic(1)]);
    shelf.step(0.05, true, 1);
    const sprite = root.children[0].children[0] as THREE.Sprite;
    const at = sprite.position.clone();
    for (let i = 0; i < 20; i += 1) shelf.step(0.05, true, 1);
    expect(sprite.position.distanceTo(at)).toBeLessThan(1e-9);
    shelf.step(0.05, false, 0);
    expect((sprite.material as THREE.SpriteMaterial).opacity).toBe(0);
  });

  it('a picture that answers after the orb is gone is let go at once', () => {
    let later: ((t: THREE.Texture) => void) | null = null;
    const shelf = createShelf(new THREE.Group(), (_u, done) => (later = done));
    shelf.set([pic(1)]);
    shelf.dispose();
    const texture = new THREE.Texture();
    const dispose = vi.spyOn(texture, 'dispose');
    later!(texture);
    expect(dispose).toHaveBeenCalled();
  });
});

describe('the pictures Jarvis made in this chat', () => {
  const made = (path: string, kind = 'png') => ({ id: path, role: 'tool', text: '', live: false, at: 1, file: { kind, name: path.split('/').pop()!, path, size: 1, action: 'made' } }) as unknown as Message;

  it('newest few picture files, oldest first, each once; documents are not pictures', () => {
    const messages = [made('/p/1.png'), made('/p/report.docx', 'docx'), made('/p/2.png'), made('/p/1.png'), made('/p/3.png'), made('/p/4.png'), made('/p/5.png')];
    // From the newest back: 5, 4, 3, then 1 (made again later than 2), so 2 drops off.
    expect(ORBIT_MAX).toBe(4);
    expect(madePicturePaths(messages)).toEqual(['/p/1.png', '/p/3.png', '/p/4.png', '/p/5.png']);
  });

  it('reads each preview once through main and leaves out the ones that fail', async () => {
    const ipc = fakeBridge({
      'docs:preview': (arg: { path: string }) => (arg.path === '/p/bad.png' ? { ok: false, code: 'missing' } : { ok: true, dataUrl: `data:image/png;base64,${arg.path.length}AAA=` }),
    });
    const client = createIpcClient(ipc.bridge);
    const { result, rerender } = renderHook(({ m }) => useMadePictures(client, m), { initialProps: { m: [made('/p/a.png'), made('/p/bad.png')] } });
    await waitFor(() => expect(result.current).toEqual(['data:image/png;base64,8AAA=']));
    rerender({ m: [made('/p/a.png'), made('/p/bad.png'), made('/p/bb.png')] });
    await waitFor(() => expect(result.current).toHaveLength(2));
    const asked = ipc.invoke.mock.calls.filter(([c]) => c === 'docs:preview').map(([, a]) => (a as { path: string }).path);
    expect(asked).toEqual(['/p/a.png', '/p/bad.png', '/p/bb.png']);
  });
});
