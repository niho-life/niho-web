import { parseKamakuraAssetUploadIntent } from "./kamakura-asset-upload-contract.js";
import { EDITING_EDITOR_SNAPSHOT_ACCEPT } from "../src/editing-page-snapshot.js";
import { isKamakuraProject, parseProjectAliasPath, parseProjectEditorPath, projectShortcutTarget } from "./project-routes.mjs";
declare const __STUDIO_INDEX_PATH__: string;
declare const __STUDIO_LOAD_RETRY_SCRIPT_SOURCE__: string;
import { siteAdmin } from "./site-admin.mjs";
import { probePublicDomain } from "./domain-probe.mjs";
import { managedDirectoryThumbnails, ogImageFromHtml, safeDirectoryImage } from "./directory-thumbnails.js";
import { KAMAKURA_CATALOG_CONTRACT_ERROR_CODE, KAMAKURA_CATALOG_CONTRACT_ERROR_STATUS, KamakuraCatalogContractError, KAMAKURA_COMMON_PAGE_ID, KAMAKURA_EDITOR_SITE_ID, isKamakuraEditorDomain, parseKamakuraCatalog } from "./kamakura-catalog.js";
import {
  KAMAKURA_CMS_IMAGE_TYPES, KAMAKURA_CMS_LIMITS, KAMAKURA_CMS_PROJECT_ID, KAMAKURA_CMS_SITE_ID, KAMAKURA_CMS_UPLOAD_ORIGIN, KAMAKURA_CMS_UPSTREAM_PREFIX,
  KAMAKURA_MEDIA_ORIGIN, KamakuraCmsContractError,
  isKamakuraCmsCollectionId, isKamakuraCmsItemId, isKamakuraCmsLine, isKamakuraCmsSitePath, isKamakuraCmsVersion, normalizeKamakuraCmsTimestamp,
  parseKamakuraCmsEnglishPublications,
  parseKamakuraCmsConflict, parseKamakuraCmsInvalid, parseKamakuraCmsItemEnvelope, parseKamakuraCmsListChange,
  parseKamakuraCmsListConflict, parseKamakuraCmsRemoved, parseKamakuraCmsUploadIntent
} from "./kamakura-cms-contract.js";
import {
  KAMAKURA_LOCALIZATION_IMAGE_TYPES, KAMAKURA_LOCALIZATION_LIMITS, KAMAKURA_LOCALIZATION_PREVIEW_ORIGIN, KAMAKURA_LOCALIZATION_UPLOAD_ORIGIN,
  KAMAKURA_LOCALIZATION_UPSTREAM_PREFIX, isKamakuraLocalizationPreviewFrame, parseKamakuraLocalizationUploadIntent, parseKamakuraLocalizationUploadRefusal
} from "./kamakura-localization-contract.js";
import {
  LOCALIZATION_LIMITS, isLocalizationItemKey, isLocalizationOperationId, parseLocaleReleaseApplyResult, parseLocaleReleasePrepareResult, parseLocaleReleaseStateResult,
  parseLocalizationCatalogResult, parseLocalizationCommandResult, parseLocalizationItemResult, parseLocalizationJobResult, parseLocalizationListResult,
  parseLocalizationOverviewResult, parseLocalizationPreviewResult, parseLocalizationSettingsResult, parseLocalizationTranslationResult,
  type LocaleReleasePrepareInput
} from "../src/localization-workspace-model.js";
import { parseLocalizationOverlay, parseLocalizationValue, parseSiteLocalizationConfig } from "../src/localization.js";
import { DocumentValidationError } from "../src/validation-utils.js";
import { parseEnglishPublicationAccepted } from "../src/english-publication.js";
import { parseEditingSiteStylesSnapshot } from "../src/editing-site-styles.js";
import { EDITING_OPERATIONS, type EditingCapability } from "../src/editing-api.js";
import { isEditingApiVersion } from "../src/editing-client.js";
import {
  KamakuraEditingApiDiscoveryContractError, type KamakuraEditingApiDiscoveryDiagnostic, parseKamakuraEditingApiDiscovery
} from "./kamakura-editing-api-contract.js";
import {
  EDITING_LOCALIZATION_INPUT_BYTES, EDITING_LOCALIZATION_RESULT_BYTES, editingLocalizationCapability,
  editingLocalizationOperation, parseEditingLocalizationInput
} from "../src/editing-localization.js";
import { SITE_IMPORT_MAX_BYTES } from "../src/managed-site-import.js";
import { managedSiteImport, managedSiteImportAsset } from "./managed-site-import.js";
import { SERVICE_CLIENT_ID } from "../src/studio-cli-auth.js";
import {
  createManagedProject, managedDashboardOverview, managedEditorOperation, managedPageEditingApi, managedPageUrl, managedProjectIdentityOperation,
  managedProjectRegistrations, managedRegistration, privateLivePreviewContentSecurityPolicy, privateLivePreviewHtml, publicSitesOrigin,
  prepareManagedPublicationPreviewPage, readJson as readManagedEditorJson, renderManagedLivePreviewPage,
  type ManagedActor
} from "./managed-sites.js";
import { livePreviewNotFound, livePreviewOrigin as configuredLivePreviewOrigin, managedLivePreviewRequest, managedPublicationPreviewRequest,
  publicationPreviewFailed, publicationPreviewStale } from "./managed-live-preview.js";
import { NIHO_ORIGIN, parseManagedPublicPolicy, type ManagedPublicPolicy } from "./managed-embed-contract.js";
import { managedFormTestNotification } from "./managed-forms.js";
import { publicationPreviewAssetRequest, publicationPreviewManifestRequest } from "./public-sites-worker.js";
import { managedAssetsOperation } from "./managed-assets.js";
import { managedSiteScriptOperation } from "./managed-site-scripts.js";
import { CmsStore, type CmsActor, type CmsBucket, type CmsCapability, type CmsPublicAssetResolver } from "./managed-cms-store.js";
import type { AfterPublish } from "./managed-publication-commit.js";
import { rebuildManagedFontSubsets } from "./managed-font-subset-build.js";
import type { CmsPublicAsset } from "../src/cms-v2.js";
import { managedCmsApi, managedCmsLegacySpec } from "./managed-cms.js";
import { runCmsTranslationJobs } from "./managed-cms-auto-translate.js";
import { claudeTranslationModel, cmsTranslator, type CmsTranslator } from "./managed-cms-translator.js";
import { dashboardAnalyticsSummary, siteAnalyticsApi, siteAnalyticsRoute } from "./site-analytics-host.js";

type D1Meta = { readonly changes?: number };
type D1Result<T> = { readonly results?: readonly T[]; readonly success: boolean; readonly meta?: D1Meta };
type D1Statement = {
  bind(...values: readonly unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<D1Result<T>>;
};
type D1Database = {
  prepare(query: string): D1Statement;
  batch<T>(statements: readonly D1Statement[]): Promise<readonly D1Result<T>[]>;
};
type AssetBinding = { fetch(request: Request): Promise<Response> };

export interface Env {
  readonly DB: D1Database;
  readonly CMS_OBJECTS?: CmsBucket;
  /** 招待メールを送信する Cloudflare Email Service binding。ローカル開発では未設定でもよい。 */
  readonly EMAIL?: {
    send(message: { readonly to: string; readonly from: string; readonly subject: string; readonly html: string; readonly text: string; readonly replyTo?: string }): Promise<unknown>;
  };
  readonly ASSETS: AssetBinding;
  /** 同一 Cloudflare account の kamakura-site Worker。 */
  readonly KAMAKURA_SITE: AssetBinding;
  /** Cloudflare Access application JWTのissと完全一致するHTTPS origin。 */
  readonly ACCESS_ISSUER: string;
  /** Cloudflare Access applicationのAUD tag。 */
  readonly ACCESS_AUDIENCE: string;
  /** kamakura-site Studio bridgeと共有するbase64url HMAC key。 */
  readonly KAMAKURA_STUDIO_BRIDGE_SECRET?: string;
  /** 公開サイトのService Bindingと対で指定する、確認用CLIのHTTPS origin。 */
  readonly KAMAKURA_CLI_PREVIEW_ORIGIN?: string;
  /** 招待リンクとメール内リンクに使う、Accessで保護されたStudioのHTTPS origin。 */
  readonly STUDIO_ORIGIN?: string;
  /** 新規プロジェクトの作成を許可する Access メールアドレス。 */
  readonly STUDIO_PROJECT_CREATORS?: string;
  /** Studio Preview専用の直接アップロードorigin。Productionでは設定しない。 */
  readonly STUDIO_PREVIEW_UPLOAD_ORIGIN?: string;
  /** Studio-native siteをpath分離して配信する、Studio認証originとは別のHTTPS origin。 */
  readonly PUBLIC_SITES_ORIGIN?: string;
  /** "cloudflare" のとき、Studio 画像の幅別 srcset を /cdn-cgi/image/ で作る。 */
  readonly PUBLIC_IMAGE_RESIZING?: string;
  readonly PUBLIC_SLASHLESS_ROOT_URL?: string;
  /** Verification host served by the read-only public worker; every response is noindex. */
  readonly PUBLIC_SITES_PREVIEW_ORIGIN?: string;
  /** Draft-only live preview host, separate from Studio and public-site origins. */
  readonly LIVE_PREVIEW_ORIGIN?: string;
  /** HMAC-SHA256 key used to derive site-scoped live-preview links. */
  readonly LIVE_PREVIEW_SECRET?: string;
  /** サイト分析（GA4 / Search Console）を読む Studio 専用サービスアカウントの JSON 鍵。未設定なら分析は未接続のまま。 */
  readonly STUDIO_ANALYTICS_GOOGLE_SA_JSON?: string;
  /** CMS 項目の英語を自動で訳す Claude API のキー（#909）。未設定なら自動翻訳は無く、英語は手で入れる。 */
  readonly ANTHROPIC_API_KEY?: string;
}

type StudioRequestTiming = { auth: number; d1: number; upstream: number };

async function measureRequest<T>(timing: StudioRequestTiming, metric: keyof StudioRequestTiming, run: () => Promise<T>): Promise<T> {
  const startedAt = performance.now();
  try { return await run(); }
  finally { timing[metric] += performance.now() - startedAt; }
}

function withServerTiming(response: Response, timing: StudioRequestTiming): Response {
  const values = (["auth", "d1", "upstream"] as const)
    .filter((name) => Number.isFinite(timing[name]) && timing[name] > 0)
    .map((name) => `${name};dur=${timing[name].toFixed(1)}`);
  if (!values.length) return response;
  const headers = new Headers(response.headers);
  headers.append("Server-Timing", values.join(", "));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

type Role = "owner" | "editor";
type AccessIdentity = { readonly kind: "human"; readonly subject: string; readonly email: string };
type ServiceIdentity = { readonly kind: "service"; readonly clientId: string };
type CliActor = { readonly kind: "cli"; readonly subject: string; readonly email: string; readonly requestId: string };
type SystemBridgeActor = { readonly kind: "system"; readonly subject: string; readonly email: string };
type BridgeActor = AccessIdentity | CliActor | SystemBridgeActor;

const CMS_SCHEDULER_BRIDGE_ACTOR: SystemBridgeActor = {
  kind: "system", subject: "niho-studio-cms-scheduler", email: "cms-scheduler@studio.invalid"
};

function cmsPublicAssetResolver(env: Env, identity: BridgeActor): CmsPublicAssetResolver {
  return async ({ siteId, references }) => {
    if (siteId !== KAMAKURA_EDITOR_SITE_ID || references.length === 0) return [];
    const route: EditorRoute = {
      upstreamPath: `${KAMAKURA_EDITOR_UPSTREAM_PREFIX}/assets/resolve`,
      bodyLimit: MAX_EDITOR_SAVE_BODY_BYTES,
      assetOperation: "resolve"
    };
    const assets = new Map<string, CmsPublicAsset>();
    for (let start = 0; start < references.length; start += 200) {
      const batch = references.slice(start, start + 200);
      const request = new Request("https://studio.invalid/cms/assets/resolve", {
        method: "POST", headers: {
          "Content-Type": "application/json", Origin: "https://studio.invalid", "Sec-Fetch-Site": "same-origin"
        },
        body: JSON.stringify({ siteId, references: batch })
      });
      const response = await signedKamakuraEditorRequest(request, env, identity, route);
      if (!response.ok) throw new Error("CMS public asset resolution failed");
      const resolved: unknown = await response.json();
      if (!isRecord(resolved)) throw new Error("CMS public asset resolution contract invalid");
      const requested = new Set(batch.map(({ provider, id }) => `${provider}:${id}`));
      if (Object.keys(resolved).some((key) => !requested.has(key))) throw new Error("CMS public asset resolution returned an unexpected asset");
      for (const reference of batch) {
        const key = `${reference.provider}:${reference.id}`;
        if (!Object.hasOwn(resolved, key)) continue;
        const value = resolved[key];
        if (!isRecord(value) || typeof value.src !== "string") throw new Error("CMS public asset resolution contract invalid");
        const allowedFields = new Set(["src", "width", "height", "alt", "altText"]);
        if (Object.keys(value).some((field) => !allowedFields.has(field))) throw new Error("CMS public asset resolution contract invalid");
        const dimension = (candidate: unknown) => {
          if (candidate === undefined || candidate === null) return null;
          if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate < 1 || candidate > 100_000) {
            throw new Error("CMS public asset resolution contract invalid");
          }
          return candidate;
        };
        const altText = typeof value.altText === "string" ? value.altText : typeof value.alt === "string" ? value.alt : "";
        assets.set(key, {
          reference, url: value.src, width: dimension(value.width), height: dimension(value.height), altText
        });
      }
    }
    return [...assets.values()];
  };
}

function cmsStore(env: Env, identity: BridgeActor, afterPublish?: AfterPublish): CmsStore {
  if (!env.CMS_OBJECTS) throw new Error("CMS storage unavailable");
  const store = new CmsStore(env.DB, env.CMS_OBJECTS, cmsPublicAssetResolver(env, identity), publicSitesOrigin(env.PUBLIC_SITES_ORIGIN) ?? undefined,
    env.PUBLIC_IMAGE_RESIZING === "cloudflare", afterPublish, env.PUBLIC_SLASHLESS_ROOT_URL);
  const translator = studioCmsTranslator(env);
  if (translator) store.translator = translator;
  return store;
}

function studioCmsTranslator(env: Env): CmsTranslator | undefined {
  return env.ANTHROPIC_API_KEY ? cmsTranslator(claudeTranslationModel(env.ANTHROPIC_API_KEY)) : undefined;
}

type StudioExecutionContext = { waitUntil(promise: Promise<unknown>): void };
/**
 * 公開版の切替が成立した後に1回だけ呼ぶ処理（`commitPublication`）。Studio の要求で作る CmsStore に渡す。
 * 和文の書体のサブセットに無い字が増えていれば、公開の応答を待たせず（`ctx.waitUntil`）作り直す。
 * 失敗しても公開は変わらず、分割版が字を補う。
 */
function studioAfterPublish(env: Env, ctx: StudioExecutionContext | undefined): AfterPublish | undefined {
  const objects = env.CMS_OBJECTS;
  if (!ctx || !objects) return undefined;
  return ({ siteId }) => ctx.waitUntil(rebuildManagedFontSubsets(new CmsStore(env.DB, objects), siteId)
    .catch((error) => console.error("NIHO font subset rebuild failed", siteId, error instanceof Error ? error.message : "unknown")));
}
const CLI_SUBJECT_PREFIX = "studio-cli:";
type JwtHeader = { readonly alg?: unknown; readonly kid?: unknown; readonly typ?: unknown };
type JwtClaims = {
  readonly iss?: unknown;
  readonly aud?: unknown;
  readonly sub?: unknown;
  readonly email?: unknown;
  readonly common_name?: unknown;
  readonly type?: unknown;
  readonly exp?: unknown;
  readonly iat?: unknown;
  readonly nbf?: unknown;
};
type JwksDocument = { readonly keys?: unknown };
type SigningJwk = JsonWebKey & { readonly kid?: string; readonly alg?: string; readonly use?: string };
type ProjectRow = {
  readonly project_id: string;
  readonly project_name: string;
  readonly site_id: string;
  readonly site_name: string;
  readonly public_origin: string | null;
  readonly display_name: string;
};
type DirectoryMemberRow = { readonly project_id: string; readonly display_name: string; readonly role: Role };
type AdminContextRow = { readonly project_name: string; readonly site_name: string };
type MemberRow = {
  readonly access_subject: string;
  readonly email: string | null;
  readonly role: Role;
  readonly display_name: string;
  readonly created_at: string;
};
type InvitationRow = {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
  readonly created_at: number;
  readonly expires_at: number;
  readonly status: "pending" | "expired" | "accepted" | "revoked";
};
type InvitationPreviewRow = {
  readonly email: string;
  readonly project_name: string;
  readonly site_name: string;
  readonly role: Role;
  readonly expires_at: number;
};

const MAX_MUTATION_BODY_BYTES = 16 * 1024;
const MAX_EDITOR_SAVE_BODY_BYTES = 600 * 1024;
const MAX_EDITOR_RESPONSE_BYTES = 2 * 1024 * 1024;
const EDITOR_TIMEOUT_MILLISECONDS = 12_000;
// 鎌倉の公開（release）は kamakura-site 側で GitHub への commit と公開後の読み直しまで行い、ほかの操作より長い。
// 12 秒では commit が済んでも応答が間に合わず「接続できません」になった（kamakura-site#109 の受入）。
const KAMAKURA_RELEASE_TIMEOUT_MILLISECONDS = 30_000;
const KAMAKURA_EDITOR_UPSTREAM_ORIGIN = "https://next-kamakura.niho.life";
// Google Maps の埋め込みが使うパスだけを許可し、編集画面のCSPを狭く保つ。
const MANAGED_EDITOR_MAP_FRAME_SOURCES = ["https://www.google.com/maps", "https://www.google.com/maps/", "https://maps.google.com/maps"];
const KAMAKURA_EDITING_API_ORIGIN = "https://kamakura.niho.life";
const KAMAKURA_EDITING_API_PATH_PREFIX = "/api/edit/v1";
const KAMAKURA_EDITING_API_EDITOR_PREFIX = "/editor/editing-api/v1";
const KAMAKURA_EDITING_API_MAX_BODY_BYTES = 600 * 1024;
const KAMAKURA_EDITOR_UPSTREAM_PREFIX = "/internal/studio/web-content";
const KAMAKURA_EDITOR_PROJECT_ID = "project-kamakura";
// Dashboard の公開情報（kamakura-site の worker/studio-overview.ts）。「_」始まりはページ ID と重ならない。
const KAMAKURA_OVERVIEW_UPSTREAM_PATH = `${KAMAKURA_EDITOR_UPSTREAM_PREFIX}/_site/overview`;
// Dashboard を待たせすぎない。kamakura-site 側は GitHub を 5 秒で諦めて手元の値だけで返す。
const KAMAKURA_OVERVIEW_TIMEOUT_MILLISECONDS = 8_000;
const KAMAKURA_OVERVIEW_MAX_RESPONSE_BYTES = 64 * 1024;
const DIRECTORY_OG_TIMEOUT_MILLISECONDS = 2_000;
const DIRECTORY_OG_MAX_RESPONSE_BYTES = 256 * 1024;
/** D1 の値だけでは fetch を許さない。Studio が接続済みの公開 origin と、その OG 画像 origin を固定する。 */
const DIRECTORY_OG_SOURCES = new Map<string, ReadonlySet<string>>([
  ["https://next-kamakura.niho.life", new Set(["https://next-kamakura.niho.life", "https://kamakura-media.niho.life"])],
  ["https://kamakura.niho.life", new Set(["https://kamakura.niho.life", "https://kamakura-media.niho.life"])],
  ["https://experience.niho.life", new Set(["https://experience.niho.life"])]
]);
const COMMON_PAGE_ID = KAMAKURA_COMMON_PAGE_ID;
const MAX_PENDING_INVITATIONS = 100;
const INVITATION_EXPIRY_DAYS = 7;
const MAX_DIRECTORY_PROJECTS = 100;
const MAX_PROJECT_MEMBERS = 500;
const MAX_DIRECTORY_MEMBER_ROWS = MAX_DIRECTORY_PROJECTS * MAX_PROJECT_MEMBERS;
const JWKS_CACHE_MILLISECONDS = 5 * 60 * 1000;
let jwksCache: { readonly url: string; readonly expiresAt: number; readonly keys: readonly SigningJwk[] } | undefined;
let lastForcedJwksRefreshAt = 0;

class AuthenticationError extends Error {}
class ConfigurationError extends Error {}
class SigningKeysUnavailableError extends Error {}
class InvalidInputError extends Error {}
class BridgeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeUnavailableError";
  }
}

type KamakuraBridgeOperation =
  | "catalog"
  | "editing_api"
  | "english_publication_retry"
  | "asset_list"
  | "asset_upload_intent"
  | "asset_update"
  | "asset_state"
  | "asset_delete"
  | "asset_restore"
  | "asset_usages"
  | "asset_resolve"
  | "embed_import"
  | "embed_status"



  | "cms_english_publication_read"
  | "cms_english_publication_retry"



  | "cms_discard_draft"
  | "cms_unpublish"
  | "cms_duplicate"
  | "cms_remove"
  | "cms_schedule"
  | "cms_cancel_schedule"
  | "cms_retry_schedule"
  | "cms_reorder"
  | "cms_bulk"
  | "cms_upload_intent"
  | "localization_overview"
  | "localization_list"
  | "localization_item"
  | "localization_command"
  | "localization_translate"
  | "localization_job"
  | "localization_catalog"
  | "localization_preview"
  | "localization_release"
  | "localization_release_prepare"
  | "localization_release_apply"
  | "localization_settings"
  | "localization_upload_intent"
  | "localization_editor_page"
  | "localization_editor_site"
  | "localization_editor_save"
  | "localization_editor_command"
  | "site_overview";
type KamakuraBridgeFailureCategory =
  | "bridge_secret_missing_or_invalid"
  | "bridge_signing_failed"
  | "service_binding_failed"
  | "service_binding_timeout"
  | "upstream_auth_rejected"
  | "upstream_unexpected_4xx"
  | "catalog_endpoint_missing"

  | "localization_endpoint_missing"
  | "overview_endpoint_missing"
  | "upstream_rate_limited"
  | "upstream_server_error"
  | "upstream_redirect_rejected"
  | "upstream_invalid_response"
  | "upstream_contract_invalid"
  | "bridge_processing_failed";

class KamakuraBridgeFailureError extends Error {
  readonly code: typeof KAMAKURA_CATALOG_CONTRACT_ERROR_CODE | "service_unavailable";
  readonly httpStatus: 502 | 503;

  constructor(
    readonly supportId: string,
    readonly operation: KamakuraBridgeOperation,
    readonly category: KamakuraBridgeFailureCategory,
    readonly upstreamStatus?: number,
    readonly contractDiagnostic?: KamakuraEditingApiDiscoveryDiagnostic
  ) {
    super("Kamakura editor bridge request failed");
    this.name = "KamakuraBridgeFailureError";
    this.code = category === "upstream_contract_invalid" ? KAMAKURA_CATALOG_CONTRACT_ERROR_CODE : "service_unavailable";
    this.httpStatus = category === "upstream_contract_invalid" ? KAMAKURA_CATALOG_CONTRACT_ERROR_STATUS : 503;
  }
}

function securityHeaders(contentType: string): Headers {
  return new Headers({
    "Cache-Control": "no-store",
    "Content-Type": contentType,
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY"
  });
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: securityHeaders("application/json; charset=utf-8") });
}

function safeIfNoneMatch(value: string | null): string | undefined {
  return value && value.length <= 2_048 && !/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(value) ? value : undefined;
}

function conditionalJsonHeaders(response: Response): Headers {
  const headers = securityHeaders("application/json; charset=utf-8"), etag = response.headers.get("ETag");
  const safeEtag = etag && etag.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(etag) ? etag : undefined;
  headers.set("Cache-Control", safeEtag ? "private, no-cache" : "no-store");
  headers.set("Vary", "Accept, Cookie, Authorization");
  if (safeEtag) headers.set("ETag", safeEtag);
  const serverTiming = response.headers.get("Server-Timing");
  if (serverTiming && serverTiming.length <= 2_048 && !/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(serverTiming)) headers.set("Server-Timing", serverTiming);
  return headers;
}

