import type { WelcomeBanner } from "@zotlit/library-view/desktop/welcome/banner.tsx";
import type { LibraryView as ObsidianLibraryView } from "@zotlit/library-view/obsidian/library/view.ts";

export type LibraryView = ObsidianLibraryView & {
  readonly welcome: WelcomeBanner;
};
