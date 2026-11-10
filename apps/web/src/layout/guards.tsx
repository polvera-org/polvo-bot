import { Banner, Button } from "@polvo/ui";
import { useEffect } from "react";
import { Navigate, Outlet } from "react-router";

import { useMe, useSetupStatus, useSpaces } from "../api";
import { setActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { resolveActiveSpace } from "../state/useActiveSpace";
import { CreateFirstSpace } from "./CreateSpace";
import { Loading } from "./Loading";

function Unreachable({ retry }: { retry: () => void }) {
  return (
    <div className="page-center">
      <Banner
        tone="danger"
        title="Can't reach polvo."
        action={
          <Button size="sm" onClick={retry}>
            Try again
          </Button>
        }
      >
        The server didn't answer. Check that it is running.
      </Banner>
    </div>
  );
}

/**
 * Where a visitor without a session belongs: `/welcome` on a fresh install (nobody has set polvo
 * up yet), `/sign-in` otherwise. `undefined` while that is still being worked out.
 */
function useAuthDoor(): { door: "app" | "welcome" | "sign-in" | undefined; retry?: () => void } {
  const me = useMe();
  const signedOut = me.isSuccess && me.data === null;
  const setup = useSetupStatus(signedOut);
  if (me.isError) return { door: undefined, retry: () => void me.refetch() };
  if (me.isPending) return { door: undefined };
  if (me.data) return { door: "app" };
  if (setup.isError) return { door: undefined, retry: () => void setup.refetch() };
  if (setup.isPending) return { door: undefined };
  return { door: setup.data.needed ? "welcome" : "sign-in" };
}

/** The app proper: only for the signed-in owner. Everyone else is sent to the right door. */
export function RequireAuth() {
  const { door, retry } = useAuthDoor();
  if (retry) return <Unreachable retry={retry} />;
  if (door === undefined) return <Loading />;
  if (door === "welcome") return <Navigate to="/welcome" replace />;
  if (door === "sign-in") return <Navigate to="/sign-in" replace />;
  return <Outlet />;
}

/** Wraps `/welcome` and `/sign-in`: each shows only to the visitor it is for. */
export function AuthDoor({ only }: { only: "welcome" | "sign-in" }) {
  const { door, retry } = useAuthDoor();
  if (retry) return <Unreachable retry={retry} />;
  if (door === undefined) return <Loading />;
  if (door === "app") return <Navigate to="/" replace />;
  if (door !== only) return <Navigate to={`/${door}`} replace />;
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
