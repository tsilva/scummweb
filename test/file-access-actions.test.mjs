import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import swc from "next/dist/build/swc/index.js";

const componentUrl = new URL("../app/launch-button.js", import.meta.url);
await swc.loadBindings();
const { code } = await swc.transform(await readFile(componentUrl, "utf8"), {
  filename: componentUrl.pathname, swcrc: false, configFile: false,
  module: { type: "commonjs" },
  jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
});
const nativeRequire = createRequire(componentUrl);
let savedVersion = null;
const compiled = { exports: {} };
runInNewContext(code, {
  module: compiled, exports: compiled.exports,
  require(name) {
    if (name === "next/navigation") return { useRouter: () => ({}) };
    if (name === "./use-browser-save") return () => savedVersion === null ? null : 0;
    if (name === "./dropbox/use-cloud-save") return () => false;
    if (name === "./use-save-launch-block") return () => false;
    if (name === "./dropbox/use-featured-save-check") return () => false;
    if (name === "./game-player/useLaunchFeedback") return () => () => {};
    if (name === "./game-player/immersive-mode.mjs") return { beginGameLaunch: () => false };
    if (name === "./browser-saves.mjs") return { cancelBrowserSaveQueries() {} };
    if (name === "react/jsx-runtime" || name === "lucide-react") return nativeRequire(name);
    return {};
  },
});
const LaunchButton = compiled.exports.default;

test("access approval replaces both Play and Continue until granted", () => {
  const clicks = [];
  const version = { key: "zip", game: {}, action: {
    needsAccess: true, onClick: () => clicks.push("access"), onContinue: () => clicks.push("continue"),
  } };
  savedVersion = "zip";
  const view = LaunchButton({ version, helpId: "hero-file-access-help" });
  const html = renderToStaticMarkup(view);
  assert.match(html, /Allow file access<\/button>/);
  assert.match(html, /aria-describedby="hero-file-access-help"/);
  assert.doesNotMatch(html, /Continue|Start from beginning/);
  view.props.children[0].props.onClick();
  assert.deepEqual(clicks, ["access"]);

  version.action.needsAccess = false;
  const ready = LaunchButton({ version, helpId: "hero-file-access-help" });
  assert.match(renderToStaticMarkup(ready), /Continue<\/button>/);
  ready.props.children[0].props.onClick();
  assert.deepEqual(clicks, ["access", "continue"]);
  savedVersion = null;
  assert.match(renderToStaticMarkup(LaunchButton({ version, helpId: "hero-file-access-help" })), /Play<\/button>/);
});
