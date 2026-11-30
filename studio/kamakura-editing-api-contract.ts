import { EDITING_OPERATIONS, SITE_STYLES_FEATURE, parseEditingApiDiscovery } from "../src/editing-api.js";

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort(), wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function isSchema(value: unknown): boolean {
  return typeof value === "boolean" || plainRecord(value);
}

const LEGACY_SITE_STYLE_OPERATIONS = Object.freeze({
  "site.styles.save": { method: "PUT", path: "/sites/{siteId}/operations/site.styles.save", capability: "site.settings.write" },
  "site.styles.release-plan": { method: "POST", path: "/sites/{siteId}/operations/site.styles.release-plan", capability: "site.settings.write" },
  "site.styles.release": { method: "POST", path: "/sites/{siteId}/operations/site.styles.release", capability: "site.settings.write" },
  "site.styles.migration-plan": { method: "POST", path: "/sites/{siteId}/operations/site.styles.migration-plan", capability: "site.settings.write" },
  "site.styles.migration-apply": { method: "POST", path: "/sites/{siteId}/operations/site.styles.migration-apply", capability: "site.settings.write" }
});
const LEGACY_STYLE_AWARE_PAGE_OPERATIONS = new Set([
  "pages.inspect", "pages.read", "pages.save", "pages.apply", "pages.release-plan", "pages.release", "pages.release-set-plan", "pages.release-set"
]);

function normalizeLegacyStyleAwarePath(operation: unknown, siteStylesRequested: boolean) {
  if (!siteStylesRequested || !plainRecord(operation) || typeof operation.id !== "string" || !LEGACY_STYLE_AWARE_PAGE_OPERATIONS.has(operation.id)) return operation;
  const expected = EDITING_OPERATIONS.find((entry) => entry.id === operation.id);
  if (!expected) return operation;
  const featurePath = `${expected.path}${expected.path.includes("?") ? "&" : "?"}features=${SITE_STYLES_FEATURE}`;
  return operation.path === featurePath ? { ...operation, path: expected.path } : operation;
}

/** Normalize the currently deployed Kamakura v1 catalog to Studio's current catalog. */
export function parseKamakuraEditingApiDiscovery(value: unknown, siteId: string, siteStylesRequested: boolean) {
  if (!plainRecord(value) || !Array.isArray(value.operations)) return parseEditingApiDiscovery(value, siteId);
  const currentOperations = value.operations.map((operation) => normalizeLegacyStyleAwarePath(operation, siteStylesRequested));
  try {
    return parseEditingApiDiscovery({ ...value, operations: currentOperations }, siteId);
  } catch (currentContractError) {
    if (!exactKeys(value, ["apiVersion", "siteId", "operations"]) || value.apiVersion !== "v1" || value.siteId !== siteId
      || value.operations.length === 0 || value.operations.length > EDITING_OPERATIONS.length + Object.keys(LEGACY_SITE_STYLE_OPERATIONS).length) {
      throw currentContractError;
    }
    const normalized: unknown[] = [];
    const ids = new Set<string>();
    let legacyContractSeen = false;
    for (const source of value.operations) {
      const raw = normalizeLegacyStyleAwarePath(source, siteStylesRequested);
      if (!plainRecord(source) || !plainRecord(raw) || !(exactKeys(raw, ["id", "capability", "method", "path", "inputSchema", "resultSchema", "errors"])
        || exactKeys(raw, ["id", "capability", "method", "path", "inputSchema", "resultSchema", "errors", "capabilities"]))
        || typeof raw.id !== "string" || typeof raw.capability !== "string" || typeof raw.method !== "string"
        || typeof raw.path !== "string" || !isSchema(raw.inputSchema) || !isSchema(raw.resultSchema)
        || !Array.isArray(raw.errors) || raw.errors.length > 32 || raw.errors.some((entry) => typeof entry !== "string" || entry.length > 80)) {
        throw currentContractError;
      }
      if (ids.has(raw.id)) throw currentContractError;
      ids.add(raw.id);
      const legacyStyle = Object.hasOwn(LEGACY_SITE_STYLE_OPERATIONS, raw.id)
        ? LEGACY_SITE_STYLE_OPERATIONS[raw.id as keyof typeof LEGACY_SITE_STYLE_OPERATIONS]
        : undefined;
      if (legacyStyle) {
        if (!siteStylesRequested || raw.method !== legacyStyle.method || raw.path !== legacyStyle.path || raw.capability !== legacyStyle.capability) {
          throw currentContractError;
        }
        legacyContractSeen = true;
        continue;
      }
      const expected = EDITING_OPERATIONS.find((operation) => operation.id === raw.id);
      if (!expected) throw currentContractError;
      if (raw.method !== expected.method || raw.path !== expected.path || raw.capability !== expected.capability) throw currentContractError;
      const canonical = { ...expected, ...(raw.capabilities === undefined ? {} : { capabilities: raw.capabilities }) };
      normalized.push(canonical);
      if (source.path !== raw.path || JSON.stringify(raw) !== JSON.stringify(canonical)) legacyContractSeen = true;
    }
    if (!legacyContractSeen) throw currentContractError;
    return parseEditingApiDiscovery({ apiVersion: "v1", siteId, operations: normalized }, siteId);
  }
}
