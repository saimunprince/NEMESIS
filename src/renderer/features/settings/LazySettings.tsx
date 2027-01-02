import { lazy, Suspense } from 'react';
import type { SettingsViewProps } from './SettingsView';

// Version 1: Settings and its sections are the largest part of the interface and none of it is on the
// home screen, so the script loads when Settings is first opened (as the full pages do, App.tsx PS-06).
const Loaded = lazy(() => import('./SettingsView').then((m) => ({ default: m.SettingsView })));

/** Settings, loaded at its first opening. Closed, it draws nothing and loads nothing. */
export function SettingsView(props: SettingsViewProps) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
