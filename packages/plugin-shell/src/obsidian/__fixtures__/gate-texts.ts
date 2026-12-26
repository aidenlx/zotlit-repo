import type { PackGateState } from "#obsidian/pack-gate-state.ts";

import { gatePrompt } from "#obsidian/pack-gate-state.ts";

type Shown = Exclude<PackGateState, { state: "ready" }>;

const SHOWN: readonly Shown[] = [
  { state: "absent" },
  { state: "mismatch", installed: "2.2.0" },
  { state: "mismatch", installed: "2.4.0" },
  { state: "damaged" },
  { state: "installing" },
  { state: "install-failed" },
];

export const gateTexts = (): readonly string[] =>
  SHOWN.flatMap((now) => {
    const { text, installLabel } = gatePrompt(now, {
      plugin: "ZotLit",
      pack: "ZotLit Resource Pack",
      release: { version: "2.3.0", bytes: 6_400_000 },
    });
    return installLabel === null ? [text] : [text, installLabel];
  });
