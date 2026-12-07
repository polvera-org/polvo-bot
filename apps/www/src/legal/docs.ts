/* The legal documents' text, as written in docs/legal (owner-approved: edit it there, not here). */
import privacy from "../../../../docs/legal/privacy.md?raw";
import terms from "../../../../docs/legal/terms.md?raw";

import type { LegalPageName } from "./pages";

export const LEGAL_DOCS: Readonly<Record<LegalPageName, string>> = { terms, privacy };
