// When the graphics driver restarts, everything on the graphics card is gone. The page starts again by itself, in the state it was in.
const Key = 'cockpit.back', Times = 'cockpit.lost';
/** Set when the page started again after the graphics were lost: whether the cockpit was open. Read once. */
export function wasBack(): { hud: boolean } | null { try { const v = sessionStorage.getItem(Key); sessionStorage.removeItem(Key); return v ? { hud: v === 'hud' } : null; } catch { return null; } }
/** Three times in five minutes and it stops trying: the driver needs more than a new page. */
export function guardCanvas(canvas: HTMLCanvasElement, hud: () => boolean, giveUp: () => void) {
  canvas.addEventListener('webglcontextlost', ev => {
    ev.preventDefault(); let n: number[] = []; const now = Date.now(); try { n = (JSON.parse(sessionStorage.getItem(Times) ?? '[]') as number[]).filter(t => now - t < 300000); } catch { /* none yet */ }
    if (n.length >= 3) { giveUp(); return; } let open = true; try { open = hud(); sessionStorage.setItem(Times, JSON.stringify([...n, now])); sessionStorage.setItem(Key, open ? 'hud' : 'rest'); } catch { /* it starts the usual way */ }
    setTimeout(() => location.reload(), 900);
  });
}
