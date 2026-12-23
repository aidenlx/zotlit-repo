#!/usr/bin/env node
import { cli, evaluate, EXIT_USAGE, fail, heldDevice, pageJson, TEST_SECRET, waitForPage } from "./phone.mjs";

const NAME = "ZotLitTest";
const MARKER = ".zotlit-test-vault.json";

const { positionals } = cli({
  usage: "disposable-vault.mjs make | disposable-vault.mjs remove",
  positionals: [1, 1],
  help: `
Makes and removes the disposable vault ${NAME} on the held phone or tablet,
for a test that must not touch the vault of the owner. Run it inside
pnpm device-slot run --device pixel|iphone|ipad|emulator.

  make     makes the empty vault ${NAME} in the storage of the app, and opens
           it. A marker file in the vault holds the vault that was open: the
           home vault. When a vault ${NAME} is there, it stops.
  remove   opens the home vault again. Then it deletes the vault ${NAME} and
           the data that Obsidian and ZotLit keep outside the vault folder for
           this vault only: its local storage, databases, tab previews and
           stored library. It deletes nothing when the marker is not there.
           After a step that failed, run it again. With no vault ${NAME}, it
           does nothing.

It never touches a secret. All vaults on the device use one keychain, so a
secret in ${NAME} is also a secret in each vault of the owner. Start the id of
each secret that your test makes with ${TEST_SECRET}, and delete it by that id
before remove. app.secretStorage.deleteSecret refuses each other id.

It opens a vault as the vault switcher of Obsidian does: it selects the vault
and loads the page again. It clicks nothing, so the layout and the language of
the device make no difference.

Example:
  pnpm device-slot run --device pixel -- sh -c 'node .agents/skills/obsidian-debug-mobile/scripts/disposable-vault.mjs make; \\
    node .scratch/check.mjs; node .agents/skills/obsidian-debug-mobile/scripts/disposable-vault.mjs remove'`,
  exits: {
    0: "done",
    1: "a step failed, or the vault is there (make) or has no marker (remove); the message says what to do",
  },
});

const [command] = positionals;
if (command !== "make" && command !== "remove") fail("give make or remove (--help gives the contract)", EXIT_USAGE);
const device = await heldDevice();
/** The names that Obsidian Mobile gives to a vault in the storage of the app: the directory of its Filesystem plugin, and the id of the vault, which is app.appId. */
const place = device.platform === "ios" ? { directory: "DOCUMENTS", id: "documents/" + NAME } : { directory: "EXTERNAL", id: NAME };

/** The page runs body with FS, the file system class that Obsidian Mobile gives to window. */
function inPage(body, seconds) {
  return pageJson(device, `(async () => { const { name, marker, directory, id } = ${JSON.stringify({ name: NAME, marker: NAME + "/" + MARKER, ...place })}; const files = new FS(directory); ${body} })()`, seconds);
}

async function open(id) {
  const loadedAt = await pageJson(device, `(async () => { const key = "mobile-selected-vault", value = ${JSON.stringify(id)}; await Capacitor.Plugins.Preferences.set({ key, value }); localStorage.setItem(key, value); return JSON.stringify(performance.timeOrigin); })()`);
  await evaluate(device, "(setTimeout(() => location.reload(), 500), 'reload')", 20);
  return waitForPage(device, (state) => state.timeOrigin - loadedAt > 1000 && state.id === id && state.started, 90);
}

async function make() {
  const home = await waitForPage(device, (state) => state.started, 30);
  const { found } = await inPage(`
    const found = (await files.exists(marker)) ? "marked" : (await files.exists(name)) ? "unmarked" : null;
    if (!found) {
      await files.mkdir(name);
      await files.write(marker, ${JSON.stringify(JSON.stringify({ home: home.id }))});
    }
    return JSON.stringify({ found });`);
  if (found === "marked") throw new Error("the vault " + NAME + " of an earlier test is there: run disposable-vault.mjs remove, then make");
  if (found) throw new Error("a vault " + NAME + " is there that this script did not make: ask the owner of the device to rename it");
  await open(place.id);
  console.log("Made the vault " + NAME + " and opened it. The home vault is " + home.vault + ". disposable-vault.mjs remove goes back to it.");
}

async function remove() {
  const found = await inPage(`
    if (await files.exists(marker)) return files.read(marker);
    return JSON.stringify({ unmarked: await files.exists(name) });`);
  if (found.unmarked) throw new Error("the vault " + NAME + " has no marker, so this script did not make it: nothing is deleted");
  if (!found.home) return void console.log("No vault " + NAME + " is there: nothing to remove.");
  const home = await open(found.home);
  await inPage(`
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
  console.log("Opened " + home.vault + " again and removed the vault " + NAME + " with its data outside the folder. Each secret stays.");
}

await (command === "make" ? make() : remove());
