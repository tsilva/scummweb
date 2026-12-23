// Versioned, scene-independent bindings. Each alias is a physical key, never
// a script, a target, or a lookup against the current room.
const arrows = { forward: 'ArrowUp', back: 'ArrowDown', turn_left: 'ArrowLeft', turn_right: 'ArrowRight' };
const grim = { ...arrows, run: 'Shift', examine: 'e', use: 'Enter', pickup: 'p', inventory: 'i', confirm: 'Enter' };
const hugo = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  up_left: 'Numpad7', up_right: 'Numpad9', down_left: 'Numpad1', down_right: 'Numpad3', submit: 'Enter' };
const parser = { submit: 'Enter', erase: 'Backspace' };
const bindings = {
  'grim-demo': grim,
  'monkey4-demo': { ...grim, use: 'u', pickup: 'NumpadAdd', inventory: 'Insert', previous: 'PageUp', next: 'PageDown' },
  'lol-demo': { ...arrows, turn_left: 'Home', turn_right: 'PageUp', sidestep_left: 'ArrowLeft', sidestep_right: 'ArrowRight' },
  'castlemaster-demo': { ...arrows, turn_left: 'z', turn_right: 'x', throw: '0', look_up: 'p', look_down: 'l',
    face_forward: 'f', walk: 'w', run: 'r', crawl: 'c', info: 'i' },
  'pegasus-demo': { forward: 'ArrowUp', turn_left: 'ArrowLeft', turn_right: 'ArrowRight',
    select: 'Space', inventory: 'Backquote', biochip: 'Backspace', info: 'i' },
  'hugo1-demo': hugo, 'hugo2-demo': hugo, 'hugo3-demo': hugo,
  zork1: parser, zork2: parser, zork3: parser, hires1: parser
};

// The verb coin, top menu, inventory and contextual actions all use
// press-inspect-slide-release, but the native button differs by edition.
const menus = new Map([
  ['ft-demo', 'left'], ['comi-demo', 'left'], ['lure', 'left'],
  ['touche-demo', 'right'], ['tony-demo', 'right'], ['nippon-amiga', 'right']
]);

export function inputProfile(target) {
  const menu = menus.has(target);
  const aliases = bindings[target] ?? {};
  const warmup = { 'gk1-demo': 8000, 'rtz-demo': 6000, 'dw-demo': 6000, 'sword1-demo': 6000 }[target] ?? 3000;
  // This demo parks on a black splash indefinitely until dismissed.
  const startup = target === 'sword1-demo' ? [{ type: 'key', keys: ['Escape'] }, { type: 'wait', ms: 1000 }] : [];
  return { version: 2, target, menu, menuButton: menus.get(target), aliases, controls: Object.keys(aliases),
    warmup, startup, lead: target === 'tony-demo' ? 180 : 32,
    press: ['bbvs-loogie-demo', 'tony-demo'].includes(target) ? 180 : 80, hover: 180, settle: 100,
    dragStart: menu ? 550 : 120, cadence: 24 };
}

// SDL scancodes, including the keypad (distinct from the top digit row).
const names = new Map();
function range(start, list) { list.forEach((key, i) => names.set(key, start + i)); }
range(4, [...'abcdefghijklmnopqrstuvwxyz1234567890']);
range(40, ['Enter','Escape','Backspace','Tab','Space','Minus','Equal','BracketLeft','BracketRight','Backslash']);
range(51, ['Semicolon','Quote','Backquote','Comma','Period','Slash','CapsLock']);
range(58, Array.from({ length: 12 }, (_, i) => 'F' + (i + 1)));
range(70, ['PrintScreen','ScrollLock','Pause','Insert','Home','PageUp','Delete','End','PageDown',
  'ArrowRight','ArrowLeft','ArrowDown','ArrowUp','NumLock','NumpadDivide','NumpadMultiply','NumpadSubtract',
  'NumpadAdd','NumpadEnter', ...Array.from('1234567890', d => 'Numpad' + d), 'NumpadDecimal']);
range(224, ['Control','Shift','Alt']);
const plain = "1234567890-=[]\\;'` ,./";
const shifted = "!@#$%^&*()_+{}|:\"~ <>?";
const punctuation = [30,31,32,33,34,35,36,37,38,39,45,46,47,48,49,51,52,53,44,54,55,56];

// SDL's synthetic keys have no OS text-input event. Keep the physical
// keycode and flags but supply the shifted ASCII value to the game and trace.
export function shiftedAscii(packet) {
  if (packet[0] !== 1 || !(packet[3] & 4)) return false;
  const i = plain.indexOf(String.fromCharCode(packet[2]));
  if (i < 0 || shifted[i] === plain[i]) return false;
  packet[2] = shifted.charCodeAt(i);
  return true;
}

// SDL reads the current modifier state when the game drains the queue. A
// complete chord can already have been released by then. Recover Shift in
// the same order as the key events delivered to this one engine instance.
export function orderedKeyboard() {
  let held = 0;
  return packet => {
    const type = packet[0];
    if (type !== 1 && type !== 2) return false;
    const key = packet[1];
    // ScummVM KEYCODE_LSHIFT, KEYCODE_RSHIFT and KBD_SHIFT.
    const side = key === 304 ? 1 : key === 303 ? 2 : 0;
    if (side) held = type === 1 ? held | side : held & ~side;
    const flags = packet[3];
    packet[3] = held ? flags | 4 : flags & ~4;
    // A changed flag alone also requires replacing the native event.
    return shiftedAscii(packet) || flags !== packet[3];
  };
}

