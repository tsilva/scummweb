export function applyGameDefaults(iniText, { useMasterVolume = false } = {}) {
  // Keep explicit choices for original screens and menus.
  const defaults = { originalsaveload: "true", original_gui: "true", original_menus: "true" };
  const newline = iniText.includes("\r\n") ? "\r\n" : "\n";
  const sections = iniText.split(/^(?=\[)/m);
  const format = ([key, value]) => `${key}=${value}${newline}`;
  if (useMasterVolume) {
    const audio = { music_volume: "255", sfx_volume: "255", mute: "false", music_mute: "false", sfx_mute: "false" };
    // Per-game options override [scummvm], so fix existing overrides as well.
    for (const [index, section] of sections.entries()) {
      // Drascula's CD soundtrack can drown out the separately mixed dialogue.
      const isDrascula = section.startsWith("[") && /^[ \t]*engineid[ \t]*=[ \t]*drascula[ \t]*\r?$/im.test(section);
      const levels = isDrascula ? { ...audio, music_volume: "95" } : audio;
      const updated = section.replace(/^[ \t]*(music_volume|sfx_volume|mute|music_mute|sfx_mute|music_driver)[ \t]*=([^\r\n]*)/gim,
        (line, key, value) => {
          const option = key.toLowerCase();
          if (option === "music_driver") return value.trim().toLowerCase() === "null" ? "music_driver=auto" : line;
          return `${option}=${levels[option]}`;
        });
      sections[index] = isDrascula ? addMissingOptions(updated, { music_volume: levels.music_volume }) : updated;
    }
    Object.assign(defaults, audio);
  }

  const index = sections.findIndex((section) => section.split(/\r?\n/, 1)[0].trim() === "[scummvm]");
  if (index < 0) {
    return `[scummvm]${newline}${Object.entries(defaults).map(format).join("")}${newline}${sections.join("")}`;
  }

  sections[index] = addMissingOptions(sections[index], defaults);
  return sections.join("");

  function addMissingOptions(section, options) {
    const missing = Object.entries(options).filter(([key]) => !new RegExp(`^[ \t]*${key}[ \t]*=`, "mi").test(section));
    if (!missing.length) return section;
    const headerEnd = section.indexOf("\n") + 1 || section.length;
    return section.slice(0, headerEnd)
      + (section[headerEnd - 1] === "\n" ? "" : newline)
      + missing.map(format).join("")
      + section.slice(headerEnd);
  }
}
