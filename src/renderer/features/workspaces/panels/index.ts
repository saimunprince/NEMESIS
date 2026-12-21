/**
 * The built-in panel types. Imported once (WorkspaceHub.tsx); Phase D / E replace the `browser` and
 * `map` slots by calling registerPanel with their own definition after this module has loaded.
 */
import { panelDefinition, registerPanel } from '../registry';
import { visualPanel } from './VisualPanel';
import { tasksPanel } from './TasksPanel';
import { filesPanel } from './FilesPanel';
import { researchPanel } from './ResearchPanel';
import { monitoringPanel } from './MonitoringPanel';
import { browserSlot, mapSlot } from './PendingPanel';

let done = false;

export function registerBuiltInPanels(): void {
  if (done) return;
  done = true;
  registerPanel(visualPanel);
  registerPanel(tasksPanel);
  registerPanel(filesPanel);
  registerPanel(researchPanel);
  registerPanel(monitoringPanel);
  // Slots: a real panel registered earlier (or later) wins over the placeholder.
  if (!panelDefinition('browser')) registerPanel(browserSlot);
  if (!panelDefinition('map')) registerPanel(mapSlot);
}
