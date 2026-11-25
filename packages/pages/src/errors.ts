/**
 * Errors the pages package raises. Messages are plain language and never carry file content,
 * so they can go to the model, the owner and the logs as they are.
 */
import { CodedError } from "@polvo/base";
import type { CodedErrorOptions } from "@polvo/base";

export type PagesErrorCode =
  | "not_found"
  | "invalid"
  | "conflict"
  | "forbidden"
  | "unavailable"
  | "rejected";

const STATUS: Record<PagesErrorCode, number> = {
  not_found: 404,
  invalid: 400,
  conflict: 409,
  forbidden: 403,
  unavailable: 503,
  rejected: 422,
};

export class PagesError extends CodedError<PagesErrorCode> {
  readonly status: number;
  constructor(code: PagesErrorCode, message: string, options?: CodedErrorOptions<Record<string, unknown>>) {
    super(code, message, options);
    this.name = "PagesError";
    this.status = STATUS[code];
  }
}

/** One reason a build output was refused. `file` is the deploy-relative path when known. */
export interface DeployIssue {
  reason: DeployIssueReason;
  message: string;
  file?: string;
  line?: number;
}

export type DeployIssueReason =
  // archive and tree structure
  | "tar_malformed"
  | "tar_truncated"
  | "tar_format"
  | "symlink"
  | "hardlink"
  | "special_file"
  | "unsupported_entry"
  | "pax_unsupported"
  | "non_utf8_name"
  | "too_many_entries"
  | "path_too_long"
  | "paths_too_large"
  | "archive_too_large"
  | "file_too_large"
  | "timeout"
  | "aborted"
  | "source_missing"
  // paths
  | "path_invalid"
  | "absolute_path"
  | "path_traversal"
  | "dotfile"
  | "reserved_path"
  | "path_too_deep"
  | "duplicate_path"
  | "path_collision"
  // content
  | "file_type"
  | "executable"
  | "content_mismatch"
  | "not_utf8"
  | "invalid_json"
  | "too_many_files"
  | "deploy_too_large"
  | "index_missing"
  | "secret"
  // markup
  | "embedded_frame"
  | "password_input"
  | "card_autocomplete"
  | "event_handler"
  | "script_url"
  | "meta_refresh"
  | "base_element"
  | "svg_script"
  | "svg_foreign_object"
  | "svg_external_href"
  | "markup_doctype"
  | "markup_processing_instruction";

/**
 * The build output was refused. Nothing was written to the deploy store. `issues` lists every
 * problem found before validation stopped (at most {@link MAX_ISSUES}).
 */
export class DeployRejected extends PagesError {
  readonly issues: readonly DeployIssue[];
  constructor(issues: readonly DeployIssue[]) {
    const head = issues
      .slice(0, 5)
      .map((i) => i.message)
      .join(" ");
    const more = issues.length > 5 ? ` (${issues.length - 5} more)` : "";
    super("rejected", `The site was not deployed. ${head}${more}`);
    this.name = "DeployRejected";
    this.issues = issues;
  }
}

/** Issues collected per deploy before validation gives up. */
export const MAX_ISSUES = 20;

/** Thrown inside validation for a problem that stops it at once (caps, broken archives). */
export class FatalIssue extends Error {
  readonly issue: DeployIssue;
  constructor(issue: DeployIssue) {
    super(issue.message);
    this.name = "FatalIssue";
    this.issue = issue;
  }
}

/** Printable, bounded form of a path for messages. */
export function shown(path: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = path.replace(/[\u0000-\u001f\u007f]/g, "?");
  return safe.length > 120 ? `${safe.slice(0, 117)}...` : safe;
}
