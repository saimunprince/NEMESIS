import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { CameraUse, SavedCamera } from '../../services/camera';
import type { FaceEngine } from '../../services/face/engine';
import type { FaceFrame } from '../../services/face/geometry';
import { FaceScan, type ScanProblem } from './FaceScan';
import { EnrolScan, SECTORS, type EnrolHint, type EnrolPhase, type PrintFn } from './scan';
import { ft, type FaceKey } from './faceStrings';

const HINTS: Record<Exclude<EnrolHint, ''>, FaceKey> = {
  none: 'face.hintNone',
  closer: 'face.hintCloser',
  back: 'face.hintBack',
  centre: 'face.hintCentre',
  straight: 'face.hintStraight',
  dark: 'face.hintDark',
  bright: 'face.hintBright',
  look: 'face.hintLook',
  less: 'face.hintLess',
  come_back: 'face.hintComeBack',
};

export const hintText = (hint: EnrolHint): string => (hint ? ft(HINTS[hint]) : '');

interface View {
  phase: EnrolPhase;
  hint: EnrolHint;
  mapped: number;
  blinked: boolean;
}

const START: View = { phase: 'search', hint: 'none', mapped: 0, blinked: false };

interface Props {
  /** Whose scan this is, for the camera flag. */
  why: CameraUse;
  saved: SavedCamera | null;
  /** The scan is complete and the camera is going off: the face prints, to save or to drop. */
  onDone: (templates: number[][]) => void;
  onCancel: () => void;
  /** Tests only. */
  engine?: () => FaceEngine;
  scan?: () => EnrolScan;
}

/**
 * The guided face scan as one step of a window: the live camera view, what to do now, and "Scan
 * again" when the scan did not hold together. Face Lock's set-up and a person's face scan (People)
 * both use it. The face prints are in this window's memory only until `onDone` hands them on;
 * leaving the step for any reason drops whatever was gathered.
 */
export function EnrolScanStep({ why, saved, onDone, onCancel, engine, scan: makeScan = () => new EnrolScan() }: Props) {
  const scan = useRef<EnrolScan | null>(null);
  if (!scan.current) scan.current = makeScan();
  const [view, setView] = useState<View>(START);
  const [problem, setProblem] = useState<ScanProblem | null>(null);

  useEffect(
    () => () => {
      scan.current?.reset();
    },
    [],
  );

  const onFrame = (frame: FaceFrame, now: number, print: PrintFn) => {
    const s = scan.current!;
    s.frame(frame, now, print);
    if (s.phase === 'ready') {
      // The scan is complete: the camera goes off (this step is left) before anything else is asked.
      const templates = s.templates();
      s.reset();
      onDone(templates);
      return;
    }
    setView((v) => (v.phase === s.phase && v.hint === s.hint && v.mapped === s.mapped && v.blinked === s.blinked ? v : { phase: s.phase, hint: s.hint, mapped: s.mapped, blinked: s.blinked }));
  };

  const scanAgain = () => {
    scan.current!.reset();
    setView(START);
  };

  const instruction =
    view.phase === 'search'
      ? ft('enrol.search')
      : view.phase === 'centre'
        ? ft('enrol.centre')
        : view.phase === 'angles'
          ? ft('enrol.angles', { n: view.mapped, of: SECTORS })
          : view.phase === 'blink'
            ? view.blinked
              ? ft('enrol.hold')
              : ft('enrol.blink')
            : '';

  return (
    <div className="nx-face-body">
      <FaceScan why={why} saved={saved} active={view.phase !== 'failed'} onFrame={onFrame} onProblem={setProblem} engine={engine}>
        {view.phase === 'angles' && (
          <span className="nx-face-ring" aria-hidden="true">
            {Array.from({ length: SECTORS }, (_, i) => (
              <i key={i} data-on={i < view.mapped ? 'true' : undefined} />
            ))}
          </span>
        )}
      </FaceScan>
      {view.phase === 'failed' ? (
        <>
          <p className="nx-face-say" role="alert">
            {ft('enrol.unsteady')}
          </p>
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-primary" onClick={scanAgain}>
              {ft('enrol.scanAgain')}
            </button>
          </div>
        </>
      ) : (
        !problem && (
          <p className="nx-face-say" role="status">
            {instruction}
            {hintText(view.hint) && <em> {hintText(view.hint)}</em>}
          </p>
        )
      )}
      <p className="nx-face-foot">{ft('face.onDevice')}</p>
      <div className="nx-set-actions">
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
