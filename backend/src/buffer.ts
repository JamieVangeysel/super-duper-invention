import type { ClickHouseClient } from '@clickhouse/client';
import type { NormalizedLogRow } from './db.js';

export interface BufferOptions {
  maxSize?: number;
  flushIntervalMs?: number;
  table?: string;
  /**
   * Hard ceiling on queued rows (default 50_000). While ClickHouse is down,
   * the oldest rows beyond the cap are dropped and counted (RISK-003 policy).
   */
  maxQueueSize?: number;
}

export const DEFAULT_MAX_QUEUE_SIZE = 50_000;

/**
 * In-memory batching buffer (notes.md section 2, Write Buffer). Flushes when
 * the buffer reaches `maxSize` (default 500) OR every `flushIntervalMs`
 * (default 1000ms), whichever comes first. `flush()` is also wired to
 * SIGINT/SIGTERM in index.ts so queued rows drain before shutdown.
 *
 * Backpressure (RISK-003): failed batches are re-queued head-first so order
 * survives, but the queue is capped at `maxQueueSize` — an ongoing
 * ClickHouse outage can no longer grow backend memory until OOM. Overflow
 * drops the OLDEST rows (newest logs are the most valuable during an
 * incident) and increments the `dropped` counter, so loss is visible rather
 * than silent.
 */
export class LogBuffer {
  private queue: NormalizedLogRow[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;
  private readonly maxSize: number;
  private readonly flushIntervalMs: number;
  private readonly table: string;
  private readonly maxQueueSize: number;
  private droppedRows = 0;
  private warnedAboutDrops = false;

  constructor(
    private readonly client: ClickHouseClient,
    opts: BufferOptions = {},
  ) {
    this.maxSize = opts.maxSize ?? 500;
    this.flushIntervalMs = opts.flushIntervalMs ?? 1000;
    this.table = opts.table ?? 'logs';
    // A cap below one batch would drop rows during *healthy* flushes; clamp.
    this.maxQueueSize = Math.max(opts.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE, this.maxSize);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flush().catch((err) => this.onError(err));
    }, this.flushIntervalMs);
    // Don't keep the event loop alive solely for the flush timer.
    this.timer.unref?.();
  }

  add(row: NormalizedLogRow): void {
    this.queue.push(row);
    this.enforceQueueCap();
    if (this.queue.length >= this.maxSize) {
      void this.flush().catch((err) => this.onError(err));
    }
  }

  get pending(): number {
    return this.queue.length;
  }

  /** Rows discarded by the queue cap so far (RISK-003 metric). */
  get dropped(): number {
    return this.droppedRows;
  }

  /** Swap in a fresh queue and insert the drained batch. Concurrent calls
   *  coalesce onto the in-flight flush to avoid double-inserting a batch. */
  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.queue.length === 0) return;
    const batch = this.queue;
    this.queue = [];
    this.flushing = this.client
      .insert({
        table: this.table,
        values: batch,
        format: 'JSONEachRow',
      })
      .then(() => undefined)
      .catch((err) => {
        // Re-queue failed rows so we don't silently drop logs, then apply the
        // cap: under a sustained outage the oldest rows give way (counted in
        // `dropped`) instead of growing memory without bound (RISK-003).
        this.queue = batch.concat(this.queue);
        this.enforceQueueCap();
        throw err;
      })
      .finally(() => {
        this.flushing = null;
      });
    return this.flushing;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private enforceQueueCap(): void {
    if (this.queue.length <= this.maxQueueSize) return;
    const overflow = this.queue.length - this.maxQueueSize;
    this.queue.splice(0, overflow);
    this.droppedRows += overflow;
    if (!this.warnedAboutDrops) {
      this.warnedAboutDrops = true;
      // eslint-disable-next-line no-console
      console.error(
        `[log-buffer] queue capped at ${this.maxQueueSize} rows — dropping oldest ` +
          '(RISK-003 policy); cumulative total available via buffer.dropped',
      );
    }
  }

  private onError(err: unknown): void {
    // eslint-disable-next-line no-console
    console.error('[log-buffer] flush failed:', err instanceof Error ? err.message : err);
  }
}
