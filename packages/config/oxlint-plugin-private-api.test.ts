import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { guardedMember, noUnknownCast } from "./oxlint-plugin-private-api.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

tester.run("no-unknown-cast", noUnknownCast, {
  valid: [
    "const field = el as HTMLInputElement",
    "const chooser = suggest.suggestions?.forceSetSelectedItem",
    "const raw = value as unknown",
  ],
  invalid: [
    {
      code: "const chooser = (suggest as unknown as { chooser: Chooser }).chooser",
      errors: [{ messageId: "unknownCast" }],
    },
  ],
});

const options = [{ modules: ["**/guarded/*.ts"] }];

const guarded = (code: string, count = 1) => ({
  code,
  options,
  errors: Array.from({ length: count }, () => ({ messageId: "guardedMember" })),
});

tester.run("guarded-member", guardedMember, {
  valid: [
    { code: "const creator = registry.embedByExtension.pdf", options },
    { code: "ctx.getSectionInfo(el)", options },
    { code: 'const key = "embed" + "Registry"', options },
    {
      code: "const { replaceCode } = ctx",
      options,
      filename: "/repo/guarded/block-write.ts",
    },
  ],
  invalid: [
    guarded('app.embedRegistry?.registerExtension("x", creator)'),
    guarded('app["embedRegistry"]'),
    guarded('const registry: unknown = Reflect.get(app, "embedRegistry")'),
    guarded("const registry = Reflect.get(app, `embedRegistry`)"),
    guarded("const { replaceCode } = ctx", 2),
    guarded('ctx?.replaceCode?.("next")'),
    guarded('if ("replaceCode" in ctx) run()'),
    guarded("interface Ctx { replaceCode?: (code: string) => void }"),
  ],
});
