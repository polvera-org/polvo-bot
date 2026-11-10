import type { RouteObject } from "react-router";

import { SkillDetail } from "./SkillDetail";
import { SkillsPage } from "./SkillsPage";

export const skillsRoutes: RouteObject[] = [
  { path: "skills", element: <SkillsPage /> },
  { path: "skills/:skillId", element: <SkillDetail /> },
];
