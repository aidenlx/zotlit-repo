import { describe, expect, it } from "vitest";

import { bareVariables, undefinedVariables } from "./css-variables.ts";

const names = (path: string, text: string, host: string[] = []) =>
  undefinedVariables([{ path, text }], host).map(({ name }) => name);

describe("undefinedVariables", () => {
  it("reports a read of an undefined variable in CSS and in both Tailwind forms", () => {
    const files = [
      { path: "a.css", text: "/* var(--c) */\n.a {\n  color: var(--x);\n}" },
      { path: "b.tsx", text: 'cn("zt:hover:bg-(--y) zt:text-(length:--z)")' },
    ];
    expect(undefinedVariables(files, ["--host"])).toEqual([
      { path: "a.css", line: 3, name: "--x" },
      { path: "b.tsx", line: 1, name: "--y" },
      { path: "b.tsx", line: 1, name: "--z" },
    ]);
  });

  it("accepts a variable of the host and a read with a fallback", () => {
    const text = 'cn("zt:bg-(--host) zt:p-[var(--theme,4px)]")';
    expect(names("a.tsx", text, ["--host"])).toEqual([]);
  });

  it.each([
    ["a class", 'cn("zt:[--own:1px]")'],
    ["a style object", '({ "--own": "1px" })'],
    ["setProperty", 'el.style.setProperty("--own", "1px")'],
    ["a style attribute", "({ style: `--own: ${size}` })"],
  ])("accepts a variable that %s defines in another file", (_, text) => {
    const read = { path: "a.css", text: ".a { top: var(--own) }" };
    expect(undefinedVariables([read, { path: "b.tsx", text }], [])).toEqual([]);
  });

  it.each([
    ["a comment", '// `--own` and { "--own": 1 }'],
    ["a string that is no key", 'const name = tall ? "--own" : "--other"'],
  ])("takes no definition from %s", (_, text) => {
    const code = `${text}\ncn("zt:p-(--own)")`;
    expect(names("a.tsx", code)).toEqual(["--own"]);
  });

  it("reports a read with an empty fallback", () => {
    expect(names("a.css", ".a { top: var(--x,) }")).toEqual(["--x"]);
  });

  it("takes neither a @theme name nor getPropertyValue as a definition", () => {
    const theme =
      "@theme inline reference {\n  --cursor-a: x;\n  @keyframes k { from { color: red } }\n  --cursor-b: y;\n}\n.a { cursor: var(--cursor-b) }";
    expect(names("a.css", theme)).toEqual(["--cursor-b"]);
    const code = 'cs.getPropertyValue("--own"); cn("zt:p-(--own)")';
    expect(names("a.tsx", code)).toEqual(["--own"]);
  });
});

describe("bareVariables", () => {
  it("reports a variable in square brackets without var()", () => {
    const text = 'cn("zt:[--x:1px] zt:bg-[--x] zt:p-[var(--x)]")';
    expect(bareVariables([{ path: "a.tsx", text }])).toEqual([
      { path: "a.tsx", line: 1, name: "--x" },
    ]);
  });
});
