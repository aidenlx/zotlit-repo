import { cn } from "./cn.ts";
import account from "./icons/account.svg?inline";
import bothWays from "./icons/both-ways.svg?inline";
import cloud from "./icons/cloud.svg?inline";
import computer from "./icons/computer.svg?inline";
import phone from "./icons/phone.svg?inline";
import swap from "./icons/swap.svg?inline";
import warning from "./icons/warning.svg?inline";

const SKIN = "chrome://zotero/skin";

const SOURCES = {
  account,
  "both-ways": bothWays,
  chevron: `${SKIN}/16/universal/chevron-12.svg`,
  clock: `${SKIN}/collection-tree/16/universal/recent.svg`,
  cloud,
  computer,
  copied: `${SKIN}/20/universal/checkmark.svg`,
  copy: `${SKIN}/16/universal/duplicate.svg`,
  cross: `${SKIN}/16/universal/cross.svg`,
  down: `${SKIN}/16/universal/down.svg`,
  error: `${SKIN}/20/universal/error.svg`,
  group: `${SKIN}/16/universal/group.svg`,
  "open-in": `${SKIN}/16/universal/new-tab.svg`,
  phone,
  success: `${SKIN}/20/universal/success.svg`,
  swap,
  sync: `${SKIN}/20/universal/sync.svg`,
  tick: `${SKIN}/16/universal/tick.svg`,
  trash: `${SKIN}/16/universal/trash.svg`,
  warning,
} as const;

export type IconName = keyof typeof SOURCES;

export function Icon({
  name,
  className,
}: {
  name: IconName;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn("zt-icon zt:block zt:size-4 zt:shrink-0", className)}
      style={{ "--zt-icon": `url("${SOURCES[name]}")` }}
    />
  );
}
