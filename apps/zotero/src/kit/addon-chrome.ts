import { Effect } from "effect";

/** Maps chrome://zotlit/content/ to the content folder of the add-on. */
export const registerAddonChrome = (rootURI: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const startup = Cc[
        "@mozilla.org/addons/addon-manager-startup;1"
      ]!.getService(Ci.amIAddonManagerStartup);
      return startup.registerChrome(
        Services.io.newURI(`${rootURI}manifest.json`),
        [["content", "zotlit", "content/"]],
      );
    }),
    (handle) => Effect.sync(() => handle.destruct()),
  );
