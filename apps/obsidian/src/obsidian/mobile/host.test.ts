// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { CitationIndex } from "@zotlit/citations/obsidian/citation-index/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { ViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import {
  featureServices,
  pluginRegistrations,
  serviceOrder,
} from "@zotlit/plugin-shell/obsidian/compose.ts";

import { mobileHostBase } from "./__fixtures__/host-base.ts";
import { mobileFeatures } from "./features.ts";
import { mobileHost } from "./host.ts";

const base = mobileHostBase(mobileFeatures);

it("orders a Node-free host's services after the library reads they use", () => {
  const order = serviceOrder(mobileFeatures);
  const reads = order.indexOf("ZoteroReads");
  expect(reads).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("AnnotationRepository")).toBeGreaterThan(reads);
});

it("orders the PDF annotation editor after the vault-on-disk stand-in", () => {
  const order = serviceOrder(mobileFeatures);
  const standIn = order.indexOf("VaultDisk");
  expect(standIn).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("PdfAnnotationEditor")).toBeGreaterThan(standIn);
});

it.effect(
  "builds a Node-free host from the platform, every feature's Obsidian value and the Mobile stand-ins",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(featureServices(mobileFeatures, base));
      expect(context.mapUnsafe.has(AnnotationRepository.key)).toBe(true);
      expect(context.mapUnsafe.has(CitationIndex.key)).toBe(true);
      expect(context.mapUnsafe.has(Template.key)).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect(
  "starts the commands, views, protocol handlers and setting tab of the Mobile host on its services",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        pluginRegistrations(mobileHost).pipe(
          Layer.provideMerge(featureServices(mobileFeatures, base)),
        ),
      );
      expect(context.mapUnsafe.has(ViewRegistry.key)).toBe(true);
      expect(context.mapUnsafe.has(AnnotationRepository.key)).toBe(true);
    }).pipe(Effect.scoped),
);
