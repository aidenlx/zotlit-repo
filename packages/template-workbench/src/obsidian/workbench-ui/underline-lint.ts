import { linter } from "@codemirror/lint";
import type { Extension } from "@codemirror/state";

export const underlineOnlyLint: Extension = linter(null, {
  tooltipFilter: () => null!,
});
