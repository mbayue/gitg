/**
 * A worker module that evaluates but never posts `ready`, so only the pool's
 * readiness timeout (or a stop) can settle its spawn.
 */
interface TestWorkerScope {
  onmessage: ((event: MessageEvent) => void) | null;
}

const scope = globalThis as unknown as TestWorkerScope;

scope.onmessage = (): void => undefined;
