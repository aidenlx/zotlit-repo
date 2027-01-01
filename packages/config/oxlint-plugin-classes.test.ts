import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import { noTsPrivate } from "./oxlint-plugin-classes.ts";

RuleTester.describe = (name, fn) => {
  describe(name, fn);
};
RuleTester.it = (name, fn) => {
  it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const tsPrivate = [{ messageId: "tsPrivate" }];

tester.run("no-ts-private", noTsPrivate, {
  valid: [
    "class Store { #rows = new Map(); #load() { return this.#rows; } }",
    "class Cdp { private constructor() {} static open() { return new Cdp(); } }",
    "class Base { protected readonly name = 'base'; }",
    "class Page { readonly title = ''; public open() {} }",
  ],
  invalid: [
    { code: "class Store { private rows = new Map(); }", errors: tsPrivate },
    {
      code: "class Driver { private send(method: string) { return method; } }",
      errors: tsPrivate,
    },
    {
      code: "class Clock { private static now() { return 0; } }",
      errors: tsPrivate,
    },
    {
      code: "class View { private get size() { return 0; } }",
      errors: tsPrivate,
    },
    { code: "class Cache { private accessor hits = 0; }", errors: tsPrivate },
  ],
});
