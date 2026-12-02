import type { ApiErrorShape, SessionUser } from '../shared/types.ts';

// Strictly in-memory session token (never stored in localStorage or sessionStorage)
let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null) {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export class ApiClientError extends Error {
  status: number;
  code: string;
  requestId: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, requestId: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { idempotencyKey?: string } = {},
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  if (options.idempotencyKey) {
    headers.set('Idempotency-Key', options.idempotencyKey);
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  const reqIdHeader = res.headers.get('X-Request-Id') || 'unknown';
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const errPayload = data as Partial<ApiErrorShape> | null;
    throw new ApiClientError(
      res.status,
      errPayload?.error?.code || `HTTP_${res.status}`,
      errPayload?.error?.message || res.statusText || 'Request failed',
      errPayload?.error?.requestId || reqIdHeader,
      errPayload?.error?.details,
    );
  }

  return data as T;
}

export interface AuthSessionResponse {
  token: string;
  expiresAt: string;
  user: SessionUser;
}
