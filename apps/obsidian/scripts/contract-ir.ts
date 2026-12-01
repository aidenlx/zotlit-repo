import { fileURLToPath } from "node:url";

export const fullContractIRPath = fileURLToPath(
  import.meta.resolve("@zotlit/db/contract/ir.json"),
);

export const contractIRAlias = {
  "@zotlit/db/contract/ir.runtime.json": fullContractIRPath,
  "#contract/generated/ir.runtime.json": fullContractIRPath,
};
