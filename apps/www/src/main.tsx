/* Type is self-hosted (OFL, through packages): the page asks no other server for anything. */
import "@fontsource-variable/figtree/wght.css";
import "@fontsource/dm-mono/400.css";
import "@fontsource/dm-mono/500.css";
import "@polvo/ui/styles.css";
import "./theme/polvo-a.css";
import "./www.css";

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
