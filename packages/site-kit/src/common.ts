import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CodedError, type CodedErrorOptions } from "@polvo/base";

/** Stable failure codes, printed as `error[<code>]: <message>`. */
export const SITE_ERROR_CODES = ["manifest_invalid", "build_failed", "output_invalid", "usage"] as const;
export type SiteErrorCode = (typeof SITE_ERROR_CODES)[number];

export class SiteError extends CodedError<SiteErrorCode> {
  constructor(code: SiteErrorCode, message: string, options?: CodedErrorOptions<Record<string, unknown>>) {
    super(code, message, options);
    this.name = "SiteError";
  }
}

export type ProgressFn = (message: string) => void;

export const PROGRESS_PREFIX = "::polvo-progress::";
export const progressLine = (message: string) => `${PROGRESS_PREFIX}${message}`;
export const errorLine = (e: SiteError) => `error[${e.code}]: ${e.message}`;

/** The manifest file at the root of a site folder. */
export const MANIFEST_FILE = "polvo.site.json";
/** Default site folder, relative to the checkout. */
export const DEFAULT_SITE_DIR = "site";
/** Default build output, relative to the checkout (what `page_deploy` reads). */
export const DEFAULT_OUT_DIR = ".polvo/out/site";
/** Scratch for the bundler, relative to the checkout. Never deployed. */
export const CACHE_DIR = ".polvo/cache/site";

/** This package's folder (where `template/` and `dist/` live). */
export const KIT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const TEMPLATE_DIR = join(KIT_DIR, "template");

/**
 * A file inside the kit. Bare imports from a site (`react`, `@polvo/ui`) are resolved as if they
 * were imported from here, so they come from the kit's own `node_modules` and nothing is
 * installed in the checkout.
 */
export const KIT_ANCHOR = fileURLToPath(import.meta.url);
export const kitRequire = createRequire(KIT_ANCHOR);
