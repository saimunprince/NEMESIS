import { Component, Fragment } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { t } from '../i18n';
import { Icon } from './Icon';
import { PageShell } from './PageShell';

/** The most of an error's own text that goes into one log line. */
const MESSAGE_CHARS = 300;
const STACK_FRAMES = 3;

/**
 * One line for the app log. The page's console errors are copied into the main log file by
 * electron/main.js ('console-message'), where log-redact.js takes keys and tokens out. This text
 * is for the log only: it is never drawn on screen, because an error's message can hold a file
 * path or a key.
 */
export function errorLine(scope: string, error: unknown, info?: { componentStack?: string | null }): string {
  const name = error instanceof Error ? error.name : typeof error;
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const message = raw.replace(/\s+/g, ' ').trim().slice(0, MESSAGE_CHARS);
  const where = String(info?.componentStack ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, STACK_FRAMES)
    .join(' < ')
    .slice(0, MESSAGE_CHARS);
  return `[PageError] scope=${scope.replace(/[^\w:-]/g, '_').slice(0, 40)} ${name}: ${message}${where ? ` | ${where}` : ''}`;
}

interface Props {
  /** What failed, for the log: "page:status", "window". */
  scope: string;
  /** A page: the panel is a page with Close, like the one that failed. Left out: the whole window. */
  onClose?: () => void;
  /** The part is mounted but not on screen (Settings while closed): a failure shows nothing until it is opened. */
  hidden?: boolean;
  /** A part of the home screen (Stage, TopBar, a drawer pane): a small in-place panel with "Load it again". */
  part?: boolean;
  children: ReactNode;
}

/**
 * A throw while one part draws stops at this part: the rest of the window stays, and a small
 * panel says the part failed and offers to load it again. Without it React unmounts everything
 * and the window goes blank.
 */
export class ErrorBoundary extends Component<Props, { failed: boolean; round: number }> {
  state = { failed: false, round: 0 };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(errorLine(this.props.scope, error, info));
  }

  /** Mount the part again from nothing. */
  private retry = (): void => this.setState((state) => ({ failed: false, round: state.round + 1 }));

  render(): ReactNode {
    const { onClose, hidden, part, scope, children } = this.props;
    if (!this.state.failed) return <Fragment key={this.state.round}>{children}</Fragment>;
    if (hidden) return null;
    if (part)
      return (
        <div className="nx-part-failed" role="alert" data-failed="part" data-scope={scope.replace(/[^\w:-]/g, '_').slice(0, 40)}>
          <div className="nx-empty">
            <p className="nx-empty-title">{t('pageError.partTitle')}</p>
            <p className="nx-empty-body">{t('pageError.body')}</p>
            <p>
              <button type="button" className="nx-btn" onClick={this.retry}>
                <Icon name="refresh" size={15} />
                {t('pageError.reloadPart')}
              </button>
            </p>
          </div>
        </div>
      );
    if (onClose)
      return (
        <PageShell id="nx-page-failed" title={t('pageError.title')} icon="alert" onClose={onClose}>
          <div className="nx-page-body" role="alert">
            <div className="nx-empty">
              <p className="nx-empty-body">{t('pageError.body')}</p>
              <p>
                <button type="button" className="nx-btn" onClick={this.retry}>
                  <Icon name="refresh" size={15} />
                  {t('pageError.reload')}
                </button>
              </p>
            </div>
          </div>
        </PageShell>
      );
    return (
      <div className="nx-page-body" role="alert" data-failed="window">
        <div className="nx-empty">
          <h2 className="nx-empty-title">{t('pageError.windowTitle')}</h2>
          <p className="nx-empty-body">{t('pageError.body')}</p>
          <p>
            <button type="button" className="nx-btn" onClick={() => window.location.reload()}>
              <Icon name="refresh" size={15} />
              {t('pageError.reloadWindow')}
            </button>
          </p>
        </div>
      </div>
    );
  }
}
