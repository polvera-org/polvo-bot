import { it, expect } from "vitest";
import { changeProposalNotice } from "../src/push/notices.js";

it("links to the proposal without sending the diff", () => {
  const row = {
    id: "p",
    kind: "skill",
    title: "Shorter instructions",
    payload: { body: "private text" },
  };
  const notice = changeProposalNotice("s", row);
  expect(notice).toMatchObject({
    title: "Proposed change",
    body: "Shorter instructions (skill)",
    url: "/review?focus=change:p&space=s",
  });
  expect(JSON.stringify(notice)).not.toContain("private text");
});
