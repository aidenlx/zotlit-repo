import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { builtModule, exported } from "../__fixtures__/floor-worker.ts";
import { MOBILE_FLOOR_TARGETS } from "../floor-targets.ts";
import { attachmentStoreRoot } from "../web-worker.ts";
import { probeBytes } from "./seeded.ts";

const NAME = "zotlitAttachmentStoreProbe";

const md5 = createHash("md5").update(probeBytes()).digest("hex");
const output = await build({
  configFile: false,
  logLevel: "warn",
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __ATTACHMENT_STORE_WORKER__: JSON.stringify(
      exported(
        await builtModule({
          ...attachmentStoreRoot("production", undefined),
          form: "string",
        }),
      ),
    ),
    __PROBE_MD5__: JSON.stringify(md5),
  },
  build: {
    write: false,
    minify: false,
    target: MOBILE_FLOOR_TARGETS,
    lib: {
      entry: fileURLToPath(new URL("probe.ts", import.meta.url)),
      name: NAME,
      formats: ["iife"],
    },
  },
});
const result = Array.isArray(output) ? output[0]! : output;
if (!("output" in result)) throw new Error("Expected a bundled probe");
const chunk = result.output.find((part) => part.type === "chunk");
if (!chunk) throw new Error("Missing the probe bundle");
const folder = join(
  await getWorkspaceRoot(import.meta.dirname),
  ".scratch",
  "attachment-store-phone",
);
await mkdir(folder, { recursive: true });
const path = join(folder, "probe.js");
await writeFile(path, `(() => {\n${chunk.code}\nreturn ${NAME}.run();\n})()\n`);
process.stdout.write(`${path} (md5 of the probe bytes ${md5})\n`);
