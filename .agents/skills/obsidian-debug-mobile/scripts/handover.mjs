#!/usr/bin/env node
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { DEVICE_HOST } from "@zotlit/scripts/device-slot";
import { describeBuildCommit, recordKeptBuilds, withDistance } from "@zotlit/scripts/kept-builds";
import { defineBuilds, holder, keptText, SWAP_SECONDS } from "./builds.mjs";
import { connect } from "./live.mjs";
import { adb, APP, bringObsidianForward, cli, REMOVE_SECRET_GUARD, heldDevice, pageJson, ping, PACKS, readSystemScreen, startObsidianAgain, TEST_SECRET_PREFIX, waitForPage } from "./phone.mjs";
import { REMOVE_SECONDS, removeTestVault, TEST_VAULT } from "./test-vault.mjs";

const WIFI_SECONDS = 20;
const RECHECK_SECONDS = 2;
const START_SECONDS = 50;

const { positionals } = cli({
  usage: "handover.mjs begin|end",
  positionals: [1, 1],
  help: `
The Device Slot runs it in each hold of a phone: begin right after the
admission, end after the command of the hold has ended and before the phone is
free. Do not run it by hand.

Each line that it prints says what the hold found or left, and what it repaired.
begin and end first wait up to ${START_SECONDS} s for a vault that still opens. When
Obsidian stays on its start page because the vault did not finish opening, they
open that vault again. When Obsidian is not in front, they first bring it there
with no touch: a page in the background stops its timers, and then no put-back
gets an answer.

  begin  When the hold before it ended with no time for its end, it does that
         end first, but leaves the tabs as they are: the owner can have
         changed them after that hold. It puts back each build that a put left
         in the open vault, unless its owner keeps it (install.mjs keep), and
         names each kept build with its commit and its distance from next.
         begin and end record the kept builds and the time of the read in
         kept-builds.json in the state folder of the phone, for pnpm
         device-slot status. On Android it turns airplane mode off. Then it
         records the tabs of the page, the names of the secrets and whether the
         Wi-Fi is connected, in handover.json in the state folder of the phone.
  end    On Android it turns airplane mode off. When the Wi-Fi was connected
         at begin and is not now, it waits for the Wi-Fi: ${WIFI_SECONDS} s after it
         turned airplane mode off or for a network with a password, and
         ${RECHECK_SECONDS} s else. When the Wi-Fi does not come back and its
         network of begin is open, it connects that network again. It puts
         back each build of a put that is not kept, and opens the tabs of
         begin again, so a tab that the hold opened does not come back at the
         next start of Obsidian. When the page showed a vault at begin and
         shows none now, it starts Obsidian again, as relaunch.mjs does, and
         then does that. It names each secret of begin that is gone, but not a
         secret of a test (${TEST_SECRET_PREFIX}…), or the two vaults when another
         vault is open now. Before it names them, it removes the vault
         ${TEST_VAULT}, also one that an earlier hold left. When that vault is
         open, it first deletes the secrets that the test made and opens the
         home vault again. It reads no value of a secret. It first puts back
         the direction and the size of the screen that live.mjs changed, on an
         iPad the size of the window in each direction. begin does this for a
         hold that could not.`,
  exits: {
    0: "done; each line says what it found, what it did, and what it could not repair",
    1: "it failed or ran past its time limit; the next hold of the phone does its work at its begin",
  },
});

/** A ping before the put-back, so that a page that does not answer costs this and not the time of a put-back. */
const PING_SECONDS = 10;
/** The start command of Obsidian, the last ping of the wait for its page, and the adb calls, which have no limit of their own. */
const SLACK_SECONDS = 60;
/** On an iPad, two drags of the corner of its window in each direction and three turns, with reads of the page and of the place of the window. */
const SCREEN_SECONDS = 40;
/** The wait for Obsidian in front after its start command. */
const FRONT_SECONDS = 10;
/** The longest begin or end: Obsidian to the front, the screen, a ping, the wait for a vault that still opens, a new start of Obsidian, the wait for its page, the put-back, and the removal of the test vault with a put-back in the home vault. The repair of the network runs beside them. The Device Slot ends a handover that a blocking call holds 50 s after it. */
const LIMIT_SECONDS = 2 * FRONT_SECONDS + PING_SECONDS + 2 * START_SECONDS + 2 * SWAP_SECONDS + SLACK_SECONDS + SCREEN_SECONDS + REMOVE_SECONDS;

