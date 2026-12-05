/** Thin client for the edge: every service is reachable at /api/<service>/. */
export type Service = 'registration' | 'payments' | 'allocation' | 'admit-cards' | 'scanning' | 'scoring';
export type Role = 'candidate' | 'board-admin' | 'hub' | 'department' | 'ops';

export interface Session {
  token: string;
  sub: string;
  role: Role;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const SESSION_KEY = 'ph.session';

function decodeClaims(token: string): { sub: string; role: Role } {
  const payload = token.split('.')[1];
  if (!payload) throw new Error('malformed token');
  const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown; role?: unknown };
  if (typeof claims.sub !== 'string' || typeof claims.role !== 'string') throw new Error('token without subject or role');
  return { sub: claims.sub, role: claims.role as Role };
}

export function loadSession(): Session | undefined {
  const raw = sessionStorage.getItem(SESSION_KEY);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as Session;
  } catch {
    sessionStorage.removeItem(SESSION_KEY);
    return undefined;
  }
}

export function clearSession(): void {
  sessionStorage.removeItem(SESSION_KEY);
}

async function request(service: Service, path: string, init: RequestInit & { token?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const res = await fetch(`/api/${service}${path}`, { ...init, headers });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, body.error ?? `http_${res.status}`);
  }
  return res;
}

export async function getJson<T>(service: Service, path: string, token: string): Promise<T> {
  return (await (await request(service, path, { token })).json()) as T;
}

export async function postJson<T>(service: Service, path: string, body: unknown, token?: string): Promise<T> {
  return (await (await request(service, path, { method: 'POST', body: JSON.stringify(body), token })).json()) as T;
}

export async function getBlob(service: Service, path: string, token: string): Promise<Blob> {
  return (await request(service, path, { token })).blob();
}

export async function login(username: string, password: string): Promise<Session> {
  const res = await request('registration', '/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
  const { token } = (await res.json()) as { token: string };
  const session = { token, ...decodeClaims(token) };
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

/** A missing resource is a normal state here ("not allocated yet"), not an error. */
export async function optional<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}
