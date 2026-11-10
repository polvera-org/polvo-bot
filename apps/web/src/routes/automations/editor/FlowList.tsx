// The flow as a list, top to bottom, on one thin line: always on a phone, and on wider screens
// for anyone who prefers it. Everything is a tap or a key: add between steps, open, move up or
// down, remove.
import { ArrowDownIcon } from "@phosphor-icons/react/dist/csr/ArrowDown";
import { ArrowUpIcon } from "@phosphor-icons/react/dist/csr/ArrowUp";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import type { AutomationNode } from "@polvo/shared";
import { Button, Icon, IconButton, Menu, MenuItem, MenuSeparator } from "@polvo/ui";

import { useEditor } from "./context";
import { OUT, canMove, nodeById, portOf, structure, type Block, type Slot } from "./model/graph";
import { StepCard } from "./StepCard";

export function FlowList() {
  const api = useEditor();
  const { blocks, loose } = structure(api.graph);
  return (
    <div className="aed-list">
      <ol className="aed-list__steps" aria-label="Steps, in order">
        <Blocks blocks={blocks} />
      </ol>
      {loose.length > 0 ? (
        <section className="aed-list__loose" aria-label="Steps nothing leads to">
          <h3 className="aed-label">Not connected</h3>
          <p className="aed-muted">
            Nothing leads to these, so they never run. Move them into the flow or remove them.
          </p>
          <ol className="aed-list__steps">
            {loose.map((id) => {
              const n = nodeById(api.graph, id);
              return n ? (
                <li key={id}>
                  <StepRow node={n} />
                </li>
              ) : null;
            })}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  const api = useEditor();
  return (
    <>
      {blocks.map((b) => {
        const node = nodeById(api.graph, b.id);
        if (!node) return null;
        if (b.kind === "step")
          return (
            <li key={b.id} className="aed-list__item">
              <StepRow node={node} />
              {hasLanes(blocks, b.id) ? null : (
                <AddHere slot={slotAfter(api.graph, b.id, OUT)} after={node.label} />
              )}
            </li>
          );
        if (b.kind === "branch")
          return (
            <li key={b.id} className="aed-list__item">
              <StepRow node={node} />
              <div className="aed-list__paths">
                <Path title="If yes" port="true" branch={node} blocks={b.yes} />
                <Path title="Otherwise" port="false" branch={node} blocks={b.no} />
              </div>
            </li>
          );
        return (
          <li key={`${b.id}-lanes`} className="aed-list__item">
            <div className="aed-list__paths" aria-label="At the same time">
              {b.lanes.map((lane, i) => (
                <div key={i} className="aed-list__path">
                  <p className="aed-label">At the same time</p>
                  <ol className="aed-list__steps">
                    <Blocks blocks={lane} />
                  </ol>
                </div>
              ))}
            </div>
          </li>
        );
      })}
    </>
  );
}

const hasLanes = (blocks: Block[], id: string) =>
  blocks.some((x) => x.kind === "parallel" && x.id === id);

/** Where "add" after a step puts the new one: on its one way out, or at the end. */
function slotAfter(graph: ReturnType<typeof useEditor>["graph"], id: string, port: string): Slot {
  const outs = graph.edges.filter((e) => e.source === id && portOf(e) === port);
  return outs.length === 1 ? { edgeId: outs[0]!.id } : { after: id, port };
}

function Path({
  title,
  port,
  branch,
  blocks,
}: {
  title: string;
  port: string;
  branch: AutomationNode;
  blocks: Block[];
}) {
  const api = useEditor();
  return (
    <div className="aed-list__path" data-port={port}>
      <p className="aed-label">{title}</p>
      <AddHere
        slot={slotAfter(api.graph, branch.id, port)}
        after={`${branch.label}, ${title.toLowerCase()}`}
        small
      />
      {blocks.length > 0 ? (
        <ol className="aed-list__steps">
          <Blocks blocks={blocks} />
        </ol>
      ) : (
        <p className="aed-muted">
          {port === "false" ? "Nothing happens, the run ends here." : "Nothing yet."}
        </p>
      )}
    </div>
  );
}

function AddHere({ slot, after, small }: { slot: Slot; after: string; small?: boolean }) {
  const api = useEditor();
  return (
    <div className="aed-list__add" data-small={small || undefined}>
      <Button
        variant="ghost"
        size="sm"
        leadingIcon={<Icon icon={PlusIcon} />}
        aria-label={`Add a step after ${after}`}
        onClick={() => api.openAdd(slot)}
      >
        {small ? "Add" : "Add a step"}
      </Button>
    </div>
  );
}

function StepRow({ node }: { node: AutomationNode }) {
  const api = useEditor();
  const trigger = node.kind === "trigger";
  const up = canMove(api.graph, node.id, "up");
  const down = canMove(api.graph, node.id, "down");
  return (
    <StepCard
      node={node}
      actions={
        <Menu
          aria-label={`${node.label}: actions`}
          placement="bottom-end"
          trigger={(p) => (
            <IconButton
              {...p}
              variant="ghost"
              icon={<Icon icon={DotsThreeIcon} />}
              aria-label={`More for ${node.label}`}
            />
          )}
        >
          <MenuItem icon={<Icon icon={PencilSimpleIcon} />} onSelect={() => api.select(node.id)}>
            Edit settings
          </MenuItem>
          {!trigger ? (
            <>
              <MenuItem
                icon={<Icon icon={ArrowUpIcon} />}
                disabled={!up}
                onSelect={() => api.move(node.id, "up")}
              >
                Move up
              </MenuItem>
              <MenuItem
                icon={<Icon icon={ArrowDownIcon} />}
                disabled={!down}
                onSelect={() => api.move(node.id, "down")}
              >
                Move down
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={<Icon icon={TrashIcon} />}
                danger
                onSelect={() => api.remove(node.id)}
              >
                Remove
              </MenuItem>
            </>
          ) : null}
        </Menu>
      }
    />
  );
}