function htmlError(message: string, status: number): Response {
  const body = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>NIHO Studio</title><body><main><h1>NIHO Studio</h1><p>${message}</p></main></body></html>`;
  const headers = securityHeaders("text/html; charset=utf-8");
  headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  return new Response(body, { status, headers });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new InvalidInputError("unexpected input fields");
}

function decodeBase64Url(value: string, maximumLength: number): Uint8Array {
  if (!value || value.length > maximumLength || !/^[A-Za-z0-9_-]+$/u.test(value)) throw new AuthenticationError("invalid token encoding");
  const padding = (4 - value.length % 4) % 4;
  let decoded: string;
  try { decoded = atob(value.replace(/-/gu, "+").replace(/_/gu, "/") + "=".repeat(padding)); }
  catch { throw new AuthenticationError("invalid token encoding"); }
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function encodeBase64Url(value: Uint8Array): string {
  return btoa(String.fromCharCode(...value)).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

function bridgeSecret(encoded: string | undefined): Uint8Array {
  if (typeof encoded !== "string" || !encoded || encoded.length > 1024 || !/^[A-Za-z0-9_-]+$/u.test(encoded)) throw new ConfigurationError("invalid Studio bridge secret");
  let decoded: Uint8Array;
  try { decoded = decodeBase64Url(encoded, 1024); }
  catch { throw new ConfigurationError("invalid Studio bridge secret"); }
  if (decoded.byteLength < 32 || encodeBase64Url(decoded) !== encoded) throw new ConfigurationError("invalid Studio bridge secret");
  return decoded;
}

function hexadecimal(value: ArrayBuffer | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const importedHmacKeys = new Map<string, Promise<CryptoKey>>();
async function importHmacSigningKey(secret: Uint8Array): Promise<CryptoKey> {
  const fingerprint = hexadecimal(await crypto.subtle.digest("SHA-256", secret.slice().buffer));
  let imported = importedHmacKeys.get(fingerprint);
  if (!imported) {
    imported = crypto.subtle.importKey("raw", secret.slice().buffer, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    importedHmacKeys.set(fingerprint, imported);
    while (importedHmacKeys.size > 8) importedHmacKeys.delete(importedHmacKeys.keys().next().value!);
    void imported.catch(() => { if (importedHmacKeys.get(fingerprint) === imported) importedHmacKeys.delete(fingerprint); });
  }
  return imported;
}

function decodeJwtObject<T>(segment: string, maximumLength: number): T {
  let value: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(decodeBase64Url(segment, maximumLength));
    value = JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof AuthenticationError) throw error;
    throw new AuthenticationError("invalid token JSON");
  }
  if (!isRecord(value)) throw new AuthenticationError("invalid token object");
  return value as T;
}

function validAccessAudience(value: string | undefined): boolean {
  return !!value && value.length <= 256 && !/\s/u.test(value);
}

function accessConfiguration(env: Env): { readonly issuer: string; readonly audience: string; readonly jwksUrl: string } {
  const issuer = publicSitesOrigin(env.ACCESS_ISSUER);
  if (issuer === null) throw new ConfigurationError("Access issuer must be an exact HTTPS origin");
  if (!validAccessAudience(env.ACCESS_AUDIENCE)) throw new ConfigurationError("invalid Access audience");
  return { issuer, audience: env.ACCESS_AUDIENCE, jwksUrl: `${issuer}/cdn-cgi/access/certs` };
}

async function loadJwks(url: string, force = false): Promise<readonly SigningJwk[]> {
  const now = Date.now();
  if (!force && jwksCache?.url === url && jwksCache.expiresAt > now) return jwksCache.keys;
  const response = await fetch(url, { redirect: "manual", headers: { Accept: "application/json" } });
  if (!response.ok) throw new SigningKeysUnavailableError("unable to load signing keys");
  const text = await response.text();
  if (text.length > 256 * 1024) throw new SigningKeysUnavailableError("signing keys response too large");
  let document: unknown;
  try { document = JSON.parse(text) as unknown; }
  catch { throw new SigningKeysUnavailableError("invalid signing keys"); }
  if (!isRecord(document) || !Array.isArray((document as JwksDocument).keys)) throw new SigningKeysUnavailableError("invalid signing keys");
  const keys = (document as { keys: readonly unknown[] }).keys.filter((key): key is SigningJwk => isRecord(key) && key.kty === "RSA");
  if (keys.length === 0 || keys.length > 20) throw new SigningKeysUnavailableError("invalid signing keys");
  jwksCache = { url, expiresAt: now + JWKS_CACHE_MILLISECONDS, keys };
  return keys;
}

function selectSigningKey(keys: readonly SigningJwk[], kid: string): SigningJwk | undefined {
  return keys.find((key) => key.kid === kid && key.kty === "RSA" && (key.alg === undefined || key.alg === "RS256") && (key.use === undefined || key.use === "sig") && (key.key_ops === undefined || Array.isArray(key.key_ops) && key.key_ops.includes("verify")));
}

const importedAccessKeys = new WeakMap<SigningJwk, Promise<CryptoKey>>();
function importAccessSigningKey(key: SigningJwk): Promise<CryptoKey> {
  let imported = importedAccessKeys.get(key);
  if (!imported) {
    imported = crypto.subtle.importKey("jwk", key, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    importedAccessKeys.set(key, imported);
    void imported.catch(() => importedAccessKeys.delete(key));
  }
  return imported;
}

async function verifySignature(signingInput: string, signature: Uint8Array, key: SigningJwk): Promise<boolean> {
  try {
    const cryptoKey = await importAccessSigningKey(key);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature.slice().buffer, new TextEncoder().encode(signingInput));
  } catch { return false; }
}

function finiteInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function validSubject(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && value.trim() === value && !/\p{Cc}/u.test(value);
}

function normalizeEmail(value: unknown, ErrorType: typeof AuthenticationError | typeof InvalidInputError): string {
  if (typeof value !== "string" || value.length < 3 || value.length > 254 || value.trim() !== value || !/^[\x21-\x7e]+$/u.test(value)) throw new ErrorType("invalid email");
  const email = value.toLowerCase();
  const parts = email.split("@");
  if (parts.length !== 2) throw new ErrorType("invalid email");
  const [local, domain] = parts as [string, string];
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..") || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/u.test(local)) throw new ErrorType("invalid email");
  if (!domain || domain.length > 253 || domain.startsWith(".") || domain.endsWith(".")) throw new ErrorType("invalid email");
  const labels = domain.split(".");
  if (labels.some((label) => !label || label.length > 63 || label.startsWith("-") || label.endsWith("-") || !/^[a-z0-9-]+$/u.test(label))) throw new ErrorType("invalid email");
  return email;
}

async function authenticate(request: Request, env: Env, explicitToken?: string): Promise<AccessIdentity | ServiceIdentity> {
  const token = explicitToken ?? request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || token.length > 64 * 1024) throw new AuthenticationError("missing Access assertion");
  const segments = token.split(".");
  if (segments.length !== 3) throw new AuthenticationError("invalid Access assertion");
  const [encodedHeader, encodedClaims, encodedSignature] = segments as [string, string, string];
  const header = decodeJwtObject<JwtHeader>(encodedHeader, 4096);
  const claims = decodeJwtObject<JwtClaims>(encodedClaims, 32 * 1024);
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid || header.kid.length > 256 || (header.typ !== undefined && header.typ !== "JWT")) {
    throw new AuthenticationError("unsupported Access assertion");
  }
  const configuration = accessConfiguration(env);
  let keys = await loadJwks(configuration.jwksUrl);
  let key = selectSigningKey(keys, header.kid);
  if (!key && Date.now() - lastForcedJwksRefreshAt >= 30_000) {
    lastForcedJwksRefreshAt = Date.now();
    keys = await loadJwks(configuration.jwksUrl, true);
    key = selectSigningKey(keys, header.kid);
  }
  if (!key || !await verifySignature(`${encodedHeader}.${encodedClaims}`, decodeBase64Url(encodedSignature, 8192), key)) throw new AuthenticationError("invalid Access signature");

  const now = Math.floor(Date.now() / 1000);
  const audiences = typeof claims.aud === "string" ? [claims.aud] : Array.isArray(claims.aud) && claims.aud.every((entry) => typeof entry === "string") ? claims.aud : [];
  if (claims.iss !== configuration.issuer || !audiences.includes(configuration.audience) || claims.type !== "app") throw new AuthenticationError("invalid Access claims");
  if (!finiteInteger(claims.exp) || !finiteInteger(claims.iat) || claims.exp <= now || claims.iat > now + 60 || claims.exp <= claims.iat) throw new AuthenticationError("expired Access assertion");
  if (claims.nbf !== undefined && (!finiteInteger(claims.nbf) || claims.nbf > now + 60)) throw new AuthenticationError("inactive Access assertion");
  const serviceClientId = typeof claims.common_name === "string" && SERVICE_CLIENT_ID.test(claims.common_name) ? claims.common_name : null;
  if (claims.sub === "" && claims.email === undefined && serviceClientId !== null) return { kind: "service", clientId: serviceClientId };
  if (serviceClientId !== null || !validSubject(claims.sub) || claims.sub.startsWith(CLI_SUBJECT_PREFIX)) {
    throw new AuthenticationError("invalid Access subject");
  }
  return { kind: "human", subject: claims.sub, email: normalizeEmail(claims.email, AuthenticationError) };
}

function validIdentifier(value: string): boolean { return /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u.test(value); }
function validName(value: string): boolean { return value.length > 0 && value.length <= 120 && value.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(value); }

function studioOperators(env: Env): string[] {
  return (env.STUDIO_PROJECT_CREATORS ?? "").split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean);
}

function validRole(value: unknown): value is Role { return value === "owner" || value === "editor"; }
function validInvitationId(value: unknown): value is string { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value); }
function validInvitationToken(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value); }

function domainsFor(origin: string | null): readonly string[] {
  if (origin === null) return [];
  let url: URL;
  try { url = new URL(origin); } catch { throw new Error("invalid stored site origin"); }
  if (url.protocol !== "https:" || url.username || url.password || url.origin !== origin || url.pathname !== "/" || url.search || url.hash) throw new Error("invalid stored site origin");
  return [origin];
}

function managedSiteDomains(origin: string, publicDomain: string | null): readonly string[] {
  return [...domainsFor(origin), ...(publicDomain === null ? [] : domainsFor(`https://${publicDomain}`))];
}

function projectFromRow(row: ProjectRow, subject: string, managedOrigin?: string, managedPublicDomain: string | null = null) {
  if (!validIdentifier(row.project_id) || !validIdentifier(row.site_id) || !validName(row.project_name) || !validName(row.site_name) || !validName(row.display_name)) throw new Error("invalid stored project");
  return {
    id: row.project_id,
    name: row.project_name,
    site: { id: row.site_id, name: row.site_name, domains: row.public_origin === null && managedOrigin ? managedSiteDomains(managedOrigin, managedPublicDomain) : domainsFor(row.public_origin) },
    members: [{ userId: subject, displayName: row.display_name }]
  };
}

async function readBoundedHtml(response: Response): Promise<string> {
  if (response.status !== 200 || response.redirected) throw new Error("directory preview response rejected");
  const contentType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "text/html") throw new Error("directory preview HTML required");
  const declaredLength = response.headers.get("Content-Length");
  if (declaredLength !== null && (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > DIRECTORY_OG_MAX_RESPONSE_BYTES)) throw new Error("directory preview response too large");
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > DIRECTORY_OG_MAX_RESPONSE_BYTES) {
        await reader.cancel("directory preview response too large");
        throw new Error("directory preview response too large");
      }
      chunks.push(chunk.value);
    }
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder("utf-8", { fatal: true }).decode(body);
}

type DirectoryPublicPage = { readonly published: boolean; readonly thumbnailUrl: string | null };
async function directoryPublicPage(origin: string): Promise<DirectoryPublicPage> {
  const allowedImageOrigins = DIRECTORY_OG_SOURCES.get(origin);
  if (!allowedImageOrigins) return { published: false, thumbnailUrl: null };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DIRECTORY_OG_TIMEOUT_MILLISECONDS);
  try {
    const response = await fetch(`${origin}/`, {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
      headers: { Accept: "text/html" }
    });
    const image = safeDirectoryImage(ogImageFromHtml(await readBoundedHtml(response)));
    return { published: true, thumbnailUrl: image && allowedImageOrigins.has(image.origin) ? image.href : null };
  } catch { return { published: false, thumbnailUrl: null }; }
  finally { clearTimeout(timeout); }
}

type DirectoryMembers = Map<string, { readonly status: "ready"; readonly data: { readonly displayName: string; readonly role: Role }[] }>;

/** 認可済みの最大100 Projectに属する参加者だけを1 queryで読む。subject・emailは選択も返却もしない。 */
async function directoryMembers(env: Env, subject: string): Promise<DirectoryMembers | null> {
  try {
    const result = await env.DB.prepare(`
      WITH visible_projects AS (
        SELECT p.id, p.name
          FROM project_members AS actor
          JOIN projects AS p ON p.id = actor.project_id
          JOIN sites AS s ON s.project_id = p.id
         WHERE actor.access_subject = ?1 AND p.archived_at IS NULL
         ORDER BY p.name COLLATE NOCASE, p.id
         LIMIT ${MAX_DIRECTORY_PROJECTS}
      )
      SELECT members.project_id, members.display_name, members.role
        FROM visible_projects
        JOIN project_members AS members ON members.project_id = visible_projects.id
       ORDER BY visible_projects.name COLLATE NOCASE, visible_projects.id,
                CASE members.role WHEN 'owner' THEN 0 ELSE 1 END,
                members.display_name COLLATE NOCASE, members.access_subject
       LIMIT ${MAX_DIRECTORY_MEMBER_ROWS}
    `).bind(subject).all<DirectoryMemberRow>();
    if (!result.success) throw new Error("directory members query failed");
    const members: DirectoryMembers = new Map();
    for (const row of result.results ?? []) {
      if (!validIdentifier(row.project_id) || !validName(row.display_name) || !validRole(row.role)) throw new Error("invalid stored directory member");
      const current = members.get(row.project_id);
      if (current === undefined) members.set(row.project_id, { status: "ready", data: [{ displayName: row.display_name, role: row.role }] });
      else {
        if (current.data.length >= MAX_PROJECT_MEMBERS) throw new Error("too many stored directory members");
        current.data.push({ displayName: row.display_name, role: row.role });
      }
    }
    return members;
  } catch (error) {
    console.warn("NIHO Studio directory members unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

async function directory(env: Env, identity: AccessIdentity, studioOrigin: string): Promise<Response> {
  const result = await env.DB.prepare(`
    SELECT p.id AS project_id, p.name AS project_name,
           s.id AS site_id, s.name AS site_name, s.public_origin,
           m.display_name
      FROM project_members AS m
      JOIN projects AS p ON p.id = m.project_id
      JOIN sites AS s ON s.project_id = p.id
     WHERE m.access_subject = ?1 AND p.archived_at IS NULL
     ORDER BY p.name COLLATE NOCASE, p.id
     LIMIT ${MAX_DIRECTORY_PROJECTS}
  `).bind(identity.subject).all<ProjectRow>();
  if (!result.success) throw new Error("directory query failed");
  const rows = result.results ?? [];
  const managedOrigin = publicSitesOrigin(env.PUBLIC_SITES_ORIGIN);
  const managed = managedOrigin ? await managedProjectRegistrations(env.DB, identity.subject) : undefined;
  const projects = rows.map((row) => ({ row, registration: managed?.get(`${row.project_id}\u0000${row.site_id}`) }));
  const publicPages = new Map<string, Promise<DirectoryPublicPage>>();
  for (const row of rows) {
    if (row.public_origin !== null && DIRECTORY_OG_SOURCES.has(row.public_origin) && !publicPages.has(row.public_origin)) {
      publicPages.set(row.public_origin, directoryPublicPage(row.public_origin));
    }
  }
  const [pages, managedThumbnails, members] = await Promise.all([
    Promise.all([...publicPages].map(async ([origin, page]) => [origin, await page] as const)),
    managedOrigin ? managedDirectoryThumbnails(env.CMS_OBJECTS, projects.flatMap(({ registration }) => registration ? [registration] : []),
      managedOrigin, [studioOrigin, env.STUDIO_ORIGIN, env.LIVE_PREVIEW_ORIGIN].filter((origin) => origin !== undefined)) : new Map<string, string | null>(),
    directoryMembers(env, identity.subject)
  ]);
  const resolvedPublicPages = new Map(pages);
  const entries = projects.map(({ row, registration }) => {
    const project = projectFromRow(row, identity.subject, registration ? managedOrigin ?? undefined : undefined, registration?.public_domain ?? null);
    const publicPage = row.public_origin === null ? null : resolvedPublicPages.get(row.public_origin) ?? null;
    const thumbnailUrl = (registration ? managedThumbnails.get(registration.site_id) : publicPage?.thumbnailUrl) ?? null;
    const managedPublished = registration?.published_path && managedOrigin
      ? managedPageUrl(managedOrigin, registration.slug, registration.published_path, registration.public_domain, registration.public_path_prefix ?? "") : null;
    return {
      project,
      summary: {
        projectId: project.id,
        siteId: project.site.id,
        publicationStatus: registration ? registration.published_page_count > 0 ? "published" : "unpublished" : publicPage?.published ? "published" : "unknown",
        publishedUrl: managedPublished ?? (publicPage?.published ? row.public_origin : null),
        thumbnail: thumbnailUrl === null ? null : { url: thumbnailUrl, alt: `${project.site.name}のプレビュー` },
        updatedAt: registration?.updated_at == null ? null : new Date(registration.updated_at * 1000).toISOString(),
        lastAccessedAt: null,
        members: members?.get(project.id) ?? { status: "unavailable" }
      }
    };
  });
  return json({ status: "ready", entries });
}

async function dashboard(env: Env, identity: AccessIdentity, projectId: string, siteId: string): Promise<Response> {
  const row = await env.DB.prepare(`
    SELECT p.id AS project_id, p.name AS project_name,
           s.id AS site_id, s.name AS site_name, s.public_origin,
           m.display_name
      FROM project_members AS m
      JOIN projects AS p ON p.id = m.project_id
      JOIN sites AS s ON s.project_id = p.id
     WHERE m.access_subject = ?1 AND p.id = ?2 AND s.id = ?3
     LIMIT 1
  `).bind(identity.subject, projectId, siteId).first<ProjectRow>();
  if (row === null) return json({ status: "forbidden", projectId, siteId });
  const managedOrigin = publicSitesOrigin(env.PUBLIC_SITES_ORIGIN);
  const registration = managedOrigin ? await managedRegistration(env.DB, projectId, siteId) : null;
  const project = projectFromRow(row, identity.subject, registration ? managedOrigin ?? undefined : undefined, registration?.public_domain ?? null);
  // 公開情報は鎌倉だけサイト側から読む。ほかのサイトは値を合成しない（unavailable のまま）。
  // 解析はサイト分析に接続したサイトだけ GA4 の28日の要約を返す（未接続は disconnected、失敗は unavailable）。
  const [overview, members, analytics] = await Promise.all([
    registration && managedOrigin
      ? managedDashboardOverview(env.DB, { subject: identity.subject, email: identity.email, cli: false }, projectId, siteId, managedOrigin)
          .then((data): DashboardOverview => data ? { status: "ready", data: data as DashboardOverviewData } : { status: "unavailable" })
      : projectId === KAMAKURA_EDITOR_PROJECT_ID && siteId === KAMAKURA_EDITOR_SITE_ID
      ? kamakuraOverview(env, identity, project.site.domains)
      : Promise.resolve<DashboardOverview>({ status: "unavailable" }),
    dashboardMembers(env, projectId),
    dashboardAnalyticsSummary(env, identity, projectId, siteId)
  ]);
  return json({
    status: "ready",
    projectId,
    siteId,
    fetchedAt: new Date().toISOString(),
    overview,
    analytics,
    members
  });
}

type DashboardMembers = { readonly status: "unavailable" } | { readonly status: "ready"; readonly data: readonly { readonly displayName: string; readonly role: Role }[] };

/**
 * Dashboard のメンバー表示（#66）: 参加者全員の表示名と役割。参加していることは dashboard() が先に確かめているので、
 * owner でも editor でも読める。Access subject・メール・作成日時は出さない（招待・権限変更は membership API のまま owner だけ）。
 * 読めないときは members だけ unavailable にして Dashboard 全体は返す。
 */
async function dashboardMembers(env: Env, projectId: string): Promise<DashboardMembers> {
  try {
    const result = await env.DB.prepare(`
      SELECT m.display_name, m.role
        FROM project_members AS m
       WHERE m.project_id = ?1
       ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.display_name COLLATE NOCASE, m.access_subject
       LIMIT ?2
    `).bind(projectId, MAX_PROJECT_MEMBERS).all<Pick<MemberRow, "display_name" | "role">>();
    if (!result.success) throw new Error("members query failed");
    const data = (result.results ?? []).map((member) => {
      if (!validName(member.display_name) || !validRole(member.role)) throw new Error("invalid stored member");
      return { displayName: member.display_name, role: member.role };
    });
    return { status: "ready", data };
  } catch (error) {
    console.warn("NIHO Studio dashboard members unavailable", error instanceof Error ? error.name : "UnknownError");
    return { status: "unavailable" };
  }
}

type DashboardOverviewData = {
  readonly publicationStatus: "published" | "unpublished" | "unknown";
  readonly publishedUrl: string | null;
  readonly lastPublishedAt: string | null;
  readonly publishedPageCount: number | null;
  readonly assetBytes: number | null;
  readonly recentChanges: readonly { readonly id: string; readonly label: string; readonly changedAt: string }[];
};
type DashboardOverview = { readonly status: "unavailable" } | { readonly status: "ready"; readonly data: DashboardOverviewData };

class KamakuraOverviewContractError extends Error {}

function overviewContract(condition: boolean): asserts condition {
  if (!condition) throw new KamakuraOverviewContractError("invalid Kamakura overview");
}

/** ISO 8601（timezone 付き・暦として正しい）だけを受け、UTC の toISOString に揃える。 */
function overviewTimestamp(value: unknown): string {
  overviewContract(typeof value === "string" && value.length <= 40);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/u.exec(value);
  overviewContract(match !== null);
  const [, year, month, day, hour, minute, second, offsetHour, offsetMinute] = match.map(Number);
  const leap = year! % 4 === 0 && (year! % 100 !== 0 || year! % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month! - 1] ?? 0;
  overviewContract(day! >= 1 && day! <= days && hour! <= 23 && minute! <= 59 && second! <= 59 && (match[7] === undefined || (offsetHour! <= 23 && offsetMinute! <= 59)));
  const time = Date.parse(value);
  overviewContract(Number.isFinite(time));
  return new Date(time).toISOString();
}

function overviewCount(value: unknown): number | null {
  if (value === null) return null;
  overviewContract(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return value;
}

/**
 * kamakura-site の公開情報を検査し、ProjectOverview の既知の key だけで組み立て直す（上流の未知の key は捨てる）。
 * 形の誤りは KamakuraOverviewContractError。公開 URL がこのサイトの D1 の公開 origin と違う（切替の直後など）ときは URL だけ出さない。
 */
function kamakuraOverviewData(value: unknown, domains: readonly string[]): DashboardOverviewData {
  overviewContract(isRecord(value));
  const status = value.publicationStatus;
  overviewContract(status === "published" || status === "unpublished" || status === "unknown");
  const rawUrl = value.publishedUrl;
  let publishedUrl: string | null = null;
  if (rawUrl !== null) {
    overviewContract(status === "published" && typeof rawUrl === "string" && rawUrl.length <= 2048);
    let url: URL;
    try { url = new URL(rawUrl); } catch { throw new KamakuraOverviewContractError("invalid Kamakura overview URL"); }
    const origin = url.origin;
    overviewContract(url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/" && (rawUrl === origin || rawUrl === `${origin}/`));
    publishedUrl = domains.find((domain) => domain === origin) ?? null;
  }
  const changes = value.recentChanges;
  overviewContract(Array.isArray(changes) && changes.length <= 20);
  const recentChanges = changes.map((change: unknown) => {
    overviewContract(isRecord(change));
    const { id, label } = change;
    overviewContract(typeof id === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u.test(id));
    overviewContract(typeof label === "string" && label.trim().length > 0 && label.length <= 240 && !/\p{Cc}/u.test(label));
    return { id, label, changedAt: overviewTimestamp(change.changedAt) };
  });
  overviewContract(new Set(recentChanges.map((change) => change.id)).size === recentChanges.length);
  return {
    publicationStatus: status,
    publishedUrl,
    lastPublishedAt: value.lastPublishedAt === null ? null : overviewTimestamp(value.lastPublishedAt),
    publishedPageCount: overviewCount(value.publishedPageCount),
    assetBytes: overviewCount(value.assetBytes),
    recentChanges
  };
}

/**
 * 鎌倉の公開情報を署名つき GET で読む（editor・CMS と同じ署名・redirect 拒否・JSON 上限）。
 * 上流の失敗・形の誤り・timeout はすべて unavailable にして Dashboard 全体は 200 のまま返す。ログは support ID・操作・分類・status だけ。
 */
async function kamakuraOverview(env: Env, identity: AccessIdentity, domains: readonly string[]): Promise<DashboardOverview> {
  const supportId = crypto.randomUUID();
  const operation: KamakuraBridgeOperation = "site_overview";
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(kamakuraBridgeFailure(supportId, operation, "service_binding_timeout")); }, KAMAKURA_OVERVIEW_TIMEOUT_MILLISECONDS);
  });
  const read = async (): Promise<DashboardOverviewData> => {
    const headers = await kamakuraSignedHeaders(env, identity, "GET", KAMAKURA_OVERVIEW_UPSTREAM_PATH, new Uint8Array(), supportId, operation);
    const upstream = new Request(`${KAMAKURA_EDITOR_UPSTREAM_ORIGIN}${KAMAKURA_OVERVIEW_UPSTREAM_PATH}`, { method: "GET", cache: "no-store", redirect: "manual", signal: controller.signal, headers });
    let response: Response;
    try { response = await env.KAMAKURA_SITE.fetch(upstream); }
    catch { throw kamakuraBridgeFailure(supportId, operation, controller.signal.aborted ? "service_binding_timeout" : "service_binding_failed"); }
    const status = response.status;
    if (status !== 200) {
      try { await response.body?.cancel(); } catch { /* 本文は使わない */ }
      if (status >= 300 && status < 400) throw kamakuraBridgeFailure(supportId, operation, "upstream_redirect_rejected", status);
      if (status === 401 || status === 403) throw kamakuraBridgeFailure(supportId, operation, "upstream_auth_rejected", status);
      if (status === 404) throw kamakuraBridgeFailure(supportId, operation, "overview_endpoint_missing", status);
      if (status === 429) throw kamakuraBridgeFailure(supportId, operation, "upstream_rate_limited", status);
      if (status >= 500) throw kamakuraBridgeFailure(supportId, operation, "upstream_server_error", status);
      throw kamakuraBridgeFailure(supportId, operation, status >= 400 ? "upstream_unexpected_4xx" : "upstream_contract_invalid", status);
    }
    let value: unknown;
    try { value = await readBoundedResponse(response, KAMAKURA_OVERVIEW_MAX_RESPONSE_BYTES); }
    catch { throw kamakuraBridgeFailure(supportId, operation, controller.signal.aborted ? "service_binding_timeout" : "upstream_invalid_response", status); }
    try { return kamakuraOverviewData(value, domains); }
    catch (error) { throw kamakuraBridgeFailure(supportId, operation, error instanceof KamakuraOverviewContractError ? "upstream_contract_invalid" : "bridge_processing_failed", status); }
  };
  try {
    return { status: "ready", data: await Promise.race([read(), expired]) };
  } catch (error) {
    logKamakuraBridgeFailure(error instanceof KamakuraBridgeFailureError ? error : kamakuraBridgeFailure(supportId, operation, "bridge_processing_failed"));
    return { status: "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}

function ownerContextStatement(env: Env, identity: AccessIdentity, projectId: string, siteId: string): D1Statement {
  return env.DB.prepare(`
    SELECT p.name AS project_name, s.name AS site_name
      FROM project_members AS actor
      JOIN projects AS p ON p.id = actor.project_id
      JOIN sites AS s ON s.project_id = p.id
     WHERE actor.access_subject = ?1 AND actor.role = 'owner'
       AND p.id = ?2 AND s.id = ?3
     LIMIT 1
  `).bind(identity.subject, projectId, siteId);
}

function firstRow<T>(result: D1Result<unknown> | undefined): T | undefined {
  return result?.results?.[0] as T | undefined;
}

function changed(result: D1Result<unknown> | undefined): boolean {
  return result?.success === true && result.meta?.changes === 1;
}

function unixTimestamp(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("invalid stored timestamp");
  return new Date(value * 1000).toISOString();
}

async function membershipAdministration(env: Env, identity: AccessIdentity, projectId: string, siteId: string): Promise<Response> {
  const results = await env.DB.batch<unknown>([
    ownerContextStatement(env, identity, projectId, siteId),
    env.DB.prepare(`
      SELECT m.access_subject, m.email, m.role, m.display_name, m.created_at
        FROM project_members AS m
       WHERE m.project_id = ?2
         AND EXISTS (
           SELECT 1 FROM project_members AS actor
           JOIN sites AS s ON s.project_id = actor.project_id
            WHERE actor.access_subject = ?1 AND actor.role = 'owner'
              AND actor.project_id = ?2 AND s.id = ?3
         )
       ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.display_name COLLATE NOCASE, m.access_subject
       LIMIT 500
    `).bind(identity.subject, projectId, siteId),
    env.DB.prepare(`
      SELECT i.id, i.email, i.role, i.created_at, i.expires_at,
             CASE
               WHEN i.used_at IS NOT NULL THEN 'accepted'
               WHEN i.revoked_at IS NOT NULL THEN 'revoked'
               WHEN i.expires_at <= unixepoch() THEN 'expired'
               ELSE 'pending'
             END AS status
        FROM project_invitations AS i
       WHERE i.project_id = ?2
         AND EXISTS (
           SELECT 1 FROM project_members AS actor
           JOIN sites AS s ON s.project_id = actor.project_id
            WHERE actor.access_subject = ?1 AND actor.role = 'owner'
              AND actor.project_id = ?2 AND s.id = ?3
         )
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT 100
    `).bind(identity.subject, projectId, siteId)
  ]);
  const context = firstRow<AdminContextRow>(results[0]);
  if (!context) return json({ error: "forbidden" }, 403);
  if (!validName(context.project_name) || !validName(context.site_name)) throw new Error("invalid stored project");
  const members = ((results[1]?.results ?? []) as readonly MemberRow[]).map((member) => ({
    subject: member.access_subject,
    email: member.email,
    role: member.role,
    displayName: member.display_name,
    createdAt: member.created_at,
    isCurrent: identity.kind === "human" && member.access_subject === identity.subject
  }));
  const invitations = ((results[2]?.results ?? []) as readonly InvitationRow[]).map((invitation) => ({
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    createdAt: unixTimestamp(invitation.created_at),
    expiresAt: unixTimestamp(invitation.expires_at),
    status: invitation.status
  }));
  return json({ status: "ready", projectName: context.project_name, siteName: context.site_name, members, invitations });
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

async function tokenHash(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function auditActionForInvite(prefix: "invitation.created" | "invitation.accepted", role: Role): string {
  return `${prefix}.${role}`;
}

const STUDIO_INVITATION_FROM = "no-reply@studio-mail.niho.life";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
}

function invitationOrigin(request: Request, env: Env): string {
  if (!env.STUDIO_ORIGIN) return new URL(request.url).origin;
  const configured = new URL(env.STUDIO_ORIGIN);
  if (configured.protocol !== "https:" || configured.origin !== env.STUDIO_ORIGIN || configured.username || configured.password) {
    throw new Error("invalid Studio origin");
  }
  return configured.origin;
}

async function sendInvitationEmail(env: Env, email: string, projectName: string, siteName: string, role: Role, expiresInDays: number, invitationUrl: string): Promise<"sent" | "not_configured" | "failed"> {
  if (!env.EMAIL) return "not_configured";
  const roleLabel = role === "owner" ? "オーナー" : "編集者";
  const subject = `【NIHO Web Studio】${projectName} への招待`;
  const text = [
    `${projectName} / ${siteName} に${roleLabel}として招待されました。`,
    "招待先のメールアドレスで Studio にログインし、招待内容を確認してから承諾してください。",
    "Cloudflare Access の画面が表示されたら、招待先のメールアドレス宛に届く One-time PIN を使ってログインしてください。",
    `招待を確認する: ${invitationUrl}`,
    `この招待は作成から${expiresInDays}日間有効です。`,
    "この招待に心当たりがない場合は、このメールを無視してください。"
  ].join("\n\n");
  const safeProjectName = escapeHtml(projectName);
  const safeSiteName = escapeHtml(siteName);
  const safeUrl = escapeHtml(invitationUrl);
  const html = `<p>${safeProjectName} / ${safeSiteName} に${roleLabel}として招待されました。</p><p>招待先のメールアドレスで Studio にログインし、招待内容を確認してから承諾してください。Cloudflare Access の画面が表示されたら、招待先のメールアドレス宛に届く One-time PIN を使ってログインしてください。</p><p><a href="${safeUrl}">招待を確認する</a></p><p>この招待は作成から${expiresInDays}日間有効です。</p><p>この招待に心当たりがない場合は、このメールを無視してください。</p>`;
  try {
    await env.EMAIL.send({ to: email, from: STUDIO_INVITATION_FROM, subject, html, text });
    return "sent";
  } catch {
    // Provider details, invitation token, and recipient address must not enter Worker logs.
    return "failed";
  }
}

async function createInvitation(request: Request, env: Env, identity: AccessIdentity, projectId: string, siteId: string, body: Record<string, unknown>): Promise<Response> {
  exactKeys(body, ["email", "role", "expiresInDays"]);
  const email = normalizeEmail(body.email, InvalidInputError);
  if (!validRole(body.role)) throw new InvalidInputError("invalid role");
  if (body.expiresInDays !== INVITATION_EXPIRY_DAYS) throw new InvalidInputError("invalid expiry");
  const role = body.role;
  if (role === "owner" && !studioOperators(env).includes(email)) return json({ error: "owner_requires_operator" }, 422);
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + INVITATION_EXPIRY_DAYS * 86_400;
  const token = randomToken();
  const hash = await tokenHash(token);
  const invitationId = crypto.randomUUID();
  const invitationUrl = new URL(`/projects/${encodeURIComponent(projectId)}/sites/${encodeURIComponent(siteId)}/invite`, invitationOrigin(request, env));
  invitationUrl.searchParams.set("token", token);
  const results = await env.DB.batch<unknown>([
    ownerContextStatement(env, identity, projectId, siteId),
    env.DB.prepare(`
      INSERT INTO project_invitations
        (id, project_id, email, role, token_hash, invited_by_subject, created_at, expires_at)
      SELECT ?4, ?2, ?5, ?6, ?7, ?11, ?8, ?9
       WHERE EXISTS (
         SELECT 1 FROM project_members AS actor
         JOIN sites AS s ON s.project_id = actor.project_id
          WHERE actor.access_subject = ?1 AND actor.role = 'owner'
            AND actor.project_id = ?2 AND s.id = ?3
       )
         AND (SELECT count(*) FROM project_invitations
               WHERE project_id = ?2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > unixepoch()) < ?10
         AND NOT EXISTS (
           SELECT 1 FROM project_members
            WHERE project_id = ?2 AND email = ?5
         )
         AND NOT EXISTS (
           SELECT 1 FROM project_invitations
            WHERE project_id = ?2 AND email = ?5
              AND used_at IS NULL AND revoked_at IS NULL AND expires_at > unixepoch()
         )
    `).bind(identity.subject, projectId, siteId, invitationId, email, role, hash, now, expiresAt, MAX_PENDING_INVITATIONS, identity.subject),
    env.DB.prepare(`
      INSERT INTO studio_audit_records (project_id, actor_subject, action, target)
      SELECT ?2, ?1, ?3, ?4 WHERE changes() = 1
    `).bind(identity.subject, projectId, auditActionForInvite("invitation.created", role), email)
  ]);
  const context = firstRow<AdminContextRow>(results[0]);
  if (!context) return json({ error: "forbidden" }, 403);
  if (!validName(context.project_name) || !validName(context.site_name)) throw new Error("invalid stored project");
  if (!changed(results[1])) return json({ error: "operation_rejected" }, 409);
  const deliveryStatus = await sendInvitationEmail(env, email, context.project_name, context.site_name, role, INVITATION_EXPIRY_DAYS, invitationUrl.href);
  return json({
    status: "created",
    invitation: { id: invitationId, email, role, expiresAt: unixTimestamp(expiresAt) },
    invitationUrl: invitationUrl.href,
    deliveryStatus
  }, 201);
}

async function invitationPreview(env: Env, identity: AccessIdentity, projectId: string, siteId: string, body: Record<string, unknown>): Promise<Response> {
  exactKeys(body, ["token"]);
  if (!validInvitationToken(body.token)) throw new InvalidInputError("invalid invitation token");
  const hash = await tokenHash(body.token);
  const row = await env.DB.prepare(`
    SELECT i.email, p.name AS project_name, s.name AS site_name, i.role, i.expires_at
      FROM project_invitations AS i
      JOIN projects AS p ON p.id = i.project_id
      JOIN sites AS s ON s.project_id = p.id
     WHERE i.token_hash = ?1 AND i.project_id = ?2 AND s.id = ?3
       AND EXISTS (SELECT 1 FROM project_members AS inviter WHERE inviter.project_id = i.project_id
         AND inviter.access_subject = i.invited_by_subject AND inviter.role = 'owner')
       AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > unixepoch()
     LIMIT 1
  `).bind(hash, projectId, siteId).first<InvitationPreviewRow>();
  if (!row) return json({ error: "invitation_unavailable" }, 404);
  if (row.email !== identity.email) return json({ error: "invitation_email_mismatch" }, 403);
  if (row.role === "owner" && !studioOperators(env).includes(identity.email)) return json({ error: "invitation_unavailable" }, 404);
  if (!validName(row.project_name) || !validName(row.site_name) || !validRole(row.role)) throw new Error("invalid stored invitation");
  return json({
    status: "ready",
    invitation: { projectName: row.project_name, siteName: row.site_name, role: row.role, expiresAt: unixTimestamp(row.expires_at) }
  });
}

async function acceptInvitation(env: Env, identity: AccessIdentity, projectId: string, siteId: string, body: Record<string, unknown>): Promise<Response> {
  exactKeys(body, ["token"]);
  if (!validInvitationToken(body.token)) throw new InvalidInputError("invalid invitation token");
  const hash = await tokenHash(body.token);
  const results = await env.DB.batch<unknown>([
    env.DB.prepare(`
      INSERT INTO project_members (project_id, access_subject, role, display_name, email)
      SELECT i.project_id, ?1, i.role, ?2, ?2
        FROM project_invitations AS i
        JOIN sites AS s ON s.project_id = i.project_id
       WHERE i.token_hash = ?3 AND i.email = ?2
         AND (i.role = 'editor' OR ?7 = 1)
         AND EXISTS (SELECT 1 FROM project_members AS inviter WHERE inviter.project_id = i.project_id
           AND inviter.access_subject = i.invited_by_subject AND inviter.role = 'owner')
         AND i.project_id = ?4 AND s.id = ?5
         AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > unixepoch()
         AND (SELECT count(*) FROM project_members WHERE project_id = i.project_id) < ?6
      ON CONFLICT DO NOTHING
    `).bind(identity.subject, identity.email, hash, projectId, siteId, MAX_PROJECT_MEMBERS, Number(studioOperators(env).includes(identity.email))),
    env.DB.prepare(`
      UPDATE project_invitations
         SET used_at = unixepoch(), accepted_subject = ?1
       WHERE token_hash = ?2 AND email = ?3 AND project_id = ?4
         AND used_at IS NULL AND revoked_at IS NULL AND expires_at > unixepoch()
         AND changes() = 1
    `).bind(identity.subject, hash, identity.email, projectId),
    env.DB.prepare(`
      INSERT INTO studio_audit_records (project_id, actor_subject, action, target)
      SELECT i.project_id, ?1,
             CASE i.role WHEN 'owner' THEN 'invitation.accepted.owner' ELSE 'invitation.accepted.editor' END,
             i.id
        FROM project_invitations AS i
       WHERE i.token_hash = ?2 AND i.accepted_subject = ?1 AND changes() = 1
    `).bind(identity.subject, hash)
  ]);
  if (!changed(results[0]) || !changed(results[1])) {
    const row = await env.DB.prepare(`
      SELECT i.email FROM project_invitations AS i
      JOIN sites AS s ON s.project_id = i.project_id
       WHERE i.token_hash = ?1 AND i.project_id = ?2 AND s.id = ?3
         AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > unixepoch()
       LIMIT 1
    `).bind(hash, projectId, siteId).first<{ readonly email: string }>();
    if (row && row.email !== identity.email) return json({ error: "invitation_email_mismatch" }, 403);
    return json({ error: "invitation_unavailable" }, 409);
  }
  return json({ status: "accepted" });
}

async function revokeInvitation(env: Env, identity: AccessIdentity, projectId: string, siteId: string, body: Record<string, unknown>): Promise<Response> {
  exactKeys(body, ["invitationId"]);
  if (!validInvitationId(body.invitationId)) throw new InvalidInputError("invalid invitation id");
  const results = await env.DB.batch<unknown>([
    ownerContextStatement(env, identity, projectId, siteId),
    env.DB.prepare(`
      UPDATE project_invitations
         SET revoked_at = unixepoch(), revoked_by_subject = ?5
       WHERE id = ?4 AND project_id = ?2
         AND used_at IS NULL AND revoked_at IS NULL AND expires_at > unixepoch()
         AND EXISTS (
           SELECT 1 FROM project_members AS actor
           JOIN sites AS s ON s.project_id = actor.project_id
            WHERE actor.access_subject = ?1 AND actor.role = 'owner'
              AND actor.project_id = ?2 AND s.id = ?3
         )
    `).bind(identity.subject, projectId, siteId, body.invitationId, identity.subject),
    env.DB.prepare(`
      INSERT INTO studio_audit_records (project_id, actor_subject, action, target)
      SELECT ?2, ?1, 'invitation.revoked', ?3 WHERE changes() = 1
    `).bind(identity.subject, projectId, body.invitationId)
  ]);
  if (!firstRow<AdminContextRow>(results[0])) return json({ error: "forbidden" }, 403);
  if (!changed(results[1])) return json({ error: "operation_rejected" }, 409);
  return json({ status: "revoked" });
}

async function changeMemberRole(env: Env, identity: AccessIdentity, projectId: string, siteId: string, body: Record<string, unknown>): Promise<Response> {
  exactKeys(body, ["subject", "role"]);
  if (!validSubject(body.subject) || !validRole(body.role)) throw new InvalidInputError("invalid member role input");
  if (body.subject === identity.subject) {
    if (!await ownerContextStatement(env, identity, projectId, siteId).first<AdminContextRow>()) return json({ error: "forbidden" }, 403);
    return json({ error: "self_mutation_rejected" }, 409);
  }
  const action = body.role === "owner" ? "member.promoted" : "member.demoted";
  let results: readonly D1Result<unknown>[];
  try {
    results = await env.DB.batch<unknown>([
      ownerContextStatement(env, identity, projectId, siteId),
      env.DB.prepare(`
        UPDATE project_members
           SET role = ?5
         WHERE project_id = ?2 AND access_subject = ?4 AND role <> ?5
           AND (?5 = 'editor' OR email IN (SELECT value FROM json_each(?6)))
           AND EXISTS (
             SELECT 1 FROM project_members AS actor
             JOIN sites AS s ON s.project_id = actor.project_id
              WHERE actor.access_subject = ?1 AND actor.role = 'owner'
                AND actor.project_id = ?2 AND s.id = ?3
           )
      `).bind(identity.subject, projectId, siteId, body.subject, body.role, JSON.stringify(studioOperators(env))),
      env.DB.prepare(`
        INSERT INTO studio_audit_records (project_id, actor_subject, action, target)
        SELECT ?2, ?1, ?3, ?4 WHERE changes() = 1
      `).bind(identity.subject, projectId, action, body.subject)
    ]);
  } catch (error) {
    if (error instanceof Error && error.message.includes("cannot demote the final owner")) return json({ error: "final_owner_required" }, 409);
    throw error;
  }
  if (!firstRow<AdminContextRow>(results[0])) return json({ error: "forbidden" }, 403);
  if (!changed(results[1])) return json({ error: "operation_rejected" }, 409);
  return json({ status: "changed" });
}

async function removeMember(env: Env, identity: AccessIdentity, projectId: string, siteId: string, body: Record<string, unknown>): Promise<Response> {
  exactKeys(body, ["subject"]);
  if (!validSubject(body.subject)) throw new InvalidInputError("invalid member input");
  if (body.subject === identity.subject) {
    if (!await ownerContextStatement(env, identity, projectId, siteId).first<AdminContextRow>()) return json({ error: "forbidden" }, 403);
    return json({ error: "self_mutation_rejected" }, 409);
  }
  let results: readonly D1Result<unknown>[];
  try {
    results = await env.DB.batch<unknown>([
      ownerContextStatement(env, identity, projectId, siteId),
      env.DB.prepare(`
        DELETE FROM project_members
         WHERE project_id = ?2 AND access_subject = ?4
           AND EXISTS (
             SELECT 1 FROM project_members AS actor
             JOIN sites AS s ON s.project_id = actor.project_id
              WHERE actor.access_subject = ?1 AND actor.role = 'owner'
                AND actor.project_id = ?2 AND s.id = ?3
           )
      `).bind(identity.subject, projectId, siteId, body.subject),
      env.DB.prepare(`
        INSERT INTO studio_audit_records (project_id, actor_subject, action, target)
        SELECT ?2, ?1, 'member.removed', ?3 WHERE changes() = 1
      `).bind(identity.subject, projectId, body.subject),
      // 直前の監査 INSERT の changes() を使うため、順序を変えず同じ batch で共有リンクを停止する。
      env.DB.prepare(`UPDATE managed_live_previews SET enabled = 0, version = version + 1, issued_at = NULL, issued_by = NULL
        WHERE site_id = ?1 AND enabled = 1 AND changes() = 1`).bind(siteId)
    ]);
  } catch (error) {
    if (error instanceof Error && error.message.includes("cannot remove the final owner")) return json({ error: "final_owner_required" }, 409);
    throw error;
  }
  if (!firstRow<AdminContextRow>(results[0])) return json({ error: "forbidden" }, 403);
  if (!changed(results[1])) return json({ error: "operation_rejected" }, 409);
  return json({ status: "removed" });
}

async function enforceMutationBoundary(request: Request, requireSameOrigin = true): Promise<Record<string, unknown>> {
  if (requireSameOrigin && request.headers.get("Origin") !== new URL(request.url).origin) throw new AuthenticationError("invalid request origin");
  if (requireSameOrigin && request.headers.get("Sec-Fetch-Site") !== "same-origin") throw new AuthenticationError("invalid request site");
  const mediaType = request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") throw new AuthenticationError("JSON required");
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null && (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > MAX_MUTATION_BODY_BYTES)) throw new AuthenticationError("request body too large");
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > MAX_MUTATION_BODY_BYTES) {
        await reader.cancel("request body too large");
        throw new AuthenticationError("request body too large");
      }
      chunks.push(chunk.value);
    }
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown; }
  catch { throw new AuthenticationError("invalid JSON"); }
  if (!isRecord(parsed)) throw new AuthenticationError("invalid JSON input");
  return parsed;
}

type KamakuraAssetOperation = "list" | "upload-intent" | "update" | "usages" | "resolve" | "state" | "delete" | "restore";
type EditorRoute = { readonly upstreamPath: string; readonly bodyLimit: number; readonly assetOperation?: KamakuraAssetOperation; readonly embedOperation?: "import" | "status"; readonly englishPublicationRetry?: true };

/** kamakura-site の worker/studio-assets.ts と同じ固定表。kamakura-upload だけが Studio からのアップロード先。 */
const KAMAKURA_ASSET_PROVIDERS = new Set(["kamakura-upload", "kamakura-admin-upload", "kamakura-studio", "kamakura-cms", "kamakura-approved-remote"]);
const KAMAKURA_ASSET_ID = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/u;
const KAMAKURA_UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const KAMAKURA_ASSET_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"]);
const MAX_KAMAKURA_ASSET_UPLOAD_BYTES = 50 * 1024 * 1024;

function assetText(value: unknown, maximum: number, allowEmpty = false): value is string {
  return typeof value === "string" && value.length <= maximum && (allowEmpty || !!value.trim()) && !/[\u0000-\u001f\u007f]/u.test(value);
}

function onlyAssetKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  const keys = new Set([...required, ...optional]);
  if (required.some((key) => !Object.hasOwn(value, key)) || Object.keys(value).some((key) => !keys.has(key))) throw new AuthenticationError("invalid asset request");
}

function exactAssetKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(value).sort(), keys = [...expected].sort();
  if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) throw new AuthenticationError("invalid asset request");
}

function kamakuraAssetReference(value: unknown, uploadOnly = false): Record<string, string> {
  if (!isRecord(value)) throw new AuthenticationError("invalid asset reference");
  exactAssetKeys(value, ["provider", "id"]);
  if (typeof value.provider !== "string" || !KAMAKURA_ASSET_PROVIDERS.has(value.provider) || (uploadOnly && value.provider !== "kamakura-upload") || typeof value.id !== "string" || !(value.provider === "kamakura-upload" ? KAMAKURA_UPLOAD_ID.test(value.id) : KAMAKURA_ASSET_ID.test(value.id))) throw new AuthenticationError("invalid asset reference");
  return { provider: value.provider, id: value.id };
}

function validateKamakuraAssetBody(body: Uint8Array, operation: KamakuraAssetOperation): Uint8Array {
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown; }
  catch { throw new AuthenticationError("invalid asset JSON"); }
  if (!isRecord(parsed) || parsed.siteId !== KAMAKURA_EDITOR_SITE_ID) throw new AuthenticationError("invalid asset site");
  if (operation === "list") {
    onlyAssetKeys(parsed, ["siteId", "search", "kind", "folderId", "limit"], ["cursor", "provider", "recent"]);
    if (!assetText(parsed.search, 200, true) || !["all", "image", "video", "pdf", "other"].includes(String(parsed.kind)) || parsed.folderId !== null || !Number.isSafeInteger(parsed.limit) || (parsed.limit as number) < 1 || (parsed.limit as number) > 60) throw new AuthenticationError("invalid asset list request");
    if (parsed.cursor !== undefined && !assetText(parsed.cursor, 500)) throw new AuthenticationError("invalid asset cursor");
    if (parsed.provider !== undefined && (typeof parsed.provider !== "string" || !KAMAKURA_ASSET_PROVIDERS.has(parsed.provider))) throw new AuthenticationError("invalid asset provider");
    if (parsed.recent !== undefined && typeof parsed.recent !== "boolean") throw new AuthenticationError("invalid asset recent flag");
  } else if (operation === "upload-intent") {
    exactAssetKeys(parsed, ["siteId", "folderId", "name", "mimeType", "bytes", "provider"]);
    if (parsed.folderId !== null || parsed.provider !== "kamakura-upload" || !assetText(parsed.name, 200) || typeof parsed.mimeType !== "string" || !KAMAKURA_ASSET_IMAGE_TYPES.has(parsed.mimeType) || !Number.isSafeInteger(parsed.bytes) || (parsed.bytes as number) < 1 || (parsed.bytes as number) > MAX_KAMAKURA_ASSET_UPLOAD_BYTES) throw new AuthenticationError("invalid asset upload request");
  } else if (operation === "update") {
    exactAssetKeys(parsed, ["siteId", "reference", "expectedVersion", "changes"]);
    const reference = kamakuraAssetReference(parsed.reference, true);
    if (!assetText(parsed.expectedVersion, 200) || !isRecord(parsed.changes)) throw new AuthenticationError("invalid asset update request");
    onlyAssetKeys(parsed.changes, [], ["name", "alt"]);
    if (Object.keys(parsed.changes).length === 0 || parsed.changes.name !== undefined && !assetText(parsed.changes.name, 200) || parsed.changes.alt !== undefined && !assetText(parsed.changes.alt, 1000, true)) throw new AuthenticationError("invalid asset metadata");
    // The Kamakura host accepts a flat reference on its signed update endpoint.
    return new TextEncoder().encode(JSON.stringify({
      siteId: parsed.siteId, ...reference, expectedVersion: parsed.expectedVersion, changes: parsed.changes
    }));
  } else if (operation === "state" || operation === "delete" || operation === "restore") {
    const mutation = operation !== "state";
    exactAssetKeys(parsed, mutation ? ["siteId", "reference", "expectedVersion"] : ["siteId", "reference"]);
    parsed.reference = kamakuraAssetReference(parsed.reference, true);
    if (mutation && !assetText(parsed.expectedVersion, 200)) throw new AuthenticationError("invalid asset version");
  } else if (operation === "usages") {
    exactAssetKeys(parsed, ["siteId", "reference"]);
    parsed.reference = kamakuraAssetReference(parsed.reference);
  } else {
    exactAssetKeys(parsed, ["siteId", "references"]);
    if (!Array.isArray(parsed.references) || parsed.references.length > 5000) throw new AuthenticationError("invalid asset references");
    parsed.references = parsed.references.map((reference) => kamakuraAssetReference(reference));
  }
  return new TextEncoder().encode(JSON.stringify(parsed));
}

function kamakuraEditorRoute(action: string, method: string): EditorRoute | "method_not_allowed" | null {
  const embed = /^\/editor\/embeds\/([a-z][a-z0-9-]{0,59})\/(import|status)$/u.exec(action);
  if (embed) {
    if (method !== "POST") return "method_not_allowed";
    if (!COMMON_PAGE_ID.test(embed[1]!)) return null;
    return { upstreamPath: `${KAMAKURA_EDITOR_UPSTREAM_PREFIX}/embeds/${embed[1]}/${embed[2]}`, bodyLimit: MAX_MUTATION_BODY_BYTES, embedOperation: embed[2] as "import" | "status" };
  }
  const asset = /^\/editor\/assets\/(list|upload-intent|update|usages|resolve|state|delete|restore)$/u.exec(action);
  if (asset) {
    if (method !== "POST") return "method_not_allowed";
    const operation = asset[1] as KamakuraAssetOperation;
    return { upstreamPath: `${KAMAKURA_EDITOR_UPSTREAM_PREFIX}/assets/${operation}`, bodyLimit: operation === "resolve" ? MAX_EDITOR_SAVE_BODY_BYTES : MAX_MUTATION_BODY_BYTES, assetOperation: operation };
  }
  if (action === "/editor/catalog") {
    if (method !== "GET") return "method_not_allowed";
    return { upstreamPath: `${KAMAKURA_EDITOR_UPSTREAM_PREFIX}/catalog`, bodyLimit: MAX_MUTATION_BODY_BYTES };
  }
  const pageId = /^\/editor\/([a-z][a-z0-9-]{0,59})\/english-publication-retry$/u.exec(action)?.[1];
  if (!pageId || !COMMON_PAGE_ID.test(pageId)) return null;
  if (method !== "POST") return "method_not_allowed";
  return { upstreamPath: `${KAMAKURA_EDITOR_UPSTREAM_PREFIX}/${pageId}/english-publication-retry`, bodyLimit: MAX_MUTATION_BODY_BYTES, englishPublicationRetry: true };
}

/** Studio のサイト機能への接続を、参加者（owner・editor）だけに返す。 */
async function siteAdminApi(env: Env, identity: AccessIdentity, projectId: string, siteId: string): Promise<Response> {
  if (!await editorMember(env, identity, projectId, siteId)) return json({ error: "forbidden" }, 403);
  const admin = siteAdmin(projectId, siteId);
  return admin ? json(admin) : json({ error: "not_connected" }, 404);
}

async function editorMember(env: Env, identity: AccessIdentity, projectId: string, siteId: string): Promise<boolean> {
  const row = await env.DB.prepare(`
    SELECT 1 AS allowed
      FROM project_members AS m
      JOIN sites AS s ON s.project_id = m.project_id
     WHERE m.access_subject = ?1 AND m.project_id = ?2 AND s.id = ?3
       AND m.role IN ('owner', 'editor')
     LIMIT 1
  `).bind(identity.subject, projectId, siteId).first<{ readonly allowed: number }>();
  return row?.allowed === 1;
}

/** そのサイトでの役割（owner / editor）。参加していなければ null。翻訳の BFF が上流へ渡す actor の role に使う。 */
async function editorRole(env: Env, identity: AccessIdentity, projectId: string, siteId: string): Promise<Role | null> {
  const row = await env.DB.prepare(`
    SELECT m.role AS role
      FROM project_members AS m
      JOIN sites AS s ON s.project_id = m.project_id
     WHERE m.access_subject = ?1 AND m.project_id = ?2 AND s.id = ?3
       AND m.role IN ('owner', 'editor')
     LIMIT 1
  `).bind(identity.subject, projectId, siteId).first<{ readonly role: unknown }>();
  const role = row?.role;
  return role === "owner" || role === "editor" ? role : null;
}

async function readBoundedBody(request: Request, maximumBytes: number, actor: BridgeActor): Promise<Uint8Array> {
  if (actor.kind === "human" && (request.headers.get("Origin") !== new URL(request.url).origin || request.headers.get("Sec-Fetch-Site") !== "same-origin")) {
    throw new AuthenticationError("invalid editor request origin");
  }
  if (request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") throw new AuthenticationError("editor JSON required");
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null && (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > maximumBytes)) throw new AuthenticationError("editor request body too large");
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maximumBytes) { await reader.cancel("editor request body too large"); throw new AuthenticationError("editor request body too large"); }
      chunks.push(chunk.value);
    }
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown;
    if (!isRecord(parsed)) throw new Error("object required");
  } catch { throw new AuthenticationError("invalid editor JSON"); }
  return body;
}

async function readBoundedResponse(response: Response, maximumBytes = MAX_EDITOR_RESPONSE_BYTES): Promise<unknown> {
  const contentType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") throw new BridgeUnavailableError("invalid bridge response media type");
  const declaredLength = response.headers.get("Content-Length");
  if (declaredLength !== null && (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > maximumBytes)) throw new BridgeUnavailableError("bridge response too large");
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maximumBytes) { await reader.cancel("bridge response too large"); throw new BridgeUnavailableError("bridge response too large"); }
      chunks.push(chunk.value);
    }
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown; }
  catch { throw new BridgeUnavailableError("invalid bridge JSON"); }
  // 素材の使用箇所（assets/usages）は配列で返る。それ以外の応答は object。
  if (!isRecord(parsed) && !Array.isArray(parsed)) throw new BridgeUnavailableError("invalid bridge response");
  return parsed;
}

function kamakuraBridgeOperation(route: EditorRoute): KamakuraBridgeOperation {
  if (route.embedOperation === "import") return "embed_import";
  if (route.embedOperation === "status") return "embed_status";
  if (route.assetOperation === "list") return "asset_list";
  if (route.assetOperation === "upload-intent") return "asset_upload_intent";
  if (route.assetOperation === "update") return "asset_update";
  if (route.assetOperation === "state") return "asset_state";
  if (route.assetOperation === "delete") return "asset_delete";
  if (route.assetOperation === "restore") return "asset_restore";
  if (route.assetOperation === "usages") return "asset_usages";
  if (route.assetOperation === "resolve") return "asset_resolve";
  if (route.upstreamPath === `${KAMAKURA_EDITOR_UPSTREAM_PREFIX}/catalog`) return "catalog";
  return "english_publication_retry";
}

/** 秘密・署名・subject・本文は出さず、契約拒否時は理由コードと短い fingerprint だけを記録する。 */
function logKamakuraBridgeFailure(error: KamakuraBridgeFailureError): void {
  console.warn("NIHO Studio Kamakura bridge failure", {
    supportId: error.supportId,
    operation: error.operation,
    category: error.category,
    ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }),
    ...(error.contractDiagnostic === undefined ? {} : { contractDiagnostic: error.contractDiagnostic })
  });
}

