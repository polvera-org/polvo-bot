/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" routes every request to the in-browser mock server (src/mock). Set by vite.config.ts. */
  readonly VITE_MOCK?: string;
  /** API origin + prefix; defaults to same-origin `/api`. */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
