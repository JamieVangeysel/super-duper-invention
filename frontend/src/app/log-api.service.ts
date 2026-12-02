import { HttpClient, HttpHeaders } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface LogRow {
  timestamp: string;
  log_level: string;
  service_name: string;
  service_environment: string;
  host_name: string;
  trace_id: string;
  span_id: string;
  http_method: string;
  http_status_code: number;
  url_path: string;
  message: string;
  error_type: string;
  error_message: string;
  error_stack_trace: string;
  raw_ecs: Record<string, unknown> | string;
}

export interface LogQuery {
  q?: string;
  level?: string;
  service?: string;
  traceId?: string;
  limit?: number;
}

@Injectable({ providedIn: 'root' })
export class LogApiService {
  private readonly http = inject(HttpClient);

  private headers(apiKey: string): HttpHeaders {
    return new HttpHeaders({ 'x-api-key': apiKey });
  }

  logs(apiKey: string, query: LogQuery): Promise<LogRow[]> {
    return firstValueFrom(
      this.http.get<LogRow[]>('/api/logs', {
        headers: this.headers(apiKey),
        params: Object.fromEntries(
          Object.entries(query).filter(([, v]) => v !== undefined && v !== '') as [string, string][],
        ),
      }),
    );
  }

  services(apiKey: string): Promise<string[]> {
    return firstValueFrom(
      this.http.get<string[]>('/api/services', { headers: this.headers(apiKey) }),
    );
  }
}
