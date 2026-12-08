# Dropbox save syncing

ScummWEB can optionally keep saves and Recently Played activity in the player's
Dropbox app folder. ScummVM supplies the native save storage API, uploads,
pagination and access-token renewal. The website uses that same authorized
session for concurrent snapshot downloads. No ScummVM launcher or cloud wizard
appears. Personal game archives keep their existing library and import flows.

## Configure the application

1. Register a scoped Dropbox API application with **App folder** access.
2. Enable `account_info.read`, `files.metadata.read`, `files.content.read`, and
   `files.content.write`. Do not request Full Dropbox access or sharing scopes.
3. Ensure **Allow public clients** is enabled for PKCE authorization.
4. Register the exact callback URL for every supported site origin:
   `https://YOUR_SITE/dropbox-callback.html`.
5. Set `NEXT_PUBLIC_DROPBOX_APP_KEY` to the public application key before
   building the website. No application secret belongs in the browser or build.
6. Enable additional users in the Dropbox Developer Console. Dropbox normally
   starts reviewing production applications at 50 linked accounts. From that
   point, new connections can be frozen if approval takes more than two weeks.
   See the [Dropbox production approval guide](https://docs.dropboxapi.com/dropbox-api/docs/developer-resources/developer-guide#production-approval).

The callback is the tracked static page `public/dropbox-callback.html`. Verify
that it returns HTTP 200 at each registered origin. `pnpm dev` and `pnpm start`
use `http://localhost:47831`; register
`http://localhost:47831/dropbox-callback.html` once for local testing. Production
also needs `https://scummweb.tsilva.eu/dropbox-callback.html`. Explicit port
overrides require a matching callback; there is no automatic fallback when the
default port is occupied.

Without the public key, Settings shows a disabled **Connect** button and explains
that Dropbox sync is unavailable.
Authentication uses a popup, PKCE S256, offline access, a checked state value,
and an exact-origin/source callback. The static callback contains no analytics
and removes its authorization query immediately. Denying access leaves saves
intact. The initial code exchange runs in the host. ScummVM renews the session directly with Dropbox. ScummWEB uses that scoped
session for archive operations that need Dropbox file revisions.

Native cloud configuration, including refresh credentials, is retained in the
site's IndexedDB. It is separate from game configuration, portable save backups,
application URLs, analytics and logs. This allows reconnection after a browser
restart without repeated sign-in. Disconnect removes local cloud credentials;
it retains browser saves, pending uploads and Dropbox archives. If ScummWEB
has moved older saves to Dropbox, Settings offers a chance to back them up
before disconnecting. Clearing site
data also removes authorization; reconnecting the same Dropbox account restores
verified cloud saves. Browser-side credentials are accessible to scripts on the
same origin, so the usual application XSS protections remain essential.

## Player experience

Choose **Settings → Saved games → Dropbox sync → Connect**. Active browser saves and
local recovery sets sync automatically. **Export saves** and **Import saves**
are available under **Transfer saves** with or without Dropbox.
A spinner appears while the Settings interface loads and during save transfers.
Once the interface is visible, you can open either section while ScummWEB reads
local saves. The transfer buttons stay disabled during that read.
The label below **Exporting…** shows the current game and measured progress when
available. The overall bar counts processed editions for Dropbox exports and
bytes written for device exports. It shows an approximate time remaining once
enough work has completed. The device ZIP downloads automatically when ready.
Use **Download ZIP** if the download does not start. Export messages appear below
the transfer buttons.
To play from a recovery copy, open the matching game edition and go to
**Load Game → Backed-up saves**. For an older routine revision, use
**Version history** on the edition ZIP in Dropbox. Select a dated Dropbox backup to download its
slots, then select a slot to load it directly. Local backups show slots directly. ScummWEB
opens the backup and its companion files in temporary storage. Your active
save files stay intact. Use **Save Game** to keep playing from that point
in a normal save slot. The backup list appears in games that support
loading through the ScummWEB menu.
The status is read-only. Routine metadata checks keep **Saves up to date** and
its checkmark visible after verification. Before verification, the status shows
**Syncing saves…** or **Connected**. A completed new save shows
**Preparing saves…** while being queued. Actual backup uploads, downloads and
local restoration show **Syncing saves…**, with an inline activity line such as
**42% · Beneath a Steel Sky · Downloading**. The percentage measures bytes for the
current backup, rather than elapsed time or the entire account. An incoming backup
advances as its bytes are received. Publication counts the uploaded bytes and the
required equal-sized verification readback, so upload occupies the first half and
**Verifying** occupies the second half. The upload advances to verification
when Dropbox confirms the new revision.

The game name comes from the save set. A previously unseen remote backup briefly
shows **Identifying game…** until its contents and identity have been verified.
Missing or inconsistent byte totals show the activity without a fabricated percentage.
**100%** reports transferred bytes; verification and local restoration still finish
before the connected checkmark appears. A retry measures its current transfer
again; it never treats a previous partial percentage as a durable acknowledgement.
Connecting also shows its progress.
Only the current activity is shown; an old notice does not remain under
an active sync spinner. A compact **Disconnect**
button sits beside it and can cancel an ongoing sync.

Completed player saves are captured with companion files and queued in
IndexedDB before network publication. Active saves are also stored in IndexedDB,
including when Dropbox is disabled. On the first visit, ScummWEB automatically
moves legacy browser saves and their metadata after committing a recoverable
copy. A failed migration leaves the original storage intact. Legacy files whose
bytes are missing or truncated stay out of the active collection, and the
migration archive retains their original records. Pending native writes and isolated agent
runs are excluded. Files remaining in the game's save folder are retained even
when absent from the native save list or named like a skip-intro checkpoint.
The shell removes exact copies of bundled checkpoints during legacy cleanup.
An explicitly imported or restored save remains available to Continue, even
when its bytes match a bundled checkpoint.
For Backyard Baseball, Dropbox sync automatically recovers an interrupted
write that left an empty `baseball-records.bbl`. ScummWEB keeps the empty
file in the recovery export and uses the newest intact copy from that game
edition's backups when available. If no copy exists, the remaining saves
still sync.
**Continue** uses the newest intact manual save or autosave. Local or known
Dropbox progress makes **Continue** available while Dropbox checks revisions
in the background. When the player selects **Continue**, the loading screen
shows **Syncing saves…** while ScummWEB restores the selected edition if needed.
Background sync yields to the selected edition's check across ScummWEB tabs
and resumes automatically. On the slideshow, sync
starts with the selected edition, then checks the other editions of that game
in version-picker order. It continues with the next game in the slideshow and
wraps around to the first slide. Background checks
discover cloud progress and keep the **Continue** action available for games
whose saves are in Dropbox. The slideshow checks metadata without restoring
working saves. Other editions stay in Dropbox until played.
ScummWEB downloads and verifies unseen archives one at a time. Subsequent
checks reuse verified metadata for unchanged Dropbox revisions. Changed editions
share a folder refresh. Sync also runs after saves change, when returning to
the app, when connectivity returns, and periodically while the page is visible.
During play, the active game's completed local saves get priority for upload.
Other editions can upload in the background. Incoming progress for a running
edition is available on its next launch. The transfer row keeps the last named
game visible until the next game is identified. During transfers, the sync bar
shows progress across the current pass. Routine metadata checks keep their quiet
status.

When the browser goes offline, Settings shows **Offline · New saves stay on this device**
and sync resumes automatically on reconnect. **Reconnect Dropbox** is available
when Dropbox requires sign-in again. For other save sync failures, Settings
shows **Saves waiting to sync** with details. Unsynced saves stay on the device.
If Dropbox runs out of space, Settings explains that your saves are still on
this device. Free up Dropbox storage to resume syncing. **Export saves** can
still include readable Dropbox saves while uploads are paused.
Restores reuse unchanged save files. If one game's cloud copy exceeds the
available browser space, its restore is deferred and other games can still sync.
ScummWEB keeps downloads and working saves for the three most recently played
editions on each device. With Dropbox connected, it removes an older working
copy only after verifying the current Dropbox archive against the complete
local copy. A running game, an interrupted save, and progress waiting to sync
keep their local files. Without Dropbox, all saves stay on the device. An
edition with saves only in Dropbox needs a connection the next time it opens.
A missing
or damaged current ZIP can prevent a cloud-only edition from opening and is
reported in Settings. A verified recovery can open when current is damaged, with
a warning that an older copy is in use. A closed browser retries durable work
when it reopens. Clearing site data removes local progress, including unsynced
saves. Deleting a Dropbox ZIP while its browser copy is still connected can
cause the browser to upload that copy again.

**Export saves** includes current device and Dropbox saves when Dropbox export
is available. Otherwise, it exports directly from this device. Both include
completed saves waiting to sync.
If the browser has newer unsynced data,
that progress stays current and a different current Dropbox copy goes in a
recovery folder. Older recoveries remain available under **Backed-up saves** in
the game, and Dropbox keeps its own revision history.

The Dropbox export writes to the selected file as it verifies each game. It
requires a browser with a save file picker, such as Chrome, and room on the
destination drive. Brave disables the save file picker by default. The ZIP
is committed when the export finishes. Closing the tab or losing the connection
before completion stops the export. A Dropbox archive that fails verification
also stops the export. Device-only downloads are available without
the file picker and carry a `partial` filename when a requested copy is missing.

ScummWEB automatically clears cached game downloads as storage runs low and
downloads those files again when needed. If the device is out of disk space,
free up space on the device and retry.

### Transfer saves to and from desktop ScummVM

Use **Settings → Saved games → Import saves** to select ordinary ScummVM save
files, an exported ZIP, or one or more Dropbox edition ZIPs. Keep original filenames and include companion
files, such as `SKY-VM.SAV` with Beneath a Steel Sky slots. Recognizable catalog
filenames are matched automatically. If a game cannot be identified safely,
choose the matching library game; the selected files remain available for that
choice. Use compatible game editions and ScummVM versions. Filename recognition
cannot guarantee that an engine can load a particular save format.

Import shows overall progress while reading the chosen files. It compares save
contents with the browser and, when connected, verified Dropbox copies for the
same game edition. If every copy already matches, Settings shows **No changes**
without writing any saves. Otherwise, the review shows the copies that would be
imported or kept as backups. The review reports when Dropbox saves could not be
fully checked. An older recovery copy chosen as current still goes through review.

Confirmation checks the browser save tree again because active files may have
changed. Compatible separate slots are combined, and incoming overlapping slots
take precedence.
A changed companion/index selects the complete incoming copy. Previous progress is available under
**Load Game → Backed-up saves**. Additional copies for the same game are retained for
recovery. Confirmation refreshes current saves under the exclusive save lock and
merges the original incoming files again, so background synchronization during
review preserves newly completed compatible slots. A confirmed import supersedes
earlier queued progress for that edition and keeps distinct earlier copies for
recovery. Games absent from an exported collection remain unchanged.

**Export saves** downloads a ZIP of ScummVM save files with original
filenames and unchanged bytes. Each game edition has its own folder, with
`current` and separate `recovery-…` copies so matching filenames never overwrite
each other. Extract the chosen native save files and companions into desktop
ScummVM's save folder. To transfer a rotating ScummWEB autosave to desktop,
continue from it in ScummWEB and make a manual save before exporting.
Edition identities in folder names preserve matching across browsers. Device-only
exports and ScummWEB imports support up to 512 MiB per transfer. The streamed
Dropbox export can exceed 512 MiB. Extract the games you need from larger ZIPs
to transfer them back to ScummWEB in smaller batches. Individual files are
limited to 64 MiB.

ScummWEB manages **Apps → ScummWEB → saves-v2** for save syncing. Use **Import
saves** to transfer desktop saves.
Desktop ScummVM does not automatically sync with ScummWEB.

### Recently Played across devices

ScummWEB records playtime, last-played dates and verified story progress in the
browser's IndexedDB, including when Dropbox is disabled. Existing records are
copied from browser local storage on first use, using the existing browser
identity so previously synced playtime is counted once.

With the same Dropbox account connected on each device, ScummWEB also
syncs recorded playtime, last-played dates and verified story progress. Existing
browser records contribute on the next sync. Older cards with no time or date
recorded cannot supply those values. Activity can make a game appear in Recently
Played on a device that has the matching copy but has never opened it.

Playtime sums each browser's recorded contribution. Last played uses the newest
recorded date. The story bar uses the highest verified percentage for the same
edition and map revision. Flight of the Amazon Queen can still show progress
from its selected Continue save. Imported archives sync activity when they have
a matching fingerprint. Game files and library imports are set up on each device.

Activity lives in `play-activity-v1.json` in the Dropbox app folder using the same
authorization as saves. Separate browser counters and Dropbox revision checks
keep retries and overlapping uploads from double counting play. A failed activity
sync retries in the background and does not hold up save sync or game launches.
Native save exports continue to contain only save files.

### Dropbox revisions and recovery

ScummWEB keeps one current ZIP per game edition in `saves-v2`. The ZIP keeps
original file names under `current/` and a manifest identifies the game and
validates file checksums. Imported editions with matching fingerprints share
one file across browsers. Each edition ZIP is limited to 64 MiB, including its
manifest. Deleting a game's last slot records an empty current archive.

Routine saves update the same file using the last verified Dropbox revision.
A competing revision causes a retry. If both copies changed, ScummWEB keeps the
Dropbox current copy and uploads the complete local copy for recovery. Open
**Load Game → Backed-up saves** to load it. Files belonging to one edition
are published together, including companion files and rotating autosaves.
Dropbox's own version history retains earlier routine revisions according to
its retention window.

The first sync seeds the new folder from active IndexedDB saves, local recovery
copies and pending uploads. Existing Dropbox authorization can be reused. The
old `saves` folder remains available for manual recovery. If a game only exists
in that folder, download its old ZIP and use **Import saves** to bring it back.

A running game's files stay in place until the next launch. An unfinished write
defers sync for that edition and stays out of current exports. ScummWEB verifies
the uploaded ZIP before acknowledging the IndexedDB outbox. A damaged or oversized
edition can wait for attention while other editions sync. A browser's saves are
bound to its first connected Dropbox account.

A hidden `cloud.html` service refreshes the scoped Dropbox session using
ScummVM's cloud API. Save transfers reuse a current session without starting the
service and use the Dropbox API's revision checks. Import,
export and activation briefly retry a busy save lock so short sync operations
can finish. Close running games before transferring saves.

Stalled sync passes have a three-minute inactivity deadline in addition to
per-request deadlines. Cancellation removes the native service, releases the
cloud coordination lock, and fences late work from restoring or acknowledging
saves. Returning to a visible tab, reconnecting the network or the periodic
retry starts a fresh pass without reloading. Pending catalog requests are bounded
and evicted after cancellation. A launch can redirect a background pass in its
own tab to the selected edition. An existing sync in another tab retains the
coordination lock within the same deadline. Disconnect cancels a pending pass.

## Verification

```sh
node --test test/dropbox-activity.test.mjs test/dropbox-sync.test.mjs test/dropbox-merge.test.mjs test/dropbox-runtime.test.mjs test/dropbox-ui.test.mjs test/scummvm-transfer.test.mjs \
  test/save-backups.test.mjs test/game-route-frame.test.mjs
```

Tests cover faults around remote commits, lost replies, coordinator restarts,
independent browser-storage flushes, revision conflicts, account boundaries,
live-player locks, checksum validation, library ZIP round trips above 64 MiB,
native desktop files, legacy archive reads and activity convergence after a
lost upload response.
Native changes require a full runtime rebuild
with `--enable-cloud` through the maintained build script.

For the low-storage browser test, run this command and open its printed
loopback URL in Brave. The test exits when the page reports its result.

```sh
SCUMMWEB_RUN_BROWSER_INTEGRATION=1 node --test scripts/test/dropbox-storage-pressure.integration.test.mjs
```

The page uses real IndexedDB and Web Locks with a fixture provider and storage
estimate. It checks that pending saves and a running edition survive storage
pressure, recent copies stay local after verified eviction, cloud-only saves
export and restore on demand, and a 66 MiB library round-trips through IndexedDB.

Before rollout, verify real Dropbox authorization, renewal and two-device
save/restore with a configured application on supported desktop, mobile,
installed-app and TV browsers. Synthetic provider tests do not establish
production OAuth approval, CORS behavior or real-account compatibility.
