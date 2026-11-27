/* Tokens, type and components all come from the kit: the landing and the app share one look.
   Type is self-hosted there (OFL, through packages): the page asks no other server for anything. */
import "@polvo/ui/styles.css";
import "./styles/index.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
