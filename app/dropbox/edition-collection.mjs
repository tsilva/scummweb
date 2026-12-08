import { exportBackup, identifySaveTimes, identifySet, readBackup } from "../save-backups/backups.mjs";
import { baseballRecordsPath, newestBaseballRecords } from "../save-backups/baseball-records.mjs";
import { DropboxError } from "./client.mjs";
import { saveProfileId } from "./protocol.mjs";
import { saveSetTime } from "./save-merge.mjs";

const format = "scummweb-edition";
const currentName = profile => `${profile}.zip`;
const recoveryName = (profile, hash) => `${profile}-${hash}.zip`;

const profileOf = (name) => name.slice(0, 64);

export async function createEditionCollection(transport, cache, { profile: scope, deferArchives = false } = {}) {
  const nodes = new Map(), damaged = new Map();
  let revisions = new Map(), namesByProfile = new Map();
  let latest, outsideScope = false;

  async function read(name, revision, title, live = false) {
    const blob = await transport.download(name, { revision, title, live });
    let decoded;
    try { decoded = await readBackup(blob, { withManifest: true }); }
    catch { throw new DropboxError("A Dropbox save ZIP failed verification.", "integrity"); }
    const [set] = decoded.sets;
    const profile = await saveProfileId(set);
    const { cloud } = decoded.manifest;
    const role = name === currentName(profile) ? "current" : "recovery";
    // Older writers sorted save paths using their browser's locale. They
    // still provide verified file checksums and a bound edition in the ZIP.
    const recoveryIdentity = role === "recovery" && cloud?.order === "manifest"
      ? recoveryName(profile, await identifySet(set, { manifestOrder: true })) : null;
    if (decoded.sets.length !== 1 || cloud?.format !== format || cloud.version !== 1 || cloud.role !== role
      || role === "recovery" && (recoveryIdentity ? name !== recoveryIdentity
        : name.slice(0, 65) !== `${profile}-` || !/^[a-f0-9]{64}\.zip$/.test(name.slice(65)))) {
      throw new DropboxError("A Dropbox save ZIP does not match its game edition.", "integrity");
    }
    const node = { id: name, revision, profile, hash: set.hash, times: await identifySaveTimes(set),
      savedAt: saveSetTime(set), fileCount: set.files.length, title: set.destination.title };
    latest = { node, set };
    transport.verified?.(name, set);
    return { node, set };
  }

  async function loadProfile(profile, { includeRecovery = true, title } = {}) {
    const names = profile ? namesByProfile.get(profile) ?? [] : revisions.keys();
    for (const name of names) {
      if (!includeRecovery && name !== currentName(profile)) continue;
      if (nodes.has(name) || damaged.has(name)) continue;
      const revision = revisions.get(name);
      try {
        let node = await cache?.load(name, revision);
        if (!node?.times) {
          ({ node } = await read(name, revision, title));
          await cache?.save(node);
        }
        nodes.set(name, node);
      } catch (error) {
        if (error.kind !== "integrity") throw error;
        damaged.set(name, revision);
      }
    }
  }

  async function refresh() {
    const listed = await transport.list();
    const names = scope ? listed.filter(name => profileOf(name) === scope) : listed;
    outsideScope = names.length !== listed.length;
    const next = new Map(names.map(name => [name, transport.revision(name)]));
    let changed = next.size !== revisions.size;
    for (const [name, revision] of revisions) {
      if (next.has(name) && next.get(name) === revision) continue;
      nodes.delete(name);
      damaged.delete(name);
      changed = true;
    }
    revisions = next;
    if (deferArchives) {
      namesByProfile = new Map();
      for (const name of names) {
        const profile = profileOf(name);
        if (!namesByProfile.has(profile)) namesByProfile.set(profile, []);
        namesByProfile.get(profile).push(name);
      }
    } else await loadProfile();
    if (!scope) cache?.retainListed?.(new Set(names));
    return changed;
  }

  await refresh();
  const current = profile => nodes.get(currentName(profile));
  function recoveries(profile) {
    const copies = new Map();
    for (const node of nodes.values()) {
      if (node.profile !== profile || node.id === currentName(profile)) continue;
      const previous = copies.get(node.hash);
      if (!previous || node.savedAt > previous.savedAt) copies.set(node.hash, node);
    }
    return [...copies.values()];
  }
  function head(profile) {
    const active = current(profile);
    const alternatives = recoveries(profile).map(node => node.hash).filter(hash => hash !== active?.hash);
    return { active: active?.hash ?? null, times: active?.times ?? null,
      tips: active ? [active.revision] : [], fileCount: active?.fileCount ?? 0,
      snapshots: [...(active ? [active.hash] : []), ...alternatives], alternatives };
  }
  function find(profile, hash) {
    const active = current(profile);
    const node = active?.hash === hash ? active : recoveries(profile).find(item => item.hash === hash);
    if (!node) throw new DropboxError("This Dropbox save copy is missing.", "integrity");
    return node;
  }
  async function get(node, force = false) {
    if (!force && latest?.node.id === node.id && latest.node.revision === node.revision) return latest.set;
    return (await read(node.id, node.revision, node.title, force)).set;
  }
  async function write(name, set, role, check, revision) {
    check();
    let blob;
    try {
      const files = role === "recovery" ? set.files.toSorted((a, b) => a.path.localeCompare(b.path)) : set.files;
      blob = await exportBackup([{ ...set, files }], { cloud: { format, version: 1, role,
        ...(role === "recovery" && { order: "manifest" }) } });
    }
    catch (error) { throw new DropboxError(error.message, "edition"); }
    check();
    const committed = await transport.upload(name, blob, { title: set.destination.title, revision });
    const { node } = await read(name, committed, set.destination.title);
    if (node.hash !== set.hash || node.times !== await identifySaveTimes(set)) {
      throw new DropboxError("Dropbox save readback changed. Your local copy is retained.", "integrity");
    }
    check();
    revisions.set(name, committed);
    nodes.set(name, node);
    await cache?.save(node);
    return true;
  }
  async function preserve(profile, set, check, force = false) {
    const name = recoveryName(profile, set.hash);
    if ((!force && current(profile)?.hash === set.hash) || recoveries(profile).some(node => node.hash === set.hash)) return false;
    if (damaged.has(name)) throw new DropboxError("A Dropbox recovery ZIP for this game could not be verified.", "integrity");
    return write(name, set, "recovery", check);
  }
  async function stage({ profile, local, alternatives = [], base, baseTimes, baseTips = [], explicitImport = false, check = () => {} }) {
    if (damaged.has(currentName(profile)) || !profile && damaged.size) {
      throw new DropboxError("This game’s Dropbox current save could not be verified.", "integrity");
    }
    const active = current(profile);
    const localTimes = local && await identifySaveTimes(local);
    const canReplace = !active || baseTips.includes(active.revision)
      || active.hash === base && (!baseTimes || active.times === baseTimes);
    const localChanged = local && (!active || local.hash !== (base ?? null) || baseTimes && localTimes !== baseTimes);
    const becomesCurrent = local && (local.hash !== active?.hash || localTimes !== active.times)
      && (localChanged || explicitImport || local.hash === active?.hash && baseTips.includes(active.revision) && !baseTimes)
      && (canReplace || explicitImport);
    let wrote = false;
    for (const set of alternatives) {
      if (becomesCurrent && local.hash === set.hash) continue;
      wrote = await preserve(profile, set, check) || wrote;
    }
    if (becomesCurrent) {
      if (explicitImport && active && active.hash !== local.hash) await preserve(profile, await get(active), check, true);
      return write(currentName(profile), local, "current", check, active?.revision);
    }
    if (!localChanged || local.hash === active?.hash) return wrote;
    // Divergent edits stay recoverable as a complete edition. Keep the known
    // remote current copy so two devices do not repeatedly publish over it.
    return await preserve(profile, local, check) || wrote;
  }
  function reconcile({ profile, local }) {
    const info = head(profile);
    const action = !info.active || info.active === local?.hash ? "same" : "download";
    return { action, head: info };
  }
  return {
    refresh, loadProfile, stage, reconcile, head,
    releaseProfile(profile) {
      if (latest?.node.profile === profile) latest = undefined;
      for (const name of namesByProfile.get(profile) ?? []) {
        nodes.delete(name);
        damaged.delete(name);
      }
    },
    profiles: () => deferArchives ? [...namesByProfile.keys()] : [...new Set([...nodes.keys()].map(profileOf))],
    hasDamagedArchives: () => damaged.size > 0,
    damagedArchives: (profile) => [...damaged.keys()].filter(name => !profile || profileOf(name) === profile)
      .map(name => ({ profile: profileOf(name), current: name.length === 68 })),
    currentDamaged: profile => damaged.has(currentName(profile)),
    hasOutsideScope: () => outsideScope,
    async *verifiedFallbacks(profile) {
      const node = current(profile) ?? recoveries(profile).filter(node => node.fileCount)
        .sort((a, b) => b.savedAt - a.savedAt)[0];
      if (node?.fileCount) yield await get(node);
    },
    backups(profile) {
      const hash = current(profile)?.hash;
      return recoveries(profile).filter(node => node.fileCount && node.hash !== hash)
        .sort((a, b) => b.savedAt - a.savedAt).map(({ hash, savedAt }) => ({ hash, savedAt }));
    },
    snapshot: (profile, hash) => get(find(profile, hash)),
    verifySnapshot: (profile, hash) => get(find(profile, hash), true),
    async recoverBaseballRecords(profile, local, check) {
      if (deferArchives) await loadProfile(profile);
      const active = current(profile);
      const set = active && await get(active);
      let intact = set ? newestBaseballRecords([set], local) : local;
      for (const node of recoveries(profile).sort((a, b) => b.savedAt - a.savedAt)) {
        if (intact && node.savedAt <= intact.modifiedAt) break;
        intact = newestBaseballRecords([await get(node)], intact);
      }
      if (!intact || !set) return intact;
      const existing = set.files.find(file => file.path === baseballRecordsPath);
      if (!existing || existing.data.byteLength) return intact;
      await preserve(profile, set, check, true);
      const repaired = { ...set, files: set.files.map(file => file === existing ? intact : file) };
      repaired.hash = await identifySet(repaired);
      await write(currentName(profile), repaired, "current", check, active.revision);
      return intact;
    },
    async publish({ refreshUnchanged = true, ...input }) {
      const wrote = await stage(input);
      if (!deferArchives && (wrote || refreshUnchanged)) await refresh();
      return reconcile(input);
    },
  };
}
