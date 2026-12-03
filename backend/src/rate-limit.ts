import type { FastifyInstance } from 'fastify';

export interface RateLimiterOptions {
  /** Window length in milliseconds (default 60_000). */
  windowMs?: number;
  /** Allowed requests per window per key (default 600). `0` disables. */
  max?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Whole seconds the caller should wait before retrying (0 when allowed). */
  retryAfterSec: number;
}

/**
 * Dependency-free fixed-window rate limiter (IMPLEMENTATION_PLAN.md P4).
 * Counters live in a Map keyed by client identity (IP); expired entries are
 * swept on an unref'd interval so the process can still exit normally.
 * Deliberately coarse: it exists to blunt credential-guessing and runaways,
 * not to be a traffic-shaping proxy.
 */
export class FixedWindowRateLimiter {
  private readonly windowMs: number;
  private readonly max: number;
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(opts: RateLimiterOptions = {}) {
    this.windowMs = opts.windowMs ?? 60_000;
    this.max = opts.max ?? 600;
  }

  /** `RATE_LIMIT_MAX=0` disables limiting entirely (trusted-LAN escape hatch). */
  get enabled(): boolean {
    return this.max > 0;
  }

  allow(key: string, now: number = Date.now()): RateLimitDecision {
    if (!this.enabled) return { allowed: true, retryAfterSec: 0 };
    if (!this.sweeper) {
      this.sweeper = setInterval(() => this.sweep(), this.windowMs);
      this.sweeper.unref?.();
    }
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    entry.count += 1;
    if (entry.count <= this.max) return { allowed: true, retryAfterSec: 0 };
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }

  stop(): void {
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }

  private sweep(now: number = Date.now()): void {
    for (const [key, entry] of this.hits) {
      if (entry.resetAt <= now) this.hits.delete(key);
    }
  }
}

/**
 * Register the limiter as an onRequest hook over /api/* (health stays
 * unthrottled — compose depends on it). Register BEFORE the auth hook so
 * over-limit clients never reach the key comparison at all.
 */
export function registerRateLimitHook(
  app: FastifyInstance,
  limiter: FixedWindowRateLimiter,
): void {
  if (!limiter.enabled) return;
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    const decision = limiter.allow(request.ip);
    if (!decision.allowed) {
      reply.header('retry-after', String(decision.retryAfterSec));
      await reply.code(429).send({ error: 'Too Many Requests' });
    }
  });
}
