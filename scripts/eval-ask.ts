/**
 * Asks the real Ask model gitg's typed questions and reports how many answers
 * a visitor could use.
 *
 *   bun scripts/eval-ask.ts [--runs 2] [--only hubs,follow-dev] [--show]
 *
 * It needs `THESYS_API_KEY` in the environment (`.env`) and calls OpenUI
 * Gateway directly with the prompt and model the server uses, so it needs no
 * database and is not held back by the visitor quotas or the answer cache.
 * Every question is one call against the plan's free allowance. The digest is a
 * fixed example, and the key is never printed. `--show` prints each program
 * that did not pass.
 */
import { createOpenAI } from '@ai-sdk/openai';
import { APICallError, streamText } from 'ai';
import {
  type AnalysisDigest,
  ASK_MAX_OUTPUT_TOKENS,
  ASK_MODEL_ID,
  ASK_REQUEST_TIMEOUT_MS,
  askSystemPrompt,
  askUserMessage,
} from '../server/modules/ask';
import { EVAL_CASES } from './eval-ask-cases';
import { type EvalVerdict, gradeAnswer } from './eval-ask-grade';

/** A pause between calls: free models are rate limited per organization. */
const PAUSE_MS = 2_000;
const MAX_RUNS = 5;

const DIGEST: AnalysisDigest = {
  ecosystems: ['npm'],
  dependencyKinds: ['dev', 'peer', 'prod'],
  diagnosticCodes: ['source_parse_partial'],
  fileClasses: ['config', 'doc', 'source', 'test'],
  hasMultiplePackages: true,
  hasInternalImports: true,
  hasCommunities: true,
};

function fail(line: string): never {
  process.stderr.write(`${line}\n`);
  process.exit(1);
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const apiKey = Bun.env.THESYS_API_KEY?.trim();
if (apiKey === undefined || apiKey === '') fail('Set THESYS_API_KEY to call the real model.');

const runs = Number(option('runs') ?? '1');
if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS) {
  fail(`--runs takes a whole number from 1 to ${MAX_RUNS}.`);
}
const only = option('only')?.split(',');
const unknown = (only ?? []).filter((id) => !EVAL_CASES.some((testCase) => testCase.id === id));
if (unknown.length > 0) fail(`Unknown question: ${unknown.join(', ')}`);
const cases = EVAL_CASES.filter((testCase) => only === undefined || only.includes(testCase.id));
const show = process.argv.includes('--show');

const model = createOpenAI({ baseURL: 'https://api.thesys.dev/v1', apiKey }).chat(ASK_MODEL_ID);
const system = askSystemPrompt();

const totals: Record<EvalVerdict | 'failed', number> = {
  pass: 0,
  partial: 0,
  wrong: 0,
  blank: 0,
  failed: 0,
};
const latencies: number[] = [];

async function askModel(prompt: string): Promise<string> {
  let failure: unknown;
  const result = streamText({
    model,
    system,
    prompt,
    maxOutputTokens: ASK_MAX_OUTPUT_TOKENS,
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(ASK_REQUEST_TIMEOUT_MS),
    onError: ({ error }) => {
      failure = error;
    },
  });
  let program = '';
  for await (const delta of result.textStream) program += delta;
  if (failure !== undefined) throw failure;
  return program;
}

process.stdout.write(`${cases.length} questions, ${runs} run(s) each, ${ASK_MODEL_ID}\n\n`);

let calls = 0;
let exhausted = false;
for (let run = 1; run <= runs && !exhausted; run += 1) {
  for (const testCase of cases) {
    if (calls > 0) await Bun.sleep(PAUSE_MS);
    calls += 1;
    const label = `${testCase.id}${runs > 1 ? ` #${run}` : ''}`.padEnd(22);
    const started = performance.now();
    try {
      const program = await askModel(askUserMessage(testCase.question, DIGEST, testCase.previous));
      latencies.push(performance.now() - started);
      const grade = gradeAnswer(testCase, program);
      totals[grade.verdict] += 1;
      process.stdout.write(`${grade.verdict.padEnd(8)} ${label} ${grade.reason}\n`);
      if (show && grade.verdict !== 'pass') process.stdout.write(`${program}\n\n`);
    } catch (error) {
      // The provider's own text can hold account details; the status is enough.
      const status = APICallError.isInstance(error) ? error.statusCode : undefined;
      if (status === 401 || status === 403) fail('OpenUI Gateway refused the key.');
      if (status === 429) {
        process.stdout.write('\nThe free allowance is used up for now. Results so far:\n');
        exhausted = true;
        break;
      }
      totals.failed += 1;
      process.stdout.write(`failed   ${label} ${status ?? 'no response'}\n`);
    }
  }
}

const graded = latencies.length;
const median = latencies.toSorted((left, right) => left - right)[Math.floor(graded / 2)];
process.stdout.write(
  `\n${totals.pass} of ${graded} passed; ${totals.partial} partial, ${totals.wrong} wrong, ${totals.blank} blank, ${totals.failed} failed calls.\n`,
);
if (median !== undefined) {
  process.stdout.write(`Median time to a finished answer: ${(median / 1000).toFixed(1)} s\n`);
}
