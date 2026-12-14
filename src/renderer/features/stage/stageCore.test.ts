import { describe, expect, it } from 'vitest';
import { stageCore } from './Stage';

describe('the home state while the work desk has a job', () => {
  it('says Working where it would say Standby or Ready', () => {
    expect(stageCore('offline', 1)).toBe('tool');
    expect(stageCore('idle', 2)).toBe('tool');
    expect(stageCore('completed', 1)).toBe('tool');
  });

  it('is unchanged with no job', () => {
    expect(stageCore('offline', 0)).toBe('offline');
    expect(stageCore('idle', 0)).toBe('idle');
  });

  it('never hides what the conversation is doing, a question for the user, or a problem', () => {
    for (const core of ['error', 'approval', 'starting', 'speaking', 'transcribing', 'listening', 'thinking', 'vision', 'memory', 'tool'] as const) {
      expect(stageCore(core, 3)).toBe(core);
    }
  });
});
