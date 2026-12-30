import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { build } from "vite";

const run = promisify(execFile);

export interface Upstream {
  readonly repository: `${string}/${string}`;
  readonly commit: string;
  readonly paths: readonly string[];
}

export interface UpstreamPackage {
  readonly description: string;
  readonly upstreamByFolder: Readonly<Record<string, Upstream>>;
  readonly dataFolders: readonly string[];
  readonly pathByImportPrefix: Readonly<Record<string, string>>;
  readonly entries: readonly string[];
  readonly upstreamPathByPackedFile: Readonly<Record<string, string>>;
}

export async function packUpstreamPackage(
  name: string,
  {
    recipe,
    source,
    output,
  }: {
    readonly recipe: UpstreamPackage;
    readonly source: string;
    readonly output: string;
  },
): Promise<string> {
  const work = await mkdtemp(
    join(await realpath(tmpdir()), "zotlit-upstream-"),
  );
  try {
    const tree = join(work, "tree");
    const stage = join(work, "package");
    await cp(source, tree, { recursive: true });
    await Promise.all(
      Object.entries(recipe.upstreamByFolder).map(([folder, upstream]) =>
        fetchUpstream(upstream, join(tree, folder)),
      ),
    );
    await mkdir(stage);
    for (const folder of recipe.dataFolders)
      await cp(join(tree, folder), join(stage, folder), { recursive: true });
    for (const entry of recipe.entries) {
      await bundleEntry(entry, { recipe, tree, stage });
      await cp(join(tree, `${entry}.d.ts`), join(stage, `${entry}.d.ts`));
    }
    await cp(join(tree, "NOTICE"), join(stage, "NOTICE"));
    for (const [file, path] of Object.entries(recipe.upstreamPathByPackedFile))
      await cp(join(tree, path), join(stage, file));
    await writeFile(
      join(stage, "package.json"),
      `${JSON.stringify(manifestOf(name, recipe), null, 2)}\n`,
    );
    const packed = join(work, "packed");
    await run("pnpm", ["pack", "--pack-destination", packed], { cwd: stage });
    const [tarball] = await readdir(packed);
    await mkdir(output, { recursive: true });
    const file = join(output, `${name}.tgz`);
    await cp(join(packed, tarball!), file);
    return file;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function fetchUpstream(
  { repository, commit, paths }: Upstream,
  dir: string,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const git = (...args: string[]) => run("git", args, { cwd: dir });
  await git("init", "--quiet");
  await git("remote", "add", "origin", `https://github.com/${repository}.git`);
  await git(
    "sparse-checkout",
    "set",
    "--no-cone",
    ...paths.map((path) => `/${path}`),
  );
  await git("fetch", "--depth=1", "--filter=blob:none", "origin", commit);
  await git("checkout", "--quiet", commit);
  await rm(join(dir, ".git"), { recursive: true });
}

async function bundleEntry(
  entry: string,
  {
    recipe,
    tree,
    stage,
  }: {
    readonly recipe: UpstreamPackage;
    readonly tree: string;
    readonly stage: string;
  },
): Promise<void> {
  await build({
    configFile: false,
    logLevel: "warn",
    root: tree,
    resolve: {
      alias: Object.fromEntries(
        Object.entries(recipe.pathByImportPrefix).map(([find, path]) => [
          find,
          join(tree, path),
        ]),
      ),
    },
    ssr: { noExternal: true },
    build: {
      ssr: join(tree, `${entry}.js`),
      outDir: stage,
      emptyOutDir: false,
      copyPublicDir: false,
      minify: false,
      target: "esnext",
      rolldownOptions: {
        cwd: tree,
        output: {
          entryFileNames: `${entry}.js`,
          chunkFileNames: `chunks/${entry}/[name].js`,
        },
      },
    },
  });
}

function versionOfPins(recipe: UpstreamPackage): string {
  const pins = Object.values(recipe.upstreamByFolder).map(
    ({ commit }) => `g${commit.slice(0, 12)}`,
  );
  return `0.0.0-${pins.join(".")}`;
}

function manifestOf(name: string, recipe: UpstreamPackage) {
  return {
    name: `@zotlit/${name}`,
    version: versionOfPins(recipe),
    description: recipe.description,
    license: "SEE LICENSE IN NOTICE",
    repository: {
      type: "git",
      url: "git+https://github.com/aidenlx/zotlit-repo.git",
      directory: `packages/scripts/upstream/${name}`,
    },
    type: "module",
    exports: {
      ...Object.fromEntries(
        recipe.entries.map((entry) => [
          `./${entry}`,
          { types: `./${entry}.d.ts`, default: `./${entry}.js` },
        ]),
      ),
      ...Object.fromEntries(
        recipe.dataFolders.map((folder) => [`./${folder}/*`, `./${folder}/*`]),
      ),
      "./package.json": "./package.json",
    },
    upstreams: Object.values(recipe.upstreamByFolder).map(
      ({ repository, commit }) =>
        `https://github.com/${repository}/tree/${commit}`,
    ),
  };
}
