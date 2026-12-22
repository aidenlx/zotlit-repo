import { readFileSync } from "node:fs";
import { basename } from "node:path";

/** A string, a quoted name, a comment, or a `:name` parameter. */
const TOKEN =
  /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|:[A-Za-z_]\w*/gu;
const HEADER = /^(?:--.*\n)+/u;

/** The text that the driver runs, and the name of each `?` in it. */
export function sqlStatement(source: string): {
  text: string;
  parameters: string[];
} {
  const parameters: string[] = [];
  const text = source.replace(HEADER, "").replaceAll(TOKEN, (token) => {
    if (!token.startsWith(":")) return token;
    parameters.push(token.slice(1));
    return "?";
  });
  return { text: text.trim(), parameters };
}

/** The module of a `.sql` file. Its one export has the name of the file. */
export function sqlModule(file: string): string {
  const { text, parameters } = sqlStatement(readFileSync(file, "utf8"));
  return `import { query } from "@zotlit/sqlite";
export const ${basename(file, ".sql")} = /* @__PURE__ */ query(${JSON.stringify(text)}, ${JSON.stringify(parameters)});
`;
}

/** Loads `.sql` files in Vite and Vitest. Node uses `sql-register.ts`. */
export function sqlPlugin() {
  return {
    name: "zotlit-sql",
    load: {
      filter: { id: /\.sql$/u },
      handler: (file: string) => ({
        code: sqlModule(file),
        moduleType: "js" as const,
        map: { mappings: "" as const },
      }),
    },
  };
}
