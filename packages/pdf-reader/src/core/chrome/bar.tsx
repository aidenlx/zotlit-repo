/** @jsxImportSource preact */
import type { JSX } from "preact";

import { More } from "./more.tsx";

export function Bar(): JSX.Element {
  return (
    <div
      data-zpr-part="bar"
      className="zpr:absolute zpr:inset-x-0 zpr:bottom-0 zpr:z-10 zpr:border-t zpr:border-border zpr:bg-bar zpr:pb-(--zpr-lower-room,0px)"
    >
      <div className="zpr:flex zpr:h-(--zpr-bar-height) zpr:items-center zpr:justify-end zpr:px-1">
        <More />
      </div>
    </div>
  );
}
