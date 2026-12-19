import {
  NAMESPACES,
  PROTOCOL_VERSION,
  type PlayClientToServerEvents,
  type PlayServerToClientEvents,
} from '@quizarena/shared';
import { io, type Socket } from 'socket.io-client';

export type PlaySocket = Socket<PlayServerToClientEvents, PlayClientToServerEvents>;

export function createPlaySocket(baseUrl: string): PlaySocket {
  return io(`${baseUrl}${NAMESPACES.play}`, {
    transports: ['websocket'],
    auth: { v: PROTOCOL_VERSION },
    withCredentials: true,
    autoConnect: false,
  });
}
