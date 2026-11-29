import { cva } from "class-variance-authority";

import "./pinned-popover.css";

export const surface = cva("", {
  variants: {
    variant: {
      menu: "zt:rounded-(--menu-radius) zt:border-(length:--menu-border-width) zt:border-(--menu-border-color) zt:bg-(--menu-background) zt:text-foreground zt:shadow-(--menu-shadow) zt:[corner-shape:var(--menu-corner-shape)]",
      panel:
        "zt:rounded-(--radius-m) zt:border zt:border-border zt:bg-(--background-secondary) zt:shadow-(--shadow-l) zt:[--zt-pane-ground:var(--background-secondary)]",
    },
    blur: {
      true: "zt-pinned-popover-menu zt:p-0",
      false: "",
    },
  },
  defaultVariants: { variant: "menu", blur: false },
});