const say = (line) => console.error(`Device Slot: ${line}.`);
const [phase] = positionals;
if (phase !== "begin" && phase !== "end") throw new Error("give begin or end");
setTimeout(() => {
  say(`the ${phase} of the hold ran past ${LIMIT_SECONDS} s and stops; the next hold of this phone does its work at its begin`);
  process.exit(1);
}, LIMIT_SECONDS * 1000).unref();
const device = await heldDevice();
const record = join(device.dir, "handover.json");

function settlePage(tabs, vault) {
  return `(async () => { ${defineBuilds(PACKS)}
    const restored = [];
    const stay = [];
    for (const { id, record } of await builds.puts()) {
      if (record.kept || !record.hold) stay.push({ id, record });
      else restored.push({ id, at: record.at, hold: record.hold, ...(await builds.restore(id)) });
    }
    const leaves = (layout) => {
      const found = [];
      const walk = (node) => {
        if (!node || typeof node !== "object") return;
        if (node.type === "leaf") found.push((node.state?.state?.file ?? "") + " (" + node.state?.type + ")");
        for (const value of Object.values(node)) walk(value);
      };
      walk(layout);
      return found.sort();
    };
    const tabs = ${JSON.stringify(tabs ?? null)};
    const startVault = ${JSON.stringify(vault ?? null)};
    const mayReopen = tabs && (startVault === null || startVault === app.vault.getName());
    let reopened = false;
    const opened = mayReopen ? leaves(app.workspace.getLayout()).filter((leaf) => !leaves(tabs).includes(leaf)) : [];
    if (mayReopen && JSON.stringify(leaves(app.workspace.getLayout())) !== JSON.stringify(leaves(tabs))) {
      await app.workspace.changeLayout(tabs);
      app.workspace.requestSaveLayout();
      await app.workspace.requestSaveLayout.run();
      reopened = true;
    }
    ${phase === "end" ? REMOVE_SECRET_GUARD : ""}
    return JSON.stringify({ vault: app.vault.getName(), secrets: app.secretStorage.listSecrets(), restored, stay, opened, reopened, tabs: app.workspace.getLayout() }); })()`;
}

async function network() {
  if (device.platform !== "android") return undefined;
  const airplane = (await adb(device, ["shell", "settings get global airplane_mode_on"])) === "1";
  const status = await adb(device, ["shell", "cmd wifi status"]).catch(() => "");
  const ssid = status.match(/Wifi is connected to "(.*)"/)?.[1];
  return { airplane, wifi: ssid !== undefined, joined: ssid === undefined ? undefined : { ssid, open: /Security type: 0\b/.test(status) } };
}

async function waitForWifi(seconds) {
  let now = await network();
  for (let waited = 0; !now.wifi && waited < seconds; waited += 2) {
    await sleep(2000);
    now = await network();
  }
  return now.wifi;
}

/** Airplane mode, and a Wi-Fi that does not come back after it, stay for the next holder, who does not see them: on 2026-12-12 the Wi-Fi of the Pixel came back 24 min after airplane mode, when the owner connected it by hand. */
async function repairNetwork(wifiBefore, joinedBefore) {
  const now = await network();
  if (!now) return undefined;
  if (now.airplane) {
    await adb(device, ["shell", "cmd connectivity airplane-mode disable"]);
    say("airplane mode was on; turned it off");
  }
  if (!wifiBefore) return now.airplane ? (await network()).wifi : now.wifi;
  const seconds = !now.airplane && joinedBefore?.open ? RECHECK_SECONDS : WIFI_SECONDS;
  if (await waitForWifi(seconds)) return true;
  if (joinedBefore?.open) {
    await adb(device, ["shell", `cmd wifi connect-network '${joinedBefore.ssid.replaceAll("'", "'\\''")}' open`]).catch(() => "");
    if (await waitForWifi(WIFI_SECONDS)) {
      say(`the Wi-Fi did not come back in ${seconds} s; connected its open network of the start of the hold again`);
      return true;
    }
  }
  say(`NOT REPAIRED: the Wi-Fi was connected at the start of the hold and is not now${joinedBefore && !joinedBefore.open ? ", and its network needs a password that the Device Slot does not have" : ""}. The owner connects it on the phone; until then the phone has no network`);
  return false;
}

