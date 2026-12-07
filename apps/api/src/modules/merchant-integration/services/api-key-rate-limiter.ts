import { Injectable } from '@nestjs/common';

/** Requests one API key may make per window (ARCHITECTURE.md: rate limiting on the merchant API). */
export const API_KEY_RATE_LIMIT = 60;
export const API_KEY_RATE_WINDOW_MS = 60_000;

/** Windows are pruned once the map holds this many keys, so memory stays bounded. */
const PRUNE_THRESHOLD = 1_000;

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window ends. */
  resetSeconds: number;
}

interface Window {
  startedAt: number;
  count: number;
}

/**
 * Fixed-window limit per API key, kept in memory. Each API instance counts on
 * its own, which is enough for this deployment (one API replica); a shared
 * store such as Redis would be needed to count across several replicas.
 */
@Injectable()
export class ApiKeyRateLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly limit = API_KEY_RATE_LIMIT,
    private readonly windowMs = API_KEY_RATE_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one request for the key and says whether it may go ahead. */
  consume(apiKeyId: string): RateLimitResult {
    const now = this.now();
    let window = this.windows.get(apiKeyId);
    if (!window || now - window.startedAt >= this.windowMs) {
      if (this.windows.size >= PRUNE_THRESHOLD) {
        this.prune(now);
      }
      window = { startedAt: now, count: 0 };
      this.windows.set(apiKeyId, window);
    }

    const allowed = window.count < this.limit;
    if (allowed) {
      window.count += 1;
    }
    return {
      allowed,
      limit: this.limit,
      remaining: Math.max(0, this.limit - window.count),
      resetSeconds: Math.max(
        1,
        Math.ceil((window.startedAt + this.windowMs - now) / 1000),
      ),
    };
  }

  private prune(now: number): void {
    for (const [key, window] of this.windows) {
      if (now - window.startedAt >= this.windowMs) {
        this.windows.delete(key);
      }
    }
  }
}
