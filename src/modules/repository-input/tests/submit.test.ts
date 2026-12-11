import { describe, expect, it } from 'bun:test';
import type { StartOutcome, StartRequest } from '@/modules/analysis';
import { createSubmitOnce, toStartRequest } from '@/modules/repository-input';

/**
 * The form's submit rule, exercised through the module's public entry point
 * with a fake start action: one request per press, built from the parsed input
 * and the Revision field, and a second press while pending is ignored.
 */

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { promise, resolve };
}

const OUTCOME: StartOutcome = { analysisId: 'analysis-1', status: 'queued' };

describe('toStartRequest', () => {
  it('sends the parsed owner and repo with no ref for the default branch', () => {
    expect(toStartRequest({ owner: 'honojs', repo: 'hono' }, '')).toEqual({
      owner: 'honojs',
      repo: 'hono',
    });
  });

  it('trims the Revision field and sends it as the ref', () => {
    expect(toStartRequest({ owner: 'honojs', repo: 'hono' }, '  feat/one  ')).toEqual({
      owner: 'honojs',
      repo: 'hono',
      ref: 'feat/one',
    });
  });

  it('prefers the Revision field over the ref from a /tree/ link', () => {
    expect(toStartRequest({ owner: 'honojs', repo: 'hono', ref: 'main' }, 'v2')).toEqual({
      owner: 'honojs',
      repo: 'hono',
      ref: 'v2',
    });
  });

  it('falls back to the ref from a /tree/ link when the field is blank', () => {
    expect(toStartRequest({ owner: 'honojs', repo: 'hono', ref: 'main' }, '   ')).toEqual({
      owner: 'honojs',
      repo: 'hono',
      ref: 'main',
    });
  });
});

describe('createSubmitOnce', () => {
  it('calls the start action exactly once with the request', async () => {
    const calls: StartRequest[] = [];
    const submit = createSubmitOnce((request: StartRequest) => {
      calls.push(request);
      return Promise.resolve(OUTCOME);
    });

    const outcome = await submit({ owner: 'honojs', repo: 'hono', ref: 'main' });

    expect(outcome).toEqual(OUTCOME);
    expect(calls).toEqual([{ owner: 'honojs', repo: 'hono', ref: 'main' }]);
  });

  it('ignores a second press while the first request is pending', async () => {
    const first = deferred<StartOutcome>();
    let calls = 0;
    const submit = createSubmitOnce(() => {
      calls += 1;
      return first.promise;
    });

    const pending = submit({ owner: 'honojs', repo: 'hono' });
    const ignored = submit({ owner: 'honojs', repo: 'hono' });

    expect(ignored).toBeNull();
    expect(calls).toBe(1);

    first.resolve(OUTCOME);
    expect(await pending).toEqual(OUTCOME);
  });

  it('accepts a new press after the previous request settles', async () => {
    const outcomes = [deferred<StartOutcome>(), deferred<StartOutcome>()];
    let index = 0;
    const submit = createSubmitOnce(() => {
      const outcome = outcomes[index];
      index += 1;
      if (outcome === undefined) throw new Error('unexpected third submit');
      return outcome.promise;
    });

    const first = submit({ owner: 'honojs', repo: 'hono' });
    outcomes[0]?.resolve(OUTCOME);
    await first;

    const second = submit({ owner: 'honojs', repo: 'hono' });
    expect(second).not.toBeNull();
    outcomes[1]?.resolve(OUTCOME);
    await second;
  });

  it('accepts a new press after a failed request', async () => {
    let calls = 0;
    const submit = createSubmitOnce(() => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('failed')) : Promise.resolve(OUTCOME);
    });

    await expect(submit({ owner: 'honojs', repo: 'hono' })).rejects.toThrow('failed');
    expect(await submit({ owner: 'honojs', repo: 'hono' })).toEqual(OUTCOME);
  });
});
