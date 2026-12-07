/* Tokens, type and components all come from the kit: the landing and the app share one look.
   Type is self-hosted there (OFL, through packages): no font or script comes from another
   server. Every page sends one anonymous visit count to the forms server (visit.ts); /waitlist
   (waitlist.html) sends its form there too (waitlist/client.ts).
   /terms and /privacy arrive already rendered by the build (prerender.tsx): they are hydrated,
   and their page (with the Markdown renderer) loads only there. */
import "@polvo/ui/styles.css";
import "./styles/index.css";

import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";

import { App } from "./App";
import { legalPageOf } from "./legal/pages";
import { sendVisit } from "./visit";
import { WaitlistPage } from "./page/WaitlistPage";
import { createClient } from "./waitlist/client";
import { isWaitlistPath } from "./waitlist/capture";

const root = document.getElementById("root");
if (!root) throw new Error("the page (index.html, waitlist.html, terms.html or privacy.html) has no #root");

const path = window.location.pathname;
const legal = legalPageOf(path);
if (legal) {
  void import("./page/LegalPage").then(({ LegalPage }) =>
    hydrateRoot(
      root,
      <StrictMode>
        <LegalPage name={legal} />
      </StrictMode>,
    ),
  );
} else {
  createRoot(root).render(
    <StrictMode>
      {isWaitlistPath(path) ? <WaitlistPage save={createClient()} /> : <App />}
    </StrictMode>,
  );
}

sendVisit();
