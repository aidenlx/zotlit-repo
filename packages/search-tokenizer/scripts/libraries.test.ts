import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BINARIES, treeBuild, undeclaredRead } from "./libraries.ts";
import { packPins } from "./pack-pins.ts";
import { REPOSITORY_ROOT, treeDigest } from "./source-digest.ts";

const OTHER = "b".repeat(64);
const MANIFEST = { version: "1.0.0", packEntries: {} };
const ENGINE = "sqlite-engine.wasm";
const COMMAND = "node packages/search-tokenizer/scripts/tokenizer-build.ts";

let root: string;
let folder: string;
let copies: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zotlit-tree-build-"));
  folder = join(root, "libraries");
  copies = join(root, "copies");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function holding(
  directory: string,
  digest: string,
  { local = false }: { readonly local?: boolean } = {},
) {
  mkdirSync(directory, { recursive: true });
  const files = local ? [BINARIES[0]!.file] : BINARIES.map(({ file }) => file);
  for (const file of files)
    writeFileSync(join(directory, file), `${file} of ${digest}`);
  writeFileSync(
    join(directory, "SHA256SUMS"),
    files
      .map((file) => `${sha256(`${file} of ${digest}`)}  ${file}\n`)
      .join(""),
  );
  writeFileSync(join(directory, "SOURCE_DIGEST"), `${digest}\n`);
  if (local) writeFileSync(join(directory, "LOCAL"), "built here\n");
  else {
    writeFileSync(join(directory, "RUN"), "run\n");
    writeFileSync(join(directory, "REVISION"), "revision\n");
  }
}

describe("a Turbo task that reads the Tokenizer Build", () => {
  const dependsOn = ["transit", "@zotlit/search-tokenizer#libraries"];
  const globs = ["$TURBO_ROOT$/packages/search-tokenizer/libraries/**"];
  const inputs = ["$TURBO_DEFAULT$", { mode: "jit", globs }];

  function read(tasks: object | undefined, env: NodeJS.ProcessEnv = {}) {
    if (tasks !== undefined)
      writeFileSync(join(root, "turbo.json"), JSON.stringify({ tasks }));
    return undeclaredRead({
      TURBO_HASH: "0123456789abcdef",
      npm_lifecycle_event: "test",
      npm_package_json: join(root, "package.json"),
      ...env,
    });
  }

  it("reads it when the task declares the dependency and the jit input", () => {
    expect(read({ test: { dependsOn, inputs } })).toBeUndefined();
  });

  it("reads a turbo.json that holds a comment", () => {
    writeFileSync(
      join(root, "turbo.json"),
      `{ // why\n "tasks": ${JSON.stringify({ test: { dependsOn, inputs } })} }`,
    );
    expect(read(undefined)).toBeUndefined();
  });

  it("reads it outside Turbo, which caches nothing", () => {
    expect(read(undefined, { TURBO_HASH: undefined })).toBeUndefined();
  });

  it("reads it in a root task, which only loads the configs of the apps", () => {
    expect(
      read(undefined, {
        npm_lifecycle_event: "lint:test-gates",
        npm_package_json: join(REPOSITORY_ROOT, "package.json"),
      }),
    ).toBeUndefined();
  });

  const dependency =
    'add "@zotlit/search-tokenizer#libraries" to its dependsOn';
  const input =
    '{"mode":"jit","globs":["$TURBO_ROOT$/packages/search-tokenizer/libraries/**"]} to its inputs';
  it.each([
    ["a package with no turbo.json", undefined, `${dependency} and ${input}`],
    [
      "another task that declares both",
      { build: { dependsOn, inputs } },
      `${dependency} and ${input}`,
    ],
    ["no input", { test: { dependsOn } }, `add ${input}`],
    [
      "an input that Turbo hashes before the dependency runs",
      { test: { dependsOn, inputs: globs } },
      `add ${input}`,
    ],
    ["no dependency", { test: { inputs } }, dependency],
  ])("refuses it with %s, and names the fix", (_, tasks, fix) => {
    const refusal = read(tasks);
    expect(refusal).toContain(
      'The Turbo task "test" reads the Tokenizer Build',
    );
    expect(refusal?.endsWith(`In ${join(root, "turbo.json")}, ${fix}`)).toBe(
      true,
    );
  });
});

describe("the reader of the Tokenizer Build of the tree", () => {
  it("reads a folder that holds the Tokenizer Build of the tree's source digest", () => {
    holding(folder, treeDigest());
    const tree = treeBuild({ directory: folder, copies });
    expect(tree.build?.digest).toBe(treeDigest());
    expect(tree.file(ENGINE)).toBe(join(folder, ENGINE));
    expect(
      packPins(MANIFEST, { tree, tokenizerVersion: 3 })["sqlite-engine"],
    ).toEqual({
      version: "1.0.0",
      sha256: sha256(`${ENGINE} of ${treeDigest()}`),
      tokenizerVersion: 3,
    });
    expect(
      packPins(MANIFEST, { tree, tokenizerVersion: 3 })["native-darwin-arm64"],
    ).toEqual({
      version: "1.0.0",
      sha256: sha256(`native-darwin-arm64.node of ${treeDigest()}`),
    });
  });

  it("places the local copy of the tree's digest when the folder holds another digest's build, with no network", () => {
    holding(folder, OTHER);
    holding(join(copies, treeDigest()), treeDigest());
    const tree = treeBuild({ directory: folder, copies });
    expect(tree.build).toMatchObject({ digest: treeDigest(), local: false });
    expect(readFileSync(tree.file(ENGINE), "utf8")).toBe(
      `${ENGINE} of ${treeDigest()}`,
    );
  });

  it("places the copy of a local build of the tree's digest when no copy of the store's build exists", () => {
    holding(folder, OTHER);
    holding(join(copies, `${treeDigest()}.local`), treeDigest(), {
      local: true,
    });
    const tree = treeBuild({ directory: folder, copies });
    expect(tree.build).toMatchObject({ digest: treeDigest(), local: true });
    expect(tree.find(ENGINE)).toBeNull();
    expect(() => tree.file(ENGINE)).toThrow(
      `${folder} has no ${ENGINE}: it holds a local build, which has only the libraries of this computer. Get the Tokenizer Build of this tree with: ${COMMAND}`,
    );
  });

  it("refuses a folder that holds another digest's build when no local copy of the tree's digest exists, and names both digests and the command", () => {
    holding(folder, OTHER);
    expect(() => treeBuild({ directory: folder, copies })).toThrow(
      `${folder} holds the Tokenizer Build of the source digest ${OTHER}, and the source digest of this tree is ${treeDigest()}. Get the Tokenizer Build of this tree with: ${COMMAND}`,
    );
  });

  it("gives no build for a folder without a Tokenizer Build, and names the command for a file", () => {
    holding(join(copies, treeDigest()), treeDigest());
    const tree = treeBuild({ directory: folder, copies });
    expect(tree.build).toBeNull();
    expect(tree.find(ENGINE)).toBeNull();
    expect(() => tree.file(ENGINE)).toThrow(
      `${folder} has no ${ENGINE}: it holds no Tokenizer Build. Get the Tokenizer Build of this tree with: ${COMMAND}`,
    );
    expect(packPins(MANIFEST, { tree, tokenizerVersion: 3 })).toEqual({});
  });
});
