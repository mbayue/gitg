import { describe, expect, it, jest } from 'bun:test';
import {
  createFrameParser,
  openProgressSession,
  type ProgressEvent,
  type ProgressSession,
  type ReconnectPlan,
  reconnectDelay,
  settleProgress,
} from '@/modules/progress-stream';

const encoder = new TextEncoder();

function frame(
  seq: number,
  stage: string,
  progress: number,
  extra: { readonly retry?: number } = {},
): string {
  return [
    `id: ${seq}`,
    `event: ${stage}`,
    ...(extra.retry !== undefined ? [`retry: ${extra.retry}`] : []),
    `data: ${JSON.stringify({ analysisId: 'a', timestamp: 't', stage, progress })}`,
    '',
    '',
  ].join('\n');
}

interface RecordedRequest {
  readonly url: string;
  readonly headers: Headers;
}

/**
 * A fetch stub that serves one scripted stream per call. Each script is the
 * list of chunks (a string is encoded; a `Uint8Array` is used verbatim, so a
 * test can cut a multi-byte character), and the stream then ends or errors.
 */
function scriptedFetch(
  scripts: ReadonlyArray<ReadonlyArray<string | Uint8Array> | { readonly fail: true }>,
): { readonly fetchImpl: typeof fetch; readonly requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  let call = 0;

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), headers: new Headers(init?.headers) });
    const script = scripts[call] ?? [];
    call += 1;
    if (!Array.isArray(script)) throw new TypeError('network down');

    const chunks = script.map((chunk) =>
      typeof chunk === 'string' ? encoder.encode(chunk) : chunk,
    );
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as unknown as typeof fetch;

  return { fetchImpl, requests };
}

async function collect(session: ProgressSession): Promise<ProgressEvent[]> {
  const events: ProgressEvent[] = [];
  for await (const event of session) events.push(event);
  return events;
}

describe('SSE frame parser', () => {
  it('reassembles frames and multi-byte characters split across chunks', () => {
    const parser = createFrameParser();
    const text = [
      'id: 1',
      'event: repository.parsing',
      'data: {"stage":"repository.parsing","progress":30,"message":"reading…"}',
      '',
      '',
    ].join('\n');
    const encoded = encoder.encode(text);
    // Split one byte into the three-byte "…" and again inside the final line.
    const ellipsisAt = encoded.indexOf(0xe2);
    const split = [
      encoded.slice(0, ellipsisAt + 1),
      encoded.slice(ellipsisAt + 1, encoded.length - 5),
      encoded.slice(encoded.length - 5),
    ];

    const frames = split.flatMap((chunk) => parser.push(chunk)).concat(parser.flush());

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      kind: 'event',
      id: 1,
      name: 'repository.parsing',
      data: { stage: 'repository.parsing', progress: 30, message: 'reading…' },
    });
  });

  it('keeps a split comment and event apart', () => {
    const parser = createFrameParser();
    const frames = [
      ...parser.push(encoder.encode(': heartbeat\n\nid: 2\nevent: graph.building\ndata: {"st')),
      ...parser.push(encoder.encode('age":"graph.building","progress":80}\n\n')),
      ...parser.flush(),
    ];

    expect(frames.map((item) => item.kind)).toEqual(['comment', 'event']);
  });

  it('reads the retry hint the server advertises', () => {
    const parser = createFrameParser();
    const frames = parser.push(encoder.encode('retry: 3000\n\n'));

    expect(frames).toEqual([{ kind: 'retry', retry: 3000 }]);
  });
});