function kamakuraBridgeErrorResponse(error: KamakuraBridgeFailureError): Response {
  logKamakuraBridgeFailure(error);
  return json({ error: error.code, supportId: error.supportId }, error.httpStatus);
}

function kamakuraBridgeFailure(
  supportId: string,
  operation: KamakuraBridgeOperation,
  category: KamakuraBridgeFailureCategory,
  upstreamStatus?: number,
  contractDiagnostic?: KamakuraEditingApiDiscoveryDiagnostic
): KamakuraBridgeFailureError {
  return new KamakuraBridgeFailureError(supportId, operation, category, upstreamStatus, contractDiagnostic);
}

/**
 * kamakura-site の service binding へ渡す署名つきの header。editor（web-content・素材）と CMS の BFF で共有する。
 * message は `v1\n${timestamp}\n${method}\n${path}\n${sha256hex(body)}\n${project}\n${subject}`。GET の body は空 byte 列。
 */
async function kamakuraSignedHeaders(
  env: Env,
  identity: BridgeActor,
  method: string,
  upstreamPath: string,
  body: Uint8Array,
  supportId: string,
  operation: KamakuraBridgeOperation
): Promise<Record<string, string>> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const bodyHash = hexadecimal(await crypto.subtle.digest("SHA-256", body.slice().buffer));
  const message = `v1\n${timestamp}\n${method}\n${upstreamPath}\n${bodyHash}\n${KAMAKURA_EDITOR_PROJECT_ID}\n${identity.subject}`;
  let secret: Uint8Array;
  try { secret = bridgeSecret(env.KAMAKURA_STUDIO_BRIDGE_SECRET); }
  catch { throw kamakuraBridgeFailure(supportId, operation, "bridge_secret_missing_or_invalid"); }
  let signature: string;
  try {
    const key = await importHmacSigningKey(secret);
    signature = hexadecimal(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  } catch { throw kamakuraBridgeFailure(supportId, operation, "bridge_signing_failed"); }
  return {
    Accept: "application/json",
    "Cache-Control": "no-store",
    ...(method === "GET" ? {} : { "Content-Type": "application/json" }),
    "X-NIHO-Studio-Project": KAMAKURA_EDITOR_PROJECT_ID,
    "X-NIHO-Studio-Subject": identity.subject,
    "X-NIHO-Studio-Request-ID": supportId,
    "X-NIHO-Studio-Timestamp": timestamp,
    "X-NIHO-Studio-Signature": `v1=${signature}`
  };
}

function kamakuraCliPreviewOrigin(env: Env, identity: BridgeActor): string | undefined {
  const origin = identity.kind === "cli" ? env.KAMAKURA_CLI_PREVIEW_ORIGIN : undefined;
  if (origin !== undefined) {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin || isKamakuraEditorDomain(origin)) throw new Error("invalid CLI preview origin");
  }
  return origin;
}

function studioPreviewUploadOrigin(env: Env): string | undefined {
  const origin = env.STUDIO_PREVIEW_UPLOAD_ORIGIN;
  if (origin === undefined) return undefined;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password || url.search || url.hash || isKamakuraEditorDomain(origin)) return undefined;
    return origin;
  } catch { return undefined; }
}

function kamakuraUploadOrigin(env: Env, identity: BridgeActor, cliPreviewOrigin: string | undefined): string | undefined {
  return studioPreviewUploadOrigin(env) ?? (identity.kind === "cli" ? cliPreviewOrigin : undefined);
}

const EDITING_DISCOVERY_SCOPES: readonly EditingCapability[] = [
  "pages.read", "pages.edit", "pages.publish", "site.settings.read", "site.settings.write", "cms.read", "cms.edit", "cms.publish",
  "assets.read", "assets.edit", "assets.upload", "assets.delete"
];
const LOCALIZATION_EDITOR_SCOPES = ["localization.read", "localization.edit", "localization.review", "localization.translate"] as const;
const LOCALIZATION_OWNER_SCOPES = [...LOCALIZATION_EDITOR_SCOPES, "localization.manage", "localization.publish", "localization.rollback"] as const;
const LOCALIZATION_LONG_OPERATIONS = new Set([
  "localization.overview", "localization.items.translate", "localization.catalog.advance", "localization.preview",
  "localization.release.read", "localization.release.prepare", "localization.release.apply"
]);
const EDITING_DISCOVERY_PATH = "/sites/kamakura/capabilities";
const EDITING_LOCALIZATION_ROUTE = /^\/sites\/kamakura\/operations\/(localization\.[a-z.]+)$/u;

function kamakuraEditingCapability(method: string, pathname: string, search: string): EditingCapability | null {
  if (pathname === EDITING_DISCOVERY_PATH) return method === "GET" && (!search || search === "?features=site.styles") ? "pages.read" : null;
  if (pathname === "/sites/kamakura/operations/pages.catalog") return method === "GET" && !search ? "pages.read" : null;
  if (/^\/sites\/kamakura\/operations\/pages\.change-(?:prepare|apply)$/u.test(pathname)) {
    if (search) return null;
    if (method !== "POST") throw new AuthenticationError("editing API method mismatch");
    return "pages.publish";
  }
  const setting = /^\/sites\/kamakura\/operations\/(site\.breakpoints\.(?:read|save))$/u.exec(pathname);
  if (setting) {
    if (search) return null;
    const operation = setting[1]!;
    const expectedMethod = operation === "site.breakpoints.read" ? "GET" : "PUT";
    if (method !== expectedMethod) throw new AuthenticationError("editing API method mismatch");
    return operation === "site.breakpoints.read" ? "site.settings.read" : "site.settings.write";
  }
  const siteStyles = /^\/sites\/kamakura\/operations\/(site\.styles\.(?:read|edit|publish))$/u.exec(pathname);
  if (siteStyles) {
    if (search) return null;
    const operation = siteStyles[1]!;
    const expectedMethod = operation === "site.styles.read" ? "GET" : operation === "site.styles.edit" ? "PUT" : "POST";
    if (method !== expectedMethod) throw new AuthenticationError("editing API method mismatch");
    return operation === "site.styles.read" ? "site.settings.read" : operation === "site.styles.edit" ? "site.settings.write" : "pages.publish";
  }
  const assets = /^\/sites\/kamakura\/operations\/(assets\.(?:list|usages|resolve|update|upload-intent|delete|restore))(?:\/([A-Za-z][A-Za-z0-9_-]{0,79})\/([A-Za-z0-9][A-Za-z0-9._~-]{0,127}))?$/u.exec(pathname);
  if (assets) {
    const operation = assets[1]!;
    const hasReference = assets[2] !== undefined && assets[3] !== undefined;
    if (operation === "assets.list") {
      if (hasReference || method !== "GET") throw new AuthenticationError("editing API method or path mismatch");
      return "assets.read";
    }
    if (operation === "assets.usages" || operation === "assets.update" || operation === "assets.delete" || operation === "assets.restore") {
      if (!hasReference || operation === "assets.usages" && method !== "GET" || operation === "assets.update" && method !== "PUT"
        || (operation === "assets.delete" || operation === "assets.restore") && method !== "POST") throw new AuthenticationError("editing API method or path mismatch");
      return operation === "assets.usages" ? "assets.read" : operation === "assets.update" ? "assets.edit" : "assets.delete";
    }
    if (hasReference || search || method !== "POST") throw new AuthenticationError("editing API method or path mismatch");
    return operation === "assets.resolve" ? "assets.read" : "assets.upload";
  }
  const cms = /^\/sites\/kamakura\/operations\/(cms\.(?:schema|list|read|create|save|publish-plan|publish|operation-status))(?:\/([A-Za-z0-9_][A-Za-z0-9._~-]{0,127}))?(?:\/([A-Za-z0-9_][A-Za-z0-9._~-]{0,127}))?$/u.exec(pathname);
  if (cms) {
    if (search) return null;
    const operation = cms[1]!;
    const expectedMethod = operation === "cms.schema" || operation === "cms.list" || operation === "cms.read" || operation === "cms.operation-status"
      ? "GET" : operation === "cms.save" ? "PUT" : "POST";
    if (method !== expectedMethod) throw new AuthenticationError("editing API method mismatch");
    const ids = operation === "cms.schema" ? cms[2] === undefined && cms[3] === undefined
      : operation === "cms.list" || operation === "cms.create" ? cms[2] !== undefined && cms[3] === undefined
        : operation === "cms.operation-status" ? cms[2] !== undefined && cms[3] === undefined && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(cms[2])
          : cms[2] !== undefined && cms[3] !== undefined;
    if (!ids) return null;
    return operation === "cms.schema" || operation === "cms.list" || operation === "cms.read" || operation === "cms.operation-status"
      ? "cms.read" : operation === "cms.publish-plan" || operation === "cms.publish" ? "cms.publish" : "cms.edit";
  }
  const releaseSet = /^\/sites\/kamakura\/operations\/(pages\.release-set-plan|pages\.release-set|pages\.release-set-status)(?:\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}))?$/iu.exec(pathname);
  if (releaseSet) {
    if (search) return null;
    const operation = releaseSet[1]!, operationId = releaseSet[2];
    if (operation === "pages.release-set-status") {
      if (!operationId || method !== "GET") throw new AuthenticationError("editing API method or path mismatch");
      return "pages.read";
    }
    if (operationId || method !== "POST") throw new AuthenticationError("editing API method or path mismatch");
    return "pages.publish";
  }
  const match = /^\/sites\/kamakura\/operations\/(pages\.(?:read|save|apply|release-plan|release))\/([a-z][a-z0-9-]{0,59})$/u.exec(pathname);
  if (!match) return null;
  const query = new URLSearchParams(search), operation = match[1]!;
  const locale = query.get("locale"), localeAllowed = locale === "ja" || operation === "pages.read" && locale === "en";
  if (query.size !== 1 || query.getAll("locale").length !== 1 || !localeAllowed) return null;
  const expectedMethod = operation === "pages.read" ? "GET" : operation === "pages.save" ? "PUT" : "POST";
  if (method !== expectedMethod) throw new AuthenticationError("editing API method mismatch");
  return operation === "pages.read" ? "pages.read" : operation === "pages.save" || operation === "pages.apply" ? "pages.edit" : "pages.publish";
}

async function kamakuraEditingDelegationToken(env: Env, identity: BridgeActor, capabilities: readonly EditingCapability[]): Promise<string> {
  const encode = (value: unknown) => encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
  const header = encode({ alg: "HS256", typ: "JWT" });
  const now = Math.floor(Date.now() / 1000);
  const usesEmail = capabilities.some((capability) => !capability.startsWith("localization."));
  const claims = encode({ iss: "niho-web-studio-edit", aud: "kamakura-site", sub: identity.subject, ...(usesEmail ? { email: identity.email } : {}), scope: [...capabilities], iat: now, exp: now + 60, jti: crypto.randomUUID() });
  const signingInput = `${header}.${claims}`;
  const key = await importHmacSigningKey(bridgeSecret(env.KAMAKURA_STUDIO_BRIDGE_SECRET));
  const signature = encodeBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput))));
  return `${signingInput}.${signature}`;
}

function parseKamakuraSiteStylesSnapshot(value: unknown) {
  try { return parseEditingSiteStylesSnapshot(value); }
  catch {
    if (!isRecord(value)) throw new TypeError("invalid site styles snapshot");
    exactKeys(value, ["draft", "published", "sitePublicationEpoch"]);
    if (!isEditingApiVersion(value.sitePublicationEpoch) || !isRecord(value.draft) || !isRecord(value.published)) {
      throw new TypeError("invalid legacy site styles snapshot");
    }
    exactKeys(value.draft, ["version", "styles"]);
    exactKeys(value.published, ["stylesVersion", "styles"]);
    return parseEditingSiteStylesSnapshot({
      draft: value.draft,
      published: { version: value.published.stylesVersion, styles: value.published.styles }
    });
  }
}

async function signedKamakuraEditingApiRequest(request: Request, env: Env, identity: BridgeActor, url: URL, action: string, role?: Role, machineScopes?: readonly EditingCapability[], timing?: StudioRequestTiming): Promise<Response> {
  const supportId = crypto.randomUUID(), operation: KamakuraBridgeOperation = "editing_api";
  const fail = (category: KamakuraBridgeFailureCategory, status?: number, diagnostic?: KamakuraEditingApiDiscoveryDiagnostic) => kamakuraBridgeFailure(supportId, operation, category, status, diagnostic);
  const upstreamSuffix = action.slice(KAMAKURA_EDITING_API_EDITOR_PREFIX.length);
  const cacheableRead = request.method === "GET" && (/^\/sites\/kamakura\/operations\/pages\.read\/[a-z][a-z0-9-]{0,59}$/u.test(upstreamSuffix)
    || upstreamSuffix === "/sites/kamakura/operations/pages.catalog");
  const ifNoneMatch = cacheableRead ? safeIfNoneMatch(request.headers.get("If-None-Match")) : undefined;
  const upstreamPath = `${KAMAKURA_EDITING_API_PATH_PREFIX}${upstreamSuffix}`;
  const localizationPath = EDITING_LOCALIZATION_ROUTE.exec(upstreamSuffix);
  const localization = localizationPath && editingLocalizationOperation(localizationPath[1]!);
  let capability: EditingCapability | null;
  if (localization) {
    if (localization.method !== request.method) return json({ error: "method_not_allowed" }, 405);
    capability = localization.capability;
  } else {
    try { capability = kamakuraEditingCapability(request.method, upstreamSuffix, url.search); }
    catch { return json({ error: "method_not_allowed" }, 405); }
    if (!capability) return json({ error: "not_found" }, 404);
  }
  const requiredMachineScopes: readonly EditingCapability[] = upstreamSuffix === "/sites/kamakura/operations/site.styles.publish"
    ? ["site.settings.write", "pages.publish"] : [capability];
  if (machineScopes && upstreamSuffix !== EDITING_DISCOVERY_PATH && requiredMachineScopes.some((scope) => !machineScopes.includes(scope))) {
    return json({ error: "forbidden" }, 403);
  }

  if (request.method === "GET" && (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length")))) return json({ error: "invalid_request" }, 400);
  const bodyMaximum = localization ? EDITING_LOCALIZATION_INPUT_BYTES
    : upstreamSuffix.startsWith("/sites/kamakura/operations/cms.save/") ? 2 * 1024 * 1024 : KAMAKURA_EDITING_API_MAX_BODY_BYTES;
  const body = request.method === "GET" ? new Uint8Array() : await readBoundedBody(request, bodyMaximum, identity);
  const localizationScopes: readonly EditingCapability[] = role === "owner" ? LOCALIZATION_OWNER_SCOPES : role === "editor" ? LOCALIZATION_EDITOR_SCOPES : [];
  if (localization) {
    try {
      let data: Record<string, unknown>;
      if (request.method === "GET") {
        data = Object.create(null) as Record<string, unknown>;
        url.searchParams.forEach((value, name) => {
          if (Object.hasOwn(data, name)) throw new AuthenticationError("duplicate localization input");
          data[name] = value;
        });
      } else {
        if (url.search) return json({ error: "invalid_request" }, 400);
        const { siteId, ...input } = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
        if (siteId !== KAMAKURA_EDITOR_SITE_ID) return json({ error: "invalid_request" }, 400);
        data = input;
      }
      capability = editingLocalizationCapability(localization, parseEditingLocalizationInput(localization.id, data));
    } catch { return json({ error: "invalid_request" }, 400); }
    if (!localizationScopes.includes(capability)) return json({ error: "forbidden" }, 403);
  }
  // 概要の表示権限もサイトの scope から計算する。実行時にはその操作の scope だけを渡す。
  const siteWideStyleWrite = upstreamSuffix === "/sites/kamakura/operations/site.styles.publish";
  const capabilities = upstreamSuffix === EDITING_DISCOVERY_PATH ? machineScopes ?? [...EDITING_DISCOVERY_SCOPES, ...localizationScopes]
    : localization && localization.id === "localization.overview" ? localizationScopes
      : localization && localization.id === "localization.release.read" && role === "owner"
        ? [capability, "localization.publish", "localization.rollback"] as const
        : siteWideStyleWrite ? ["site.settings.write", "pages.publish"] as const : [capability];
  let bearer: string;
  try { bearer = await kamakuraEditingDelegationToken(env, identity, capabilities); }
  catch { throw fail("bridge_secret_missing_or_invalid"); }

  const editorSnapshot = upstreamSuffix.startsWith("/sites/kamakura/operations/pages.read/") && request.headers.get("Accept") === EDITING_EDITOR_SNAPSHOT_ACCEPT;
  const headers = new Headers({
    Accept: editorSnapshot ? EDITING_EDITOR_SNAPSHOT_ACCEPT : "application/json",
    "Cache-Control": "no-store",
    Authorization: `Bearer ${bearer}`,
    Origin: KAMAKURA_EDITING_API_ORIGIN
  });
  if (ifNoneMatch) headers.set("If-None-Match", ifNoneMatch);
  if (request.method !== "GET") headers.set("Content-Type", "application/json");
  const controller = new AbortController();
  const abortForRequest = () => controller.abort();
  request.signal.addEventListener("abort", abortForRequest, { once: true });
  const long = localization ? LOCALIZATION_LONG_OPERATIONS.has(localization.id) : capability === "pages.publish" || capability === "cms.publish";
  const timeout = setTimeout(() => controller.abort(), long ? KAMAKURA_RELEASE_TIMEOUT_MILLISECONDS : EDITOR_TIMEOUT_MILLISECONDS);
  const cleanup = () => { clearTimeout(timeout); request.signal.removeEventListener("abort", abortForRequest); };
  let streaming = false;
  try {
    const upstream = new Request(`${KAMAKURA_EDITING_API_ORIGIN}${upstreamPath}${url.search}`, {
      method: request.method,
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
      headers,
      ...(request.method === "GET" ? {} : { body: body.slice().buffer })
    });
    let response: Response;
    try { response = timing ? await measureRequest(timing, "upstream", () => env.KAMAKURA_SITE.fetch(upstream)) : await env.KAMAKURA_SITE.fetch(upstream); }
    catch { throw fail(controller.signal.aborted ? "service_binding_timeout" : "service_binding_failed"); }
    if (response.status === 304) {
      await response.body?.cancel().catch(() => undefined);
      if (!cacheableRead || !ifNoneMatch || !response.headers.has("ETag")) throw fail("upstream_invalid_response", response.status);
      return new Response(null, { status: 304, headers: conditionalJsonHeaders(response) });
    }
    if (response.status >= 300 && response.status < 400) throw fail("upstream_redirect_rejected", response.status);
    if (cacheableRead && response.status === 200) {
      const streamed = boundedBridgeJsonStream(response, EDITING_LOCALIZATION_RESULT_BYTES,
        (category, status) => fail(category, status), cleanup, controller);
      streaming = true;
      return streamed;
    }
    let value: unknown;
    try { value = await readBoundedResponse(response, localization && localization.id === "localization.preview"
      ? KAMAKURA_LOCALIZATION_LIMITS.previewResponseBytes : EDITING_LOCALIZATION_RESULT_BYTES); }
    catch { throw fail("upstream_invalid_response", response.status); }
    if (response.ok && upstreamSuffix === EDITING_DISCOVERY_PATH) {
      let discovery: Awaited<ReturnType<typeof parseKamakuraEditingApiDiscovery>>;
      try {
        discovery = await parseKamakuraEditingApiDiscovery(value, KAMAKURA_EDITOR_SITE_ID, url.search === "?features=site.styles");
      } catch (error) {
        throw fail("upstream_contract_invalid", response.status,
          error instanceof KamakuraEditingApiDiscoveryContractError ? error.diagnostic : undefined);
      }
      const operations = machineScopes
        ? discovery.operations.filter((entry) => Object.hasOwn(KAMAKURA_MACHINE_OPERATIONS, entry.id)
          && machineScopes.includes(KAMAKURA_MACHINE_OPERATIONS[entry.id]!))
        : discovery.operations;
      return json({ ...discovery, operations }, response.status);
    }
    if (response.ok && upstreamSuffix === "/sites/kamakura/operations/site.styles.read") {
      try { return json(parseKamakuraSiteStylesSnapshot(value), response.status); }
      catch { throw fail("upstream_contract_invalid", response.status); }
    }
    if (response.ok && localization && localization.id === "localization.overview") {
      const result = parseLocalizationOverviewResult(value);
      if (result.status !== "ready" || result.overview.preview && !isKamakuraLocalizationPreviewFrame(result.overview.preview.frameUrl, KAMAKURA_EDITING_API_ORIGIN)) {
        throw fail("upstream_contract_invalid", response.status);
      }
      if (role === "editor") return json({ ...result, overview: { ...result.overview, release: { ...result.overview.release, pending: null } } });
      return json(result);
    }
    if (response.ok && localization && localization.id === "localization.release.read" && role === "editor") {
      const result = parseLocaleReleaseStateResult(value);
      if (result.status !== "ready") throw fail("upstream_contract_invalid", response.status);
      return json({ ...result, pending: null });
    }
    return json(value, response.status);
  } catch (error) {
    if (error instanceof KamakuraBridgeFailureError) throw error;
    if (error instanceof AuthenticationError) return json({ error: "invalid_request" }, 400);
    throw fail("bridge_processing_failed");
  } finally {
    if (!streaming) cleanup();
  }
}

async function signedKamakuraEditorRequest(request: Request, env: Env, identity: BridgeActor, route: EditorRoute): Promise<Response> {
  const supportId = identity.kind === "cli" ? identity.requestId : crypto.randomUUID();
  const operation = kamakuraBridgeOperation(route);
  if (request.method === "GET" && (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length")))) throw new AuthenticationError("GET body rejected");
  const rawBody = request.method === "GET" ? new Uint8Array() : await readBoundedBody(request, route.bodyLimit, identity);
  let body = route.assetOperation ? validateKamakuraAssetBody(rawBody, route.assetOperation) : rawBody;
  if (route.englishPublicationRetry) {
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody)) as unknown; }
    catch { throw new AuthenticationError("invalid english publication retry request"); }
    if (!isRecord(parsed) || Object.keys(parsed).length !== 0) throw new AuthenticationError("invalid english publication retry request");
    body = new TextEncoder().encode("{}");
  }
  const isCatalog = route.upstreamPath === `${KAMAKURA_EDITOR_UPSTREAM_PREFIX}/catalog`;
  const cacheableRead = request.method === "GET" && isCatalog;
  const ifNoneMatch = cacheableRead ? safeIfNoneMatch(request.headers.get("If-None-Match")) : undefined;
  const bodyBytes = body.slice().buffer;
  const headers = await kamakuraSignedHeaders(env, identity, request.method, route.upstreamPath, body, supportId, operation);
  if (ifNoneMatch) headers["If-None-Match"] = ifNoneMatch;
  const controller = new AbortController();
  let timedOut = false;
  const abortForRequest = () => controller.abort();
  const abortForTimeout = () => { timedOut = true; controller.abort(); };
  request.signal.addEventListener("abort", abortForRequest, { once: true });
  const timeout = setTimeout(abortForTimeout, operation === "asset_delete" ? KAMAKURA_RELEASE_TIMEOUT_MILLISECONDS : EDITOR_TIMEOUT_MILLISECONDS);
  const cleanup = () => { clearTimeout(timeout); request.signal.removeEventListener("abort", abortForRequest); };
  let streaming = false;
  try {
    const previewOrigin = kamakuraCliPreviewOrigin(env, identity);
    const uploadOrigin = kamakuraUploadOrigin(env, identity, previewOrigin);
    const upstream = new Request(`${previewOrigin ?? KAMAKURA_EDITOR_UPSTREAM_ORIGIN}${route.upstreamPath}`, {
      method: request.method,
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
      headers,
      ...(request.method === "GET" ? {} : { body: bodyBytes })
    });
    let response: Response;
    try { response = await env.KAMAKURA_SITE.fetch(upstream); }
    catch { throw kamakuraBridgeFailure(supportId, operation, timedOut ? "service_binding_timeout" : "service_binding_failed"); }
    if (response.status === 304) {
      await response.body?.cancel().catch(() => undefined);
      if (!cacheableRead || !ifNoneMatch || !response.headers.has("ETag")) throw kamakuraBridgeFailure(supportId, operation, "upstream_invalid_response", response.status);
      return new Response(null, { status: 304, headers: conditionalJsonHeaders(response) });
    }
    if (response.status >= 300 && response.status < 400) throw kamakuraBridgeFailure(supportId, operation, "upstream_redirect_rejected", response.status);
    if (response.status === 409) {
      // 凍結中の保存・公開（kamakura-site#84）は競合と分けて返し、画面で凍結中と案内する。
      const error = await readBoundedResponse(response).then((value) => isRecord(value) ? value.error : undefined, () => undefined);
      if (error === "visual_editor_frozen" && !route.englishPublicationRetry) return json({ error: "visual_editor_frozen" }, 409);
      if (error === "asset_in_use" && route.assetOperation === "delete") return json({ error: "asset_in_use" }, 409);
      if (!isCatalog) return json({ error: "conflict" }, 409);
      throw kamakuraBridgeFailure(supportId, operation, "upstream_contract_invalid", response.status);
    }
    if (route.assetOperation && (response.status === 413 || response.status === 415 || response.status === 507)) {
      // 素材の拒否（大きさ・形式・容量）は status を保ち、画面が理由を表示できるようにする。本文は読まない。
      await response.body?.cancel();
      return json({ error: "asset_rejected" }, response.status);
    }
    if (response.status === 401 || response.status === 403) throw kamakuraBridgeFailure(supportId, operation, "upstream_auth_rejected", response.status);
    if (response.status === 429) throw kamakuraBridgeFailure(supportId, operation, "upstream_rate_limited", response.status);
    if (response.status >= 500) throw kamakuraBridgeFailure(supportId, operation, "upstream_server_error", response.status);
    if (response.status === 404) {
      if (isCatalog) throw kamakuraBridgeFailure(supportId, operation, "catalog_endpoint_missing", response.status);
      return json({ error: "not_found" }, 404);
    }
    if (isCatalog && !response.ok) throw kamakuraBridgeFailure(supportId, operation, "upstream_contract_invalid", response.status);
    if (!isCatalog && !response.ok) {
      if (response.status === 400 || response.status === 413 || response.status === 422) return json({ error: "invalid_request" }, 400);
      throw kamakuraBridgeFailure(supportId, operation, "upstream_unexpected_4xx", response.status);
    }
    if (cacheableRead && response.status === 200 && (!isCatalog || previewOrigin === undefined)) {
      const streamed = boundedBridgeJsonStream(response, MAX_EDITOR_RESPONSE_BYTES,
        (category, status) => kamakuraBridgeFailure(supportId, operation, isCatalog ? "upstream_contract_invalid" : category, status), cleanup, controller);
      streaming = true;
      return streamed;
    }
    let value: unknown;
    try { value = await readBoundedResponse(response); }
    catch {
      if (timedOut) throw kamakuraBridgeFailure(supportId, operation, "service_binding_timeout");
      if (isCatalog) throw kamakuraBridgeFailure(supportId, operation, "upstream_contract_invalid", response.status);
      throw kamakuraBridgeFailure(supportId, operation, "upstream_invalid_response", response.status);
    }
    if (route.englishPublicationRetry) {
      try { return json(parseEnglishPublicationAccepted(value), response.status); }
      catch { throw kamakuraBridgeFailure(supportId, operation, "upstream_contract_invalid", response.status); }
    }
    if (route.assetOperation === "upload-intent") {
      try { return json(parseKamakuraAssetUploadIntent(value, uploadOrigin), response.status); }
      catch { throw kamakuraBridgeFailure(supportId, operation, "upstream_contract_invalid", response.status); }
    }
    if (!isCatalog) return json(value, response.status);
    try { return json(parseKamakuraCatalog(value, previewOrigin), response.status); }
    catch (error) {
      if (error instanceof KamakuraCatalogContractError) throw kamakuraBridgeFailure(supportId, operation, "upstream_contract_invalid", response.status);
      throw kamakuraBridgeFailure(supportId, operation, "bridge_processing_failed", response.status);
    }
  } catch (error) {
    if (error instanceof KamakuraBridgeFailureError) throw error;
    if (error instanceof KamakuraCatalogContractError) throw kamakuraBridgeFailure(supportId, operation, "upstream_contract_invalid");
    throw kamakuraBridgeFailure(supportId, operation, "bridge_processing_failed");
  }
  finally { if (!streaming) cleanup(); }
}

async function signedKamakuraAssetPreview(request: Request, env: Env, identity: AccessIdentity, assetId: string): Promise<Response> {
  if (!KAMAKURA_UPLOAD_ID.test(assetId)) return json({ error: "not_found" }, 404);
  if (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length"))) return json({ error: "invalid_request" }, 400);
  if (request.headers.get("Sec-Fetch-Site") !== "same-origin") return json({ error: "invalid_request" }, 400);
  const path = `${KAMAKURA_EDITOR_UPSTREAM_PREFIX}/assets/preview`;
  const method = "POST";
  const body = new TextEncoder().encode(JSON.stringify({ siteId: KAMAKURA_EDITOR_SITE_ID, assetId }));
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const bodyHash = hexadecimal(await crypto.subtle.digest("SHA-256", body.slice().buffer));
  const message = `v1\n${timestamp}\n${method}\n${path}\n${bodyHash}\n${KAMAKURA_EDITOR_PROJECT_ID}\n${identity.subject}`;
  const key = await importHmacSigningKey(bridgeSecret(env.KAMAKURA_STUDIO_BRIDGE_SECRET));
  const signature = hexadecimal(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, EDITOR_TIMEOUT_MILLISECONDS);
  let streaming = false;
  const cleanup = () => { clearTimeout(timeout); request.signal.removeEventListener("abort", abort); };
  try {
    const signedRequest = new Request(`${KAMAKURA_EDITOR_UPSTREAM_ORIGIN}${path}`, {
      method, cache: "no-store", redirect: "manual", signal: controller.signal,
      headers: {
        Accept: "application/json", "Content-Type": "application/json", "Cache-Control": "no-store",
        "X-NIHO-Studio-Project": KAMAKURA_EDITOR_PROJECT_ID, "X-NIHO-Studio-Subject": identity.subject,
        "X-NIHO-Studio-Timestamp": timestamp, "X-NIHO-Studio-Signature": `v1=${signature}`
      }, body: body.slice().buffer
    });
    const imageResponse = await env.KAMAKURA_SITE.fetch(signedRequest);
    if (imageResponse.status >= 300 && imageResponse.status < 400) throw new BridgeUnavailableError("preview redirect rejected");
    if (imageResponse.status === 404) { await imageResponse.body?.cancel(); return json({ error: "not_found" }, 404); }
    if (imageResponse.status === 401 || imageResponse.status === 403 || imageResponse.status === 429 || imageResponse.status >= 500) throw new BridgeUnavailableError("preview service unavailable");
    if (!imageResponse.ok) {
      await imageResponse.body?.cancel();
      return json({ error: "invalid_request" }, imageResponse.status === 400 || imageResponse.status === 413 || imageResponse.status === 422 ? 400 : 503);
    }
    const contentType = imageResponse.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    if (!KAMAKURA_ASSET_IMAGE_TYPES.has(contentType) || !imageResponse.body) {
      await imageResponse.body?.cancel();
      return json({ error: "invalid_request" }, 503);
    }
    clearTimeout(timeout);
    const reader = imageResponse.body.getReader();
    const streamedBody = new ReadableStream<Uint8Array>({
      async pull(streamController) {
        try {
          const chunk = await reader.read();
          if (chunk.done) { streamController.close(); cleanup(); }
          else streamController.enqueue(chunk.value);
        } catch (error) { streamController.error(error); cleanup(); }
      },
      async cancel(reason) { try { await reader.cancel(reason); } finally { controller.abort(); cleanup(); } }
    });
    const headers = securityHeaders(contentType);
    const streamedResponse = new Response(streamedBody, { status: 200, headers });
    streaming = true;
    return streamedResponse;
  } catch {
    throw new BridgeUnavailableError("preview request failed");
  } finally { if (!streaming) cleanup(); }
}

/* ---------- Kamakura の CMS（記事・サークル・会社）の BFF ---------- */

type KamakuraCmsOperation = "english-publication-read" | "english-publication-retry" | "discard-draft" | "unpublish" | "duplicate" | "remove" | "schedule" | "cancel-schedule" | "retry-schedule" | "reorder" | "bulk" | "upload-intent";
type KamakuraCmsRoute = { readonly operation: KamakuraCmsOperation; readonly upstreamPath: string; readonly collectionId: string | null; readonly itemId: string | null };
type KamakuraCmsOperationSpec = {
  readonly method: "GET" | "POST"; readonly success: readonly (200 | 201 | 202)[]; readonly log: KamakuraBridgeOperation;
  /** 必ず要る key（null は本文なし）。optionalKeys は付けてもよい key。それ以外の key は拒否。 */
  readonly bodyKeys: readonly string[] | null; readonly optionalKeys?: readonly string[];
};

/** 操作ごとの method・上流の成功の status・log の operation・ブラウザの本文の key の集合（actor は BFF が入れる）。 */
const KAMAKURA_CMS_OPERATIONS: Readonly<Record<KamakuraCmsOperation, KamakuraCmsOperationSpec>> = {
  "english-publication-read": { method: "GET", success: [200], log: "cms_english_publication_read", bodyKeys: null },
  "english-publication-retry": { method: "POST", success: [200], log: "cms_english_publication_retry", bodyKeys: [] },
  "discard-draft": { method: "POST", success: [200], log: "cms_discard_draft", bodyKeys: ["version"] },
  unpublish: { method: "POST", success: [202], log: "cms_unpublish", bodyKeys: ["version"] },
  duplicate: { method: "POST", success: [201], log: "cms_duplicate", bodyKeys: ["version"] },
  remove: { method: "POST", success: [200], log: "cms_remove", bodyKeys: ["version"], optionalKeys: ["redirectTo"] },
  schedule: { method: "POST", success: [200], log: "cms_schedule", bodyKeys: ["version", "at"], optionalKeys: ["redirect"] },
  "cancel-schedule": { method: "POST", success: [200], log: "cms_cancel_schedule", bodyKeys: ["version"] },
  "retry-schedule": { method: "POST", success: [200], log: "cms_retry_schedule", bodyKeys: ["version"] },
  reorder: { method: "POST", success: [202, 200], log: "cms_reorder", bodyKeys: ["ids", "from", "to"] },
  bulk: { method: "POST", success: [202, 200], log: "cms_bulk", bodyKeys: ["action", "items"] },
  "upload-intent": { method: "POST", success: [201], log: "cms_upload_intent", bodyKeys: ["collectionId", "name", "mimeType", "bytes"] }
};
const KAMAKURA_CMS_ITEM_ACTIONS: ReadonlySet<string> = new Set(["discard-draft", "unpublish", "duplicate", "remove", "schedule", "cancel-schedule", "retry-schedule"]);
const KAMAKURA_CMS_BULK_ACTIONS: ReadonlySet<unknown> = new Set(["publish", "unpublish", "remove"]);

/** action は `/cms` より後ろ。collection と item の ID は固定の形だけを通し、上流のパスはこの action をそのまま使う。 */
function kamakuraCmsRoute(action: string, method: string): KamakuraCmsRoute | "method_not_allowed" | null {
  let operation: KamakuraCmsOperation, collectionId: string | null = null, itemId: string | null = null;
  const listAction = /^\/collections\/([^/]+)\/(reorder|bulk)$/u.exec(action);
  if (action === "/uploads/intent") operation = "upload-intent";
  else if (listAction) {
    if (!isKamakuraCmsCollectionId(listAction[1])) return null;
    collectionId = listAction[1];
    operation = listAction[2] as "reorder" | "bulk";
  } else {
    const match = /^\/collections\/([^/]+)\/items\/([^/]+)\/([^/]+)$/u.exec(action);
    if (!match || !isKamakuraCmsCollectionId(match[1]) || !isKamakuraCmsItemId(match[2])) return null;
    collectionId = match[1];
    itemId = match[2];
    if (match[3] === "english-publication") {
      if (method !== "GET" && method !== "POST") return "method_not_allowed";
      operation = method === "GET" ? "english-publication-read" : "english-publication-retry";
    } else if (KAMAKURA_CMS_ITEM_ACTIONS.has(match[3]!)) operation = match[3] as KamakuraCmsOperation;
    else return null;
  }
  if (method !== KAMAKURA_CMS_OPERATIONS[operation].method) return "method_not_allowed";
  return { operation, upstreamPath: `${KAMAKURA_CMS_UPSTREAM_PREFIX}${action}`, collectionId, itemId };
}

/** ブラウザの本文を操作ごとの key の集合で確かめ、BFF が確かめた email を actor に入れて JSON を作り直す。actor を送ってきたら拒否。 */
function kamakuraCmsBody(route: KamakuraCmsRoute, raw: Uint8Array, identity: BridgeActor): Uint8Array {
  const spec = KAMAKURA_CMS_OPERATIONS[route.operation], keys = spec.bodyKeys, optionalKeys = spec.optionalKeys ?? [];
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as unknown; }
  catch { throw new AuthenticationError("invalid CMS JSON"); }
  if (!isRecord(parsed) || keys === null) throw new AuthenticationError("invalid CMS body");
  const body = parsed;
  if (keys.some((key) => !Object.hasOwn(body, key)) || Object.keys(body).some((key) => !keys.includes(key) && !optionalKeys.includes(key))) throw new AuthenticationError("unexpected CMS body fields");
  const actor = { email: identity.email };
  if (route.operation === "english-publication-retry") return new TextEncoder().encode(JSON.stringify({ actor }));
  if (route.operation === "reorder") {
    const { ids, from, to } = body;
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > KAMAKURA_CMS_LIMITS.reorderIds || !ids.every((id) => isKamakuraCmsItemId(id)) || new Set(ids).size !== ids.length) throw new AuthenticationError("invalid CMS reorder ids");
    const index = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < ids.length;
    if (!index(from) || !index(to) || from === to) throw new AuthenticationError("invalid CMS reorder position");
    return new TextEncoder().encode(JSON.stringify({ ids, from, to, actor }));
  }
  if (route.operation === "bulk") {
    const { action, items } = body;
    if (!KAMAKURA_CMS_BULK_ACTIONS.has(action) || !Array.isArray(items) || items.length < 1 || items.length > KAMAKURA_CMS_LIMITS.bulkItems) throw new AuthenticationError("invalid CMS bulk request");
    const checked = items.map((entry: unknown) => {
      if (!isRecord(entry) || Object.keys(entry).length !== 2 || !isKamakuraCmsItemId(entry.id) || !isKamakuraCmsVersion(entry.version)) throw new AuthenticationError("invalid CMS bulk item");
      return { id: entry.id, version: entry.version };
    });
    if (new Set(checked.map((entry) => entry.id)).size !== checked.length) throw new AuthenticationError("duplicate CMS bulk item");
    return new TextEncoder().encode(JSON.stringify({ action, items: checked, actor }));
  }
  if (route.operation === "upload-intent") {
    const { collectionId, name, mimeType, bytes } = parsed;
    if (!isKamakuraCmsCollectionId(collectionId) || !isKamakuraCmsLine(name, KAMAKURA_CMS_LIMITS.uploadNameLength) || typeof mimeType !== "string" || !KAMAKURA_CMS_IMAGE_TYPES.has(mimeType)
      || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > KAMAKURA_CMS_LIMITS.imageBytes) throw new AuthenticationError("invalid CMS upload request");
    return new TextEncoder().encode(JSON.stringify({ collectionId, name, mimeType, bytes, actor }));
  }
  const version = body.version;
  if (!isKamakuraCmsVersion(version)) throw new AuthenticationError("invalid CMS version");
  const redirect = body.redirect;
  if (redirect !== undefined && typeof redirect !== "boolean") throw new AuthenticationError("invalid CMS redirect");
  const redirectPart = redirect === undefined ? {} : { redirect };
  if (route.operation === "schedule") {
    const at = normalizeKamakuraCmsTimestamp(body.at);
    if (at === null) throw new AuthenticationError("invalid CMS schedule");
    return new TextEncoder().encode(JSON.stringify({ version, at, ...redirectPart, actor }));
  }
  if (route.operation === "remove") {
    // 削除の移動先: null（移さない）か、サイトの中のパス。何を受け付けるか（同じコレクションの公開中の項目・一覧）は上流が確かめる。
    const redirectTo = body.redirectTo;
    if (redirectTo !== undefined && redirectTo !== null && !isKamakuraCmsSitePath(redirectTo)) throw new AuthenticationError("invalid CMS redirect target");
    return new TextEncoder().encode(JSON.stringify({ version, ...(redirectTo === undefined ? {} : { redirectTo }), actor }));
  }
  return new TextEncoder().encode(JSON.stringify({ version, actor }));
}

