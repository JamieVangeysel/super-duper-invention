import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, afterEach } from 'vitest';
import { LogApiService, LogRow } from './log-api.service';

/** Contract tests for the query client: exact routes, x-api-key header,
 *  and that empty/undefined filters are never sent (notes.md §2). */
describe('LogApiService', () => {
  let httpMock: HttpTestingController;
  let svc: LogApiService;

  const setup = () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), LogApiService],
    });
    httpMock = TestBed.inject(HttpTestingController);
    svc = TestBed.inject(LogApiService);
  };

  afterEach(() => httpMock.verify());

  it('GETs /api/logs with x-api-key and only non-empty filters', async () => {
    setup();
    const rows: LogRow[] = [
      {
        timestamp: '2026-12-03 07:40:11.123', log_level: 'ERROR', service_name: 'billing',
        service_environment: 'production', host_name: '', trace_id: '', span_id: '',
        http_method: '', http_status_code: 0, url_path: '', message: 'm',
        error_type: '', error_message: '', error_stack_trace: '', raw_ecs: {},
      },
    ];
    const p = svc.logs('key-9', { q: 'pay', level: 'ERROR', service: undefined, traceId: '', limit: 200 });
    const req = httpMock.expectOne((r) => r.url === '/api/logs');
    expect(req.request.method).toBe('GET');
    expect(req.request.headers.get('x-api-key')).toBe('key-9');
    expect(req.request.params.get('q')).toBe('pay');
    expect(req.request.params.get('level')).toBe('ERROR');
    expect(req.request.params.get('limit')).toBe('200');
    expect(req.request.params.has('service')).toBe(false);
    expect(req.request.params.has('traceId')).toBe(false);
    req.flush(rows);
    await expect(p).resolves.toEqual(rows);
  });

  it('GETs /api/services with x-api-key', async () => {
    setup();
    const p = svc.services('key-9');
    const req = httpMock.expectOne('/api/services');
    expect(req.request.headers.get('x-api-key')).toBe('key-9');
    req.flush(['auth', 'billing']);
    await expect(p).resolves.toEqual(['auth', 'billing']);
  });
});
