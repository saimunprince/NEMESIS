/**
 * Pictures circling the orb: the last few pictures Jarvis made in this chat, each a small
 * camera-facing card carried round a tilted ring outside the shell.
 *
 * Idea from adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), src/scene/Orbits.tsx: a camera-facing
 * plane carried round a tilted circle reads as an orbit without any of the cost of real 3D (no
 * lighting, no shadows, no depth sorting), and the angle is accumulated rather than derived from the
 * clock, so a change of speed never makes a card jump. Written here for this orb (orbScene.ts) with
 * sprites; only data: pictures are loaded (the previews main reads, docs:preview), never a web or
 * file address.
 */
import * as THREE from 'three';

/** At most this many pictures circle the orb (the newest). */
import { ORBIT_MAX } from './orbitMax';

export { ORBIT_MAX };
/** The ring's radius: outside the shell (2.0) and the memory constellation (2.5). */
export const ORBIT_RADIUS = 3.15;
/** Each card's height in scene units; its width follows the picture. */
const CARD_HEIGHT = 0.62;
/** Turns per second at full motion: a slow drift, one lap in about 50 s. */
const SPIN = 0.125;
const FADE_PER_SEC = 1.6;

const SAFE_PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

/** The pictures to circle: data: pictures only, each once, the newest ORBIT_MAX. */
export function orbitPictures(urls: readonly string[]): string[] {
  const out: string[] = [];
  for (const url of urls) if (typeof url === 'string' && SAFE_PICTURE.test(url) && !out.includes(url)) out.push(url);
  return out.slice(-ORBIT_MAX);
}

/** Where slot `i` of `n` sits on the ring (radians): evenly spread. */
export function slotAngle(i: number, n: number): number {
  return n > 0 ? (i / n) * Math.PI * 2 : 0;
}

interface Card {
  url: string;
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  texture: THREE.Texture | null;
  /** Where on the ring, eased towards its slot so a new picture makes room smoothly. */
  offset: number;
  slot: number;
  fade: number;
  leaving: boolean;
  aspect: number;
}

export interface Shelf {
  set(urls: readonly string[]): void;
  /** One frame: `dt` scene seconds, `still` = reduced motion, `whole` = how assembled the orb is (0-1). */
  step(dt: number, still: boolean, whole: number): void;
  count(): number;
  dispose(): void;
}

export function createShelf(parent: THREE.Object3D, load: (url: string, done: (t: THREE.Texture) => void) => void = defaultLoad): Shelf {
  const group = new THREE.Group();
  // Tilted so the ring reads as an orbit from the camera, not a flat line through the orb.
  group.rotation.set(0.38, 0, 0.14);
  parent.add(group);
  let cards: Card[] = [];
  let spin = 0;
  let disposed = false;

  const drop = (card: Card) => {
    group.remove(card.sprite);
    card.texture?.dispose();
    card.material.dispose();
  };

  return {
    set(urls) {
      if (disposed) return;
      const wanted = orbitPictures(urls);
      for (const card of cards) if (!wanted.includes(card.url)) card.leaving = true;
      for (const url of wanted) {
        if (cards.some((c) => c.url === url && !c.leaving)) continue;
        const material = new THREE.SpriteMaterial({ transparent: true, opacity: 0, depthWrite: false });
        const sprite = new THREE.Sprite(material);
        sprite.scale.set(CARD_HEIGHT, CARD_HEIGHT, 1);
        const card: Card = { url, sprite, material, texture: null, offset: 0, slot: 0, fade: 0, leaving: false, aspect: 1 };
        load(url, (texture) => {
          if (disposed || card.leaving) {
            texture.dispose();
            return;
          }
          texture.colorSpace = THREE.SRGBColorSpace;
          card.texture = texture;
          material.map = texture;
          material.needsUpdate = true;
          const image = texture.image as { width?: number; height?: number } | undefined;
          if (image?.width && image?.height) card.aspect = Math.min(2, Math.max(0.5, image.width / image.height));
          sprite.scale.set(CARD_HEIGHT * card.aspect, CARD_HEIGHT, 1);
        });
        group.add(sprite);
        cards.push(card);
      }
      const staying = cards.filter((c) => !c.leaving);
      staying.forEach((c, i) => {
        c.slot = slotAngle(i, staying.length);
        // A new card starts at its slot (it fades in there); the others glide.
        if (c.fade === 0 && !c.texture) c.offset = c.slot;
      });
    },
    step(dt, still, whole) {
      if (disposed || cards.length === 0) return;
      if (!still) spin += dt * SPIN * Math.PI * 2;
      const ease = Math.min(1, dt * 2);
      for (const card of cards) {
        card.fade = card.leaving ? Math.max(0, card.fade - dt * FADE_PER_SEC) : Math.min(1, card.fade + (card.texture ? dt * FADE_PER_SEC : 0));
        let d = card.slot - card.offset;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        card.offset += d * ease;
        const a = spin + card.offset;
        card.sprite.position.set(Math.cos(a) * ORBIT_RADIUS, 0, Math.sin(a) * ORBIT_RADIUS);
        // Behind the orb the card dims, so it reads as passing behind it.
        const front = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(a));
        card.material.opacity = 0.92 * card.fade * whole * front;
      }
      const gone = cards.filter((c) => c.leaving && c.fade === 0);
      if (gone.length) {
        gone.forEach(drop);
        cards = cards.filter((c) => !gone.includes(c));
      }
    },
    count() {
      return cards.filter((c) => !c.leaving).length;
    },
    dispose() {
      disposed = true;
      cards.forEach(drop);
      cards = [];
      parent.remove(group);
    },
  };
}

function defaultLoad(url: string, done: (t: THREE.Texture) => void): void {
  if (!SAFE_PICTURE.test(url)) return;
  new THREE.TextureLoader().load(url, done, undefined, () => {
    /* a picture that cannot be read is simply not shown */
  });
}
