import { Context, Effect, FileSystem, Layer, Schema } from "effect";
import { join, resolve } from "node:path";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { layerTestVaultDisk } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault-disk.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import {
  DATA_DIR as RESOLVER_DATA_DIR,
  openResolver,
} from "@zotlit/plugin-services/obsidian/attachment-resolver/__fixtures__.ts";
import type { ResolverHarnessOptions } from "@zotlit/plugin-services/obsidian/attachment-resolver/__fixtures__.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { defaults } from "./settings.ts";

import { layerTargetOpener } from "#desktop/attachment-open/open-target.ts";
import type { NativeOpener } from "#desktop/attachment-open/open-target.ts";
import { TargetOpener } from "#obsidian/attachment-open/open-target.ts";
import type { ReaderOutcome } from "#obsidian/attachment-open/open-target.ts";
import type { ObsidianOpenableAttachment } from "#core/attachment-open/resolve.ts";

export const VAULT = resolve("/fixture/vault");
export const DATA_DIR = resolve(RESOLVER_DATA_DIR);

class FixtureReaderFailed extends Schema.TaggedError<
  FixtureReaderFailed,
  { readonly brand: unique symbol }
>()("FixtureReaderFailed", { path: Schema.String }) {}

export const FILES = {
  rougier: join(VAULT, "attachments", "rougier-2014.pdf"),
  stored: join(DATA_DIR, "storage", "PDFSTR22", "sakimas song.pdf"),
  grouped: join(DATA_DIR, "storage", "RGRGRUP9", "shared.pdf"),
} as const;

export const OPENER_ROWS = `
  insert into libraries (libraryID, type) values (1, 'user'), (2, 'group');
  insert into groups (groupID, libraryID, name)
    values (4200309, 2, 'Shared Reading');
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
    values
      (20, 1, '2025-02-20 12:00:00', '2025-02-20 12:00:00', 1, 'SAKIMA22'),
      (21, 2, '2025-02-20 12:00:00', '2025-02-20 12:00:00', 1, 'PDFSTR22'),
      (22, 2, '2025-02-20 12:00:00', '2025-02-20 12:00:00', 1, 'EPUBSTR2'),
      (24, 2, '2025-02-17 12:00:00', '2025-02-17 12:00:00', 1, 'LINKURL2'),
      (30, 2, '2025-02-04 12:00:00', '2025-02-04 12:00:00', 2, 'RGRGRUP9'),
      (31, 1, '2025-02-04 12:00:00', '2025-02-04 12:00:00', 2, 'RUGIERG9'),
      (46, 1, '2025-02-04 12:00:00', '2025-02-04 12:00:00', 1, 'RUGIER24'),
      (47, 2, '2025-02-04 12:00:00', '2025-02-04 12:00:00', 1, 'RGRPDF24'),
      (60, 2, '2025-02-05 12:00:00', '2025-02-05 12:00:00', 1, 'RGRCPYB8'),
      (61, 1, '2025-02-05 12:00:00', '2025-02-05 12:00:00', 1, 'RUGIERC8');
  insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
    values
      (21, 20, 0, 'application/pdf', 'storage:sakimas song.pdf'),
      (22, 20, 0, 'application/epub+zip', 'storage:sakimas-song.epub'),
      (24, 20, 3, 'text/html', null),
      (30, 31, 0, 'application/pdf', 'storage:shared.pdf'),
      (47, 46, 2, 'application/pdf', '${FILES.rougier}'),
      (60, 61, 2, 'application/pdf', '${FILES.rougier}');
`;

export interface OpenerHarnessOptions extends Omit<
  ResolverHarnessOptions,
  "rows"
> {
  notOnDisk?: readonly string[];
  notFoundByReader?: readonly string[];
  broken?: readonly string[];
  native?: NativeOpener;
  /** By path. */
  md5s?: Readonly<Record<string, string>>;
  settings?: Settings;
}

export async function openOpener(
  {
    notOnDisk = [],
    notFoundByReader = [],
    broken = [],
    native,
    md5s = {},
    settings = defaults,
    ...options
  }: OpenerHarnessOptions = {},
  context: Context.Context<never> = Context.empty(),
) {
  await using stack = new AsyncDisposableStack();
  const opened: { attachment: ObsidianOpenableAttachment; pane: unknown }[] =
    [];
  const handed: string[] = [];
  const harness = await openResolver(
    { rows: OPENER_ROWS, dataDir: DATA_DIR, ...options },
    context,
  );
  stack.defer(() => harness.close());
  const notifier = testNotifier();
  const runtime = buildRuntime(
    layerTargetOpener({
      reader: Effect.succeed({
        open: (
          attachment,
          pane,
        ): Effect.Effect<ReaderOutcome, FixtureReaderFailed> => {
          if (broken.includes(attachment.absolutePath))
            return Effect.fail(
              FixtureReaderFailed.make({ path: attachment.absolutePath }),
            );
          if (notFoundByReader.includes(attachment.absolutePath))
            return Effect.succeed("file-missing");
          opened.push({ attachment, pane });
          return Effect.succeed("opened");
        },
      }),
      native: native ?? ((url) => void handed.push(url)),
      md5Of: ({ absolutePath }) => Effect.succeed(md5s[absolutePath] ?? null),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(AttachmentResolver, harness.service),
          Layer.mock(PluginSettings, { current: Effect.sync(() => settings) }),
          Layer.succeed(
            ObsidianEnv,
            stubService<ObsidianEnv["Service"]>("ObsidianEnv", { os: "linux" }),
          ),
          layerTestVaultDisk({ basePath: VAULT }),
          notifier.layer,
          FileSystem.layerNoop({
            exists: (path) => Effect.succeed(!notOnDisk.includes(path)),
          }),
        ),
      ),
      Layer.provideMerge(Layer.succeedContext(context)),
    ),
    stack,
  );
  await runtime.context();
  const opener = runtime.runSync(TargetOpener);
  const owned = stack.move();
  return {
    ...harness,
    opener,
    bridge: effectBridge(runtime),
    opened,
    handed,
    notices: notifier.notices,
    close: () => owned.disposeAsync(),
  };
}

export const openerFixture = Effect.fnUntraced(function* (
  options: OpenerHarnessOptions = {},
) {
  const context = yield* Effect.context<never>();
  return yield* Effect.acquireRelease(
    Effect.promise(() => openOpener(options, context)),
    (harness) => Effect.promise(() => harness.close()),
  );
});

export async function openerHarness(
  stack: AsyncDisposableStack,
  options: OpenerHarnessOptions = {},
) {
  const harness = await openOpener(options);
  stack.defer(() => harness.close());
  return harness;
}
