import { Banner, Button } from "@polvo/ui";
import { useEffect } from "react";
import { Navigate, Outlet, useLocation, useSearchParams } from "react-router";

import { useMe, useSetupStatus, useSpaces, wasSignedOutOnPurpose } from "../api";
import { setActiveSpaceId, useActiveSpaceId } from "../state/activeSpace";
import { resolveActiveSpace } from "../state/useActiveSpace";
import { CreateFirstSpace } from "./CreateSpace";
import { Loading } from "./Loading";

function Unreachable({ retry }: { retry: () => void }) {
  return (
    <div className="page-center">
      <Banner
        tone="danger"
        title="Can't reach Polvo."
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

/** Where to go back to after signing in: carried in the router state of `/sign-in`. */
interface SignInState {
  from?: string;
}

const backTo = (state: unknown): string => {
  const from = (state as SignInState | null)?.from;
  // Only a path inside the app: never another origin, never the doors themselves.
  return typeof from === "string" && from.startsWith("/") && !from.startsWith("//") &&
    !/^\/(sign-in|welcome)\b/.test(from)
    ? from
    : "/";
};

/**
 * The app proper: only for the signed-in owner. Everyone else is sent to the right door. A 401
 * anywhere (the sign-in ran out) lands here too (`createQueryClient`), and sign-in brings the
 * owner back to where they were.
 */
export function RequireAuth() {
  const { door, retry } = useAuthDoor();
  const { pathname, search, hash } = useLocation();
  if (retry) return <Unreachable retry={retry} />;
  if (door === undefined) return <Loading />;
  if (door === "welcome") return <Navigate to="/welcome" replace />;
  if (door === "sign-in") {
    const state: SignInState | null = wasSignedOutOnPurpose()
      ? null
      : { from: `${pathname}${search}${hash}` };
    return <Navigate to="/sign-in" replace state={state} />;
  }
  return <Outlet />;
}

/** Wraps `/welcome` and `/sign-in`: each shows only to the visitor it is for. */
export function AuthDoor({ only }: { only: "welcome" | "sign-in" }) {
  const { door, retry } = useAuthDoor();
  const location = useLocation();
  if (retry) return <Unreachable retry={retry} />;
  if (door === undefined) return <Loading />;
  if (door === "app") return <Navigate to={backTo(location.state)} replace />;
  if (door !== only) return <Navigate to={`/${door}`} replace />;
  return <Outlet />;
}

/**
 * Pins a valid space before rendering children, so no request goes out without `x-space-id`.
 * A link may name its space (`?space=<id>`, as a notification does): a space of yours wins over
 * the remembered one, and the parameter is dropped from the address once it is pinned.
 */
export function RequireSpace() {
  const spaces = useSpaces();
  const stored = useActiveSpaceId();
  const [params, setParams] = useSearchParams();
  const asked = params.get("space");
  const wanted = asked && spaces.data?.some((s) => s.id === asked) ? asked : stored;
  const resolved = spaces.data ? resolveActiveSpace(spaces.data, wanted) : undefined;

  useEffect(() => {
    if (resolved && resolved.id !== stored) setActiveSpaceId(resolved.id);
  }, [resolved, stored]);

  useEffect(() => {
    if (!asked || !spaces.data || (resolved && resolved.id !== stored)) return;
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete("space");
        return next;
      },
      { replace: true },
    );
  }, [asked, spaces.data, resolved, stored, setParams]);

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
