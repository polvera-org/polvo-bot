import type { RouteObject } from "react-router";

import { SkillEditor } from "./SkillEditor";

/** Create and edit a skill (owner: `ui-skill-editor`). */
export const skillEditorRoutes: RouteObject[] = [
  { path: "skills/new", element: <SkillEditor /> },
  { path: "skills/:skillId/edit", element: <SkillEditor /> },
];
