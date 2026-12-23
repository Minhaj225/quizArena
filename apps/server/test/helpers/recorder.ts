import type { Broadcaster } from '../../src/game/gameService.js';

/** `to` is 'game', 'hosts', 'players' or a player id. */
export type Sent = { to: string; event: string; payload: unknown };

/** A Broadcaster that only remembers what it was asked to send. */
export function createRecorder() {
  const sent: Sent[] = [];
  const removed: string[] = [];
  const online = { host: true, players: new Set<string>() };
  const push = (to: string) => (_id: string, event: string, payload: unknown) =>
    void sent.push({ to, event, payload });
  const out: Broadcaster = {
    toGame: push('game'),
    toHosts: push('hosts'),
    toPlayers: push('players'),
    toPlayer: (playerId, event, payload) => void sent.push({ to: playerId, event, payload }),
    removePlayer: (_gameId, playerId) => void removed.push(playerId),
    online: () => Promise.resolve(online),
    hostOnline: () => Promise.resolve(online.host),
  };
  return {
    out,
    sent,
    removed,
    online,
    of: (event: string) => sent.filter((s) => s.event === event),
  };
}
