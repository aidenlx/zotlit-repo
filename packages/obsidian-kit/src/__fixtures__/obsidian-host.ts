import { dirname } from "node:path/posix";
import { getFrontMatterInfo, TextFileView, TFile, TFolder } from "obsidian";
import type {
  App,
  CachedMetadata,
  EventRef,
  TAbstractFile,
  WorkspaceLeaf,
} from "obsidian";
import { vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { MemoryWorkspace } from "#__fixtures__/obsidian-workspace.ts";
import { parseFrontMatter } from "#live-text.ts";
import type { MetadataCacheSource } from "#obsidian-metadata-cache.ts";
import { heldInAnyCase } from "#__fixtures__/obsidian-vault.ts";
import type { LinkFormat, VaultSource } from "#obsidian-vault.ts";

type VaultEvent = "create" | "modify" | "rename" | "delete";
type VaultCallback = (...args: unknown[]) => void;

export class MockVault implements VaultSource {
  getConfig(key: "attachmentFolderPath"): string;
  getConfig(key: "newLinkFormat"): LinkFormat;
  getConfig(key: string): boolean;
  getConfig(key: string): string | boolean {
    if (key === "newLinkFormat") return this.newLinkFormat;
    return key === "attachmentFolderPath" ? "/" : false;
  }
  newLinkFormat: LinkFormat = "absolute";
  readonly root = makeFolder("", null, this);
  readonly files = new Map<string, TFile>();
  readonly folders = new Map<string, TFolder>([["", this.root]]);
  readonly contents = new Map<string, string>();
  readonly cachedRead = vi.fn(async (file: TFile) => this.contents.get(file.path) ?? "");

  #mtime = 1;
  readonly #listeners: Record<VaultEvent, Set<VaultCallback>> = {
    create: new Set(),
    modify: new Set(),
    rename: new Set(),
    delete: new Set(),
  };

  getRoot(): TFolder {
    return this.root;
  }

  getFolderByPath(path: string): TFolder | null {
    return this.folders.get(path) ?? null;
  }

  getFileByPath(path: string): TFile | null {
    return this.files.get(path) ?? null;
  }

  on(name: VaultEvent, callback: VaultCallback): EventRef {
    this.#listeners[name].add(callback);
    const ref = { e: this, name, callback };
    return ref;
  }

  offref(ref: EventRef): void {
    const eventRef = ref as {
      name: VaultEvent;
      callback: VaultCallback;
    };
    this.#listeners[eventRef.name].delete(eventRef.callback);
  }

  addFile(path: string, content: string): TFile {
    const folder = this.#ensureFolder(dirname(path));
    const file = makeFile(path, this.#nextStat(content), this);
    this.files.set(path, file);
    this.contents.set(path, content);
    folder.children.push(file);
    return file;
  }

  async create(path: string, content: string): Promise<TFile> {
    if (this.files.has(path)) throw new Error("File already exists.");
    return this.createFile(path, content);
  }

  async createBinary(path: string): Promise<TFile> {
    return Promise.reject(new Error(`The mock writes no binary file: ${path}`));
  }

  getAbstractFileByPathInsensitive(path: string): TAbstractFile | null {
    return (
      this.getAbstractFileByPath(path) ??
      heldInAnyCase([...this.files.values(), ...this.folders.values()], path)
    );
  }

  getAbstractFileByPath(path: string): TAbstractFile | null {
    return this.files.get(path) ?? this.folders.get(path) ?? null;
  }

  async createFolder(path: string): Promise<TFolder> {
    return this.#ensureFolder(path);
  }

  getMarkdownFiles(): TFile[] {
    return [...this.files.values()].filter((file) => file.extension === "md");
  }

  createFile(path: string, content: string): TFile {
    const file = this.addFile(path, content);
    this.#emit("create", file);
    return file;
  }

  async read(file: TFile): Promise<string> {
    const source = this.contents.get(file.path);
    if (source === undefined) throw new Error(`Missing file: ${file.path}`);
    return source;
  }

  readonly adapter = {
    getBasePath: () => "/vault",
    read: async (path: string): Promise<string> => {
      const text = this.contents.get(path);
      if (text === undefined)
        throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return text;
    },
  };

  async modify(file: TFile, content: string): Promise<void> {
    this.modifyFile(file.path, content);
  }

  async process(
    file: TFile,
    transform: (source: string) => string,
  ): Promise<string> {
    const source = this.contents.get(file.path);
    if (source === undefined) throw new Error(`Missing file: ${file.path}`);
    const result = transform(source);
    this.modifyFile(file.path, result);
    return result;
  }

  modifyFile(path: string, content: string): void {
    const file = this.files.get(path);
    if (!file) throw new Error(`Missing file: ${path}`);
    file.stat = this.#nextStat(content);
    this.contents.set(path, content);
    this.#emit("modify", file);
  }

  renameFile(oldPath: string, newPath: string): void {
    const file = this.files.get(oldPath);
    const content = this.contents.get(oldPath);
    if (!file || content === undefined)
      throw new Error(`Missing file: ${oldPath}`);

    this.#detach(file);
    this.files.delete(oldPath);
    this.contents.delete(oldPath);

    file.path = newPath;
    file.name = basename(newPath);
    file.basename = file.name.replace(/\.[^.]+$/, "");
    file.extension = file.name.split(".").at(-1) ?? "";
    file.parent = this.#ensureFolder(dirname(newPath));
    file.parent.children.push(file);
    this.files.set(newPath, file);
    this.contents.set(newPath, content);
    this.#emit("rename", file, oldPath);
  }

  deleteFile(path: string): void {
    const file = this.files.get(path);
    if (!file) throw new Error(`Missing file: ${path}`);
    this.#detach(file);
    this.files.delete(path);
    this.contents.delete(path);
    file.deleted = true;
    this.#emit("delete", file);
  }

  async trash(file: TAbstractFile, _system: boolean): Promise<void> {
    this.deleteFile(file.path);
  }

  #ensureFolder(path: string): TFolder {
    const normalized = path === "." ? "" : path;
    const existing = this.folders.get(normalized);
    if (existing) return existing;

    const parent = this.#ensureFolder(dirname(normalized));
    const folder = makeFolder(normalized, parent, this);
    parent.children.push(folder);
    this.folders.set(normalized, folder);
    return folder;
  }

  #detach(file: TAbstractFile): void {
    const siblings = file.parent?.children;
    if (!siblings) return;
    const index = siblings.indexOf(file);
    if (index >= 0) siblings.splice(index, 1);
  }

  #nextStat(content: string) {
    const now = this.#mtime++;
    return {
      type: "file" as const,
      ctime: now,
      mtime: now,
      size: content.length,
    };
  }

  #emit(name: VaultEvent, ...args: unknown[]): void {
    for (const callback of this.#listeners[name]) {
      callback(...args);
    }
  }
}

