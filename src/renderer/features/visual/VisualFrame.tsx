import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { extractHtml, guardHtml } from '../../services/visual/html';

/** While a page is being written the frame is redrawn at most this often (a redraw restarts it). */
export const REDRAW_MS = 600;

/**
 * A page the brain wrote, in a frame that can run its own script and nothing else:
 * `sandbox="allow-scripts"` only (no same-origin, forms, pop-ups or top navigation), the page in
 * `srcdoc`, and the page's own strict policy (services/visual/html.ts) so it cannot load or send
 * anything. The main process also refuses navigation inside it (frame-guard.js).
 * `style` is the Visual Hub's zoom: it sizes and moves the frame from outside, never the page.
 */
export function VisualFrame({ raw, live, title, style }: { raw: string; live: boolean; title: string; style?: React.CSSProperties }) {
  const [doc, setDoc] = useState(() => guardHtml(extractHtml(raw)));
  const latest = useRef(raw);
  latest.current = raw;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!live) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      setDoc(guardHtml(extractHtml(raw)));
      return;
    }
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setDoc(guardHtml(extractHtml(latest.current)));
    }, REDRAW_MS);
  }, [raw, live]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  if (!doc) return null;
  return <iframe className="nx-visual-frame" title={title || t('nav.visual')} sandbox="allow-scripts" srcDoc={doc} referrerPolicy="no-referrer" style={style} />;
}
