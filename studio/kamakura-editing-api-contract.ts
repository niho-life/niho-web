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

export type KamakuraEditingApiDiscoveryDiagnostic = Readonly<{
  reason: string;
  operationId?: string;
  fingerprintPrefix?: string;
}>;

export class KamakuraEditingApiDiscoveryContractError extends TypeError {
  constructor(readonly diagnostic: KamakuraEditingApiDiscoveryDiagnostic) {
    super("Kamakura editing API discovery contract rejected");
    this.name = "KamakuraEditingApiDiscoveryContractError";
  }
}

function discoveryContractFailure(reason: string, operation?: unknown, fingerprint?: string): KamakuraEditingApiDiscoveryContractError {
  const operationId = typeof operation === "string" && /^[a-z][a-z0-9.-]{0,79}$/u.test(operation) ? operation : undefined;
  return new KamakuraEditingApiDiscoveryContractError({
    reason,
    ...(operationId === undefined ? {} : { operationId }),
    ...(fingerprint === undefined ? {} : { fingerprintPrefix: fingerprint.slice(0, 16) })
  });
}

function stableDiscoveryJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableDiscoveryJson).join(",")}]`;
  if (plainRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableDiscoveryJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

async function operationContractFingerprint(operation: Record<string, unknown>): Promise<string> {
  const contract = {
    inputSchema: operation.inputSchema,
    resultSchema: operation.resultSchema,
    errors: operation.errors,
    ...(operation.capabilities === undefined ? {} : { capabilities: operation.capabilities })
  };
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stableDiscoveryJson(contract))));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const LEGACY_SITE_STYLE_OPERATIONS = Object.freeze({
  "site.styles.save": { method: "PUT", path: "/sites/{siteId}/operations/site.styles.save", capability: "site.settings.write" },
  "site.styles.release-plan": { method: "POST", path: "/sites/{siteId}/operations/site.styles.release-plan", capability: "site.settings.write" },
  "site.styles.release": { method: "POST", path: "/sites/{siteId}/operations/site.styles.release", capability: "site.settings.write" },
  "site.styles.migration-plan": { method: "POST", path: "/sites/{siteId}/operations/site.styles.migration-plan", capability: "site.settings.write" },
  "site.styles.migration-apply": { method: "POST", path: "/sites/{siteId}/operations/site.styles.migration-apply", capability: "site.settings.write" }
});
// SHA-256 fingerprints of the one observed legacy catalog, including its supported page capability variants.
const LEGACY_OPERATION_CONTRACT_FINGERPRINTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "pages.inspect": ["b029b176172873adeacdc523ebe5b806dfec43f71534a41c5df5a948b96d2970", "26b28c7d783e26efe146522ec4d0c23ddc16e81a0ecaed7ba3aaa3ceaf76908e"],
  "pages.read": ["7fc743de7d3ebf3475defc0e7ced584a8b08d52ef43b9a46cf6b6d74061b5e30", "51634dcecbef9d0f111b6ba1ec7b479757d042f554d76efe756b8beb933601ba"],
  "pages.save": ["f43d003725935a6e633f0056d2605527b8301d71d7ccd12a861eae1dd7cfc2b3", "18f3f251302a41c44c8debad86bac63849ca4d6388a9a3db7c65010ef3e8b345"],
  "pages.apply": ["57ceb44239a3ee4c92f31bcf971cba931cb19096e61a00bb9a90694b16e29193", "4740d33a0ea300fe8a003e9a7a38f4fefe2a97e0b53ac89ca672b9a3dc11323", "6f5415e191cb36989a20f86a82a7b1bb54d7ac827afd6f150ce6a435bd29c1fd", "a3c04157aa7d0905a501a96389978d3bb5295dfd0379611714b31b9fceb79847"],
  "pages.release-plan": ["c9d614a284ec38364d686d11d3ee4ec3461ca0147832c89dbbee709ef48b60a7"],
  "pages.release": ["a41f6f8c771150f0572c254e25ef4c9ff4724a3b8763d847737699e9afabd95a"],
  "pages.release-set-plan": ["f475d6f972ca6657568e4cc9d7d3c9b10c15b05486003e48c5b800da00706928"],
  "pages.release-set": ["e79603915decac49e888370fa105f2275595140534d19d705c297f5f0d443249"],
  "site.styles.read": ["1a19882712b08c911cc93d8cbd279507d2536912d2d21c9bf22d73da0aa8c156"],
  "site.styles.save": ["2d899a25d1c14026eb35907a32e47dc40fd105fab4cb688f51dce156039c58f2"],
  "site.styles.release-plan": ["e83ddeff876de2a1c5d8c6337945c2a90edafa3dda5fe147109cca04ff77a2d1"],
  "site.styles.release": ["8cf5f68ab4cc237d82eda7113b3fe60b2b860049aefbb345acf853c55cbbf2fd"],
  "site.styles.migration-plan": ["6eeab92f78b011e5fa2e09a936bfad01b50b74e75c07c6ef8c51a87776bc2a20"],
  "site.styles.migration-apply": ["4457aec498bfe2a0c0818abc041468616b855a68e6e5d79092d75962ffa0f6ac"],
  "cms.schema": ["54dca6b4d72ad2a5d41b2f2d26ddb3051112a58413b49433b4cb12c5dbf9f531"]
});
const LEGACY_STYLE_AWARE_PAGE_OPERATIONS = new Set([
  "pages.inspect", "pages.read", "pages.save", "pages.apply", "pages.release-plan", "pages.release", "pages.release-set-plan", "pages.release-set"
]);
const STYLE_AWARE_LOCALIZATION_OPERATION_ERRORS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "localization.items.command": ["site_style_migration_in_progress"],
  "localization.items.translate": ["site_style_migration_in_progress"],
  "localization.catalog.advance": ["site_style_migration_in_progress"],
  "localization.release.prepare": ["site_style_migration_in_progress", "site_publication_in_progress"],
  "localization.release.apply": ["site_style_migration_in_progress", "site_publication_in_progress"],
  "localization.settings.save": ["site_style_migration_in_progress"]
});

function normalizeLegacyStyleAwareOperation(operation: unknown, siteStylesRequested: boolean) {
  if (!siteStylesRequested || !plainRecord(operation) || typeof operation.id !== "string") return operation;
  const expected = EDITING_OPERATIONS.find((entry) => entry.id === operation.id);
  if (!expected) return operation;
  const styleAwareLocalizationErrors = STYLE_AWARE_LOCALIZATION_OPERATION_ERRORS[operation.id];
  if (styleAwareLocalizationErrors) {
    const expectedErrors = [...expected.errors, ...styleAwareLocalizationErrors];
    return stableDiscoveryJson(operation.errors) === stableDiscoveryJson(expectedErrors)
      ? { ...operation, errors: expected.errors }
      : operation;
  }
  if (!LEGACY_STYLE_AWARE_PAGE_OPERATIONS.has(operation.id)) return operation;
  const featurePath = `${expected.path}${expected.path.includes("?") ? "&" : "?"}features=${SITE_STYLES_FEATURE}`;
  return operation.path === featurePath ? { ...operation, path: expected.path } : operation;
}

/** Normalize the currently deployed Kamakura v1 catalog to Studio's current catalog. */
export async function parseKamakuraEditingApiDiscovery(value: unknown, siteId: string, siteStylesRequested: boolean) {
  if (!plainRecord(value) || !Array.isArray(value.operations)) return parseEditingApiDiscovery(value, siteId);
  const currentOperations = value.operations.map((operation) => normalizeLegacyStyleAwareOperation(operation, siteStylesRequested));
  try {
    return parseEditingApiDiscovery({ ...value, operations: currentOperations }, siteId);
  } catch (currentContractError) {
    if (!exactKeys(value, ["apiVersion", "siteId", "operations"]) || value.apiVersion !== "v1" || value.siteId !== siteId || !siteStylesRequested
      || value.operations.length === 0 || value.operations.length > EDITING_OPERATIONS.length + Object.keys(LEGACY_SITE_STYLE_OPERATIONS).length) {
      throw discoveryContractFailure("legacy_fallback_not_allowed");
    }
    const normalized: unknown[] = [];
    const ids = new Set<string>();
    let legacyContractSeen = false;
    for (const source of value.operations) {
      const raw = normalizeLegacyStyleAwareOperation(source, siteStylesRequested);
      if (!plainRecord(source) || !plainRecord(raw) || !(exactKeys(raw, ["id", "capability", "method", "path", "inputSchema", "resultSchema", "errors"])
        || exactKeys(raw, ["id", "capability", "method", "path", "inputSchema", "resultSchema", "errors", "capabilities"])
        || exactKeys(raw, ["id", "capability", "method", "path", "inputSchema", "resultSchema", "errors", "capabilityByInput"])
        || exactKeys(raw, ["id", "capability", "method", "path", "inputSchema", "resultSchema", "errors", "capabilities", "capabilityByInput"]))
        || typeof raw.id !== "string" || typeof raw.capability !== "string" || typeof raw.method !== "string"
        || typeof raw.path !== "string" || !isSchema(raw.inputSchema) || !isSchema(raw.resultSchema)
        || !Array.isArray(raw.errors) || raw.errors.length > 32 || raw.errors.some((entry) => typeof entry !== "string" || entry.length > 80)) {
        throw discoveryContractFailure("operation_shape_rejected", plainRecord(raw) ? raw.id : undefined);
      }
      if (ids.has(raw.id)) throw discoveryContractFailure("duplicate_operation", raw.id);
      ids.add(raw.id);
      const legacyStyle = Object.hasOwn(LEGACY_SITE_STYLE_OPERATIONS, raw.id)
        ? LEGACY_SITE_STYLE_OPERATIONS[raw.id as keyof typeof LEGACY_SITE_STYLE_OPERATIONS]
        : undefined;
      const fingerprint = await operationContractFingerprint(raw);
      const knownLegacyContract = LEGACY_OPERATION_CONTRACT_FINGERPRINTS[raw.id]?.includes(fingerprint) === true;
      if (legacyStyle) {
        if (raw.method !== legacyStyle.method || raw.path !== legacyStyle.path || raw.capability !== legacyStyle.capability) {
          throw discoveryContractFailure("legacy_operation_route_rejected", raw.id, fingerprint);
        }
        if (!knownLegacyContract) throw discoveryContractFailure("operation_fingerprint_mismatch", raw.id, fingerprint);
        legacyContractSeen = true;
        continue;
      }
      const expected = EDITING_OPERATIONS.find((operation) => operation.id === raw.id);
      if (!expected) throw discoveryContractFailure("unknown_operation", raw.id, fingerprint);
      if (raw.method !== expected.method || raw.path !== expected.path || raw.capability !== expected.capability) {
        throw discoveryContractFailure("operation_route_rejected", raw.id, fingerprint);
      }
      const canonical = { ...expected, ...(raw.capabilities === undefined ? {} : { capabilities: raw.capabilities }) };
      const legacyFeaturePath = source.path !== raw.path;
      if (legacyFeaturePath || (raw.id === "site.styles.read" || raw.id === "cms.schema") && knownLegacyContract) {
        if (!knownLegacyContract) throw discoveryContractFailure("operation_fingerprint_mismatch", raw.id, fingerprint);
        legacyContractSeen = true;
        normalized.push(canonical);
        continue;
      }
      try {
        normalized.push(parseEditingApiDiscovery({ apiVersion: "v1", siteId, operations: [raw] }, siteId).operations[0]!);
      } catch {
        throw discoveryContractFailure("current_operation_schema_rejected", raw.id, fingerprint);
      }
    }
    if (!legacyContractSeen) throw discoveryContractFailure("known_legacy_contract_absent");
    return parseEditingApiDiscovery({ apiVersion: "v1", siteId, operations: normalized }, siteId);
  }
}
