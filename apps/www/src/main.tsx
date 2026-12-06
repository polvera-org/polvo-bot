/* Tokens, type and components all come from the kit: the landing and the app share one look.
   Type is self-hosted there (OFL, through packages): the landing asks no other server for
   anything. /waitlist (waitlist.html) sends its form to the forms server (waitlist/client.ts). */
import "@polvo/ui/styles.css";
import "./styles/index.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { WaitlistPage } from "./page/WaitlistPage";
import { createClient } from "./waitlist/client";
import { isWaitlistPath } from "./waitlist/capture";

const root = document.getElementById("root");
if (!root) throw new Error("the page (index.html or waitlist.html) has no #root");

createRoot(root).render(
  <StrictMode>
    {isWaitlistPath(window.location.pathname) ? <WaitlistPage save={createClient()} /> : <App />}
  </StrictMode>,
);
