import { ConfirmDialog, useToast } from "@polvo/ui";
import { useNavigate } from "react-router";

import { errorMessage, openAgentChat, useDeleteThread } from "../../api";
import { useOpenTabs } from "../../layout/tabs";

/**
 * "Delete this chat?": deletes it for good, then goes to the agent's main chat (made if it is
 * missing; home when even that is refused, or when the agent is deleted) and closes the chat's
 * tab. Offered only on a chat whose `canDelete` is true; a chat that is working answers 409
 * `busy`, said in a toast.
 */
export function DeleteChat({
  open,
  threadId,
  agentId,
  agentDeleted = false,
  onClose,
}: {
  open: boolean;
  threadId: string;
  agentId: string | null;
  /** The chat's agent is deleted: there is no main chat to go to (it may be this one). */
  agentDeleted?: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const remove = useDeleteThread();
  const tabs = useOpenTabs();

  const confirm = () =>
    remove.mutate(threadId, {
      onSuccess: async () => {
        onClose();
        tabs.close(threadId);
        toast({ title: "Chat deleted", variant: "success" });
        // ignore: a main chat that cannot be opened (paused, no direct chat) sends us home instead
        const main =
          agentId && !agentDeleted ? await openAgentChat(agentId).catch(() => null) : null;
        void navigate(main ? `/chat/${main.id}` : "/", { replace: true });
      },
      onError: (err) =>
        toast({ title: errorMessage(err, "Couldn't delete it. Try again."), variant: "danger" }),
    });

  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={confirm}
      title="Delete this chat?"
      description="Its messages and run history are removed. This cannot be undone."
      confirmLabel="Delete chat"
      irreversible
      loading={remove.isPending}
    />
  );
}
