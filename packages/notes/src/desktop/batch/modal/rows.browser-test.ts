import type { FlatTask } from "./flat-manifest.ts";
import { FlatManifest } from "./flat-manifest.ts";
import { HierarchyManifest } from "./hierarchy-manifest.ts";
import type { BatchManifest } from "./types.ts";

const ROWS = 1000;

export interface GroupReport {
  readonly isOpenAtFirst: boolean;
  readonly rowsAtFirst: number;
  readonly statuses: Readonly<
    Record<"first" | "second" | "last", string | undefined>
  >;
  readonly rows: number;
}

const tasks: readonly FlatTask[] = Array.from({ length: ROWS }, (_, index) => ({
  id: index + 1,
  label: `Paper ${index + 1}`,
  kind: "update",
}));

const header = ({ count }: { count: number }) => `${count}`;

function rowsMounted(list: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (list.childElementCount < ROWS) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(list, { childList: true });
  });
}

async function openGroup(manifest: BatchManifest): Promise<GroupReport> {
  const container = document.body.createDiv();
  manifest.renderList(container);
  const group = container.querySelector("details")!;
  const list = group.querySelector("ul")!;
  const isOpenAtFirst = group.open;
  const rowsAtFirst = list.childElementCount;
  manifest.setRowStatus(ROWS, "done");
  const mounted = rowsMounted(list);
  group.open = true;
  await mounted;
  manifest.setRowStatus(1, "failed");
  const statuses = Array.from(
    list.querySelectorAll<HTMLElement>("[data-row-status]"),
    (icon) => icon.dataset["rowStatus"],
  );
  return {
    isOpenAtFirst,
    rowsAtFirst,
    statuses: {
      first: statuses[0],
      second: statuses[1],
      last: statuses.at(-1),
    },
    rows: list.childElementCount,
  };
}

export async function run(): Promise<
  Record<"flat" | "hierarchy", GroupReport>
> {
  return {
    flat: await openGroup(
      new FlatManifest({
        tasks,
        groups: [{ kind: "update", header }],
        notFound: [],
        notFoundHeader: header,
        abortedHeader: header,
      }),
    ),
    hierarchy: await openGroup(
      new HierarchyManifest({
        parents: [{ label: "Parent paper", children: tasks }],
        doneHeader: header,
        abortedHeader: header,
      }),
    ),
  };
}
