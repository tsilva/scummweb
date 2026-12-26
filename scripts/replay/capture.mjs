import { session } from "./session.mjs";

const status = document.getElementById("status");
const button = document.querySelector("button");
const canvas = document.querySelector("canvas");
const target = new URL(location.href).searchParams.get("target");
const fail = e => { status.textContent = "Failed " + target + " " + e; };
addEventListener("error", e => fail(e.message));
addEventListener("unhandledrejection", e => fail(e.reason));

async function start() {
  status.textContent = "Loading " + target;
  const query = "?target=" + encodeURIComponent(target);
  const response = await fetch("/fixture" + query);
  if (!response.ok) throw Error("Could not load game");
  const bytes = new Uint8Array(await response.arrayBuffer());
  let offset = bytes.indexOf(10) + 1;
  const fixture = JSON.parse(new TextDecoder().decode(bytes.subarray(0, offset)));
  fixture.files = fixture.index.map(([name, length]) => {
    const data = bytes.subarray(offset, offset + length);
    offset += length;
    return [name, data];
  });
  status.textContent = "Reading Wasm";
  const wasmBinary = new Uint8Array(await (await fetch("/scummvm.wasm")).arrayBuffer());
  history.replaceState(null, "", location.search + "#" + fixture.args.join(" "));
  const display = { width: screen.width, height: screen.height, ratio: devicePixelRatio,
    innerWidth, innerHeight, cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight };
  let stop = false;
  button.onclick = () => { stop = true; button.disabled = true; };
  const inputs = [];
  const codes = { Space: 44, Enter: 40, Escape: 41, ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82 };
  // SDL also subscribes to window-level hover/focus events. Without this
  // gate, moving onto the canvas or the Finish button injects extra motion.
  for (const type of ["keydown", "keyup", "keypress", "mousemove", "mousedown", "mouseup",
      "mouseenter", "mouseleave", "mouseover", "mouseout", "wheel", "pointermove",
      "pointerenter", "pointerleave", "pointerover", "pointerout", "pointerdown", "pointerup"]) {
    window.addEventListener(type, event => {
      event.stopImmediatePropagation();
      if (event.target !== canvas || !["keydown", "keyup", "mousemove", "mousedown", "mouseup"].includes(type)) return;
      event.preventDefault();
      if (suite || button.disabled) return;
      if (event.type.startsWith("key")) {
        const code = /^Key[A-Z]$/.test(event.code) ? event.code.charCodeAt(3) - 61 : codes[event.code];
        if (code) inputs.push(["key", code, Number(event.type === "keydown")]);
      } else {
        const box = canvas.getBoundingClientRect();
        inputs.push(["move", Math.round((event.clientX - box.left) * canvas.width / display.ratio / box.width),
          Math.round((event.clientY - box.top) * canvas.height / display.ratio / box.height)]);
        if (type !== "mousemove") inputs.push(["button", event.button + 1, Number(type === "mousedown")]);
      }
    }, true);
  }
  let n = 0;
  function drive(elapsed) {
    if (elapsed > 15000) throw Error("No completed game tick after input");
    if (elapsed >= 10000) stop = true;
    if (elapsed < 500 + n * 500 || stop) return;
    const down = Number(n % 2 === 0);
    inputs.push(["key", [79, 80, 4][Math.floor(n / 2) % 3], down]);
    inputs.push(["move", Math.round(canvas.width / display.ratio * (n % 4 < 2 ? .4 : .65)), Math.round(canvas.height / display.ratio * .6)]);
    inputs.push(["button", 1, down]);
    n++;
  }
  // Browser diagnostics use the one-shot Web Crypto API.
  const parts = [];
  const history = {
    push(line) {
      if (parts.length) parts.push("\n");
      parts.push(line);
    },
    async digest() {
      const bytes = await new Blob(parts).arrayBuffer();
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
    }
  };
  window.Module = session({ fixture, history, canvas, inputs, stopping: () => stop, drive: suite ? drive : undefined,
    ready() {
      button.disabled = false;
      status.textContent = "Recording " + target + " locally. Click the canvas or press a key.";
      canvas.focus();
    },
    async finish(result) {
      result.display = display;
      result.source = suite ? "scripted" : "interactive";
      if (result.input.error) throw Error(result.input.error);
      if (!result.input.events.length) throw Error("No mapped inputs");
      const response = await fetch("/record" + query, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(result)
      });
      if (!response.ok) throw Error("Recording rejected");
      status.textContent = "Saved " + result.target + " with " + result.input.events.length + " input events and " + result.tick + " ticks.";
      if (suite) {
        const remaining = suite.split(",").slice(1);
        if (remaining.length) location.href = "/?target=" + remaining[0] + "&suite=" + remaining.join(",");
      }
    }
  });
  window.Module.wasmBinary = wasmBinary;
  status.textContent = "Starting engine";
  window.Module.print = window.Module.printErr = message => {
    if (button.disabled && !stop) status.textContent = "Starting " + String(message).slice(0, 200);
  };
  const js = await (await fetch("/scummvm.js")).text();
  new Function("Module", "setTimeout", "requestAnimationFrame", js)(window.Module, window.Module.schedule, window.Module.animate);
}
const suite = new URL(location.href).searchParams.get("suite");
if (target) start().catch(fail);
else {
  const button = document.createElement("button");
  const targets = Array.from(document.links, a => a.textContent);
  const field = document.createElement("input");
  field.setAttribute("aria-label", "Game IDs");
  field.value = targets.join(",");
  field.size = 60;
  button.textContent = "Run browser smoke tests";
  button.onclick = () => {
    const ids = field.value.split(",").map(s => s.trim());
    if (!ids.length || ids.some(id => !targets.includes(id))) return fail("Unknown game");
    location.href = "/?target=" + ids[0] + "&suite=" + ids.join(",");
  };
  document.querySelector("nav").after(field, button);
}
