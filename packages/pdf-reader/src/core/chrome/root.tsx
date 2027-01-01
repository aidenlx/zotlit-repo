/** @jsxImportSource preact */
import type { ChromeModel } from "#/core/chrome/model.ts";
import type { ComponentChildren, JSX } from "preact";
import { Component, render } from "preact";

import { ChromeProvider } from "./provider.tsx";
import { Shell } from "./shell.tsx";

export interface ChromeElements {
  readonly scroller: HTMLDivElement;
  readonly viewer: HTMLDivElement;
}

class Frozen extends Component<{ readonly children: ComponentChildren }> {
  override shouldComponentUpdate(): boolean {
    return false;
  }

  override render(): ComponentChildren {
    return this.props.children;
  }
}

function FocusRingAbovePages(): JSX.Element {
  return (
    <div
      data-zpr-part="page-ring"
      className="zpr:pointer-events-none zpr:absolute zpr:inset-px zpr:bottom-[calc(1px+var(--zpr-lower-room,0px)+var(--zpr-bar-room,0px))] zpr:z-10 zpr:-outline-offset-2 zpr:outline-accent zpr:peer-focus-visible:outline-2"
    />
  );
}

export function renderChrome(
  root: HTMLElement,
  model: ChromeModel,
): ChromeElements & Disposable {
  const found: { scroller?: HTMLDivElement; viewer?: HTMLDivElement } = {};
  render(
    <ChromeProvider model={model}>
      <Shell>
        <Frozen>
          <div
            data-zpr-part="scroller"
            tabIndex={0}
            style={{ position: "absolute" }}
            className="zpr:absolute zpr:inset-0 zpr:overflow-auto zpr:pb-[calc(var(--zpr-lower-room,0px)+var(--zpr-bar-room,0px))] zpr:[scrollbar-gutter:stable] zpr:bg-desk zpr:outline-none zpr:peer"
            ref={(element) => {
              if (element) found.scroller = element;
            }}
          >
            <div
              tabIndex={-1}
              className="pdfViewer zpr:outline-none"
              ref={(element) => {
                if (element) found.viewer = element;
              }}
            />
          </div>
          <FocusRingAbovePages />
        </Frozen>
      </Shell>
    </ChromeProvider>,
    root,
  );
  const { scroller, viewer } = found;
  if (!scroller || !viewer) {
    throw new Error("The reader chrome did not render its elements");
  }
  return {
    scroller,
    viewer,
    [Symbol.dispose]: () => {
      render(null, root);
    },
  };
}
