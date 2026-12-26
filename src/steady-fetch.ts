// fetch() for every service the connector talks to, so a stalled or dropped connection is handled
// the same way everywhere:
//   - no answer within 50 seconds: a clear error, instead of hanging until the app gives up (~60 s)
//   - connection dropped: tried once more, only if asking twice is harmless
//   - Moodle reads that stall: a second request starts after 15 seconds while the first keeps
//     waiting, and whichever answers first is used, so a slow answer is never thrown away
// The limit covers the wait for an answer to begin, not the download itself: big files may take long.
// Nothing that sends something (passwords, submissions, posts, uploads) is ever sent twice.

const ANSWER_WITHIN_MS = 50_000;
const SECOND_REQUEST_AFTER_MS = 15_000;
const RETRY_PAUSE_MS = 500;

export interface SteadyOptions {
  /** Asking twice is harmless. Default: only requests that just fetch something (GET). */
  repeatable?: boolean;
  /** Also start a second request if the first stalls. Only for requests that don't depend on a login session. */
  overlap?: boolean;
  answerWithinMs?: number;
  secondAfterMs?: number;
}

class NoAnswer extends Error {}

export async function steadyFetch(input: string | URL, init: RequestInit = {}, options: SteadyOptions = {}): Promise<Response> {
  const { answerWithinMs = ANSWER_WITHIN_MS, secondAfterMs = SECOND_REQUEST_AFTER_MS } = options;
  const repeatable = options.repeatable ?? (init.method ?? "GET").toUpperCase() === "GET";
  const host = new URL(input).host; // only the host goes in errors: addresses can hold tokens

  const running = new Set<AbortController>();
  async function once(): Promise<Response> {
    const controller = new AbortController();
    const cancel = () => controller.abort(init.signal?.reason);
    if (init.signal?.aborted) cancel();
    init.signal?.addEventListener("abort", cancel, { once: true });
    running.add(controller);
    const timer = setTimeout(() => controller.abort(new NoAnswer()), answerWithinMs);
    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) throw new NoAnswer(`${host} didn't answer in time. Try again in a minute.`);
      const cause = (error as { cause?: { code?: string } }).cause?.code;
      throw new Error(`the connection to ${host} failed${cause ? ` (${cause})` : ""}`, { cause: error });
    } finally {
      clearTimeout(timer);
      running.delete(controller);
    }
  }
  async function withRetry(): Promise<Response> {
    try {
      return await once();
    } catch (error) {
      if (!repeatable || error instanceof NoAnswer) throw error;
      await new Promise((r) => setTimeout(r, RETRY_PAUSE_MS));
      return once();
    }
  }
  if (!repeatable || !options.overlap) return withRetry();

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let waiting = 1;
    const start = () =>
      withRetry().then(
        (response) => {
          if (settled) return void response.body?.cancel().catch(() => {});
          settled = true;
          clearTimeout(second);
          for (const other of running) other.abort(); // the winner has already left this set
          resolve(response);
        },
        (error) => {
          if (--waiting > 0 || settled) return; // the other request may still answer
          settled = true;
          clearTimeout(second);
          reject(error);
        },
      );
    const second = setTimeout(() => {
      waiting++;
      void start();
    }, secondAfterMs);
    void start();
  });
}
