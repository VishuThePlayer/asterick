import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/source-serif-4/wght.css";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "./kit/tailwind.css";
import "./styles.css";
import "./ui/ui.css";
import "./touch.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";

import { RunsProvider } from "./chat/runs";
import { ToastProvider } from "./ui/Toast";
import { App } from "./App";

const queryClient = new QueryClient({
  // Asterick often sits on a second screen or behind another window, which Chrome treats as hidden:
  // keep polling there too (it is all localhost), so a screen is current without clicking into it.
  defaultOptions: { queries: { refetchOnWindowFocus: true, refetchIntervalInBackground: true, staleTime: 15_000, retry: 1 } },
});

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
        <BrowserRouter>
          <ToastProvider>
            <RunsProvider>
              <App />
            </RunsProvider>
          </ToastProvider>
        </BrowserRouter>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
);
