import { Plugin } from "obsidian";

import type {
  ConnectHandlers,
  ConnectRequest,
  ContentNode,
  PdfReader,
  ReaderAction,
  ReaderApi,
  ReaderExtension,
  ReaderPage,
  RefuseReason,
  SourceResolver,
} from "@zotlit/reader-api";
import { CONNECT_EVENT, connectReader } from "@zotlit/reader-api";

const PROBE_LAYER = "probe-band";

export interface ProbeData {
  readonly major?: number;
}

type ProbeConnection =
  | { readonly state: "connected"; readonly api: ReaderApi }
  | { readonly state: "refused"; readonly reason: RefuseReason }
  | { readonly state: "absent" };

export default class ReaderProbePlugin extends Plugin {
  connection: ProbeConnection | null = null;
  reader: PdfReader | null = null;
  drawn = 0;
  readonly attached: {
    readonly kind: string;
    readonly subpath: string | null;
    readonly restored: boolean;
  }[] = [];

  readonly asked: string[] = [];
  toolFails: "throws" | "rejects" | null = null;
  readonly nodes: (
    | "main"
    | "popout"
    | "unmounted"
    | { readonly saved: string }
  )[] = [];

  readonly resolver: SourceResolver = {
    owner: this.manifest.id,
    resolve: async (key) => {
      this.asked.push(key);
      return {
        key,
        name: key,
        read: async () =>
          new Uint8Array(await this.app.vault.adapter.readBinary(key)),
      };
    },
  };

  readonly extension: ReaderExtension = {
    id: PROBE_LAYER,
    kinds: ["view", "embed", "hover", "canvas"],
    attach: ({ reader, host, subpath }) => {
      this.reader = reader;
      this.attached.push({
        kind: host.kind,
        subpath: subpath?.raw ?? null,
        restored: host.restored,
      });
      for (const page of reader.renderedPages()) this.draw(page);
      const off = reader.on("page-rendered", ({ page }) => this.draw(page));
      this.contribute(reader);
      return { [Symbol.dispose]: off };
    },
  };

  readonly node: ContentNode = {
    mount: (container) => {
      const field = container.createEl("input", { type: "text" });
      this.nodes.push(container.win === window ? "main" : "popout");
      return {
        save: async () => {
          await Promise.resolve();
          this.nodes.push({ saved: field.value });
        },
        unmount: () => {
          container.empty();
          this.nodes.push("unmounted");
        },
      };
    },
  };

  contribute(reader: PdfReader): void {
    const yellow = { value: "#ffd400", name: "Yellow" };
    const target = { pageIndex: 1, rects: [[72, 380, 300, 400]] } as const;
    const action = (id: string, name: string): ReaderAction => ({
      id,
      icon: "star",
      name,
      blocked: null,
      run: () => {},
    });
    reader.contribute("tools", [
      {
        id: "probe",
        icon: "highlighter",
        name: "Probe",
        blocked: null,
        color: yellow.value,
        options: this.node,
        held: () => {
          if (this.toolFails === "throws") throw new Error("The probe fails");
          if (this.toolFails === "rejects")
            return Promise.reject(new Error("The probe fails"));
        },
      },
    ]);
    reader.contribute("commands", [action("open", "Open the probe")]);
    reader.contribute("view-actions", [action("undo", "Undo the probe")]);
    reader.contribute("display-settings", [
      { id: "bands", name: "Bands", value: true, set: () => {} },
    ]);
    reader.contribute("selection", {
      marks: {
        kind: "ready",
        colors: [yellow],
        recent: [yellow],
        color: yellow,
        mark: async () => ({ recolor: () => {}, comment: () => {} }),
        comment: () => {},
      },
      actions: [
        { ...action("quote", "Quote"), key: "q", run: async () => true },
      ],
    });
    reader.contribute("card", {
      name: "Probe",
      target: [target],
      body: this.node,
      closed: () => {},
    });
    reader.contribute("message", {
      text: "The probe says",
      action: { name: "Undo", run: () => {} },
      target: [target],
      closed: () => {},
    });
    reader.contribute("sidebar-tab", {
      id: "probe",
      icon: "star",
      name: "Probe",
      key: "b",
      content: this.node,
      thumbnailMarks: [{ ...target, color: yellow.value }],
    });
    reader.contribute("need", {
      needs: ["probe"],
      text: "The probe needs you",
      action: { name: "Help", run: () => {} },
    });
    reader.contribute("search", {
      id: "probe",
      name: "Probe",
      search: async ({ text }) => [
        {
          id: "band",
          label: "Band",
          text,
          matches: [[0, text.length]],
          color: yellow,
          target,
        },
      ],
    });
  }

  async jump(): Promise<void> {
    await this.reader?.navigate({ pageIndex: 1, left: 32, top: 400 });
  }

  scrollPages(pixels: number): {
    readonly moved: number;
    readonly canvasInReader: boolean;
    readonly seesPaper: boolean;
  } | null {
    const { reader } = this;
    const opened = reader?.document.get();
    if (!reader || !opened) return null;
    const { container } = reader;
    const before = container.scrollTop;
    reader.scrollBy(pixels);
    const paper = reader.paperInView();
    const canvas = opened.ownerDocument.createElement("canvas");
    return {
      moved: container.scrollTop - before,
      seesPaper:
        paper.bottom > paper.top &&
        paper.bottom <= container.getBoundingClientRect().bottom,
      canvasInReader: canvas.ownerDocument === container.ownerDocument,
    };
  }

  draw(page: ReaderPage): void {
    this.drawn++;
    const layer = page.layer(PROBE_LAYER);
    const band = layer.ownerDocument.createElement("div");
    band.className = "probe-band";
    const box = page.toBox([0, 380, 612, 400]);
    band.style.setProperty("--probe-left", box.left);
    band.style.setProperty("--probe-top", box.top);
    band.style.setProperty("--probe-width", box.width);
    band.style.setProperty("--probe-height", box.height);
    layer.replaceChildren(band);
  }

  override async onload(): Promise<void> {
    const data = ((await this.loadData()) ?? {}) as ProbeData;
    const { workspace } = this.app;
    const client = this.manifest.id;
    const handlers: ConnectHandlers = {
      onAccept: (api) => {
        this.connection = { state: "connected", api };
        this.register(api.addExtension(this.extension));
        this.register(api.addSourceResolver(this.resolver));
      },
      onRefuse: (reason) => {
        this.connection = { state: "refused", reason };
      },
      onAbsent: () => {
        this.connection = { state: "absent" };
      },
    };
    if (data.major === undefined)
      this.register(connectReader(workspace, client, handlers));
    else
      workspace.trigger(CONNECT_EVENT, {
        client,
        major: data.major,
        minor: 0,
        accept: (api) => handlers.onAccept(api),
        refuse: (reason) => handlers.onRefuse(reason),
      } satisfies ConnectRequest);
  }
}
