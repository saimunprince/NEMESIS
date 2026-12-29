// What went over the network and how busy the PC was lately, kept while the cockpit reads it anyway, so the Network and This PC windows open with their history in place.
const Keep = 48; let last = 0;
export const net = { down: [] as number[], up: [] as number[], n: 0, topDown: 0, topUp: 0, cpu: [] as number[], ram: [] as number[] };
/** One reading a second at most; after a long pause the line starts again instead of joining two different times. */
export function noteNet(down: number, up: number, cpu: number, ram: number, now = performance.now()): void {
  if (!(down >= 0) || !(up >= 0) || now - last < 820) return; if (last && now - last > 8000) { net.down = []; net.up = []; net.cpu = []; net.ram = []; } last = now;
  for (const [l, v] of [[net.down, down], [net.up, up], [net.cpu, cpu], [net.ram, ram]] as [number[], number][]) { l.push(v); if (l.length > Keep) l.shift(); } net.n++; net.topDown = Math.max(net.topDown, down); net.topUp = Math.max(net.topUp, up);
}
