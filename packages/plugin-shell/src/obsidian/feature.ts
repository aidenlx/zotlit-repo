import type {
  Context,
  Effect,
  Layer,
  ManagedRuntime,
  Scope,
  Stream,
} from "effect";
import type {
  App,
  ObsidianProtocolData,
  Plugin,
  PluginManifest,
  SettingDefinitionItem,
} from "obsidian";

import type { CliHost } from "@zotlit/obsidian-kit/cli-command.ts";
import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { RunningVersion } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type {
  SettingsEntries,
  SettingsSlice,
  SliceSettings,
} from "@zotlit/plugin-services/core/settings/slice.ts";
import type {
  FileMenuSegment,
  FolderMenuSegment,
} from "@zotlit/plugin-services/obsidian/file-menu.ts";
import type {
  SettingTabContext,
  SettingTabSlots,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import type {
  SettingTabEnv,
  SettingTabSyncEnv,
} from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import type { SettingsMutationError } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import type { ShellBase } from "./base.ts";

export type Tag = Context.Service.Any;

export type IdOf<T> = T extends Context.Key<infer I, unknown> ? I : never;

export interface ServiceGroup<in P = never, out R = unknown> {
  readonly name: string;
  readonly layer: Layer.Layer<P>;
  readonly provides: readonly Tag[];
  readonly requires: readonly Tag[];
  readonly "~requires"?: () => R;
}

/** One tuple for each member, so that TypeScript displays each missing service separately. */
export type Listed<T> = T extends unknown ? [T] : never;

type ListedReads<Reads, R> = [Exclude<Reads, R | ShellBase>] extends [never]
  ? unknown
  : { readonly "~unlisted": Listed<Exclude<Reads, R | ShellBase>> };

export function shellProvided<A, E, R>(
  layer: Layer.Layer<A, E, R>,
): Layer.Layer<A, E>;
export function shellProvided<A, R>(
  effect: Effect.Effect<A, never, R>,
): Effect.Effect<A>;
export function shellProvided<A, E, R>(
  handle: (data: ObsidianProtocolData) => Effect.Effect<A, E, R>,
): (data: ObsidianProtocolData) => Effect.Effect<A>;
export function shellProvided<R>(
  contribution: SettingTabContribution<R>,
): SettingTabContribution;
export function shellProvided(part: unknown): unknown {
  return part;
}

export function serviceGroup<
  const P extends readonly [Tag, ...Tag[]],
  Reads,
  const R extends readonly Tag[] = readonly [],
>(
  name: string,
  ports: { readonly provides: P; readonly requires?: R },
  layer: Layer.Layer<IdOf<P[number]>, never, Reads> &
    ListedReads<Reads, IdOf<R[number]>>,
): ServiceGroup<IdOf<P[number]>, IdOf<R[number]>> {
  return {
    name,
    layer: shellProvided(layer),
    provides: ports.provides,
    requires: ports.requires ?? [],
  };
}

export interface Registration<out R = unknown> {
  readonly name: string;
  readonly layer: Layer.Layer<never, never, never>;
  readonly "~requires"?: () => R;
}

export function registration<R>(
  name: string,
  layer: Layer.Layer<never, never, R>,
): Registration<Exclude<R, ShellBase>> {
  return { name, layer: shellProvided(layer) };
}

export interface ProtocolHandler<
  out R = unknown,
  out A extends string = string,
> {
  readonly action: A;
  readonly handle: (data: ObsidianProtocolData) => Effect.Effect<unknown>;
  readonly query?: (data: Record<string, unknown>) => unknown;
  readonly "~requires"?: () => R;
}

export function protocolHandler<R, E, const A extends string>(
  action: A & (A extends `zotlit/${string}` ? never : unknown),
  handle: (data: ObsidianProtocolData) => Effect.Effect<unknown, E, R>,
): ProtocolHandler<Exclude<R, ShellBase | Scope.Scope>, A> {
  return { action, handle: shellProvided(handle) };
}

export function linkHandler<R, E, const A extends string, Q>(
  link: {
    readonly action: A;
    readonly query: (data: Record<string, unknown>) => Q;
  },
  handle: (
    data: ObsidianProtocolData,
    query: (data: Record<string, unknown>) => Q,
  ) => Effect.Effect<unknown, E, R>,
): ProtocolHandler<Exclude<R, ShellBase | Scope.Scope>, A> {
  return {
    action: link.action,
    query: link.query,
    handle: shellProvided((data: ObsidianProtocolData) =>
      handle(data, link.query),
    ),
  };
}

export type ShellPluginInstance = Plugin & CliHost & RunningVersion;

export interface FeatureContext {
  readonly plugin: ShellPluginInstance;
  readonly app: App;
  readonly manifest: PluginManifest;
  readonly stack: AsyncDisposableStack;
  readonly runtime: ManagedRuntime.ManagedRuntime<never, never>;
  readonly bridge: EffectBridge;
  readonly read: <A, R>(effect: Effect.Effect<A, never, R>) => A;
  readonly handlesOf: <H>(feature: Feature<ServiceGroup, unknown, H>) => H;
}

export interface ControlCodec {
  readonly claims: (key: string) => boolean;
  readonly read: (
    key: string,
  ) => Effect.Effect<unknown, never, SettingTabSyncEnv>;
  readonly write: (
    key: string,
    value: unknown,
  ) => Effect.Effect<
    unknown,
    SettingsMutationError | DeviceStorageError,
    SettingTabEnv
  >;
}

export type SettingRows = (
  ctx: SettingTabContext,
) => SettingDefinitionItem<string>[];

export interface SettingTabContribution<out R = never> {
  readonly entries?: Readonly<Record<string, SettingRows>>;
  readonly slots?: Partial<
    Readonly<Record<keyof SettingTabSlots, SettingRows>>
  >;
  /**
   * Changes of row membership, such as a new effective listener port or Library
   * Scope: a rebuild renders every render row again. Normal scalar setting edits
   * follow Obsidian's render cycle, so that inputs keep focus. The tab itself
   * follows each load that a row reads.
   */
  readonly rebuild?: readonly Effect.Effect<Stream.Stream<unknown>, never, R>[];
  readonly controls?: readonly ControlCodec[];
}

export interface FeatureMenus {
  readonly fileMenu?: Readonly<Record<string, FileMenuSegment>>;
  readonly folderMenu?: Readonly<Record<string, FolderMenuSegment>>;
}

export interface Feature<
  out G extends ServiceGroup = ServiceGroup,
  out R = unknown,
  out H = unknown,
  out S = unknown,
  out L = unknown,
> {
  readonly name: string;
  readonly services: readonly G[];
  readonly registrations: readonly Registration[];
  readonly settings: readonly SettingsSlice<SettingsEntries>[];
  readonly settingTab: SettingTabContribution;
  readonly protocol: readonly ProtocolHandler[];
  readonly handles: (ctx: FeatureContext) => H;
  readonly onload: (ctx: FeatureContext) => FeatureMenus | void;
  readonly base?: Feature;
  readonly "~requires"?: () => R;
  readonly "~settings"?: () => S;
  readonly "~linkActions"?: () => L;
}

type SlicesSettings<T> =
  T extends SettingsSlice<SettingsEntries> ? SliceSettings<T> : never;

type GroupRequires<G> =
  G extends ServiceGroup<never, infer R>
    ? R
    : G extends Registration<infer R>
      ? R
      : G extends ProtocolHandler<infer R>
        ? R
        : never;

type HandlerActions<T> =
  T extends ProtocolHandler<unknown, infer A> ? A : never;

export interface FeatureParts<
  S extends readonly ServiceGroup[],
  G extends readonly Registration[],
  A extends readonly ProtocolHandler[],
  H,
  K extends readonly SettingsSlice<SettingsEntries>[],
> {
  readonly name: string;
  readonly services?: S;
  readonly registrations?: G;
  readonly settings?: K;
  readonly settingTab?: SettingTabContribution<unknown>;
  readonly protocol?: A;
  readonly handles?: (ctx: FeatureContext) => H;
  readonly onload?: (ctx: FeatureContext) => FeatureMenus | void;
}

export function defineFeature<
  const S extends readonly ServiceGroup[] = readonly [],
  const G extends readonly Registration[] = readonly [],
  const A extends readonly ProtocolHandler[] = readonly [],
  H = Record<never, never>,
  const K extends readonly SettingsSlice<SettingsEntries>[] = readonly [],
>(
  parts: FeatureParts<S, G, A, H, K>,
): Feature<
  S[number],
  GroupRequires<S[number] | G[number] | A[number]>,
  H,
  SlicesSettings<K[number]>,
  HandlerActions<A[number]>
> {
  return {
    name: parts.name,
    services: parts.services ?? [],
    registrations: parts.registrations ?? [],
    settings: parts.settings ?? [],
    settingTab: shellProvided(parts.settingTab ?? {}),
    protocol: parts.protocol ?? [],
    handles: parts.handles ?? (() => ({}) as H),
    onload: parts.onload ?? (() => undefined),
  };
}

export function extendFeature<
  B extends Feature<ServiceGroup, unknown, object>,
  const S extends readonly ServiceGroup[] = readonly [],
  const G extends readonly Registration[] = readonly [],
  const A extends readonly ProtocolHandler[] = readonly [],
  H = Record<never, never>,
  const K extends readonly SettingsSlice<SettingsEntries>[] = readonly [],
>(
  base: B,
  parts: Omit<FeatureParts<S, G, A, H, K>, "name">,
): Feature<
  FeatureGroups<B> | S[number],
  FeatureRequires<B> | GroupRequires<S[number] | G[number] | A[number]>,
  FeatureHandles<B> & H,
  FeatureSettings<B> | SlicesSettings<K[number]>,
  FeatureLinkActions<B> | HandlerActions<A[number]>
> {
  const extension = defineFeature({ name: base.name, ...parts });
  return {
    name: base.name,
    base,
    services: [...base.services, ...extension.services],
    registrations: [...base.registrations, ...extension.registrations],
    settings: [...base.settings, ...extension.settings],
    settingTab: mergeSettingTab(base, extension.settingTab),
    protocol: [...base.protocol, ...extension.protocol],
    handles: (ctx) =>
      ({
        ...base.handles(ctx),
        ...extension.handles(ctx),
      }) as FeatureHandles<B> & H,
    onload: (ctx) => {
      const before = base.onload(ctx) ?? {};
      const after = extension.onload(ctx) ?? {};
      return {
        fileMenu: { ...before.fileMenu, ...after.fileMenu },
        folderMenu: { ...before.folderMenu, ...after.folderMenu },
      };
    },
  };
}

function mergeSettingTab(
  base: Feature,
  extension: SettingTabContribution,
): SettingTabContribution {
  const entries = { ...base.settingTab.entries };
  for (const [id, rows] of Object.entries(extension.entries ?? {})) {
    if (id in entries)
      throw new Error(`${base.name} gives the setting entry ${id} twice`);
    entries[id] = rows;
  }
  const slots: Partial<Record<string, SettingRows>> = {
    ...base.settingTab.slots,
  };
  const added: Partial<Record<string, SettingRows>> = extension.slots ?? {};
  for (const [id, rows] of Object.entries(added)) {
    const before = slots[id];
    if (!rows) continue;
    slots[id] = before ? (ctx) => [...before(ctx), ...rows(ctx)] : rows;
  }
  return {
    entries,
    slots,
    rebuild: [...(base.settingTab.rebuild ?? []), ...(extension.rebuild ?? [])],
    controls: [
      ...(base.settingTab.controls ?? []),
      ...(extension.controls ?? []),
    ],
  };
}

export type ProvidesOf<F extends readonly Feature[]> = Layer.Success<
  F[number]["services"][number]["layer"]
>;
type FeatureGroups<T> = T extends Feature<infer G> ? G : never;

export type RequiresOf<F extends readonly Feature[]> = FeatureRequires<
  F[number]
>;
type FeatureRequires<T> = T extends Feature<ServiceGroup, infer R> ? R : never;

export type OpenPorts<F extends readonly Feature[], Shell = never> = Exclude<
  RequiresOf<F>,
  ProvidesOf<F> | ShellBase | Shell
>;

type UnionToIntersection<U> = (
  U extends unknown ? (value: U) => void : never
) extends (value: infer I) => void
  ? I
  : never;

export type HandlesOf<F extends readonly Feature[]> = UnionToIntersection<
  FeatureHandles<F[number]>
>;
type FeatureHandles<T> =
  T extends Feature<ServiceGroup, unknown, infer H> ? H : never;

type FeatureSettings<T> =
  T extends Feature<ServiceGroup, unknown, unknown, infer S> ? S : never;

export type LinkActionsOf<F extends readonly Feature[]> = FeatureLinkActions<
  F[number]
>;
type FeatureLinkActions<T> =
  T extends Feature<ServiceGroup, unknown, unknown, unknown, infer L>
    ? L
    : never;

export type ComposedSettings<F extends readonly Feature[]> =
  UnionToIntersection<FeatureSettings<F[number]>>;
