import "@polvo/ui/styles.css";
import "./layout/layout.css";

import { ToastProvider } from "@polvo/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";

import { createQueryClient } from "./api";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { UpdateWatch } from "./components/UpdateWatch";
import { registerServiceWorker } from "./pwa";
import { createAppRouter } from "./router";
import { initTheme } from "./state/theme";

// Light unless the owner picked another theme (Settings › General).
initTheme();
registerServiceWorker();

const queryClient = createQueryClient();
const router = createAppRouter();
const root = document.getElementById("root");
if (!root) throw new Error("#root missing from index.html");

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <UpdateWatch />
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);
