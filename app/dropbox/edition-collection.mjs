import { exportBackup, identifySet, readBackup } from "../save-backups/backups.mjs";
import { baseballRecordsPath, newestBaseballRecords } from "../save-backups/baseball-records.mjs";
import { DropboxError } from "./client.mjs";
import { saveProfileId } from "./protocol.mjs";
import { saveSetTime } from "./save-merge.mjs";

const format = "scummweb-edition";
const currentName = profile => `${profile}.zip`;
const recoveryName = (profile, hash) => `${profile}-${hash}.zip`;

export async function createEditionCollection(transport, cache) {
  let nodes = new Map(), damaged = new Map();
  let latest;

  async function read(name, revision, title, live = false) {
    const blob = await transport.download(name, { revision, title, live });
    let decoded;
    try { decoded = await readBackup(blob, { withManifest: true }); }
    catch { throw new DropboxError("A Dropbox save ZIP failed verification.", "integrity"); }
    const [set] = decoded.sets;
    const profile = await saveProfileId(set);
    const { cloud } = decoded.manifest;
    const role = name === currentName(profile) ? "current" : "recovery";
    if (decoded.sets.length !== 1 || cloud?.format !== format || cloud.version !== 1 || cloud.role !== role
      || name !== (role === "current" ? currentName(profile) : recoveryName(profile, set.hash))) {
      throw new DropboxError("A Dropbox save ZIP does not match its game edition.", "integrity");
    }
    const node = { id: name, revision, profile, hash: set.hash, savedAt: saveSetTime(set), fileCount: set.files.length, title: set.destination.title };
    latest = { node, set };
    transport.verified?.(name, set);
    return { node, set };
  }

  async function refresh() {
    const names = await transport.list();
    const next = new Map(), invalid = new Map();
    let changed = names.length !== nodes.size + damaged.size;
    for (const name of names) {
      const revision = transport.revision(name);
      if (damaged.get(name) === revision && damaged.has(name)) { invalid.set(name, revision); continue; }
      const previous = nodes.get(name);
      if (previous?.revision !== revision) changed = true;
      try {
        let node = previous?.revision === revision ? previous : await cache?.load(name, revision);
        if (!node) {
          ({ node } = await read(name, revision));
          await cache?.save(node);
        }
        next.set(name, node);
      } catch (error) {
        if (error.kind !== "integrity") throw error;
        invalid.set(name, revision);
      }
    }
    nodes = next;
    damaged = invalid;
    cache?.retainListed?.(new Set(nodes.keys()));
    return changed;
  }

  await refresh();
  const current = profile => nodes.get(currentName(profile));
  const recoveries = profile => [...nodes.values()].filter(node => node.profile === profile && node.id !== currentName(profile));
  function head(profile) {
    const active = current(profile);
    const alternatives = recoveries(profile).map(node => node.hash).filter(hash => hash !== active?.hash);
    return { active: active?.hash ?? null, tips: active ? [active.revision] : [], fileCount: active?.fileCount ?? 0,
      snapshots: [...(active ? [active.hash] : []), ...alternatives], alternatives };
  }
  function find(profile, hash) {
    const active = current(profile);
    const node = active?.hash === hash ? active : nodes.get(recoveryName(profile, hash));
    if (!node) throw new DropboxError("This Dropbox save copy is missing.", "integrity");
    return node;
  }
  async function get(node, force = false) {
    if (!force && latest?.node.id === node.id && latest.node.revision === node.revision) return latest.set;
    return (await read(node.id, node.revision, node.title, force)).set;
  }
  async function write(name, set, role, check, revision) {
    check();
    const blob = await exportBackup([set], { cloud: { format, version: 1, role } });
    check();
    const committed = await transport.upload(name, blob, { title: set.destination.title, revision });
    const { node } = await read(name, committed, set.destination.title);
    if (node.hash !== set.hash) throw new DropboxError("Dropbox save readback changed. Your local copy is retained.", "integrity");
    check();
    nodes.set(name, node);
    await cache?.save(node);
    return true;
  }
  async function preserve(profile, set, check, force = false) {
    const name = recoveryName(profile, set.hash);
    if ((!force && current(profile)?.hash === set.hash) || nodes.has(name)) return false;
    return write(name, set, "recovery", check);
  }
  async function stage({ profile, local, alternatives = [], base, baseTips = [], check = () => {} }) {
    if (damaged.size) throw new DropboxError("Dropbox save contents could not be verified.", "integrity");
    const active = current(profile);
    let wrote = false;
    for (const set of alternatives) wrote = await preserve(profile, set, check) || wrote;
    if (!local || local.hash === active?.hash || local.hash === base) return wrote;
    if (!active || active.hash === base || baseTips.includes(active.revision)) {
      return write(currentName(profile), local, "current", check, active?.revision);
    }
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
    refresh, stage, reconcile, head,
    profiles: () => [...new Set([...nodes.values()].map(({ profile }) => profile))],
    hasDamagedArchives: () => damaged.size > 0,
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
      if (await stage(input) || refreshUnchanged) await refresh();
      return reconcile(input);
    },
  };
}
