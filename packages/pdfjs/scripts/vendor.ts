import { execFileSync } from "node:child_process";
import { cpSync, globSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

const BUILD_COMMAND = "npx gulp zotlit-dist";
const BUILD_OUTPUT = join("build", "zotlit");
const TAG_PATTERN = "v*-zotlit.*";
const BROWSER_PLATFORM =
  /\buserAgent(?:Data)?\b|\bnavigator\.platform\b|\{[^{}]*\bplatform\b[^{}]*\}\s*=\s*navigator\b/;
const DECODER_LICENSES = [
  "LICENSE_JBIG2",
  "LICENSE_PDFJS_JBIG2",
  "LICENSE_OPENJPEG",
  "LICENSE_PDFJS_OPENJPEG",
];

const packageRoot = resolve(import.meta.dirname, "..");
const callerDir = process.env.INIT_CWD ?? process.cwd();

function fail(message: string): never {
  console.error(`vendor: ${message}`);
  process.exit(1);
}

function vendor(forkDir: string) {
  function git(...args: string[]): string {
    return execFileSync("git", ["-C", forkDir, ...args], {
      encoding: "utf8",
    }).trim();
  }

  const lines = (output: string) => (output === "" ? [] : output.split("\n"));

  if (git("status", "--porcelain") !== "") {
    fail(`${forkDir} has uncommitted changes`);
  }

  const [tag] = lines(
    git(
      "tag",
      "--points-at",
      "HEAD",
      "--sort=-v:refname",
      "--list",
      TAG_PATTERN,
    ),
  );
  if (tag === undefined) {
    fail(`HEAD of ${forkDir} has no ${TAG_PATTERN} tag`);
  }

  const commit = git("rev-parse", "HEAD");
  const fork = git("remote", "get-url", "origin");
  const published = lines(
    git("ls-remote", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`),
  );
  if (!published.some((line) => line.startsWith(commit)))
    fail(
      `${fork} does not have ${commit} at the tag ${tag}. Run 'git -C ${forkDir} push origin ${tag}' first, so that each person can get the source of dist/.`,
    );

  const upstreamTag = tag.slice(0, tag.lastIndexOf("-zotlit."));
  if (git("tag", "--list", upstreamTag) === "")
    fail(
      `${forkDir} has no tag ${upstreamTag}. Run: git -C ${forkDir} fetch https://github.com/mozilla/pdf.js refs/tags/${upstreamTag}:refs/tags/${upstreamTag}`,
    );
  const branch =
    git("branch", "--show-current") ||
    lines(
      git(
        "for-each-ref",
        "--points-at",
        "HEAD",
        "--format=%(refname:short)",
        "refs/heads",
      ),
    )[0] ||
    null;
  const patches = lines(
    git("log", "--reverse", "--format=%H%x09%s", `${upstreamTag}..HEAD`),
  ).map((line) => {
    const [sha = "", subject = ""] = line.split("\t");
    return { sha, subject };
  });
  const modifiedFiles = lines(
    git("diff", "--name-only", upstreamTag, "HEAD"),
  ).sort();

  const buildDir = join(forkDir, BUILD_OUTPUT);
  for (const file of globSync("*.mjs", { cwd: buildDir }))
    if (BROWSER_PLATFORM.test(readFileSync(join(buildDir, file), "utf8")))
      fail(
        `${file} reads the platform from navigator, which reports a Mac on an iPad. Read FeatureTest.platform in the ZOTLIT build of the fork, and give it from createPdfEngine in packages/pdf-reader`,
      );

  const distDir = join(packageRoot, "dist");
  rmSync(distDir, { recursive: true, force: true });
  cpSync(buildDir, distDir, { recursive: true });

  cpSync(join(forkDir, "LICENSE"), join(packageRoot, "LICENSE"));
  for (const name of DECODER_LICENSES) {
    cpSync(join(buildDir, "wasm", name), join(packageRoot, name));
  }

  const provenance = {
    fork,
    branch,
    tag,
    commit,
    upstreamTag,
    patches,
    modifiedFiles,
    buildCommand: BUILD_COMMAND,
    vendoredAt: Temporal.Now.instant().toString({ smallestUnit: "second" }),
  };
  writeFileSync(
    join(packageRoot, "provenance.json"),
    `${JSON.stringify(provenance, null, 2)}\n`,
  );

  console.log(`vendor: copied ${tag} (${commit}) from ${forkDir}`);
}

await yargs(hideBin(process.argv))
  .scriptName("vendor.ts")
  .command(
    "$0 <fork>",
    "Copy the pdf.js-zotlit build from a local fork checkout into dist/",
    (y) =>
      y.positional("fork", {
        describe:
          "path to the pdf.js-zotlit checkout; a relative path resolves from the folder where you run pnpm",
        type: "string",
        demandOption: true,
      }),
    (argv) => vendor(resolve(callerDir, argv.fork)),
  )
  .epilogue(
    [
      'To change the fork: clone it, make a branch from the branch that provenance.json names, and change the source. `PDFJSDev.test("ZOTLIT")` marks code of our build only.',
      `Build it with '${BUILD_COMMAND}'. This script runs no build. To try the build before its tag, copy ${BUILD_OUTPUT} over dist/.`,
      `Then commit, add the next ${TAG_PATTERN} tag, push the branch and the tag, and run this script.`,
      `It refuses a fork with uncommitted changes, a fork HEAD with no ${TAG_PATTERN} tag, a tag that is not on the remote origin, and a build that reads the platform from navigator.`,
      `It replaces dist/ with <fork>/${BUILD_OUTPUT}, copies the fork LICENSE and ${DECODER_LICENSES.join(", ")} (from <fork>/${BUILD_OUTPUT}/wasm) to the package root, and writes provenance.json: fork URL, branch, tag, commit, upstream tag, patches, modified files, build command and time.`,
    ].join("\n"),
  )
  .strict()
  .version(false)
  .parse();
