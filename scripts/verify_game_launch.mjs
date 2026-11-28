import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { getBundledGameLibrary } from "../lib/catalog.mjs";
import { GAME_LOADING_STATUS } from "../app/game-loading-status.mjs";
import { normalizeSkipIntroConfig } from "../app/skip-intro-config.mjs";
import { findChromeExecutable } from "./playwright_headless_repl.mjs";

const [url, screenshotPath] = process.argv.slice(2);

if (!url || !screenshotPath) {
  throw new Error("usage: verify_game_launch.mjs <url> <screenshot-path>");
}

const executablePath = findChromeExecutable();
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const expectedPwaThemeColor = "#1a4d1a";
const expectedLaunchPhaseSequence = ["pending", "runtime-ready", "launch-detected", "awaiting-frame", "ready"];
const desktopContextOptions = { viewport: { width: 1440, height: 900 } };
const downloadOverlayText = /^Downloading game…(?: \d[\d,.]*(?: of \d[\d,.]*)? MB)?$/u;
const lurePopupProbePoint = { x: 106, y: 519 };
const lurePopupSelectPoint = { x: 168, y: 436 };

function readGameLibraryFromDisk() {
  const publicDir = path.join(rootDir, "public");
  const libraryPath = path.join(publicDir, "games.json");
  return getBundledGameLibrary(JSON.parse(fs.readFileSync(libraryPath, "utf8")), {
    emptyLibraryMessage: `No installed game metadata found in ${libraryPath}`,
    normalizeSkipIntro: normalizeSkipIntroConfig,
  });
}

function normalizeUrl(value) {
  const resolvedUrl = new URL(value);
  resolvedUrl.hash = "";

  if (resolvedUrl.pathname === "") {
    resolvedUrl.pathname = "/";
  }

  return resolvedUrl.toString();
}

function assertOrderedEntries(actualEntries, expectedEntries, label) {
  let searchStartIndex = 0;

  for (const expectedEntry of expectedEntries) {
    const matchedIndex = actualEntries.indexOf(expectedEntry, searchStartIndex);

    if (matchedIndex === -1) {
      throw new Error(
        `${label} did not include the expected ordered entry ${expectedEntry}. Saw: ${JSON.stringify(actualEntries)}`
      );
    }

    searchStartIndex = matchedIndex + 1;
  }
}

async function ensureLaunchOverlayHistoryCapture(page) {
  await page.evaluate(() => {
    if (window.__scummwebOverlayStatusCaptureStarted) {
      return;
    }

    window.__scummwebOverlayStatusHistory = [];
    const captureSnapshot = () => {
      const overlay = document.querySelector('[data-launch-overlay="true"]');
      const statusText = document.querySelector('[data-launch-status="true"]')?.textContent?.trim() || null;
      const history = Array.isArray(window.__scummwebOverlayStatusHistory)
        ? window.__scummwebOverlayStatusHistory
        : [];
      const nextSnapshot = {
        state: overlay?.getAttribute("data-launch-overlay-state") || null,
        text: statusText,
      };
      const previousSnapshot = history[history.length - 1];

      if (
        previousSnapshot &&
        previousSnapshot.state === nextSnapshot.state &&
        previousSnapshot.text === nextSnapshot.text
      ) {
        return;
      }

      history.push(nextSnapshot);
      window.__scummwebOverlayStatusHistory = history;
    };

    captureSnapshot();
    window.__scummwebOverlayStatusCaptureStarted = true;
    window.__scummwebOverlayStatusCaptureInterval = window.setInterval(captureSnapshot, 50);
  });
}

async function resetLaunchOverlayHistoryCapture(page) {
  await page.evaluate(() => {
    window.__scummwebOverlayStatusHistory = [];
  });
}

async function readLaunchArtifacts(page, frame) {
  const [overlayHistory, readyStateHistory] = await Promise.all([
    page.evaluate(() => window.__scummwebOverlayStatusHistory || []),
    frame
      .locator("#canvas")
      .evaluate(() => window.__scummwebReadyStateHistory || [])
      .catch(() => []),
  ]);

  return { overlayHistory, readyStateHistory };
}

function verifyLaunchProgressHistory({ game, overlayHistory, readyStateHistory }) {
  const observedStates = readyStateHistory
    .filter((entry) => entry?.target === game.target)
    .map((entry) => entry.state);
  assertOrderedEntries(observedStates, expectedLaunchPhaseSequence, `${game.target} ready-state history`);
  const unexpected = overlayHistory.find(({ state, text }) => state === "visible" &&
    text !== GAME_LOADING_STATUS && !downloadOverlayText.test(text));
  if (unexpected) {
    throw new Error(`Unexpected loading message for ${game.target}. Saw: ${JSON.stringify(unexpected.text)}`);
  }
}

