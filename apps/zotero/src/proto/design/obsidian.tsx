// PROTOTYPE. What the two apps do together.
import { useState } from "preact/hooks";

import { Icon } from "./icons.tsx";
import { focusRing, Group, muted, Row, Section, t } from "./parts.tsx";

const PANE_TYPES = ["active", "tab", "split", "window"] as const;

const isAddress = (text: string) =>
  /^https?:/iu.test(text) && URL.canParse("/notify", text);

function Address() {
  const [address, setAddress] = useState("http://localhost:9091");
  const [left, setLeft] = useState(false);
  // The message comes when the user leaves the field, and goes as soon as the address is right.
  const invalid = left && !isAddress(address);
  return (
    <div class="zt:mt-0.5 zt:flex zt:flex-col zt:gap-1.5">
      <div class="zt:flex zt:flex-wrap zt:items-center zt:gap-x-3 zt:gap-y-1">
        <label for="zotlit-address" {...t("zotlit-pane-address")} />
        <span class={`zt:flex ${invalid ? "zt-invalid" : ""}`}>
          <input
            id="zotlit-address"
            class="zt:m-0 zt:w-60"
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
        </span>
        {invalid && (
          <Icon name="error" class="zt:-ms-1 zt:size-5 zt:text-destructive" />
        )}
      </div>
      <p
        id="zotlit-address-note"
        class={invalid ? "zt:text-destructive" : muted}
        {...t(
          invalid ? "zotlit-pane-address-invalid" : "zotlit-pane-address-note",
        )}
      />
    </div>
  );
}

export function ObsidianSection({
  live,
  onLive,
}: {
  live: boolean;
  onLive: (on: boolean) => void;
}) {
  return (
    <Section id="zotlit-obsidian" title="zotlit-pane-obsidian-section">
      <Group>
        <Row
          lead={
            <input
              id="zotlit-live-updates"
              class={`zt-checkbox ${focusRing}`}
              type="checkbox"
              aria-describedby="zotlit-live-updates-note"
              checked={live}
              onChange={(event) => onLive(event.currentTarget.checked)}
            />
          }
          below={live && <Address />}
        >
          <label for="zotlit-live-updates" {...t("zotlit-pane-live-updates")} />
          <p
            id="zotlit-live-updates-note"
            class={muted}
            {...t("zotlit-pane-live-updates-note")}
          />
        </Row>
        <Row
          lead={<Icon name="open-in" class={`zt:size-4 ${muted}`} />}
          trail={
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
          }
        >
          <label for="zotlit-open-in" {...t("zotlit-pane-open-in")} />
        </Row>
      </Group>
    </Section>
  );
}
