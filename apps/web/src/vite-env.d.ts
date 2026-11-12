/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" routes every request to the in-browser mock server (src/mock). Set by vite.config.ts. */
  readonly VITE_MOCK?: string;
  /** API origin + prefix; defaults to same-origin `/api`. */
  readonly VITE_API_URL?: string;
}

/** This build's id (vite.config.ts); also in /version.json. Undefined under Vitest. */
declare const __POLVO_BUILD__: string | undefined;

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
