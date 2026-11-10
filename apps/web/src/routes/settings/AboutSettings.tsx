import { RowGroup, NavRow, useToast } from "@polvo/ui";
import { LogOut } from "lucide-react";

import { useAbout, useMe, useSignOut } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";

/**
 * Route `/settings/about`: who is signed in, which version runs where, and the way out. Kept
 * working (not a stand-in) so nobody is stuck signed in while `ui-settings` designs the rest.
 */
export function AboutSettings() {
  const me = useMe().data;
  const about = useAbout().data;
  const signOut = useSignOut();
  const toast = useToast();
  return (
    <PageScaffold title="About" back="/settings">
      <RowGroup title="You">
        <NavRow label={me?.name ?? "Owner"} description={me?.email} />
        <NavRow
          icon={<LogOut />}
          label="Sign out"
          disabled={signOut.isPending}
          onClick={() =>
            signOut.mutate(undefined, {
              onError: () =>
                toast.toast({ title: "Couldn't sign out. Try again.", variant: "danger" }),
            })
          }
        />
      </RowGroup>
      <RowGroup title="polvo">
        <NavRow label="Version" value={about?.version ?? "…"} />
        <NavRow
          label="Runs on"
          description={
            about?.demo ? "Demo data in this browser. Nothing is sent anywhere." : undefined
          }
          value={about?.host ?? "…"}
        />
      </RowGroup>
    </PageScaffold>
  );
}
