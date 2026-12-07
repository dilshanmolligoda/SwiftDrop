import { ApiKeyRateLimiter } from './api-key-rate-limiter.js';

describe('ApiKeyRateLimiter', () => {
  let now: number;
  let limiter: ApiKeyRateLimiter;

  beforeEach(() => {
    now = 1_000_000;
    limiter = new ApiKeyRateLimiter(3, 60_000, () => now);
  });

  it('allows requests up to the limit and counts down what is left', () => {
    expect(limiter.consume('key-1')).toMatchObject({
      allowed: true,
      limit: 3,
      remaining: 2,
    });
    limiter.consume('key-1');
    expect(limiter.consume('key-1')).toMatchObject({
      allowed: true,
      remaining: 0,
    });
  });

  it('refuses the request after the limit, with the seconds left in the window', () => {
    for (let i = 0; i < 3; i++) limiter.consume('key-1');
    now += 20_000;

    expect(limiter.consume('key-1')).toEqual({
      allowed: false,
      limit: 3,
      remaining: 0,
      resetSeconds: 40,
    });
  });

  it('starts a new window once the old one has passed', () => {
    for (let i = 0; i < 4; i++) limiter.consume('key-1');
    now += 60_000;

    expect(limiter.consume('key-1')).toMatchObject({
      allowed: true,
      remaining: 2,
    });
  });

  it('counts every key on its own', () => {
    for (let i = 0; i < 3; i++) limiter.consume('key-1');

    expect(limiter.consume('key-1').allowed).toBe(false);
    expect(limiter.consume('key-2').allowed).toBe(true);
  });
});
