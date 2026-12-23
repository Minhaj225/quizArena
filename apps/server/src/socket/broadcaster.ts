import { NAMESPACES, type HostRole } from '@quizarena/shared';
import type { Server } from 'socket.io';
import type { Broadcaster } from '../game/gameService.js';

export const gameRoom = (gameId: string) => `game:${gameId}`;
export const playerRoom = (playerId: string) => `player:${playerId}`;

export type PlayerSocketData = { gameId?: string; playerId?: string };
export type HostSocketData = { userId: string; gameId?: string; role?: HostRole };

/**
 * Sends through the Redis adapter, so it reaches both replicas. Hosts and players have their own
 * namespace, and with it their own room for the same game.
 */
export function createBroadcaster(io: Server): Broadcaster {
  const players = io.of(NAMESPACES.play);
  const hosts = io.of(NAMESPACES.host);

  // Asked from the open connections each time: a counter would be wrong after a crash.
  async function hostOnline(gameId: string): Promise<boolean> {
    const sockets = await hosts.in(gameRoom(gameId)).fetchSockets();
    return sockets.some((socket) => (socket.data as HostSocketData).role === 'control');
  }

  return {
    toGame(gameId, event, payload) {
      players.to(gameRoom(gameId)).emit(event, payload);
      hosts.to(gameRoom(gameId)).emit(event, payload);
    },
    toHosts: (gameId, event, payload) => void hosts.to(gameRoom(gameId)).emit(event, payload),
    toPlayers: (gameId, event, payload) => void players.to(gameRoom(gameId)).emit(event, payload),
    toPlayer: (playerId, event, payload) =>
      void players.to(playerRoom(playerId)).emit(event, payload),
    removePlayer: (gameId, playerId) =>
      players.in(playerRoom(playerId)).socketsLeave([gameRoom(gameId), playerRoom(playerId)]),
    hostOnline,
    async online(gameId) {
      const [host, sockets] = await Promise.all([
        hostOnline(gameId),
        players.in(gameRoom(gameId)).fetchSockets(),
      ]);
      const ids = sockets.map((socket) => (socket.data as PlayerSocketData).playerId ?? '');
      return { host, players: new Set(ids) };
    },
  };
}
