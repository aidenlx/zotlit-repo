import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

const USAGE = `Runs the attachment store probe on a held device: the write phase, app:reload, then the read phase.
Build the probe first: node apps/obsidian/scripts/attachment-store-phone/build.ts

  pnpm device-slot run --device pixel -- node apps/obsidian/scripts/attachment-store-phone/run.ts android
  pnpm device-slot run --device iphone -- node apps/obsidian/scripts/attachment-store-phone/run.ts ios`;

const platform = process.argv[2];
if (platform !== "android" && platform !== "ios") {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}
const root = await getWorkspaceRoot(import.meta.dirname);
const probe = await readFile(
  join(root, ".scratch", "attachment-store-phone", "probe.js"),
  "utf8",
);
const mobile = join(root, ".agents", "skills", "obsidian-debug", "mobile");
const evaluator =
  platform === "android"
    ? ["node", [join(mobile, "cdp-eval.mjs"), "-", "120"]]
    : [
        "uv",
        [
          "run",
          "--no-project",
          "--with",
          "pymobiledevice3==11.54.0",
          "python",
          join(mobile, "ios-eval.py"),
          "-",
          "120",
        ],
      ];

function evaluate(expression: string) {
  const [command, args] = evaluator as [string, string[]];
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 && !out.startsWith("ERROR")
        ? resolve(out.trim())
        : reject(new Error(`${command} exited ${code}: ${out}`)),
    );
    child.stdin.end(expression);
  });
}

const phase = (name: string) =>
  evaluate(
    `globalThis.zotlitAttachmentStoreProbe = ${JSON.stringify(name)};\n${probe}`,
  );

const write = await phase("write");
await evaluate(
  'setTimeout(() => app.commands.executeCommandById("app:reload"), 100); "reloading"',
);
await new Promise((resolve) => setTimeout(resolve, 15_000));
const read = await phase("read");
process.stdout.write(`${JSON.stringify({ write, read }, null, 2)}\n`);
