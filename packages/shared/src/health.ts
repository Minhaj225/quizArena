export type HealthResponse = { status: 'ok'; instance: string; version: string };

export type ReadyResponse = {
  status: 'ready' | 'not_ready';
  redis: 'ok' | 'down';
  mongo: 'ok' | 'down';
  instance: string;
};
