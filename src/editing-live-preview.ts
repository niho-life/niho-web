import type { EditingActor } from "./editing-api.js";
import { record } from "./validation-utils.js";

export type EditingLivePreviewSnapshot = {
  readonly enabled: boolean;
  readonly url: string | null;
  readonly version: number;
  readonly issuedAt: string | null;
  readonly issuedBy: string | null;
};
export type EditingLivePreviewWriteInput = { readonly expectedVersion: number };
export type EditingLivePreviewIssued = {
  readonly status: "issued";
  readonly enabled: true;
  readonly version: number;
  readonly url: string;
  readonly issuedAt: string;
  readonly issuedBy: string;
};
export type EditingLivePreviewDisabled = {
  readonly status: "disabled";
  readonly enabled: false;
  readonly version: number;
};
export type EditingLivePreviewConflict = { readonly status: "conflict" };
type EditingLivePreviewWriteFailure = EditingLivePreviewConflict | { readonly status: "forbidden" };

export type EditingLivePreviewHostAdapter = {
  read(actor: EditingActor, siteId: string): Promise<EditingLivePreviewSnapshot | null>;
  issue(actor: EditingActor, siteId: string, input: EditingLivePreviewWriteInput): Promise<EditingLivePreviewIssued | EditingLivePreviewWriteFailure>;
  disable(actor: EditingActor, siteId: string, input: EditingLivePreviewWriteInput): Promise<EditingLivePreviewDisabled | EditingLivePreviewWriteFailure>;
};

const SNAPSHOT_KEYS = ["enabled", "url", "version", "issuedAt", "issuedBy"];
const ISSUED_KEYS = ["status", ...SNAPSHOT_KEYS];
const DISABLED_KEYS = ["status", "enabled", "version"];

function version(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function previewUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    const tokens = url.searchParams.getAll("token");
    return url.protocol === "https:" && !url.username && !url.password && url.href === value
      && !url.hash && /^\/live\/[a-z0-9][a-z0-9-]{0,62}\/?$/u.test(url.pathname)
      && tokens.length === 1 && /^[A-Za-z0-9_-]{22}$/u.test(tokens[0]!)
      && url.search === "?token=" + tokens[0] && value === url.origin + url.pathname + url.search;
  } catch {
    return false;
  }
}

function issuedAt(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}

function issuedBy(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function parseEditingLivePreviewWriteInput(value: unknown): EditingLivePreviewWriteInput {
  const source = record(value, "$livePreviewInput");
  if (!exactKeys(source, ["expectedVersion"]) || !version(source.expectedVersion)) throw new TypeError("invalid live preview version");
  return { expectedVersion: source.expectedVersion };
}

export function parseEditingLivePreviewSnapshot(value: unknown, strict = false): EditingLivePreviewSnapshot {
  const source = record(value, "$livePreview");
  const { enabled, url, version: currentVersion, issuedAt: time, issuedBy: issuer } = source;
  if (strict && !exactKeys(source, SNAPSHOT_KEYS) || typeof enabled !== "boolean" || !version(currentVersion)
    || (enabled ? !previewUrl(url) : url !== null)
    || (enabled || time !== null || issuer !== null ? !issuedAt(time) || !issuedBy(issuer) : false)) {
    throw new TypeError("invalid live preview snapshot");
  }
  return { enabled, url: url as string | null, version: currentVersion, issuedAt: time as string | null, issuedBy: issuer as string | null };
}

export function parseEditingLivePreviewIssued(value: unknown, expectedVersion: number, strict = false): EditingLivePreviewIssued {
  const source = record(value, "$livePreview");
  const { status, enabled, version: currentVersion, url, issuedAt: time, issuedBy: issuer } = source;
  if (strict && !exactKeys(source, ISSUED_KEYS) || status !== "issued" || enabled !== true
    || !version(currentVersion) || currentVersion !== expectedVersion + 1
    || !previewUrl(url) || !issuedAt(time) || !issuedBy(issuer)) throw new TypeError("invalid live preview issue result");
  return { status, enabled, version: currentVersion, url, issuedAt: time, issuedBy: issuer };
}

export function parseEditingLivePreviewDisabled(value: unknown, expectedVersion: number, strict = false): EditingLivePreviewDisabled {
  const source = record(value, "$livePreview");
  const { status, enabled, version: currentVersion } = source;
  if (strict && !exactKeys(source, DISABLED_KEYS) || status !== "disabled" || enabled !== false
    || !version(currentVersion) || currentVersion < expectedVersion || currentVersion > expectedVersion + 1) {
    throw new TypeError("invalid live preview disable result");
  }
  return { status, enabled, version: currentVersion };
}
