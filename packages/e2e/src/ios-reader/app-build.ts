import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { xcodebuild, xcrun } from "./xcode.ts";

const execFileAsync = promisify(execFile);
const app = join(import.meta.dirname, "app");
/** All worktrees share it. Only the holder of the Simulator Slot writes in it. */
const cache = join(homedir(), "Library/Caches/zotlit-ios-reader");
const XCODEGEN = "xcodegen@2.49.1";
const BUILD_UNUSED_MS = 14 * 24 * 60 * 60 * 1000;

/** The release files of ionic-team/capacitor-swift-pm. xcodebuild can wait for minutes when SwiftPM fetches them. */
const CAPACITOR = {
  version: "8.7.2",
  sha256: {
    Capacitor:
      "00abd9bcb8ea74428ce3ded865b690c4f8f666bf5461c7df5b724a1f9f4b35e7",
    Cordova: "7f50e3c6223797a2e7da16cc24571cdc4533b80438dbb4dda5c4e7fa4aed73cb",
  },
} as const;

/** Makes `folder` with `fill`, and leaves nothing at its path when `fill` fails. */
async function makeOnce(
  folder: string,
  fill: (draft: string) => Promise<void>,
): Promise<string> {
  if (existsSync(folder)) return folder;
  const draft = `${folder}.draft`;
  await rm(draft, { recursive: true, force: true });
  await mkdir(draft, { recursive: true });
  await fill(draft);
  await rename(draft, folder);
  return folder;
}

async function capacitorFrameworks(signal: AbortSignal): Promise<string> {
  const { version, sha256 } = CAPACITOR;
  return makeOnce(join(cache, `capacitor-${version}`), async (draft) => {
    for (const [name, expected] of Object.entries(sha256)) {
      const file = `${name}.xcframework.zip`;
      const answer = await fetch(
        `https://github.com/ionic-team/capacitor-swift-pm/releases/download/${version}/${file}`,
        { signal },
      );
      if (!answer.ok)
        throw new Error(`The download of ${file} failed: ${answer.status}`);
      const body = new Uint8Array(await answer.arrayBuffer());
      const digest = createHash("sha256").update(body).digest("hex");
      if (digest !== expected)
        throw new Error(`${file} has sha256 ${digest}, not ${expected}`);
      const zip = join(draft, file);
      await writeFile(zip, body);
      await execFileAsync("ditto", ["-x", "-k", zip, draft], { signal });
      await rm(zip);
    }
  });
}

async function removeUnusedBuilds(): Promise<void> {
  const oldest = Temporal.Now.instant().epochMilliseconds - BUILD_UNUSED_MS;
  for (const name of await readdir(cache)) {
    const folder = join(cache, name);
    if (name.startsWith("build-") && (await stat(folder)).mtimeMs < oldest)
      await rm(folder, { recursive: true });
  }
}

/** The .xctestrun file of the built app and driver. It builds them when no earlier run did. */
export async function builtTestRun({
  evidence,
  signal,
}: {
  evidence: string;
  signal: AbortSignal;
}): Promise<string> {
  const entries = await readdir(app, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map(({ parentPath, name }) => join(parentPath, name))
    .toSorted();
  const sources = await Promise.all(
    files.map(async (path) => [
      path.slice(app.length),
      await readFile(path, "utf8"),
    ]),
  );
  const xcode = await xcrun([
    "xcodebuild",
    "-version",
    "-sdk",
    "iphonesimulator",
  ]);
  const key = createHash("sha256")
    .update(JSON.stringify([sources, CAPACITOR, XCODEGEN, xcode]))
    .digest("hex")
    .slice(0, 12);
  const products = await makeOnce(
    join(cache, `build-${key}`),
    async (draft) => {
      console.log("iOS Reader: building the app and the driver");
      await removeUnusedBuilds();
      const work = join(draft, "work");
      await cp(app, work, { recursive: true });
      await symlink(
        await capacitorFrameworks(signal),
        join(work, "Frameworks"),
      );
      await execFileAsync(
        "mise",
        ["x", XCODEGEN, "--", "xcodegen", "generate"],
        {
          cwd: work,
          signal,
        },
      );
      const logFile = join(evidence, "xcodebuild-build.log");
      const { ended } = xcodebuild(
        [
          "build-for-testing",
          "-quiet",
          "-project",
          join(work, "ReaderHarness.xcodeproj"),
          "-scheme",
          "ReaderHarness",
          "-destination",
          "generic/platform=iOS Simulator",
          "-derivedDataPath",
          join(work, "derived"),
          `ARCHS=${process.arch === "arm64" ? "arm64" : "x86_64"}`,
          "CODE_SIGNING_ALLOWED=NO",
        ],
        { logFile, signal },
      );
      const code = await ended;
      if (code !== 0)
        throw new Error(`xcodebuild ended with ${code}; see ${logFile}`);
      for (const entry of await readdir(join(work, "derived/Build/Products")))
        await rename(
          join(work, "derived/Build/Products", entry),
          join(draft, entry),
        );
      await rm(work, { recursive: true });
    },
  );
  const now = Temporal.Now.instant().epochMilliseconds / 1000;
  await utimes(products, now, now);
  const testRun = (await readdir(products)).find((entry) =>
    entry.endsWith(".xctestrun"),
  );
  if (!testRun) throw new Error(`${products} has no .xctestrun file`);
  return join(products, testRun);
}
