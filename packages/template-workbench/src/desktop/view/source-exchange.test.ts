import { describe, expect, it } from "vitest";

import { WorkbenchSourceExchange } from "./source-exchange.ts";

import {
  externalEdit,
  WorkbenchDocumentController,
} from "#core/document/index.ts";

const SOURCE = `---
id: paper
name: Paper
version: 1.0.0
contract: 2
language: liquid
filename: paper
---
A stable note.
--- zotlit:annotation ---
An annotation.
`;

interface FileIdentity {
  readonly path: string;
}

class SourceBus {
  readonly listeners = new Set<(file: FileIdentity, source: string) => void>();
  events = 0;

  publish(file: FileIdentity, source: string): void {
    this.events++;
    for (const listener of this.listeners) listener(file, source);
  }
}

class SourceSession {
  readonly exchange = new WorkbenchSourceExchange<FileIdentity>();
  readonly context: { item: string; advanced: boolean };
  controller = new WorkbenchDocumentController(SOURCE);
  baseline = SOURCE;
  dirty = false;
  saves = 0;
  closed = false;
  enabled = true;
  readonly bus: SourceBus;
  file: FileIdentity | null;

  constructor(
    bus: SourceBus,
    file: FileIdentity | null,
    context: { item: string; advanced: boolean },
  ) {
    this.bus = bus;
    this.file = file;
    this.context = context;
    this.#subscribe();
    bus.listeners.add((file, source) => this.receive(file, source));
  }

  #subscribe(): void {
    this.controller.subscribe(({ docChanged, transaction }) => {
      if (!docChanged) return;
      this.exchange.changed();
      if (this.file && !this.exchange.receiving)
        this.bus.publish(this.file, this.controller.source);
      if (transaction.annotation(externalEdit) !== true) this.saves++;
    });
  }

  receive(file: FileIdentity, source: string): void {
    const arrival = this.exchange.receive({
      enabled: this.enabled && !this.closed,
      file,
      currentFile: this.file,
      source,
      currentSource: this.controller.source,
    });
    if (arrival !== "apply") return;
    this.exchange.receiveSource(() => {
      this.controller.applyExternalSource(source);
      this.dirty = true;
    });
  }

  reset(source: string, peerSource: string | null): void {
    const next = this.exchange.resetSource(source, peerSource);
    this.exchange.changed();
    this.controller = new WorkbenchDocumentController(next);
    this.#subscribe();
  }
}

