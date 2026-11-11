import { definePlugin, type Plugin } from "@polvo/kernel";

import { createCatalog } from "./catalog.js";

export { contentOf, createCatalog, sourceHash } from "./catalog.js";
export type * from "./types.js";

/** The core catalog: agents, skills and automations as data. Built once when the package loads. */
export const catalog = createCatalog();

/** The one data-only plugin: a manifest and a bundle, no `enable`. */
export const bundles: Plugin = definePlugin({
  manifest: {
    id: "bundles",
    name: "Starter catalog",
    version: "1.0.0",
    apiVersion: 1,
    icon: "storefront",
    uses: { services: [] },
    summary: "Ready-made agents, skills and routines.",
    description:
      "A small team of ready-made agents (a planner, a builder, a reviewer, a writer, a researcher, a page maker and a tidy-up helper), the skills they use, and a few simple routines. Add the ones you want from the marketplace; each becomes your own copy that you can edit.",
    provides: ["bundled_content"],
    defaultEnabled: true,
  },
  bundle: catalog.bundle,
});

export default bundles;
