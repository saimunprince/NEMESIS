import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_STATES } from '../state/coreState';
import { ACTIVE_KEY, CHARACTER_EVENT } from './persona';
import { applyTheme, setAccent, setTheme } from './theme';
import {
  AURAS,
  ORB_COLOURS_KEY,
  ORB_LOOK_EVENT,
  ORB_STYLE_KEY,
  auraPalettes,
  currentLook,
  lookAccent,
  lookFor,
  lookKey,
  mixHex,
  ownColours,
  setOwnColours,
  setStyleChoice,
  styleChoice,
} from './orbLook';

const store = () => {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
};

afterEach(() => {
  delete document.documentElement.dataset.accent;
});

describe('which orb a character gets', () => {
  it('Jarvis and the male characters keep the holographic orb', () => {
    expect(lookFor({ id: 'male_jarvis', gender: 'male' }).style).toBe('holo');
    expect(lookFor({ id: 'male_mentor', gender: 'male' }).style).toBe('holo');
  });

  it('each female character gets the aura in her own colours', () => {
    const seen = new Set<string>();
    for (const id of Object.keys(AURAS)) {
      const look = lookFor({ id, gender: 'female' }, 'character', true);
      expect(look.style).toBe('aura');
      expect(look.colours).toEqual(AURAS[id]);
      seen.add(lookKey(look));
    }
    expect(seen.size).toBe(Object.keys(AURAS).length);
  });

  it("a female character made in the editor takes the companion's colours", () => {
    expect(lookFor({ id: 'custom_ab12', gender: 'female' }).colours).toEqual(AURAS.female_soulmate);
  });

  it("the person's choice wins over the character", () => {
    expect(lookFor({ id: 'female_bestie', gender: 'female' }, 'holo').style).toBe('holo');
    const aura = lookFor({ id: 'male_jarvis', gender: 'male' }, 'aura');
    expect(aura.style).toBe('aura');
    expect(aura.colours).toEqual(AURAS.female_soulmate);
  });

  it('the active character is read from storage', () => {
    const s = store();
    expect(currentLook(s).style).toBe('holo');
    s.setItem(ACTIVE_KEY, 'female_listener');
    expect(currentLook(s)).toEqual({ style: 'aura', colours: AURAS.female_listener, own: false });
    s.setItem(ORB_COLOURS_KEY, 'own');
    expect(currentLook(s)).toEqual({ style: 'aura', colours: AURAS.female_listener, own: true });
  });
});

