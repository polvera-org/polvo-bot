import { Button, EmptyState } from "@polvo/ui";
import { Compass } from "lucide-react";
import { useNavigate } from "react-router";

import { PageScaffold } from "./PageScaffold";

/** Any address the app does not know. The frame stays; one button leads home. */
export function NotFound() {
  const navigate = useNavigate();
  return (
    <PageScaffold title="Not found" back="/">
      <EmptyState
        icon={<Compass />}
        title="There is nothing at this address"
        description="It may have been moved or removed."
        action={
          <Button variant="primary" onClick={() => void navigate("/")}>
            Back to chats
          </Button>
        }
      />
    </PageScaffold>
  );
}
