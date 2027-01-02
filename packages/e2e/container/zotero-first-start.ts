import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import {
  createZoteroProfile,
  launchZotero,
} from "@zotlit/scripts/zotero-profile";

const TIMEOUT_MS = 120_000;
const output = env.ZOTERO_FIRST_START!;
const work = "/tmp/zotero-first-start";
const profileDir = join(work, "profile");
const dataDir = join(work, "data");

createZoteroProfile(profileDir);
mkdirSync(join(profileDir, "extensions"));
cpSync(
  env.BETTER_BIBTEX_XPI!,
  join(profileDir, "extensions/better-bibtex@iris-advies.com.xpi"),
);
mkdirSync(dataDir);
const zotero = launchZotero({
  binaryPath: join(env.ZOTERO_APP!, "zotero"),
  profileDir,
  dataDir,
  headless: true,
});
const exited = new Promise((resolve) => zotero.once("exit", resolve));

const deadline = performance.now() + TIMEOUT_MS;
while (!(await betterBibtexIsReady())) {
  if (performance.now() > deadline)
    throw new Error(
      `Better BibTeX was not ready ${TIMEOUT_MS / 1000} s after the first start of Zotero.`,
    );
  await delay(500);
}
const zoteroBin = Number.parseInt(
  readFileSync(`/proc/${zotero.pid}/task/${zotero.pid}/children`, "utf-8"),
  10,
);
process.kill(zoteroBin, "SIGTERM");
await exited;

mkdirSync(output);
cpSync(join(dataDir, "translators"), join(output, "translators"), {
  recursive: true,
  preserveTimestamps: true,
});
using db = new DatabaseSync(join(output, "first-start.sqlite"));
db.prepare("attach ? as zotero").run(join(dataDir, "zotero.sqlite"));
db.exec(`create table translatorCache as select * from zotero.translatorCache;
  create table version as select * from zotero.version where schema = 'translators';`);
const kept = db
  .prepare(
    `select count(*) as translators,
      count(*) filter (where fileName like 'Better %') as betterBibtex,
      (select count(*) from main.version) as versions
    from main.translatorCache`,
  )
  .get() as { translators: number; betterBibtex: number; versions: number };
console.log("The first start of Zotero installed", kept);
if (kept.betterBibtex === 0 || kept.versions !== 1)
  throw new Error("The first start of Zotero did not install its translators.");

async function betterBibtexIsReady(): Promise<boolean> {
  return await fetch("http://127.0.0.1:23119/better-bibtex/json-rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "api.ready", id: 1 }),
  }).then(
    (reply) => reply.ok,
    () => false,
  );
}
