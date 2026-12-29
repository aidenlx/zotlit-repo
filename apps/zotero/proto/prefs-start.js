// PROTOTYPE. The `scripts` entry of the pane: no inline handler, so the CSP of Zotero 11 does not stop it.
document.addEventListener(
  "load",
  (event) => {
    const root = event.target;
    if (root.id !== "zotlit-prefs") return;
    Services.obs.notifyObservers(root, "zotlit-prefs-pane-load");
    // Zotero shows the pane after this, so the drawn text is there at the first paint.
    event.waitUntil(document.l10n.translateFragment(root));
  },
  true,
);
