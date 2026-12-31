// Drives the recorder plugin in the Obsidian of a walk session.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";

const ID = "placement-recorder";
const FOLDER = `.obsidian/plugins/${ID}`;
const PLUGIN = `app.plugins.plugins[${JSON.stringify(ID)}]`;
const ROOT = join(import.meta.dirname, "../../..");

const run = promisify(execFile);

export async function walk(...args) {
  const { stdout } = await run("mise", ["run", "walk", ...args], {
    cwd: ROOT,
    maxBuffer: 1e9,
  });
  return stdout;
}

// The walk prints for a person and fails on a long line, so a value goes through gzip and base64, in parts.
const PART = 50_000;

/** The value that a function body returns in the main window. */
async function evaluate(body) {
  const line = async (code) => {
    const out = await walk("eval", `(async () => { ${code} })()`);
    const text = /<<([^<>]*)>>/.exec(out)?.[1];
    if (text === undefined) throw new Error(out.slice(-2000));
    return text;
  };
  const size = await line(`
    const value = await (async () => { ${body} })();
    globalThis.placementReply = window.require("zlib").gzipSync(JSON.stringify(value ?? null)).toString("base64");
    return "<<" + globalThis.placementReply.length + ">>";`);
  let text = "";
  while (text.length < Number(size))
    text += await line(
      `return "<<" + globalThis.placementReply.slice(${text.length}, ${text.length + PART}) + ">>";`,
    );
  return JSON.parse(gunzipSync(Buffer.from(text, "base64")).toString());
}

const decoded = (value) =>
  `JSON.parse(window.require("zlib").gunzipSync(Buffer.from("${gzipSync(JSON.stringify(value)).toString("base64")}", "base64")).toString())`;

export async function installRecorder() {
  const manifest = {
    id: ID,
    name: "Placement recorder",
    version: "1.0.0",
    minAppVersion: "1.0.0",
    author: "ZotLit",
    description: "Records rendered elements",
  };
  const main = readFileSync(
    new URL("placement-recorder.cjs", import.meta.url),
    "utf8",
  );
  return evaluate(`
    const { adapter } = app.vault;
    if (app.plugins.plugins["${ID}"]) await app.plugins.disablePlugin("${ID}");
    if (!(await adapter.exists("${FOLDER}"))) await adapter.mkdir("${FOLDER}");
    await adapter.write("${FOLDER}/manifest.json", JSON.stringify(${decoded(manifest)}));
    await adapter.write("${FOLDER}/main.js", ${decoded(main)});
    await app.plugins.loadManifests();
    await app.plugins.enablePlugin("${ID}");
    await ${PLUGIN}.start();
    return navigator.userAgent.match(/obsidian\\/([\\d.]+)/)[1];
  `);
}

export const removeRecorder = () =>
  evaluate(`await ${PLUGIN}.stop(); await app.plugins.disablePlugin("${ID}");`);

/** The recorded surfaces of each `[name, { note, widgets, editorOnly }]` pair. */
export async function recordNotes(notes) {
  const found = {};
  for (let from = 0; from < notes.length; from += 40) {
    const part = notes.slice(from, from + 40);
    await evaluate(`${PLUGIN}.run(${decoded(part)});`);
    for (;;) {
      await delay(2000);
      const { done, failure } = await evaluate(
        `const { done, failure } = ${PLUGIN}; return { done, failure };`,
      );
      if (failure !== null) throw new Error(failure);
      if (done === part.length) break;
    }
    Object.assign(found, await evaluate(`return ${PLUGIN}.found;`));
    console.log(
      `${Math.min(from + 40, notes.length)} of ${notes.length} notes`,
    );
  }
  return found;
}
