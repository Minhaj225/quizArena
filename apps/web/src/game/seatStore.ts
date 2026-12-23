import { z } from 'zod';

const SeatSchema = z.object({
  gameId: z.string(),
  playerId: z.string(),
  rejoinToken: z.string(),
});
/** Proves who a player is, so that they get their score back after a reload. */
export type Seat = z.infer<typeof SeatSchema>;

const joinKey = 'quizarena:joining';
const JoiningSchema = z.object({ code: z.string(), nickname: z.string(), clientMsgId: z.string() });

/**
 * The id of an attempt to join. The same one until the server has answered, also after a reload:
 * the server may have accepted a request whose reply got lost, and would otherwise tell players
 * that their own nickname is taken.
 */
export function joinAttempt(code: string, nickname: string): string {
  try {
    const saved = JoiningSchema.safeParse(JSON.parse(sessionStorage.getItem(joinKey) ?? 'null'));
    if (saved.success && saved.data.code === code && saved.data.nickname === nickname) {
      return saved.data.clientMsgId;
    }
  } catch {
    // Damaged or disabled. See saveSeat.
  }
  const clientMsgId = crypto.randomUUID();
  try {
    sessionStorage.setItem(joinKey, JSON.stringify({ code, nickname, clientMsgId }));
  } catch {
    // See saveSeat.
  }
  return clientMsgId;
}

export function endJoinAttempt(): void {
  try {
    sessionStorage.removeItem(joinKey);
  } catch {
    // See saveSeat.
  }
}

const key = (code: string) => `quizarena:seat:${code}`;

export function loadSeat(code: string): Seat | null {
  try {
    const result = SeatSchema.safeParse(JSON.parse(localStorage.getItem(key(code)) ?? 'null'));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function saveSeat(code: string, seat: Seat): void {
  try {
    localStorage.setItem(key(code), JSON.stringify(seat));
  } catch {
    // Storage is full or disabled. The game works, but does not survive a reload.
  }
}

export function clearSeat(code: string): void {
  try {
    localStorage.removeItem(key(code));
  } catch {
    // See saveSeat.
  }
}
