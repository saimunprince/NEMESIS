// Sample data for the Explainer (guide) window. the cockpit's Acts.cs Demo() has NO guide sample: in the cockpit the explainer only
// opens from a core scene with a "guide" part. This sample exists only so the web build can show the window without a core;
// its text is written here, not copied from the cockpit. No pictures, because the cockpit's pictures come from its media cache.
import { S } from '../../strings';
import type { Guide } from './scene';

export function demoGuide(): { Demo: boolean; G: Guide; Tab: number; Card: number; Source: string } {
  const G: Guide = {
    Title: S.demo.guide.title, Line: S.demo.guide.line, Pictures: [], Tab: 0, Card: -1,
    Tabs: S.demo.guide.tabs.map(([Name, cards]) => ({ Name, Cards: cards.map(([Label, Text]) => ({ Label, Text })) })),
  };
  return { Demo: true, G, Tab: 0, Card: -1, Source: S.demo.guide.source };
}
