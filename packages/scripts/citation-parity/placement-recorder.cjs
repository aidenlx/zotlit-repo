// An Obsidian plugin that records each element which Obsidian gives to a Markdown post-processor on each surface, and the HTML widgets of Live Preview.
// `placement-record.mjs` installs this plugin in the vault of a walk. ZotLit is off while it records, because ZotLit formats some elements at once.
const {
  Component,
  MarkdownRenderer,
  Modal,
  Plugin,
  loadMathJax,
} = require("obsidian");

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

module.exports = class PlacementRecorder extends Plugin {
  onload() {
    this.sink = null;
    this.registerMarkdownPostProcessor((el, ctx) => {
      if (this.sink === null || ctx.sourcePath !== this.path) return;
      const info = ctx.getSectionInfo(el);
      if (info && info.text !== this.note)
        throw new Error(`Other section text in ${ctx.sourcePath}`);
      this.sink.push({
        ...this.element(el),
        section: info && [info.lineStart, info.lineEnd],
      });
    });
  }

  element(el) {
    // The ancestors inside the view, then the body if the element is in the document.
    const parents = [];
    for (let at = el.parentElement; at !== null; at = at.parentElement) {
      if (at === document.body || at.matches(".view-content")) break;
      parents.push([at.tagName.toLowerCase(), ...at.classList].join("."));
    }
    if (el.isConnected) parents.push("body");
    return { html: el.outerHTML, text: el.textContent, parents };
  }

  async start() {
    await this.app.plugins.disablePlugin("zotlit");
    // Without it, the first math of the session stays source text.
    await loadMathJax();
    this.reading = this.app.workspace.getLeaf(true);
    this.editing = this.app.workspace.getLeaf("split");
    // The whole note fits in the window, so that the editor draws each widget.
    window.require("electron").webFrame.setZoomFactor(0.2);
    if (!this.app.vault.getFolderByPath("placement"))
      await this.app.vault.createFolder("placement");
    await wait(500);
  }

  async stop() {
    window.require("electron").webFrame.setZoomFactor(1);
    this.reading.detach();
    this.editing.detach();
    await this.app.plugins.enablePlugin("zotlit");
  }

  async settled() {
    let count = -1;
    let quiet = 0;
    for (let turn = 0; turn < 300 && quiet < 6; turn++) {
      quiet = count === this.sink.length && count > 0 ? quiet + 1 : 0;
      count = this.sink.length;
      await wait(16);
    }
    return this.sink;
  }

  async open(leaf, file) {
    const mode = leaf === this.reading ? "preview" : "source";
    await leaf.openFile(file, { active: true, state: { mode, source: false } });
    return this.settled();
  }

  async file(name, text) {
    const path = `placement/${name}.md`;
    const known = this.app.vault.getFileByPath(path);
    if (known) await this.app.vault.delete(known);
    return this.app.vault.create(path, text);
  }

  async htmlWidgets(file) {
    await this.editing.openFile(file, {
      active: true,
      state: { mode: "source", source: false },
    });
    const { cm } = this.editing.view.editor;
    let found = [];
    for (let turn = 0, quiet = 0; turn < 300 && quiet < 12; turn++) {
      await wait(16);
      const now = [...cm.contentDOM.querySelectorAll(".cm-html-embed")];
      quiet = now.length > 0 && now.length === found.length ? quiet + 1 : 0;
      found = now;
    }
    return found.map((el) => {
      const after = [...el.parentNode.childNodes].indexOf(el) + 1;
      return {
        ...this.element(el),
        parents: [],
        section: null,
        range: [cm.posAtDOM(el), cm.posAtDOM(el.parentNode, after)],
      };
    });
  }

  async surfaces(name, { note, widgets, editorOnly }) {
    this.note = note;
    const file = await this.file(name, note);
    if (editorOnly) return { editor: await this.htmlWidgets(file) };
    const host = await this.file(`${name}-host`, `Start.\n\n![[${name}]]\n`);
    this.path = file.path;
    const found = {};
    const record = async (surface, run) => {
      this.sink = [];
      const elements = await run();
      this.sink = null;
      found[surface] = elements;
    };
    await record("reading", () => this.open(this.reading, file));
    await record("pdf", async () => {
      // `printToPdf` opens the dialog whose `print` makes the page, so its `open` gives the dialog and shows nothing.
      const open = Object.getOwnPropertyDescriptor(Modal.prototype, "open");
      let modal;
      Modal.prototype.open = function () {
        modal = this;
      };
      try {
        this.reading.view.printToPdf();
      } finally {
        Object.defineProperty(Modal.prototype, "open", open);
      }
      const page = document.body.createDiv("print");
      const owner = new Component();
      owner.load();
      await modal.print(page, owner, false);
      page.remove();
      owner.unload();
      return this.sink;
    });
    await record("embed", () => this.open(this.reading, host));
    if (widgets) await record("live", () => this.open(this.editing, file));
    await record("workbench", async () => {
      const target = document.body.createDiv();
      target.dataset.zotlitDraft = "";
      const owner = new Component();
      owner.load();
      this.sink = [];
      await MarkdownRenderer.render(this.app, note, target, this.path, owner);
      const element = { ...this.element(target), section: null };
      owner.unload();
      target.remove();
      return [element];
    });
    return found;
  }

  /** Records `[name, { note, widgets, editorOnly }]` pairs; `done` counts them and `failure` holds the first error. */
  run(notes) {
    this.done = 0;
    this.failure = null;
    this.found = {};
    void (async () => {
      for (const [name, note] of notes) {
        this.found[name] = await this.surfaces(name, note);
        this.done += 1;
      }
    })().catch((error) => {
      this.failure = String(error?.stack ?? error);
    });
  }
};
