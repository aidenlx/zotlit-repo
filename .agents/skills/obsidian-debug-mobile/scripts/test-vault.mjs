import { evaluate, pageJson, waitForPage } from "./phone.mjs";

export const TEST_VAULT = "ZotLitTest";
/** The time that the end of a hold allows for a removal, which can load the home vault. */
export const REMOVE_SECONDS = 150;
const MARKER = ".zotlit-test-vault.json";

/** Obsidian Mobile sets both: the directory of its Filesystem plugin, and the id of the vault (app.appId). */
const placeOn = (device) => (device.platform === "ios" ? { directory: "DOCUMENTS", id: "documents/" + TEST_VAULT } : { directory: "EXTERNAL", id: TEST_VAULT });

/** FS is a class that Obsidian Mobile puts on window. */
function inPage(device, body, seconds) {
  return pageJson(device, `(async () => { const { name, marker, directory, id } = ${JSON.stringify({ name: TEST_VAULT, marker: TEST_VAULT + "/" + MARKER, ...placeOn(device) })}; const files = new FS(directory); ${body} })()`, seconds);
}

async function open(device, id) {
  const loadedAt = await pageJson(device, `(async () => { const key = "mobile-selected-vault", value = ${JSON.stringify(id)}; await Capacitor.Plugins.Preferences.set({ key, value }); localStorage.setItem(key, value); return JSON.stringify(performance.timeOrigin); })()`);
  await evaluate(device, "(setTimeout(() => location.reload(), 500), 'reload')", 20);
  return waitForPage(device, (state) => state.timeOrigin - loadedAt > 1000 && state.id === id && state.started, 90);
}

/** Returns the name of the vault that was open. */
export async function makeTestVault(device) {
  const home = await waitForPage(device, (state) => state.started, 30);
  const { found } = await inPage(device, `
    const found = (await files.exists(marker)) ? "marked" : (await files.exists(name)) ? "unmarked" : null;
    if (!found) {
      await files.mkdir(name);
      await files.write(marker, ${JSON.stringify(JSON.stringify({ home: home.id }))});
    }
    return JSON.stringify({ found });`);
  if (found === "marked") throw new Error("the vault " + TEST_VAULT + " of an earlier test is there: run disposable-vault.mjs remove, then make");
  if (found) throw new Error("a vault " + TEST_VAULT + " is there that this script did not make: ask the owner of the device to rename it");
  await open(device, placeOn(device).id);
  return home.vault;
}

/** Returns the name of the vault that is open after the removal, or undefined when no test vault is there. */
export async function removeTestVault(device) {
  const found = await inPage(device, `
    if (await files.exists(marker)) return files.read(marker);
    return JSON.stringify({ unmarked: await files.exists(name) });`);
  if (found.unmarked) throw new Error("the vault " + TEST_VAULT + " has no marker, so this script did not make it: nothing is deleted");
  if (!found.home) return undefined;
  const now = await waitForPage(device, (state) => state.started, 30);
  const home = now.id === placeOn(device).id ? await open(device, found.home) : now;
  await inPage(device, `
    const others = (await files.readdir("")).map((each) => id.slice(0, -name.length) + each.name).filter((each) => each.startsWith(id + "-"));
    const mine = (key) => key.startsWith(id + "-") && !others.some((other) => key.startsWith(other + "-"));
    for (const key of Object.keys(localStorage)) if (mine(key) || key === "enable-plugin-" + id) localStorage.removeItem(key);
    for (const database of await indexedDB.databases())
      if (mine(database.name)) await new Promise((done, failed) => {
        const request = indexedDB.deleteDatabase(database.name);
        request.onsuccess = done;
        request.onerror = request.onblocked = () => failed(new Error("the database " + database.name + " is in use"));
      });
    const unlessGone = (step) => step.catch((error) => { if (error.name !== "NotFoundError") throw error; });
    let library = await navigator.storage.getDirectory();
    for (const part of ["zotlit", ...id.split("/").slice(0, -1)]) library = library && (await unlessGone(library.getDirectoryHandle(part)));
    if (library) await unlessGone(library.removeEntry(name, { recursive: true }));
    const previews = new FS("CACHE");
    if (await previews.exists(id)) await previews.rmdir(id);
    await files.rmdir(name);
    return "true";`);
  return home.vault;
}
