/// <reference types="vite/client" />

declare const __JUNBAN_APP_VERSION__: string;

interface ImportMetaEnv {
  /** When "true", the frontend uses the Hono API server instead of in-process WASM. */
  readonly VITE_USE_BACKEND?: string;
  /** Override the API base URL (e.g. "http://localhost:4822/api"). */
  readonly VITE_API_URL?: string;
  /** Internal marker set by the Tauri dev profile; never set in packaged builds. */
  readonly VITE_TAURI_DEV?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.sql?raw" {
  const content: string;
  export default content;
}