describe('progress transport', () => {
  it('streams ordered events and stops at the terminal event', async () => {
    const { fetchImpl, requests } = scriptedFetch([
      [
        frame(1, 'analysis.queued', 0, { retry: 3000 }),
        frame(2, 'repository.fetching', 10),
        frame(3, 'analysis.completed', 100),
      ],
    ]);

    const events = await collect(
      openProgressSession({ analysisId: 'abc', fetchImpl, retryDelayMs: 0 }),
    );

    expect(events.map((event) => event.stage)).toEqual([
      'analysis.queued',
      'repository.fetching',
      'analysis.completed',
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/api/v1/analyses/abc/events');
  });

  it('sends the token only as a header, never in the URL', async () => {
    const { fetchImpl, requests } = scriptedFetch([[frame(1, 'analysis.completed', 100)]]);

    await collect(openProgressSession({ analysisId: 'abc', token: 'ghp_secret', fetchImpl }));

    expect(requests[0]?.url).not.toContain('ghp_secret');
    expect(requests[0]?.headers.get('x-github-token')).toBe('ghp_secret');
  });

  it('ignores duplicate and out-of-order sequence numbers', async () => {
    const { fetchImpl } = scriptedFetch([
      [
        frame(1, 'analysis.queued', 0),
        frame(1, 'analysis.queued', 0),
        frame(3, 'graph.building', 80),
        frame(2, 'repository.parsing', 30),
        frame(4, 'analysis.completed', 100),
      ],
    ]);

    const events = await collect(openProgressSession({ analysisId: 'abc', fetchImpl }));

    expect(events.map((event) => event.seq)).toEqual([1, 3, 4]);
  });

  it('resumes from the last seen id after an unexpected end', async () => {
    const { fetchImpl, requests } = scriptedFetch([
      [frame(1, 'analysis.started', 5), frame(2, 'repository.fetching', 10)],
      [frame(3, 'analysis.completed', 100)],
    ]);

    const events = await collect(
      openProgressSession({ analysisId: 'abc', fetchImpl, retryDelayMs: 0 }),
    );

    expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.headers.get('last-event-id')).toBe('2');
  });

  it('resumes from a supplied last event id on first connect', async () => {
    const { fetchImpl, requests } = scriptedFetch([[frame(5, 'analysis.completed', 100)]]);

    await collect(openProgressSession({ analysisId: 'abc', fetchImpl, lastEventId: 4 }));

    expect(requests[0]?.headers.get('last-event-id')).toBe('4');
  });

  it('waits for the retry hint the server advertises before reconnecting', async () => {
    const { fetchImpl, requests } = scriptedFetch([
      [frame(1, 'analysis.started', 5, { retry: 40 })],
      [frame(2, 'analysis.completed', 100)],
    ]);

    const started = performance.now();
    const events = await collect(openProgressSession({ analysisId: 'abc', fetchImpl }));
    const elapsed = performance.now() - started;

    expect(events.map((event) => event.seq)).toEqual([1, 2]);
    expect(requests).toHaveLength(2);
    expect(elapsed).toBeGreaterThanOrEqual(35);
  });

  it('gives up after the retry limit when the stream never ends', async () => {
    const { fetchImpl, requests } = scriptedFetch([
      [frame(1, 'analysis.started', 5)],
      [frame(2, 'repository.fetching', 10)],
      [frame(3, 'graph.building', 80)],
      [frame(4, 'graph.building', 80)],
    ]);

    const events = await collect(
      openProgressSession({ analysisId: 'abc', fetchImpl, retryDelayMs: 0, maxRetries: 2 }),
    );

    expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(requests).toHaveLength(3);
  });

  it('stops when the caller aborts, without another request', async () => {
    const controller = new AbortController();
    let opened = 0;
    const fetchImpl = (async () => {
      opened += 1;
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(encoder.encode(frame(1, 'analysis.started', 5)));
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;

    const session = openProgressSession({
      analysisId: 'abc',
      fetchImpl,
      signal: controller.signal,
    });

    const iterator = session[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);

    controller.abort();
    const done = await iterator.next();
    expect(done.done).toBe(true);
    expect(opened).toBe(1);
  });

  it('ends without events when the server refuses the stream', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ type: 'problem' }), {
        status: 404,
        headers: { 'content-type': 'application/problem+json' },
      })) as unknown as typeof fetch;

    const events = await collect(
      openProgressSession({ analysisId: 'abc', fetchImpl, retryDelayMs: 0, maxRetries: 0 }),
    );

    expect(events).toEqual([]);
  });
});

