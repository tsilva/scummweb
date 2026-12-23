import http from "node:http";
import { parseArgs } from "node:util";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fixture, runtime } from "./fixtures.mjs";
import { validate } from "./validate.mjs";

const { values: { port, games, out } } = parseArgs({ options: {
  port: { type: "string", default: "auto" }, games: { type: "string" }, out: { type: "string" }
} });
if (!games || !out || port !== "auto") throw Error("Use --port auto --games DIR --out DIR");
const base = runtime();
const targets = readdirSync(games).filter(t => /^[a-z0-9][a-z0-9_-]*$/.test(t));
mkdirSync(out, { recursive: true, mode: 0o700 });
const routes = new Map([
  ["/session.mjs", "./session.mjs"], ["/web-shell/engine-input.mjs", "../../web-shell/engine-input.mjs"],
  ["/capture.mjs", "./capture.mjs"]
]);
let origin;
const server = http.createServer(async (req, res) => {
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cache-Control", "no-store");
  const send = (body, type = "application/json") => {
    res.setHeader("Content-Type", type);
    res.end(body);
  };
  try {
    if ("http://" + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin) ||
        !(req.method === "GET" && req.url === "/") && !["none", "same-origin"].includes(req.headers["sec-fetch-site"])) throw Error("Local requests only");
    const { pathname, searchParams } = new URL(req.url, origin);
    const target = searchParams.get("target");
    if (req.method === "GET") {
      if (pathname === "/") return send(`<!doctype html><meta charset=utf-8><title>ScummWEB input recorder</title>
        <style>body{background:#121412;color:#ddd;font:18px system-ui}a{color:#8e9;display:inline-block;padding:6px}
        button{font:inherit}canvas{display:block;width:640px;height:480px}</style>
        <h2>ScummWEB input recorder</h2><nav>${targets.map(t => '<a href="/?target='+t+'">'+t+'</a>').join(" ")}</nav>
        <p id="status">Choose a game to record locally.</p><button disabled>Finish recording</button>
        <canvas id="canvas" tabindex="0" width="640" height="480"></canvas><script type=module src="/capture.mjs"></script>`, "text/html");
      if (routes.has(pathname)) return send(readFileSync(new URL(routes.get(pathname), import.meta.url)), "text/javascript");
      if (pathname === "/scummvm.js") return send(base.js, "text/javascript");
      if (pathname === "/scummvm.wasm") return send(base.wasm, "application/wasm");
      if (pathname === "/fixture" && targets.includes(target)) {
        const { files, ...manifest } = fixture(base, games, target);
        const header = Buffer.from(JSON.stringify(manifest) + "\n");
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Content-Length", files.reduce((n, [, b]) => n + b.length, header.length));
        res.write(header);
        for (const [, bytes] of files) res.write(bytes);
        return res.end();
      }
    }
    if (pathname === "/record" && req.method === "POST" && req.headers.origin === origin &&
        req.headers["content-type"] === "application/json" && targets.includes(target)) {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 16000000) throw Error("Recording too large");
        chunks.push(chunk);
      }
      const result = JSON.parse(Buffer.concat(chunks));
      if (result.target !== target || !result.input?.events.length) throw Error("No engine inputs recorded");
      validate(result, fixture(base, games, target).identity);
      const file = target + "-" + randomUUID() + ".json";
      writeFileSync(join(out, file), JSON.stringify(result), { flag: "wx", mode: 0o600 });
      return send(JSON.stringify({ file }));
    }
    res.writeHead(404).end();
  } catch (e) {
    console.error(e.message);
    res.statusCode = 400;
    res.end("Invalid request or recording");
  }
});
server.listen(0, "127.0.0.1", () => {
  origin = "http://127.0.0.1:" + server.address().port;
  console.log(origin);
});
