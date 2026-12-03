import type { RouteObject } from "react-router";

import { SignIn } from "./SignIn";
import { Start } from "./Start";
import { Welcome } from "./Welcome";

/**
 * First run and sign-in (owner: `ui-onboarding`). Outside the app frame: no chat list, no dock.
 * The router wraps each in `AuthDoor`, so a signed-in owner never lands here.
 */
export const welcomeRoutes: RouteObject[] = [{ path: "welcome", element: <Welcome /> }];
export const signInRoutes: RouteObject[] = [{ path: "sign-in", element: <SignIn /> }];
/**
 * The first run after the account: connect a program, say hi. Signed in, with a space, but outside
 * the app's frame (the router puts it beside `Shell`, under `RequireSpace`).
 */
export const startRoutes: RouteObject[] = [{ path: "start", element: <Start /> }];
