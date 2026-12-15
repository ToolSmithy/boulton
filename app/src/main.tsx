import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

// Drive build: the engine lives in this tab (see src/local). Set it up
// before the app makes its first call.
if (import.meta.env.VITE_BOULTON_DRIVE) await import("./local/install.ts");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
