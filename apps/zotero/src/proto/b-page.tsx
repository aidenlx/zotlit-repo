import { render } from "preact";

// PROTOTYPE B. The script of chrome://zotlit/content/prefs.html.
import type { SliceApi } from "./slice-api.ts";
import { SliceSections } from "./slice.tsx";

/** The host puts it on the iframe element, so it survives a reload of the page. */
export interface PageHost {
  readonly api: SliceApi;
  readonly onHeight: (height: number) => void;
}

const root = document.getElementById("root")!;
const host = (window.frameElement as { zotlitHost?: PageHost } | null)
  ?.zotlitHost;
if (host) {
  render(<SliceSections api={host.api} />, root);
  new ResizeObserver(() => host.onHeight(root.scrollHeight)).observe(root);
  window.addEventListener("unload", () => render(null, root));
}
