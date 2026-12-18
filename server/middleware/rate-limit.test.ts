import { describe, expect, it } from 'bun:test';
import {
  createRateLimiter,
  MemoryRateLimitStore,
  type RateLimitServer,
  rateLimitKey,
} from '@server/middleware/rate-limit';

describe('MemoryRateLimitStore', () => {
  it('never resets an active bucket when the store is full', () => {
    const store = new MemoryRateLimitStore({ maxBuckets: 2 });
    const windowMs = 60_000;

    expect(store.consume('a', 1_000, windowMs).count).toBe(1);
    expect(store.consume('b', 1_000, windowMs).count).toBe(1);

    // The store is full with two live buckets: an unseen key overflows.
    const overflow = store.consume('c', 1_000, windowMs);
    expect(overflow.overflow).toBe(true);

    // The active clients keep counting up; their quota is never reset to 1.
    expect(store.consume('a', 1_000, windowMs).count).toBe(2);
    expect(store.consume('b', 1_000, windowMs).count).toBe(2);
    expect(store.consume('c', 1_000, windowMs).overflow).toBe(true);
  });

  it('evicts only expired buckets before falling back to overflow', () => {
    const store = new MemoryRateLimitStore({ maxBuckets: 1 });
    store.consume('a', 0, 1_000);

    // 'a' expired at 1_000, so a new key takes its slot instead of overflowing.
    const bucket = store.consume('b', 2_000, 1_000);
    expect(bucket.overflow).toBeUndefined();
    expect(bucket.count).toBe(1);
  });

  it('resets the overflow bucket too', () => {
    const store = new MemoryRateLimitStore({ maxBuckets: 1 });
    store.consume('a', 1_000, 60_000);
    expect(store.consume('b', 1_000, 60_000).overflow).toBe(true);

    store.reset();

    expect(store.consume('b', 1_000, 60_000).overflow).toBeUndefined();
  });
});

describe('createRateLimiter overflow policy', () => {
  it('denies unseen keys without resetting an active client quota', () => {
    const store = new MemoryRateLimitStore({ maxBuckets: 1 });
    const limiter = createRateLimiter({ max: 5, windowMs: 60_000, now: () => 1_000, store });

    const first = limiter.check('a');
    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(4);

    const overflowed = limiter.check('b');
    expect(overflowed.allowed).toBe(false);
    expect(overflowed.remaining).toBe(0);
    expect(overflowed.retryAfterSeconds).toBeGreaterThan(0);

    const second = limiter.check('a');
    expect(second.allowed).toBe(true);
    expect(second.remaining).toBe(3);
  });
});

describe('rateLimitKey', () => {
  const server: RateLimitServer = {
    requestIP: () => ({ address: '203.0.113.9' }),
  };

  it('ignores spoofed forwarded headers when trustProxy is false', () => {
    const request = new Request('http://localhost/', {
      headers: {
        'cf-connecting-ip': '9.9.9.9',
        'x-forwarded-for': '1.2.3.4',
        'x-real-ip': '5.6.7.8',
      },
    });

    expect(rateLimitKey(request, server, false)).toBe('203.0.113.9');
  });

  it('prefers cf-connecting-ip over x-real-ip and spoofed x-forwarded-for when trustProxy is true', () => {
    const request = new Request('http://localhost/', {
      headers: {
        'cf-connecting-ip': '198.51.100.42',
        'x-real-ip': '5.6.7.8',
        'x-forwarded-for': '1.2.3.4, 198.51.100.42',
      },
    });

    expect(rateLimitKey(request, server, true)).toBe('198.51.100.42');
  });

  it('prefers x-real-ip over x-forwarded-for when cf-connecting-ip is absent and trustProxy is true', () => {
    const request = new Request('http://localhost/', {
      headers: {
        'x-real-ip': '5.6.7.8',
        'x-forwarded-for': '1.2.3.4, 10.0.0.1',
      },
    });

    expect(rateLimitKey(request, server, true)).toBe('5.6.7.8');
  });

  it('uses the forwarded client IP when trustProxy is true', () => {
    const request = new Request('http://localhost/', {
      headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' },
    });

    expect(rateLimitKey(request, server, true)).toBe('1.2.3.4');
  });

  it('falls back to x-real-ip and then a stable unknown key without a socket', () => {
    const realIp = new Request('http://localhost/', { headers: { 'x-real-ip': '5.6.7.8' } });
    expect(rateLimitKey(realIp, null, true)).toBe('5.6.7.8');

    const none = new Request('http://localhost/');
    expect(rateLimitKey(none, null, false)).toBe('unknown');
    expect(rateLimitKey(none, null, true)).toBe('unknown');
  });
});
