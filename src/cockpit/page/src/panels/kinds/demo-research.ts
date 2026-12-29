// The Research sample, from Acts.cs Demo("research"). The App plays sound "research" at .8 when it opens it.
import { S } from '../../strings';
import type { ResearchSource } from './research';

export function demoResearch(): { Demo: boolean; Question: string; Finding: string; From: ResearchSource[] } {
  return {
    Demo: true, Question: S.demo.research.question, Finding: S.demo.research.finding,
    From: S.demo.research.from.map(([Name, Says], i) => ({ Name, Says, Holds: i !== 1 })),
  };
}
