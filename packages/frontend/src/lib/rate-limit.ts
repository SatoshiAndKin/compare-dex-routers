export const RATE_LIMIT_MESSAGE = "Too many requests";

let retryAt = 0;

export function recordRateLimit(response: Response): void {
  if (response.status !== 429) return;

  const header = response.headers.get("Retry-After");
  const now = Date.now();
  const requestedTime =
    header && /^\d+$/.test(header) ? now + Number(header) * 1_000 : Date.parse(header ?? "");
  retryAt = Math.max(retryAt, Number.isFinite(requestedTime) ? requestedTime : now + 10_000);
}

export function isRateLimited(): boolean {
  return Date.now() < retryAt;
}
