import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  l10nArgsString,
  loggerCategory,
  prefGlobalFlag,
} from "./oxlint-plugin-zotero.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
tester.run("l10n-args-string", l10nArgsString, {
  valid: [
    'context.setL10nArgs(l10nArgs("zotlit-menu-item-update", { count }));',
    "context.setL10nArgs(JSON.stringify({ count }));",
  ],
  invalid: [
    {
      code: "context.setL10nArgs({ count });",
      errors: [{ messageId: "object" }],
    },
    {
      code: "context.setL10nArgs(args);",
      errors: [{ messageId: "object" }],
    },
  ],
});

tester.run("logger-category", loggerCategory, {
  valid: [
    'const logger = getLogger(["zotlit", "zotero", "cloud"]);',
    'export const logger = getLogger(["zotlit", "zotero"]);',
    'import { getLogger as logtapeLogger } from "@logtape/logtape";\nconst logger = logtapeLogger(["zotlit", "zotero", "cloud"]);',
    'import * as logtape from "@logtape/logtape";\nconst logger = logtape.getLogger(["zotlit", "zotero", "cloud"]);',
    'import { getLogger as other } from "other-logger";\nconst logger = other("cloud");',
  ],
  invalid: [
    {
      code: 'import { getLogger as logtapeLogger } from "@logtape/logtape";\nconst logger = logtapeLogger(["zotlit", "cloud"]);',
      errors: [{ messageId: "category" }],
    },
    {
      code: 'import * as logtape from "@logtape/logtape";\nconst logger = logtape.getLogger("zotlit");',
      errors: [{ messageId: "category" }],
    },
    {
      code: 'const CATEGORY = ["zotlit", "zotero", "cloud"];\nconst logger = getLogger(CATEGORY);',
      errors: [{ messageId: "category" }],
    },
    {
      code: 'const logger = getLogger(["zotlit", "cloud"]);',
      errors: [{ messageId: "category" }],
    },
    {
      code: 'const logger = getLogger("zotlit.zotero.cloud");',
      errors: [{ messageId: "category" }],
    },
    {
      code: "const logger = getLogger(category);",
      errors: [{ messageId: "category" }],
    },
    {
      code: "const logger = getLogger();",
      errors: [{ messageId: "category" }],
    },
  ],
});

tester.run("pref-global-flag", prefGlobalFlag, {
  valid: [
    'Zotero.Prefs.get("extensions.zotlit.notify", true);',
    'Zotero.Prefs.set("extensions.zotlit.notify", false, true);',
    'Zotero.Prefs.registerObserver("extensions.zotlit.notify", update, true);',
    'Zotero.Prefs.get("sync.storage.enabled");',
    "Zotero.Prefs.get(key, true);",
    'Services.prefs.getBoolPref("extensions.zotlit.notify");',
  ],
  invalid: [
    {
      code: 'Zotero.Prefs.get("extensions.zotlit.notify");',
      errors: [{ messageId: "global" }],
    },
    {
      code: 'globalThis.Zotero.Prefs.get("extensions.zotlit.notify");',
      errors: [{ messageId: "global" }],
    },
    {
      code: 'const { Prefs } = Zotero;\nPrefs.get("extensions.zotlit.notify", false);',
      errors: [{ messageId: "global" }],
    },
    {
      code: 'win.Zotero.Prefs.set("extensions.zotlit.notify", true);',
      errors: [{ messageId: "global" }],
    },
    {
      code: "Zotero.Prefs.clear(`extensions.zotlit.${name}`);",
      errors: [{ messageId: "global" }],
    },
    {
      code: 'Zotero.Prefs.registerObserver("extensions.zotlit.notify", update);',
      errors: [{ messageId: "global" }],
    },
  ],
});
