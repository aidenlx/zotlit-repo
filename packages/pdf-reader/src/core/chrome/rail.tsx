/** @jsxImportSource preact */
import type { JSX } from "preact";

import { More } from "./more.tsx";

export function Rail(): JSX.Element {
  return (
    <div
      data-zpr-part="rail"
      className="zpr:absolute zpr:end-4 zpr:bottom-3 zpr:z-10 zpr:mb-(--zpr-lower-room,0px) zpr:flex zpr:flex-col zpr:rounded-md zpr:border zpr:border-border zpr:bg-bar zpr:p-0.5 zpr:shadow-md"
    >
      <More />
    </div>
  );
}