/** 上流の成功の応答を契約の parser で確かめ、既知の field だけにする。 */
function kamakuraCmsSuccess(route: KamakuraCmsRoute, value: unknown, status: number, uploadOrigin?: string): unknown {
  const itemId = route.itemId ?? undefined;
  switch (route.operation) {
    case "english-publication-read": return parseKamakuraCmsEnglishPublications(value, "ready", route.collectionId!, route.itemId!);
    case "english-publication-retry": return parseKamakuraCmsEnglishPublications(value, "accepted", route.collectionId!, route.itemId!);
    case "duplicate": {
      const created = parseKamakuraCmsItemEnvelope(value, "created");
      if (created.item.id === route.itemId) throw new KamakuraCmsContractError("response.item.id");
      return created;
    }
    case "unpublish": return parseKamakuraCmsItemEnvelope(value, "publishing", itemId);
    case "remove": return parseKamakuraCmsRemoved(value);
    case "upload-intent": return parseKamakuraCmsUploadIntent(value, uploadOrigin);
    case "discard-draft": case "schedule": case "cancel-schedule": case "retry-schedule": return parseKamakuraCmsItemEnvelope(value, "saved", itemId);
    // 並べ替え・まとめての操作は commit したら 202 publishing、commit が無ければ（同じ番号どうしの入れ替え・下書きを捨てただけ）200 saved
    case "reorder":
    case "bulk": return parseKamakuraCmsListChange(value, status === 202 ? "publishing" : "saved");
  }
}

async function signedKamakuraCmsRequest(request: Request, env: Env, identity: BridgeActor, route: KamakuraCmsRoute): Promise<Response> {
  const supportId = identity.kind === "cli" ? identity.requestId : crypto.randomUUID();
  const spec = KAMAKURA_CMS_OPERATIONS[route.operation];
  const operation = spec.log, method = spec.method;
  if (method === "GET" && (request.body !== null || ![null, "0"].includes(request.headers.get("Content-Length")))) throw new AuthenticationError("GET body rejected");
  const body = method === "GET"
    ? new Uint8Array()
    : kamakuraCmsBody(route, await readBoundedBody(request, route.operation === "reorder" || route.operation === "bulk" ? KAMAKURA_CMS_LIMITS.listBodyBytes : KAMAKURA_CMS_LIMITS.bodyBytes, identity), identity);
  const headers = await kamakuraSignedHeaders(env, identity, method, route.upstreamPath, body, supportId, operation);
  const responseLimit = route.operation === "upload-intent" || route.operation === "english-publication-read" || route.operation === "english-publication-retry"
    ? KAMAKURA_CMS_LIMITS.bodyBytes : KAMAKURA_CMS_LIMITS.responseBytes;
  const controller = new AbortController();
  let timedOut = false;
  const abortForRequest = () => controller.abort();
  const abortForTimeout = () => { timedOut = true; controller.abort(); };
  request.signal.addEventListener("abort", abortForRequest, { once: true });
  // 読み取りは 12 秒。公開・非公開・削除などの書き込みは kamakura-site で commit まで行うので 30 秒。
  const timeout = setTimeout(abortForTimeout, method === "GET" ? EDITOR_TIMEOUT_MILLISECONDS : KAMAKURA_RELEASE_TIMEOUT_MILLISECONDS);
  const read = async (response: Response): Promise<unknown> => {
    try { return await readBoundedResponse(response, responseLimit); }
    catch { throw kamakuraBridgeFailure(supportId, operation, timedOut ? "service_binding_timeout" : "upstream_invalid_response", response.status); }
  };
  const checked = (response: Response, parse: () => unknown): Response => {
    try { return json(parse(), response.status); }
    catch (error) {
      throw kamakuraBridgeFailure(supportId, operation, error instanceof KamakuraCmsContractError ? "upstream_contract_invalid" : "bridge_processing_failed", response.status);
    }
  };
  const discard = async (response: Response) => { try { await response.body?.cancel(); } catch { /* 本文は使わない */ } };
  try {
    const previewOrigin = kamakuraCliPreviewOrigin(env, identity);
    const uploadOrigin = kamakuraUploadOrigin(env, identity, previewOrigin);
    const upstream = new Request(`${previewOrigin ?? KAMAKURA_EDITOR_UPSTREAM_ORIGIN}${route.upstreamPath}`, {
      method, cache: "no-store", redirect: "manual", signal: controller.signal, headers,
      ...(method === "GET" ? {} : { body: body.slice().buffer })
    });
    let response: Response;
    try { response = await env.KAMAKURA_SITE.fetch(upstream); }
    catch { throw kamakuraBridgeFailure(supportId, operation, timedOut ? "service_binding_timeout" : "service_binding_failed"); }
    const status = response.status;
    if (status >= 300 && status < 400) throw kamakuraBridgeFailure(supportId, operation, "upstream_redirect_rejected", status);
    if (status === 401 || status === 403) throw kamakuraBridgeFailure(supportId, operation, "upstream_auth_rejected", status);
    if (status === 429) throw kamakuraBridgeFailure(supportId, operation, "upstream_rate_limited", status);
    if (status >= 500) throw kamakuraBridgeFailure(supportId, operation, "upstream_server_error", status);
    if (status === 409 && route.operation === "english-publication-retry") {
      await discard(response);
      return json({ error: "conflict" }, 409);
    }
    if (status === 409 && route.itemId !== null) {
      const value = await read(response);
      return checked(response, () => parseKamakuraCmsConflict(value, route.itemId!));
    }
    if (status === 409 && (route.operation === "reorder" || route.operation === "bulk")) {
      const value = await read(response);
      return checked(response, () => parseKamakuraCmsListConflict(value));
    }
    if (status === 422) {
      const value = await read(response);
      return checked(response, () => parseKamakuraCmsInvalid(value));
    }
    if ((status === 413 || status === 415) && route.operation === "upload-intent") { await discard(response); return json({ error: "image_rejected" }, status); }
    if (status === 404) {
      await discard(response);
      return json({ error: "not_found" }, 404);
    }
    if (status === 400 || status === 413) { await discard(response); return json({ error: "invalid_request" }, 400); }
    if (!(spec.success as readonly number[]).includes(status)) {
      await discard(response);
      throw kamakuraBridgeFailure(supportId, operation, status >= 200 && status < 300 ? "upstream_contract_invalid" : "upstream_unexpected_4xx", status);
    }
    const value = await read(response);
    return checked(response, () => kamakuraCmsSuccess(route, value, status, uploadOrigin));
  } catch (error) {
    if (error instanceof KamakuraBridgeFailureError) throw error;
    throw kamakuraBridgeFailure(supportId, operation, "bridge_processing_failed");
  } finally { clearTimeout(timeout); request.signal.removeEventListener("abort", abortForRequest); }
}

/** `/api/projects/project-kamakura/sites/kamakura/cms/*`。鎌倉以外は 404。要求ごとに D1 の owner / editor を確かめる。 */
async function kamakuraCmsApi(request: Request, env: Env, identity: AccessIdentity, url: URL, projectId: string, siteId: string, action: string): Promise<Response> {
  if (projectId !== KAMAKURA_EDITOR_PROJECT_ID || siteId !== KAMAKURA_EDITOR_SITE_ID) return json({ error: "not_found" }, 404);
  if (url.href.includes("?")) return json({ error: "invalid_request" }, 400);
  const route = kamakuraCmsRoute(action, request.method);
  if (route === null) return json({ error: "not_found" }, 404);
  if (route === "method_not_allowed") return json({ error: "method_not_allowed" }, 405);
  if (!await editorMember(env, identity, projectId, siteId)) return json({ error: "forbidden" }, 403);
  try { return await signedKamakuraCmsRequest(request, env, identity, route); }
  catch (error) {
    if (error instanceof AuthenticationError) return json({ error: "invalid_request" }, 400);
    throw error;
  }
}

/* ---------- Kamakura の翻訳（LocalizationWorkspace）の BFF ---------- */

type KamakuraLocalizationOperation =
  "overview" | "list" | "list-after" | "item" | "command" | "translate" | "job" | "catalog" | "preview" | "release" | "prepare" | "apply" | "settings" | "upload-intent" | "editor-site" | "editor-page" | "editor-save" | "editor-command";
type KamakuraLocalizationRoute = { readonly operation: KamakuraLocalizationOperation; readonly upstreamPath: string; readonly itemKey: string | null; readonly jobId: string | null; readonly pageId: string | null };
type KamakuraLocalizationSpec = { readonly method: "POST" | "PUT"; readonly log: KamakuraBridgeOperation; readonly bodyKeys: readonly string[] | null; readonly long: boolean };
type KamakuraLocalizationActor = { readonly email: string; readonly role: Role };

/**
 * 操作ごとの method・log の operation・ブラウザの本文の key の集合（command は action ごと。actor は BFF が入れる）・待ち時間。
 * long は GitHub や翻訳サービスを待つ操作（概要・原文の取り込み・翻訳の依頼・プレビューの材料・公開の履歴と準備と反映）で 30 秒、ほかは 12 秒。
 */
const KAMAKURA_LOCALIZATION_OPERATIONS: Readonly<Record<KamakuraLocalizationOperation, KamakuraLocalizationSpec>> = {
  overview: { method: "POST", log: "localization_overview", bodyKeys: [], long: true },
  list: { method: "POST", log: "localization_list", bodyKeys: [], long: false },
  "list-after": { method: "POST", log: "localization_list", bodyKeys: [], long: false },
  item: { method: "POST", log: "localization_item", bodyKeys: [], long: false },
  command: { method: "POST", log: "localization_command", bodyKeys: null, long: false },
  translate: { method: "POST", log: "localization_translate", bodyKeys: ["itemKey", "operationId", "unitIds"], long: true },
  job: { method: "POST", log: "localization_job", bodyKeys: [], long: false },
  catalog: { method: "POST", log: "localization_catalog", bodyKeys: [], long: true },
  preview: { method: "POST", log: "localization_preview", bodyKeys: ["itemKey", "previewId", "cursor"], long: true },
  release: { method: "POST", log: "localization_release", bodyKeys: [], long: true },
  prepare: { method: "POST", log: "localization_release_prepare", bodyKeys: ["operation", "releaseId", "expectedVersion", "expectedCurrentVersion", "resumeToken"], long: true },
  apply: { method: "POST", log: "localization_release_apply", bodyKeys: ["confirmationToken", "resumeToken"], long: true },
  settings: { method: "PUT", log: "localization_settings", bodyKeys: null, long: false },
  "upload-intent": { method: "POST", log: "localization_upload_intent", bodyKeys: ["itemKey", "unitId", "name", "mimeType", "bytes"], long: false },
  "editor-site": { method: "POST", log: "localization_editor_site", bodyKeys: [], long: true },
  "editor-page": { method: "POST", log: "localization_editor_page", bodyKeys: [], long: true },
  "editor-save": { method: "POST", log: "localization_editor_save", bodyKeys: ["document", "expectedSourceVersion", "expectedVersion", "expectedOverlayVersion"], long: true },
  "editor-command": { method: "POST", log: "localization_editor_command", bodyKeys: null, long: true }
};
/** 下の階層を持たない経路（`/localization` より後ろ）。 */
const KAMAKURA_LOCALIZATION_FIXED: Readonly<Record<string, KamakuraLocalizationOperation>> = {
  "/overview": "overview", "/items": "list", "/catalog/advance": "catalog", "/preview/items": "preview", "/release": "release",
  "/release/prepare": "prepare", "/release/apply": "apply", "/settings": "settings", "/uploads/intent": "upload-intent", "/editor/site": "editor-site"
};
/** command の action ごとに足す本文の key。review-current / review-image は画面から送らない旧い確認の操作（2026-11-12 廃止）。ホストとの互換のため通し続ける。 */
const KAMAKURA_LOCALIZATION_COMMAND_KEYS: Readonly<Record<string, readonly string[]>> = {
  "set-value": ["value"], "adopt-candidate": ["candidateId"], "review-current": [], "clear-value": [], "set-image": ["image"], "review-image": []
};
const KAMAKURA_EDITOR_LOCALIZATION_COMMAND_KEYS: Readonly<Record<string, readonly string[]>> = {
  "request-translation": [], "adopt-candidate": ["unitId", "candidateVersion"], "review-current": ["unitId"],
  "set-value": ["unitId", "value", "sourceFingerprint", "expectedEntryVersion"]
};
// 形は W1 の契約（src/localization-workspace-model.ts の parser）と同じ
const LOCALIZATION_UNIT_ID = /^[A-Za-z][A-Za-z0-9_.-]{0,299}$/u;
const LOCALIZATION_SHORT_ID = /^[A-Za-z0-9_-]{1,80}$/u;
const LOCALIZATION_CURSOR = /^[A-Za-z0-9_-]{1,512}$/u;
const LOCALIZATION_OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const LOCALIZATION_RELEASE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/u;
const LOCALIZATION_TOKEN = /^[A-Za-z0-9._~+/=-]{1,512}$/u;
const RESERVED_LOCALIZATION_SEGMENTS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** action は `/localization` より後ろ。itemKey・cursor・jobId は固定の形だけを通し、上流のパスはこの action をそのまま使う。 */
function kamakuraLocalizationRoute(action: string, method: string): KamakuraLocalizationRoute | "method_not_allowed" | null {
  let operation: KamakuraLocalizationOperation, itemKey: string | null = null, jobId: string | null = null, pageId: string | null = null;
  const after = /^\/items\/after\/([^/]+)$/u.exec(action);
  const item = /^\/items\/([^/]+)(?:\/(command|translate))?$/u.exec(action);
  const job = /^\/jobs\/([^/]+)$/u.exec(action);
  const editorPage = /^\/editor\/pages\/([^/]+)(?:\/(save|command))?$/u.exec(action);
  if (Object.hasOwn(KAMAKURA_LOCALIZATION_FIXED, action)) operation = KAMAKURA_LOCALIZATION_FIXED[action]!;
  // 鎌倉の Worker と同じく items/after/<cursor> は一覧の続き（items/after だけなら 1 件）
  else if (after) {
    if (!LOCALIZATION_CURSOR.test(after[1]!)) return null;
    operation = "list-after";
  } else if (item) {
    const key = item[1], suffix = item[2];
    if (!isLocalizationItemKey(key)) return null;
    itemKey = key;
    operation = suffix === "command" || suffix === "translate" ? suffix : "item";
  } else if (job) {
    if (!LOCALIZATION_OPAQUE_ID.test(job[1]!) || RESERVED_LOCALIZATION_SEGMENTS.has(job[1]!)) return null;
    jobId = job[1]!;
    operation = "job";
  } else if (editorPage) {
    if (!KAMAKURA_COMMON_PAGE_ID.test(editorPage[1]!)) return null;
    pageId = editorPage[1]!;
    operation = editorPage[2] === "save" ? "editor-save" : editorPage[2] === "command" ? "editor-command" : "editor-page";
  } else return null;
  if (method !== KAMAKURA_LOCALIZATION_OPERATIONS[operation].method) return "method_not_allowed";
  return { operation, upstreamPath: `${KAMAKURA_LOCALIZATION_UPSTREAM_PREFIX}${action}`, itemKey, jobId, pageId };
}

function invalidLocalizationBody(what: string): never {
  throw new AuthenticationError(`invalid localization ${what}`);
}

