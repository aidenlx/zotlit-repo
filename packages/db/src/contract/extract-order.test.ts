import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isInterfaceDeclaration } from "tsrs/ast";
import { API } from "tsrs/sync";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  ContractNamedType,
  ContractType,
} from "@zotlit/shared/template-contract";

import { ContractExtractor } from "#scripts/contract/extract.ts";

const IMPORTED = `export type Imp = "zz" | "aa" | "mm";
`;

const ROOT = `import type { Imp } from "./imported.ts";

type Kind = "c" | "b" | "a";
export type KindNoB = Exclude<Kind, "b">;
export type NN = NonNullable<"b" | "a" | null>;
type Gen<T> = T | "zeta";
export type GA = Gen<"beta" | "alpha">;
const Colors = { yellow: "#ff0", red: "#f00", blue: "#00f" } as const;
type Inner = "y" | "x";
interface AliasInProp { first: Inner; second: "c" }
interface BaseMap { z: "z1"; a: "a1" }
interface DerivedMap extends BaseMap { m: "m1"; b: "b1" }

export interface Root {
  excludeNamed: KindNoB;
  excludeInline: Exclude<Kind, "b">;
  nonNullable: NN;
  generic: GA;
  imported: Imp | "bb";
  arrayRef: Array<"b" | "a">;
  arrayReadonly: readonly ("b" | "a")[];
  arrayOrNull: ("b" | "a")[] | null;
  helper: (x?: string) => "b" | "a";
  constKeys: keyof typeof Colors;
  constValues: (typeof Colors)[keyof typeof Colors];
  aliasInLookup: AliasInProp[keyof AliasInProp];
  inheritedLookup: DerivedMap[keyof DerivedMap];
}
`;

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    target: "esnext",
    module: "esnext",
    moduleResolution: "bundler",
    noEmit: true,
    allowImportingTsExtensions: true,
    lib: ["esnext"],
    types: [],
  },
  include: ["./src/**/*.ts"],
});

let dir: string;
let types: Record<string, ContractNamedType>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "contract-order-"));
  const src = join(dir, "src");
  writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
  mkdirSync(src);
  writeFileSync(join(src, "imported.ts"), IMPORTED);
  writeFileSync(join(src, "root.ts"), ROOT);
  const tsconfig = join(dir, "tsconfig.json");
  using api = new API({ cwd: dir });
  const project = api
    .createSnapshot({ openProjects: [tsconfig] })
    .getConfiguredProject(tsconfig)!;
  const root = project.program
    .getSourceFile(join(src, "root.ts"))!
    .statements.filter(isInterfaceDeclaration)
    .find((statement) => statement.name.text === "Root")!;
  const extractor = new ContractExtractor(src, project);
  extractor.addRoot(root);
  types = extractor.types;
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function flat(type: ContractType | ContractNamedType): unknown[] {
  switch (type.kind) {
    case "union":
      return type.options.flatMap(flat);
    case "literal":
      return [type.value];
    case "primitive":
      return [type.type];
    case "array":
      return [flat(type.items)];
    case "helper":
      return flat(type.value);
    case "ref":
      return flat(types[type.name]!);
    default:
      return [type.kind];
  }
}

function member(name: string): unknown[] {
  const root = types.Root as Extract<ContractNamedType, { kind: "object" }>;
  return flat(root.members.find((entry) => entry.name === name)!.type);
}

describe("union order of the contract extractor", () => {
  it.each([
    ["excludeNamed", ["c", "a"]],
    ["excludeInline", ["c", "a"]],
    ["nonNullable", ["b", "a"]],
    ["generic", ["beta", "alpha", "zeta"]],
    ["imported", ["zz", "aa", "mm", "bb"]],
    ["arrayRef", [["b", "a"]]],
    ["arrayReadonly", [["b", "a"]]],
    ["arrayOrNull", [["b", "a"], "null"]],
    ["helper", ["b", "a"]],
    ["constKeys", ["yellow", "red", "blue"]],
    ["constValues", ["#ff0", "#f00", "#00f"]],
    ["aliasInLookup", ["y", "x", "c"]],
    ["inheritedLookup", ["m1", "b1", "z1", "a1"]],
  ])("lists %s in source order", (name, expected) => {
    expect(member(name)).toEqual(expected);
  });
});