describe("WorkbenchSourceExchange", () => {
  it("exchanges one event per edit while sessions keep independent state and history", () => {
    const file = { path: "profiles/paper.md" };
    const bus = new SourceBus();
    const first = new SourceSession(bus, file, {
      item: "AAAA0001",
      advanced: false,
    });
    const second = new SourceSession(bus, file, {
      item: "BBBB0002",
      advanced: true,
    });
    const cursor = SOURCE.indexOf("stable") + 2;
    second.controller.dispatch({ selection: { anchor: cursor } });

    first.controller.setManifestKey("name", "Longer name");

    const edited = SOURCE.replace("name: Paper", "name: Longer name");
    expect(second.controller.source).toBe(edited);
    expect(second.controller.state.selection.main.head).toBe(cursor + 6);
    expect(bus.events).toBe(1);
    expect(first.saves).toBe(1);
    expect(second.saves).toBe(0);
    expect(second.dirty).toBe(true);
    expect(first.context).toEqual({ item: "AAAA0001", advanced: false });
    expect(second.context).toEqual({ item: "BBBB0002", advanced: true });
    expect(second.controller.undo()).toBe(true);
    expect(first.controller.source).toBe(SOURCE);
    expect(second.controller.redo()).toBe(true);
    expect(first.controller.source).toBe(edited);
  });

  it("accepts invalid source and ignores foreign identities and equal events", () => {
    const file = { path: "profiles/paper.md" };
    const bus = new SourceBus();
    const session = new SourceSession(bus, file, {
      item: "AAAA0001",
      advanced: false,
    });
    session.receive({ path: file.path }, "unrelated");
    expect(session.controller.source).toBe(SOURCE);

    session.receive(file, "---\nname: [unfinished");
    session.receive(file, "---\nname: [unfinished");

    expect(session.controller.document).toBeNull();
    expect(session.controller.source).toBe("---\nname: [unfinished");
    expect(session.saves).toBe(0);
    expect(session.controller.undo()).toBe(true);
    expect(session.controller.source).toBe(SOURCE);
    expect(session.controller.undo()).toBe(false);
  });

  it("starts a fresh controller from a peer while retaining the disk baseline", () => {
    const file = { path: "profiles/paper.md" };
    const bus = new SourceBus();
    const peer = new SourceSession(bus, file, {
      item: "AAAA0001",
      advanced: false,
    });
    peer.controller.setManifestKey("name", "Unsaved");
    const opened = new SourceSession(bus, file, {
      item: "BBBB0002",
      advanced: false,
    });
    const visit = opened.exchange.beginRead(true);

    opened.reset(SOURCE, peer.controller.source);
    opened.exchange.finishRead(visit);

    expect(opened.controller.source).toBe(
      SOURCE.replace("name: Paper", "name: Unsaved"),
    );
    expect(opened.baseline).toBe(SOURCE);
    expect(opened.controller.canUndo).toBe(false);
    expect(opened.saves).toBe(0);
  });

  it("gives source received during an initial read priority without adding Undo", () => {
    const file = { path: "profiles/paper.md" };
    const session = new SourceSession(new SourceBus(), file, {
      item: "AAAA0001",
      advanced: false,
    });
    const visit = session.exchange.beginRead(true);
    expect(
      session.exchange.receive({
        enabled: true,
        file,
        currentFile: file,
        source: "Current native Markdown source",
        currentSource: SOURCE,
      }),
    ).toBe("pending");

    session.reset(SOURCE, null);
    session.exchange.finishRead(visit);

    expect(session.controller.source).toBe("Current native Markdown source");
    expect(session.baseline).toBe(SOURCE);
    expect(session.controller.canUndo).toBe(false);
  });

  it("rejects a delayed read after live source and the saved baseline change", () => {
    const file = { path: "profiles/paper.md" };
    const session = new SourceSession(new SourceBus(), file, {
      item: "AAAA0001",
      advanced: false,
    });
    const delayed = session.exchange.attempt(file, session.baseline);
    const saved = SOURCE.replace("A stable note.", "Current saved note.");
    session.receive(file, saved);
    session.baseline = saved;

    expect(
      session.exchange.isStale(delayed, {
        stopped: false,
        file: session.file,
        baseline: session.baseline,
      }),
    ).toBe(true);
    expect(session.exchange.retryReset(delayed, true)).toBe(false);
    expect(session.controller.source).toBe(saved);
    expect(session.controller.undo()).toBe(true);
    expect(session.controller.source).toBe(SOURCE);
  });

  it("rejects an older read and a read for a rebound file", () => {
    const file = { path: "profiles/paper.md" };
    const session = new SourceSession(new SourceBus(), file, {
      item: "AAAA0001",
      advanced: false,
    });
    const older = session.exchange.attempt(file, session.baseline);
    session.reset("New disk text", null);
    expect(
      session.exchange.isStale(older, {
        stopped: false,
        file: session.file,
        baseline: session.baseline,
      }),
    ).toBe(true);

    const previousFile = session.exchange.attempt(file, session.baseline);
    session.file = { path: "profiles/other.md" };
    expect(
      session.exchange.isStale(previousFile, {
        stopped: false,
        file: session.file,
        baseline: session.baseline,
      }),
    ).toBe(true);
    expect(session.controller.source).toBe("New disk text");
  });

  it("rejects a completion after close while retaining the final source", () => {
    const file = { path: "profiles/paper.md" };
    const session = new SourceSession(new SourceBus(), file, {
      item: "AAAA0001",
      advanced: false,
    });
    const delayed = session.exchange.attempt(file, session.baseline);
    session.controller.setManifestKey("name", "Final edit");
    session.closed = true;

    expect(
      session.exchange.isStale(delayed, {
        stopped: true,
        file: session.file,
        baseline: session.baseline,
      }),
    ).toBe(true);
    expect(session.controller.source).toBe(
      SOURCE.replace("name: Paper", "name: Final edit"),
    );
    expect(session.baseline).toBe(SOURCE);
  });

  it("suppresses publication while a session clears", () => {
    const file = { path: "profiles/paper.md" };
    const bus = new SourceBus();
    const session = new SourceSession(bus, file, {
      item: "AAAA0001",
      advanced: false,
    });

    session.exchange.clear(() => {
      session.reset("", null);
      if (!session.exchange.clearing && session.file)
        bus.publish(session.file, session.controller.source);
    });

    expect(session.controller.source).toBe("");
    expect(bus.events).toBe(0);
  });
});
