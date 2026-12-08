import { useId } from "react";
import { SaveStorageNotice } from "./GameStorageGate";

export default function UnsupportedPlayButton() {
  const messageId = useId();
  return <>
    <button className="launch-button launch-button-unsupported" type="button" disabled aria-describedby={messageId}>
      Play
    </button>
    <SaveStorageNotice messageId={messageId} />
  </>;
}
