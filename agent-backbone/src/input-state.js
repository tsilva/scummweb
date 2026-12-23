// State belongs to one game. Move with the old mask before changing buttons,
// so the final coordinates of a release also complete a drag.
export function inputState() {
  return { buttons: 0, keys: [] };
}

const buttons = [[1, 1], [2, 3], [4, 2]];

export function transitions(state, action) {
  const events = [];
  if (action.type === 'mouse') {
    if (action.x !== undefined) events.push({ type: 'move', x: action.x, y: action.y });
    for (const down of [false, true]) {
      for (const [bit, code] of buttons) {
        if (((state.buttons ^ action.buttons) & bit) && Boolean(action.buttons & bit) === down)
          events.push({ type: 'button', code, down });
      }
    }
    state.buttons = action.buttons;
  } else if (action.type === 'keyboard') {
    // A held set is order independent. Apply Shift before other keys and release it last.
    const keys = action.keys.includes('Shift') ? ['Shift', ...action.keys.filter(key => key !== 'Shift')] : action.keys;
    for (const key of state.keys.toReversed())
      if (!keys.includes(key)) events.push({ type: 'key', key, down: false });
    for (const key of keys)
      if (!state.keys.includes(key)) events.push({ type: 'key', key, down: true });
    state.keys = keys;
  } else throw Error('Expected mouse or keyboard state');
  return events;
}
