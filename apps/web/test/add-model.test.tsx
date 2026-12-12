import type { HarnessDto, PluginDto } from "@polvo/shared";
import userEvent from "@testing-library/user-event";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { renderApp } from "./helpers";
import { AddModel } from "../src/routes/plugins/AddModel";

const model = {
  id: "vendor/small-model",
  name: "Vendor Small",
  price: { inputMicrousdPerMTok: 125000, outputMicrousdPerMTok: 2000000 },
};

function open(items = [model], available = true) {
  const add = vi.fn();
  render(<AddModel catalog={{ items, available }} openRouter ids={[]} onAdd={add} />);
  return { add, input: screen.getByRole("textbox", { name: "Add model" }) };
}

describe("Add model", () => {
  it("fuzzy matches the name, fills it with Tab and adds the catalog price", () => {
    const { add, input } = open();
    fireEvent.change(input, { target: { value: "vndr smll" } });
    expect(screen.getByRole("button", { name: /Vendor Small/ })).toBeVisible();
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue(model.id);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(add).toHaveBeenCalledWith(model.id, model.price);
  });

  it("adds a pasted unknown ID and says why it has no suggestion", () => {
    const { add, input } = open();
    fireEvent.change(input, { target: { value: "private/model" } });
    expect(screen.getByText("Model ID not found on OpenRouter.")).toBeVisible();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(add).toHaveBeenCalledWith("private/model", undefined);
  });

  it("takes an ID when OpenRouter is unavailable", () => {
    const { add, input } = open([], false);
    fireEvent.change(input, { target: { value: "any-valid.id" } });
    expect(screen.getByText(/catalog is unavailable/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(add).toHaveBeenCalledWith("any-valid.id", undefined);
  });
});

describe("harness settings model saves", () => {
  it.each(["crabagent", "pi"])("saves the added ID and listed price to %s", async (plugin) => {
    const user = userEvent.setup();
    const { server } = renderApp(`/plugins/${plugin}`, { spaceId: SPACE.polvera });
    if (plugin === "pi") {
      await user.click(await screen.findByRole("combobox", { name: "Model provider" }));
      await user.click(await screen.findByRole("option", { name: "OpenRouter" }));
    }
    const input = await screen.findByRole("textbox", { name: "Add model" });
    await user.type(input, "qwen coder");
    expect(await screen.findByRole("button", { name: /Qwen3 Coder/ })).toBeVisible();
    await user.tab();
    expect(input).toHaveValue("qwen/qwen3-coder");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull());
    const headers = { "x-space-id": SPACE.polvera, "content-type": "application/json" };
    const path = `/api/plugins/${plugin}`;
    const saved = (await (await server.fetch(path, { headers })).json()) as PluginDto;
    const priceKey = plugin === "pi" ? "modelPrices" : "modelPrices_openrouter";
    expect(saved.state.config[priceKey]).toBe("qwen/qwen3-coder = 0.22 / 0.95");
    await server.fetch(path, { method: "PATCH", headers, body: JSON.stringify({ enabled: true }) });
    const response = await server.fetch("/api/harnesses", { headers });
    const { items } = (await response.json()) as { items: HarnessDto[] };
    expect(items.find(({ id }) => id === plugin)?.models).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "qwen/qwen3-coder" })]),
    );
  });
});

it.each(["OpenAI", "SubQ"])(
  "accepts a custom %s model without OpenRouter suggestions",
  async (provider) => {
    const user = userEvent.setup();
    renderApp("/plugins/crabagent", { spaceId: SPACE.polvera });
    await user.click(await screen.findByRole("combobox", { name: "Model provider" }));
    await user.click(await screen.findByRole("option", { name: provider }));
    const input = await screen.findByRole("textbox", { name: "Add model" });
    expect(input).toHaveAccessibleDescription("Enter a model ID.");
    await user.type(input, "qwen coder");
    expect(screen.queryByRole("button", { name: /Qwen3 Coder/ })).toBeNull();
    await user.clear(input);
    await user.type(input, "custom-model{Enter}");
    expect(screen.getByText("Added custom-model.")).toBeVisible();
  },
);

it("keeps the old key bound and saves a new SubQ key in its own slot", async () => {
  const user = userEvent.setup();
  const { server } = renderApp("/plugins/crabagent", { spaceId: SPACE.polvera });
  const path = "/api/plugins/crabagent";
  const headers = { "x-space-id": SPACE.polvera, "content-type": "application/json" };
  await server.fetch(path, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ secrets: { apiKey: "mock-openrouter-key" } }),
  });
  await user.click(await screen.findByRole("combobox", { name: "Model provider" }));
  await user.click(await screen.findByRole("option", { name: "SubQ" }));
  await user.type(screen.getByLabelText(/^API key/, { selector: "input" }), "mock-subq-key");
  await user.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(async () => {
    const saved = (await (await server.fetch(path, { headers })).json()) as PluginDto;
    expect(saved.state.config).toMatchObject({ provider: "subq", apiKeyProvider: "openrouter" });
    expect(saved.state.secretsSet).toEqual(expect.arrayContaining(["apiKey", "apiKey_subq"]));
  });
});