export class PluginStub {
  readonly app: App;
  public data: unknown;

  constructor(
    app: App,
    data: unknown,
  ) {
this.app = app;
this.data = data;
}

  loadData(): Promise<unknown> {
    return Promise.resolve(this.data);
  }

  async saveData(data: unknown): Promise<void> {
    this.data = data;
  }
}

export class HostTextView extends TextFileView {
  saving = false;
  #saveAgain = false;

  readonly host: ObsidianHost;
  readonly lineEndings: "keep" | "lf";

  constructor(
    host: ObsidianHost,
    lineEndings: "keep" | "lf",
  ) {
    super(
      Object.assign(
        stubService<WorkspaceLeaf>("WorkspaceLeaf", {
          updateHeader: () => {},
        }),
        { app: host.app },
      ),
    );
this.host = host;
this.lineEndings = lineEndings;

  }

  edit(text: string): void {
    this.setViewData(text, false);
  }

  override getViewData(): string {
    return this.data;
  }

  override clear(): void {
    this.data = "";
  }

  override setViewData(data: string, _clear: boolean): void {
    this.data = this.lineEndings === "lf" ? data.replaceAll("\r\n", "\n") : data;
  }

  override getViewType(): string {
    return "markdown";
  }

  override save(): Promise<void> {
    return this.host.saves.track(this.#save());
  }

  async #save(): Promise<void> {
    const file = this.file;
    if (file === null) return;
    if (this.saving) {
      this.#saveAgain = true;
      return;
    }
    const data = this.getViewData();
    this.lastSavedData = data;
    this.saving = true;
    try {
      await this.host.saves.gate();
      await this.host.vault.modify(file, data);
    } finally {
      this.saving = false;
    }
    if (this.#saveAgain) {
      this.#saveAgain = false;
      await this.#save();
    }
  }

  onDiskChange(text: string): void {
    if (this.saving || text === this.lastSavedData) return;
    if (this.getViewData() !== this.lastSavedData) return;
    this.lastSavedData = text;
    this.setViewData(text, false);
  }
}

class SaveGate {
  #held: PromiseWithResolvers<void> | null = null;
  readonly #inFlight = new Set<Promise<void>>();

  hold(): void {
    this.#held ??= Promise.withResolvers<void>();
  }

  async release(): Promise<void> {
    this.#held?.resolve();
    this.#held = null;
    await this.idle();
  }

