import type { Request, RequestHandler } from "express";
import { ApiError } from "../api/data";

/**
 * In memory, so per server process. Keyed by IP by default; schools often share
 * one IP, so per-IP limits are generous and `key` adds a per-account limit.
 */
export function rateLimit(name: string, max: number, windowMs: number, key: (req: Request) => string = (req) => req.ip ?? "unknown"): RequestHandler {
  const hits = new Map<string, number[]>();
  return (req, _res, next) => {
    const id = `${name}:${key(req)}`;
    const now = Date.now();
    const recent = (hits.get(id) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      return next(new ApiError(429, "too_many_requests", "Too many attempts. Please wait a few minutes and try again."));
    }
    recent.push(now);
    hits.set(id, recent);
    if (hits.size > 50_000) hits.clear(); // keep memory bounded
    next();
  };
}
