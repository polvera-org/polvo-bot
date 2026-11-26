import { Banner, Button, SkeletonList } from "@polvo/ui";
import { useState } from "react";

import { useAgentMemory } from "../../api";
import { chatTime } from "../../lib/dates";
import { folderTotal, formatBytes } from "../../lib/memory";

const SHOWN = 10;

/**
 * The agent's memory folder, read-only: each file with its size and when it last changed, and the
 * total. The agent writes it; the owner reads it here and takes a run's change back from the chat.
 */
export function MemorySection({ agentId }: { agentId: string }) {
  const folder = useAgentMemory(agentId);
  const [all, setAll] = useState(false);
  const data = folder.data;
  const files = data ? (all ? data.files : data.files.slice(0, SHOWN)) : [];
  return (
    <section className="agents-group" aria-labelledby="ap-memory" data-testid="agent-memory">
      <h2 className="agents-group__title" id="ap-memory">
        Memory
      </h2>
      <p className="agents-group__note">What it keeps from one conversation to the next.</p>
      {folder.isPending ? (
        <SkeletonList label="Loading its memory" rows={3} />
      ) : folder.isError ? (
        <Banner
          tone="danger"
          title="Couldn't read its memory."
          action={
            <Button size="sm" onClick={() => void folder.refetch()}>
              Try again
            </Button>
          }
        />
      ) : !data || data.files.length === 0 ? (
        <div className="agent-block">
          <p className="agent-block__none">
            Nothing yet. It writes here what it wants to remember.
          </p>
        </div>
      ) : (
        <>
          <ul className="agent-facts" aria-label="Files in its memory">
            {files.map((f) => (
              <li key={f.path} className="agent-facts__item agent-memory__file">
                <span className="agent-memory__path">{f.path}</span>
                <span className="agent-memory__meta">
                  {formatBytes(f.bytes)} ·{" "}
                  <time dateTime={f.modifiedAt}>{chatTime(f.modifiedAt)}</time>
                </span>
              </li>
            ))}
          </ul>
          {data.files.length > SHOWN ? (
            <div>
              <Button variant="ghost" size="sm" onClick={() => setAll((v) => !v)}>
                {all ? "Show fewer" : `Show all ${data.files.length}`}
              </Button>
            </div>
          ) : null}
          <div className="agent-block">
            <p className="agent-quiet" data-testid="agent-memory-total">
              {folderTotal(data.totalFiles, data.totalBytes)} in all.
            </p>
            {data.truncated ? (
              <p className="agent-quiet" data-testid="agent-memory-truncated">
                Not every file is listed, and the total counts only the ones that are.
              </p>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
