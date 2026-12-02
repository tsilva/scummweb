import { useId } from "react";
import { unsupportedBrowserMessage } from "./browser-playback.mjs";

export default function UnsupportedPlayButton() {
  const messageId = useId();
  return <>
    <button className="launch-button launch-button-unsupported" type="button" disabled aria-describedby={messageId}>
      Play
    </button>
    <p className="playback-warning" id={messageId}>{unsupportedBrowserMessage}</p>
  </>;
}
