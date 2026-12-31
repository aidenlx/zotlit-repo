import { inObsidian, waitForDevice } from "./android.ts";

export const SOURCE_VIEW = "zotlit-pdf-source";

export const sourceTabs = () =>
  inObsidian(
    ({ app }, { type }) =>
      app.workspace.getLeavesOfType(type).map((leaf) => {
        const view = leaf.view as {
          reader?: {
            state: { get(): { status: string; pageCount: number } };
            renderedPages(): readonly { pageIndex: number }[];
          } | null;
        };
        const reader = view.reader ?? null;
        return {
          tab: leaf.getDisplayText(),
          text:
            leaf.view.containerEl
              .querySelector('[data-zpr-part="source-status"]')
              ?.textContent.trim() ?? null,
          status: reader?.state.get().status ?? null,
          pageCount: reader?.state.get().pageCount ?? 0,
          rendered:
            reader?.renderedPages().map(({ pageIndex }) => pageIndex) ?? [],
        };
      }),
    { type: SOURCE_VIEW },
  );

export const tabsOf = async (name: string) =>
  (await sourceTabs()).filter(({ tab }) => tab === name);

export const pageShown = (name: string, what: string) =>
  waitForDevice(() => tabsOf(name), {
    ready: (tabs) =>
      tabs.some(
        ({ status, rendered }) => status === "ready" && rendered.includes(0),
      ),
    what,
    timeoutMs: 60_000,
  });
