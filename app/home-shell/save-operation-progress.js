import { formatSaveTimeRemaining } from "../save-backups/operation-progress.mjs";

export default function SaveOperationProgress({ label, labelIcon, progress }) {
  if (!progress) return null;
  const { percentage, remainingSeconds } = progress;
  const time = formatSaveTimeRemaining(remainingSeconds);
  return <div className="save-operation-progress">
    <div className="save-operation-progress-label">
      <span>{labelIcon}{label}</span>
      <span>{percentage === null ? "Estimating…" : <><strong>{percentage}%</strong>{time && ` · ${time}`}</>}</span>
    </div>
    <progress aria-label={label} aria-valuetext={percentage === null ? "Estimating" : time ? `${percentage}%, ${time}` : `${percentage}%`}
      max={100} value={percentage ?? undefined} />
  </div>;
}
