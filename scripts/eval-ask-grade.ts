import { checkAnswerProgram } from '../server/modules/ask';
import type { EvalCase } from './eval-ask-cases';

export type EvalVerdict = 'pass' | 'wrong' | 'partial' | 'blank';

export interface EvalGrade {
  readonly verdict: EvalVerdict;
  readonly reason: string;
}

/**
 * Grades one `Answer program` the way a visitor would meet it: blank, cut
 * short, about something else, or right.
 */
export function gradeAnswer(testCase: EvalCase, program: string): EvalGrade {
  const check = checkAnswerProgram(program);
  if (!check.usable) return { verdict: 'blank', reason: 'nothing would appear on screen' };
  if (!testCase.expect.some((name) => check.components.includes(name))) {
    return {
      verdict: 'wrong',
      reason: `expected ${testCase.expect.join(' or ')}, got ${check.components.join(', ')}`,
    };
  }
  const missing = (testCase.holds ?? []).filter((text) => !program.includes(text));
  if (missing.length > 0) return { verdict: 'wrong', reason: `missing ${missing.join(', ')}` };
  if (!check.complete) return { verdict: 'partial', reason: 'part of the answer was dropped' };
  return { verdict: 'pass', reason: check.components.join(', ') };
}