/** ブラウザの本文の値を操作ごとに確かめ、上流へ渡す値だけで作り直す（actor は含めない）。 */
function kamakuraLocalizationValues(route: KamakuraLocalizationRoute, body: Record<string, unknown>): Record<string, unknown> {
  const itemKey = (value: unknown, expected: string | null) => {
    if (!isLocalizationItemKey(value) || (expected !== null && value !== expected)) invalidLocalizationBody("item key");
    return value;
  };
  const unitId = (value: unknown) => {
    if (typeof value !== "string" || !LOCALIZATION_UNIT_ID.test(value)) invalidLocalizationBody("unit");
    return value;
  };
  const version = (value: unknown) => {
    if (!isKamakuraCmsVersion(value)) invalidLocalizationBody("version");
    return value;
  };
  const operationId = (value: unknown) => {
    if (!isLocalizationOperationId(value)) invalidLocalizationBody("operation");
    return value;
  };
  const token = (value: unknown) => {
    if (value !== null && (typeof value !== "string" || !LOCALIZATION_TOKEN.test(value))) invalidLocalizationBody("token");
    return value as string | null;
  };
  const editorVersions = () => {
    if (typeof body.expectedSourceVersion !== "string" || !/^p\.[0-9a-f]{64}$/u.test(body.expectedSourceVersion)
      || typeof body.expectedVersion !== "string" || !/^l\.[0-9a-f]{64}$/u.test(body.expectedVersion)
      || !Number.isSafeInteger(body.expectedOverlayVersion) || (body.expectedOverlayVersion as number) < 1) invalidLocalizationBody("editor versions");
    return { expectedSourceVersion: body.expectedSourceVersion, expectedVersion: body.expectedVersion, expectedOverlayVersion: body.expectedOverlayVersion };
  };
  switch (route.operation) {
    case "overview": case "list": case "list-after": case "item": case "job": case "catalog": case "release": case "editor-site": case "editor-page":
      return {};
    case "command": {
      const base = {
        itemKey: itemKey(body.itemKey, route.itemKey), operationId: operationId(body.operationId), action: body.action, unitId: unitId(body.unitId),
        expectedVersion: version(body.expectedVersion), expectedSourceVersion: version(body.expectedSourceVersion)
      };
      if (body.action === "set-value") {
        let value: unknown;
        try { value = parseLocalizationValue(body.value, typeof body.value === "string" ? "text" : "rich-text"); }
        catch { invalidLocalizationBody("value"); }
        return { ...base, value };
      }
      if (body.action === "adopt-candidate") {
        if (typeof body.candidateId !== "string" || !LOCALIZATION_OPAQUE_ID.test(body.candidateId)) invalidLocalizationBody("candidate");
        return { ...base, candidateId: body.candidateId };
      }
      if (body.action === "set-image") {
        if (body.image === null) return { ...base, image: null };
        // 鎌倉の Worker が受けるのは公開画像の URL（{ kind: "image-url", src }）だけ。どの URL を使えるかは鎌倉の Worker が確かめる
        let image: ReturnType<typeof parseLocalizationValue>;
        try { image = parseLocalizationValue(body.image, "asset"); }
        catch { invalidLocalizationBody("image"); }
        if (typeof image !== "object" || image.kind !== "image-url" || image.srcset !== undefined) invalidLocalizationBody("image");
        return { ...base, image: { kind: "image-url", src: image.src } };
      }
      return base;
    }
    case "translate": {
      const ids = body.unitIds;
      if (ids !== null && (!Array.isArray(ids) || ids.length > LOCALIZATION_LIMITS.units || new Set(ids).size !== ids.length)) invalidLocalizationBody("units");
      return { itemKey: itemKey(body.itemKey, route.itemKey), operationId: operationId(body.operationId), unitIds: ids === null ? null : (ids as unknown[]).map(unitId) };
    }
    case "preview": {
      if (typeof body.previewId !== "string" || !LOCALIZATION_SHORT_ID.test(body.previewId) || RESERVED_LOCALIZATION_SEGMENTS.has(body.previewId)) invalidLocalizationBody("preview");
      if (body.cursor !== null && (typeof body.cursor !== "string" || !LOCALIZATION_CURSOR.test(body.cursor))) invalidLocalizationBody("cursor");
      return { itemKey: itemKey(body.itemKey, null), previewId: body.previewId, cursor: body.cursor };
    }
    case "prepare": {
      const operation = body.operation, releaseId = body.releaseId;
      if (operation !== "publish" && operation !== "rollback") invalidLocalizationBody("release operation");
      // 公開は行き先なし、戻しは行き先の版が要る
      if (operation === "publish" ? releaseId !== null : typeof releaseId !== "string" || !LOCALIZATION_RELEASE_ID.test(releaseId)) invalidLocalizationBody("release");
      const current = body.expectedCurrentVersion === null ? null : version(body.expectedCurrentVersion);
      return { operation, releaseId, expectedVersion: version(body.expectedVersion), expectedCurrentVersion: current, resumeToken: token(body.resumeToken) };
    }
    case "apply": {
      const confirmationToken = token(body.confirmationToken), resumeToken = token(body.resumeToken);
      if ((confirmationToken === null) === (resumeToken === null)) invalidLocalizationBody("release token");
      return { confirmationToken, resumeToken };
    }
    case "settings": {
      const expectedVersion = version(body.expectedVersion);
      if (Object.hasOwn(body, "autoDraft")) {
        if (typeof body.autoDraft !== "boolean") invalidLocalizationBody("settings");
        return { expectedVersion, autoDraft: body.autoDraft };
      }
      return { expectedVersion, reviewGlossaryVersion: version(body.reviewGlossaryVersion) };
    }
    case "upload-intent": {
      const { name, mimeType, bytes } = body;
      if (!isKamakuraCmsLine(name, KAMAKURA_LOCALIZATION_LIMITS.uploadNameLength) || typeof mimeType !== "string" || !KAMAKURA_LOCALIZATION_IMAGE_TYPES.has(mimeType)
        || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > KAMAKURA_LOCALIZATION_LIMITS.imageBytes) invalidLocalizationBody("upload");
      return { itemKey: itemKey(body.itemKey, null), unitId: unitId(body.unitId), name, mimeType, bytes };
    }
    case "editor-save": {
      const document = body.document;
      if (!isRecord(document) || document.schemaVersion !== 1 || document.siteId !== KAMAKURA_EDITOR_SITE_ID || document.pageId !== route.pageId
        || document.locale !== "en" || !Number.isSafeInteger(document.revision) || (document.revision as number) < 1
        || typeof document.title !== "string" || !Array.isArray(document.body)) invalidLocalizationBody("editor document");
      return { document, ...editorVersions() };
    }
    case "editor-command": {
      const versions = editorVersions(), action = body.action;
      if (action === "request-translation") return { action, ...versions };
      const id = unitId(body.unitId);
      if (action === "adopt-candidate") {
        if (!Number.isSafeInteger(body.candidateVersion) || (body.candidateVersion as number) < 1) invalidLocalizationBody("candidate version");
        return { action, unitId: id, candidateVersion: body.candidateVersion, ...versions };
      }
      if (action === "review-current") return { action, unitId: id, ...versions };
      if (action === "set-value") {
        if (typeof body.sourceFingerprint !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(body.sourceFingerprint)
          || !Number.isSafeInteger(body.expectedEntryVersion) || (body.expectedEntryVersion as number) < 0) invalidLocalizationBody("editor unit version");
        let value: unknown;
        try { value = parseLocalizationValue(body.value, typeof body.value === "string" ? "text" : isRecord(body.value) && body.value.kind === "rich-text" ? "rich-text" : "asset"); }
        catch { invalidLocalizationBody("editor value"); }
        return { action, unitId: id, value, sourceFingerprint: body.sourceFingerprint, expectedEntryVersion: body.expectedEntryVersion, ...versions };
      }
      invalidLocalizationBody("editor action");
    }
  }
}

/** ブラウザの本文を操作ごとの key の集合で確かめ、BFF が確かめた email と役割を actor に入れて JSON を作り直す。actor を送ってきたら拒否。 */
function kamakuraLocalizationBody(route: KamakuraLocalizationRoute, raw: Uint8Array, actor: KamakuraLocalizationActor): { readonly body: Uint8Array; readonly values: Record<string, unknown> } {
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as unknown; }
  catch { invalidLocalizationBody("JSON"); }
  if (!isRecord(parsed)) invalidLocalizationBody("body");
  const action = parsed.action;
  const commandKeys = typeof action === "string" && Object.hasOwn(KAMAKURA_LOCALIZATION_COMMAND_KEYS, action) ? KAMAKURA_LOCALIZATION_COMMAND_KEYS[action] : undefined;
  const editorCommandKeys = typeof action === "string" && Object.hasOwn(KAMAKURA_EDITOR_LOCALIZATION_COMMAND_KEYS, action) ? KAMAKURA_EDITOR_LOCALIZATION_COMMAND_KEYS[action] : undefined;
  const settingsKeys = route.operation === "settings"
    ? Object.hasOwn(parsed, "autoDraft") === Object.hasOwn(parsed, "reviewGlossaryVersion")
      ? undefined
      : ["expectedVersion", Object.hasOwn(parsed, "autoDraft") ? "autoDraft" : "reviewGlossaryVersion"]
    : undefined;
  const keys = route.operation === "command"
    ? commandKeys && ["itemKey", "operationId", "action", "unitId", "expectedVersion", "expectedSourceVersion", ...commandKeys]
    : route.operation === "editor-command"
      ? editorCommandKeys && ["action", "expectedSourceVersion", "expectedVersion", "expectedOverlayVersion", ...editorCommandKeys]
    : route.operation === "settings"
      ? settingsKeys
    : KAMAKURA_LOCALIZATION_OPERATIONS[route.operation].bodyKeys;
  if (!keys) invalidLocalizationBody(route.operation === "settings" ? "fields" : "action");
  const actual = Object.keys(parsed).sort(), expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) invalidLocalizationBody("fields");
  const values = kamakuraLocalizationValues(route, parsed);
  const upstreamValues = route.operation === "overview" || route.operation === "settings" ? { ...values, includeGlossary: true } : values;
  return { body: new TextEncoder().encode(JSON.stringify({ ...upstreamValues, actor: { email: actor.email, role: actor.role } })), values };
}

/** ページ一覧の言語状態は UI に直接出るため、上流の余分な値を通さず確かめ直す。 */
function parseKamakuraLocalizationEditorSite(input: unknown) {
  if (!isRecord(input) || Object.keys(input).sort().join(",") !== "config,pages,status,version" || input.status !== "ready") {
    throw new DocumentValidationError("response", "unexpected editor site result");
  }
  const config = parseSiteLocalizationConfig(input.config);
  if (config.siteId !== KAMAKURA_EDITOR_SITE_ID || config.sourceLocale !== "ja" || config.enabledLocales.length !== 2
    || !config.enabledLocales.includes("ja") || !config.enabledLocales.includes("en")
    || !Array.isArray(input.pages) || input.pages.length > 500
    || typeof input.version !== "string" || !/^s\.[0-9a-f]{64}$/u.test(input.version)) {
    throw new DocumentValidationError("response", "unexpected editor site scope");
  }
  const ids = new Set<string>();
  const pages = input.pages.map((entry: unknown) => {
    if (!isRecord(entry) || Object.keys(entry).some((key) => !["siteId", "pageId", "title", "path", "kind", "locales"].includes(key))
      || entry.siteId !== KAMAKURA_EDITOR_SITE_ID || typeof entry.pageId !== "string" || !KAMAKURA_COMMON_PAGE_ID.test(entry.pageId)
      || ids.has(entry.pageId) || !isKamakuraCmsLine(entry.title, 300)
      || entry.path !== undefined && (!isKamakuraCmsSitePath(entry.path) || entry.path.length > 160)
      || entry.kind !== undefined && !["page", "template", "shared"].includes(entry.kind as string)
      || !isRecord(entry.locales) || Object.keys(entry.locales).sort().join(",") !== "en,ja") {
      throw new DocumentValidationError("response.pages", "unexpected page");
    }
    ids.add(entry.pageId);
    const ja = entry.locales.ja, en = entry.locales.en;
    if (!isRecord(ja) || Object.keys(ja).join(",") !== "state" || ja.state !== "source"
      || !isRecord(en) || Object.keys(en).some((key) => !["state", "changed", "published"].includes(key))
      || !["missing", "translating", "review-needed", "reviewed", "failed"].includes(en.state as string)
      || en.changed !== undefined && (!Number.isSafeInteger(en.changed) || (en.changed as number) < 0 || (en.changed as number) > 2000)
      || en.published !== undefined && typeof en.published !== "boolean") {
      throw new DocumentValidationError("response.pages.locales", "unexpected locale state");
    }
    return {
      siteId: KAMAKURA_EDITOR_SITE_ID, pageId: entry.pageId, title: entry.title,
      ...(entry.path === undefined ? {} : { path: entry.path }), ...(entry.kind === undefined ? {} : { kind: entry.kind }),
      locales: { ja: { state: "source" }, en: { state: en.state, ...(en.changed === undefined ? {} : { changed: en.changed }), ...(en.published === undefined ? {} : { published: en.published }) } }
    };
  });
  return { status: "ready", config, pages, version: input.version };
}

/**
 * 上流の契約の結果（本文 `{ status, … }`）を W1 の parser で確かめ、既知の field だけにする。
 * forbidden は 403・not_found は 404・ほかは 200 で返る約束なので、HTTP の status と合わなければ契約違反。
 */
function kamakuraLocalizationResult(route: KamakuraLocalizationRoute, request: Record<string, unknown>, value: unknown, httpStatus: number, exposeReleasePending: boolean, previewOrigin?: string): { readonly status: string } {
  const parse = (): { readonly status: string; readonly sourceDocument?: unknown; readonly sourceVersion?: string; readonly overlay?: unknown; readonly document?: unknown; readonly presentation?: unknown; readonly version?: string; readonly revision?: number; readonly message?: string } => {
    switch (route.operation) {
      case "overview": {
        const result = parseLocalizationOverviewResult(value);
        // プレビューの枠は鎌倉の Worker のものだけ（CSP の frame-src に足すのもその origin だけ）
        if (result.status === "ready" && result.overview.preview !== null && !isKamakuraLocalizationPreviewFrame(result.overview.preview.frameUrl, previewOrigin)) {
          throw new DocumentValidationError("overview.preview.frameUrl", "unexpected preview frame");
        }
        if (!exposeReleasePending && result.status === "ready") {
          const overview = { ...result.overview, release: { ...result.overview.release, pending: null } };
          const redacted = { ...result, overview };
          return redacted;
        }
        return result;
      }
      case "list": case "list-after": return parseLocalizationListResult(value);
      case "item": return parseLocalizationItemResult(value, route.itemKey!);
      case "command": return parseLocalizationCommandResult(value, { itemKey: route.itemKey!, unitId: request.unitId as string });
      case "translate": return parseLocalizationTranslationResult(value);
      case "job": return parseLocalizationJobResult(value, route.jobId!);
      case "catalog": return parseLocalizationCatalogResult(value);
      case "preview": return parseLocalizationPreviewResult(value);
      case "release": {
        const result = parseLocaleReleaseStateResult(value);
        if (!exposeReleasePending && result.status === "ready") {
          const redacted = { ...result, pending: null };
          return redacted;
        }
        return result;
      }
      case "prepare": return parseLocaleReleasePrepareResult(value, request as unknown as LocaleReleasePrepareInput);
      case "apply": return parseLocaleReleaseApplyResult(value, { prepared: null });
      case "settings": return parseLocalizationSettingsResult(value);
      case "upload-intent": return parseKamakuraLocalizationUploadRefusal(value);
      case "editor-site": {
        if (isRecord(value) && (value.status === "forbidden" || value.status === "not_found") && Object.keys(value).length === 1) return { status: value.status };
        return parseKamakuraLocalizationEditorSite(value);
      }
      case "editor-page": {
        if (!isRecord(value)) throw new DocumentValidationError("response", "expected object");
        if (value.status === "forbidden" || value.status === "not_found") {
          if (Object.keys(value).length !== 1) throw new DocumentValidationError("response", "unexpected fields");
          return { status: value.status };
        }
        if (value.status !== "ready" || Object.keys(value).sort().join(",") !== "overlay,sourceDocument,sourceVersion,status,version") {
          throw new DocumentValidationError("response", "unexpected fields");
        }
        const document = value.sourceDocument;
        if (!isRecord(document) || document.schemaVersion !== 1 || document.siteId !== KAMAKURA_EDITOR_SITE_ID || document.pageId !== route.pageId
          || (document.locale !== "ja" && document.locale !== "ja-JP") || !Number.isSafeInteger(document.revision) || (document.revision as number) < 1
          || !Array.isArray(document.body) || typeof document.title !== "string") {
          throw new DocumentValidationError("response.sourceDocument", "unexpected page scope");
        }
        const overlay = parseLocalizationOverlay(value.overlay);
        if (overlay.siteId !== KAMAKURA_EDITOR_SITE_ID || overlay.pageId !== route.pageId || overlay.sourceLocale !== "ja" || overlay.targetLocale !== "en"
          || typeof value.sourceVersion !== "string" || !/^p\.[0-9a-f]{64}$/u.test(value.sourceVersion)
          || typeof value.version !== "string" || !/^l\.[0-9a-f]{64}$/u.test(value.version)) {
          throw new DocumentValidationError("response", "unexpected localization scope");
        }
        return { status: "ready", sourceDocument: document, sourceVersion: value.sourceVersion, overlay, version: value.version };
      }
      case "editor-save": case "editor-command": {
        if (!isRecord(value)) throw new DocumentValidationError("response", "expected object");
        if (value.status === "forbidden" || value.status === "not_found" || value.status === "conflict") {
          if (Object.keys(value).length !== 1) throw new DocumentValidationError("response", "unexpected fields");
          return { status: value.status };
        }
        if (value.status === "invalid") {
          if (Object.keys(value).sort().join(",") !== "message,status" || !isKamakuraCmsLine(value.message, 1000)) throw new DocumentValidationError("response", "unexpected invalid result");
          return { status: "invalid", message: value.message };
        }
        if (typeof value.version !== "string" || !/^l\.[0-9a-f]{64}$/u.test(value.version)) throw new DocumentValidationError("response.version", "unexpected version");
        if (route.operation === "editor-save" && value.status === "saved" && Object.keys(value).sort().join(",") === "revision,status,version"
          && Number.isSafeInteger(value.revision) && (value.revision as number) > 0) return { status: "saved", version: value.version, revision: value.revision as number };
        if (route.operation === "editor-command" && value.status === "applied" && Object.keys(value).sort().join(",") === "status,version") return { status: "applied", version: value.version };
        throw new DocumentValidationError("response", "unexpected editor result");
      }
    }
  };
  const result = parse();
  const expected = result.status === "forbidden" ? 403 : result.status === "not_found" ? 404 : 200;
  if (httpStatus !== expected) throw new DocumentValidationError("response.status", "status does not match the HTTP status");
  return result;
}

function isJsonResponse(response: Response): boolean {
  return response.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

/**
 * プレビューの材料（1 回 2 MiB まで）は確かめずに上限つきでそのまま流す（ブラウザの adapter と画面が W1 の parser で確かめる）。
 * 上限を超えたら途中で切る（ブラウザは JSON を読めず、失敗として扱う）。
 */
function boundedJsonStream(response: Response, maximumBytes: number, failure: (category: KamakuraBridgeFailureCategory, status?: number) => KamakuraBridgeFailureError, onEnd: () => void, controller: AbortController): Response {
  const declared = response.headers.get("Content-Length");
  if (!isJsonResponse(response) || !response.body || (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > maximumBytes))) {
    void response.body?.cancel().catch(() => undefined);
    throw failure("upstream_invalid_response", response.status);
  }
  const reader = response.body.getReader();
  let total = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(streamController) {
      try {
        const chunk = await reader.read();
        if (chunk.done) { streamController.close(); onEnd(); return; }
        total += chunk.value.byteLength;
        if (total > maximumBytes) {
          logKamakuraBridgeFailure(failure("upstream_invalid_response", response.status));
          await reader.cancel("response too large").catch(() => undefined);
          streamController.error(new Error("response too large"));
          onEnd();
          return;
        }
        streamController.enqueue(chunk.value);
      } catch (error) { streamController.error(error); onEnd(); }
    },
    async cancel(reason) { try { await reader.cancel(reason); } finally { controller.abort(); onEnd(); } }
  });
  return new Response(stream, { status: 200, headers: securityHeaders("application/json; charset=utf-8") });
}

/** ETagged reads stay authenticated at the host and pass through as bounded JSON bytes. */
function boundedBridgeJsonStream(
  response: Response,
  maximumBytes: number,
  failure: (category: KamakuraBridgeFailureCategory, status?: number) => KamakuraBridgeFailureError,
  onEnd: () => void,
  controller: AbortController
): Response {
  const declared = response.headers.get("Content-Length");
  if (response.status !== 200 || !isJsonResponse(response) || !response.body
    || (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > maximumBytes))) {
    void response.body?.cancel().catch(() => undefined);
    throw failure("upstream_invalid_response", response.status);
  }
  const reader = response.body.getReader();
  let total = 0, ended = false;
  const finish = () => { if (ended) return; ended = true; onEnd(); };
  const stream = new ReadableStream<Uint8Array>({
    async pull(streamController) {
      try {
        const chunk = await reader.read();
        if (chunk.done) { streamController.close(); finish(); return; }
        total += chunk.value.byteLength;
        if (total > maximumBytes) {
          logKamakuraBridgeFailure(failure("upstream_invalid_response", response.status));
          await reader.cancel("response too large").catch(() => undefined);
          controller.abort();
          streamController.error(new Error("response too large"));
          finish();
          return;
        }
        streamController.enqueue(chunk.value);
      } catch (error) {
        controller.abort();
        streamController.error(error);
        finish();
      }
    },
    async cancel(reason) {
      try { await reader.cancel(reason); }
      finally { controller.abort(); finish(); }
    }
  });
  return new Response(stream, { status: response.status, headers: conditionalJsonHeaders(response) });
}

async function signedKamakuraLocalizationRequest(request: Request, env: Env, identity: BridgeActor, role: Role, route: KamakuraLocalizationRoute): Promise<Response> {
  const supportId = identity.kind === "cli" ? identity.requestId : crypto.randomUUID();
  const spec = KAMAKURA_LOCALIZATION_OPERATIONS[route.operation];
  const operation = spec.log, method = spec.method;
  const raw = await readBoundedBody(request, ["command", "editor-save", "editor-command"].includes(route.operation)
    ? KAMAKURA_LOCALIZATION_LIMITS.commandBodyBytes : KAMAKURA_LOCALIZATION_LIMITS.bodyBytes, identity);
  const { body, values } = kamakuraLocalizationBody(route, raw, { email: identity.email, role });
  const headers = await kamakuraSignedHeaders(env, identity, method, route.upstreamPath, body, supportId, operation);
  const failure = (category: KamakuraBridgeFailureCategory, status?: number) => kamakuraBridgeFailure(supportId, operation, category, status);
  const controller = new AbortController();
  let timedOut = false, streaming = false;
  const abortForRequest = () => controller.abort();
  const abortForTimeout = () => { timedOut = true; controller.abort(); };
  request.signal.addEventListener("abort", abortForRequest, { once: true });
  const timeout = setTimeout(abortForTimeout, spec.long ? KAMAKURA_RELEASE_TIMEOUT_MILLISECONDS : EDITOR_TIMEOUT_MILLISECONDS);
  const cleanup = () => { clearTimeout(timeout); request.signal.removeEventListener("abort", abortForRequest); };
  const read = async (response: Response, limit: number): Promise<unknown> => {
    try { return await readBoundedResponse(response, limit); }
    catch { throw failure(timedOut ? "service_binding_timeout" : "upstream_invalid_response", response.status); }
  };
  const checked = (status: number, parse: () => unknown): Response => {
    try { return json(parse(), status); }
    catch (error) { throw failure(error instanceof DocumentValidationError ? "upstream_contract_invalid" : "bridge_processing_failed", status); }
  };
  const discard = async (response: Response) => { try { await response.body?.cancel(); } catch { /* 本文は使わない */ } };
  try {
    const previewOrigin = kamakuraCliPreviewOrigin(env, identity);
    const uploadOrigin = kamakuraUploadOrigin(env, identity, previewOrigin);
    const upstream = new Request(`${previewOrigin ?? KAMAKURA_EDITOR_UPSTREAM_ORIGIN}${route.upstreamPath}`, {
      method, cache: "no-store", redirect: "manual", signal: controller.signal, headers, body: body.slice().buffer
    });
    let response: Response;
    try { response = await env.KAMAKURA_SITE.fetch(upstream); }
    catch { throw failure(timedOut ? "service_binding_timeout" : "service_binding_failed"); }
    const status = response.status;
    if (status >= 300 && status < 400) throw failure("upstream_redirect_rejected", status);
    if (status === 401) throw failure("upstream_auth_rejected", status);
    if (status === 429) throw failure("upstream_rate_limited", status);
    if (status >= 500) throw failure("upstream_server_error", status);
    if (status === 200 && route.operation === "preview") {
      const streamed = boundedJsonStream(response, KAMAKURA_LOCALIZATION_LIMITS.previewResponseBytes, failure, cleanup, controller);
      streaming = true;
      return streamed;
    }
    if (status === 201 && route.operation === "upload-intent") {
      const value = await read(response, KAMAKURA_LOCALIZATION_LIMITS.bodyBytes);
      return checked(201, () => parseKamakuraLocalizationUploadIntent(value, uploadOrigin));
    }
    if (status === 200 || status === 403 || status === 404) {
      // 契約の結果は本文に status がある。経路の誤り（{ error }）や JSON でない 404 は契約の結果ではない
      const limit = route.operation === "upload-intent" ? KAMAKURA_LOCALIZATION_LIMITS.bodyBytes : KAMAKURA_LOCALIZATION_LIMITS.responseBytes;
      let value: unknown = null;
      if (status !== 404 || isJsonResponse(response)) value = await read(response, limit);
      else await discard(response);
      if (isRecord(value) && Object.hasOwn(value, "status")) return checked(status, () => kamakuraLocalizationResult(route, values, value, status, true, previewOrigin));
      if (status === 404) {
        // 概要は画面が最初に読む。ここが経路ごと無いのは、鎌倉の Worker の翻訳の API がまだ配備されていない
        if (route.operation === "overview") throw failure("localization_endpoint_missing", status);
        return json({ error: "not_found" }, 404);
      }
      throw failure(status === 403 ? "upstream_auth_rejected" : "upstream_contract_invalid", status);
    }
    if (status === 409) { await discard(response); return json({ error: "conflict" }, 409); }
    if ((status === 413 || status === 415) && route.operation === "upload-intent") { await discard(response); return json({ error: "image_rejected" }, status); }
    if (status === 400 || status === 413 || status === 415) { await discard(response); return json({ error: "invalid_request" }, 400); }
    await discard(response);
    throw failure(status >= 200 && status < 300 ? "upstream_contract_invalid" : "upstream_unexpected_4xx", status);
  } catch (error) {
    if (error instanceof KamakuraBridgeFailureError) throw error;
    throw failure("bridge_processing_failed");
  } finally { if (!streaming) cleanup(); }
}

/**
 * `/api/projects/project-kamakura/sites/kamakura/localization/*`。鎌倉以外は 404。要求ごとに D1 の owner / editor を確かめ、
 * その役割を actor の role として上流へ渡す（できる操作は鎌倉の Worker が役割から決め、書き込みでも確かめる）。
 */
async function kamakuraLocalizationApi(request: Request, env: Env, identity: AccessIdentity, url: URL, projectId: string, siteId: string, action: string): Promise<Response> {
  if (projectId !== KAMAKURA_EDITOR_PROJECT_ID || siteId !== KAMAKURA_EDITOR_SITE_ID) return json({ error: "not_found" }, 404);
  if (url.href.includes("?")) return json({ error: "invalid_request" }, 400);
  const route = kamakuraLocalizationRoute(action, request.method);
  if (route === null) return json({ error: "not_found" }, 404);
  if (route === "method_not_allowed") return json({ error: "method_not_allowed" }, 405);
  const role = await editorRole(env, identity, projectId, siteId);
  if (!role) return json({ error: "forbidden" }, 403);
  try { return await signedKamakuraLocalizationRequest(request, env, identity, role, route); }
  catch (error) {
    if (error instanceof AuthenticationError) return json({ error: "invalid_request" }, 400);
    throw error;
  }
}

