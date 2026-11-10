import { Banner, Button, SkeletonList } from "@polvo/ui";
import { useState } from "react";
import { useParams } from "react-router";

import { useAgents, useAutomation, useEditorCatalog, useWorkspaces } from "../../../api";
import { PageScaffold } from "../../../components/PageScaffold";
import { useActiveSpaceId } from "../../../state/activeSpace";
import { Editor } from "./Editor";
import { clearDraft, draftKey, readDraft, type EditorDoc } from "./model/draft";
import { StartSentence } from "./StartSentence";

import "./editor.css";

/** Routes `/automations/new` and `/automations/:automationId/edit`. */
export function AutomationEditor() {
  const { automationId = "" } = useParams();
  const editing = automationId !== "";
  const catalog = useEditorCatalog();
  const agents = useAgents();
  const workspaces = useWorkspaces();
  const automation = useAutomation(automationId);

  if (catalog.data && agents.data && (workspaces.data || workspaces.isError)) {
    const common = {
      catalog: catalog.data,
      agents: agents.data,
      workspaces: workspaces.data ?? [],
    };
    if (!editing) return <NewAutomation {...common} />;
    if (automation.data)
      return <Editor key={automation.data.id} {...common} automation={automation.data} />;
  }

  const failed = catalog.isError || agents.isError || automation.isError;
  const retry = () => {
    void catalog.refetch();
    void agents.refetch();
    if (editing) void automation.refetch();
  };
  return (
    <PageScaffold
      title={editing ? "Edit automation" : "New automation"}
      back={editing ? `/automations/${automationId}` : "/automations"}
      width="full"
    >
      {failed ? (
        <Banner
          tone="danger"
          title={editing ? "Couldn't open this automation." : "Couldn't get ready."}
          action={
            <Button size="sm" onClick={retry}>
              Try again
            </Button>
          }
        >
          {editing
            ? "It may have been deleted. Your other automations are fine."
            : "Check your connection and try again."}
        </Banner>
      ) : (
        <SkeletonList
          rows={4}
          label={editing ? "Loading the automation" : "Getting the steps ready"}
        />
      )}
    </PageScaffold>
  );
}

type Common = Pick<Parameters<typeof Editor>[0], "catalog" | "agents" | "workspaces">;

/** A new one: the sentence first, unless a draft was kept on this device. */
function NewAutomation(props: Common) {
  const spaceId = useActiveSpaceId();
  const key = draftKey(spaceId, null);
  const [kept] = useState(() => readDraft(key));
  const [doc, setDoc] = useState<EditorDoc | null>(kept?.doc ?? null);
  const [round, setRound] = useState(0);

  if (doc)
    return (
      <Editor
        key={round}
        {...props}
        automation={null}
        initial={doc}
        restoredDraft={doc === kept?.doc}
        onStartOver={() => {
          clearDraft(key);
          setDoc(null);
          setRound((r) => r + 1);
        }}
      />
    );
  return (
    <PageScaffold title="New automation" back="/automations" width="wide">
      <StartSentence
        catalog={props.catalog}
        agents={props.agents}
        onStart={(graph, name) =>
          setDoc({ name, nameTouched: false, description: "", dailyCapMicrousd: null, graph })
        }
      />
    </PageScaffold>
  );
}
