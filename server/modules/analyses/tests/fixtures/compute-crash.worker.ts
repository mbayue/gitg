interface TestWorkerJob {
  readonly analysisId: string;
}

interface TestWorkerScope {
  onmessage: ((event: MessageEvent<{ readonly job: TestWorkerJob }>) => void) | null;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
}

const scope = globalThis as unknown as TestWorkerScope;

scope.postMessage({ type: 'ready', mainThread: false, envKeys: [] });

scope.onmessage = (event): void => {
  const { analysisId } = event.data.job;
  if (analysisId === 'boom') {
    // An uncaught async throw crashes the thread mid-job.
    setTimeout(() => {
      throw new Error('compute test worker crashed');
    }, 0);
    return;
  }

  const body = new Uint8Array([1, 2, 3]);
  scope.postMessage(
    {
      type: 'result',
      analysisId,
      body,
      counts: { files: 0, folders: 0, nodes: 0, edges: 0 },
      packages: [],
      dependencies: [],
      diagnostics: [],
      truncated: false,
    },
    [body.buffer],
  );
};
