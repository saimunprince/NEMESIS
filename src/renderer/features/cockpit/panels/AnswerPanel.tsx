import { language } from '../../../i18n';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { ck } from '../strings';
import type { Slot } from './slot';

/** How long an answer stays before it closes by itself, in seconds (plan row U30): never under 14 s, longer for longer text. */
export const answerStay = (text: string, given = 0): number => Math.max(14, given) + text.length / 14;

/** Answer (plan row U31): a title, the answer (up to 24 lines), and where it came from. */
export function AnswerPanel({ title, body, source, ...slot }: Slot & { title: string; body: string; source?: string }) {
  return (
    <Panel title={title} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      {/* Plain text for a screen reader: no wipe on long body text. */}
      <p className="ck-answer">{body}</p>
      {source && <p {...arrive(0.3, 'ck-hint ck-answer-source')}>{ck('answerSource', { source })}</p>}
    </Panel>
  );
}
