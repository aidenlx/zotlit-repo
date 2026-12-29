// PROTOTYPE. What the two apps do together.
import { useState } from "preact/hooks";

import {
  field,
  focusRing,
  Notice,
  Section,
  t,
  underCheckbox,
  muted,
} from "./parts.tsx";

const PANE_TYPES = ["active", "tab", "split", "window"] as const;

const isAddress = (text: string) =>
  /^https?:/iu.test(text) && URL.canParse("/notify", text);

export function ObsidianSection() {
  const [address, setAddress] = useState("http://localhost:9091");
  const [left, setLeft] = useState(false);
  // The message comes when the user leaves the field, and goes as soon as the address is right.
  const invalid = left && !isAddress(address);
  return (
    <Section id="zotlit-obsidian" title="zotlit-pane-obsidian-section">
      <div>
        <div class="zt:flex zt:items-center zt:gap-1">
          <input
            id="zotlit-live-updates"
            class={`zt-checkbox ${focusRing}`}
            type="checkbox"
            aria-describedby="zotlit-live-updates-note"
          />
          <label for="zotlit-live-updates" {...t("zotlit-pane-live-updates")} />
        </div>
        <p
          id="zotlit-live-updates-note"
          class={`${muted} ${underCheckbox} zt:mt-1`}
          {...t("zotlit-pane-live-updates-note")}
        />
      </div>
      <div class="zt:flex zt:flex-col zt:gap-1">
        <div class={field}>
          <label for="zotlit-address" {...t("zotlit-pane-address")} />
          <input
            id="zotlit-address"
            class="zt:w-60"
            type="url"
            value={address}
            aria-invalid={invalid}
            aria-describedby="zotlit-address-note"
            onInput={(event) => {
              setAddress(event.currentTarget.value);
              setLeft(false);
            }}
            onBlur={() => setLeft(true)}
          />
        </div>
        <div id="zotlit-address-note">
          {invalid ? (
            <Notice tone="error">
              <p {...t("zotlit-pane-address-invalid")} />
            </Notice>
          ) : (
            <p class={muted} {...t("zotlit-pane-address-note")} />
          )}
        </div>
      </div>
      <div class={field}>
        <label for="zotlit-open-in" {...t("zotlit-pane-open-in")} />
        <select
          id="zotlit-open-in"
          class="zt-select"
          data-search-strings={PANE_TYPES.map(
            (type) => `zotlit-pane-open-in-${type}`,
          ).join()}
        >
          {PANE_TYPES.map((type) => (
            <option
              key={type}
              value={type}
              {...t(`zotlit-pane-open-in-${type}`)}
            />
          ))}
        </select>
      </div>
    </Section>
  );
}
