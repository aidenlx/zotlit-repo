import { execFileSync } from "node:child_process";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

export function copyWorkspace(source: string, copy: string, input: string) {
  if (existsSync(join(source, ".git"))) {
    execFileSync(
      "git",
      ["clone", "--quiet", "--shared", "--no-checkout", source, copy],
      { stdio: "pipe" },
    );
    execFileSync("git", ["read-tree", "HEAD"], { cwd: copy, stdio: "pipe" });
  } else {
    mkdirSync(copy);
  }

  const skip = new Set([".git", ".scratch", ".turbo", ".vite", ".vite-temp"]);
  const original = realpathSync(input);
  let copiedFile: string | undefined;
  for (const entry of readdirSync(source)) {
    if (skip.has(entry)) continue;
    cpSync(join(source, entry), join(copy, entry), {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      filter: (from, to) => {
        const name = basename(from);
        if (name === ".pnpm" && basename(dirname(from)) === "node_modules") {
          symlinkSync(from, to, "junction");
          return false;
        }
        if (skip.has(name)) return false;
        if (from === original) copiedFile = to;
        return true;
      },
    });
  }
  if (copiedFile === undefined)
    throw new Error(`The workspace copy does not include ${input}.`);
  return copiedFile;
}
