/** Loads `.sql` files in Node: `node --import @zotlit/config/sql-register <script>`. */
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

import { sqlModule } from "./sql-module.ts";

registerHooks({
  load: (url, context, next) =>
    url.endsWith(".sql")
      ? {
          format: "module",
          shortCircuit: true,
          source: sqlModule(fileURLToPath(url)),
        }
      : next(url, context),
});
