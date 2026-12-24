// One in-flight read at a time. Hiding the page cancels even an unfinished
// request. Resuming starts a fresh read without waiting for the next tick.
export function pollVisible(
  read: (signal: AbortSignal) => Promise<void>,
  interval: number,
  initialDelay = 0,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  async function run() {
    if (document.hidden) return;
    const current = new AbortController();
    controller = current;
    try {
      await read(current.signal);
    } finally {
      if (!current.signal.aborted && !document.hidden) timer = setTimeout(run, interval);
    }
  }

  function stop() {
    clearTimeout(timer);
    controller?.abort();
  }
  function resume() {
    stop();
    if (!document.hidden) void run();
  }

  document.addEventListener("visibilitychange", resume);
  if (!document.hidden) timer = setTimeout(run, initialDelay);
  return () => {
    document.removeEventListener("visibilitychange", resume);
    stop();
  };
}
