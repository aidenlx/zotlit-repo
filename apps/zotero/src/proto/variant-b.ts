// PROTOTYPE. The attach of this variant.
import { attachB } from "./b.ts";

import { registerAddonChrome } from "#kit/addon-chrome.ts";

export const prepare = registerAddonChrome;
export const attach = attachB;