function verifyPwaManifestOnDisk() {
  const manifestPath = path.join(rootDir, "public", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  if (manifest.start_url !== "/") {
    throw new Error(`Manifest start_url should be /, got ${manifest.start_url}`);
  }

  if (manifest.background_color !== expectedPwaThemeColor) {
    throw new Error(
      `Manifest background_color should be ${expectedPwaThemeColor}, got ${manifest.background_color}`
    );
  }

  if (manifest.theme_color !== expectedPwaThemeColor) {
    throw new Error(
      `Manifest theme_color should be ${expectedPwaThemeColor}, got ${manifest.theme_color}`
    );
  }
}

async function waitForGameStartup(page, frame, game, { checkOverlay = true } = {}) {
  const fatalOutputPatterns = [
    /Game data path does not exist/i,
    /Couldn't identify game/i,
    /No game data was found/i,
  ];
  const startedAt = Date.now();
  let latestOutput = "";

  while (Date.now() - startedAt < 60000) {
    const output = await frame.locator("#output").inputValue().catch(() => latestOutput);
    const statusText = await frame.locator("#status").textContent().catch(() => "");
    const readyState = await frame
      .locator("#canvas")
      .evaluate(() => window.__scummwebReadyState || null)
      .catch(() => null);
    latestOutput = output || latestOutput;

    if (/Exception thrown/i.test(statusText) || /TypeError|ReferenceError|abort\(/i.test(output)
      || fatalOutputPatterns.some((pattern) => pattern.test(output))) {
      throw new Error(`Launch failed for ${game.target}.\n${output}`);
    }

    if (readyState?.target === game.target && readyState?.state === "ready") {
      const launchArtifacts = await readLaunchArtifacts(page, frame);
      verifyLaunchProgressHistory({ game, ...launchArtifacts });
      if (checkOverlay) await verifyLaunchOverlayAfterStartup(page, game);
      return readyState;
    }

    await page.waitForTimeout(250);
  }

  throw new Error(`Game did not emit the expected ready signal for ${game.target}.\n${latestOutput}`);
}

async function verifyLaunchOverlayBeforeStartup(page, game) {
  const overlaySnapshot = await page.waitForFunction(
    ({ displayTitle, target }) => {
      const element = document.querySelector('[data-launch-overlay="true"]');

      if (!element || element.getAttribute("data-launch-overlay-state") !== "visible") {
        return null;
      }

      const text = element.textContent || "";

      if (!text.includes(displayTitle) || !text.includes(target)) {
        return null;
      }

      return {
        state: element.getAttribute("data-launch-overlay-state"),
        text,
      };
    },
    {
      displayTitle: game.displayTitle,
      target: game.target,
    },
    { timeout: 10000 }
  );

  const overlayState = await overlaySnapshot.jsonValue();

  if (overlayState?.state !== "visible") {
    throw new Error(`Expected launch overlay to be visible for ${game.target}, got ${overlayState?.state}.`);
  }
}

async function verifyLaunchOverlayAfterStartup(page, game) {
  const overlay = page.locator('[data-launch-overlay="true"]');

  await page.waitForFunction(() => {
    const element = document.querySelector('[data-launch-overlay="true"]');
    return element?.getAttribute("data-launch-overlay-state") === "hidden";
  });

  const overlayState = await overlay.getAttribute("data-launch-overlay-state");

  if (overlayState !== "hidden") {
    throw new Error(`Expected launch overlay to hide for ${game.target}, got ${overlayState}.`);
  }
}

async function verifyTouchCursorPadHiddenOnDesktop(page, game) {
  const cursorPadCount = await page.locator(".game-route-touch-cursor-pad").count();
  const joystickCount = await page.locator(".game-route-touch-joystick").count();

  if (cursorPadCount !== 0) {
    throw new Error(`Touch cursor pad rendered on desktop for ${game.target}.`);
  }

  if (joystickCount !== 0) {
    throw new Error(`Touch joystick rendered on desktop for ${game.target}.`);
  }
}

async function verifyTarget(context, baseUrl, game, { waitForLaunch = true } = {}) {
  const page = await context.newPage();
  const pageErrors = [];
  const routeUrl = new URL(game.playHref || game.href, baseUrl).toString();

  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto(routeUrl, {
    waitUntil: "domcontentloaded",
  });

  if (normalizeUrl(page.url()) !== normalizeUrl(routeUrl)) {
    throw new Error(`Game route redirected unexpectedly from ${routeUrl} to ${page.url()}`);
  }

  await page.waitForSelector('iframe[data-scummvm-route-frame="true"]', {
    timeout: 30000,
  });
  await ensureLaunchOverlayHistoryCapture(page);
  await verifyLaunchOverlayBeforeStartup(page, game);

  const frame = page.frameLocator('iframe[data-scummvm-route-frame="true"]');
  await frame.locator("#canvas").waitFor({ timeout: 30000 });

  if (pageErrors.length > 0) {
    throw new Error(`Page errors during ${game.target} launch:\n${pageErrors.join("\n")}`);
  }

  if (waitForLaunch) {
    await waitForGameStartup(page, frame, game, { checkOverlay: false });
  }

  return { frame, page, routeUrl };
}

async function verifyRouteFrameAutofocus(page) {
  const activeFrame = await page.evaluate(() => {
    const activeElement = document.activeElement;

    if (!(activeElement instanceof HTMLIFrameElement)) {
      return false;
    }

    return activeElement.dataset.scummvmRouteFrame === "true";
  });

  if (!activeFrame) {
    throw new Error("Game route iframe did not receive keyboard focus automatically.");
  }
}

async function verifyEscapeStaysInGame(page, frame, routeUrl) {
  const drawer = page.getByRole("dialog", { name: "Game Menu", exact: true });
  await frame.locator("#canvas").press("Escape");
  await drawer.waitFor({ state: "visible", timeout: 4000 });
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden", timeout: 4000 });

  if (normalizeUrl(page.url()) !== normalizeUrl(routeUrl)) {
    throw new Error(`Escape redirected unexpectedly from ${routeUrl} to ${page.url()}`);
  }
}

async function waitForSkipIntroRelaunch(page, target, slot) {
  const relaunchState = await page.waitForFunction(
    ({ expectedTarget, expectedSlot }) => {
      const iframe = document.querySelector('iframe[data-scummvm-route-frame="true"]');

      if (!(iframe instanceof HTMLIFrameElement)) {
        return null;
      }

      try {
        const iframeUrl = new URL(iframe.src, window.location.href);
        const launchArgs = decodeURI(iframeUrl.hash.replace(/^#/, ""))
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        const skipIntroStatus = iframe.contentWindow?.__scummwebSkipIntroSeedStatus;

        if (iframeUrl.searchParams.get("skipIntroTarget") !== expectedTarget) {
          return null;
        }

        if (launchArgs[0] !== "-x" || launchArgs[1] !== String(expectedSlot) || launchArgs[2] !== expectedTarget) {
          return null;
        }

        if (
          !skipIntroStatus ||
          skipIntroStatus.target !== expectedTarget ||
          !["ready", "missing", "error"].includes(skipIntroStatus.state)
        ) {
          return null;
        }

        return {
          iframeSrc: `${iframeUrl.pathname}${iframeUrl.search}${iframeUrl.hash}`,
          skipIntroStatus,
        };
      } catch {
        return null;
      }
    },
    {
      expectedTarget: target,
      expectedSlot: slot,
    },
    {
      timeout: 15000,
    }
  );

  return relaunchState.jsonValue();
}

async function verifySkipIntroButton(page, frame, game, routeUrl) {
  if (!game.skipIntro || game.skipIntro.checkpointOnly) {
    const button = page.locator(".game-route-skip-intro-button");
    if (await button.isVisible()) {
      throw new Error(`Unexpected Skip intro button for ${game.target}.`);
    }
    return;
  }

  const skipIntroButton = page.locator(".game-route-skip-intro-button");
  const exitButton = page.locator(".game-route-control-button.is-exit");
  const skipIntroState = await page.waitForFunction(
    ({ expectedTarget }) => {
      const iframe = document.querySelector('iframe[data-scummvm-route-frame="true"]');
      const overlay = document.querySelector('[data-launch-overlay="true"]');
      const button = document.querySelector(".game-route-skip-intro-button");

      if (!(iframe instanceof HTMLIFrameElement) || !(button instanceof HTMLButtonElement)) {
        return null;
      }

      const readyState = iframe.contentWindow?.__scummwebReadyState;
      const buttonVisible =
        !button.disabled &&
        button.getClientRects().length > 0 &&
        window.getComputedStyle(button).visibility !== "hidden" &&
        window.getComputedStyle(button).display !== "none";

      if (!buttonVisible || readyState?.target !== expectedTarget) {
        return null;
      }

      return {
        overlayState: overlay?.getAttribute("data-launch-overlay-state") || null,
        readyState,
      };
    },
    {
      expectedTarget: game.target,
    },
    {
      timeout: 20000,
    }
  );

  const skipIntroSnapshot = await skipIntroState.jsonValue();

  if (skipIntroSnapshot?.overlayState !== "hidden") {
    throw new Error(
      `Skip intro for ${game.target} appeared before the loading screen closed: ${JSON.stringify(skipIntroSnapshot)}`
    );
  }

  if (!["launch-detected", "awaiting-frame", "ready"].includes(skipIntroSnapshot?.readyState?.state)) {
    throw new Error(
      `Skip intro for ${game.target} became visible before launch detection: ${JSON.stringify(skipIntroSnapshot)}`
    );
  }

  await skipIntroButton.waitFor({ state: "visible", timeout: 45000 });
  await exitButton.waitFor({ state: "visible", timeout: 45000 });

  await resetLaunchOverlayHistoryCapture(page);
  await skipIntroButton.click();
  await page.waitForFunction(
    (loadingText) => {
      const overlay = document.querySelector('[data-launch-overlay="true"]');
      const statusText = document.querySelector('[data-launch-status="true"]')?.textContent?.trim() || "";

      return (
        overlay?.getAttribute("data-launch-overlay-state") === "visible" &&
        statusText === loadingText
      );
    },
    GAME_LOADING_STATUS,
    {
      timeout: 5000,
    }
  );

  if (game.skipIntro.strategy === "boot-param") {
    await page.waitForFunction(({ target, bootParam }) => {
      const iframe = document.querySelector('iframe[data-scummvm-route-frame="true"]');
      const launchHref = iframe?.contentWindow?.document.baseURI;
      if (!launchHref) return false;
      const launch = new URL(launchHref);
      return decodeURIComponent(launch.hash) === `#-b ${bootParam} ${target}`
        && !launch.searchParams.has("skipIntroTarget");
    }, { target: game.target, bootParam: game.skipIntro.bootParam });
    await waitForGameStartup(page, frame, game);
    await skipIntroButton.waitFor({ state: "hidden", timeout: 5000 });
    if (normalizeUrl(page.url()) !== normalizeUrl(routeUrl)) {
      throw new Error(`Native intro skip unexpectedly redirected from ${routeUrl} to ${page.url()}`);
    }
    return;
  }

  const relaunchState = await waitForSkipIntroRelaunch(page, game.target, game.skipIntro.slot);

  if (relaunchState?.skipIntroStatus?.state !== "ready") {
    throw new Error(
      `Skip intro relaunch for ${game.target} did not seed save files successfully: ${JSON.stringify(relaunchState)}`
    );
  }

  await verifyCursorGrabHintHiddenDuringBoot(page, game);
  await waitForGameStartup(page, frame, game);

  await page.waitForFunction(() => {
    const iframe = document.querySelector('iframe[data-scummvm-route-frame="true"]');
    return iframe?.contentWindow?.__scummwebSkipIntroSeedStatus?.finished;
  });
  const remainingFiles = await page.evaluate(() => {
    const iframe = document.querySelector('iframe[data-scummvm-route-frame="true"]');
    const skipIntroStatus = iframe?.contentWindow?.__scummwebSkipIntroSeedStatus;
    const fsApi = iframe?.contentWindow?.FS;

    if (!skipIntroStatus || skipIntroStatus.state !== "ready" || !skipIntroStatus.savePath || !fsApi) {
      return null;
    }

    return fsApi.readdir(skipIntroStatus.savePath).filter((entry) => entry !== "." && entry !== "..");
  });

  if (!remainingFiles || remainingFiles.length) {
    throw new Error(`Skip intro relaunch for ${game.target} did not clear the temporary checkpoint.`);
  }

  for (const saveFile of game.skipIntro.saveFiles) {
    if (!relaunchState.skipIntroStatus.files.includes(saveFile)) {
      throw new Error(`Skip intro relaunch for ${game.target} did not stage ${saveFile}.`);
    }
  }

  await skipIntroButton.waitFor({ state: "hidden", timeout: 5000 });

  if (normalizeUrl(page.url()) !== normalizeUrl(routeUrl)) {
    throw new Error(`Skip intro relaunch redirected unexpectedly from ${routeUrl} to ${page.url()}`);
  }

  if (game.target === "lure") {
    await page.waitForTimeout(1500);
    await verifyLurePopupMenuSelection(page, frame);
  }
}

async function verifyLurePopupMenuSelection(page, frame) {
  const canvas = frame.locator("#canvas");
  await canvas.click({ button: "right", position: lurePopupProbePoint, force: true });
  await page.waitForTimeout(300);
  await canvas.click({ position: lurePopupSelectPoint, force: true });
  await page.waitForTimeout(700);

  if (normalizeUrl(page.url()) !== normalizeUrl(new URL("/lure-of-the-temptress/play", page.url()).toString())) {
    throw new Error(`Lure popup-menu probe changed the route unexpectedly: ${page.url()}`);
  }

  const readyState = await frame.locator("#canvas").evaluate(() => window.__scummwebReadyState || null);

  if (readyState?.target !== "lure" || readyState?.state !== "ready") {
    throw new Error(`Lure popup-menu probe left the game in an unexpected state: ${JSON.stringify(readyState)}`);
  }
}

function measureControls(page, selectors) {
  return page.evaluate((selectors) => {
    const layout = { viewportWidth: window.innerWidth, viewportHeight: window.innerHeight };
    for (const [name, selector] of Object.entries(selectors)) {
      const element = document.querySelector(selector);
      layout[name] = element instanceof HTMLElement ? element.getBoundingClientRect().toJSON() : null;
    }
    return layout;
  }, selectors);
}

async function verifyGameMenuButton(page, routeUrl) {
  const menuButton = page.locator('.game-route-control-button.is-menu[title="Open game menu"]');
  const exitButton = page.locator('.game-route-control-button.is-exit[title="Exit game"]');
  const fullscreenButton = page.locator('.game-route-control-button.is-fullscreen');

  await exitButton.waitFor({ state: "visible", timeout: 15000 });

  // The menu reveal is delayed, but by the time the exit control appears the menu may have
  // already transitioned into its visible end state. Accept either path.
  const isMenuVisible = await menuButton.isVisible().catch(() => false);

  if (!isMenuVisible) {
    await menuButton.waitFor({ state: "visible", timeout: 15000 });
  }

  const controlLayout = await measureControls(page, {
    exit: ".game-route-control-button.is-exit",
    menu: ".game-route-control-button.is-menu",
    fullscreen: ".game-route-control-button.is-fullscreen",
  });

  if (!controlLayout.exit || !controlLayout.menu) {
    throw new Error(`Missing control layout boxes: ${JSON.stringify(controlLayout)}`);
  }

  const overlapsExit =
    controlLayout.menu.left < controlLayout.exit.right &&
    controlLayout.menu.right > controlLayout.exit.left &&
    controlLayout.menu.top < controlLayout.exit.bottom &&
    controlLayout.menu.bottom > controlLayout.exit.top;

  if (overlapsExit) {
    throw new Error(`Game menu button overlaps exit button: ${JSON.stringify(controlLayout)}`);
  }

  if (controlLayout.menu.left < controlLayout.viewportWidth / 2) {
    throw new Error(`Game menu button is not positioned in the right-side control cluster: ${JSON.stringify(controlLayout)}`);
  }

  if (await fullscreenButton.count()) {
    const fullscreenBox = controlLayout.fullscreen;

    if (!fullscreenBox) {
      throw new Error(`Missing fullscreen control layout box: ${JSON.stringify(controlLayout)}`);
    }

    if (fullscreenBox.right > controlLayout.menu.left) {
      throw new Error(`Fullscreen button is not placed next to the Game menu button: ${JSON.stringify(controlLayout)}`);
    }
  }

  await menuButton.focus();
  await menuButton.click();
  const drawer = page.getByRole("dialog", { name: "Game Menu", exact: true });
  await drawer.waitFor({ state: "visible", timeout: 4000 });
  for (const name of ["Sound Volume", "Game Speed"]) {
    await drawer.getByRole("slider", { name, exact: true }).waitFor({ state: "visible" });
  }
  for (const name of ["Save Game", "Load Game"]) {
    await drawer.getByRole("button", { name, exact: true }).click();
    const picker = page.getByRole("dialog", { name, exact: true });
    await picker.waitFor({ state: "visible" });
    await picker.getByRole("button", { name: "Back to game menu" }).click();
  }
  await drawer.getByRole("button", { name: "Resume Game" }).click();
  await drawer.waitFor({ state: "hidden", timeout: 4000 });

  const focusState = await page.evaluate(() => {
    const shell = document.querySelector(".game-route-shell");
    const frame = document.querySelector(".game-route-frame[data-scummvm-route-frame='true']");

    if (!(shell instanceof HTMLElement) || !(frame instanceof HTMLIFrameElement)) {
      return null;
    }

    const shellStyle = window.getComputedStyle(shell);
    const frameStyle = window.getComputedStyle(frame);

    return {
      shellOverflow: shellStyle.overflow,
      frameOutlineStyle: frameStyle.outlineStyle,
      frameOutlineWidth: frameStyle.outlineWidth,
      frameBoxShadow: frameStyle.boxShadow,
    };
  });

  if (!focusState) {
    throw new Error("Unable to read route frame focus styles after clicking the Game menu button.");
  }

  if (focusState.shellOverflow !== "hidden") {
    throw new Error(`Game route shell did not clip iframe focus styles: ${JSON.stringify(focusState)}`);
  }

  if (normalizeUrl(page.url()) !== normalizeUrl(routeUrl)) {
    throw new Error(`Game menu button redirected unexpectedly from ${routeUrl} to ${page.url()}`);
  }
}

async function verifyCursorGrabHintHiddenDuringBoot(page, game) {
  const launchDetectedState = await page.waitForFunction(
    ({ expectedTarget }) => {
      const iframe = document.querySelector('iframe[data-scummvm-route-frame="true"]');
      const overlay = document.querySelector('[data-launch-overlay="true"]');

      if (!(iframe instanceof HTMLIFrameElement)) {
        return null;
      }

      const readyState = iframe.contentWindow?.__scummwebReadyState;
      const hint = iframe.contentDocument?.getElementById("scummvm-cursor-grab-hint");
      const observedBootPhase = ["launch-detected", "awaiting-frame", "ready"].includes(readyState?.state);

      if (readyState?.target !== expectedTarget || !observedBootPhase) {
        return null;
      }

      return {
        hintVisible: hint?.classList.contains("scummvm-cursor-grab-hint-visible") || false,
        overlayState: overlay?.getAttribute("data-launch-overlay-state") || null,
        readyState,
      };
    },
    {
      expectedTarget: game.target,
    },
    {
      timeout: 15000,
    }
  );

  const launchState = await launchDetectedState.jsonValue();

  if (launchState?.hintVisible) {
    throw new Error(`Cursor grab hint appeared before ${game.target} emitted its explicit ready signal.`);
  }

  if (launchState?.readyState?.state !== "ready" && launchState?.overlayState !== "visible") {
    throw new Error(
      `Launch overlay hid for ${game.target} as soon as launch output appeared instead of waiting for readiness.`
    );
  }

  await page.mouse.move(0, 0);
  await page.waitForTimeout(100);
}

async function verifyQuitReturnsHome(page, frame, expectedUrl) {
  await frame.locator("#canvas").press("a");
  await page.waitForTimeout(200);

  await frame.locator("#canvas").evaluate(() => {
    try {
      window.__scummvmRequestExit?.(0);
      window.Module?.quit?.(0, new Error("verification quit"));
    } catch {
      // The wrapped quit path may throw after posting the exit message.
    }
  });

  await page.waitForURL((currentUrl) => normalizeUrl(currentUrl.toString()) === normalizeUrl(expectedUrl), {
    timeout: 10000,
  });
}

async function seedStaleIni(context, baseUrl) {
  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

  await page.evaluate(() => {
    function encodeInode(id, size, mode) {
      const bytes = new Uint8Array(30 + id.length);
      const header = new DataView(bytes.buffer);
      header.setUint32(0, size, true);
      header.setUint16(4, mode, true);
      for (let index = 0; index < id.length; index += 1) {
        bytes[30 + index] = id.charCodeAt(index);
      }
      return btoa(String.fromCharCode(...bytes));
    }

    const folderInodeId = "b3da6754-64c0-40f0-92ad-83b6ca6ffec9";
    const folderEntryId = "70879b79-8d58-400c-8143-332242320b34";
    const iniInodeId = "1b4a97d1-4ce0-417f-985c-e0f22ca21aef";
    const staleIni = `[scummvm]
savepath=/home/web_user/.local/share/scummvm/saves

[queen]
platform=pc
gameid=queen
description=Flight of the Amazon Queen (CD/DOS/English)
language=en
extra=CD
engineid=queen
guioptions=gameOption1 lang_English
`;

    localStorage.setItem("/", encodeInode(folderInodeId, 4096, 16895));
    localStorage.setItem(folderInodeId, btoa(JSON.stringify({ "scummvm.ini": folderEntryId })));
    localStorage.setItem(folderEntryId, encodeInode(iniInodeId, staleIni.length, 33206));
    localStorage.setItem(iniInodeId, btoa(staleIni));
  });

  await page.close();
}

function newTouchContext(browser, width, height) {
  return browser.newContext({ viewport: { width, height }, screen: { width, height }, hasTouch: true, isMobile: true });
}

async function verifyMobileTouchClickToggle(browser, baseUrl, game) {
  const mobileContext = await newTouchContext(browser, 932, 430);

  try {
    const {
      frame,
      page,
      routeUrl,
    } = await verifyTarget(mobileContext, baseUrl, game, { waitForLaunch: false });

    await waitForGameStartup(page, frame, game);

    const legacyTouchToggle = page.locator(".game-route-control-button.is-touch-toggle");
    const leftTouchClickButton = page.locator('.game-route-control-button.is-touch-click[data-button="left"]');
    const rightTouchClickButton = page.locator('.game-route-control-button.is-touch-click[data-button="right"]');
    const legacyTouchJoystick = page.locator(".game-route-touch-joystick");
    const touchCursorPad = page.locator(".game-route-touch-cursor-pad");
    await touchCursorPad.waitFor({ state: "visible", timeout: 15000 });
    await leftTouchClickButton.waitFor({ state: "visible", timeout: 15000 });
    await rightTouchClickButton.waitFor({ state: "visible", timeout: 15000 });

    if ((await legacyTouchToggle.count()) !== 0) {
      throw new Error(`Legacy touch click toggle still rendered for ${game.target}.`);
    }

    if ((await legacyTouchJoystick.count()) !== 0) {
      throw new Error(`Legacy touch joystick still rendered for ${game.target}.`);
    }

    if (game.skipIntro && !game.skipIntro.checkpointOnly) {
      const skipIntroButton = page.locator(".game-route-skip-intro-button");
      await skipIntroButton.waitFor({ state: "visible", timeout: 15000 });
    }

    const controlLayout = await measureControls(page, {
      cursorPad: ".game-route-touch-cursor-pad",
      leftButton: '.game-route-control-button.is-touch-click[data-button="left"]',
      rightButton: '.game-route-control-button.is-touch-click[data-button="right"]',
      skipIntro: ".game-route-skip-intro-button",
    });

    if (!controlLayout.cursorPad || !controlLayout.leftButton || !controlLayout.rightButton) {
      throw new Error("Mobile touch controls did not render.");
    }

    if (
      controlLayout.cursorPad.width < 50 ||
      controlLayout.cursorPad.width > 66 ||
      controlLayout.cursorPad.height < 50 ||
      controlLayout.cursorPad.height > 66
    ) {
      throw new Error(`Unexpected cursor pad dimensions: ${JSON.stringify(controlLayout)}`);
    }

    if (controlLayout.cursorPad.left > 36 || controlLayout.viewportHeight - controlLayout.cursorPad.bottom > 36) {
      throw new Error(`Cursor pad was not pinned to the bottom-left corner: ${JSON.stringify(controlLayout)}`);
    }

    if (
      controlLayout.viewportWidth - controlLayout.rightButton.right > 36 ||
      controlLayout.viewportHeight - controlLayout.rightButton.bottom > 36
    ) {
      throw new Error(`Touch click buttons were not pinned to the bottom-right corner: ${JSON.stringify(controlLayout)}`);
    }

    if (Math.abs(controlLayout.rightButton.bottom - controlLayout.cursorPad.bottom) > 4) {
      throw new Error(`Right click button was not bottom-aligned with the cursor pad: ${JSON.stringify(controlLayout)}`);
    }

    if (Math.abs(controlLayout.leftButton.bottom - controlLayout.rightButton.bottom) > 4) {
      throw new Error(`Touch click buttons were not bottom-aligned: ${JSON.stringify(controlLayout)}`);
    }

    if (controlLayout.leftButton.right >= controlLayout.rightButton.left) {
      throw new Error(`Touch click buttons overlapped instead of sitting side by side: ${JSON.stringify(controlLayout)}`);
    }

    if (game.skipIntro && controlLayout.skipIntro && controlLayout.skipIntro.bottom >= controlLayout.leftButton.top) {
      throw new Error(`Skip intro button overlapped the touch click row: ${JSON.stringify(controlLayout)}`);
    }

    const canvas = frame.locator("#canvas");
    await canvas.evaluate((canvas) => {
      window.__touchClickVerificationEvents = [];
      const record = (label) => (event) => {
        window.__touchClickVerificationEvents.push({
          label,
          type: event.type,
          button: typeof event.button === "number" ? event.button : null,
          buttons: typeof event.buttons === "number" ? event.buttons : null,
          clientX: typeof event.clientX === "number" ? event.clientX : null,
          clientY: typeof event.clientY === "number" ? event.clientY : null,
          touches: "touches" in event ? event.touches.length : null,
          changedTouches: "changedTouches" in event ? event.changedTouches.length : null,
        });
      };

      for (const eventName of [
        "touchstart",
        "touchmove",
        "touchend",
        "touchcancel",
        "pointermove",
        "pointerdown",
        "pointerup",
        "mousemove",
        "mousedown",
        "mouseup",
        "click",
        "contextmenu",
      ]) {
        canvas.addEventListener(eventName, record("capture"), true);
        canvas.addEventListener(eventName, record("bubble"));
      }
    });

    const cursorPadBox = await touchCursorPad.boundingBox();

    if (!cursorPadBox) {
      throw new Error("Unable to read cursor pad bounds during mobile verification.");
    }

    const cursorPadCenterX = cursorPadBox.x + cursorPadBox.width / 2;
    const cursorPadCenterY = cursorPadBox.y + cursorPadBox.height / 2;

    const resetEvents = () => canvas.evaluate(() => {
      window.__touchClickVerificationEvents = [];
    });
    const readEvents = () => canvas.evaluate(() => Array.isArray(window.__touchClickVerificationEvents) ? window.__touchClickVerificationEvents : []);
    const countMoves = (events) => events.filter(({ type }) => type === "mousemove" || type === "pointermove").length;
    const hasMouseEvent = (events, type, button) =>
      events.some((event) => event.type === type && event.button === button);
    const assertNoTouchEvents = (events, message) => {
      if (events.some(({ type }) => type.startsWith("touch"))) {
        throw new Error(`${message}: ${JSON.stringify(events)}`);
      }
    };
    const verifyClickGesture = async (gesture, button, touchLeakMessage, incompleteClickMessage) => {
      await resetEvents();
      await gesture();
      await page.waitForTimeout(250);
      const events = await readEvents();
      assertNoTouchEvents(events, touchLeakMessage);
      const clickEvents = ["mousedown", "mouseup", button === 2 ? "contextmenu" : "click"];
      if (!clickEvents.every((type) => hasMouseEvent(events, type, button))) {
        throw new Error(`${incompleteClickMessage}: ${JSON.stringify(events)}`);
      }
    };

    await resetEvents();
    await page.mouse.move(cursorPadCenterX, cursorPadCenterY);
    await page.mouse.down();
    await page.mouse.move(cursorPadCenterX + 18, cursorPadCenterY - 12, { steps: 6 });
    await page.waitForTimeout(120);

    const dragEvents = await readEvents();
    assertNoTouchEvents(dragEvents, "Cursor pad movement leaked touch events into the ScummVM canvas");
    if (countMoves(dragEvents) < 2) {
      throw new Error(`Cursor pad movement did not synthesize enough cursor movement events: ${JSON.stringify(dragEvents)}`);
    }

    await page.mouse.up();
    await page.waitForTimeout(100);
    const moveCountAfterRelease = countMoves(await readEvents());
    await page.waitForTimeout(250);
    if (countMoves(await readEvents()) !== moveCountAfterRelease) {
      throw new Error("Cursor pad release did not stop cursor movement promptly.");
    }

    await resetEvents();
    await canvas.tap({ position: { x: 160, y: 120 }, force: true });
    await page.waitForTimeout(250);
    const singleTapEvents = await readEvents();
    assertNoTouchEvents(singleTapEvents, "Native touch events leaked past the scummweb mobile shim on single tap");
    if (countMoves(singleTapEvents) === 0) {
      throw new Error(`Single canvas tap did not place the cursor: ${JSON.stringify(singleTapEvents)}`);
    }
    if (["mousedown", "mouseup", "click"].some((type) => hasMouseEvent(singleTapEvents, type, 0))) {
      throw new Error(`Single canvas tap triggered click events instead of placement only: ${JSON.stringify(singleTapEvents)}`);
    }

    await verifyClickGesture(async () => {
      await canvas.tap({ position: { x: 220, y: 150 }, force: true });
      await page.waitForTimeout(120);
      await canvas.tap({ position: { x: 224, y: 154 }, force: true });
    }, 0,
    "Native touch events leaked past the scummweb mobile shim on double tap",
    "Double tap did not synthesize the expected primary-click events");

    await verifyClickGesture(() => rightTouchClickButton.tap(), 2,
      "Right click button leaked touch events into the canvas",
      "Right click button did not synthesize the expected secondary-click events");

    await verifyClickGesture(() => leftTouchClickButton.tap(), 0,
      "Left click button leaked touch events into the canvas",
      "Left click button did not synthesize the expected primary-click events");

    if (normalizeUrl(page.url()) !== normalizeUrl(routeUrl)) {
      throw new Error(`Mobile touch controls redirected unexpectedly from ${routeUrl} to ${page.url()}`);
    }

    await page.close();
  } finally {
    await mobileContext.close();
  }
}

async function verifyTouchControlsHiddenDuringMobileOverlay(browser, baseUrl, game) {
  const portraitContext = await newTouchContext(browser, 430, 932);

  try {
    const { frame, page } = await verifyTarget(portraitContext, baseUrl, game, { waitForLaunch: false });

    await waitForGameStartup(page, frame, game);

    const mobileOverlay = page.locator(".game-route-mobile-overlay");
    const touchButtons = page.locator(".game-route-touch-click-buttons");
    const touchCursorPad = page.locator(".game-route-touch-cursor-pad");
    const touchJoystick = page.locator(".game-route-touch-joystick");

    await mobileOverlay.waitFor({ state: "visible", timeout: 15000 });

    if ((await touchButtons.count()) !== 0) {
      throw new Error(`Touch click buttons rendered while the mobile overlay was visible for ${game.target}.`);
    }

    if ((await touchCursorPad.count()) !== 0) {
      throw new Error(`Touch cursor pad rendered while the mobile overlay was visible for ${game.target}.`);
    }

    if ((await touchJoystick.count()) !== 0) {
      throw new Error(`Touch joystick rendered while the mobile overlay was visible for ${game.target}.`);
    }

    await page.close();
  } finally {
    await portraitContext.close();
  }
}

const browser = await chromium.launch({
  headless: true,
  executablePath,
});

const context = await browser.newContext(desktopContextOptions);

verifyPwaManifestOnDisk();

const rootPage = await context.newPage();
await rootPage.goto(url, { waitUntil: "domcontentloaded" });
await rootPage.waitForLoadState("networkidle");
await rootPage.waitForTimeout(1000);

if (normalizeUrl(rootPage.url()) !== normalizeUrl(url)) {
  throw new Error(`Root page redirected unexpectedly to ${rootPage.url()}`);
}

const library = readGameLibraryFromDisk();

if (!Array.isArray(library.games) || library.games.length === 0) {
  throw new Error("No games found in launcher metadata");
}

for (const game of library.games) {
  const matchingTrigger = rootPage
    .locator(`[data-game-target="${game.target}"][aria-haspopup="dialog"]`)
    .first();

  if ((await matchingTrigger.count()) === 0) {
    throw new Error(`Launcher trigger for ${game.target} was not rendered on the home page`);
  }
}

let screenshotPage = rootPage;
const featuredTrigger = rootPage
  .locator(`[data-game-target="${library.games[0].target}"][aria-haspopup="dialog"]`)
  .first();
const featuredDialogHref = await featuredTrigger.getAttribute("href");
if (!featuredDialogHref || !featuredDialogHref.startsWith("#")) {
  throw new Error(`Featured game trigger for ${library.games[0].target} did not point to a modal`);
}

const featuredDialog = rootPage.locator(featuredDialogHref);
await featuredTrigger.click();
await featuredDialog.waitFor({ state: "visible", timeout: 10000 });

if (normalizeUrl(rootPage.url()) !== normalizeUrl(url)) {
  throw new Error(`Root page navigated unexpectedly after opening game details: ${rootPage.url()}`);
}

const featuredLaunchHref = await featuredDialog
  .locator(".game-detail-actions .launch-button")
  .getAttribute("href");
if (featuredLaunchHref !== library.games[0].playHref) {
  throw new Error(
    `Modal launch button pointed to ${featuredLaunchHref} instead of ${library.games[0].playHref}`
  );
}

await featuredDialog.locator(".game-detail-close").click();
await featuredDialog.waitFor({ state: "hidden", timeout: 10000 });
await rootPage.close();

const saveSlotGame = library.games.find((game) => game.skipIntro?.strategy === "save-slot" && !game.skipIntro.checkpointOnly);

if (saveSlotGame) {
  const freshSkipIntroContext = await browser.newContext(desktopContextOptions);
  const freshSkipIntroRootPage = await freshSkipIntroContext.newPage();
  await freshSkipIntroRootPage.goto(url, { waitUntil: "domcontentloaded" });
  await freshSkipIntroRootPage.waitForLoadState("networkidle");
  await freshSkipIntroRootPage.close();
  const {
    frame: freshSkipIntroFrame,
    page: freshSkipIntroPage,
    routeUrl: freshSkipIntroRouteUrl,
  } = await verifyTarget(freshSkipIntroContext, url, saveSlotGame, { waitForLaunch: false });

  await waitForGameStartup(freshSkipIntroPage, freshSkipIntroFrame, saveSlotGame);
  await verifySkipIntroButton(
    freshSkipIntroPage,
    freshSkipIntroFrame,
    saveSlotGame,
    freshSkipIntroRouteUrl
  );

  await freshSkipIntroPage.close();
  await freshSkipIntroContext.close();
}

for (const game of library.games) {
  const { frame, page, routeUrl } = await verifyTarget(context, url, game, { waitForLaunch: false });

  await verifyCursorGrabHintHiddenDuringBoot(page, game);
  await waitForGameStartup(page, frame, game);
  await verifyTouchCursorPadHiddenOnDesktop(page, game);
  await verifyRouteFrameAutofocus(page);
  await verifyEscapeStaysInGame(page, frame, routeUrl);
  await verifySkipIntroButton(page, frame, game, routeUrl);
  await verifyGameMenuButton(page, routeUrl);
  await verifyQuitReturnsHome(page, frame, new URL(game.href, url).toString());

  if (screenshotPage && screenshotPage !== rootPage && screenshotPage !== page && !screenshotPage.isClosed()) {
    await screenshotPage.close();
  }

  screenshotPage = page;
}

const staleRecoveryContext = await browser.newContext(desktopContextOptions);
await seedStaleIni(staleRecoveryContext, url);
const { page: staleRecoveryPage } = await verifyTarget(
  staleRecoveryContext,
  url,
  library.games[library.games.length - 1]
);
await staleRecoveryPage.close();
await staleRecoveryContext.close();

const mobileGame = saveSlotGame || library.games.find((game) => game.skipIntro) || library.games[0];
await verifyMobileTouchClickToggle(browser, url, mobileGame);
await verifyTouchControlsHiddenDuringMobileOverlay(browser, url, mobileGame);

fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
await screenshotPage.screenshot({ path: screenshotPath, fullPage: true });

await browser.close();

console.log("Verified launcher routes and wrote screenshot to", screenshotPath);
