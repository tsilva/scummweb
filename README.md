<p align="center">
  <img src="logo.png" alt="ScummWEB" width="240" />
  <br />
  <!-- repo-tagline:start -->
  <strong>🕹️ Play classic adventures in your browser 🖱️</strong>
  <!-- repo-tagline:end -->
</p>

<p align="center">
  <a href="https://github.com/tsilva/scummweb/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://github.com/tsilva/scummweb/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main" /></a>
  <a href="https://github.com/tsilva/scummweb/actions/workflows/production-delivery.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/tsilva/scummweb/production-delivery.yml?branch=main&amp;label=Deploy" alt="Deploy workflow status on main" /></a>
  <a href="scummvm-shell/source-info.json"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Ftsilva%2Fscummweb%2Fmain%2Fscummvm-shell%2Fsource-info.json&amp;query=%24.scummvm.version&amp;label=ScummVM&amp;color=2e7d32" alt="Bundled ScummVM version" /></a>
  <a href=".github/workflows/ci.yml"><img src="https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&amp;logoColor=white" alt="Tested with Node.js 22" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-0BSD-blue" alt="License: 0BSD (original ScummWEB code)" /></a>
</p>

ScummWEB is an independent browser player powered by [ScummVM](https://www.scummvm.org/). Play freeware and demos or import compatible adventures from your collection.

## Play online

[Start Beneath a Steel Sky](https://scummweb.tsilva.eu/beneath-a-steel-sky/play). Wait for the opening scene and select **Start audio** if prompted. Phones and tablets support touch controls.

[Browse the library](https://scummweb.tsilva.eu) for more games and demos, including [Full Throttle](https://scummweb.tsilva.eu/full-throttle-demo), [Pajama Sam](https://scummweb.tsilva.eu/pajama-sam-no-need-to-hide-when-it-s-dark-outside-demo) and [Spy Fox](https://scummweb.tsilva.eu/spy-fox-in-dry-cereal-demo).

Saves stay in your browser. Before clearing site data or changing devices, [export your saves](docs/maintaining-scummweb.md#backing-up-and-transferring-saved-progress) through **Settings → Saved games**.

## Add your games

Choose **Add a game** or drop a ZIP onto the page. Put one game in each ZIP, with its files at the root or in one folder. Imported game files stay on your device. Check [import limits](docs/maintaining-scummweb.md#playing-and-importing-games) and [edition compatibility](https://scummweb.tsilva.eu/compatibility).

## Run locally

See [local setup](docs/maintaining-scummweb.md#development-commands), [game testing](docs/game-testing.md), [story progress](docs/game-progress.md) and [production delivery](docs/production-delivery.md).

## License

- Original ScummWEB code uses the [Zero-Clause BSD license](LICENSE).
- The bundled engine and patches use the [ScummVM GPL license](scummvm-shell/doc/COPYING).
  See the [live source offer](https://scummweb.tsilva.eu/doc/scummvm-source.html)
  for the matching build-source ZIP and [third-party notices](scummvm-shell/doc/).
- Games and artwork have their own terms. See the
  game-specific notices in the [catalog](https://scummweb.tsilva.eu#library).
