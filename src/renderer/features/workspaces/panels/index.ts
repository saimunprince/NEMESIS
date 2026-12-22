/**
 * The built-in panel types. Imported once (WorkspaceHub.tsx). `browser` (Phase D) and `map`
 * (Phase E, lazy-loaded) are real panels now; the placeholder slots in PendingPanel.tsx stay for
 * tests and for a build that leaves one out. A saved `geomap` panel opens as `map` (alias).
 */
import { aliasPanel, panelDefinition, registerPanel } from '../registry';
import { visualPanel } from './VisualPanel';
import { tasksPanel } from './TasksPanel';
import { filesPanel } from './FilesPanel';
import { researchPanel } from './ResearchPanel';
import { monitoringPanel } from './MonitoringPanel';
import { browserPanel } from './BrowserWorkspacePanel';
import { mapPanel, LEGACY_GEOMAP_PANEL_TYPE } from './MapWorkspacePanel';

let done = false;

export function registerBuiltInPanels(): void {
  if (done) return;
  done = true;
  registerPanel(visualPanel);
  registerPanel(tasksPanel);
  registerPanel(filesPanel);
  registerPanel(researchPanel);
  registerPanel(monitoringPanel);
  // A panel registered earlier (a test, another build) is kept.
  if (!panelDefinition('browser')) registerPanel(browserPanel);
  if (!panelDefinition('map')) registerPanel(mapPanel);
  aliasPanel(LEGACY_GEOMAP_PANEL_TYPE, mapPanel.type);
}
