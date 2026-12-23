import { z } from 'zod';

const SeatSchema = z.object({
  gameId: z.string(),
  playerId: z.string(),
  rejoinToken: z.string(),
});
/** Proves who a player is, so that they get their score back after a reload. */
export type Seat = z.infer<typeof SeatSchema>;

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
