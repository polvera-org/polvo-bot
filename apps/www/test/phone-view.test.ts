import { describe, expect, it } from "vitest";

import { PHONE_STEPS } from "../src/content";
import { phoneView } from "../src/scenes/phone-view";

describe("the phone scene", () => {
  it("posts to Slack only after the approval is answered", () => {
    const views = PHONE_STEPS.map((step) => ({ id: step.id, view: phoneView(step.id) }));
    expect(views.map((v) => v.id)).toEqual(["rest", "you", "draft", "ask", "tap", "posted"]);
    expect(views.filter((v) => v.view.posted).map((v) => v.id)).toEqual(["posted"]);
    expect(views.map((v) => v.view.approval)).toEqual([
      "none",
      "none",
      "none",
      "waiting",
      "pressed",
      "yes",
    ]);
    expect(phoneView("ask")).toMatchObject({ quill: "needs", tone: "needs", posted: false });
    expect(phoneView("posted")).toMatchObject({ quill: "done", sent: true, draft: true });
  });
});
