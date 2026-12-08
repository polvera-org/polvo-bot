/* The server side of the legal pages: the markup the build writes into terms.html and
   privacy.html (vite.config.ts). The browser hydrates the same tree (main.tsx). */
import { StrictMode } from "react";
import { renderToString } from "react-dom/server";

import type { LegalPageName } from "./legal/pages";
import { LegalPage } from "./page/LegalPage";

export function renderLegalPage(name: LegalPageName): string {
  return renderToString(
    <StrictMode>
      <LegalPage name={name} />
    </StrictMode>,
  );
}
