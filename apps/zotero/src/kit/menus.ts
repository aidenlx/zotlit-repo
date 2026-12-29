import type { FluentMessageId } from "#types/fluent.ts";
import type { Scope } from "effect";
import { Context, Effect, Layer, Schema } from "effect";

import { logText } from "@zotlit/shared/log-text";

import { ADDON_ID } from "#constant.ts";

type MenuData<C> = _ZoteroTypes.MenuManager.MenuData<C>;
type ValidTarget = _ZoteroTypes.MenuManager.ValidTarget;
type ContextOf<T extends ValidTarget> =
  _ZoteroTypes.MenuManager.TargetToContextMap[T];
export type LibraryMenuContext = _ZoteroTypes.MenuManager.LibraryMenuContext;

type TypedMenuData<C> = Omit<MenuData<C>, "l10nID" | "menus"> & {
  l10nID?: FluentMessageId;
  menus?: TypedMenuData<C>[];
};

type TypedMenuOptions<T extends ValidTarget> = Omit<
  _ZoteroTypes.MenuManager.MenuOptions<T>,
  "menus"
> & {
  menus: TypedMenuData<ContextOf<T>>[];
};

type CompanionMenu<T extends ValidTarget> = Omit<
  TypedMenuOptions<T>,
  "pluginID"
>;

export class MenuRefused extends Schema.TaggedError<
  MenuRefused,
  { readonly brand: unique symbol }
>()("MenuRefused", { menuID: Schema.String }) {
  override get message(): string {
    return `MenuManager.registerMenu failed for ${this.menuID}`;
  }
}

export class Menus extends Context.Service<
  Menus,
  {
    readonly register: <T extends ValidTarget>(
      menu: CompanionMenu<T>,
    ) => Effect.Effect<void, MenuRefused, Scope.Scope>;
  }
>()("zotlit/zotero/Menus") {}

export function registerMenu<T extends ValidTarget>(
  options: TypedMenuOptions<T>,
): string | false {
  return Zotero.MenuManager.registerMenu(options);
}

export const layerMenus = Layer.succeed(Menus, {
  register: Effect.fnUntraced(function* <T extends ValidTarget>(
    menu: CompanionMenu<T>,
  ) {
    yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const id = registerMenu({ ...menu, pluginID: ADDON_ID });
        if (id !== false) return id;
        yield* Effect.logError("MenuManager.registerMenu returned false").pipe(
          Effect.annotateLogs({
            menuID: logText("schemaWord", menu.menuID),
            pluginID: ADDON_ID,
          }),
        );
        return yield* MenuRefused.make({ menuID: menu.menuID });
      }),
      (id) => Effect.sync(() => Zotero.MenuManager.unregisterMenu(id)),
    );
  }),
});

/** In Zotero 10 the `collectionTreeRow` getter warns, and throws when several rows are selected. */
export function contextRow(
  context: LibraryMenuContext,
): Zotero.CollectionTreeRow | undefined {
  if ("collectionTreeRows" in context) {
    const rows = context.collectionTreeRows;
    return rows?.length === 1 ? rows[0] : undefined;
  }
  return context.collectionTreeRow;
}
