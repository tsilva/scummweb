const christmasCardName = /^(?:sierra[\s._-]+)?(?:xmas[\s._-]*card|(?:christmas|xmas)(?:[\s._-]*card)?[\s._-]*(?:1986|1988|1990|1992)|(?:the[\s._-]+)?seasoned[\s._-]+professional)(?=$|[\s._(-])/i;

// Match both core files in the same folder so renamed or repacked copies are
// recognized without treating shared AGI and SCI filenames as evidence.
const christmasCardData = [
  [["logdir", 372, 3889777941], ["vol.0", 179887, 2654463609]],
  [["resource.map", 426, 760234491], ["resource.001", 129739, 2244372950]],
  [["resource.map", 600, 3274741109], ["resource.001", 272629, 2244616784]],
  [["resource.map", 318, 1973929855], ["resource.000", 203396, 128637253]],
];

export function isExcludedGameArchive(name, archiveFiles) {
  if (name && christmasCardName.test(name.replace(/\.(zip|iso)$/i, "").trim())) return true;
  if (!archiveFiles?.length) return false;

  const files = new Map(archiveFiles.map(([path, size, crc]) => [path.replaceAll("\\", "/").toLowerCase(), [size, crc]]));
  for (const [path, [size, crc]] of files) {
    const offset = path.lastIndexOf("/") + 1;
    const filename = path.slice(offset);
    for (const [[index, indexSize, indexCrc], [volume, volumeSize, volumeCrc]] of christmasCardData) {
      if (filename !== index || size !== indexSize || crc !== indexCrc) continue;
      const sibling = files.get(path.slice(0, offset) + volume);
      if (sibling?.[0] === volumeSize && sibling[1] === volumeCrc) return true;
    }
  }
  return false;
}
