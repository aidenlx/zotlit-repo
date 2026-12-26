import type { PublishedPluginName } from "#shell/plugins";
import { cp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "zx";

import { SOURCE_REPOSITORY } from "@zotlit/config/repositories";

import { releaseBuildEnv, releaseLine } from "./lines.ts";
import type {
  PublishRepoOptions,
  ShellCommit,
  ShellRefs,
} from "./publish-repo.ts";
import { prepareShellCommit } from "./publish-repo.ts";

import { publishedBundleReports } from "#bundle-gate";
import {
  compareBuilds,
  describeBuilds,
  installAndBuild,
} from "#shell/build-check";
import { generateShell, lockShell } from "#shell/generate";
import { BUNDLE_PACKAGE_DIR, PUBLISHED_PLUGINS } from "#shell/plugins";

export interface SourceTags {
  get(tag: string): Promise<string | undefined>;
  push(tag: string, commit: string): Promise<void>;
}

export interface ObsidianPublish {
  workspaceRoot: string;
  plugin: PublishedPluginName;
  version: string;
  sourceCommit: string;
  sourceTag: string;
  workDir: string;
  build: (env: ReturnType<typeof releaseBuildEnv>) => Promise<void>;
  bundleUrl: string;
  storeBundle: (tarball: string) => Promise<void>;
  publishRepo: PublishRepoOptions;
  pushShell: (shell: ShellCommit, refs: ShellRefs) => Promise<void>;
  waitForRelease: (tag: string) => Promise<void>;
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

  const env = releaseBuildEnv(options.plugin, line);
  step(
    `build: ${plugin.app}, docs site ${env.DOCS_SITE_URL}, cloud line ${env.ZOTLIT_CLOUD_LINE || "none"}`,
  );
  await options.build(env);
  const built = JSON.parse(
    await readFile(join(bundleDir, "package.json"), "utf8"),
  ) as { name: string; version: string };
  if (built.name !== plugin.bundlePackage || built.version !== version) {
    throw new Error(
      `The build wrote ${built.name}@${built.version}, not ${plugin.bundlePackage}@${version}.`,
    );
  }

  step(`check: the bundle gate on ${plugin.app}/dist, ${line} line`);
  const failures = (
    await publishedBundleReports({
      name: options.plugin,
      plugin,
      appDir,
      line,
    })
  ).flatMap((report) => report.failures);
  if (failures.length > 0) {
    throw new Error(
      `The bundle gate refuses this build:\n${failures.join("\n")}`,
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
  const builds = await compareBuilds(
    join(appDir, "dist"),
    buildDir,
    plugin.profile.builtFiles,
  );
  say(describeBuilds(builds));
  if (builds.some(({ app, shell }) => app !== shell)) {
    throw new Error(
      `The shell, installed from the package store, does not build the host app's ${plugin.profile.builtFiles.join(" and ")}.`,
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
    shell.state !== "ready"
      ? `The tag ${shell.tag} names this shell already, on ${shell.commit.slice(0, 12)}.`
      : `${shell.commit.slice(0, 12)} on ${shell.branch}, parents ${shell.parents.map((parent) => parent.slice(0, 12)).join(" ")}.`,
  );

  await pushShell({ ...options, repository: plugin.repository, shell, step });

  step(
    `source tag: ${options.sourceTag} on ${options.sourceCommit.slice(0, 12)}`,
  );
  await pushSourceTag({
    tags: options.sourceTags,
    tag: options.sourceTag,
    commit: options.sourceCommit,
    say,
  });
  return { tarball, shell, shellDir };
}

export async function pushShell({
  repository,
  shell,
  pushShell: push,
  waitForRelease,
  step,
  say,
}: Pick<ObsidianPublish, "pushShell" | "waitForRelease" | "say"> & {
  repository: string;
  shell: ShellCommit;
  step: (name: string) => void;
}): Promise<void> {
  const { branch, tag } = shell;
  if (shell.state === "released") {
    step(`push: ${branch} and the tag ${tag}`);
    say("Pushed by an earlier run; nothing to push.");
    return;
  }
  if (!shell.branchWaits) {
    step(
      `push: ${shell.movesMain ? `${branch}, main` : branch} and the tag ${tag}`,
    );
    await push(shell, "all");
    if (shell.firstRelease) say(firstReleaseWarning(repository, tag));
    return;
  }
  if (shell.state === "ready") {
    step(`push: the tag ${tag}`);
    await push(shell, "tag");
  }
  step(`wait: the public release ${tag}`);
  await waitForRelease(tag);
  step(`push: ${branch}, so that Obsidian offers ${tag}`);
  await push(shell, "branch");
}

function firstReleaseWarning(repository: string, tag: string): string {
  const pushTagAgain = [
    'cd "$(mktemp -d)"',
    `git clone --bare https://github.com/${repository}.git .`,
    `git push origin :refs/tags/${tag}`,
    `git push origin refs/tags/${tag}`,
  ].join(" && ");
  return `::warning title=First release into ${repository}::This is the first release into ${repository}, and GitHub may start no "Plugin release" run for its first push. If https://github.com/${repository}/actions shows no "Plugin release" run for ${tag} within a few minutes, push the tag again: ${pushTagAgain}`;
}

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
