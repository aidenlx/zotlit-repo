import { createRequire } from "node:module";
export const load = createRequire(
  new URL("../../citations/package.json", import.meta.url),
);
