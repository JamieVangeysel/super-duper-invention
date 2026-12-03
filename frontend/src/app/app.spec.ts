import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_KEY_STORAGE, App } from './app';
import { LogApiService, LogRow } from './log-api.service';

const row = (over: Partial<LogRow> = {}): LogRow => ({
  timestamp: '2026-12-03 07:40:11.123',
  log_level: 'ERROR',
  service_name: 'billing',
  service_environment: 'production',
  host_name: 'api-1',
  trace_id: 'abc-123-def-456',
  span_id: 'span-99',
  http_method: 'POST',
  http_status_code: 500,
  url_path: '/charge',
  message: 'Payment failed',
  error_type: 'Error',
  error_message: 'Card declined',
  error_stack_trace: 'Error: Card declined\n    at charge (billing.ts:88)',
  raw_ecs: {
    '@timestamp': '2026-12-03T07:40:11.123Z',
    'log': { level: 'ERROR' },
    'error': { message: 'Card declined' },
    custom_tenant: 'acme',
  },
  ...over,
});

/** P2 console behavior — see notes.md §4.
 *  Note: zoneless TestBed runs ngOnInit during createComponent, so tests must
 *  seed localStorage BEFORE calling mount(). */
describe('App (log console)', () => {
  let apiStub: { logs: ReturnType<typeof vi.fn>; services: ReturnType<typeof vi.fn> };

  const configure = () => {
    localStorage.clear();
    apiStub = {
      logs: vi.fn(async () => [row()]),
      services: vi.fn(async () => ['auth', 'billing']),
    };
    TestBed.configureTestingModule({
      imports: [App],
      providers: [{ provide: LogApiService, useValue: apiStub }],
    });
  };

  const mount = (): { fixture: ComponentFixture<App>; comp: App } => {
    const fixture = TestBed.createComponent(App);
    return { fixture, comp: fixture.componentInstance };
  };

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('restores the saved API key on init and refreshes', async () => {
    configure();
    localStorage.setItem(API_KEY_STORAGE, 'stored-key');
    const { comp } = mount(); // ngOnInit already ran here (zoneless TestBed)
    await vi.waitFor(() => expect(apiStub.logs).toHaveBeenCalled());
    expect(comp.apiKey()).toBe('stored-key');
    expect(apiStub.logs.mock.calls[0][0]).toBe('stored-key');
  });

  it('asks for a key instead of calling the API when none is set', async () => {
    configure();
    const { comp } = mount();
    // Deterministic: exercise the no-key guard directly (ngOnInit runs the
    // same refresh() path asynchronously whenever the scheduler gets to it).
    await comp.refresh();
    expect(comp.error()).toBe('Enter an API key to load logs.');
    expect(apiStub.logs).not.toHaveBeenCalled();
  });

  it('maps a 401 to an actionable message', async () => {
    configure();
    apiStub.logs.mockRejectedValueOnce({ status: 401, message: 'Http failure' });
    const { comp } = mount();
    comp.apiKey.set('bad');
    await comp.refresh();
    expect(comp.error()).toBe('401 Unauthorized — check the API key.');
  });

  it('keeps loaded rows when /api/services fails', async () => {
    configure();
    apiStub.services.mockRejectedValueOnce(new Error('services down'));
    const { comp } = mount();
    comp.apiKey.set('k');
    await comp.refresh();
    expect(comp.rows().length).toBe(1);
    expect(comp.error()).toBe('');
    expect(comp.services()).toEqual([]);
  });

  it('re-fetches services when the API key changes', async () => {
    configure();
    const { comp } = mount();
    comp.onApiKeyChange('k1');
    await vi.waitFor(() => expect(apiStub.services).toHaveBeenCalledTimes(1));
    comp.onApiKeyChange('k2');
    await vi.waitFor(() => expect(apiStub.services).toHaveBeenCalledTimes(2));
    expect(apiStub.services.mock.calls[1][0]).toBe('k2');
    expect(localStorage.getItem(API_KEY_STORAGE)).toBe('k2');
  });

  it('debounces search by 300ms', () => {
    configure();
    const { comp } = mount();
    vi.useFakeTimers();
    const refreshSpy = vi.spyOn(comp, 'refresh').mockResolvedValue(undefined);
    comp.onSearchInput('pay');
    vi.advanceTimersByTime(299);
    expect(refreshSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it('live tail polls every 2.5s but pauses while a row is inspected', () => {
    configure();
    const { comp } = mount();
    vi.useFakeTimers();
    const refreshSpy = vi.spyOn(comp, 'refresh').mockResolvedValue(undefined);
    comp.toggleTail();
    vi.advanceTimersByTime(2500);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    comp.inspecting.set(true);
    vi.advanceTimersByTime(5000);
    expect(refreshSpy).toHaveBeenCalledTimes(1); // paused while drawer open
    comp.inspecting.set(false);
    comp.toggleTail(); // stop
    vi.advanceTimersByTime(5000);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it('flattens raw_ecs into sorted dot-notation fields', () => {
    configure();
    const { comp } = mount();
    const fields = comp.structuredFields(row());
    const map = Object.fromEntries(fields);
    expect(map['@timestamp']).toBe('2026-12-03T07:40:11.123Z');
    expect(map['error.message']).toBe('Card declined');
    expect(map['log.level']).toBe('ERROR');
    expect(map['custom_tenant']).toBe('acme');
    const keys = fields.map(([k]) => k);
    expect([...keys].sort()).toEqual(keys); // sorted
  });

  it('flattens stringified raw_ecs; degrades gracefully', () => {
    configure();
    const { comp } = mount();
    expect(Object.fromEntries(comp.structuredFields(row({ raw_ecs: '{"a":{"b":1}}' })))['a.b']).toBe('1');
    expect(comp.structuredFields(row({ raw_ecs: 'not json' }))).toEqual([]);
    expect(comp.structuredFields(row({ raw_ecs: '[]' }))).toEqual([]);
    // deep docs are bounded: nesting beyond depth 6 is stringified, not walked
    let deep: Record<string, unknown> = { leaf: 'x' };
    for (let i = 0; i < 8; i++) deep = { a: deep };
    const fields = comp.structuredFields(row({ raw_ecs: deep }));
    expect(fields.length).toBe(1);
    expect(fields[0][1].startsWith('{')).toBe(true);
  });

  it('pretty-prints raw ECS JSON and copies it with feedback', async () => {
    configure();
    const { comp } = mount();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    vi.useFakeTimers();

    const prettyObj = comp.rawJson(row());
    expect(prettyObj).toContain('\n  "log": {');
    expect(comp.rawJson(row({ raw_ecs: '{"a":1}' }))).toBe('{\n  "a": 1\n}');
    expect(comp.rawJson(row({ raw_ecs: 'plain' }))).toBe('plain');

    await comp.copyJson(row());
    expect(writeText).toHaveBeenCalledWith(prettyObj);
    expect(comp.copied()).toBe(true);
    vi.advanceTimersByTime(1600);
    expect(comp.copied()).toBe(false);
  });

  it('renders badges, severity classes, and the row drawer', async () => {
    configure();
    localStorage.setItem(API_KEY_STORAGE, 'k');
    const { fixture, comp } = mount();
    await vi.waitFor(() => expect(comp.rows().length).toBe(1));
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;

    const badge = el.querySelector('.badge.lvl-ERROR');
    expect(badge?.textContent?.trim()).toBe('ERROR');
    const http = el.querySelector('.badge.http');
    expect(http?.classList.contains('http-5xx')).toBe(true);
    expect(http?.textContent?.trim()).toBe('POST 500');

    comp.filterByTrace('abc-123-def-456');
    expect(comp.traceId()).toBe('abc-123-def-456');

    comp.toggleRow(row());
    fixture.detectChanges();
    expect(el.querySelector('.stack')?.textContent).toContain('at charge');
    const kvKeys = [...el.querySelectorAll('.kv b')].map((b) => b.textContent?.trim());
    expect(kvKeys).toContain('error.message');
    expect(kvKeys).toContain('custom_tenant');
  });

  it('marks 4xx responses with the warning badge class', async () => {
    configure();
    apiStub.logs.mockResolvedValue([row({ http_status_code: 404 })]);
    localStorage.setItem(API_KEY_STORAGE, 'k');
    const { fixture, comp } = mount();
    await vi.waitFor(() => expect(comp.rows().length).toBe(1));
    fixture.detectChanges();
    const http = (fixture.nativeElement as HTMLElement).querySelector('.badge.http');
    expect(http?.classList.contains('http-4xx')).toBe(true);
    expect(http?.classList.contains('http-5xx')).toBe(false);
  });
});
