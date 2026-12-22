import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  access,
  copyFile,
  constants,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { arch as hostArch, homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { promisify } from "node:util";
import { $ } from "zx";

const execFileAsync = promisify(execFile);

/** The Zotero release that the Fixture template comes from, and the default Paired Zotero. */
export const PINNED_ZOTERO_VERSION = "10.0.8";
/** The pinned release of each Zotero major version that a paired run can use. */
export const PAIRED_ZOTERO_RELEASES: Readonly<Record<string, string>> = {
  "10": PINNED_ZOTERO_VERSION,
  "11": "11.0",
};
export const PINNED_BETTER_BIBTEX_VERSION = "9.0.81";

/** The major version of the Paired Zotero. Unset, it is the one of {@link PINNED_ZOTERO_VERSION}. */
export const PAIRED_ZOTERO_ENV = "ZOTLIT_PAIRED_ZOTERO";

export const ZOTERO_APP_ENV = "ZOTERO_APP";
/** The path of a Better BibTeX XPI to install in place of the managed download. The Run Container image sets it. */
export const BETTER_BIBTEX_XPI_ENV = "BETTER_BIBTEX_XPI";

const BETTER_BIBTEX_ADDON_ID = "better-bibtex@iris-advies.com";
const BETTER_BIBTEX_SHA256 =
  "f48816c005362408a9ac0ea3510fb0964aba5de92330f9887e5295f33bc6526c";
const BETTER_BIBTEX_ARCHIVE = `zotero-better-bibtex-${PINNED_BETTER_BIBTEX_VERSION}.xpi`;
const BETTER_BIBTEX_DOWNLOAD_URL = `https://github.com/retorquere/zotero-better-bibtex/releases/download/v${PINNED_BETTER_BIBTEX_VERSION}/${BETTER_BIBTEX_ARCHIVE}`;

export const BETTER_BIBTEX_PREFS = [
  'user_pref("extensions.update.enabled", false);',
  'user_pref("extensions.zotero.translators.better-bibtex.fillKeyAfter", 0);',
  'user_pref("extensions.zotero.translators.better-bibtex.resetKeyOnChange", false);',
] as const;

/** The Zotero release of this run: the one that {@link PAIRED_ZOTERO_ENV} selects. */
export function pairedZoteroVersion(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const major = env[PAIRED_ZOTERO_ENV];
  if (!major) return PINNED_ZOTERO_VERSION;
  const version = PAIRED_ZOTERO_RELEASES[major];
  if (version) return version;
  throw new Error(
    `${PAIRED_ZOTERO_ENV} is "${major}". Set it to ${Object.keys(PAIRED_ZOTERO_RELEASES).join(" or ")}.`,
  );
}

export interface ManagedZoteroLayout {
  applicationDir: string;
  archiveName: string;
  cacheDir: string;
  downloadUrl: string;
}

export interface ManagedBetterBibtexLayout {
  addonId: string;
  archivePath: string;
  downloadUrl: string;
  sha256: string;
}

export function getManagedBetterBibtexLayout({
  env = process.env,
  home = homedir(),
  platform = process.platform,
}: {
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
} = {}): ManagedBetterBibtexLayout {
  const cacheRoot =
    platform === "win32"
      ? (env.LOCALAPPDATA ?? join(home, "AppData", "Local"))
      : platform === "darwin"
        ? join(home, "Library", "Caches")
        : (env.XDG_CACHE_HOME ?? join(home, ".cache"));
  return {
    addonId: BETTER_BIBTEX_ADDON_ID,
    archivePath: join(
      cacheRoot,
      "zotlit",
      "better-bibtex",
      PINNED_BETTER_BIBTEX_VERSION,
      BETTER_BIBTEX_ARCHIVE,
    ),
    downloadUrl: BETTER_BIBTEX_DOWNLOAD_URL,
    sha256: BETTER_BIBTEX_SHA256,
  };
}

export function getManagedZoteroLayout({
  arch = hostArch(),
  env = process.env,
  home = homedir(),
  platform = process.platform,
}: {
  arch?: NodeJS.Architecture;
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
} = {}): ManagedZoteroLayout {
  const version = pairedZoteroVersion(env);
  const downloadRoot = `https://download.zotero.org/client/release/${version}`;
  if (platform === "darwin") {
    const cacheDir = join(
      home,
      "Library",
      "Caches",
      "zotlit",
      "zotero",
      version,
    );
    const archiveName = `Zotero-${version}.dmg`;
    return {
      applicationDir: join(cacheDir, "Zotero.app"),
      archiveName,
      cacheDir,
      downloadUrl: `${downloadRoot}/${archiveName}`,
    };
  }
  if (platform === "win32") {
    const target =
      arch === "arm64"
        ? "win-arm64"
        : arch === "x64"
          ? "win-x64"
          : arch === "ia32"
            ? "win32"
            : undefined;
    if (!target) {
      throw new Error(`unsupported Windows architecture for Zotero: ${arch}.`);
    }
    const cacheDir = join(
      env.LOCALAPPDATA ?? join(home, "AppData", "Local"),
      "zotlit",
      "zotero",
      version,
      target,
    );
    const archiveName = `Zotero-${version}_${target}.zip`;
    return {
      applicationDir: join(cacheDir, `Zotero_${target}`),
      archiveName,
      cacheDir,
      downloadUrl: `${downloadRoot}/${archiveName}`,
    };
  }
  if (platform === "linux") {
    const target =
      arch === "arm64"
        ? "linux-arm64"
        : arch === "x64"
          ? "linux-x86_64"
          : undefined;
    if (!target)
      throw new Error(`unsupported Linux architecture for Zotero: ${arch}.`);
    const cacheDir = join(
      env.XDG_CACHE_HOME ?? join(home, ".cache"),
      "zotlit",
      "zotero",
      version,
      target,
    );
    const archiveName = `Zotero-${version}_${target}.tar.xz`;
    return {
      applicationDir: join(cacheDir, `Zotero_${target}`),
      archiveName,
      cacheDir,
      downloadUrl: `${downloadRoot}/${archiveName}`,
    };
  }
  throw new Error(
    `the Paired Zotero runs on macOS, Linux and Windows; this host reports ${platform}.`,
  );
}

export function getZoteroBinary(
  applicationDir: string,
  platform = process.platform,
): string {
  if (platform === "win32") return join(applicationDir, "zotero.exe");
  if (platform === "linux") return join(applicationDir, "zotero");
  return join(applicationDir, "Contents", "MacOS", "zotero");
}

function isApplicationDir(applicationDir: string): Promise<boolean> {
  return access(getZoteroBinary(applicationDir), constants.X_OK).then(
    () => true,
    () => false,
  );
}

export async function resolveZoteroApp(): Promise<string> {
  const layout = getManagedZoteroLayout();

  const override = process.env[ZOTERO_APP_ENV];
  if (override) {
    if (await isApplicationDir(override)) return override;
    throw new Error(
      `${ZOTERO_APP_ENV} names ${override}, which holds no ${getZoteroBinary(override)}.` +
        ` Point it at a Zotero application folder, or unset it to use the managed Zotero ${pairedZoteroVersion()}.`,
    );
  }

  if (await isApplicationDir(layout.applicationDir)) {
    return layout.applicationDir;
  }

  await installManagedZotero(layout);
  if (!(await isApplicationDir(layout.applicationDir))) {
    throw new Error(
      `the managed Zotero archive did not contain ${getZoteroBinary(layout.applicationDir)}.`,
    );
  }
  return layout.applicationDir;
}

async function installManagedZotero(
  layout: ManagedZoteroLayout,
): Promise<void> {
  const staging = `${layout.cacheDir}.incomplete`;
  const archivePath = join(staging, layout.archiveName);

  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  try {
    console.log(
      `Downloading Zotero ${pairedZoteroVersion()} from ${layout.downloadUrl}`,
    );
    await download(layout.downloadUrl, archivePath);
    await extractApplication(archivePath, staging);
    await rm(archivePath);
    await rm(layout.cacheDir, { recursive: true, force: true });
    await mkdir(dirname(layout.cacheDir), { recursive: true });
    await rename(staging, layout.cacheDir);
    console.log(`Installed the managed Zotero at ${layout.cacheDir}`);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw new Error(
      `could not install the managed Zotero ${pairedZoteroVersion()} from ${layout.downloadUrl}:` +
        ` ${error instanceof Error ? error.message : String(error)}.` +
        ` Set ${ZOTERO_APP_ENV} to an existing Zotero application folder to skip the download.`,
      { cause: error },
    );
  }
}

async function download(url: string, destination: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  const total = Number(response.headers.get("content-length") ?? 0);
  const body = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
  await pipeline(reportProgress(body, total), createWriteStream(destination));
}

async function sha256(path: string): Promise<string | undefined> {
  const hash = createHash("sha256");
  const source: AsyncIterable<Buffer> = createReadStream(path);
  try {
    for await (const chunk of source) hash.update(chunk);
    return hash.digest("hex");
  } catch {
    return undefined;
  }
}

async function resolveBetterBibtex(
  layout: ManagedBetterBibtexLayout,
): Promise<string> {
  const override = process.env[BETTER_BIBTEX_XPI_ENV];
  if (override) {
    const actual = await sha256(override);
    if (actual === layout.sha256) return override;
    throw new Error(
      `${BETTER_BIBTEX_XPI_ENV} names ${override}, which is not the Better BibTeX ${PINNED_BETTER_BIBTEX_VERSION} XPI:` +
        ` expected SHA-256 ${layout.sha256}, received ${actual ?? "no readable file"}.` +
        ` Unset it to use the managed download.`,
    );
  }

  if ((await sha256(layout.archivePath)) !== layout.sha256) {
    const staging = `${layout.archivePath}.incomplete`;
    await rm(staging, { force: true });
    await mkdir(dirname(layout.archivePath), { recursive: true });
    try {
      console.log(
        `Downloading Better BibTeX ${PINNED_BETTER_BIBTEX_VERSION} from ${layout.downloadUrl}`,
      );
      await download(layout.downloadUrl, staging);
      const actual = await sha256(staging);
      if (actual !== layout.sha256) {
        throw new Error(
          `expected SHA-256 ${layout.sha256}, received ${actual}`,
        );
      }
      await rename(staging, layout.archivePath);
    } catch (error) {
      await rm(staging, { force: true });
      throw new Error(
        `could not install Better BibTeX ${PINNED_BETTER_BIBTEX_VERSION} from ${layout.downloadUrl}: ${error instanceof Error ? error.message : String(error)}.`,
        { cause: error },
      );
    }
  }
  return layout.archivePath;
}

export async function installBetterBibtex(
  profileDir: string,
  layout = getManagedBetterBibtexLayout(),
): Promise<void> {
  const archivePath = await resolveBetterBibtex(layout);
  const extensionsDir = join(profileDir, "extensions");
  await mkdir(extensionsDir, { recursive: true });
  await copyFile(archivePath, join(extensionsDir, `${layout.addonId}.xpi`));
}

async function* reportProgress(
  source: AsyncIterable<Uint8Array>,
  total: number,
): AsyncGenerator<Uint8Array> {
  let received = 0;
  let reported = 0;
  for await (const chunk of source) {
    received += chunk.length;
    const percent = total === 0 ? 0 : Math.floor((received / total) * 100);
    if (percent >= reported + 10) {
      reported = percent;
      console.log(`  ${percent}%`);
    }
    yield chunk;
  }
}

async function extractApplication(
  archivePath: string,
  destination: string,
): Promise<void> {
  if (process.platform === "linux") {
    await execFileAsync("tar", ["-xJf", archivePath, "-C", destination]);
    return;
  }
  if (process.platform === "win32") {
    await execFileAsync("tar.exe", ["-xf", archivePath, "-C", destination]);
    return;
  }
  const mountPoint = await mkdtemp(join(tmpdir(), "zotlit-zotero-"));
  try {
    await $`hdiutil attach ${archivePath} -nobrowse -readonly -quiet -mountpoint ${mountPoint}`;
    await $`ditto ${join(mountPoint, "Zotero.app")} ${join(destination, "Zotero.app")}`;
  } finally {
    await $`hdiutil detach ${mountPoint} -quiet`.nothrow();
    await rm(mountPoint, { recursive: true, force: true });
  }
}

export const QUIET_FIRST_RUN_PREFS = [
  'user_pref("extensions.autoDisableScopes", 0);',
  'user_pref("extensions.zotero.firstRun2", false);',
  'user_pref("extensions.zotero.firstRunGuidance", false);',
  'user_pref("extensions.zotero.showPostUpgradeBanner", false);',
  'user_pref("extensions.zotero.sync.autoSync", false);',
  'user_pref("extensions.zotero.sync.reminder.setUp.enabled", false);',
  'user_pref("extensions.zotero.sync.reminder.autoSync.enabled", false);',
  'user_pref("extensions.zotero.backup.numBackups", 0);',
  'user_pref("extensions.zotero.automaticScraperUpdates", false);',
  'user_pref("app.update.auto", false);',
] as const;

export const OBSIDIAN_PROTOCOL_PREFS = [
  'user_pref("network.protocol-handler.external.obsidian", true);',
] as const;

export interface ZoteroTarget {
  profileDir: string;
  dataDir: string;
}

interface CompanionManifest {
  applications?: { zotero?: { id?: unknown } };
}

async function installCompanionProxy(
  profileDir: string,
  companionDir: string,
): Promise<void> {
  const manifestPath = join(companionDir, "manifest.json");
  const rawManifest = await readFile(manifestPath, "utf-8").catch((error) => {
    throw new Error(
      `no companion build at ${companionDir}. Build it with 'pnpm fixture' before launching the Paired Zotero.`,
      { cause: error },
    );
  });

  let manifest: CompanionManifest | undefined;
  try {
    const parsed: unknown = JSON.parse(rawManifest);
    if (typeof parsed === "object" && parsed !== null) {
      manifest = parsed;
    }
  } catch (error) {
    throw new Error(`the companion manifest at ${manifestPath} is not JSON.`, {
      cause: error,
    });
  }

  const addonId = manifest?.applications?.zotero?.id;
  if (typeof addonId !== "string" || addonId.length === 0) {
    throw new Error(
      `the companion manifest at ${manifestPath} has no applications.zotero.id.`,
    );
  }

  const extensionsDir = join(profileDir, "extensions");
  await mkdir(extensionsDir, { recursive: true });
  await writeFile(join(extensionsDir, addonId), resolve(companionDir));
}

export function spawnZotero(
  applicationDir: string,
  target: ZoteroTarget,
  options: { detached: boolean },
): ChildProcess {
  return spawn(
    getZoteroBinary(applicationDir),
    ["-profile", target.profileDir, "-datadir", target.dataDir],
    {
      detached: options.detached,
      stdio: "ignore",
      env: { ...process.env, MOZ_NO_REMOTE: "1" },
    },
  );
}

export interface PairedZotero {
  applicationDir: string;
  pid: number;
  debuggerPort?: number;
}

export async function launchPairedZotero(
  target: ZoteroTarget,
  companionDir: string,
): Promise<PairedZotero> {
  for (const dir of [target.profileDir, target.dataDir]) {
    await access(dir).catch(() => {
      throw new Error(
        `no Fixture at ${dir}. Build it with 'pnpm fixture' first.`,
      );
    });
  }

  await installCompanionProxy(target.profileDir, companionDir);
  await installBetterBibtex(target.profileDir);
  const applicationDir = await resolveZoteroApp();
  const child = spawnZotero(applicationDir, target, { detached: true });
  child.unref();

  const { pid } = child;
  if (pid === undefined) throw new Error(`could not start ${applicationDir}.`);
  return { applicationDir, pid };
}