describe('reconciliation', () => {
  const events = (items: ProgressEvent[]): AsyncIterable<ProgressEvent> => ({
    async *[Symbol.asyncIterator]() {
      for (const item of items) yield item;
    },
  });

  function progress(seq: number, stage: string, value: number): ProgressEvent {
    return { seq, stage, progress: value, message: null, timestamp: null };
  }

  it('reports success only when the stored analysis says completed', async () => {
    const conclusion = await settleProgress({
      events: events([progress(1, 'graph.building', 100)]),
      readStored: () => Promise.resolve({ status: 'completed' }),
    });

    expect(conclusion).toEqual({ kind: 'terminal', status: 'completed' });
  });

  it('never reports 100 percent as success when the stored analysis failed', async () => {
    const conclusion = await settleProgress({
      events: events([progress(1, 'analysis.completed', 100)]),
      readStored: () => Promise.resolve({ status: 'failed' }),
    });

    expect(conclusion).toEqual({ kind: 'terminal', status: 'failed' });
  });

  it('reconciles after an unexpected end with no terminal event', async () => {
    const conclusion = await settleProgress({
      events: events([progress(1, 'repository.parsing', 30)]),
      readStored: () => Promise.resolve({ status: 'cancelled' }),
    });

    expect(conclusion).toEqual({ kind: 'terminal', status: 'cancelled' });
  });

  it('keeps a failed event failed when the stored analysis cannot be read', async () => {
    const conclusion = await settleProgress({
      events: events([progress(1, 'analysis.failed', 100)]),
      readStored: () => Promise.reject(new TypeError('offline')),
    });

    expect(conclusion).toEqual({ kind: 'stopped', status: 'failed' });
  });

  it('never invents success when a completed event cannot be reconciled', async () => {
    const conclusion = await settleProgress({
      events: events([progress(1, 'analysis.completed', 100)]),
      readStored: () => Promise.reject(new TypeError('offline')),
    });

    expect(conclusion).toEqual({ kind: 'unreadable' });
  });

  it('reports a still-running analysis as running after a dropped stream', async () => {
    const conclusion = await settleProgress({
      events: events([progress(1, 'repository.fetching', 10)]),
      readStored: () => Promise.resolve({ status: 'running' }),
    });

    expect(conclusion).toEqual({ kind: 'running' });
  });
});

