import { NAMESPACES, PROTOCOL_VERSION } from '@quizarena/shared';
import { io, type Socket } from 'socket.io-client';

export type Namespace = keyof typeof NAMESPACES;
/** Untyped here: the thunks and the event table in sockets.ts carry the types of the contract. */
export type GameSocket = Socket;

export function createSocket(ns: Namespace, baseUrl: string): GameSocket {
  return io(`${baseUrl}${NAMESPACES[ns]}`, {
    transports: ['websocket'],
    auth: { v: PROTOCOL_VERSION },
    withCredentials: true,
    autoConnect: false,
    // Each namespace has its own connection, because the login cookie is only read on connecting.
    forceNew: true,
    // After a replica restart, everyone comes back within a few seconds but not at the same moment.
    reconnectionDelay: 500,
    reconnectionDelayMax: 3000,
  });
}
