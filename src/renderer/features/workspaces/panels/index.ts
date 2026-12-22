/**
 * The built-in panel types. Imported once (WorkspaceHub.tsx). `map` is lazy-loaded.
 */
import { panelDefinition, registerPanel } from '../registry';
import { visualPanel } from './VisualPanel';
import { tasksPanel } from './TasksPanel';
import { filesPanel } from './FilesPanel';
import { researchPanel } from './ResearchPanel';
import { monitoringPanel } from './MonitoringPanel';
import { browserPanel } from './BrowserWorkspacePanel';
import { mapPanel } from './MapWorkspacePanel';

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
}
