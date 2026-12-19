import type { CorsOptions } from 'cors';

/** Comma-separated list; trailing slashes are dropped because browsers never send them. */
export function parseOrigins(raw: string): string[] {
  return raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

/** Exact-match allow list. Requests without an Origin (curl, health checks) get no CORS headers. */
export function corsOptions(origins: string[]): CorsOptions {
  return {
    origin: (origin, callback) =>
      callback(null, origin && origins.includes(origin) ? origin : false),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  };
}
