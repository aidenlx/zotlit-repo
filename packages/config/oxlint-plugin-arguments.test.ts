import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { yargsArguments } from "./oxlint-plugin-arguments.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const errors = [{ messageId: "yargs" }];

tester.run("yargs", yargsArguments, {
  valid: [
    "const { out } = await yargs(hideBin(process.argv)).strict().parse();",
    "if (process.argv[1] === import.meta.filename) await main();",
    "const state = dirname(process.argv[1]!);",
    'import { inspect, promisify } from "node:util";',
    "spawn(node, ['-e', 'console.log(process.argv.slice(2))']);",
  ],
  invalid: [
    { code: 'import { parseArgs } from "node:util";', errors },
    { code: 'import { parseArgs as parse, inspect } from "util";', errors },
    { code: "const [ref] = process.argv.slice(2);", errors },
    { code: "const port = Number(process.argv[2] ?? 9091);", errors },
    { code: 'if (process.argv.includes("--write")) write();', errors },
    { code: "const [, , file] = process.argv;", errors },
    { code: "await main(process.argv);", errors },
  ],
});
