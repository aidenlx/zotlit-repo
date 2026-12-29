import "core-js/proposals/explicit-resource-management";
import { BOOTSTRAP_BUNDLE_NAME, MAIN_BUNDLE_NAME } from "./constant.ts";
import type { BootstrapReason } from "./kit/bootstrap-reasons.ts";
import { logToBrowserConsole } from "./kit/zotero-log.js";
import type { ZotLitZotero as ZotLitZoteroCtor } from "./main.ts";

interface BootstrapData {
  id: string;
  version: string;
  rootURI: string;
}

interface WindowBootstrapData extends BootstrapData {
  window: Window;
}

interface LibraryViewBootstrapData extends BootstrapData {
  libraryView: _ZoteroTypes.LibraryView;
}

interface MainScope {
  ZotLitZotero?: typeof ZotLitZoteroCtor;
}

const SHUTDOWN_LIMIT_MS = 5000;

let plugin: InstanceType<typeof ZotLitZoteroCtor> | undefined;
let lastShutdown: Promise<void> = Promise.resolve();

function logBootstrapError(message: string, error: unknown): void {
  const detail =
    error instanceof Error
      ? `[${error.name}] ${error.message}\n${error.stack ?? ""}`
      : String(error);
  const printMessage = `${message}: ${detail}`;
  logToBrowserConsole(printMessage, "error", BOOTSTRAP_BUNDLE_NAME);
  Zotero.debug(printMessage, 1);
}

function loadMain(rootURI: string): typeof ZotLitZoteroCtor {
  const scope: MainScope = Object.create(null) as MainScope;
  Services.scriptloader.loadSubScriptWithOptions(
    `${rootURI}${MAIN_BUNDLE_NAME}`,
    { target: scope, allowUnsafeURL: true },
  );
  const ctor = scope.ZotLitZotero;
  if (!ctor) {
    throw new Error(
      `${MAIN_BUNDLE_NAME} did not expose ZotLitZotero on the load scope — check vite output.footer`,
    );
  }
  return ctor;
}

export function install(_data: BootstrapData, _reason: BootstrapReason): void {}

export function uninstall(
  _data: BootstrapData,
  _reason: BootstrapReason,
): void {}

export function startup(
  { id, version, rootURI }: BootstrapData,
  reason: BootstrapReason,
): void {
  try {
    const ZotLitZotero = loadMain(rootURI);
    const current = new ZotLitZotero({ id, version, rootURI });
    plugin = current;
    lastShutdown
      .then(() => current.startup(reason))
      .catch((error: unknown) => {
        logBootstrapError("ZotLit startup error", error);
      });
  } catch (error: unknown) {
    logBootstrapError("ZotLit startup error", error);
  }
}

/** Zotero awaits the returned Promise on disable and on quit. */
export function shutdown(
  _data: BootstrapData,
  reason: BootstrapReason,
): Promise<void> {
  const current = plugin;
  plugin = undefined;
  const dispose = lastShutdown
    .then(() => current?.shutdown(reason))
    .catch((error: unknown) => {
      logBootstrapError("ZotLit shutdown error", error);
    });
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    logBootstrapError(
      "ZotLit shutdown error",
      `dispose not finished after ${SHUTDOWN_LIMIT_MS} ms`,
    );
    resolve();
  }, SHUTDOWN_LIMIT_MS);
  void dispose.then(() => {
    clearTimeout(timer);
    resolve();
  });
  lastShutdown = promise;
  return lastShutdown;
}

export function onMainWindowLoad({ window }: WindowBootstrapData): void {
  plugin?.onMainWindowLoad(window);
}

export function onMainWindowUnload({ window }: WindowBootstrapData): void {
  plugin?.onMainWindowUnload(window);
}

/** Zotero 11 calls the library view hooks for each library tab of a main window. */
export function onLibraryViewLoad({
  libraryView,
}: LibraryViewBootstrapData): void {
  plugin?.onLibraryViewLoad(libraryView);
}

export function onLibraryViewUnload({
  libraryView,
}: LibraryViewBootstrapData): void {
  plugin?.onLibraryViewUnload(libraryView);
}
