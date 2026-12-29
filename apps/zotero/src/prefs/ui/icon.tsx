import { cn } from "./cn.ts";
import warning from "./icons/warning.svg?inline";

const SKIN = "chrome://zotero/skin";

const SOURCES = {
  clock: `${SKIN}/collection-tree/16/universal/recent.svg`,
  error: `${SKIN}/20/universal/error.svg`,
  "open-in": `${SKIN}/16/universal/new-tab.svg`,
  success: `${SKIN}/20/universal/success.svg`,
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
