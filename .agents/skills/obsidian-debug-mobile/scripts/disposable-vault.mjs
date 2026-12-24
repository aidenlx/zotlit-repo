#!/usr/bin/env node
import { cli, EXIT_USAGE, fail, heldDevice, TEST_SECRET_PREFIX } from "./phone.mjs";
import { makeTestVault, removeTestVault, TEST_VAULT } from "./test-vault.mjs";

const { positionals } = cli({
  usage: "disposable-vault.mjs make | disposable-vault.mjs remove",
  positionals: [1, 1],
  help: `
Makes and removes the disposable vault ${TEST_VAULT} on the held phone or tablet,
for a test that must not touch the vault of the owner. Run it inside
pnpm device-slot run --device pixel|iphone|ipad|emulator.

  make     makes the empty vault ${TEST_VAULT} in the storage of the app, and opens
           it. A marker file in the vault holds the vault that was open: the
           home vault. When a vault ${TEST_VAULT} is there, it stops.
  remove   opens the home vault again when ${TEST_VAULT} is open. Then it deletes
           the vault ${TEST_VAULT} and the data that Obsidian and ZotLit keep
           outside the vault folder for this vault only: its local storage,
           databases, tab previews and stored library. It deletes nothing when the marker is not there.
           After a step that failed, run it again. With no vault ${TEST_VAULT}, it
           does nothing.

The vault lasts for the hold that made it: at the end of the hold, the Device
Slot deletes each secret of the test and does remove. Start the id of each
secret that your test makes with ${TEST_SECRET_PREFIX}: only these are secrets of a test,
and before Obsidian 1.16 a secret in ${TEST_VAULT} is also a secret in each vault of
the owner. app.secretStorage.deleteSecret refuses each other id. remove itself
touches no secret.

It opens a vault as the vault switcher of Obsidian does: it selects the vault
and loads the page again. It clicks nothing, so the layout and the language of
the device make no difference.

Example:
  pnpm device-slot run --device pixel -- sh -c 'node .agents/skills/obsidian-debug-mobile/scripts/disposable-vault.mjs make; \\
    node .scratch/check.mjs'`,
  exits: {
    0: "done",
    1: "a step failed, or the vault is there (make) or has no marker (remove); the message says what to do",
  },
});

const [command] = positionals;
if (command !== "make" && command !== "remove") fail("give make or remove (--help gives the contract)", EXIT_USAGE);
const device = await heldDevice();
if (command === "make") {
  const home = await makeTestVault(device);
  console.log("Made the vault " + TEST_VAULT + " and opened it. The home vault is " + home + ". The Device Slot goes back to it at the end of this hold.");
} else {
  const home = await removeTestVault(device);
  console.log(home ? "Removed the vault " + TEST_VAULT + " with its data outside the folder. " + home + " is open. Each secret stays." : "No vault " + TEST_VAULT + " is there: nothing to remove.");
}
