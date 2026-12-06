// A skill created, renamed or deleted refreshes the agent's skills the composer offers after "/"
// (`useAgentSkills`, under "agent-profile"), not only the skills list: a stale name would be
// offered and marked, and the run would have no skill by it.
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { useAgentSkills } from "../src/api/agentProfile";
import { createQueryClient } from "../src/api/queryClient";
import { useDeleteSkill, useUpdateSkill } from "../src/api/skills";
import { AGENT, SKILL, SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

/** Zine Editor's skills beside the skill mutations, on a fresh mock and query client. */
function zineSkillsWithMutations() {
  startMockServer();
  setActiveSpaceId(SPACE.polvera);
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => ({
      names: useAgentSkills(AGENT.polZine).data?.map((s) => s.name),
      update: useUpdateSkill(),
      remove: useDeleteSkill(),
    }),
    { wrapper },
  );
}

describe("the composer's skill names after a skill changes", () => {
  it("follow a rename", async () => {
    const { result } = zineSkillsWithMutations();
    await waitFor(() => expect(result.current.names).toEqual(["lesson-outline"]));
    await act(() =>
      result.current.update.mutateAsync({ id: SKILL.polOutline, patch: { name: "zine-outline" } }),
    );
    await waitFor(() => expect(result.current.names).toEqual(["zine-outline"]));
  });

  it("follow a delete", async () => {
    const { result } = zineSkillsWithMutations();
    await waitFor(() => expect(result.current.names).toEqual(["lesson-outline"]));
    await act(() => result.current.remove.mutateAsync(SKILL.polOutline));
    await waitFor(() => expect(result.current.names).toEqual([]));
  });
});
