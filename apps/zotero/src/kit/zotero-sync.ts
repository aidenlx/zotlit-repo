import { Context, Effect, Layer, Redacted } from "effect";

/** The WebDAV file sync of Zotero. */
export class ZoteroSync extends Context.Service<
  ZoteroSync,
  {
    readonly password: Effect.Effect<Redacted.Redacted<string> | undefined>;
    /** Makes Zotero compare each file of the user library again. */
    readonly resetFileStates: Effect.Effect<void>;
    readonly dropController: Effect.Effect<void>;
    /** Verify Server of Zotero. It shows its own dialogs over `window`. */
    readonly verify: (window: Window) => Effect.Effect<boolean>;
    /**
     * Zotero's sync pane draws the file sync settings only when it loads. When
     * `window` shows it beside the ZotLit pane, draws them again after a write.
     */
    readonly redrawPane: (window: Window) => Effect.Effect<void>;
  }
>()("zotlit/zotero/ZoteroSync") {}

const webdav = () => Zotero.Sync.Runner.getStorageController("webdav");

async function redrawPane(window: Window): Promise<void> {
  const pane = window.Zotero_Preferences?.Sync;
  if (!pane) return;
  pane.storeLastStorageSettings();
  await pane.updateStorageSettingsUI();
  const password = window.document.getElementById(
    "storage-password",
  ) as HTMLInputElement | null;
  if (password) password.value = await webdav().getPassword();
}

async function verify(window: Window): Promise<boolean> {
  const controller = webdav();
  try {
    await controller.checkServer();
    return true;
  } catch (error) {
    return controller.handleVerificationError(error, window);
  }
}

export const layerZoteroSync = Layer.succeed(ZoteroSync, {
  password: Effect.promise(() => webdav().getPassword()).pipe(
    Effect.map((password) => (password ? Redacted.make(password) : undefined)),
  ),
  resetFileStates: Effect.promise(() =>
    Zotero.Sync.Storage.Local.resetAllSyncStates(
      Zotero.Libraries.userLibraryID,
    ),
  ),
  dropController: Effect.sync(() => {
    webdav().clearCachedCredentials();
    Zotero.Sync.Runner.resetStorageController("webdav");
  }),
  verify: Effect.fnUntraced(function* (window: Window) {
    return yield* Effect.promise(() => verify(window));
  }),
  redrawPane: Effect.fnUntraced(function* (window: Window) {
    yield* Effect.promise(() => redrawPane(window));
  }),
});
