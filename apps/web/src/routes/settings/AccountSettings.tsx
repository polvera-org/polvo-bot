import { SignOutIcon } from "@phosphor-icons/react/dist/csr/SignOut";
import { Avatar, Icon, NavRow, RowGroup, useToast } from "@polvo/ui";

import { useMe, useSignOut } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { ChangePasswordRow } from "./ChangePassword";
import { DeleteRow } from "./DangerZone";
import "./settings.css";

/**
 * Route `/settings/account`: who is signed in, the password, the way out, and at the end the hard
 * delete of the account. The page each person will have of their own when a server takes more than one.
 */
export function AccountSettings() {
  const me = useMe().data;
  const signOut = useSignOut();
  const { toast } = useToast();
  return (
    <PageScaffold title="Your account" back="/settings">
      <RowGroup aria-label="You">
        <NavRow
          icon={<Avatar name={me?.name ?? "Owner"} size="md" />}
          label={me?.name ?? "Owner"}
          description={me?.email ? `${me.email} · signed in on this device` : "The owner of this polvo"}
        />
        <ChangePasswordRow />
        <NavRow
          icon={<Icon icon={SignOutIcon} />}
          label="Sign out"
          description="Your agents keep working. You sign in again with your email and password."
          disabled={signOut.isPending}
          onClick={() =>
            signOut.mutate(undefined, {
              onError: () => toast({ title: "Couldn't sign out. Try again.", variant: "danger" }),
            })
          }
        />
      </RowGroup>
      <DeleteRow kind="account" />
    </PageScaffold>
  );
}
