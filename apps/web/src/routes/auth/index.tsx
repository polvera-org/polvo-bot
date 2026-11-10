import type { RouteObject } from "react-router";

import { SignIn } from "./SignIn";
import { Welcome } from "./Welcome";

/**
 * First run and sign-in (owner: `ui-onboarding`). Outside the app frame: no chat list, no dock.
 * The router wraps each in `AuthDoor`, so a signed-in owner never lands here.
 */
export const welcomeRoutes: RouteObject[] = [{ path: "welcome", element: <Welcome /> }];
export const signInRoutes: RouteObject[] = [{ path: "sign-in", element: <SignIn /> }];
