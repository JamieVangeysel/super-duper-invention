import type { ClickHouseClient } from '@clickhouse/client';
import type { NormalizedLogRow } from './db.js';

export interface BufferOptions {
  maxSize?: number;
  flushIntervalMs?: number;
  table?: string;
}

/**
 * In-memory batching buffer (notes.md section 2, Write Buffer). Flushes when
 * the buffer reaches `maxSize` (default 500) OR every `flushIntervalMs`
 * (default 1000ms), whichever comes first. `flush()` is also wired to
 * SIGINT/SIGTERM in index.ts so queued rows drain before shutdown.
 */
export class LogBuffer {
  private queue: NormalizedLogRow[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;
  private readonly maxSize: number;
  private readonly flushIntervalMs: number;
  private readonly table: string;

  constructor(
    private readonly client: ClickHouseClient,
    opts: BufferOptions = {},
  ) {
    this.maxSize = opts.maxSize ?? 500;
    this.flushIntervalMs = opts.flushIntervalMs ?? 1000;
    this.table = opts.table ?? 'logs';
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
    if (this.queue.length >= this.maxSize) {
      void this.flush().catch((err) => this.onError(err));
    }
  }

  get pending(): number {
    return this.queue.length;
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
        // Re-queue failed rows so we don't silently drop logs (bounded later
        // by whatever max-queue policy is added; see RISK.md).
        this.queue = batch.concat(this.queue);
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

  private onError(err: unknown): void {
    // eslint-disable-next-line no-console
    console.error('[log-buffer] flush failed:', err instanceof Error ? err.message : err);
  }
}