  async idle(): Promise<void> {
    while (this.#inFlight.size > 0)
      await Promise.allSettled(this.#inFlight);
  }

  gate(): Promise<void> {
    return this.#held?.promise ?? Promise.resolve();
  }

  track(save: Promise<void>): Promise<void> {
    this.#inFlight.add(save);
    save.finally(() => this.#inFlight.delete(save)).catch(() => {});
    return save;
  }
}

type MetadataEvent = "changed";
type MetadataCallback = (
  file: TFile,
  data: string,
  cache: CachedMetadata,
) => void;

class HostMetadataCache implements MetadataCacheSource {
  readonly #parsed = new Map<string, string>();
  readonly #listeners = new Set<MetadataCallback>();
  #held = false;

  readonly vault: MockVault;

  constructor(vault: MockVault) {
this.vault = vault;
}

  readonly resolvedLinks: Record<string, Record<string, number>> = {};

  getCache(path: string): CachedMetadata | null {
    const file = this.vault.getFileByPath(path);
    return file ? this.getFileCache(file) : null;
  }

  getFirstLinkpathDest(linkpath: string, _sourcePath: string): TFile | null {
    return (
      this.vault.getFileByPath(linkpath) ??
      this.vault.getFileByPath(`${linkpath}.md`)
    );
  }

  getFileCache(file: TFile): CachedMetadata | null {
    const text = this.#held
      ? this.#parsed.get(file.path)
      : this.vault.contents.get(file.path);
    if (text === undefined) return null;
    if (!getFrontMatterInfo(text).exists) return {};
    try {
      return { frontmatter: parseFrontMatter(text) };
    } catch {
      return {};
    }
  }

  on(name: MetadataEvent | (string & {}), callback: MetadataCallback): EventRef {
    if (name === "changed") this.#listeners.add(callback);
    const ref = { e: this, callback };
    return ref;
  }

  offref(ref: EventRef): void {
    this.#listeners.delete(
      (ref as { callback: MetadataCallback }).callback,
    );
  }

  onCleanCache(callback: () => void): void {
    callback();
  }

  hold(): void {
    this.#held = true;
  }

  settle(): void {
    this.#held = false;
    for (const file of this.vault.files.values()) this.follow(file);
  }

  announceAll(): void {
    for (const file of this.vault.getMarkdownFiles()) {
      const cache = this.getFileCache(file);
      if (cache === null) continue;
      const text = this.vault.contents.get(file.path) ?? "";
      for (const callback of this.#listeners) callback(file, text, cache);
    }
  }

  follow(file: TFile): void {
    if (this.#held) return;
    const text = this.vault.contents.get(file.path);
    if (text === undefined || this.#parsed.get(file.path) === text) return;
    this.#parsed.set(file.path, text);
    const cache = this.getFileCache(file)!;
    for (const callback of this.#listeners) callback(file, text, cache);
  }
}

export type ObsidianHost = ReturnType<typeof createObsidianHost>;

export function createObsidianHost(files: Record<string, string> = {}) {
  const vault = new MockVault();
  for (const [path, text] of Object.entries(files)) vault.addFile(path, text);
  const metadataCache = new HostMetadataCache(vault);
  for (const file of vault.files.values()) metadataCache.follow(file);
  const views: HostTextView[] = [];
  const workspace = Object.assign(new MemoryWorkspace({ layoutReady: true }), {
    updateOptions: vi.fn(),
    iterateAllLeaves: (callback: (leaf: WorkspaceLeaf) => void) => {
      for (const view of views)
        callback(stubService<WorkspaceLeaf>("WorkspaceLeaf", { view }));
    },
  });
  const app = { vault, metadataCache, workspace };

  const onChange = (file: unknown) => {
    if (!(file instanceof TFile)) return;
    metadataCache.follow(file);
    const text = vault.contents.get(file.path);
    if (text === undefined) return;
    for (const view of views) if (view.file === file) view.onDiskChange(text);
  };
  vault.on("create", onChange);
  vault.on("modify", onChange);

  const host = {
    app,
    vault,
    metadataCache,
    workspace,
    saves: new SaveGate(),
    file(path: string): TFile {
      const file = vault.getFileByPath(path);
      if (!file) throw new Error(`Missing file: ${path}`);
      return file;
    },
    text(path: string): string | undefined {
      return vault.contents.get(path);
    },
    openInEditor(
      file: TFile,
      options: { lineEndings?: "keep" | "lf" } = {},
    ): HostTextView {
      const view = new HostTextView(host, options.lineEndings ?? "keep");
      const text = vault.contents.get(file.path) ?? "";
      view.file = file;
      view.lastSavedData = text;
      view.setViewData(text, true);
      views.push(view);
      return view;
    },
  };
  return host;
}

function makeFolder(
  path: string,
  parent: TFolder | null,
  vault: unknown,
): TFolder {
  const folder = new TFolder();
  folder.vault = vault as never;
  folder.path = path;
  folder.name = basename(path);
  folder.parent = parent;
  folder.children = [];
  return folder;
}

function makeFile(path: string, stat: TFile["stat"], vault: MockVault): TFile {
  const file = new TFile();
  file.vault = vault as never;
  file.path = path;
  file.name = basename(path);
  file.basename = file.name.replace(/\.[^.]+$/, "");
  file.extension = file.name.split(".").at(-1) ?? "";
  file.parent = vault.getFolderByPath(dirname(path)) ?? vault.getRoot();
  file.stat = stat;
  return file;
}

function basename(path: string): string {
  return path.split("/").at(-1) ?? "";
}
