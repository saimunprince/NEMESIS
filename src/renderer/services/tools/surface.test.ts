import { describe, expect, it } from 'vitest';
import { createToolRegistry } from './registry';

/**
 * Plan M4: the tool list the brain is offered (names, descriptions, argument schemas) is a golden
 * snapshot. Any change fails until it is re-approved with `vitest -u`, and the snapshot's diff is
 * read in review like any other change. The prompt itself: jarvis-voice/tests/test_prompt_surface.py.
 */
describe('tool surface', () => {
  it('matches the approved tool list', () => {
    const registry = createToolRegistry({ ipc: { invoke: async () => null } as never });
    expect(JSON.stringify(registry.definitions(), null, 1)).toMatchSnapshot();
  });
});
