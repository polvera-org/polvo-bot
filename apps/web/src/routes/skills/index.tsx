import type { RouteObject } from "react-router";

import { SkillDetail } from "./SkillDetail";
import { SkillsPage } from "./SkillsPage";

/** Skills list and one skill (owner: `ui-skills`). Create and edit live in `./editor`. */
export const skillsRoutes: RouteObject[] = [
  { path: "skills", element: <SkillsPage /> },
  { path: "skills/:skillId", element: <SkillDetail /> },
];
