import type { PrefValue } from "#kit/prefs.ts";
import type { PluginPrefKey } from "#types/prefs.ts";
import type { ComponentChildren } from "preact";

// PROTOTYPE. The slice of the pane as a Preact tree with zt: utilities.
import type { SliceState } from "./status.ts";
import { statusMessage } from "./status.ts";

const PANE_TYPES = ["active", "tab", "split", "window"] as const;

export interface SliceViewProps {
  readonly paneType: unknown;
  readonly notify: unknown;
  readonly notifyUrl: unknown;
  readonly cloud: SliceState;
  readonly set: (key: PluginPrefKey, value: PrefValue) => void;
  readonly useCloud: () => void;
}

function Section({
  title,
  children,
}: {
  title: string;
  children: ComponentChildren;
}) {
  return (
    <section class="zt:mb-6 zt:flex zt:max-w-[630px] zt:flex-col zt:items-start zt:gap-2">
      <h2 class="zt-heading zt:font-semibold" data-l10n-id={title} />
      {children}
    </section>
  );
}

const note = "zt:text-muted-foreground";
const row = "zt:flex zt:w-full zt:items-center zt:gap-1";

export function SliceView(props: SliceViewProps) {
  const status = statusMessage(props.cloud);
  return (
    <>
      <Section title="zotlit-prefs-open-section">
        <div class={row}>
          <label for="zotlit-pane-type" data-l10n-id="zotlit-prefs-pane-type" />
          <select
            id="zotlit-pane-type"
            class="zt-select"
            aria-describedby="zotlit-pane-type-note"
            data-search-strings={PANE_TYPES.map(
              (type) => `zotlit-prefs-pane-type-${type}`,
            ).join()}
            value={String(props.paneType)}
            onChange={(event) =>
              props.set(
                "extensions.zotlit.pane-type",
                event.currentTarget.value,
              )
            }
          >
            {PANE_TYPES.map((type) => (
              <option
                key={type}
                value={type}
                data-l10n-id={`zotlit-prefs-pane-type-${type}`}
              />
            ))}
          </select>
        </div>
        <p
          id="zotlit-pane-type-note"
          class={note}
          data-l10n-id="zotlit-prefs-pane-type-description"
        />
      </Section>
      <Section title="zotlit-prefs-notify-section">
        <div class={row}>
          <input
            id="zotlit-notify"
            class="zt-checkbox"
            type="checkbox"
            aria-describedby="zotlit-notify-note"
            checked={props.notify === true}
            onChange={(event) =>
              props.set("extensions.zotlit.notify", event.currentTarget.checked)
            }
          />
          <label
            for="zotlit-notify"
            data-l10n-id="zotlit-proto-notify-enable"
          />
        </div>
        <p
          id="zotlit-notify-note"
          class={note}
          data-l10n-id="zotlit-prefs-notify-description"
        />
        <div class={row}>
          <label
            for="zotlit-notify-url"
            data-l10n-id="zotlit-prefs-notify-url"
          />
          <input
            id="zotlit-notify-url"
            class="zt:min-w-0 zt:flex-1"
            type="text"
            value={String(props.notifyUrl)}
            onInput={(event) =>
              props.set(
                "extensions.zotlit.notify-url",
                event.currentTarget.value,
              )
            }
          />
        </div>
      </Section>
      <Section title="zotlit-prefs-cloud-section">
        <button
          id="zotlit-cloud-use"
          type="button"
          data-l10n-id="zotlit-proto-cloud-use"
          onClick={props.useCloud}
        />
        <p
          id="zotlit-cloud-status"
          class={note}
          role="status"
          data-l10n-id={status?.id}
          data-l10n-args={status?.args}
        />
      </Section>
    </>
  );
}
