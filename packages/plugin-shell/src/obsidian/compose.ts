import type { GroupNode } from "#core/graph.ts";
import { Layer, Schema } from "effect";
import type { Plugin } from "obsidian";

import type { CliHost } from "@zotlit/obsidian-kit/cli-command.ts";
import type { RunningVersion } from "@zotlit/obsidian-kit/plugin-host.ts";
import { layerViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type {
  ViewRegistry,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import type { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";
import type { RequiredPackName } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import type {
  Settings,
  SettingsDefinition,
} from "@zotlit/plugin-services/core/settings/schema.ts";
import type { LanguagePacks } from "@zotlit/plugin-services/obsidian/language-pack.ts";
import type { SettingTabEnv } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import type { SettingTab } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import type { PluginSettingsOptions } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import type { ShellBase } from "./base.ts";
import { layerShellBase, shellBaseKeys } from "./base.ts";
import type {
  Feature,
  Listed,
  OpenPorts,
  ProvidesOf,
  ServiceGroup,
} from "./feature.ts";
import { shellProvided } from "./feature.ts";
import type { PackProblem } from "./pack-gate-state.ts";
import { layerProtocolHandlers } from "./protocol.ts";
import { layerSettingTab } from "./setting-tab/layer.ts";
import type { SettingTabOrder } from "./setting-tab/tab.ts";

import { buildOrder, stackGroups } from "#core/graph.ts";
import { startingAs } from "#core/startup-failure.ts";

export type ShellProvides = ViewRegistry;

type ShellReads = ViewServices | Exclude<SettingTabEnv, SettingTab>;

export type MissingServices<F extends readonly Feature[]> =
  | OpenPorts<F, ShellProvides>
  | Exclude<ShellReads, ProvidesOf<F> | ShellBase | ShellProvides>;

export type LinkActionsCheck<Registered, Given> = ([
  Exclude<Registered, Given>,
] extends [never]
  ? unknown
  : {
      readonly missingLinkActions: Listed<Exclude<Registered, Given>>;
    }) &
  ([Exclude<Given, Registered>] extends [never]
    ? unknown
    : {
        readonly unregisteredLinkActions: Listed<Exclude<Given, Registered>>;
      });

export interface HostDeclaration<F extends readonly Feature[]> {
  readonly features: F;
  readonly settings: PluginSettingsOptions;
  readonly languagePacks: LanguagePacks;
  readonly requiredPack: RequiredPackName;
  readonly settingTab: SettingTabOrder;
  readonly fileMenu: readonly string[];
  readonly folderMenu: readonly string[];
}

export function defineHost<
  const F extends readonly Feature[],
  M = MissingServices<F>,
>(
  host: HostDeclaration<F> &
    ([M] extends [never] ? unknown : { readonly missingServices: Listed<M> }),
): HostDeclaration<F> {
  return host;
}

function settingsSchemaOf(
  entries: Record<string, Schema.Top>,
): SettingsDefinition["schema"];
function settingsSchemaOf(entries: Record<string, Schema.Top>): unknown {
  return Schema.Struct(entries);
}

export function settingsDefinitionOf(
  features: readonly Feature[],
): SettingsDefinition {
  const entries: Record<string, Schema.Top> = {};
  const defaults: Record<string, unknown> = {};
  for (const feature of features)
    for (const slice of feature.settings)
      for (const [key, schema] of Object.entries(slice.entries)) {
        if (key in entries)
          throw new Error(
            `${feature.name} claims the settings key ${key} twice`,
          );
        entries[key] = schema;
        defaults[key] = (slice.defaults as Record<string, unknown>)[key];
      }
  return {
    schema: settingsSchemaOf(entries),
    defaults: Object.freeze(defaults) as Readonly<Settings>,
  };
}

export function pluginGraph<F extends readonly Feature[]>(
  plugin: Plugin & CliHost & RunningVersion,
  host: HostDeclaration<F>,
  {
    built,
    packProblem,
  }: {
    readonly built: Layer.Layer<GraphBuilt>;
    readonly packProblem: PackProblem | null;
  },
): Layer.Layer<ProvidesOf<F> | ShellBase | ShellProvides> {
  const services = featureServices(
    host.features,
    layerShellBase(plugin, {
      settings: host.settings,
      languagePacks: host.languagePacks,
      requiredPack: host.requiredPack,
      built,
      packProblem,
    }),
  );
  return shellProvided(
    pluginRegistrations(host).pipe(Layer.provideMerge(services)),
  );
}

export function pluginRegistrations<F extends readonly Feature[]>(
  host: HostDeclaration<F>,
): Layer.Layer<ShellProvides, never, ProvidesOf<F> | ShellBase> {
  return shellProvided(
    Layer.mergeAll(
      layerProtocolHandlers(
        host.features.flatMap((feature) => feature.protocol),
      ).pipe(startingAs("ProtocolHandlers")),
      ...host.features.flatMap((feature) =>
        feature.registrations.map((entry) =>
          entry.layer.pipe(startingAs(entry.name)),
        ),
      ),
      layerSettingTab(host.features, host.settingTab).pipe(
        startingAs("SettingTab"),
      ),
    ).pipe(
      Layer.provideMerge(layerViewRegistry.pipe(startingAs("ViewRegistry"))),
    ),
  );
}

export function featureServices<F extends readonly Feature[]>(
  features: F,
  base: Layer.Layer<ShellBase>,
): Layer.Layer<ProvidesOf<F> | ShellBase> {
  const groups: F[number]["services"][number][] = [];
  for (const feature of features) groups.push(...feature.services);
  const order = buildOrder(groups.map(groupNode), shellBaseKeys);
  return stackGroups(
    base,
    order.map(({ group }) => group),
  );
}

export function serviceOrder(features: readonly Feature[]): string[] {
  return buildOrder(
    features.flatMap((feature) => feature.services).map(groupNode),
    shellBaseKeys,
  ).map(({ name }) => name);
}

function groupNode<G extends ServiceGroup>(group: G): GroupNode & { group: G } {
  return {
    name: group.name,
    provides: group.provides.map((tag) => tag.key),
    requires: group.requires.map((tag) => tag.key),
    group,
  };
}
