import { transferProgressDetails } from "../cloud/transfer-progress.mjs";

export default function SaveTransferProgress({ activity, fallback, exportProgress = false }) {
  const transfer = transferProgressDetails(activity);
  return <p className={exportProgress ? "dropbox-progress settings-export-progress" : "dropbox-progress"} role="status">
    {transfer ? <>
      {transfer.percentage !== null && <><span className="dropbox-percentage">{transfer.percentage}%</span><span aria-hidden="true"> · </span></>}
      <span className="dropbox-progress-game">{transfer.title}</span><span aria-hidden="true"> · </span><span>{transfer.direction}</span>
    </> : fallback}
  </p>;
}
