import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type { ChangedFile } from "../src/lib/preview-pages.ts";
import {
  changedMessageKeys,
  planPreview,
  previewComment,
} from "../src/lib/preview-pages.ts";

const root = resolve(import.meta.dirname, "../../..");
const git = (args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

const statuses: Record<string, ChangedFile["status"]> = {
  A: "added",
  M: "modified",
  D: "deleted",
};

function changedFiles(base: string): ChangedFile[] {
  return git([
    "diff",
    "--name-status",
    "--no-renames",
    base,
    "HEAD",
    "--",
    "apps/docs",
    "messages",
  ])
    .split("\n")
    .filter(Boolean)
    .map((row) => {
      const [status = "M", path = ""] = row.split("\t");
      return { path, status: statuses[status[0] ?? "M"] ?? "modified" };
    });
}

function messagesAt(rev: string, file: string): Record<string, unknown> {
  try {
    return JSON.parse(git(["show", `${rev}:${file}`])) as Record<
      string,
      unknown
    >;
  } catch {
    return {};
  }
}

function plan(base: string) {
  const files = changedFiles(base);
  const messages = files
    .filter(
      ({ path }) => path.startsWith("messages/") && path.endsWith(".json"),
    )
    .flatMap(({ path }) =>
      changedMessageKeys(
        path.slice("messages/".length, -".json".length),
        messagesAt(base, path),
        messagesAt("HEAD", path),
      ),
    );
  return planPreview(files, messages);
}

const baseOption = {
  describe:
    "The commit the changes are measured from: the base of the pull request",
  type: "string",
  demandOption: true,
} as const;

await yargs(hideBin(process.argv))
  .scriptName("preview-pages.ts")
  .usage(
    "$0 <command>\n\nList the pages of the docs site that the changes since --base touch, for the pull request preview.",
  )
  .command(
    "plan",
    "print the pages and whether they need screenshots, as JSON",
    (args) => args.option("base", baseOption),
    ({ base }) => {
      console.log(JSON.stringify(plan(base)));
    },
  )
  .command(
    "comment",
    "print the Markdown comment of the preview",
    (args) =>
      args
        .option("base", baseOption)
        .option("line", {
          choices: ["beta", "production"] as const,
          demandOption: true,
        })
        .option("preview-url", { type: "string", demandOption: true })
        .option("commit", { type: "string", demandOption: true })
        .option("screenshots-url", { type: "string" }),
    ({ base, line, previewUrl, commit, screenshotsUrl }) => {
      console.log(
        previewComment({
          plan: plan(base),
          line,
          previewUrl,
          commit,
          screenshotsUrl,
        }),
      );
    },
  )
  .demandCommand(1)
  .strict()
  .version(false)
  .parse();