function report(answer) {
  for (const { id, at, hold, version, errors } of answer.restored) {
    const whose = hold.token === device.hold.token ? "this hold" : `${holder(hold)}, whose hold ended before it put them back`;
    say(`put back the files of ${id} of before the put of ${at} by ${whose}; ${answer.vault} has ${id} ${version ?? "no more"} again${errors.length > 0 ? `. Errors: ${errors.join("; ")}` : ""}`);
  }
  if (answer.reopened) say(`opened the tabs of the start of the hold again${answer.opened.length > 0 ? `, and closed the tabs that it opened: ${answer.opened.join(", ")}` : ""}`);
}

const keptBuilds = ({ vault, stay }) => stay.filter(({ record }) => record.kept).map(({ id, record }) => ({ vault, id, kept: record.kept }));

const readFront = () => readSystemScreen(device, FRONT_SECONDS).then(({ front }) => front, (error) => error.message);

async function repairFront() {
  const found = await readFront();
  if (found === APP) return;
  let now = found;
  try {
    await bringObsidianForward(device);
    for (const end = Date.now() + FRONT_SECONDS * 1000; (now = await readFront()) !== APP && Date.now() < end; ) await sleep(500);
  } catch (error) {
    now = error.message;
  }
  if (now === APP) say(`Obsidian was NOT IN FRONT at the ${phase} of this hold (in front: ${found}); brought it to the front again with no touch`);
  else say(`NOT REPAIRED: Obsidian is not in front (in front: ${found}), and its start command did not bring it there (${now}). The put-back can get no answer. Look at the screen of the phone, then run relaunch.mjs in a hold`);
}

async function repairScreen() {
  try {
    const phone = await connect(device);
    if (await phone.putBackScreen()) say("put back the direction and the size of the screen");
  } catch (error) {
    say(`NOT REPAIRED: live.mjs changed the direction or the size of the screen, and they are not put back: ${error.message}`);
  }
}

async function leaveTestVault(start, tabs, answer) {
  try {
    if (start?.secrets && answer.vault === TEST_VAULT) await pageJson(device, `(() => { const before = ${JSON.stringify(start.secrets)}; for (const id of app.secretStorage.listSecrets()) if (id.startsWith("${TEST_SECRET_PREFIX}") && !before.includes(id)) app.secretStorage.deleteSecret(id); return "true"; })()`);
    const home = await removeTestVault(device);
    if (!home) return answer;
    say(`removed the vault ${TEST_VAULT}; ${home} is open`);
  } catch (error) {
    say(`the vault ${TEST_VAULT} is not removed: ${error.message}`);
  }
  return answer.vault === TEST_VAULT ? settle(start, tabs) : answer;
}

async function end(start, tabs = start?.tabs) {
  await repairScreen();
  let [, answer] = await Promise.all([repairNetwork(start?.wifi, start?.joined), settle(start, tabs)]);
  if (!answer.error) answer = await leaveTestVault(start, tabs, answer);
  if (!answer.error) {
    report(answer);
    if (start?.vault === undefined || start.vault === answer.vault) reportLostSecrets(start?.secrets, answer.secrets);
    else if (start.vault !== TEST_VAULT) say(`NOT REPAIRED: the hold began in the vault ${start.vault} and ended in ${answer.vault}. The secrets of ${start.vault} are not compared: each vault has its own`);
  }
  return answer;
}

