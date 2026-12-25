import type { PackScript } from "@zotlit/resource-pack/script.ts";

export default {
  kind: "pack",
  entry: { name: "worker", version: "0.0.0", sha256: "0".repeat(64) },
} satisfies PackScript;
