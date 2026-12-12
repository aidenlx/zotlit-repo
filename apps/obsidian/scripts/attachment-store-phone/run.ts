import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

const BUILD = "node apps/obsidian/scripts/attachment-store-phone/build.ts";
const PLATFORMS = ["android", "ios"] as const;
const DEVICES = { android: "pixel", ios: "iphone" } as const;

const { platform, many } = await yargs(hideBin(process.argv))
  .command("$0 <platform>", false, (command) =>
    command.positional("platform", {
      describe: "the platform of the held device",
      choices: PLATFORMS,
      demandOption: true,
    }),
  )
  .option("many", {
    type: "number",
    describe:
      "instead: store this many files of 1 KiB in the probe's folder, then in a new Worker count them, evict all but 100, open one more, and clear the folder",
  })
  .usage(
    "$0 <platform>\n\nRuns the attachment store probe on a held device: the write phase, app:reload, then the read phase.",
  )
  .epilogue(
    [
      `Build the probe first: ${BUILD}`,
      "",
      ...PLATFORMS.map(
        (name) =>
          `  pnpm device-slot run --device ${DEVICES[name]} -- node apps/obsidian/scripts/attachment-store-phone/run.ts ${name}`,
      ),
    ].join("\n"),
  )
  .strict()
  .help()
  .parse();

const root = await getWorkspaceRoot(import.meta.dirname);
const probePath = join(root, ".scratch", "attachment-store-phone", "probe.js");
const probe = await readFile(probePath, "utf8").catch((error: unknown) => {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  throw new Error(`${probePath} is missing; build the probe first: ${BUILD}`);
});
const mobile = join(
  root,
  ".agents",
  "skills",
  "obsidian-debug-mobile",
  "scripts",
);
const [command, args]: [string, string[]] =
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

function evaluate(step: string, expression: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 && !out.startsWith("ERROR")
        ? resolve(out.trim())
        : reject(
            new Error(`${step} failed: ${command} exited ${code}: ${out}`),
          ),
    );
    child.stdin.end(expression);
  });
}

const phase = (name: string) =>
  evaluate(
    `${name} phase`,
    `globalThis.zotlitAttachmentStoreProbe = ${JSON.stringify(name)};\n${probe}`,
  );

if (many !== undefined) {
  const answer = await evaluate(
    "many phase",
    `globalThis.zotlitAttachmentStoreProbe = "many";\nglobalThis.zotlitAttachmentStoreProbeFiles = ${many};\n${probe}`,
  );
  process.stdout.write(`${answer}\n`);
  process.exit(0);
}

const write = await phase("write");
await evaluate(
  "app:reload",
  'setTimeout(() => app.commands.executeCommandById("app:reload"), 100); "reloading"',
);
await new Promise((resolve) => setTimeout(resolve, 15_000));
const read = await phase("read");
process.stdout.write(`${JSON.stringify({ write, read })}\n`);
