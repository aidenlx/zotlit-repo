#!/usr/bin/env node
import { holder, withBuilds } from "./builds.mjs";
import { cli, heldDevice, pageJson, RESOURCE_PACK } from "./phone.mjs";

const { positionals } = cli({
  usage: "handover.mjs begin|end",
  positionals: [1, 1],
  help: `
The Device Slot runs it in each hold of a phone: begin right after the
admission, end after the command of the hold has ended and before the phone is
free. Do not run it by hand.

Both put back each build that a put left in the open vault, unless its owner
keeps it (install.mjs keep): at begin the builds of a hold that ended with no
time for its end, at end the builds of this hold. begin also names each kept
build, so the holder knows what is in the vault.`,
  exits: {
    0: "done; each line says what it found and what it did",
    1: "the page did not answer, so the builds stay (the message says what to do)",
  },
});

const [phase] = positionals;
if (phase !== "begin" && phase !== "end") throw new Error("give begin or end");
const device = await heldDevice();
const answer = await pageJson(device, `(async () => { ${withBuilds(RESOURCE_PACK)}
  const restored = [];
  const stay = [];
  for (const { id, record } of await builds.puts()) {
    if (record.kept || !record.hold) stay.push({ id, record });
    else restored.push({ id, at: record.at, hold: record.hold, ...(await builds.restore(id)) });
  }
  return JSON.stringify({ vault: app.vault.getName(), restored, stay }); })()`, 45).catch((error) => {
  console.error(`Device Slot: at the ${phase} of the hold, the builds in the open vault stay as they are: ${error.message}.`);
  process.exit(1);
});
for (const { id, at, hold, version, errors } of answer.restored) {
  const whose = hold.token === device.hold.token ? "this hold" : `${holder(hold)}, whose hold ended before it put them back`;
  console.error(`Device Slot: put back the files of ${id} of before the put of ${at} by ${whose}; ${answer.vault} has ${id} ${version ?? "no more"} again.${errors.length > 0 ? ` Errors: ${errors.join("; ")}` : ""}`);
}
if (phase === "begin") {
  for (const { id, record } of answer.stay) {
    const why = record.kept ? `kept by ${record.kept.by} on ${record.kept.at}: ${record.kept.reason}` : `a put of ${record.at} from before puts named their hold; its owner is unknown`;
    console.error(`Device Slot: ${answer.vault} holds a build of ${id} that stays after its hold, ${why}.`);
  }
}
