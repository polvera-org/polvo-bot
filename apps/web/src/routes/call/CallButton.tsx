import { PhoneIcon } from "@phosphor-icons/react/dist/csr/Phone";
import { Icon, IconButton } from "@polvo/ui";
import { useNavigate } from "react-router";

import { useCallsOn } from "../../api";
import { START_CALL } from "./state";

/**
 * The chat header's Call button: there only while calls are on in the space (the dictation answer
 * says so, which the chat reads anyway) and the agent can take a call. Opens the call screen with
 * the chat it came from.
 */
export function CallButton({
  agentId,
  agentName,
  threadId,
  callable,
  className,
}: {
  agentId: string;
  agentName: string;
  threadId: string;
  /** False for an agent that cannot be called here: work from agents only, paused, deleted, a routine. */
  callable: boolean;
  className?: string;
}) {
  const navigate = useNavigate();
  const on = useCallsOn();
  if (!on || !callable) return null;
  return (
    <IconButton
      {...(className ? { className } : {})}
      icon={<Icon icon={PhoneIcon} />}
      aria-label={`Call ${agentName}`}
      data-testid="call-button"
      onClick={() =>
        void navigate(`/call/${agentId}?thread=${encodeURIComponent(threadId)}`, {
          state: START_CALL,
        })
      }
    />
  );
}
