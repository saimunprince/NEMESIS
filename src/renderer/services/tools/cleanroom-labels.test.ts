// Clean-room black-box tests for src/renderer/services/tools/labels.ts (docs/cleanroom/extras.md, section 2).
// Only the fallback rule and the label set are contracts; the label wording is free (see the spec).
import { describe, expect, it } from 'vitest';
import { toolLabel } from './labels';

const NAMED = [
  'remember', 'recall', 'forget', 'correct_memory', 'follow_up', 'manage_notes', 'manage_tasks', 'web_search',
  'take_screenshot', 'clipboard_read', 'clipboard_write', 'send_notification', 'play_media', 'media_control',
  'show_visual', 'open_info_panel', 'show_screen', 'switch_character',
];

describe('toolLabel', () => {
  it('gives every named app tool its own short label, not the plain fallback', () => {
    for (const name of NAMED) {
      const label = toolLabel(name);
      expect(typeof label).toBe('string');
      expect(label.length).toBeGreaterThan(0);
      expect(label.length).toBeLessThanOrEqual(40);
      expect(label).not.toBe(name.replace(/_/g, ' '));
    }
  });

  it('labels are distinct', () => {
    const labels = NAMED.map(toolLabel);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('an unknown tool name is shown with underscores as spaces', () => {
    expect(toolLabel('open_the_pod_bay_doors')).toBe('open the pod bay doors');
    expect(toolLabel('x')).toBe('x');
  });

  it('an empty name is "Tool"', () => {
    expect(toolLabel('')).toBe('Tool');
  });

  it('the label for Visual Hub keeps the feature name', () => {
    expect(toolLabel('show_visual')).toContain('Visual Hub');
  });
});
