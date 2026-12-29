// Zotero runs this in the settings window before it adds the markup of the pane.
document.addEventListener(
  "load",
  (event) => {
    const pane = event.target;
    if (pane.id !== "zotlit-prefs") return;
    Services.obs.notifyObservers(pane, "zotlit-prefs-pane-load");
    // Zotero shows the pane after this, so the first display has its text.
    event.waitUntil(document.l10n.translateFragment(pane));
  },
  true,
);
