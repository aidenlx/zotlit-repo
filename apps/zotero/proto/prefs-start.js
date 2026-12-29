// PROTOTYPE. The `scripts` entry of the pane: no inline handler, so the CSP of Zotero 11 does not stop it.
document.addEventListener(
  "load",
  (event) => {
    if (event.target.id === "zotlit-prefs")
      Services.obs.notifyObservers(event.target, "zotlit-prefs-pane-load");
  },
  true,
);