async function editorApi(request: Request, env: Env, identity: AccessIdentity, url: URL, projectId: string, siteId: string, action: string, timing: StudioRequestTiming): Promise<Response> {
  if (!isKamakuraProject(projectId, siteId)) return json({ error: "not_found" }, 404);
  try {
    if (action === KAMAKURA_EDITING_API_EDITOR_PREFIX || action.startsWith(`${KAMAKURA_EDITING_API_EDITOR_PREFIX}/`)) {
      const path = action.slice(KAMAKURA_EDITING_API_EDITOR_PREFIX.length);
      const needsRole = path === EDITING_DISCOVERY_PATH || EDITING_LOCALIZATION_ROUTE.test(path);
      const permission = await measureRequest(timing, "d1", async () => {
        const role = needsRole ? await editorRole(env, identity, projectId, siteId) : undefined;
        const allowed = needsRole ? role !== null && role !== undefined : await editorMember(env, identity, projectId, siteId);
        return { role, allowed };
      });
      if (!permission.allowed) return json({ error: "forbidden" }, 403);
      return await signedKamakuraEditingApiRequest(request, env, identity, url, action, permission.role ?? undefined, undefined, timing);
    }
    if (url.href.includes("?")) return json({ error: "invalid_request" }, 400);
    const assetId = /^\/editor\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/preview$/iu.exec(action)?.[1];
    if (assetId) {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
      if (!await editorMember(env, identity, projectId, siteId)) return json({ error: "forbidden" }, 403);
      return await signedKamakuraAssetPreview(request, env, identity, assetId);
    }
    const route = kamakuraEditorRoute(action, request.method);
    if (route === null) return json({ error: "not_found" }, 404);
    if (route === "method_not_allowed") return json({ error: "method_not_allowed" }, 405);
    if (!await editorMember(env, identity, projectId, siteId)) return json({ error: "forbidden" }, 403);
    return await signedKamakuraEditorRequest(request, env, identity, route);
  } catch (error) {
    if (error instanceof AuthenticationError) return json({ error: "invalid_request" }, 400);
    throw error;
  }
}

/**
 * studio/build.mjs が版付きの場所（assets/fonts/<名前>-<版>/）に置く Web フォントと、中身の hash を名前に持つその @font-face の CSS。
 * 同じ URL の中身は変わらないので、ほかの静的応答（no-store）と違ってブラウザに 1 年持たせる。Access の内側の応答なので共有の cache には置かせない（private）。
 */
const VERSIONED_FONT_PATH = /^\/assets\/fonts\/(?:[a-z0-9-]+-\d+\.\d+\.\d+\/[a-z0-9-]+\.woff2|fonts-[0-9a-f]{12}\.css)$/u;
/** build が内容 hash を付ける entry の JS/CSS と esbuild の遅延 chunk。hash なしの名前は長期 cache しない。 */
const VERSIONED_CODE_ASSET_PATH = /^\/assets\/(?:app-[0-9a-f]{12}\.js|(?:studio|project-view|collection|localization)-[0-9a-f]{12}\.css|chunks\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.js)$/u;
const VERSIONED_FONT_CACHE = "private, max-age=31536000, immutable";

async function withStudioUploadOriginMeta(response: Response, uploadOrigin: string | undefined): Promise<Response> {
  const contentType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!uploadOrigin || response.status !== 200 || contentType !== "text/html") return response;
  const html = await response.text();
  const meta = `<meta name="niho-studio-upload-origin" content="${uploadOrigin}">`;
  const head = /<head\b[^>]*>/iu;
  let body = html.replace(head, (tag) => `${tag}${meta}`);
  if (body === html) body = html.replace(/<html\b[^>]*>/iu, (tag) => `${tag}<head>${meta}</head>`);
  if (body === html) return new Response(html, { status: response.status, statusText: response.statusText, headers: response.headers });
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  headers.delete("Content-Encoding");
  headers.delete("Content-MD5");
  headers.delete("ETag");
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

function withStaticSecurity(response: Response, editor = false, connectOrigins: readonly string[] = [], fontSources: readonly string[] = [], scriptSources: readonly string[] = [], frameSources: readonly string[] = []): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  const connectSrc = `connect-src 'self'${connectOrigins.map((origin) => ` ${origin}`).join("")};`;
  // editor は自分のプレビュー枠（'self'）と接続先、Dashboard はサイト側の管理画面の origin だけを枠に許す
  const frames = editor ? ["'self'", ...frameSources] : frameSources;
  // index.html の読込失敗を読み直す inline script（build が hash を埋める）。
  const loadRetry = typeof __STUDIO_LOAD_RETRY_SCRIPT_SOURCE__ === "string" ? [__STUDIO_LOAD_RETRY_SCRIPT_SOURCE__] : [];
  headers.set("Content-Security-Policy", `default-src 'none'; script-src 'self'${[...scriptSources, ...loadRetry].map((source) => ` ${source}`).join("")}; style-src 'self'` + (editor ? " 'unsafe-inline'" : "") + "; img-src 'self' https:; " + connectSrc + ` font-src 'self'${fontSources.map((source) => ` ${source}`).join("")};` + (frames.length ? ` frame-src ${frames.join(" ")};` : "") + " frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function membershipMutation(request: Request, env: Env, identity: AccessIdentity, projectId: string, siteId: string, action: string, body: Record<string, unknown>): Promise<Response> | null {
  switch (action) {
    case "/invitations": return createInvitation(request, env, identity, projectId, siteId, body);
    case "/invitations/revoke": return revokeInvitation(env, identity, projectId, siteId, body);
    case "/members/role": return changeMemberRole(env, identity, projectId, siteId, body);
    case "/members/remove": return removeMember(env, identity, projectId, siteId, body);
    default: return null;
  }
}

/** サイト分析（GA4 / Search Console）。membership・owner 判定と他サイトのデータを混ぜないガードは site-analytics-host.ts。 */
async function siteAnalyticsHttp(request: Request, env: Env, identity: AccessIdentity, url: URL, projectId: string, siteId: string, path: string): Promise<Response> {
  const route = siteAnalyticsRoute(request.method, path);
  if (route === "not_found") return json({ error: "not_found" }, 404);
  if (route === "method_not_allowed") return json({ error: "method_not_allowed" }, 405);
  let body: Record<string, unknown> | null = null;
  if (route.method === "POST") {
    try { body = await enforceMutationBoundary(request); }
    catch { return json({ error: "invalid_request" }, 400); }
  }
  const result = await siteAnalyticsApi(env, { subject: identity.subject }, projectId, siteId, route, { query: url.searchParams, body });
  return json(result.body, result.status);
}

async function archivedProject(db: D1Database, projectId: string): Promise<boolean> {
  const archived = await db.prepare("SELECT 1 AS archived FROM projects WHERE id = ?1 AND archived_at IS NOT NULL")
    .bind(projectId).first<{ archived: number }>();
  return archived?.archived === 1;
}

async function scopedApi(request: Request, env: Env, identity: AccessIdentity, url: URL, timing: StudioRequestTiming,
  afterPublish?: AfterPublish): Promise<Response | null> {
  const match = /^\/api\/projects\/([A-Za-z][A-Za-z0-9_-]{0,79})\/sites\/([A-Za-z][A-Za-z0-9_-]{0,79})(\/[^?]*)?$/u.exec(url.pathname);
  if (!match) return null;
  const projectId = match[1]!;
  const siteId = match[2]!;
  const action = match[3] ?? "";
  if (await archivedProject(env.DB, projectId)) return json({ error: "not_found" }, 404);
  if (action === "/editor" || action.startsWith("/editor/")) {
    const origin = publicSitesOrigin(env.PUBLIC_SITES_ORIGIN);
    if (origin && origin !== url.origin) {
      const managed = await managedRegistration(env.DB, projectId, siteId);
      if (managed) {
        if (action === "/editor/public-domain-status") return managedDomainStatus(request, env.DB, { subject: identity.subject, email: identity.email, cli: false }, projectId, siteId, origin);
        if (action === "/editor/forms-test") return managedFormsTest(request, env, { subject: identity.subject, email: identity.email, cli: false }, projectId, siteId, origin);
        return managedEditorOperation(request, env.DB, { subject: identity.subject, email: identity.email, cli: false }, projectId, siteId, action, origin,
          env.CMS_OBJECTS ? new CmsStore(env.DB, env.CMS_OBJECTS, undefined, origin, env.PUBLIC_IMAGE_RESIZING === "cloudflare", afterPublish,
            env.PUBLIC_SLASHLESS_ROOT_URL) : undefined);
      }
    }
  }
  if (action.startsWith("/cms/v2/")) {
    if (!env.CMS_OBJECTS) return json({ error: "not_found" }, 404);
    return managedCmsApi(request, cmsStore(env, identity, afterPublish),
      { projectId, siteId, actor: { id: identity.subject, cli: false } }, action.slice("/cms/v2/".length), 2);
  }
  if (action === "/cms" || action.startsWith("/cms/")) return kamakuraCmsApi(request, env, identity, url, projectId, siteId, action.slice("/cms".length));
  if (action === "/localization" || action.startsWith("/localization/")) return kamakuraLocalizationApi(request, env, identity, url, projectId, siteId, action.slice("/localization".length));
  if (action.startsWith("/analytics/")) return siteAnalyticsHttp(request, env, identity, url, projectId, siteId, action.slice("/analytics".length));
  if (action === "/editor" || action.startsWith("/editor/")) return editorApi(request, env, identity, url, projectId, siteId, action, timing);
  if (action === "/editor-staging" || action.startsWith("/editor-staging/")) return json({ error: "not_found" }, 404);
  if (request.method === "GET") {
    if (action === "/dashboard") return dashboard(env, identity, projectId, siteId);
    if (action === "/membership") return membershipAdministration(env, identity, projectId, siteId);
    if (action === "/site-admin") return siteAdminApi(env, identity, projectId, siteId);
    return json({ error: "not_found" }, 404);
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  let body: Record<string, unknown>;
  try { body = await enforceMutationBoundary(request); }
  catch { return json({ error: "invalid_request" }, 400); }
  try {
    if (action === "/invitations/preview") return await invitationPreview(env, identity, projectId, siteId, body);
    if (action === "/invitations/accept") return await acceptInvitation(env, identity, projectId, siteId, body);
    return await membershipMutation(request, env, identity, projectId, siteId, action, body) ?? json({ error: "not_found" }, 404);
  } catch (error) {
    if (error instanceof InvalidInputError) return json({ error: "invalid_request" }, 400);
    throw error;
  }
}

// The delegator must still be an owner of the exact project and site on every request.
const ACTIVE_CLI_GRANTS = `
  FROM studio_cli_grants AS g
  JOIN project_members AS m
    ON m.project_id = g.project_id AND m.access_subject = g.delegated_by_subject AND m.role = 'owner'
  JOIN sites AS s ON s.project_id = g.project_id AND s.id = g.site_id
 WHERE g.client_id = ?1 AND g.project_id = ?2 AND g.site_id = ?3 AND (g.expires_at IS NULL OR g.expires_at > unixepoch())
`;

const KAMAKURA_MACHINE_OPERATIONS: Readonly<Record<string, EditingCapability>> = {
  "pages.catalog": "pages.read",
  "pages.read": "pages.read",
  "pages.save": "pages.edit",
  "pages.apply": "pages.edit",
  "pages.release-plan": "pages.publish",
  "pages.release": "pages.publish",
  "cms.schema": "cms.read",
  "cms.list": "cms.read",
  "cms.read": "cms.read",
  "cms.create": "cms.edit",
  "cms.save": "cms.edit",
  "cms.publish-plan": "cms.publish",
  "cms.publish": "cms.publish",
  "cms.operation-status": "cms.read"
};

async function kamakuraMachineEditingApi(request: Request, env: Env, url: URL, identity: ServiceIdentity, timing: StudioRequestTiming): Promise<Response> {
  const suffix = url.pathname.slice(KAMAKURA_EDITING_API_PATH_PREFIX.length);
  const discovery = suffix === EDITING_DISCOVERY_PATH;
  const operation = /^\/sites\/kamakura\/operations\/([^/]+)/u.exec(suffix)?.[1];
  const capability = operation && Object.hasOwn(KAMAKURA_MACHINE_OPERATIONS, operation) ? KAMAKURA_MACHINE_OPERATIONS[operation] : undefined;
  if (!discovery && !capability) return json({ error: "not_found" }, 404);
  const scope = [identity.clientId, KAMAKURA_EDITOR_PROJECT_ID, KAMAKURA_EDITOR_SITE_ID] as const;
  const capabilities = await measureRequest(timing, "d1", async (): Promise<readonly EditingCapability[] | null> => {
    if (capability === undefined) {
      const grants = await env.DB.prepare(`SELECT g.capability ${ACTIVE_CLI_GRANTS} ORDER BY g.capability`)
        .bind(...scope).all<{ capability: EditingCapability }>();
      const supported = new Set(Object.values(KAMAKURA_MACHINE_OPERATIONS));
      const result = (grants.results ?? []).map((grant) => grant.capability).filter((grant) => supported.has(grant));
      return result.length ? result : null;
    }
    const grant = await env.DB.prepare(`SELECT 1 AS allowed ${ACTIVE_CLI_GRANTS} AND g.capability = ?4 LIMIT 1`)
      .bind(...scope, capability).first<{ allowed: number }>();
    return grant?.allowed === 1 ? [capability] : null;
  });
  if (!capabilities) return json({ error: "forbidden" }, 403);

  const actor: CliActor = {
    kind: "cli", subject: `${CLI_SUBJECT_PREFIX}${identity.clientId}`,
    email: `cli-${identity.clientId}@studio.invalid`, requestId: crypto.randomUUID()
  };
  try {
    return await signedKamakuraEditingApiRequest(request, env, actor, url, `${KAMAKURA_EDITING_API_EDITOR_PREFIX}${suffix}`, undefined, capabilities, timing);
  } catch (error) {
    if (error instanceof AuthenticationError) return json({ error: "invalid_request" }, 400);
    throw error;
  }
}

async function managedCliPublicSettings(
  request: Request, db: D1Database, actor: ManagedActor, projectId: string, siteId: string, origin: string
): Promise<Response> {
  type SettingsPart = "domain" | "origins";
  type Domain = { domain: string | null; pathPrefix: string; noindex: boolean; version: string };
  type MapValue = { tileUrl: unknown; attribution: unknown; attributionUrl: unknown };
  type Origins = { settings: { frameOrigins: string[]; resourceOrigins: string[]; scriptOrigins: string[]; connectOrigins: string[]; forms?: { notifyEmails: string[] };
    map?: { tileUrl: string; attribution: string; attributionUrl?: string } }; version: string };
  const mapValue = (map: Partial<MapValue> | undefined): MapValue =>
    ({ tileUrl: map?.tileUrl ?? null, attribution: map?.attribution ?? null, attributionUrl: map?.attributionUrl ?? null });
  let domainEdit: Record<string, unknown> | undefined;
  let originsEdit: Record<string, unknown> | undefined;
  // フォームの通知先（#731）。版は origins と同じ公開設定の版。
  let formsEdit: { notifyEmails: unknown[]; version: string } | undefined;
  // 地図の画像の配信元（#969）。版は origins と同じ公開設定の版。3つとも null で既定に戻す。
  let mapEdit: { value: MapValue; version: string } | undefined;
  if (request.method === "PUT") {
    try {
      const input = await enforceMutationBoundary(request, !actor.cli);
      const { domain, origins, forms, map } = input;
      if (!Object.keys(input).length || Object.keys(input).some((key) => !["domain", "origins", "forms", "map"].includes(key))) throw new InvalidInputError("unexpected public settings fields");
      if (map !== undefined) {
        if (!isRecord(map) || !isEditingApiVersion(map.version)
          || [map.tileUrl, map.attribution, map.attributionUrl].some((value) => value !== null && typeof value !== "string")) throw new InvalidInputError("invalid map snapshot");
        exactKeys(map, ["tileUrl", "attribution", "attributionUrl", "version"]);
        mapEdit = { value: mapValue(map), version: map.version };
      }
      if (forms !== undefined) {
        if (!isRecord(forms) || !isEditingApiVersion(forms.version) || !Array.isArray(forms.notifyEmails)) throw new InvalidInputError("invalid forms snapshot");
        exactKeys(forms, ["notifyEmails", "version"]);
        formsEdit = { notifyEmails: forms.notifyEmails, version: forms.version };
      }
      if (domain !== undefined) {
        if (!isRecord(domain) || !isEditingApiVersion(domain.version) || (domain.hostname !== null && typeof domain.hostname !== "string")
          || typeof domain.noindex !== "boolean" || domain.pathPrefix !== undefined && typeof domain.pathPrefix !== "string") throw new InvalidInputError("invalid domain snapshot");
        exactKeys(domain, domain.pathPrefix === undefined ? ["hostname", "noindex", "version"] : ["hostname", "pathPrefix", "noindex", "version"]);
        domainEdit = domain;
      }
      if (origins !== undefined) {
        if (!isRecord(origins) || !isEditingApiVersion(origins.version)
          || !Array.isArray(origins.frameOrigins) || !Array.isArray(origins.resourceOrigins)
          || origins.scriptOrigins !== undefined && !Array.isArray(origins.scriptOrigins)
          || origins.connectOrigins !== undefined && !Array.isArray(origins.connectOrigins)) throw new InvalidInputError("invalid origins snapshot");
        exactKeys(origins, origins.scriptOrigins === undefined && origins.connectOrigins === undefined
          ? ["frameOrigins", "resourceOrigins", "version"]
          : ["frameOrigins", "resourceOrigins", "scriptOrigins", "connectOrigins", "version"]);
        originsEdit = origins;
      }
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof InvalidInputError) return json({ error: "invalid_request" }, 400);
      throw error;
    }
  }

  const headers = new Headers(request.headers);
  headers.delete("Content-Length");
  const run = (part: SettingsPart, input?: Record<string, unknown>) => managedEditorOperation(new Request(request.url, {
    method: input ? "POST" : "GET", headers, signal: request.signal, ...(input ? { body: JSON.stringify(input) } : {})
  }), db, actor, projectId, siteId, part === "domain" ? "/editor/public-domain" : "/editor/public-settings", origin);
  const [domainResponse, originsResponse] = await Promise.all([run("domain"), run("origins")]);
  if (!domainResponse.ok) return domainResponse;
  if (!originsResponse.ok) return originsResponse;
  let domain = await domainResponse.json() as Domain;
  let origins = await originsResponse.json() as Origins;
  if (domainEdit && domainEdit.version !== domain.version) return json({ error: "conflict", part: "domain" }, 409);
  if (originsEdit && originsEdit.version !== origins.version) return json({ error: "conflict", part: "origins" }, 409);
  if (formsEdit && formsEdit.version !== origins.version) return json({ error: "conflict", part: "forms" }, 409);
  if (mapEdit && mapEdit.version !== origins.version) return json({ error: "conflict", part: "map" }, 409);

  let domainSaved = false;
  if (domainEdit && (domainEdit.hostname !== domain.domain || domainEdit.pathPrefix !== undefined && domainEdit.pathPrefix !== domain.pathPrefix || domainEdit.noindex !== domain.noindex)) {
    // Preserve omission for the domain API, which compares normalized hostnames.
    const response = await run("domain", { domain: domainEdit.hostname,
      ...(Object.hasOwn(domainEdit, "pathPrefix") ? { pathPrefix: domainEdit.pathPrefix } : {}),
      noindex: domainEdit.noindex, expectedVersion: domainEdit.version });
    if (!response.ok) return response;
    domain = await response.json() as Domain;
    domainSaved = true;
  }
  const originsChanged = !!originsEdit && (JSON.stringify(originsEdit.frameOrigins) !== JSON.stringify(origins.settings.frameOrigins)
    || JSON.stringify(originsEdit.resourceOrigins) !== JSON.stringify(origins.settings.resourceOrigins)
    || originsEdit.scriptOrigins !== undefined && JSON.stringify(originsEdit.scriptOrigins) !== JSON.stringify(origins.settings.scriptOrigins)
    || originsEdit.connectOrigins !== undefined && JSON.stringify(originsEdit.connectOrigins) !== JSON.stringify(origins.settings.connectOrigins));
  const formsChanged = !!formsEdit && JSON.stringify(formsEdit.notifyEmails) !== JSON.stringify(origins.settings.forms?.notifyEmails ?? []);
  const mapChanged = !!mapEdit && JSON.stringify(mapEdit.value) !== JSON.stringify(mapValue(origins.settings.map));
  if (originsChanged || formsChanged || mapChanged) {
    try {
      const response = await run("origins", { settings: {
        frameOrigins: originsEdit?.frameOrigins ?? origins.settings.frameOrigins, resourceOrigins: originsEdit?.resourceOrigins ?? origins.settings.resourceOrigins,
        scriptOrigins: originsEdit?.scriptOrigins ?? origins.settings.scriptOrigins,
        connectOrigins: originsEdit?.connectOrigins ?? origins.settings.connectOrigins,
        ...(formsEdit ? { forms: { notifyEmails: formsEdit.notifyEmails } } : {}),
        ...(mapEdit ? { map: mapEdit.value } : {})
      }, expectedVersion: originsEdit?.version ?? formsEdit?.version ?? mapEdit!.version });
      if (!response.ok) {
        if (!domainSaved) return response;
        const failure = await response.json() as { error: string };
        return json({ error: "partial_save", saved: "domain", failed: "origins", cause: failure.error }, response.status);
      }
      origins = await response.json() as Origins;
    } catch (error) {
      if (!domainSaved) throw error;
      return json({ error: "partial_save", saved: "domain", failed: "origins", cause: "internal_error" }, 503);
    }
  }
  return json({
    domain: { hostname: domain.domain, pathPrefix: domain.pathPrefix, noindex: domain.noindex, version: domain.version },
    origins: { frameOrigins: origins.settings.frameOrigins, resourceOrigins: origins.settings.resourceOrigins,
      scriptOrigins: origins.settings.scriptOrigins, connectOrigins: origins.settings.connectOrigins, version: origins.version },
    forms: { notifyEmails: origins.settings.forms?.notifyEmails ?? [], version: origins.version },
    map: { ...mapValue(origins.settings.map), version: origins.version }
  });
}

/** 保存済みの独自ドメインの接続状態（#967）。owner の公開設定の読取りで権限を確かめ、保存済みの host と公開パスだけに問い合わせる。 */
async function managedDomainStatus(request: Request, db: D1Database, actor: ManagedActor, projectId: string, siteId: string, origin: string): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const current = await managedEditorOperation(request, db, actor, projectId, siteId, "/editor/public-domain", origin);
  if (!current.ok) return current;
  const { domain, pathPrefix } = await current.json() as { domain: string | null; pathPrefix: string };
  return json({ domain, pathPrefix, ...(domain === null ? { state: "none", forms: null } : await probePublicDomain({ hostname: domain, pathPrefix })) });
}

/**
 * フォームの通知先へ、決まった文面の確認メールを送る（#731）。保存済みの通知先を使い、owner の公開設定の読取りで権限を確かめる。
 * 返信先も付けて、公開ページの送信と同じ形で送れることを確かめる。
 */
async function managedFormsTest(request: Request, env: Env, actor: ManagedActor, projectId: string, siteId: string, origin: string): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  try { await enforceMutationBoundary(request, !actor.cli); } catch (error) {
    if (error instanceof AuthenticationError || error instanceof InvalidInputError) return json({ error: "invalid_request" }, 400);
    throw error;
  }
  const headers = new Headers(request.headers);
  headers.delete("Content-Length");
  const current = await managedEditorOperation(new Request(request.url, { method: "GET", headers, signal: request.signal }), env.DB, actor, projectId, siteId, "/editor/public-settings", origin);
  if (!current.ok) return current;
  const { settings } = await current.json() as { settings: ManagedPublicPolicy };
  const recipients = settings.forms?.notifyEmails ?? [];
  if (!recipients.length) return json({ error: "forms_not_configured" }, 409);
  if (!env.EMAIL) return json({ error: "email_not_configured" }, 503);
  const mail = managedFormTestNotification(settings.seo.siteName ?? "", new Date());
  try {
    for (const to of recipients) await env.EMAIL.send({ to, from: STUDIO_INVITATION_FROM, replyTo: recipients[0]!, ...mail });
  } catch {
    // 宛先と送信の API の詳細はログに出さない。
    return json({ error: "delivery_failed" }, 503);
  }
  return json({ status: "sent", recipients: recipients.length });
}

