export const GAME_TTL_SEC = 6 * 3600;
/** After the end the code still works for this long, so that a reloaded phone finds its podium. */
export const ENDED_ROOM_TTL_SEC = 3600;

export const roomKey = (code: string) => `room:${code}`;

/** All keys of one game. The braces keep them in one slot of a Redis Cluster (PLAN.md D6). */
export function gameKeys(gameId: string) {
  const key = (name: string) => `g:{${gameId}}:${name}`;
  return {
    state: key('state'),
    quiz: key('quiz'),
    players: key('players'),
    nicks: key('nicks'),
    /** Scores up to now. */
    board: key('lb'),
    /** Scores as of the last reveal: what may be shown while a question is running. */
    shownBoard: key('lb:shown'),
    answers: (qIndex: number) => key(`a:${qIndex}`),
    distribution: (qIndex: number) => key(`dist:${qIndex}`),
  };
}
export type GameKeys = ReturnType<typeof gameKeys>;
