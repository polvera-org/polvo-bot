import { Banner, Button } from "@polvo/ui";
import { useEffect } from "react";
import { Outlet } from "react-router";

import { useMe, useSpaces } from "../api";
import { setActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { resolveActiveSpace } from "../state/useActiveSpace";
import { CreateFirstSpace } from "./CreateSpace";
import { Loading } from "./Loading";

/**
 * Single owner: the host signs them in, so there is no sign-in page. Without a session (`/me` is
 * 401) the app shows a banner instead of redirecting anywhere.
 */
export function RequireAuth() {
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.isError) {
    return (
      <div className="page-center">
        <Banner
          tone="danger"
          title="Can't reach polvo."
          action={
            <Button size="sm" onClick={() => void me.refetch()}>
              Try again
            </Button>
          }
        >
          The server didn't answer. Check that it is running.
        </Banner>
      </div>
    );
  }
  if (!me.data) {
    return (
      <div className="page-center">
        <Banner tone="warning" title="You're signed out.">
          Open polvo from the machine it runs on, or sign in again through the host.
        </Banner>
      </div>
    );
  }
  return <Outlet />;
}

/** Pins a valid space before rendering children, so no request goes out without `x-space-id`. */
export function RequireSpace() {
  const spaces = useSpaces();
  const stored = useActiveSpaceId();
  const resolved = spaces.data ? resolveActiveSpace(spaces.data, stored) : undefined;

  useEffect(() => {
    if (resolved && resolved.id !== stored) setActiveSpaceId(resolved.id);
  }, [resolved, stored]);

  if (spaces.isPending) return <Loading />;
  if (spaces.isError) {
    return (
      <div className="page-center">
        <Banner
          tone="danger"
          title="Couldn't load your spaces."
          action={
            <Button size="sm" onClick={() => void spaces.refetch()}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }
  if (!resolved) return <CreateFirstSpace />;
  if (resolved.id !== stored) return <Loading />;
  return <Outlet />;
}
