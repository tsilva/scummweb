let currentOrder = [];

export function slideshowSaveOrder(slides, selectedIndex, selectedVersionKey) {
  const selected = slides[selectedIndex];
  const remaining = [...slides.slice(selectedIndex + 1), ...slides.slice(0, selectedIndex)];
  return [selectedVersionKey, ...selected.versions.filter(({ key }) => key !== selectedVersionKey).map(({ key }) => key),
    ...remaining.flatMap(({ versions }) => versions.map(({ key }) => key))];
}

export function setHeroSaveOrder(order) {
  currentOrder = order;
  return () => { if (currentOrder === order) currentOrder = []; };
}

export function readHeroSaveOrder() { return currentOrder; }
