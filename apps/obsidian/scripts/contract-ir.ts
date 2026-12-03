import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { normalizePath } from "vite";

export const fullContractIRPath = fileURLToPath(
  import.meta.resolve("@zotlit/db/contract/ir.json"),
);

export const contractIRAlias = {
  "@zotlit/db/contract/ir.runtime.json": fullContractIRPath,
  "#contract/generated/ir.runtime.json": fullContractIRPath,
};

export function workerContractIR(): Plugin {
  const fullId = normalizePath(fullContractIRPath);
  const runtimePath = fileURLToPath(
    import.meta.resolve("@zotlit/db/contract/ir.runtime.json"),
  );
  return {
    name: "worker-template-contract",
    enforce: "pre",
    async transform(source, id) {
      if (id !== fullId) return null;
      this.addWatchFile(runtimePath);
      const { itemTypes } = JSON.parse(source) as { itemTypes: unknown };
      const runtime = JSON.parse(await readFile(runtimePath, "utf8")) as object;
      return { code: JSON.stringify({ ...runtime, itemTypes }), map: null };
    },
  };
}
