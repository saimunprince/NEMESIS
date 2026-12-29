// Ported from Sense.cs, class Backdrop: how bright and how busy the desktop is around a window, so its glass can be
// dense over a page of text and thin over a quiet one. Only a thin frame outside each window is read, from a small thumbnail of the
// screen, in memory; nothing is kept. the cockpit read the screen every 450 ms; here it is far rarer (see main.ts) and costs the
// cockpit's own frames nothing, because it runs in the main process.

export type Rect = [number, number, number, number];

/**
 * `bgra` is a thumbnail of the screen (BGRA, `tw` x `th`); `sx`, `sy` turn screen pixels (the rects' units) into thumbnail pixels.
 * Returns one value per rect: the mean brightness of the four strips around it, raised by how busy they are (text behind glass
 * disturbs reading as much as brightness does). .3 when no strip lies on the screen, as the cockpit does.
 */
export function ringLuma(bgra: Uint8Array | Buffer, tw: number, th: number, sx: number, sy: number, rects: Rect[], sw: number, shh: number): number[] {
  return rects.map(([x, y, w, h]) => {
    const strips: Rect[] = [[x, y - 30, w, 8], [x, y + h + 24, w, 8], [x - 34, y, 8, h], [x + w + 28, y, 8, h]];
    let sum = 0, sq = 0, n = 0;
    for (const [qx, qy, qw, qh] of strips) {
      if (qx < 0 || qy < 0 || qx + qw > sw || qy + qh > shh || qw <= 0 || qh <= 0) continue;
      // 96 cells along the strip, each the mean of what it covers (StretchBlt with HALFTONE did the same).
      const long = qw >= qh; const x0 = qx * sx, y0 = qy * sy, x1 = (qx + qw) * sx, y1 = (qy + qh) * sy;
      for (let c = 0; c < 96; c++) {
        const a = c / 96, b = (c + 1) / 96;
        const cx0 = long ? x0 + (x1 - x0) * a : x0, cx1 = long ? x0 + (x1 - x0) * b : x1, cy0 = long ? y0 : y0 + (y1 - y0) * a, cy1 = long ? y1 : y0 + (y1 - y0) * b;
        const ix0 = Math.max(0, Math.floor(cx0)), ix1 = Math.min(tw - 1, Math.max(ix0, Math.ceil(cx1) - 1)), iy0 = Math.max(0, Math.floor(cy0)), iy1 = Math.min(th - 1, Math.max(iy0, Math.ceil(cy1) - 1));
        let v = 0, k = 0;
        for (let yy = iy0; yy <= iy1; yy++) for (let xx = ix0; xx <= ix1; xx++) { const i = (yy * tw + xx) * 4; v += (bgra[i + 2] * .30 + bgra[i + 1] * .59 + bgra[i] * .11) / 255; k++; }
        if (k > 0) { v /= k; sum += v; sq += v * v; n++; }
      }
    }
    if (n === 0) return .3;
    const mean = sum / n, busy = Math.sqrt(Math.max(0, sq / n - mean * mean)); return Math.max(mean, .18 + busy * 3.2);
  });
}