describe('reconnect timing', () => {
  it('backs off exponentially, bounded, unless the server advertises a delay', () => {
    const base = { baseDelayMs: 1000, serverHintMs: null, retryAfterMs: null };

    expect(reconnectDelay({ ...base, attempt: 1 })).toBe(1000);
    expect(reconnectDelay({ ...base, attempt: 2 })).toBe(2000);
    expect(reconnectDelay({ ...base, attempt: 3 })).toBe(4000);
    expect(reconnectDelay({ ...base, attempt: 9 })).toBe(30_000);
    // The SSE `retry:` hint is authoritative when it is sent.
    expect(reconnectDelay({ ...base, attempt: 3, serverHintMs: 5000 })).toBe(5000);
    // `Retry-After` wins over both.
    expect(reconnectDelay({ ...base, attempt: 3, serverHintMs: 5000, retryAfterMs: 120 })).toBe(
      120,
    );
  });

  it('ends at once on a refused response instead of retrying it', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ type: 'https://gitg.xyz/problems/repository-not-found' }),
        {
          status: 404,
          headers: { 'content-type': 'application/problem+json' },
        },
      );
    }) as unknown as typeof fetch;
    const plans: ReconnectPlan[] = [];

    const session = openProgressSession({
      analysisId: 'abc',
      fetchImpl,
      retryDelayMs: 0,
      maxRetries: 3,
      onReconnect: (plan) => plans.push(plan),
    });
    const events = await collect(session);

    expect(events).toEqual([]);
    expect(calls).toBe(1);
    expect(plans).toEqual([]);
    expect(await session.settled).toBe('refused');
  });

  it('reconnects after a transient 5xx, honouring Retry-After', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ type: 'about:blank' }), {
          status: 503,
          headers: { 'content-type': 'application/problem+json', 'retry-after': '0' },
        });
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(frame(1, 'analysis.completed', 100)));
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const plans: ReconnectPlan[] = [];

    const session = openProgressSession({
      analysisId: 'abc',
      fetchImpl,
      retryDelayMs: 3000,
      maxRetries: 2,
      onReconnect: (plan) => plans.push(plan),
    });
    const events = await collect(session);

    expect(events.map((event) => event.stage)).toEqual(['analysis.completed']);
    expect(calls).toBe(2);
    expect(plans).toEqual([{ attempt: 1, maxAttempts: 2, delayMs: 0 }]);
  });

  it('reconnects after a full stream capacity (429), honouring Retry-After', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ type: 'about:blank' }), {
          status: 429,
          headers: { 'content-type': 'application/problem+json', 'retry-after': '0' },
        });
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(frame(1, 'analysis.completed', 100)));
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const plans: ReconnectPlan[] = [];

    const session = openProgressSession({
      analysisId: 'abc',
      fetchImpl,
      retryDelayMs: 3000,
      maxRetries: 2,
      onReconnect: (plan) => plans.push(plan),
    });
    const events = await collect(session);

    expect(events.map((event) => event.stage)).toEqual(['analysis.completed']);
    expect(calls).toBe(2);
    expect(plans).toEqual([{ attempt: 1, maxAttempts: 2, delayMs: 0 }]);
  });

  it('reconnects with bounded backoff and gives up after the last attempt', async () => {
    jest.useFakeTimers();
    try {
      let calls = 0;
      const fetchImpl = (async () => {
        calls += 1;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close();
            },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;
      const plans: ReconnectPlan[] = [];

      const session = openProgressSession({
        analysisId: 'abc',
        fetchImpl,
        retryDelayMs: 1000,
        maxRetries: 3,
        onReconnect: (plan) => plans.push(plan),
      });
      const iterator = session[Symbol.asyncIterator]();
      const done = iterator.next();

      for (const [index, delay] of [1000, 2000, 4000].entries()) {
        const plan = await waitForPlan(plans, index);
        expect(plan).toEqual({ attempt: index + 1, maxAttempts: 3, delayMs: delay });
        jest.advanceTimersByTime(delay);
      }

      expect((await done).done).toBe(true);
      expect(calls).toBe(4);
      expect(await session.settled).toBe('gave-up');
    } finally {
      jest.useRealTimers();
    }
  });
});

/** Resolves once the session has announced answer `index`, without sleeping. */
async function waitForPlan(plans: ReconnectPlan[], index: number): Promise<ReconnectPlan> {
  for (let spin = 0; spin < 10_000; spin += 1) {
    const plan = plans[index];
    if (plan !== undefined) return plan;
    await Promise.resolve();
  }
  throw new Error(`the session never announced reconnect plan ${index}`);
}

describe('frame parser bounds', () => {
  it('refuses an unfinished line that grows without a newline', () => {
    const parser = createFrameParser();
    const chunk = new TextEncoder().encode('x'.repeat(256 * 1024));
    expect(() => {
      for (let i = 0; i < 8; i += 1) parser.push(chunk);
    }).toThrow(RangeError);
  });

  it('refuses a complete event line over the limit, even with its newline in one chunk', () => {
    const parser = createFrameParser();
    const line = new TextEncoder().encode(`event: ${'x'.repeat(1_048_577)}\n\n`);
    expect(() => parser.push(line)).toThrow(RangeError);
  });

  it('refuses an event whose data lines add up past the limit', () => {
    const parser = createFrameParser();
    const line = new TextEncoder().encode(`data: ${'x'.repeat(100 * 1024)}\n`);
    expect(() => {
      for (let i = 0; i < 12; i += 1) parser.push(line);
    }).toThrow(RangeError);
  });
});
