import type { Observable } from "#/core/index.ts";
import type {
  EmbedCreator,
  EmbedRegistry,
  ViewRegistry,
} from "#/obsidian/private.ts";
import type { App, TFile } from "obsidian";

export type TakeoverState = "off" | "on" | "unavailable";

const EXTENSION = "pdf";

interface Registries {
  readonly views: ViewRegistry;
  readonly embeds: EmbedRegistry;
}

interface Saved {
  readonly viewType: string | undefined;
  readonly creator: EmbedCreator | undefined;
}

function hasMembers(
  value: unknown,
  records: readonly string[],
  methods: readonly string[],
): boolean {
  if (typeof value !== "object" || value === null) return false;
  const members = value as Record<string, unknown>;
  return (
    records.every(
      (name) => typeof members[name] === "object" && members[name] !== null,
    ) && methods.every((name) => typeof members[name] === "function")
  );
}

function registriesOf(app: App): Registries | null {
  const viewRegistry: unknown = Reflect.get(app, "viewRegistry");
  const embedRegistry: unknown = Reflect.get(app, "embedRegistry");
  if (
    !hasMembers(
      viewRegistry,
      ["typeByExtension"],
      ["registerExtensions", "unregisterExtensions"],
    ) ||
    !hasMembers(
      embedRegistry,
      ["embedByExtension"],
      ["registerExtension", "unregisterExtension"],
    )
  ) {
    return null;
  }
  return {
    views: viewRegistry as ViewRegistry,
    embeds: embedRegistry as EmbedRegistry,
  };
}

export type EmbedRoute = (file: TFile, subpath: string) => boolean;

export interface Takeover extends Disposable {
  readonly state: Observable<TakeoverState>;
  set(on: boolean): TakeoverState;
  routeEmbeds(route: EmbedRoute): () => void;
}

export function makeTakeover(
  app: App,
  options: {
    readonly viewType: string;
    readonly creator: EmbedCreator;
    readonly report: (error: unknown, where: { phase: string }) => void;
  },
): Takeover {
  const listeners = new Set<
    (value: TakeoverState, previous: TakeoverState) => void
  >();
  let state: TakeoverState = "off";
  let saved: Saved | null = null;
  let installed: "all" | "embeds" | null = null;
  let reported = false;
  const routes = new Set<EmbedRoute>();
  const routed: EmbedCreator = (context, file, subpath) =>
    [...routes].some((route) => route(file, subpath))
      ? options.creator(context, file, subpath)
      : (saved?.creator?.(context, file, subpath) ?? null);

  const change = (next: TakeoverState): TakeoverState => {
    const previous = state;
    if (next === previous) return next;
    state = next;
    for (const listener of listeners) {
      try {
        listener(next, previous);
      } catch (error) {
        options.report(error, { phase: "subscribe:takeover" });
      }
    }
    return next;
  };

  const restore = (): void => {
    const registries = registriesOf(app);
    const kept = saved;
    saved = null;
    installed = null;
    if (!registries || !kept) return;
    const { views, embeds } = registries;
    views.unregisterExtensions([EXTENSION]);
    if (kept.viewType !== undefined) {
      views.registerExtensions([EXTENSION], kept.viewType);
    }
    embeds.unregisterExtension(EXTENSION);
    if (kept.creator !== undefined) {
      embeds.registerExtension(EXTENSION, kept.creator);
    }
  };

  const install = (want: "all" | "embeds"): boolean => {
    const registries = registriesOf(app);
    if (!registries) return false;
    const { views, embeds } = registries;
    saved ??= {
      viewType: views.typeByExtension[EXTENSION],
      creator: embeds.embedByExtension[EXTENSION],
    };
    const viewType = want === "all" ? options.viewType : saved.viewType;
    views.unregisterExtensions([EXTENSION]);
    if (viewType !== undefined) views.registerExtensions([EXTENSION], viewType);
    embeds.unregisterExtension(EXTENSION);
    embeds.registerExtension(
      EXTENSION,
      want === "all" ? options.creator : routed,
    );
    installed = want;
    return true;
  };

  const take = (): TakeoverState => {
    if (installed === "all") return change("on");
    if (!install("all")) {
      if (!reported) {
        reported = true;
        options.report(
          new Error(
            "Obsidian's view or embed registry has no shape this reader knows; PDFs stay with Obsidian's viewer",
          ),
          { phase: "takeover" },
        );
      }
      return change("unavailable");
    }
    return change("on");
  };

  return {
    state: {
      get: () => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    set: (on) => {
      if (on) return take();
      restore();
      if (routes.size > 0) install("embeds");
      return change("off");
    },
    routeEmbeds: (route) => {
      routes.add(route);
      if (installed === null && state !== "on") install("embeds");
      return () => {
        if (!routes.delete(route)) return;
        if (routes.size === 0 && installed === "embeds") restore();
      };
    },
    [Symbol.dispose]: () => {
      restore();
      routes.clear();
      state = "off";
      listeners.clear();
    },
  };
}
