import type { MenuItem, ReaderHost } from "#/core/index.ts";

import { englishT } from "#/core/index.ts";
import { plainPopover } from "#test/popover.ts";
import { plainSheet } from "#test/sheet.ts";
import { testStorage } from "#test/storage.ts";

export interface TestHost extends ReaderHost {
  readonly menus: (readonly MenuItem[])[];
  readonly copied: string[];
  readonly opened: string[];
  readonly reports: {
    readonly error: unknown;
    readonly extension: string | undefined;
    readonly phase: string;
  }[];
  choose(id: string): void;
}

export function testHost(name = "document.pdf"): TestHost {
  const host: TestHost = {
    menus: [],
    copied: [],
    opened: [],
    reports: [],
    platform: { phone: false, touchScreen: false },
    lowerEdge: {
      get: () => ({ covered: 0, keyboard: 0 }),
      subscribe: () => () => {},
    },
    holdBack: () => () => {},
    t: englishT,
    dateTime: (iso) => iso,
    icon: (element, icon) => {
      element.dataset.icon = icon;
    },
    menu: (_at, items) => {
      host.menus.push(items);
    },
    popover: plainPopover,
    sheet: plainSheet,
    findWords: async () =>
      (await import("@zotlit/shared/search-fold")).searchRanges,
    copy: async (text) => {
      host.copied.push(text);
    },
    link: (subpath, alias) =>
      `[[${name}${subpath}${alias === undefined ? "" : `|${alias}`}]]`,
    openExternal: (url) => {
      host.opened.push(url);
    },
    storage: testStorage(),
    report: (error, where) => {
      host.reports.push({
        error,
        extension: where.extension,
        phase: where.phase,
      });
    },
    choose: (id) => {
      const item = host.menus.at(-1)?.find((entry) => entry.id === id);
      if (!item) throw new Error(`The last menu has no item ${id}`);
      item.run();
    },
  };
  return host;
}
