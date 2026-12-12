import type { PublishedPluginName } from "#shell/plugins";
import { cp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { $ } from "zx";

import { SOURCE_REPOSITORY } from "@zotlit/config/repositories";

import { NPM_DIST_TAG, releaseBuildEnv, releaseLine } from "./lines.ts";
import type { PublishRepoOptions, ShellCommit } from "./publish-repo.ts";
import { prepareShellCommit } from "./publish-repo.ts";
import type { Registry } from "./registry.ts";
import { NPM_REGISTRY } from "./registry.ts";
import { tarballDifferences } from "./tarball.ts";

import { publishedBundleReports } from "#bundle-gate";
import {
  compareBuilds,
  describeBuilds,
  installAndBuild,
} from "#shell/build-check";
import { generateShell, lockShell, scopeRegistryNpmrc } from "#shell/generate";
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
  registry: Registry;
  publishPackage: (tarball: string, distTag: string) => Promise<void>;
  publishRepo: PublishRepoOptions;
  pushShell: (shell: ShellCommit) => Promise<void>;
  sourceTags: SourceTags;
  registryWait?: { timeoutMs: number; intervalMs: number };
  lockRetryMs?: number;
  say: (line: string) => void;
}

export interface ObsidianPublished {
  tarball: string;
  shell: ShellCommit;
  shellDir: string;
}

const LOCK_ATTEMPTS = 3;

export async function publishObsidian(
  options: ObsidianPublish,
): Promise<ObsidianPublished> {
  const { workspaceRoot, version, workDir, registry, say } = options;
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
  const packDir = join(workDir, "npm");
  await mkdir(packDir, { recursive: true });
  await $({
    cwd: bundleDir,
    quiet: true,
  })`pnpm pack --pack-destination ${packDir}`;
  const packed = (await readdir(packDir)).find((file) => file.endsWith(".tgz"));
  if (!packed) throw new Error(`pnpm pack wrote no tarball into ${packDir}.`);
  const tarball = join(packDir, packed);
  say(tarball);

  step(
    `npm: ${plugin.bundlePackage}@${version}, dist-tag ${NPM_DIST_TAG[line]}`,
  );
  const published = await registry.tarball(plugin.bundlePackage, version);
  if (published) {
    const differences = await tarballDifferences(
      published,
      await readFile(tarball),
      join(workDir, "compare"),
    );
    if (differences.length > 0) {
      throw new Error(
        `${registry.url} has ${plugin.bundlePackage}@${version} with other files than this build: ${differences.join(", ")}. A published version is not made again: release a new version.`,
      );
    }
    say(
      `${registry.url} has this version with the same files; it is not published again.`,
    );
  } else {
    await options.publishPackage(tarball, NPM_DIST_TAG[line]);
  }

  step(
    `registry: wait until ${registry.url} serves ${plugin.bundlePackage}@${version}`,
  );
  await registry.waitFor(plugin.bundlePackage, version, options.registryWait);

  const shellDir = join(workDir, "shell");
  step(`shell: generate into ${shellDir}, lockfile from ${registry.url}`);
  await generateShell({
    plugin: options.plugin,
    version,
    outDir: shellDir,
    workspaceRoot,
  });
  const standIn = registry.url === NPM_REGISTRY ? undefined : registry.url;
  for (let attempt = 1; ; attempt++) {
    try {
      await lockShell(shellDir, {
        plugin: options.plugin,
        ...(standIn ? { registry: standIn } : {}),
      });
      break;
    } catch (error) {
      if (attempt >= LOCK_ATTEMPTS) throw error;
      say(`The lockfile did not resolve (attempt ${attempt}); trying again.`);
      await delay(options.lockRetryMs ?? 30_000);
    }
  }

  const buildDir = join(workDir, "build");
  step(`check: frozen install and build in ${buildDir}`);
  await cp(shellDir, buildDir, { recursive: true });
  await installAndBuild(
    buildDir,
    standIn ? { npmrc: scopeRegistryNpmrc(options.plugin, standIn) } : {},
  );
  const builds = await compareBuilds(
    join(appDir, "dist"),
    buildDir,
    plugin.profile.builtFiles,
  );
  say(describeBuilds(builds));
  if (builds.some(({ app, shell }) => app !== shell)) {
    throw new Error(
      `The shell, installed from the registry, does not build the host app's ${plugin.profile.builtFiles.join(" and ")}.`,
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

  step(
    `push: ${shell.movesMain ? `${shell.branch}, main` : shell.branch} and the tag ${shell.tag}`,
  );
  if (shell.state === "released") {
    say("Pushed by an earlier run; nothing to push.");
  } else {
    await options.pushShell(shell);
  }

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
