import type { SelectOption } from "#prefs/ui/select.tsx";
import { useState } from "preact/hooks";

import type { PaneType } from "@zotlit/protocol";

import { isAddress } from "./model.ts";

import { Card } from "#prefs/ui/card.tsx";
import { CheckboxRow } from "#prefs/ui/checkbox-row.tsx";
import { fluent } from "#prefs/ui/fluent.ts";
import { Icon } from "#prefs/ui/icon.tsx";
import { Row } from "#prefs/ui/row.tsx";
import { Section } from "#prefs/ui/section.tsx";
import { Select } from "#prefs/ui/select.tsx";
import { UrlField } from "#prefs/ui/url-field.tsx";

export type OpenIn = PaneType | "active";

const OPEN_IN: readonly SelectOption<OpenIn>[] = [
  { value: "active", label: { id: "zotlit-pane-open-in-active" } },
  { value: "tab", label: { id: "zotlit-pane-open-in-tab" } },
  { value: "split", label: { id: "zotlit-pane-open-in-split" } },
  { value: "window", label: { id: "zotlit-pane-open-in-window" } },
];

function Address({
  address,
  onAddress,
}: {
  address: string;
  onAddress: (address: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <UrlField
      id="zotlit-address"
      label={{ id: "zotlit-pane-address" }}
      note={{ id: "zotlit-pane-address-note" }}
      error={
        draft === undefined && !isAddress(address)
          ? { id: "zotlit-pane-address-invalid" }
          : undefined
      }
      value={draft ?? address}
      onInput={(text) => {
        setDraft(text);
        onAddress(text);
      }}
      onBlur={() => setDraft(undefined)}
    />
  );
}

export interface ObsidianSettings {
  readonly liveUpdates: boolean;
  readonly address: string;
  readonly openIn: OpenIn;
}

export interface ObsidianActions {
  readonly setLiveUpdates: (on: boolean) => void;
  readonly setAddress: (address: string) => void;
  readonly setOpenIn: (openIn: OpenIn) => void;
}

export function ObsidianSection({
  settings,
  actions,
}: {
  settings: ObsidianSettings;
  actions: ObsidianActions;
}) {
  return (
    <Section
      id="zotlit-obsidian"
      title={{ id: "zotlit-pane-obsidian-section" }}
    >
      <Card>
        <CheckboxRow
          id="zotlit-live-updates"
          label={{ id: "zotlit-pane-live-updates" }}
          note={{ id: "zotlit-pane-live-updates-note" }}
          checked={settings.liveUpdates}
          onChange={actions.setLiveUpdates}
          below={
            settings.liveUpdates ? (
              <Address
                address={settings.address}
                onAddress={actions.setAddress}
              />
            ) : undefined
          }
        />
        <Row
          lead={
            <span className="zt:text-muted-foreground">
              <Icon name="open-in" />
            </span>
          }
          trail={
            <Select
              id="zotlit-open-in"
              value={settings.openIn}
              options={OPEN_IN}
              onChange={actions.setOpenIn}
            />
          }
        >
          <label
            htmlFor="zotlit-open-in"
            {...fluent({ id: "zotlit-pane-open-in" })}
          />
        </Row>
      </Card>
    </Section>
  );
}
