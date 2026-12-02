export const unsupportedBrowserMessage = "Browser not supported.";

// Run before the hero paints, even on browsers that cannot parse the app bundle.
function enablePlayback() {
  try {
    // The shell uses Array.at and the engine exchanges i64 values with JavaScript.
    if (typeof Array.prototype.at !== "function" || typeof fetch !== "function" ||
        typeof BigInt64Array !== "function" || typeof BigUint64Array !== "function" ||
        typeof WebAssembly.instantiate !== "function" ||
        typeof new WebAssembly.Global({ value: "i64" }).value !== "bigint" ||
        !document.createElement("canvas").getContext("2d")) return;
    document.documentElement.setAttribute("data-playback", "supported");
  } catch { /* Leave playback disabled when the probe fails. */ }
}

export const browserPlaybackScript = `(${enablePlayback.toString()})();`;
