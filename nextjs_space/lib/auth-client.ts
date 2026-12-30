/** Reads a recovery API response and throws the server's own error message on failure. */
export async function readAuthResponse<T = Record<string, any>>(res: Response, fallback: string): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message = typeof data?.error === 'string' && data.error ? data.error : `${fallback} (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}).`;
    throw new Error(message);
  }
  if (!data) throw new Error(`${fallback}: the server sent an unreadable response.`);
  return data as T;
}

export function authErrorMessage(err: unknown, fallback: string): string {
  const message = err instanceof Error && err.message ? err.message : fallback;
  return /failed to fetch|networkerror|load failed/i.test(message)
    ? 'This page cannot reach the Nexus server. Check your connection or open https://nexus-ai-navy-xi.vercel.app/login.'
    : message;
}

export async function postAuth<T = Record<string, any>>(path: string, body: unknown, fallback: string): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return readAuthResponse<T>(res, fallback);
}
