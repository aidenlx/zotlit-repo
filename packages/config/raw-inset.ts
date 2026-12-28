import { regex } from "./src/worker/regex.ts";

/** A value of the lower edge of a phone that only covered-bottom.css and keyboard-height.ts read. */
export const rawInset = regex(
  "env\\(\\s*safe-area-inset-[a-z]+|(?<![\\w-])--(?:safe-area-inset-bottom|keyboard-height)(?![\\w-])",
  "g",
);

export const RAW_INSET_MESSAGE =
  'Reads "{{name}}" outside packages/obsidian-kit/src/covered-bottom.css and keyboard-height.ts, which counts the keyboard once. Use --zotlit-covered-bottom for an element over a pane, --zotlit-view-padding-bottom for the end of a scroll box, --zotlit-window-covered-bottom for an element placed against the window, and keyboardHeight(doc) in code (see the obsidian-css skill).';
