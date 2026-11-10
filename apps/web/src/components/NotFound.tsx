import { CompassIcon } from "@phosphor-icons/react/dist/csr/Compass";
import { Button, EmptyState, Icon } from "@polvo/ui";
import { useNavigate } from "react-router";

import { PageScaffold } from "./PageScaffold";

/** Any address the app does not know. The frame stays; one button leads home. */
export function NotFound() {
  const navigate = useNavigate();
  return (
    <PageScaffold title="Not found" back="/">
      <EmptyState
        icon={<Icon icon={CompassIcon} size={40} weight="regular" />}
        title="There is nothing at this address"
        description="It may have been moved or removed."
        action={
          <Button variant="sky" onClick={() => void navigate("/")}>
            Back to chats
          </Button>
        }
      />
    </PageScaffold>
  );
}
