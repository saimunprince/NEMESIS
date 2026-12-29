// The Steps sample, from Acts.cs Demo("steps") and StepTask(). The App plays sound "task" at .7 when it opens it.
import { S } from '../../strings';
export function demoSteps(): { Demo: boolean; Title: string; Items: string[] } {
  return { Demo: true, Title: S.demo.steps.title, Items: [...S.demo.steps.items] };
}

/**
 * Acts.cs StepTask(): the demo walks its steps on its own. The first step completes 2.0 s after opening, each next one 1.2 s later;
 * "tick" plays on each step, "done" on the last, and then the window closes 6 s later (Until = now + 6).
 * Call tick(now) every frame while the demo runs; it returns false once finished or when the window is gone.
 */
export class DemoStepsRun {
  private left = 4; private at: number;
  constructor(now: number, private readonly play: (sound: string) => void) { this.at = now + 2.0; }
  tick(now: number, s: { At: number; Until: number; Leaving: number } | null): boolean {
    if (this.left <= 0) return false; if (!s || s.Leaving >= 0) { this.left = 0; return false; }
    if (now > this.at) { s.At++; this.left--; this.at = now + 1.2; if (this.left === 0) { this.play('done'); s.Until = now + 6; } else this.play('tick'); }
    return true;
  }
  stop() { this.left = 0; }
}

/**
 * Typing.cs TaskNow(): a "task" event from the core. Same title and items as the open (non-demo) window: update it in place
 * ("tick" when it moved forward and is still working). Otherwise open a new one. Keep: 6 s after done, 14 s after failed or
 * stopped, no limit (0) while working. Ignored when items is empty.
 */
export function taskSeconds(state: string): number { return state !== 'working' ? state === 'done' ? 6 : 14 : 0; }
