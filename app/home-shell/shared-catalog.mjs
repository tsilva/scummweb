const catalogs = new Map();

export function loadSharedCatalog(url) {
  if (!catalogs.has(url)) {
    catalogs.set(url, fetch(url).then((response) => {
      if (!response.ok) throw new Error("Could not load the game catalog.");
      return response.json();
    }).catch((error) => {
      catalogs.delete(url);
      throw error;
    }));
  }
  return catalogs.get(url);
}
