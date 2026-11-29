/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_SENTRY_DSN?: string;
  readonly VITE_SENTRY_ENVIRONMENT?: string;
  readonly VITE_SENTRY_TRACES_SAMPLE_RATE?: string;
}

/** The commit this build came from (vite.config.ts), or "" outside Render. */
declare const __SENTRY_RELEASE__: string;

/** This build's id (vite.config.ts); dist/version.json has the deployed one. */
declare const __BUILD_ID__: string;
