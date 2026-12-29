/**
 * Synthesis takes real time (the wake score is about 180 ms of maths), so it happens here, off the UI thread, before
 * anything needs it. Same idea as Sounds.Prepare() in the cockpit.
 */
import { render } from './synth';

interface Scope {
  onmessage: ((e: MessageEvent<{ name: string }>) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
}
const scope = self as unknown as Scope;

scope.onmessage = (e) => {
  const name = e.data.name;
  try {
    const r = render(name);
    scope.postMessage({ name, left: r.left, right: r.right, rate: r.rate }, [r.left.buffer, r.right.buffer]);
  } catch (err) {
    scope.postMessage({ name, error: err instanceof Error ? err.message : String(err) }, []);
  }
};
