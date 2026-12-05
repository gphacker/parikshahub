/** Minimal typed HTTP client for the services and simulators the runner drives. */
export interface ApiResponse<T = unknown> {
  status: number;
  body: T;
}

export interface RequestOptions {
  token?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface ServiceClient {
  readonly baseUrl: string;
  request<T = unknown>(method: string, path: string, body?: unknown, opts?: RequestOptions): Promise<ApiResponse<T>>;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export function serviceClient(baseUrl: string, defaults: { correlationId: string; token?: () => string | undefined }): ServiceClient {
  return {
    baseUrl,
    async request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<ApiResponse<T>> {
      const token = opts.token ?? defaults.token?.();
      const headers: Record<string, string> = {
        'x-correlation-id': defaults.correlationId,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...opts.headers,
      };
      const res = await fetch(new URL(path, baseUrl), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        // non-JSON body: keep the raw text for diagnostics
      }
      return { status: res.status, body: parsed as T };
    },
  };
}

/** Throws with the response attached when the status is not one of the expected ones. */
export function expectStatus<T>(res: ApiResponse<T>, expected: number[], label: string): ApiResponse<T> {
  if (!expected.includes(res.status)) {
    throw new Error(`${label}: expected HTTP ${expected.join('/')} but got ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res;
}
