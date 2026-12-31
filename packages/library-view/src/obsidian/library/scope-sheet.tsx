import type { IconName } from "obsidian";

import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { Sheet } from "@zotlit/obsidian-kit/components/sheet.tsx";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { LibraryTree } from "./library-tree.tsx";
import { TreePane } from "./library-tree.tsx";
import { useTreeState } from "./tree-model.ts";

export function ScopeSheet({
  tree,
  icon,
  label,
}: {
  tree: LibraryTree;
  icon: IconName;
  label: string;
}) {
  const open = useTreeState((s) => s.open);
  return (
    <>
      <Button
        icon={icon}
        className="zt:max-w-full zt:min-w-0 zt:self-start"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-library-scope=""
        onClick={() => tree.setOpen(true)}
      >
        <span className="zt:min-w-0 zt:truncate">{label}</span>
        <Icon name="chevron-down" size="s" className="zt:shrink-0" />
      </Button>
      <Sheet
        detents={["closed", "full"]}
        detent={open ? "full" : "closed"}
        onDetent={(next) => tree.setOpen(next !== "closed")}
        modal
        title={m.library_view_scope_title()}
      >
        <TreePane tree={tree} />
      </Sheet>
    </>
  );
}
