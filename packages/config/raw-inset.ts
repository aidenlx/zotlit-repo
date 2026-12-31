import type { PackageWriting } from "./oxlint-package-writing.ts";
import { regex } from "./src/worker/regex.ts";

export const rawInset = regex(
  "env\\(\\s*safe-area-inset-[a-z]+|(?<![\\w-])--(?:safe-area-inset-bottom|keyboard-height)(?![\\w-])",
  "g",
);

export const rawInsetMessage = (
  name: string,
  { insteadOfRawInset }: PackageWriting,
): string =>
  `Reads "${name}" outside packages/obsidian-kit/src/covered-bottom.css and keyboard-height.ts, which counts the keyboard once. ${insteadOfRawInset}.`;