async function studioEditingApi(request: Request, env: Env, url: URL, timing: StudioRequestTiming, afterPublish?: AfterPublish): Promise<Response> {
  const match = /^\/api\/edit\/(v1|v2)\/sites\/([A-Za-z][A-Za-z0-9_-]{0,79})\/(capabilities|operations\/((?:cms|pages)\.[^?]+|site\.(?:seo|redirects|public|identity)\.(?:read|save)|site\.forms\.test|site\.domain\.status|site\.scripts\.(?:upload|read\/[a-f0-9]{64})|site\.styles\.(?:read|edit|publish)|site\.live-preview\.(?:read|issue|disable)|site\.publication-(?:changes|history|rollback|preview)|site\.publish|site\.migration-import(?:\/[a-f0-9]{64})?|assets\.(?:resolve|list|upload)|assets\.update\/studio-upload\/img_[a-z0-9]{24}))$/u.exec(url.pathname);
  if (!match) return json({ error: "not_found" }, 404);
  let identity: AccessIdentity | ServiceIdentity;
  const accessToken = request.headers.get("cf-access-token");
  try {
    identity = await measureRequest(timing, "auth", () => authenticate(request, env, accessToken ?? undefined));
    if (accessToken !== null && identity.kind !== "human") throw new AuthenticationError("wrong Access identity for route");
  } catch (error) {
    if (error instanceof AuthenticationError) return json({ error: "authentication_required" }, 401);
    throw error;
  }
  const [, version, siteId, path, operation] = match;
  const siteIdentity = /^site\.identity\.(read|save)$/u.exec(operation ?? "");
  if (version === "v2" && siteIdentity) {
    const saving = siteIdentity[1] === "save", method = saving ? "PUT" : "GET";
    if (request.method !== method || url.search) return json({ error: "invalid_request" }, 400);
    if (saving && identity.kind === "human" && accessToken === null
      && (request.headers.get("Origin") !== url.origin || request.headers.get("Sec-Fetch-Site") !== "same-origin")) return json({ error: "invalid_request" }, 400);
    const registration = await env.DB.prepare(`SELECT site.project_id, project.archived_at
      FROM sites AS site JOIN projects AS project ON project.id = site.project_id WHERE site.id = ?1`)
      .bind(siteId).first<{ project_id: string; archived_at: number | null }>();
    if (!registration) return json({ error: "forbidden" }, 403);
    if (registration.archived_at !== null) return json({ error: "not_found" }, 404);
    const capability = saving ? "site.settings.write" : "site.settings.read";
    let subject = identity.kind === "human" ? identity.subject : "";
    if (identity.kind === "service") {
      const grant = await env.DB.prepare(`SELECT g.delegated_by_subject ${ACTIVE_CLI_GRANTS}
        AND g.capability = ?4 LIMIT 1`)
        .bind(identity.clientId, registration.project_id, siteId, capability).first<{ delegated_by_subject: string }>();
      if (!grant) return json({ error: "forbidden" }, 403);
      subject = grant.delegated_by_subject;
    }
    const actor: ManagedActor = { subject, email: identity.kind === "human" ? identity.email : `cli-${identity.clientId}@studio.invalid`,
      ...(identity.kind === "service" ? { cliClientId: identity.clientId } : {}), cli: identity.kind === "service" || accessToken !== null };
    return managedProjectIdentityOperation(request, env.DB, actor, registration.project_id, siteId!, saving ? "save" : "read");
  }
  if (version === "v1" && siteId === KAMAKURA_EDITOR_SITE_ID && identity.kind === "service") {
    if (await archivedProject(env.DB, KAMAKURA_EDITOR_PROJECT_ID)) return json({ error: "not_found" }, 404);
    return kamakuraMachineEditingApi(request, env, url, identity, timing);
  }
  const registration = await env.DB.prepare(`SELECT s.project_id, p.archived_at
    FROM sites AS s JOIN managed_sites AS ms ON ms.site_id = s.id JOIN projects AS p ON p.id = s.project_id
    WHERE s.id = ?1`).bind(siteId).first<{ project_id: string; archived_at: number | null }>();
  if (!registration) return json({ error: "forbidden" }, 403);
  if (registration.archived_at !== null) return json({ error: "not_found" }, 404);
  const actor: CmsActor = identity.kind === "service" ? { id: `${CLI_SUBJECT_PREFIX}${identity.clientId}`, clientId: identity.clientId, cli: true }
    : { id: identity.subject, cli: accessToken !== null };
  const scope = { actor, siteId: siteId!, projectId: registration.project_id };
  const bridgeIdentity: BridgeActor = identity.kind === "human" ? identity : {
    kind: "cli", subject: `${CLI_SUBJECT_PREFIX}${identity.clientId}`,
    email: `cli-${identity.clientId}@studio.invalid`, requestId: crypto.randomUUID()
  };
  if (version === "v2" && (operation === "site.migration-import" || operation?.startsWith("site.migration-import/"))) {
    let ownerSubject: string, serviceClientId: string | null = null;
    if (identity.kind === "service") {
      const grant = await env.DB.prepare(`SELECT g.delegated_by_subject ${ACTIVE_CLI_GRANTS}
        AND g.capability = 'site.migration-import' LIMIT 1`)
        .bind(identity.clientId, registration.project_id, siteId).first<{ delegated_by_subject: string }>();
      if (!grant) return json({ error: "forbidden" }, 403);
      ownerSubject = grant.delegated_by_subject;
      serviceClientId = identity.clientId;
    } else {
      if (accessToken === null) return json({ error: "forbidden" }, 403);
      ownerSubject = identity.subject;
    }
    const asset = operation.split("/")[1];
    if (!env.CMS_OBJECTS || request.method !== (asset ? "PUT" : "POST") || url.search) return json({ error: "invalid_request" }, 400);
    const previewOrigin = publicSitesOrigin(env.PUBLIC_SITES_PREVIEW_ORIGIN), store = cmsStore(env, bridgeIdentity, afterPublish);
    try {
      const input = asset ? null : await readManagedEditorJson(request, {
        subject: ownerSubject, email: identity.kind === "human" ? identity.email : "", cli: true
      }, SITE_IMPORT_MAX_BYTES);
      if (!asset && !input) return json({ error: "invalid_import" }, 400);
      const result = asset
        ? await managedSiteImportAsset(store, siteId!, registration.project_id, ownerSubject, previewOrigin, request, asset, serviceClientId)
        : await managedSiteImport(store, siteId!, registration.project_id, ownerSubject, previewOrigin, input!, serviceClientId);
      return json(result, !("error" in result) ? 200 : result.error === "invalid_import" ? 400
        : result.error === "verification_target_required" ? 403 : 409);
    } catch (error) {
      if (error instanceof DocumentValidationError) return json({ error: "invalid_import" }, 400);
      throw error;
    }
  }
  const settings = /^site\.(seo|redirects|public)\.(read|save)$/u.exec(operation ?? "");
  const siteScript = /^site\.scripts\.(upload|read\/([a-f0-9]{64}))$/u.exec(operation ?? "");
  const embed = /^pages\.embed-register\/([A-Za-z][A-Za-z0-9_-]{0,79})$/u.exec(operation ?? "");
  const formsTest = operation === "site.forms.test";
  const domainStatus = operation === "site.domain.status";
  if (version === "v2" && siteScript) {
    if (!env.CMS_OBJECTS || request.method !== (siteScript[1] === "upload" ? "POST" : "GET")) return json({ error: "invalid_request" }, 400);
    const capability = siteScript[1] === "upload" ? "site.settings.write" : "site.settings.read";
    let subject = actor.id;
    if (identity.kind === "service") {
      const grant = await env.DB.prepare(`SELECT g.delegated_by_subject ${ACTIVE_CLI_GRANTS} AND g.capability = ?4 LIMIT 1`)
        .bind(identity.clientId, registration.project_id, siteId, capability).first<{ delegated_by_subject: string }>();
      if (!grant) return json({ error: "forbidden" }, 403);
      subject = grant.delegated_by_subject;
    }
    const managedActor: ManagedActor = { subject, email: bridgeIdentity.email,
      ...(identity.kind === "service" ? { cliClientId: identity.clientId } : {}), cli: actor.cli };
    return managedSiteScriptOperation(request, cmsStore(env, bridgeIdentity, afterPublish), managedActor,
      registration.project_id, siteId!, siteScript[2]);
  }
  if (version === "v2" && (settings || embed || formsTest || domainStatus)) {
    const method = embed || formsTest ? "POST" : settings?.[2] === "save" ? "PUT" : "GET";
    if (request.method !== method || url.search) return json({ error: "invalid_request" }, 400);
    if (method !== "GET" && identity.kind === "human" && accessToken === null
      && (request.headers.get("Origin") !== url.origin || request.headers.get("Sec-Fetch-Site") !== "same-origin")) return json({ error: "invalid_request" }, 400);
    const capability = embed ? "pages.edit" : method === "GET" ? "site.settings.read" : "site.settings.write";
    let subject = actor.id;
    if (identity.kind === "service") {
      const grant = await env.DB.prepare(`SELECT g.delegated_by_subject ${ACTIVE_CLI_GRANTS} AND g.capability = ?4 LIMIT 1`)
        .bind(identity.clientId, registration.project_id, siteId, capability).first<{ delegated_by_subject: string }>();
      if (!grant) return json({ error: "forbidden" }, 403);
      subject = grant.delegated_by_subject;
    }
    const managedActor: ManagedActor = { subject, email: bridgeIdentity.email,
      ...(identity.kind === "service" ? { cliClientId: identity.clientId } : {}), cli: actor.cli };
    const projectId = registration.project_id;
    if (embed || formsTest || domainStatus || settings?.[1] === "public") {
      const origin = publicSitesOrigin(env.PUBLIC_SITES_ORIGIN);
      if (!origin || origin === url.origin) return json({ error: "public_origin_must_be_separate" }, 503);
      if (formsTest) return managedFormsTest(request, env, managedActor, projectId, siteId!, origin);
      if (domainStatus) return managedDomainStatus(request, env.DB, managedActor, projectId, siteId!, origin);
      if (embed) return managedEditorOperation(request, env.DB, managedActor, projectId, siteId!, `/editor/${embed[1]}/embed-connection`, origin);
      return managedCliPublicSettings(request, env.DB, managedActor, projectId, siteId!, origin);
    }
    return managedEditorOperation(request, env.DB, managedActor, projectId, siteId!,
      settings?.[1] === "redirects" ? "/editor/redirects" : "/editor/seo-settings", url.origin,
      env.CMS_OBJECTS ? cmsStore(env, bridgeIdentity, afterPublish) : undefined);
  }
  // アップロードした画像の名前・既定の代替テキストの変更（GUI と niho-edit --studio assets-update）。取り込んだ画像は読み取り専用。
  const assetUpdate = operation?.startsWith("assets.update/") ? /^assets\.update\/studio-upload\/(img_[a-z0-9]{24})$/u.exec(operation) : null;
  if (version === "v2" && (operation === "assets.list" || operation === "assets.upload" || assetUpdate)) {
    const origin = publicSitesOrigin(env.PUBLIC_SITES_ORIGIN);
    if (!env.CMS_OBJECTS || !origin) return json({ error: "not_found" }, 404);
    if (request.method !== (operation === "assets.list" ? "POST" : "PUT") || url.search) return json({ error: "invalid_request" }, 400);
    if (identity.kind === "human" && accessToken === null
      && (request.headers.get("Origin") !== url.origin || request.headers.get("Sec-Fetch-Site") !== "same-origin")) return json({ error: "invalid_request" }, 400);
    // 一覧は pages.read、アップロードと名前の変更は pages.edit。grant の種類は増やさない。
    const capability = operation === "assets.list" ? "pages.read" : "pages.edit";
    let subject = actor.id;
    if (identity.kind === "service") {
      const grant = await env.DB.prepare(`SELECT g.delegated_by_subject ${ACTIVE_CLI_GRANTS} AND g.capability = ?4 LIMIT 1`)
        .bind(identity.clientId, registration.project_id, siteId, capability).first<{ delegated_by_subject: string }>();
      if (!grant) return json({ error: "forbidden" }, 403);
      subject = grant.delegated_by_subject;
    }
    const member = await env.DB.prepare(`SELECT 1 AS allowed FROM project_members AS member JOIN sites AS s ON s.project_id = member.project_id
      JOIN managed_sites AS ms ON ms.site_id = s.id WHERE member.access_subject = ?1 AND member.project_id = ?2 AND s.id = ?3
        AND member.role IN ('owner', 'editor')`).bind(subject, registration.project_id, siteId).first<{ allowed: number }>();
    if (!member) return json({ error: "forbidden" }, 403);
    return managedAssetsOperation(request, assetUpdate ? "assets.update" : operation as "assets.list" | "assets.upload", cmsStore(env, bridgeIdentity), siteId!, origin, subject, assetUpdate?.[1]);
  }
  if (!env.CMS_OBJECTS) return json({ error: "not_found" }, 404);
  const store = cmsStore(env, bridgeIdentity, afterPublish);
  if (version === "v1" && (path === "capabilities" || operation === "assets.resolve" || operation?.startsWith("pages.") || operation?.startsWith("site.styles.")
    || operation?.startsWith("site.live-preview.") || operation?.startsWith("site.publication-") || operation === "site.publish")) {
    if (request.method !== "GET" && identity.kind === "human" && accessToken === null &&
      (request.headers.get("Origin") !== url.origin || request.headers.get("Sec-Fetch-Site") !== "same-origin")) return json({ error: "invalid_request" }, 400);
    let serviceGrantCache: Promise<ReadonlyMap<string, string>> | undefined;
    const serviceGrants = () => serviceGrantCache ??= env.DB.prepare(`SELECT g.capability, g.delegated_by_subject ${ACTIVE_CLI_GRANTS} ORDER BY g.capability`)
      .bind(identity.kind === "service" ? identity.clientId : "", registration.project_id, siteId!).all<{ capability: string; delegated_by_subject: string }>()
      .then((result) => new Map((result.results ?? []).map((grant) => [grant.capability, grant.delegated_by_subject])));
    const pageApi = await managedPageEditingApi(request, store, registration.project_id, siteId!, publicSitesOrigin(env.PUBLIC_SITES_ORIGIN), {
      kind: identity.kind === "human" ? "human" : "machine", subject: actor.id, clientKind: "cli"
    }, async (capability) => {
      if (identity.kind === "human") return { subject: identity.subject, email: identity.email, cli: actor.cli };
      if (path === "capabilities") {
        const subject = (await serviceGrants()).get(capability);
        return subject ? { subject, email: "", cli: true, cliClientId: identity.clientId } : null;
      }
      const grant = await env.DB.prepare(`SELECT g.delegated_by_subject ${ACTIVE_CLI_GRANTS} AND g.capability = ?4 LIMIT 1`)
        .bind(identity.clientId, registration.project_id, siteId, capability).first<{ delegated_by_subject: string }>();
      return grant ? { subject: grant.delegated_by_subject, email: "", cli: true, cliClientId: identity.clientId } : null;
    }, { cacheMembership: path === "capabilities",
      ...(env.LIVE_PREVIEW_ORIGIN === undefined ? {} : { livePreviewOrigin: env.LIVE_PREVIEW_ORIGIN }),
      ...(env.LIVE_PREVIEW_SECRET === undefined ? {} : { livePreviewSecret: env.LIVE_PREVIEW_SECRET }) });
    if (path !== "capabilities" || pageApi.status !== 200 && pageApi.status !== 403) return pageApi;
    const pageOperations = pageApi.ok ? (await pageApi.json() as { operations: unknown[] }).operations : [];
    const capabilities = new Set<CmsCapability>();
    if (identity.kind === "service") {
      const grants = await serviceGrants();
      for (const capability of ["cms.read", "cms.edit", "cms.publish"] as const) if (grants.has(capability)) capabilities.add(capability);
    } else {
      for (const capability of ["cms.read", "cms.edit", "cms.publish"] as const) if (await store.site(scope, capability)) capabilities.add(capability);
    }
    const cmsOperations = EDITING_OPERATIONS.filter((entry) => {
      const spec = managedCmsLegacySpec(entry.id);
      return spec !== null && capabilities.has(spec[1]);
    });
    const operations = [...pageOperations, ...cmsOperations];
    return operations.length ? json({ apiVersion: "v1", siteId, operations }) : pageApi;
  }
  return managedCmsApi(request, store, scope, operation ?? "discover", version === "v2" ? 2 : 1);
}

async function studioSignInPage(request: Request, env: Env): Promise<Response> {
  const asset = await env.ASSETS.fetch(new Request(new URL("/sign-in.html", request.url), { method: request.method }));
  if (asset.status !== 200 || !asset.headers.get("Content-Type")?.startsWith("text/html")) {
    return htmlError("ログイン画面を表示できません。時間をおいて再度お試しください。", 503);
  }
  const headers = securityHeaders("text/html; charset=utf-8");
  headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  headers.set("X-Robots-Tag", "noindex");
  return new Response(request.method === "HEAD" ? null : asset.body, { headers });
}

async function handle(request: Request, env: Env, timing: StudioRequestTiming, afterPublish?: AfterPublish): Promise<Response> {
  const url = new URL(request.url);
  const configuredPublicOrigin = publicSitesOrigin(env.PUBLIC_SITES_ORIGIN);
  const liveOrigin = configuredLivePreviewOrigin(env.LIVE_PREVIEW_ORIGIN);
  if (liveOrigin !== null && url.origin === liveOrigin) {
    if (!env.CMS_OBJECTS) return livePreviewNotFound();
    const publicationPreview = await managedPublicationPreviewRequest({ request, db: env.DB, bucket: env.CMS_OBJECTS,
      origin: liveOrigin, secret: env.LIVE_PREVIEW_SECRET,
      render: async (record, path, prefix) => {
        const asset = await publicationPreviewAssetRequest(request, { DB: env.DB, CMS_OBJECTS: env.CMS_OBJECTS! }, { ...record, path });
        if (asset) return asset;
        const page = await prepareManagedPublicationPreviewPage({ store: cmsStore(env, CMS_SCHEDULER_BRIDGE_ACTOR), record, path, origin: liveOrigin });
        if (page.status === "stale") return publicationPreviewStale();
        if (page.status === "failed") return publicationPreviewFailed(page.path, page.message);
        const response = await publicationPreviewManifestRequest(request, { DB: env.DB, CMS_OBJECTS: page.bucket },
          { siteId: record.siteId, slug: record.slug, manifestKey: page.manifestKey, path, prefix });
        if (!response.headers.get("Content-Type")?.startsWith("text/html") || !response.body) return response;
        const html = privateLivePreviewHtml(await response.text(), undefined, { preserveFontLink: true });
        const headers = new Headers(response.headers);
        headers.set("Content-Security-Policy", privateLivePreviewContentSecurityPolicy);
        return new Response(html, { status: response.status, headers });
      }
    });
    if (publicationPreview) return publicationPreview;
    return managedLivePreviewRequest({ request, db: env.DB, origin: liveOrigin, secret: env.LIVE_PREVIEW_SECRET,
      render: (siteId, slug, path, prefix) => renderManagedLivePreviewPage({
        store: cmsStore(env, CMS_SCHEDULER_BRIDGE_ACTOR), siteId, slug, path, prefix, origin: liveOrigin
      }) });
  }
  if (configuredPublicOrigin !== null && url.origin === configuredPublicOrigin) return json({ error: "not_found" }, 404);
  if (url.pathname.startsWith("/api/edit/")) return studioEditingApi(request, env, url, timing, afterPublish);
  const studioLoginNavigation = url.origin === env.STUDIO_ORIGIN && (request.method === "GET" || request.method === "HEAD");
  if (studioLoginNavigation && (url.pathname === "/sign-in/google" || url.pathname === "/sign-in/email")) {
    // このパスの Access アプリの Cookie はログイン直後だけ使う。/projects は Studio 本体の Access セッションを使う。
    const headers = securityHeaders("text/plain; charset=utf-8");
    headers.set("Set-Cookie", `CF_Authorization=; Path=${url.pathname}; Max-Age=0; Secure; HttpOnly`);
    headers.set("Location", "/projects");
    return new Response(null, { status: 303, headers });
  }
  const isApi = url.pathname === "/api" || url.pathname.startsWith("/api/");
  let identity: AccessIdentity;
  try {
    const authenticated = await measureRequest(timing, "auth", () => authenticate(request, env));
    // 配備 smoke の service token には、今回のビルドと照合する版付きコードだけを返す。画面と API は人の Access に限る。
    if (authenticated.kind === "service" && (request.method === "GET" || request.method === "HEAD")
      && VERSIONED_CODE_ASSET_PATH.test(url.pathname)) return staticAsset(request, env, url);
    if (authenticated.kind !== "human") throw new AuthenticationError("human Access identity required");
    identity = authenticated;
  } catch (error) {
    if (!(error instanceof AuthenticationError)) throw error;
    if (studioLoginNavigation && url.pathname === "/") return studioSignInPage(request, env);
    return isApi ? json({ error: "session_expired" }, 401) : htmlError("セッションを確認できません。Cloudflare Access から再度ログインしてください。", 401);
  }

  if (isApi) {
    if (request.method === "GET" && url.pathname === "/api/session") return json({ status: "authenticated", subject: identity.subject, email: identity.email });
    if (request.method === "GET" && url.pathname === "/api/config") {
      const managedProjectsEnabled = !!env.CMS_OBJECTS && configuredPublicOrigin !== null && configuredPublicOrigin !== url.origin;
      return json({ managedProjectsEnabled, canCreateProject: managedProjectsEnabled && studioOperators(env).includes(identity.email),
        publicSitesOrigin: configuredPublicOrigin !== url.origin ? configuredPublicOrigin : null });
    }
    if (url.pathname === "/api/projects") {
      if (request.method === "GET") return directory(env, identity, url.origin);
      if (request.method === "POST") {
        if (!configuredPublicOrigin || !env.CMS_OBJECTS) return json({ error: "managed_sites_unavailable" }, 503);
        if (!studioOperators(env).includes(identity.email)) return json({ error: "project_creation_forbidden" }, 403);
        return createManagedProject(request, new CmsStore(env.DB, env.CMS_OBJECTS), { subject: identity.subject, email: identity.email, cli: false }, configuredPublicOrigin,
          publicSitesOrigin(env.PUBLIC_SITES_PREVIEW_ORIGIN));
      }
      return json({ error: "method_not_allowed" }, 405);
    }
    const scoped = await scopedApi(request, env, identity, url, timing, afterPublish);
    if (scoped) return scoped;
    return json({ error: request.method === "GET" ? "not_found" : "method_not_allowed" }, request.method === "GET" ? 404 : 405);
  }

  if (request.method !== "GET" && request.method !== "HEAD") return htmlError("この操作は利用できません。", 405);
  const shortcut = projectShortcutTarget(url.pathname);
  if (shortcut) {
    const headers = securityHeaders("text/plain; charset=utf-8");
    headers.set("Location", shortcut);
    return new Response(null, { status: 301, headers });
  }
  const projectAlias = parseProjectAliasPath(url.pathname);
  const editorTarget = parseProjectEditorPath(url.pathname);
  const scopedPage = /^\/projects\/([A-Za-z][A-Za-z0-9_-]{0,79})\/sites\/[A-Za-z][A-Za-z0-9_-]{0,79}(?:\/|$)/u.exec(url.pathname);
  const pageProject = projectAlias?.projectId ?? scopedPage?.[1];
  if (pageProject && await archivedProject(env.DB, pageProject)) return htmlError("このページは見つかりません。", 404);
  const kamakuraEditor = editorTarget !== null && isKamakuraProject(editorTarget.projectId, editorTarget.siteId);
  const managedEditor = editorTarget && !kamakuraEditor && configuredPublicOrigin && configuredPublicOrigin !== url.origin
    ? await managedRegistration(env.DB, editorTarget.projectId, editorTarget.siteId)
    : null;
  let managedFontOrigins: readonly string[] = [];
  if (editorTarget && managedEditor && configuredPublicOrigin) {
    if (!await editorMember(env, identity, editorTarget.projectId, editorTarget.siteId)) return htmlError("このページを表示できません。", 403);
    try {
      managedFontOrigins = parseManagedPublicPolicy(JSON.parse(managedEditor.public_policy_json), configuredPublicOrigin,
        { ignoreUnknownKeys: true })?.resourceOrigins ?? [];
    } catch { /* 保存済みの設定を読めない場合も編集画面を返し、外部の書体の取得は許可しない。 */ }
  }
  const isEditor = kamakuraEditor || managedEditor !== null;
  const previewUploadOrigin = studioPreviewUploadOrigin(env);
  const dashboardPage = /^\/projects\/([A-Za-z][A-Za-z0-9_-]{0,79})\/sites\/([A-Za-z][A-Za-z0-9_-]{0,79})(\/cms)?\/?$/u.exec(url.pathname);
  if (url.pathname === "/" || url.pathname === "/projects" || dashboardPage || /^\/projects\/[A-Za-z][A-Za-z0-9_-]{0,79}\/sites\/[A-Za-z][A-Za-z0-9_-]{0,79}\/invite\/?$/u.test(url.pathname) || isEditor || projectAlias !== null) {
    const indexUrl = new URL(typeof __STUDIO_INDEX_PATH__ === "string" ? __STUDIO_INDEX_PATH__ : "/index.html", url);
    // Dashboard は Studio の CMS・翻訳とプレビューを表示する。editor の CSP は別に扱う。
    const dashboardTarget = isEditor ? null : projectAlias ?? (dashboardPage ? { projectId: dashboardPage[1]!, siteId: dashboardPage[2]! } : null);
    const admin = dashboardTarget ? siteAdmin(dashboardTarget.projectId, dashboardTarget.siteId) : null;
    const kamakuraDashboard = dashboardTarget?.projectId === KAMAKURA_CMS_PROJECT_ID && dashboardTarget.siteId === KAMAKURA_CMS_SITE_ID;
    // 鎌倉の CMS・翻訳は常に Studio の画面。直接 PUT と翻訳プレビューの枠だけを許す。
    const dashboardConnect = admin && kamakuraDashboard
      ? previewUploadOrigin
        ? [previewUploadOrigin]
        : [...new Set([KAMAKURA_CMS_UPLOAD_ORIGIN, KAMAKURA_LOCALIZATION_UPLOAD_ORIGIN])]
      : [];
    const dashboardFrames = admin && kamakuraDashboard ? [KAMAKURA_LOCALIZATION_PREVIEW_ORIGIN, KAMAKURA_EDITING_API_ORIGIN] : [];
    const page = await env.ASSETS.fetch(new Request(indexUrl, { method: request.method, headers: request.headers }));
    const pageWithUploadOrigin = request.method === "GET" && (kamakuraEditor || kamakuraDashboard)
      ? await withStudioUploadOriginMeta(page, previewUploadOrigin)
      : page;
    return withStaticSecurity(pageWithUploadOrigin, isEditor,
      kamakuraEditor ? [KAMAKURA_EDITOR_UPSTREAM_ORIGIN, ...(previewUploadOrigin ? [previewUploadOrigin] : [])] : dashboardConnect,
      kamakuraEditor ? [`${KAMAKURA_MEDIA_ORIGIN}/niho-web/fonts/v1/`] : managedFontOrigins,
      kamakuraEditor ? ["https://www.instagram.com/embed.js"] : [],
      kamakuraEditor ? ["https:"] : managedEditor ? [`${NIHO_ORIGIN}/embed/`, ...MANAGED_EDITOR_MAP_FRAME_SOURCES] : dashboardFrames);
  }
  return staticAsset(request, env, url);
}

async function staticAsset(request: Request, env: Env, url: URL): Promise<Response> {
  const asset = withStaticSecurity(await env.ASSETS.fetch(request));
  if (asset.status === 200 && (VERSIONED_FONT_PATH.test(url.pathname) || VERSIONED_CODE_ASSET_PATH.test(url.pathname))) asset.headers.set("Cache-Control", VERSIONED_FONT_CACHE);
  return asset;
}

let configurationReported = false;

function reportConfiguration(env: Env): void {
  if (configurationReported) return;
  configurationReported = true;
  const invalid: string[] = (["DB", "ASSETS", "CMS_OBJECTS", "KAMAKURA_SITE"] as const).filter((name) => !env[name]);
  if (publicSitesOrigin(env.ACCESS_ISSUER) === null) invalid.push("ACCESS_ISSUER");
  if (!validAccessAudience(env.ACCESS_AUDIENCE)) invalid.push("ACCESS_AUDIENCE");
  if (publicSitesOrigin(env.PUBLIC_SITES_ORIGIN) === null) invalid.push("PUBLIC_SITES_ORIGIN");
  if (env.PUBLIC_SITES_PREVIEW_ORIGIN !== undefined && publicSitesOrigin(env.PUBLIC_SITES_PREVIEW_ORIGIN) === null) invalid.push("PUBLIC_SITES_PREVIEW_ORIGIN");
  const livePreviewOrigin = configuredLivePreviewOrigin(env.LIVE_PREVIEW_ORIGIN);
  if (env.LIVE_PREVIEW_ORIGIN !== undefined && (!livePreviewOrigin || livePreviewOrigin === publicSitesOrigin(env.STUDIO_ORIGIN)
    || livePreviewOrigin === publicSitesOrigin(env.PUBLIC_SITES_ORIGIN)
    || livePreviewOrigin === publicSitesOrigin(env.PUBLIC_SITES_PREVIEW_ORIGIN))) invalid.push("LIVE_PREVIEW_ORIGIN");
  if (env.LIVE_PREVIEW_SECRET !== undefined && !/^[\x21-\x7e]{32,512}$/u.test(env.LIVE_PREVIEW_SECRET)
    || livePreviewOrigin !== null && env.LIVE_PREVIEW_SECRET === undefined) invalid.push("LIVE_PREVIEW_SECRET");
  try { bridgeSecret(env.KAMAKURA_STUDIO_BRIDGE_SECRET); }
  catch { invalid.push("KAMAKURA_STUDIO_BRIDGE_SECRET"); }
  if (invalid.length) console.error("NIHO Studio configuration missing or invalid", invalid.join(", "));
}

// CMS の公開は要求の中で終わる（予約公開は無くした #528）。定期処理（Cron、毎分）は、公開の後に予約した
// CMS 項目の英語の自動翻訳と自動公開だけ（#909）。Claude API のキーが無い環境では何もしない。
export default {
  async fetch(request: Request, env: Env, ctx?: StudioExecutionContext): Promise<Response> {
    reportConfiguration(env);
    const timing: StudioRequestTiming = { auth: 0, d1: 0, upstream: 0 };
    try { return withServerTiming(await handle(request, env, timing, studioAfterPublish(env, ctx)), timing); }
    catch (error) {
      if (error instanceof KamakuraBridgeFailureError) return withServerTiming(kamakuraBridgeErrorResponse(error), timing);
      console.error("NIHO Studio request failed", error instanceof Error ? error.name : "UnknownError");
      const response = error instanceof KamakuraCatalogContractError
        ? json({ error: KAMAKURA_CATALOG_CONTRACT_ERROR_CODE }, KAMAKURA_CATALOG_CONTRACT_ERROR_STATUS)
        : new URL(request.url).pathname.startsWith("/api/") ? json({ error: "service_unavailable" }, 503) : htmlError("一時的に利用できません。時間をおいて再度お試しください。", 503);
      return withServerTiming(response, timing);
    }
  },
  async scheduled(_controller: { readonly cron?: string; readonly scheduledTime?: number }, env: Env, ctx?: StudioExecutionContext): Promise<void> {
    const translator = studioCmsTranslator(env);
    if (!translator || !env.CMS_OBJECTS) return;
    try {
      await runCmsTranslationJobs({ db: env.DB, translator, store: () => cmsStore(env, CMS_SCHEDULER_BRIDGE_ACTOR, studioAfterPublish(env, ctx)) });
    } catch (error) {
      console.error("NIHO Studio CMS translation run failed", error instanceof Error ? error.name : "UnknownError");
    }
  }
};
