import { DUMP_LIB } from "./dump-lib.ts";

/** The code that a capture runs in the settings window of Zotero, beside the scenes of the pane. */
export const PANE_LIB =
  DUMP_LIB +
  String.raw`
(() => {
  const { PROPS, dumpTree, settle, sleep } = window.__dump;
  const pane = document.getElementById("zotlit-prefs");
  const dark = matchMedia("(prefers-color-scheme: dark)");
  async function setTheme(theme) {
    Zotero.Prefs.set("browser.theme.toolbar-theme", theme === "dark" ? 0 : 1, true);
    while (dark.matches !== (theme === "dark")) await sleep(20);
  }
  function dump() {
    const styles = [], elements = [];
    dumpTree(pane, "pane", styles, new Map(), elements);
    return { props: PROPS, styles, roots: [{ label: "pane", elements }] };
  }
  async function screenshot(scale) {
    const { x, y, width, height } = document.getElementById("prefs-content").getBoundingClientRect();
    const image = await window.browsingContext.currentWindowGlobal.drawSnapshot(new DOMRect(x, y, width, height), scale, "white");
    const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    image.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function capture({ scene, theme, scale, json, png }) {
    document.activeElement?.blur();
    window.zotlitPaneScenes.show(scene, pane);
    await document.l10n.translateFragment(pane);
    await settle(50);
    await IOUtils.writeUTF8(json, JSON.stringify({ scene, theme, ...dump() }));
    await IOUtils.write(png, await screenshot(scale));
  }
  window.__pane = { capture, setTheme };
})();
`;
