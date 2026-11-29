const backgroundLimit = 4;

export function createSourceCheckQueue(check, canRun) {
  const pending = new Set();
  const running = new Set();
  let stopped = false;

  function drain() {
    for (const source of pending) {
      if (stopped || running.size >= backgroundLimit || !canRun()) return;
      pending.delete(source);
      running.add(source);
      void check(source).finally(() => {
        running.delete(source);
        drain();
      });
    }
  }

  return {
    refresh(sources) {
      // Focus and visibility can fire together. Resume the current pass first.
      if (!pending.size && !running.size) {
        for (const source of sources) pending.add(source);
      }
      drain();
    },
    resume: drain,
    remove(source) {
      pending.delete(source);
    },
    stop() {
      stopped = true;
      pending.clear();
      running.clear();
    },
  };
}
