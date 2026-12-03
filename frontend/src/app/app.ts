import {
  ChangeDetectionStrategy,
  Component,
  Injectable,
  inject,
  OnDestroy,
  OnInit,
  PLATFORM_ID,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogApiService, LogRow } from './log-api.service';

const LEVELS = ['ALL', 'FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'] as const;
/** Exported for tests: localStorage slot for the console API key. */
export const API_KEY_STORAGE = 'log-platform-api-key';

@Injectable()
export class Debouncer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  run(fn: () => void, ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(fn, ms);
  }
}

@Component({
  imports: [FormsModule],
  providers: [Debouncer],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnInit, OnDestroy {
  private readonly api = inject(LogApiService);
  private readonly debouncer = inject(Debouncer);
  private readonly platformId = inject(PLATFORM_ID);

  /** Angular 22 removed isPlatformBrowser(); PLATFORM_ID equals 'browser' in the browser. */
  private get isBrowser(): boolean {
    return this.platformId === 'browser';
  }

  readonly levels = LEVELS;

  apiKey = signal('');
  search = signal('');
  level = signal<string>('ALL');
  service = signal('');
  services = signal<string[]>([]);
  traceId = signal('');
  rows = signal<LogRow[]>([]);
  expanded = signal<string | null>(null);
  liveTail = signal(false);
  inspecting = signal(false);
  loading = signal(false);
  error = signal('');
  activeTab = signal<'structured' | 'raw'>('structured');
  copied = signal(false);

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    if (!this.isBrowser) return; // no storage/polling in SSR
    this.apiKey.set(localStorage.getItem(API_KEY_STORAGE) ?? '');
    if (this.apiKey()) void this.refresh();
  }

  ngOnDestroy(): void {
    this.stopTail();
    if (this.copyTimer) clearTimeout(this.copyTimer);
  }

  onApiKeyChange(value: string): void {
    this.apiKey.set(value.trim());
    if (this.isBrowser) {
      localStorage.setItem(API_KEY_STORAGE, this.apiKey());
    }
    // New key = possibly a whole different backend: re-populate services.
    this.services.set([]);
    void this.refresh();
  }

  /** Debounced 300ms search; Enter path calls applySearch() directly. */
  onSearchInput(value: string): void {
    this.search.set(value);
    this.debouncer.run(() => void this.refresh(), 300);
  }

  applySearch(): void {
    void this.refresh();
  }

  setLevel(level: string): void {
    this.level.set(level);
    void this.refresh();
  }

  onServiceChange(value: string): void {
    this.service.set(value);
    void this.refresh();
  }

  filterByTrace(traceId: string): void {
    this.traceId.set(traceId);
    void this.refresh();
  }

  clearTrace(): void {
    this.traceId.set('');
    void this.refresh();
  }

  toggleTail(): void {
    this.liveTail.update((v) => !v);
    if (this.liveTail()) {
      this.pollTimer = setInterval(() => {
        // auto-pause refresh while a row drawer is open (notes.md §4)
        if (!this.inspecting()) void this.refresh(true);
      }, 2500);
    } else {
      this.stopTail();
    }
  }

  private stopTail(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async refresh(silent = false): Promise<void> {
    if (!this.apiKey()) {
      this.error.set('Enter an API key to load logs.');
      return;
    }
    if (!silent) this.loading.set(true);
    this.error.set('');
    try {
      const rows = await this.api.logs(this.apiKey(), {
        q: this.search() || undefined,
        level: this.level() === 'ALL' ? undefined : this.level(),
        service: this.service() || undefined,
        traceId: this.traceId() || undefined,
        limit: 200,
      });
      this.rows.set(rows);
    } catch (err) {
      this.error.set(this.describe(err));
    } finally {
      this.loading.set(false);
    }
    // Service dropdown is best-effort: a failed /api/services must not hide
    // rows that just loaded (notes.md §4 "populated via GET /api/services").
    if (this.services().length === 0) {
      try {
        this.services.set(await this.api.services(this.apiKey()));
      } catch {
        /* keep dropdown at "All services" only */
      }
    }
  }

  toggleRow(row: LogRow): void {
    const key = this.rowKey(row);
    if (this.expanded() === key) {
      this.expanded.set(null);
      this.inspecting.set(false);
    } else {
      this.expanded.set(key);
      this.inspecting.set(true);
    }
  }

  rowKey(row: LogRow): string {
    return `${row.timestamp}|${row.service_name}|${row.message}`.slice(0, 180);
  }

  isExpanded(row: LogRow): boolean {
    return this.expanded() === this.rowKey(row);
  }

  rawJson(row: LogRow): string {
    const v = row.raw_ecs;
    if (typeof v !== 'string') return JSON.stringify(v, null, 2);
    try {
      return JSON.stringify(JSON.parse(v), null, 2);
    } catch {
      return v; // not valid JSON after all — show verbatim
    }
  }

  /** Structured ECS fields tab: every field of the parsed raw_ecs document
   *  flattened to dot notation and sorted (notes.md §4 row drawer). */
  structuredFields(row: LogRow): Array<[string, string]> {
    const v = row.raw_ecs;
    let doc: unknown = v;
    if (typeof v === 'string') {
      try {
        doc = JSON.parse(v);
      } catch {
        return [];
      }
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return [];
    const out: Array<[string, string]> = [];
    const walk = (node: Record<string, unknown>, prefix: string, depth: number): void => {
      for (const [key, value] of Object.entries(node)) {
        if (out.length >= 300) return; // hostile/huge docs stay bounded
        const path = prefix ? `${prefix}.${key}` : key;
        if (value !== null && typeof value === 'object' && !Array.isArray(value) && depth < 6) {
          walk(value as Record<string, unknown>, path, depth + 1);
        } else {
          out.push([
            path,
            value === null || value === undefined
              ? ''
              : typeof value === 'object'
                ? JSON.stringify(value)
                : String(value),
          ]);
        }
      }
    };
    walk(doc as Record<string, unknown>, '', 0);
    return out.sort(([a], [b]) => a.localeCompare(b));
  }

  async copyJson(row: LogRow): Promise<void> {
    if (!this.isBrowser) return;
    await navigator.clipboard.writeText(this.rawJson(row));
    this.copied.set(true);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => this.copied.set(false), 1500);
  }

  shortHash(id: string): string {
    return id.length > 8 ? id.slice(0, 8) : id;
  }

  private describe(err: unknown): string {
    const status = (err as { status?: number })?.status;
    if (status === 401) return '401 Unauthorized — check the API key.';
    return err instanceof Error ? err.message : String(err);
  }
}