export const validScanCode = code => Number.isInteger(code) &&
  ((code >= 4 && code <= 99) || (code >= 224 && code <= 226));

function letter(key) {
  if (key === '\n') return [40];
  if (key === '\t') return [43];
  if (/^[A-Z]$/.test(key)) return [225, names.get(key.toLowerCase())];
  if (names.has(key)) return [names.get(key)];
  if (plain.includes(key)) return [punctuation[plain.indexOf(key)]];
  if (shifted.includes(key)) return [225, punctuation[shifted.indexOf(key)]];
  throw Error('Unsupported character');
}

function chord(keys, profile) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 8) throw Error('Expected 1–8 keys');
  const codes = keys.flatMap(key => {
    if (typeof key !== 'string' || !key) throw Error('Invalid key');
    if (key.startsWith('@') && key.length > 1) {
      const name = key.slice(1);
      if (!Object.hasOwn(profile.aliases, name)) throw Error('Unknown control alias');
      key = profile.aliases[name];
    }
    if (key.length === 1) return letter(key.toLowerCase());
    if (!names.has(key)) throw Error('Unknown key');
    return [names.get(key)];
  });
  if (new Set(codes).size !== codes.length) throw Error('Duplicate key in chord');
  return codes.sort((a, b) => Number(b >= 224) - Number(a >= 224));
}

const button = { left: 1, middle: 2, right: 3 };
const inside = (v, n) => Number.isInteger(v) && v >= 0 && v < n;
function plan(action, profile, size) {
  const { type, x, y, mode, from_x: sx, from_y: sy } = action;
  const queue = [];
  let ms = 0;
  const send = (...input) => queue.push({ ms, input });
  const move = (x, y) => {
    if (!inside(x, size.width) || !inside(y, size.height)) throw Error('Outside screenshot');
    send('move', x, y);
  };
  const press = (codes, duration, gap) => {
    for (const code of codes) send('key', code, 1);
    ms += duration;
    for (const code of codes.toReversed()) send('key', code, 0);
    ms += gap;
  };
  if (type === 'key') {
    if (action.hold_ms !== undefined && (!inside(action.hold_ms, 10001) || !action.hold_ms)) throw Error('Invalid hold');
    press(chord(action.keys, profile), action.hold_ms ?? profile.press, profile.settle);
  } else if (type === 'keyboard') {
    if (typeof action.text !== 'string' || !action.text.length || action.text.length > 256) throw Error('Expected 1–256 characters');
    for (const char of action.text) press(letter(char), 40, profile.cadence);
    ms += profile.settle;
  } else if (type === 'move') {
    move(x, y);
    ms += profile.hover;
  } else if (type === 'click' || type === 'drag') {
    const drag = type === 'drag';
    if (mode === 'menu' && !profile.menu) throw Error('No hold menu for this edition');
    const which = mode === 'menu' ? profile.menuButton : action.button ?? 'left';
    if (!Object.hasOwn(button, which)) throw Error('Invalid mouse button');
    move(drag ? sx : x, drag ? sy : y);
    ms += profile.lead;
    for (let i = 0; i < (mode === 'double' ? 2 : 1); i++) {
      send('button', button[which], 1);
      // Lure opens the top menu on press and draws the list on motion.
      if (profile.target === 'lure' && (mode === 'menu' || drag)) {
        ms += 60;
        const start = drag ? sx : x;
        move(start + (start + 1 < size.width ? 1 : -1), drag ? sy : y);
      }
      ms += drag || mode === 'menu' ? profile.dragStart : mode === 'long' ? 600 : profile.press;
      if (drag) {
        const steps = Math.min(24, Math.max(3, Math.ceil(Math.hypot(x - sx, y - sy) / 12)));
        for (let j = 1; j <= steps; j++) {
          move(Math.round(sx + (x - sx) * j / steps), Math.round(sy + (y - sy) * j / steps));
          ms += 16;
        }
        ms += 64;
      }
      send('button', button[which], 0);
      ms += i === 0 && mode === 'double' ? 60 : profile.settle;
    }
  } else if (type === 'wait' && inside(action.ms, 10001)) ms = action.ms;
  else if (type !== 'screenshot') throw Error('Unknown gesture');
  return { type: 'gesture', ms, queue };
}

// No worker receives input until the entire batch, including expansions and
// the pending menu selection, has passed validation.
export function planGestures(target, actions, size, menu) {
  const profile = inputProfile(target);
  let elapsed = 0;
  return actions.map((action, index) => {
    try {
      if (action.type === 'screenshot') return plan(action, profile, size);
      if (menu) {
        if (action.type === 'click' && action.mode === 'left') {
          action = { type: 'drag', button: profile.menuButton, from_x: menu.x, from_y: menu.y, x: action.x, y: action.y };
        } else if (action.type === 'key' && action.keys.length === 1 && action.keys[0] === 'Escape') {
          action = { type: 'wait', ms: 0 };
        } else throw Error('Choose an icon or press Escape');
        menu = null;
      } else if (action.mode === 'menu') menu = action;
      const gesture = plan(action, profile, size);
      elapsed += gesture.ms;
      if (elapsed > 20000) throw Error('Gesture schedule exceeds 20 seconds');
      return gesture;
    } catch (error) {
      throw Error('Invalid action at index ' + index + ': ' + error.message);
    }
  });
}
