import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { renderApp } from "./helpers";

it("shows separate scorecard anchors, missing static data, defect links and coverage", async () => {
  renderApp(`/agents/${AGENT.polLesson}`, { spaceId: SPACE.polvera });
  await screen.findByRole("heading", { name: "Lesson Writer" });
  const scorecard = await screen.findByRole("region", { name: "Scorecard" });
  await within(scorecard).findByText("Partial coverage");
  for (const title of ["Correctness and Scope", "Simplicity", "Tests That Prove Behaviour"])
    expect(within(scorecard).getAllByText(title).length).toBeGreaterThan(0);
  expect(within(scorecard).getByText("Static checks: Not measured")).toBeVisible();
  await userEvent.click(within(scorecard).getByText("1 escaped defect"));
  expect(within(scorecard).getByRole("link", { name: "acme/app#42" })).toBeVisible();
  await userEvent.click(within(scorecard).getByText("Window totals"));
  expect(within(scorecard).getByText("Unknown Size")).toBeVisible();
  await userEvent.click(within(scorecard).getByRole("radio", { name: "90 days" }));
  expect(within(scorecard).getByRole("radio", { name: "90 days" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});
