import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { noMessageMatch } from "./oxlint-plugin-errors.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const errors = [{ messageId: "messageMatch" }];

tester.run("no-message-match", noMessageMatch, {
  valid: [
    "if (typeof error.message === 'string') show(error.message)",
    "const text = error.message",
    "logger.warn(error.message)",
    "if (message.endsWith(' list')) done()",
    "if (error.code === 'ENOENT') skip()",
    "effect.pipe(Effect.catchTag('FileExists', () => Effect.succeed(false)))",
    "expect(error.message).toBe('File already exists.')",
    "pattern.test(error.name)",
    "const text = error.message; logger.warn(text)",
    "const { message } = error; show(message)",
    "const text = error.message; function inner(text) { return text === 'x' }",
    "switch (error.name) { case 'AbortError': skip() }",
    "if (error.message === undefined) skip()",
    "show(error.message.trim())",
    "let text; text = error.name; if (text === 'x') skip()",
    "if (String(error).includes('x')) skip()",
    "if (null != error.message) show(error.message)",
    "const text = error.message; if (text === null) skip()",
    "function restates({ message, hint }) { return message.endsWith(hint) }",
  ],
  invalid: [
    { code: "if (error.message === 'File already exists.') skip()", errors },
    { code: "if ('x' !== error.message) skip()", errors },
    { code: "if (error?.message === 'x') skip()", errors },
    { code: "if (error.message.includes('does not exist')) skip()", errors },
    { code: "if (error.message.startsWith('File name')) skip()", errors },
    { code: "if (error.message.endsWith('!')) skip()", errors },
    { code: "if (error.message.match(/exists/)) skip()", errors },
    { code: "if (error.message?.includes('x')) skip()", errors },
    { code: "if (/already exists/.test(error.message)) skip()", errors },
    { code: "if (/already exists/.exec(error.message)) skip()", errors },
    { code: "if (error.message.indexOf('exists') >= 0) skip()", errors },
    { code: "if (error.message.search(/exists/) >= 0) skip()", errors },
    { code: "if (known.includes(error.message)) skip()", errors },
    { code: "switch (error.message) { case 'x': skip() }", errors },
    { code: "if (error.message.toLowerCase().includes('x')) skip()", errors },
    { code: "if (error.message.trim() === 'x') skip()", errors },
    { code: "if (error?.message?.trim().startsWith('x')) skip()", errors },
    {
      code: "let text; text = error.message; if (text === 'x') skip()",
      errors,
    },
    { code: "const text = error.message; if (text === 'x') skip()", errors },
    {
      code: "const text = error?.message; if (text.includes('x')) skip()",
      errors,
    },
    {
      code: "const text = error instanceof Error ? error.message : String(error); if (/x/.test(text)) skip()",
      errors,
    },
    {
      code: "const text = error.message ?? ''; switch (text) { case 'x': skip() }",
      errors,
    },
    { code: "const { message } = error; if (message === 'x') skip()", errors },
    {
      code: "const { message: text = '' } = error; if (text.startsWith('x')) skip()",
      errors,
    },
    {
      code: "try { run() } catch ({ message }) { if (message === 'x') skip() }",
      errors,
    },
    {
      code: "const text = error.message; const same = () => text === 'x'",
      errors,
    },
  ],
});