describe('the choice in Settings', () => {
  it('follows the character until a person picks an orb, and is kept', () => {
    const s = store();
    expect(styleChoice(s)).toBe('character');
    setStyleChoice('aura', s);
    expect(s.getItem(ORB_STYLE_KEY)).toBe('aura');
    expect(styleChoice(s)).toBe('aura');
    setStyleChoice('character', s);
    expect(s.getItem(ORB_STYLE_KEY)).toBeNull();
  });

  it('tells this window, so its orbs are made again', () => {
    const heard = vi.fn();
    window.addEventListener(ORB_LOOK_EVENT, heard);
    setStyleChoice('holo', store());
    window.removeEventListener(ORB_LOOK_EVENT, heard);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('an unknown stored value is read as following the character', () => {
    const s = store();
    s.setItem(ORB_STYLE_KEY, 'sparkles');
    expect(styleChoice(s)).toBe('character');
  });
});

describe("the aura's colours for each state", () => {
  const base = AURAS.female_soulmate;

  it('has every state, the resting one in her own colours', () => {
    const p = auraPalettes(base, null);
    expect(Object.keys(p).sort()).toEqual([...CORE_STATES].sort());
    expect(p.idle).toEqual({ ...base, glow: 1 });
  });

  it('keeps the meaning of a question waiting and of a fault for every character', () => {
    const a = auraPalettes(AURAS.female_bestie, null);
    const b = auraPalettes(AURAS.female_listener, null);
    expect(a.approval).toEqual(b.approval);
    expect(a.error).toEqual(b.error);
  });

  it('is brighter while she listens and speaks than when she is on standby', () => {
    const p = auraPalettes(base, null);
    expect(p.listening.glow).toBeGreaterThan(p.offline.glow);
    expect(p.speaking.glow).toBeGreaterThan(p.idle.glow);
  });

  it('an accent colour (change_look) recolours her', () => {
    const p = auraPalettes(base, [40, 200, 120]);
    expect(p.idle.equator).toBe((40 << 16) | (200 << 8) | 120);
    expect(p.idle.equator).not.toBe(base.equator);
  });

  it('mixes two colours channel by channel', () => {
    expect(mixHex(0x000000, 0xffffff, 0.5)).toBe(0x808080);
    expect(mixHex(0xff0000, 0x0000ff, 0)).toBe(0xff0000);
    expect(mixHex(0xff0000, 0x0000ff, 2)).toBe(0x0000ff);
  });
});

describe("by default she wears Jarvis's colours", () => {
  afterEach(() => {
    localStorage.clear();
    applyTheme();
  });

  it('the interface stays cyan and her look is the shared Jarvis aura', () => {
    localStorage.setItem(ACTIVE_KEY, 'female_soulmate');
    window.dispatchEvent(new CustomEvent(CHARACTER_EVENT));
    const look = currentLook();
    expect(look).toMatchObject({ style: 'aura', own: false });
    expect(lookKey(look)).toBe('aura:jarvis');
    expect(lookAccent(look)).toBeNull();
    expect(document.documentElement.dataset.accent).toBeUndefined();
  });

  it('turning her own colours on and off changes the look and is kept', () => {
    setOwnColours(true);
    expect(ownColours()).toBe(true);
    expect(localStorage.getItem(ORB_COLOURS_KEY)).toBe('own');
    setOwnColours(false);
    expect(ownColours()).toBe(false);
    expect(localStorage.getItem(ORB_COLOURS_KEY)).toBeNull();
  });
});

describe('the interface takes her colour when she wears her own', () => {
  afterEach(() => {
    localStorage.clear();
    applyTheme();
  });
  beforeEach(() => setOwnColours(true));

  const pick = (id: string) => {
    localStorage.setItem(ACTIVE_KEY, id);
    window.dispatchEvent(new CustomEvent(CHARACTER_EVENT));
  };
  const rgbOf = (c: number) => [(c >> 16) & 255, (c >> 8) & 255, c & 255].join(',');

  it('a female character colours the default theme with her aura; Jarvis keeps the cyan', () => {
    pick('female_assistant');
    expect(lookAccent()).toEqual([(AURAS.female_assistant.equator >> 16) & 255, (AURAS.female_assistant.equator >> 8) & 255, AURAS.female_assistant.equator & 255]);
    expect(document.documentElement.dataset.accent).toBe(rgbOf(AURAS.female_assistant.equator));
    pick('male_jarvis');
    expect(lookAccent()).toBeNull();
    expect(document.documentElement.dataset.accent).toBeUndefined();
  });

  it('choosing the holo orb for her keeps the cyan', () => {
    pick('female_soulmate');
    setStyleChoice('holo');
    expect(document.documentElement.dataset.accent).toBeUndefined();
  });

  it('a theme the user picked, or a colour Jarvis set, comes first', () => {
    pick('female_soulmate');
    setTheme('hacker');
    expect(document.documentElement.dataset.accent).toBeUndefined();
    setTheme('default');
    expect(document.documentElement.dataset.accent).toBe(rgbOf(AURAS.female_soulmate.equator));
    setAccent('#22cc88');
    expect(document.documentElement.dataset.accent).not.toBe(rgbOf(AURAS.female_soulmate.equator));
    // Her orb keeps her own colours under her interface colour; only Jarvis's accent recolours it.
    expect(auraPalettes(AURAS.female_soulmate).idle.equator).not.toBe(AURAS.female_soulmate.equator);
  });
});
