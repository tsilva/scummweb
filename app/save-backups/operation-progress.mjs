export const estimatingSaveProgress = Object.freeze({ percentage: null, remainingSeconds: null });

// Use measured work and elapsed time. Only a committed operation can report
// 100%, even when the last input has already been processed.
export function trackSaveOperation(report, now = () => performance.now()) {
  let startedAt, fraction = 0, current = estimatingSaveProgress;
  function publish(percentage, remainingSeconds) {
    if (percentage === current.percentage && remainingSeconds === current.remainingSeconds) return;
    current = { percentage, remainingSeconds };
    report(current);
  }
  return {
    get current() { return current; },
    update(completed, total) {
      if (current.percentage === 100 || !Number.isFinite(completed) || !Number.isFinite(total) || total <= 0) return;
      const time = now();
      startedAt ??= time;
      fraction = Math.max(fraction, Math.min(1, completed / total));
      const elapsed = (time - startedAt) / 1000;
      const seconds = elapsed >= 2 && fraction >= .05 && fraction < 1 ? elapsed * (1 - fraction) / fraction : null;
      const remaining = seconds === null ? null : Math.max(5, Math.round(seconds / 5) * 5);
      publish(Math.min(99, Math.floor(fraction * 100)), remaining);
    },
    finish() { publish(100, null); },
  };
}

export function formatSaveTimeRemaining(seconds) {
  if (seconds == null) return "";
  if (seconds < 10) return "A few seconds left";
  if (seconds < 60) return `About ${seconds} sec left`;
  return `About ${Math.round(seconds / 60)} min left`;
}
