// An Answer sample. the cockpit's Acts.cs Demo() has no answer case (it only appears for a scene with a headline or long notices),
// so this sample reuses wording from Acts.cs: the "speak" demonstration reply and the Today demo's notes.
import { S } from '../../strings';
export function demoAnswer(): { Demo: boolean; Title: string; Body: string; Source: string | null; Tone_: string } {
  return {
    Demo: true, Title: S.demo.answer.title,
    Body: S.demo.answer.body, Source: null, Tone_: 'normal',
  };
}
