import type { PublishedPluginName } from "#shell/plugins";
// The publish of one Obsidian plugin version, from the source repository to
// the package store and the publish repository (ADR 0095):
//
//   build ─▶ pack ─▶ store ─▶ shell ─▶ check ─▶ commit ─▶ push ─▶ source tag
//
//   build       the host app's production build, with the docs site of the line
//   pack        the bundle package, as a tarball
//   store       put it in the package store, at the address of the source commit
//   shell       generate the shell and its lockfile, which name that address
//   check       install the shell from its lockfile in a clean folder, build it,
//               and compare main.js and styles.css with the host app's build
//   commit      the shell commit on the line's branch of the publish repository
//   push        the commit and the version tag, in one atomic push; the tag
//               starts the publish repository's release workflow
//   source tag  the same tag in the source repository, on the source commit
//
// Each step that reaches outside (store, push, source tag) is injected, so the
// same code runs in release.yml and in the dry run. Each step finds what an
// earlier run did and skips it: the same bytes in the store, a tag in the
// publish repository on the same tree, a source tag on the same commit. Other
// bytes in the store or a tag with other content stop the run, since a
// published version is not made again.
import { cp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "zx";

import { SOURCE_REPOSITORY } from "@zotlit/config/repositories";

import { DOCS_SITE_URL, releaseLine } from "./lines.ts";
import { prepareShellCommit } from "./publish-repo.ts";
import type { PublishRepoOptions, ShellCommit } from "./publish-repo.ts";

import {
  compareBuilds,
  describeBuilds,
  installAndBuild,
} from "#shell/build-check";
import { generateShell, lockShell } from "#shell/generate";
import { BUNDLE_PACKAGE_DIR, PUBLISHED_PLUGINS } from "#shell/plugins";

/** The tags of the source repository: read, and push one. */
export interface SourceTags {
  /** The commit `tag` names, or undefined when there is no such tag. */
  get(tag: string): Promise<string | undefined>;
  push(tag: string, commit: string): Promise<void>;
}

export interface ObsidianPublish {
  workspaceRoot: string;
  plugin: PublishedPluginName;
  version: string;
  /** The source repository commit the release is built from. */
  sourceCommit: string;
  /** A folder of this run's files; its old content is removed. */
  workDir: string;
  /** The host app's production build, with `env` set. */
  build: (env: { DOCS_SITE_URL: string }) => Promise<void>;
  /** The address of the bundle package in the package store. */
  bundleUrl: string;
  storeBundle: (tarball: string) => Promise<void>;
  publishRepo: PublishRepoOptions;
  pushShell: (shell: ShellCommit) => Promise<void>;
  sourceTags: SourceTags;
  say: (line: string) => void;
}

export interface ObsidianPublished {
  tarball: string;
  shell: ShellCommit;
  shellDir: string;
}

export async function publishObsidian(
  options: ObsidianPublish,
): Promise<ObsidianPublished> {
  const { workspaceRoot, version, workDir, bundleUrl, say } = options;
  const plugin = PUBLISHED_PLUGINS[options.plugin];
  const line = releaseLine(version);
  const appDir = join(workspaceRoot, plugin.app);
  const bundleDir = join(appDir, BUNDLE_PACKAGE_DIR);
  const step = (name: string) => say(`\n▸ ${name}`);
  await rm(workDir, { recursive: true, force: true });
  await mkdir(workDir, { recursive: true });

  step(`build: ${plugin.app}, docs site ${DOCS_SITE_URL[line]}`);
  await options.build({ DOCS_SITE_URL: DOCS_SITE_URL[line] });
  const built = JSON.parse(
    await readFile(join(bundleDir, "package.json"), "utf8"),
  ) as { name: string; version: string };
  if (built.name !== plugin.bundlePackage || built.version !== version) {
    throw new Error(
      `The build wrote ${built.name}@${built.version}, not ${plugin.bundlePackage}@${version}.`,
    );
  }

  step(`pack: ${plugin.bundlePackage}@${version}`);
  const packDir = join(workDir, "bundle");
  await mkdir(packDir, { recursive: true });
  await $({
    cwd: bundleDir,
    quiet: true,
  })`pnpm pack --pack-destination ${packDir}`;
  const packed = (await readdir(packDir)).find((file) => file.endsWith(".tgz"));
  if (!packed) throw new Error(`pnpm pack wrote no tarball into ${packDir}.`);
  const tarball = join(packDir, packed);
  say(tarball);

  step(`store: ${bundleUrl}`);
  await options.storeBundle(tarball);

  const shellDir = join(workDir, "shell");
  step(`shell: generate into ${shellDir}`);
  await generateShell({
    plugin: options.plugin,
    version,
    bundle: bundleUrl,
    outDir: shellDir,
    workspaceRoot,
  });
  await lockShell(shellDir);

  const buildDir = join(workDir, "build");
  step(`check: frozen install and build in ${buildDir}`);
  await cp(shellDir, buildDir, { recursive: true });
  await installAndBuild(buildDir);
  const builds = await compareBuilds(join(appDir, "dist"), buildDir);
  say(describeBuilds(builds));
  if (builds.some(({ app, shell }) => app !== shell)) {
    throw new Error(
      "The shell, installed from the package store, does not build the host app's main.js and styles.css.",
    );
  }

  step(`commit: the shell on ${options.publishRepo.remote}`);
  const shell = await prepareShellCommit({
    ...options.publishRepo,
    shellDir,
    version,
    line,
    message: `release: ${version}

The shell of ${plugin.bundlePackage}@${version}, generated from
${SOURCE_REPOSITORY}@${options.sourceCommit}.
`,
  });
  say(
    shell.state === "released"
      ? `The tag ${shell.tag} names this shell already, on ${shell.commit.slice(0, 12)}.`
      : `${shell.commit.slice(0, 12)} on ${shell.branch}, parents ${shell.parents.map((parent) => parent.slice(0, 12)).join(" ")}.`,
  );

  step(`push: ${shell.branch} and the tag ${shell.tag}`);
  if (shell.state === "released") {
    say("Pushed by an earlier run; nothing to push.");
  } else {
    await options.pushShell(shell);
  }

  step(`source tag: ${shell.tag} on ${options.sourceCommit.slice(0, 12)}`);
  await pushSourceTag({
    tags: options.sourceTags,
    tag: shell.tag,
    commit: options.sourceCommit,
    say,
  });
  return { tarball, shell, shellDir };
}

/**
 * Pushes `tag` on `commit` to the source repository; skips a tag that names
 * `commit` already and stops at one that names another commit.
 */
export async function pushSourceTag({
  tags,
  tag,
  commit,
  say,
}: {
  tags: SourceTags;
  tag: string;
  commit: string;
  say: (line: string) => void;
}): Promise<void> {
  const tagged = await tags.get(tag);
  if (tagged === commit) {
    say(`The source repository has ${tag} on this commit already.`);
    return;
  }
  if (tagged) {
    throw new Error(
      `The source repository has ${tag} on ${tagged.slice(0, 12)}, not on ${commit.slice(0, 12)}. Move or delete it by hand if that tag is wrong.`,
    );
  }
  await tags.push(tag, commit);
}
