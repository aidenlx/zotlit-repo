import type { DatabaseView } from "./model.ts";

import { Button } from "#prefs/ui/button.tsx";
import { Card } from "#prefs/ui/card.tsx";
import { CheckboxRow } from "#prefs/ui/checkbox-row.tsx";
import { fluent } from "#prefs/ui/fluent.ts";
import { StatusRow } from "#prefs/ui/row.tsx";
import { Section } from "#prefs/ui/section.tsx";

export interface DatabaseActions {
  readonly setAutomatic: (on: boolean) => void;
  readonly update: () => void;
}

export function DatabaseSection({
  view: { tone, title, note, updateLabel, automatic },
  quiet,
  actions,
}: {
  view: DatabaseView;
  quiet: boolean;
  actions: DatabaseActions;
}) {
  return (
    <Section
      id="zotlit-database"
      title={{ id: "zotlit-pane-database-section" }}
    >
      <Card>
        <StatusRow
          tone={tone}
          quiet={quiet}
          trail={
            updateLabel && (
              <Button label={updateLabel} onClick={actions.update} />
            )
          }
        >
          <p className="zt:font-semibold" {...fluent(title)} />
          {note && (
            <p
              className={tone === "ok" ? "zt:text-muted-foreground" : undefined}
              {...fluent(note)}
            />
          )}
        </StatusRow>
        {automatic !== undefined && (
          <CheckboxRow
            id="zotlit-database-automatic"
            label={{ id: "zotlit-pane-database-automatic" }}
            note={{ id: "zotlit-pane-database-automatic-note" }}
            checked={automatic}
            onChange={actions.setAutomatic}
          />
        )}
      </Card>
    </Section>
  );
}
