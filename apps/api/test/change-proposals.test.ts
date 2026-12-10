import { expect, it } from "vitest";
import { listAudit } from "@polvo/db";
import { createChangeProposals } from "../src/change-proposals/index.js";
import { startWorld, dbReachable } from "./support/world.js";

it.skipIf(!await dbReachable())("requires explicit consent for drift and applies concurrent approvals once", async () => {
  const w = await startWorld();
  try {
    const {spaceId,userId} = await w.setup();
    const space = await w.spaceRef(spaceId);
    let version = "one";
    let applied = 0;
    const service = createChangeProposals(w.deps,[{
      kind:"agent_prompt", tools:[], async validate() {},
      async readTarget() { return {hash:version,snapshot:version}; },
      async describe() { return {summaryLines:[]}; },
      async apply(_,targetId,__,by) { expect(by.userId).toBe(userId); applied++; return {targetId:targetId!,appliedVersion:"three"}; },
    }]);
    const proposal = await service.propose(space,{kind:"agent_prompt",targetId:"agent",title:"Revise",reason:"Clarify",payload:{instructions:"New text"}});
    expect(await service.queueSource.entries(space)).toMatchObject([{kind:"change",sourceId:proposal.id,state:"waiting"}]);
    version = "two";
    await expect(service.decide(space,proposal.id,{decision:"approve"},userId)).rejects.toMatchObject({details:{reason:"target_changed"}});
    const results = await Promise.allSettled([1,2].map(() => service.decide(space,proposal.id,{decision:"approve",force:true},userId)));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({reason:{details:{reason:"not_open"}}});
    expect(applied).toBe(1);
    expect(await service.get(space,proposal.id)).toMatchObject({state:"approved",beforeSnapshot:"two"});
    expect(await listAudit(space,{target:proposal.id,action:"change_proposal.approved"})).toHaveLength(1);
  } finally { await w.close(); }
});
