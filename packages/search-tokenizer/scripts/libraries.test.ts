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

import { BINARIES, treeBuild } from "./libraries.ts";
import { packPins } from "./pack-pins.ts";
import { treeDigest } from "./source-digest.ts";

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
      `${folder} has no ${ENGINE}: it holds a local build of the Search Tokenizer, which has only the library of this computer. Get the Tokenizer Build of this tree with: ${COMMAND}`,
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
