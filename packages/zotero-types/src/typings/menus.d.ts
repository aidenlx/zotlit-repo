// Zotero 9.0.3: chrome/content/zotero/xpcom/pluginAPI/{menuManager,itemTreeManager}.js.
// Derived from Zotero sources; Copyright Corporation for Digital Scholarship, AGPL-3.0-or-later.
declare namespace _ZoteroTypes {
  namespace MenuManager {
    interface BaseMenuContext {
      setVisible(value: boolean): void;
      setEnabled(value: boolean): void;
    }
    interface LibraryMenuContext extends BaseMenuContext {
      items?: Zotero.Item[];
      collectionTreeRow?: CollectionTree;
    }
    interface TargetToContextMap {
      "main/library/item": LibraryMenuContext;
      "main/library/collection": LibraryMenuContext;
      "main/menubar/tools": BaseMenuContext;
    }
    type ValidTarget = keyof TargetToContextMap;
    interface MenuData<C> {
      menuType: "menuitem" | "submenu" | "separator";
      l10nID?: string;
      l10nArgs?: string;
      icon?: string;
      menus?: MenuData<C>[];
      onShowing?(event: Event, context: C): void;
      onCommand?(event: Event, context: C): void;
    }
    interface MenuOptions<T extends ValidTarget> {
      menuID: string;
      pluginID: string;
      target: T;
      menus: MenuData<TargetToContextMap[T]>[];
    }
  }
  namespace ItemTreeManager {
    interface ItemTreeColumnOptions {
      dataKey: string;
      label: string;
      iconPath?: string;
      fixedWidth?: boolean;
      width?: string;
      pluginID: string;
      dataProvider?(item: Zotero.Item): string;
      renderCell?(
        index: number,
        data: string,
        column: ItemTreeColumnOptions & { className: string },
        first: boolean,
        doc: Document,
      ): HTMLElement;
      zoteroPersist?: string[];
    }
  }
}
declare namespace Zotero {
  const MenuManager: {
    registerMenu<T extends _ZoteroTypes.MenuManager.ValidTarget>(
      options: _ZoteroTypes.MenuManager.MenuOptions<T>,
    ): string | false;
    unregisterMenu(id: string): boolean;
  };
  const ItemTreeManager: {
    registerColumn(
      options: _ZoteroTypes.ItemTreeManager.ItemTreeColumnOptions,
    ): string | false;
    unregisterColumn(key: string): boolean;
    refreshColumns(): void;
  };
}
