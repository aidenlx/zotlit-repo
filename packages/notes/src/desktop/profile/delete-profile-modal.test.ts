import type { ProfileDeletionPlan } from "#obsidian/profile/service.ts";
import type { App } from "obsidian";
// @vitest-environment happy-dom
import { ButtonComponent, ConfirmationModal } from "obsidian";
import { expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { ProfileDeletionConsent } from "./delete-profile-modal.ts";
import { openProfileDeletion } from "./delete-profile-modal.ts";

import {
  deletionPlan as plan,
  papers,
} from "#__fixtures__/profile/deletion.ts";

function confirmProfileDeletion(
  app: App,
  options: { plan: ProfileDeletionPlan },
): Promise<ProfileDeletionConsent | undefined> {
  return new Promise((resolve) => openProfileDeletion(app, options, resolve));
}

it("confirms an unused Profile with configured trash and no target control", async () => {
  using opened = vi.spyOn(ConfirmationModal.prototype, "open");
  const decision = confirmProfileDeletion(stubService<App>("App", {}), {
    plan: plan(),
  });
  const modal = opened.mock.instances[0] as ConfirmationModal;
  expect(modal.contentEl.querySelector("input")).toBeNull();
  modal.close();
  await expect(decision).resolves.toBeUndefined();
});

it("shows both counts and informed Default target, changing the move option with the target folders", async () => {
  using opened = vi.spyOn(ConfirmationModal.prototype, "open");
  using clicked = vi.spyOn(ButtonComponent.prototype, "onClick");
  const decision = confirmProfileDeletion(stubService<App>("App", {}), {
    plan: plan(true),
  });
  const modal = opened.mock.instances[0] as ConfirmationModal;
  const radios = modal.contentEl.querySelectorAll<HTMLInputElement>(
    'input[type="radio"]',
  );
  expect(radios).toHaveLength(2);
  expect(radios[0]!.checked).toBe(true);
  const checkbox = modal.contentEl.querySelector<HTMLInputElement>(
    'input[type="checkbox"]',
  )!;
  expect(checkbox.checked).toBe(false);
  expect(checkbox.parentElement!.hidden).toBe(false);
  radios[1]!.checked = true;
  radios[1]!.dispatchEvent(new Event("change"));
  expect(checkbox.parentElement!.hidden).toBe(true);
  clicked.mock.calls[0]![0]({} as MouseEvent);
  await expect(decision).resolves.toEqual({ target: papers, move: false });
});
