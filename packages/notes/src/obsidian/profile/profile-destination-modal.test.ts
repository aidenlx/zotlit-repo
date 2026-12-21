import type { App } from "obsidian";
import { expect, it, vi } from "vitest";

// @vitest-environment happy-dom
import {
  ButtonComponent,
  controlsOf,
  TextComponent,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { ResolvedProfile } from "./bindings.ts";
import { ProfileDestinationModal } from "./profile-destination-modal.ts";
import type { PreparedProfileCreation } from "./service.ts";

import { defaults } from "#__fixtures__/settings.ts";

it("asks for a name, reports an edited invalid name, and accepts a name with an empty folder", async () => {
  using primary = vi.spyOn(ButtonComponent.prototype, "setCta");
  using disabled = vi.spyOn(ButtonComponent.prototype, "setDisabled");
  const addDisabled = () =>
    disabled.mock.calls.findLast((_, index) => {
      const button = disabled.mock.instances[index];
      return button === primary.mock.instances.at(-1);
    })?.[0];
  const resolvedProfile = stubService<ResolvedProfile>("ResolvedProfile", {
    bindings: {
      ...defaults["note.default-profile"].bindings,
      "note.literature-folder": "Literature",
    },
  });
  const unconfirmedCreation: PreparedProfileCreation = {
    profile: resolvedProfile,
    source: "",
    inherited: [],
    create: async () => {
      throw new Error("creation is not confirmed");
    },
  };
  const invalidName = {
    ...unconfirmedCreation,
    constraint: {
      kind: "invalid-name" as const,
      message: "Enter a profile name",
    },
  };
  const prepareCreate = vi.fn<() => Promise<PreparedProfileCreation>>(
    async () => invalidName,
  );
  const modal = new ProfileDestinationModal({
    app: stubService<App>("App", {}),
    defaultFolder: "Literature",
    prepareCreate,
  });
  modal.onOpen();
  const fields = [...modal.contentEl.querySelectorAll("label")]
    .flatMap((el) => controlsOf(el.lastElementChild as HTMLElement))
    .filter((control) => control instanceof TextComponent);
  const name = fields[0]!;
  expect(prepareCreate).toHaveBeenCalledTimes(1);
  await prepareCreate.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(addDisabled()).toBe(true));
  expect(addDisabled()).toBe(true);
  prepareCreate.mockResolvedValueOnce({
    ...unconfirmedCreation,
    constraint: { kind: "invalid-name", message: "Name already used" },
  });
  name.type("Books");
  expect(prepareCreate).toHaveBeenCalledTimes(2);
  await prepareCreate.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(addDisabled()).toBe(true));
  expect(addDisabled()).toBe(true);
  prepareCreate.mockResolvedValueOnce(unconfirmedCreation);
  name.type("Reading");
  expect(prepareCreate).toHaveBeenCalledTimes(3);
  await prepareCreate.mock.results.at(-1)!.value;
  await vi.waitFor(() => expect(addDisabled()).toBe(false));
  expect(prepareCreate).toHaveBeenLastCalledWith({
    label: "Reading",
    look: "default",
    bindings: { folder: undefined },
  });
  modal.onClose();
});
