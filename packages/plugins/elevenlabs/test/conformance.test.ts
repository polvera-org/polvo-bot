import { pluginConformance, registerConformance } from "@polvo/kernel/testing";
import { afterAll, describe, it } from "vitest";

import { createElevenLabsPluginForFake, createFakeElevenLabs } from "../src/testing/index.js";

describe("plugin conformance", async () => {
  const fake = await createFakeElevenLabs();
  afterAll(() => fake.close());
  registerConformance(
    pluginConformance(createElevenLabsPluginForFake(fake), {
      config: { defaultVoice: "voice_rachel" },
      secrets: { apiKey: fake.addKey() },
      // Set up, Regenerate key and Check, pressed against the fake ElevenLabs.
      actions: true,
    }),
    it,
  );
});
