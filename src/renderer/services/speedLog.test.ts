import { beforeEach, describe, expect, it } from 'vitest';
import { clearSpeed, recordSpeed, speedRows, speedSummary } from './speedLog';

describe('voice speed log', () => {
  beforeEach(() => clearSpeed());

  it('keeps numbers and safe part names only', () => {
    recordSpeed({ total_ms: 2345.4, from: 'user_silence', parts: { llm_inference: 1500, 'Bad Key!': 9, transcription: -5 }, tools_ms: 0 }, 1);
    expect(speedRows()).toEqual([{ at: 1, total_ms: 2345, from: 'user_silence', parts: { llm_inference: 1500, transcription: 0 }, tools_ms: 0 }]);
    recordSpeed({ total_ms: 'x' });
    expect(speedRows()).toHaveLength(1);
  });

  it('summarises medians, leaves greetings out, keeps the last 30', () => {
    expect(speedSummary()).toBeNull();
    recordSpeed({ total_ms: 9000, from: 'client_connected', parts: {} });
    for (const ms of [1000, 2000, 3000, 10000]) recordSpeed({ total_ms: ms, from: 'user_silence', parts: { llm_inference: ms / 2, transcription: 100 } });
    const s = speedSummary()!;
    expect(s.turns).toBe(4);
    expect(s.median_ms).toBe(2500);
    expect(s.p90_ms).toBe(10000);
    expect(s.last_ms).toBe(10000);
    expect(s.parts).toEqual([{ key: 'llm_inference', ms: 1250 }, { key: 'transcription', ms: 100 }]);
    for (let i = 0; i < 40; i++) recordSpeed({ total_ms: 1, from: 'user_silence', parts: {} });
    expect(speedRows()).toHaveLength(30);
  });
});
