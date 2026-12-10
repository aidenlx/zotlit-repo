import type { LibraryView as ObsidianLibraryView } from "@zotlit/library-view/desktop/library/view.ts";
import type { WelcomeBanner } from "@zotlit/library-view/desktop/welcome/banner.tsx";

export type LibraryView = ObsidianLibraryView & {
  readonly welcome: WelcomeBanner;
};