function reportLostSecrets(before = [], now) {
  const lost = before.filter((id) => !id.startsWith(TEST_SECRET_PREFIX) && !now.includes(id));
  if (lost.length > 0) say(`NOT REPAIRED: ${lost.length} of the ${before.length} secrets of the start of the hold are gone from the keychain: ${lost.join(", ")}. Tell the owner now: only the owner can enter them again`);
}

async function putBack(tabs, vault) {
  const silent = await ping(device, PING_SECONDS)
    .then((state) => state.vault === null && waitForPage(device, () => true, START_SECONDS))
    .then(() => undefined, (error) => error);
  if (silent) return { error: silent, silent: true };
  return pageJson(device, settlePage(tabs, vault), SWAP_SECONDS).catch((error) => ({ error }));
}

async function settle(start, tabs) {
  const answer = await putBack(tabs, start?.vault);
  if (!answer.error) return answer;
  if (!answer.silent) {
    say(`at the end of the hold, the page answers but the put-back failed: ${answer.error.message}`);
    return answer;
  }
  if (!start?.tabs) {
    say("the page shows no vault, and it showed none at the start of the hold either; the builds and the tabs stay as they are");
    return answer;
  }
  say(`the page showed a vault at the start of the hold and shows none now (${answer.error.message}); starting Obsidian again`);
  const again = await startObsidianAgain(device)
    .then(() => waitForPage(device, (state) => state.visibility === "visible", START_SECONDS))
    .then(() => pageJson(device, settlePage(tabs, start.vault), SWAP_SECONDS))
    .catch((error) => ({ error }));
  if (again.error) say(`NOT REPAIRED: Obsidian gave no page after a new start (${again.error.message}). The builds and the tabs stay as the hold left them, and the next hold tries again to put back the builds. relaunch.mjs in a hold starts Obsidian again`);
  else say("Obsidian answers again after a new start");
  return again;
}

await repairFront();
const earlier = existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : undefined;
if (phase === "end") {
  const start = earlier?.token === device.hold.token ? earlier : undefined;
  if (!start) say("this hold has no record of its start, so the tabs stay as they are");
  const answer = await end(start);
  if (!answer.error) await recordKeptBuilds(device.dir, { vault: answer.vault, builds: keptBuilds(answer), readAt: new Date().toISOString() });
  if (answer.error && start?.tabs) writeFileSync(record, JSON.stringify({ ...start, unfinished: answer.error.message }));
  else if (start) rmSync(record, { force: true });
} else {
  let answer;
  if (earlier && earlier.token !== device.hold.token) {
    const who = `the hold that started at ${earlier.at} (${holder(earlier.hold)})`;
    say(`${earlier.unfinished ? `${who} could not finish its end (${earlier.unfinished}); trying again` : `${who} ended with no time for its end; doing it now`}, but not for its tabs`);
    answer = await end(earlier, null);
  } else {
    await repairScreen();
    const wifi = await repairNetwork(false);
    if (wifi === false) say("the Wi-Fi is not connected, so the phone may have no network");
    answer = await putBack(null);
    if (answer.error) say(`the page shows no vault (${answer.error.message}). relaunch.mjs starts Obsidian again`);
    else report(answer);
  }
  if (!answer.error) await recordKeptBuilds(device.dir, { vault: answer.vault, builds: keptBuilds(answer), readAt: new Date().toISOString() });
  for (const { id, record: put } of answer.stay ?? []) {
    const why = put.kept ? `${describeBuildCommit(await withDistance({ vault: answer.vault, id, kept: put.kept }, DEVICE_HOST.run), Date.now())}, ${keptText(put.kept)}` : `a put of ${put.at} from before puts named their hold. It can be a trial that the owner of the vault keeps: ask the owner of the vault before you change it`;
    say(`${answer.vault} holds a build of ${id} that stays after its hold, ${why}`);
  }
  const { wifi, joined } = (await network()) ?? {};
  writeFileSync(record, JSON.stringify({ token: device.hold.token, hold: device.hold, at: new Date().toISOString(), wifi, joined, tabs: answer.error ? null : answer.tabs, vault: answer.vault, secrets: answer.secrets }));
}
