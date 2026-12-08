import type { MinerviniUniverse } from "@/config/minervini";

const retryDelayMs = 60_000;

type DailyCollection<Board> = {
  universe: MinerviniUniverse;
  session: string;
  load: () => Promise<Board>;
  onError: (error: unknown) => Board;
  now?: () => number;
};

export function createDailyCollection<Board>() {
  const pending = new Map<string, Promise<Board>>();
  const failures = new Map<string, { retryAt: number; board: Board }>();

  return async function refresh({ universe, session, load, onError, now = Date.now }: DailyCollection<Board>): Promise<Board> {
    const key = universe + ":" + session;
    const time = now();
    for (const [failedKey, failure] of failures) {
      if (failure.retryAt <= time) failures.delete(failedKey);
    }
    const failure = failures.get(key);
    if (failure) return failure.board;
    const active = pending.get(key);
    if (active) return active;

    const request = Promise.resolve().then(load).catch(error => {
      const board = onError(error);
      failures.set(key, { retryAt: now() + retryDelayMs, board });
      return board;
    }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}
