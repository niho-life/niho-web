import { DATA_ATTRIBUTE_PATTERN_SOURCE, elementAttributeNames, isElementAttributeName, isElementTag, metaLimits, PAGE_NODE_NAME_CONTROL_PATTERN, PAGE_NODE_NAME_MAX_LENGTH, parsePageDocument, parsePageNodeName } from "./document.js";
import { BOX_GROUP_ID_PREFIX, BOX_GROUP_NODE_LIMIT, boxGroupId, editDocumentById, nodeAt, pageOperationTextPathContext, PAGE_OPERATION_TEXT_PATH_CONTEXT_MAX_CHILDREN, PAGE_OPERATION_TEXT_PATH_CONTEXT_MAX_SIBLING_TEXT_LENGTH, walkNodes, type EditorOperation, type EditorOperationById, type PageOperationPreconditions } from "./editor-model.js";
import { diffDocuments, type DocumentChange } from "./history.js";
import { iconCatalog, isIconName } from "./icons.js";
import { MOTION_BASE_PROPERTIES } from "./builder.js";
import { appearEffects, easings, isStyleProperty, KEYFRAME_LIMITS, MAX_WHEN_RULES, motionStateProperties, parseTokens, pseudoNames, richTextStyleParts, stateNames, stateProperties, stylePropertyNames, textStyleProperties } from "./style-values.js";
import { DocumentValidationError, fail, identifier, keys, parseAssetReference, record, string } from "./validation-utils.js";
import type { EditingActor, EditingPageSnapshot, EditingPageTarget, JsonSchema, PageEditingValidationContext } from "./editing-api.js";
import type { PageDocument, PageNode } from "./types.js";
import { cmsBindingAttributes, cmsDatePatterns, cmsDetailBaseInvalid, cmsDetailBasePath, cmsPageBindingProblems, type CmsPageBindingsDocument } from "./cms-page-bindings.js";
import { CAROUSEL_CONTROL_LIMIT, CAROUSEL_SLIDE_LIMIT, parseCarouselBinding } from "./carousel.js";
import { ITEM_LIST_LIMITS, parseItemList } from "./item-list.js";

export const PAGE_OPERATION_LIMIT = 500;
export const PAGE_OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
export const PAGE_OPERATION_VERSIONS = ["componentsVersion", "presentationVersion"] as const;
export type PageOperationVersions = Readonly<Partial<Record<typeof PAGE_OPERATION_VERSIONS[number], string>>>;
export type EditingPageApplyInput = PageOperationVersions & {
  readonly baseVersion: string;
  readonly operationId: string;
  readonly operations: readonly EditorOperationById[];
  /** Omitted to preserve the current snapshot. Null removes the sidecar. */
  readonly cmsBindings?: CmsPageBindingsDocument | null;
  readonly dryRun?: boolean;
};
export type EditingPageApplied = { readonly status: "applied"; readonly version: string; readonly revision: number; readonly document: PageDocument };
export type EditingPageApplyResult = EditingPageApplied | { readonly status: "valid"; readonly diff: readonly DocumentChange[]; readonly touched: readonly string[] };
export type PageOperationUnmetPrecondition = { readonly index: number; readonly condition: "rebase_supported" | "preconditions" | "node_exists" | "parent_id" | "old_value" | "child_path" };
export type EditingPageApplyConflict = { readonly status: "conflict"; readonly unmetPreconditions?: readonly PageOperationUnmetPrecondition[] };
type ApplyRejection = EditingPageApplyConflict | { readonly status: "not_found" | "duplicate_operation" | "host_contract_violation" }
  | { readonly status: "validation_failed"; readonly index: number; readonly reason: string };
export type PageOperationJournal = {
  readonly actor: EditingActor;
  readonly target: EditingPageTarget;
  readonly input: Omit<EditingPageApplyInput, "dryRun" | "operations"> & { readonly operations: readonly PageOperationWire[] };
  readonly inputHash: string;
  /** Present when a stale base was safely applied against the current page version. */
  readonly rebasedFromVersion?: string;
};
export type PageOperationTransaction = {
  readonly operationId: string;
  readonly inputHash: string;
  readonly dryRun: boolean;
  /** Execute against the page and its trusted validation context from the same versioned read. */
  prepare(snapshot: EditingPageSnapshot, validationContext: PageEditingValidationContext): ApplyRejection
    | Extract<EditingPageApplyResult, { status: "valid" }>
    | { readonly status: "ready"; readonly document: PageDocument; readonly journal: PageOperationJournal; readonly cmsBindings?: CmsPageBindingsDocument | null };
};
/**
 * Look up actor + operationId before checking versions. Prepare against the latest page snapshot
 * and its validation context even when baseVersion is stale; prepare decides whether the request
 * is safely rebaseable. On 'ready', atomically CAS the exact page/dependency versions used by
 * prepare, install the new page and journal pointers, and store hash and immutable response. Retry
 * a lost CAS from a fresh snapshot through the operation lookup. Dry runs never consume an ID.
 */
export type EditingPageOperationStore = {
  transact(actor: EditingActor, target: EditingPageTarget, transaction: PageOperationTransaction): Promise<EditingPageApplyResult | ApplyRejection>;
};

const text: JsonSchema = { type: "string" }, bool: JsonSchema = { type: "boolean" }, number: JsonSchema = { type: "number" };
const id: JsonSchema = { type: "string", maxLength: 80, pattern: "^[A-Za-z][A-Za-z0-9_-]*$" };
const groupId: JsonSchema = { ...id, pattern: `^${BOX_GROUP_ID_PREFIX}[A-Za-z0-9_-]+$` };
const indexSchema: JsonSchema = { type: "integer", minimum: 0, maximum: 5000 };
const widthSchema: JsonSchema = { type: "integer", minimum: 320, maximum: 3840 };
const hiddenMaxWidthSchema: JsonSchema = { type: "integer", minimum: 1, maximum: 3840 };
const version: JsonSchema = { type: "string", minLength: 1, maxLength: 200 };
const obj = (required: Readonly<Record<string, JsonSchema>>, optional: Readonly<Record<string, JsonSchema>> = {}) =>
  ({ type: "object" as const, required: Object.keys(required), properties: { ...required, ...optional }, additionalProperties: false });
const list = (items: JsonSchema, minItems: number, maxItems: number): JsonSchema => ({ type: "array", items, minItems, maxItems });
const either = (...oneOf: JsonSchema[]): JsonSchema => ({ oneOf });
const valuesOf = (values: readonly string[]): JsonSchema => ({ type: "string", enum: values });
const constant = (value: string | null): JsonSchema => ({ const: value });
const nullable = (schema: JsonSchema): JsonSchema => either(schema, constant(null));
const cmsIdentifier: JsonSchema = { type: "string", pattern: "^[A-Za-z0-9_][A-Za-z0-9._~-]{0,127}$" };
const cmsMappingFields = { nodeId: id, fieldId: cmsIdentifier };
// 日時の表示形式（text だけ）と、空なら出さない要素（true か祖先の節点 ID）。#588
const cmsFieldOptions = { hideWhenEmpty: either({ const: true }, id) };
const cmsFieldBindings = list(either(
  obj({ ...cmsMappingFields, target: constant("text") }, { ...cmsFieldOptions,
    format: obj({ pattern: valuesOf(cmsDatePatterns) }, { timeZone: { type: "string", minLength: 1, maxLength: 64 } }) }),
  obj({ ...cmsMappingFields, target: valuesOf(["rich-text", "image", "link"]) }, cmsFieldOptions),
  obj({ ...cmsMappingFields, target: constant("attribute"), attribute: valuesOf(cmsBindingAttributes) }, cmsFieldOptions),
  obj({ ...cmsMappingFields, target: constant("detail-link"), path: text }, cmsFieldOptions)
), 0, 80);
const cmsReferenceBindings = list(obj({ templateNodeId: id, fieldId: cmsIdentifier, fields: cmsFieldBindings }), 0, 12);
// 一覧の絞り込みの includes は、項目 ID（select は option id）か、詳細で表示中の項目（{ current: true }）。#589
const cmsListIncludes = either(text, obj({ current: { const: true } }));
const cmsListRequired = { templateNodeId: id, collectionId: cmsIdentifier, fields: cmsFieldBindings };
const cmsListOptional = {
  noindexWhenEmpty: { const: true } as JsonSchema,
  filter: either(obj({ fieldId: cmsIdentifier, equals: text }), obj({ fieldId: cmsIdentifier, includes: cmsListIncludes })),
  excludeCurrent: { const: true } as JsonSchema,
  order: obj({ fieldId: cmsIdentifier, direction: valuesOf(["asc", "desc"]) }), references: cmsReferenceBindings
};
const cmsListSearch = obj({ inputNodeId: id, statusNodeId: id, emptyNodeId: id,
  fieldIds: { type: "array", items: cmsIdentifier, minItems: 1, maxItems: 20, uniqueItems: true } });
// 読み手の絞り込み（選択肢・はい/いいえ・範囲）と並べ替え。並べ替えの1つ目は一覧の最初の並びで、label だけを持つ。
const cmsListRefine = obj({ filters: list(either(
  obj({ fieldId: cmsIdentifier, templateNodeId: id }),
  obj({ fieldId: cmsIdentifier, inputNodeId: id }),
  obj({ fieldId: cmsIdentifier }, { minNodeId: id, maxNodeId: id, timeZone: { type: "string", minLength: 1, maxLength: 64 } })
), 0, 8) }, {
  sort: obj({ templateNodeId: id, options: list(obj({ label: { type: "string", minLength: 1, maxLength: 80 } },
    { fieldId: cmsIdentifier, direction: valuesOf(["asc", "desc"]) }), 2, 12) }),
  clearNodeId: id, statusNodeId: id, emptyNodeId: id });
// 一覧・詳細の地図。枠は中身の無い div か section、fieldId は位置の項目。範囲で絞るボタンは refine.clearNodeId のある一覧だけ。
const cmsMapRequired = { frameNodeId: id, fieldId: cmsIdentifier };
const cmsListMap = obj(cmsMapRequired, { areaButtonNodeId: id });
export const pageCmsBindingsSchema = nullable(obj({
  schemaVersion: { const: 1 }, siteId: id, pageId: id, locale: text,
  lists: list(either(
    obj({ ...cmsListRequired, limit: { type: "integer", minimum: 1, maximum: 25 } }, cmsListOptional),
    // 「もっとみる」の一覧の limit は1回に出す件数。
    obj({ ...cmsListRequired, limit: { type: "integer", minimum: 1, maximum: 25 }, more: { const: true } }, { ...cmsListOptional, search: cmsListSearch, refine: cmsListRefine, map: cmsListMap }),
    obj({ ...cmsListRequired, limit: { type: "integer", minimum: 1, maximum: 500 }, search: cmsListSearch }, { ...cmsListOptional, map: cmsListMap }),
    obj({ ...cmsListRequired, limit: { type: "integer", minimum: 1, maximum: 500 }, refine: cmsListRefine }, { ...cmsListOptional, search: cmsListSearch, map: cmsListMap }),
    obj({ ...cmsListRequired, limit: { type: "integer", minimum: 1, maximum: 500 }, map: cmsListMap }, cmsListOptional)
  ), 0, 12)
}, { detail: obj({ collectionId: cmsIdentifier, slugFieldId: cmsIdentifier, fields: cmsFieldBindings }, { basePath: text, references: cmsReferenceBindings,
  filter: either(obj({ fieldId: cmsIdentifier, includes: cmsIdentifier }), obj({ fieldId: cmsIdentifier, excludes: cmsIdentifier })),
  seo: obj({}, { title: list(cmsIdentifier, 1, 4), titleSuffix: { type: "string", minLength: 1, maxLength: 60 }, titleFormat: { type: "string", minLength: 7, maxLength: 120, pattern: "\\{value\\}" },
    description: list(cmsIdentifier, 1, 4), descriptionFormat: { type: "string", minLength: 7, maxLength: 300, pattern: "\\{value\\}" }, image: list(cmsIdentifier, 1, 4),
    datePublished: list(cmsIdentifier, 1, 4), dateModified: list(cmsIdentifier, 1, 4),
    author: obj({ fieldId: cmsIdentifier }, { organization: obj({ fieldId: cmsIdentifier, includes: cmsIdentifier }) }) }),
  map: obj(cmsMapRequired) }) }));
const breakpoint = either(constant("base"), widthSchema);
const asset = obj({ provider: id, id: { type: "string", maxLength: 128, pattern: "^[A-Za-z0-9][A-Za-z0-9._~-]*$" } });
const styleValue = either(text, number, obj({ token: id }));
const styleMap = (names: readonly string[], value = styleValue): JsonSchema => obj({}, Object.fromEntries(names.map((name) => [name, value])));
const styleChanges: JsonSchema = { type: "object", additionalProperties: nullable(styleValue), propertyNames: valuesOf(stylePropertyNames) };
const textStyles = styleMap(textStyleProperties);
const appear = obj({ effect: valuesOf(appearEffects), trigger: valuesOf(["load", "view"]), duration: { type: "integer", minimum: 100, maximum: 3000 }, delay: { type: "integer", minimum: 0, maximum: 3000 } }, { easing: valuesOf(easings) });
const hidden = list(obj({ minWidth: either({ const: 0 }, widthSchema) }, { maxWidth: hiddenMaxWidthSchema }), 0, 12);
const motion = obj({}, { base: styleMap(MOTION_BASE_PROPERTIES), states: styleMap(stateNames, styleMap(motionStateProperties)), appear });
const booleanAttributes = ["controls", "loop", "muted", "playsInline", "required", "checked", "disabled", "open"] as const;
const elementAttributeNameSchema: JsonSchema = either(valuesOf(elementAttributeNames), { type: "string", pattern: DATA_ATTRIBUTE_PATTERN_SOURCE });
const headingTags = ["p", "h1", "h2", "h3", "h4", "h5", "h6"] as const;
const tokenKinds = ["color", "length", "fontFamily", "number"] as const;
const primitive = either(text, number, bool);
const anchor = either(obj({ before: id }), obj({ after: id }), obj({ edge: valuesOf(["start", "end"]) }));
const textPathContextEntry = either(
  obj({ type: constant("target") }),
  obj({ type: constant("text"), value: { type: "string", maxLength: PAGE_OPERATION_TEXT_PATH_CONTEXT_MAX_SIBLING_TEXT_LENGTH } }),
  obj({ type: valuesOf(["element", "component", "instance"]), nodeId: id })
);
const preconditions = obj({ parentId: nullable(id), oldValue: nullable(either({ type: "string", maxLength: 100000 }, number, bool, obj({ token: id }))) }, {
  textPathContext: list(textPathContextEntry, 1, PAGE_OPERATION_TEXT_PATH_CONTEXT_MAX_CHILDREN)
});
const node = { $ref: "#/$defs/pageNode" };
const documentStyle = { $ref: "#/$defs/nodeStyle" };
const itemListImage = either(obj({ asset, alt: { type: "string", maxLength: ITEM_LIST_LIMITS.altLength } }), obj({ src: text, alt: { type: "string", maxLength: ITEM_LIST_LIMITS.altLength } }));
const itemListValue = nullable(either(text, itemListImage, obj({ asset }), obj({ src: text }), obj({ token: id })));
const itemListSchema = obj({
  fields: list(obj({ id, label: { type: "string", minLength: 1, maxLength: ITEM_LIST_LIMITS.labelLength }, kind: valuesOf(["text", "image", "link", "backgroundImage", "backgroundColor", "color"]) }, { binding: id, omitWhenEmpty: { const: true } }), 1, ITEM_LIST_LIMITS.fields),
  rows: list(obj({ id, values: { type: "object", additionalProperties: itemListValue } }), 0, ITEM_LIST_LIMITS.rows)
});
const operation = (type: string, required: Record<string, JsonSchema> = {}, optional: Record<string, JsonSchema> = {}) => obj({ type: constant(type), ...required }, optional);
const nodeOperation = (type: string, required: Record<string, JsonSchema> = {}, optional: Record<string, JsonSchema> = {}) => operation(type, { nodeId: id, ...required }, optional);
const metaSchemas = {
  description: text, ogImage: either(obj({ src: text, alt: text }), obj({ asset, alt: text })), favicon: text, noindex: bool, withoutSiteFrame: bool,
  targetReviewBeforePublish: bool, structuredData: list(id, 0, metaLimits.structuredData)
};
const nodeBaseStyle: JsonSchema = { type: "object", additionalProperties: either(styleValue, obj({ asset })), propertyNames: valuesOf([...stylePropertyNames, "backgroundImage"]) };
const selectionStyle: JsonSchema = { type: "object", additionalProperties: styleValue, propertyNames: valuesOf(["color", "backgroundColor"]) };
const responsive = (declarations: JsonSchema) => list(obj({ minWidth: widthSchema, declarations }), 0, 12);
const pseudoLayer = obj({ content: { type: "string", maxLength: 200 } }, { base: nodeBaseStyle, responsive: responsive(nodeBaseStyle), states: styleMap(stateNames, nodeBaseStyle) });
const whenBase = { node: id, declarations: nodeBaseStyle };
const whenOptional = { pseudo: valuesOf(pseudoNames) };
const mediaWhen = either(obj({ media: constant("print"), declarations: nodeBaseStyle }, whenOptional),
  obj({ media: constant("selection"), declarations: selectionStyle }));
const whenSchema = list(either(
  obj({ ...whenBase, state: valuesOf(stateNames) }, whenOptional),
  obj({ ...whenBase, attr: obj({ name: { type: "string", pattern: "^data-[a-z][a-z0-9-]{0,79}$" } }, { equals: { type: "string", maxLength: 200 } }) }, whenOptional),
  mediaWhen
), 0, MAX_WHEN_RULES);
const pageNodeNameSchema: JsonSchema = {
  type: "string", minLength: 1, maxLength: PAGE_NODE_NAME_MAX_LENGTH,
  pattern: `^(?![\\s\\S]*${PAGE_NODE_NAME_CONTROL_PATTERN})`
};
const applyInputSchema = (nameField: { name?: JsonSchema }, cmsBindings = false): JsonSchema => ({
  ...obj({
    baseVersion: version,
    operationId: { type: "string", pattern: PAGE_OPERATION_ID.source.replaceAll("a-f", "a-fA-F").replace("[89ab]", "[89abAB]") },
    operations: list({ $ref: "#/$defs/editorOperationById" }, cmsBindings ? 0 : 1, PAGE_OPERATION_LIMIT)
  }, { dryRun: bool, componentsVersion: version, presentationVersion: version, ...(cmsBindings ? { cmsBindings: pageCmsBindingsSchema } : {}) }),
  $defs: {
    editorOperationById: either(
      operation("text", { parentId: nullable(id), childPath: list(indexSchema, 1, 49), value: text }, { preconditions }),
      nodeOperation("attribute", { name: elementAttributeNameSchema, value: text }, { preconditions }), nodeOperation("booleanAttribute", { name: valuesOf(booleanAttributes), value: bool }),
      nodeOperation("formChoices", { values: list(text, 1, 20) }), nodeOperation("formCompletionPage", {}, { pageId: id }),
      nodeOperation("icon", { name: valuesOf(iconCatalog.map(({ name }) => name)) }), nodeOperation("tag", { value: valuesOf(headingTags) }),
      nodeOperation("prop", { name: text }, { value: primitive, preconditions }), nodeOperation("instanceProp", { name: text }, { value: text }),
      nodeOperation("style", { breakpoint, property: valuesOf(stylePropertyNames) }, { value: styleValue, preconditions }),
      nodeOperation("styles", { breakpoint, values: styleChanges }), nodeOperation("styleRange", { breakpoint, until: widthSchema, values: styleChanges }),
      nodeOperation("resize", { breakpoint, width: number, height: number }, { until: widthSchema }),
      operation("token", { name: id, token: obj({ type: valuesOf(tokenKinds), value: either(text, number) }, { label: text }) }),
      operation("tokenReplace", { from: id, to: id }),
      operation("textStyle", { name: id, style: obj({ base: textStyles }, { label: text, responsive: responsive(textStyles) }) }),
      operation("keyframes", { value: { type: "object", additionalProperties: { type: "object", additionalProperties: true } } }),
      nodeOperation("nodeTextStyle", {}, { name: id, detach: bool }),
      nodeOperation("state", { state: valuesOf(stateNames), values: styleMap(stateProperties, nullable(styleValue)) }, { also: list(valuesOf(stateNames), 0, stateNames.length) }),
      nodeOperation("appear", {}, { value: appear }), nodeOperation("motionPreset", {}, { style: motion, previous: motion }),
      nodeOperation("hidden", {}, { ranges: hidden }), operation("title", { value: text }),
      nodeOperation("itemList", { value: itemListSchema }),
      nodeOperation("itemListConversion", { enabled: bool }),
      ...(nameField.name ? [nodeOperation("name", {}, { value: nameField.name })] : []),
      operation("add", { parentId: nullable(id), node }), operation("add", { parentId: nullable(id), node, index: indexSchema }), operation("add", { parentId: nullable(id), node, anchor }),
      operation("addMany", { parentId: nullable(id), nodes: list(node, 1, 5000) }), operation("addMany", { parentId: nullable(id), nodes: list(node, 1, 5000), index: indexSchema }), operation("addMany", { parentId: nullable(id), nodes: list(node, 1, 5000), anchor }),
      nodeOperation("image", { source: either(obj({ asset }), obj({ src: text }, { srcset: text })) }, { alt: text }),
      nodeOperation("video", { source: either(obj({ asset }), obj({ src: text })) }),
      nodeOperation("embedSource", { source: text }), nodeOperation("embedTitle", { title: text }), nodeOperation("loopBox", { speed: number, pauseOnHover: bool }),
      nodeOperation("background", { breakpoint }, { asset }), nodeOperation("duplicate"), nodeOperation("remove"),
      operation("wrap", { nodeIds: list(id, 1, BOX_GROUP_NODE_LIMIT), wrapperId: groupId }, { allowLayoutChange: bool }),
      operation("unwrap", { nodeId: groupId }, { allowLayoutChange: bool }),
      nodeOperation("move", { parentId: nullable(id), index: indexSchema }), nodeOperation("move", { parentId: nullable(id), anchor }), nodeOperation("detach"),
      nodeOperation("slotStyle", { slot: id, breakpoint, property: valuesOf(stylePropertyNames) }, { value: styleValue }),
      nodeOperation("richTextStyle", { part: valuesOf(richTextStyleParts), breakpoint, property: valuesOf(stylePropertyNames) }, { value: styleValue }),
      nodeOperation("pseudoStyle", { pseudo: valuesOf(pseudoNames), breakpoint, property: valuesOf(stylePropertyNames) }, { value: styleValue }),
      nodeOperation("pseudoState", { pseudo: valuesOf(pseudoNames), state: valuesOf(stateNames), values: styleMap(stateProperties, nullable(styleValue)) }),
      nodeOperation("whenStyle", { index: { type: "integer", minimum: 0, maximum: MAX_WHEN_RULES - 1 }, property: valuesOf(stylePropertyNames) }, { value: styleValue }),
      nodeOperation("removeWhen", { index: { type: "integer", minimum: 0, maximum: MAX_WHEN_RULES - 1 } }),
      ...Object.entries(metaSchemas).map(([field, schema]) => operation("meta", { field: constant(field) }, { value: schema }))
    ),
    nodeStyle: obj({}, { base: nodeBaseStyle, responsive: responsive(nodeBaseStyle), textStyle: id, states: styleMap(stateNames, nodeBaseStyle), pseudo: styleMap(pseudoNames, pseudoLayer), when: whenSchema, appear, hidden,
      richText: styleMap(richTextStyleParts, obj({}, { base: nodeBaseStyle, responsive: responsive(nodeBaseStyle) })) }),
    pageNode: either(
      obj({ type: constant("text"), text }),
      obj({ type: constant("element"), id, tag: text, children: list(node, 0, 5000) }, {
        ...nameField, style: documentStyle, attrs: { type: "object", additionalProperties: primitive, propertyNames: elementAttributeNameSchema }, asset, icon: valuesOf(iconCatalog.map(({ name }) => name)),
        formCompletionPageId: id, itemList: itemListSchema, embed: obj({ provider: text, title: text }, { source: text }),
        interaction: either(obj({ type: constant("video-toggle") }), obj({ type: constant("loop-box"), speed: number, pauseOnHover: bool }),
          obj({ type: constant("carousel"), binding: obj({ slideIds: list(id, 1, CAROUSEL_SLIDE_LIMIT) }, {
            previousIds: list(id, 0, CAROUSEL_CONTROL_LIMIT), nextIds: list(id, 0, CAROUSEL_CONTROL_LIMIT), playPauseIds: list(id, 0, CAROUSEL_CONTROL_LIMIT),
            autoplayMs: { type: "integer", minimum: 1000, maximum: 60000 }, fadeMs: { type: "integer", minimum: 0, maximum: 3000 },
            initiallyPlaying: bool, loop: bool, swipe: bool
          }) }))
      }),
      obj({ type: constant("component"), id, block: id, props: { type: "object", additionalProperties: primitive } }, { ...nameField, style: documentStyle, slots: { type: "object", additionalProperties: documentStyle } }),
      obj({ type: constant("instance"), id, component: id }, { ...nameField, style: documentStyle, props: { type: "object", additionalProperties: text } })
    )
  }
});
export const legacyPageApplyInputSchema = applyInputSchema({});
export const pageApplyInputSchema = applyInputSchema({ name: pageNodeNameSchema });
export const pageCmsBindingsApplyInputSchema = (nodeNames: boolean) => applyInputSchema(nodeNames ? { name: pageNodeNameSchema } : {}, true);
export function pageApplyResultSchema(document: JsonSchema): JsonSchema {
  return either(
    obj({ status: constant("applied"), version, revision: { type: "integer", minimum: 1 }, document }),
    obj({ status: constant("valid"), diff: list(obj({ path: text, before: text, after: text }), 0, 301), touched: list(id, 0, 10000) })
  );
}

type Check = (value: unknown, path: string) => unknown;
const oneOf = (values: readonly string[]): Check => (value, path) => {
  if (typeof value !== "string" || !values.includes(value)) fail(path, "unexpected value");
};
const finite: Check = (value, path) => { if (typeof value !== "number" || !Number.isFinite(value)) fail(path, "expected a finite number"); };
const boolean: Check = (value, path) => { if (typeof value !== "boolean") fail(path, "expected a boolean"); };
const integer = (min: number, max: number): Check => (value, path) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) fail(path, "integer out of range");
};
const index = integer(0, 5000), width = integer(320, 3840);
const checkBreakpoint: Check = (value, path) => { if (value !== "base") width(value, path); };
const checkParent: Check = (value, path) => { if (value !== null) identifier(value, path); };
const checkStyleProperty: Check = (value, path) => { if (!isStyleProperty(value)) fail(path, "unknown style property"); };
const checkStyleValue: Check = (value, path) => {
  if (typeof value === "string") string(value, path, 256);
  else if (typeof value === "number") finite(value, path);
  else shape(value, path, { token: identifier });
};
const checkLiteral: Check = (value, path) => {
  if (typeof value === "string") string(value, path, 100000);
  else if (typeof value !== "boolean") finite(value, path);
};
const checkOldValue: Check = (value, path) => {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "string") string(value, path, 100000);
  else if (typeof value === "number") finite(value, path);
  else shape(value, path, { token: identifier });
};
const checkTextPathContextEntry: Check = (value, path) => {
  const source = record(value, path);
  if (source.type === "target") shape(value, path, { type: oneOf(["target"]) });
  else if (source.type === "text") shape(value, path, { type: oneOf(["text"]), value: (entry, at) => string(entry, at, PAGE_OPERATION_TEXT_PATH_CONTEXT_MAX_SIBLING_TEXT_LENGTH) });
  else if (source.type === "element" || source.type === "component" || source.type === "instance") shape(value, path, { type: oneOf(["element", "component", "instance"]), nodeId: identifier });
  else fail(path, "unexpected text path context entry");
};
const checkPreconditions: Check = (value, path) => shape(value, path, { parentId: checkParent, oldValue: checkOldValue }, {
  textPathContext: array(checkTextPathContextEntry, 1, PAGE_OPERATION_TEXT_PATH_CONTEXT_MAX_CHILDREN)
});
const checkAnchor: Check = (value, path) => {
  const source = record(value, path);
  if (Object.hasOwn(source, "before")) shape(source, path, { before: identifier });
  else if (Object.hasOwn(source, "after")) shape(source, path, { after: identifier });
  else shape(source, path, { edge: oneOf(["start", "end"]) });
};
const array = (check: Check, min: number, max: number): Check => (value, path) => {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(path, "array length out of range");
  value.forEach((entry, at) => check(entry, `${path}[${at}]`));
};
function shape(value: unknown, path: string, required: Record<string, Check>, optional: Record<string, Check> = {}): void {
  const source = record(value, path);
  keys(source, [...Object.keys(required), ...Object.keys(optional)], path);
  for (const [key, check] of Object.entries(required)) check(source[key], `${path}.${key}`);
  for (const [key, check] of Object.entries(optional)) if (source[key] !== undefined) check(source[key], `${path}.${key}`);
}
const declarations = (property: Check, deletions = false): Check => (value, path) => {
  for (const [name, entry] of Object.entries(record(value, path))) {
    property(name, path);
    if (!(deletions && entry === null)) checkStyleValue(entry, `${path}.${name}`);
  }
};
const checkAppear: Check = (value, path) => shape(value, path, { effect: oneOf(appearEffects), trigger: oneOf(["load", "view"]), duration: integer(100, 3000), delay: integer(0, 3000) }, { easing: oneOf(easings) });
const checkHidden = array((value, path) => shape(value, path, { minWidth: (min, at) => { if (min !== 0) width(min, at); } }, { maxWidth: integer(1, 3840) }), 0, 12);
const checkStates: Check = (value, path) => shape(value, path, {}, Object.fromEntries(stateNames.map((name) => [name, declarations(oneOf(stateProperties))])));
const checkMotion: Check = (value, path) => shape(value, path, {}, { base: declarations(oneOf(MOTION_BASE_PROPERTIES)), states: checkStates, appear: checkAppear });
const checkTextStyle: Check = (value, path) => {
  const checkDeclarations = declarations(oneOf(textStyleProperties));
  shape(value, path, { base: checkDeclarations }, {
    label: string, responsive: array((entry, at) => shape(entry, at, { minWidth: width, declarations: checkDeclarations }), 0, 12)
  });
};
const checkKeyframes: Check = (value, path) => {
  const source = record(value, path);
  if (Object.keys(source).length > KEYFRAME_LIMITS.definitions) fail(path, "too many keyframes");
  for (const [name, raw] of Object.entries(source)) {
    identifier(name, path);
    const at = `${path}.${name}`;
    shape(raw, at, { frames: array((frame, frameAt) => shape(frame, frameAt, {
      at: array((offset, offsetAt) => { if (typeof offset !== "number" || !Number.isFinite(offset) || offset < 0 || offset > 100) fail(offsetAt, "keyframe offset out of range"); }, 1, KEYFRAME_LIMITS.offsets),
      declarations: (input, declarationsAt) => {
        const values = record(input, declarationsAt);
        if (Object.keys(values).length > KEYFRAME_LIMITS.declarationsPerFrame) fail(declarationsAt, "too many keyframe declarations");
        for (const [property, entry] of Object.entries(values)) {
          if (property === "backgroundImage") continue;
          checkStyleProperty(property, declarationsAt); checkStyleValue(entry, `${declarationsAt}.${property}`);
        }
      }
    }), 1, KEYFRAME_LIMITS.frames) });
  }
};
const checkImage: Check = (value, path) => shape(value, path, Object.hasOwn(record(value, path), "asset") ? { asset: parseAssetReference, alt: string } : { src: string, alt: string });
const checkSource = (image: boolean): Check => (value, path) => {
  if (Object.hasOwn(record(value, path), "asset")) shape(value, path, { asset: parseAssetReference });
  else shape(value, path, { src: string }, image ? { srcset: string } : {});
};
const checkNodeStyle: Check = (value, path) => {
  const checkBase: Check = (value, at) => {
    for (const [property, entry] of Object.entries(record(value, at))) {
      if (property === "backgroundImage") {
        if (entry !== "none") shape(entry, at, { asset: parseAssetReference });
      } else {
        checkStyleProperty(property, at);
        checkStyleValue(entry, at);
      }
    }
  };
  const checkResponsive = array((entry, at) => shape(entry, at, { minWidth: width, declarations: checkBase }), 0, 12);
  const checkPart: Check = (entry, at) => shape(entry, at, {}, { base: checkBase, responsive: checkResponsive });
  const checkDocumentStates: Check = (entry, at) => shape(entry, at, {}, Object.fromEntries(stateNames.map((name) => [name, checkBase])));
  const checkPseudo: Check = (entry, at) => shape(entry, at, { content: (value, path) => string(value, path, 200) }, { base: checkBase, responsive: checkResponsive, states: checkDocumentStates });
  const checkWhen: Check = (entry, at) => {
    const source = record(entry, at);
    if (source.media !== undefined) {
      const declarationsForMedia: Check = (value, path) => {
        if (source.media === "selection") {
          const values = record(value, path);
          for (const property of Object.keys(values)) if (property !== "color" && property !== "backgroundColor") fail(`${path}.${property}`, "selection styles support color and backgroundColor only");
        }
        checkBase(value, path);
      };
      shape(entry, at, { media: oneOf(["print", "selection"]), declarations: declarationsForMedia }, source.media === "print" ? { pseudo: oneOf(pseudoNames) } : {});
      return;
    }
    const common = { node: identifier, declarations: checkBase };
    if (source.state !== undefined) shape(entry, at, { ...common, state: oneOf(stateNames) }, { pseudo: oneOf(pseudoNames) });
    else shape(entry, at, { ...common, attr: (value, path) => shape(value, path, { name: (name, path) => {
      if (typeof name !== "string" || !/^data-[a-z][a-z0-9-]{0,79}$/u.test(name)) fail(path, "invalid data attribute");
    } }, { equals: (value, path) => string(value, path, 200) }) }, { pseudo: oneOf(pseudoNames) });
  };
  shape(value, path, {}, {
    base: checkBase, responsive: checkResponsive,
    textStyle: identifier, states: checkDocumentStates, pseudo: (entry, at) => shape(entry, at, {}, Object.fromEntries(pseudoNames.map((name) => [name, checkPseudo]))),
    when: array(checkWhen, 0, MAX_WHEN_RULES), appear: checkAppear, hidden: checkHidden,
    richText: (entry, at) => shape(entry, at, {}, Object.fromEntries(richTextStyleParts.map((part) => [part, checkPart])))
  });
};
const dictionary = (check: Check, checkKey?: Check): Check => (value, path) => {
  for (const [key, entry] of Object.entries(record(value, path))) {
    checkKey?.(key, path);
    check(entry, `${path}.${key}`);
  }
};
const checkInteraction: Check = (value, path) => {
  const source = record(value, path);
  if (source.type === "video-toggle") shape(value, path, { type: oneOf(["video-toggle"]) });
  else if (source.type === "carousel") shape(value, path, { type: oneOf(["carousel"]), binding: (value, path) => { parseCarouselBinding(value, undefined, path, true); } });
  else shape(value, path, { type: oneOf(["loop-box"]), speed: finite, pauseOnHover: boolean });
};
const checkItemList: Check = (value, path) => { parseItemList(value, path); };
function checkNode(value: unknown, path: string, depth = 0): void {
  if (depth > 48) fail(path, "document exceeds limits");
  const source = record(value, path), type = string;
  switch (source.type) {
    case "text": shape(value, path, { type, text: (text, at) => string(text, at, 100000) }); break;
    case "element": shape(value, path, {
      type, id: identifier, tag: (tag, at) => { if (!isElementTag(tag)) fail(at, "unsupported element"); }, children: array((child, at) => checkNode(child, at, depth + 1), 0, 5000)
    }, {
      name: parsePageNodeName, style: checkNodeStyle, attrs: dictionary(checkLiteral, (value, at) => { if (!isElementAttributeName(value)) fail(at, "unknown element attribute"); }), asset: parseAssetReference,
      formCompletionPageId: identifier, icon: oneOf(iconCatalog.map(({ name }) => name)),
      embed: (entry, at) => shape(entry, at, { provider: string, title: string }, { source: (value, path) => string(value, path, 16384) }),
      interaction: checkInteraction, itemList: checkItemList
    }); break;
    case "component": shape(value, path, { type, id: identifier, block: identifier, props: dictionary(checkLiteral) }, { name: parsePageNodeName, style: checkNodeStyle, slots: dictionary(checkNodeStyle) }); break;
    case "instance": shape(value, path, { type, id: identifier, component: identifier }, { name: parsePageNodeName, style: checkNodeStyle, props: dictionary(string) }); break;
    default: fail(path, "unknown node type");
  }
}
const checkMeta: Record<string, Check> = {
  description: string, ogImage: checkImage, favicon: string, noindex: boolean, withoutSiteFrame: boolean,
  targetReviewBeforePublish: boolean, structuredData: array(identifier, 0, metaLimits.structuredData)
};

/** Wire shape checks are independent of the discoverable JSON Schema. Undefined map values travel as null. */
export function parsePageOperation(value: unknown, path: string): EditorOperationById {
  const source = record(value, path);
  const check = (required: Record<string, Check> = {}, optional: Record<string, Check> = {}) => shape(source, path, { type: string, ...required }, optional);
  const target = (required: Record<string, Check> = {}, optional: Record<string, Check> = {}) => check({ nodeId: identifier, ...required }, optional);
  switch (source.type) {
    case "text": check({ parentId: checkParent, childPath: array(index, 1, 49), value: (value, at) => string(value, at, 100000) }, { preconditions: checkPreconditions }); break;
    case "title": check({ value: string }); break;
    case "name": target({}, { value: parsePageNodeName }); break;
    case "meta": {
      if (typeof source.field !== "string" || !Object.hasOwn(checkMeta, source.field)) fail(path, "unknown metadata field");
      check({ field: string }, { value: checkMeta[source.field]! }); break;
    }
    case "attribute": target({ name: (value, at) => { if (!isElementAttributeName(value)) fail(at, "unknown element attribute"); }, value: string }, { preconditions: checkPreconditions }); break;
    case "booleanAttribute": target({ name: oneOf(booleanAttributes), value: boolean }); break;
    case "formChoices": target({ values: array(string, 1, 20) }); break;
    case "formCompletionPage": target({}, { pageId: identifier }); break;
    case "icon": target({ name: (value, at) => { if (!isIconName(value)) fail(at, "unknown icon"); } }); break;
    case "tag": target({ value: oneOf(headingTags) }); break;
    case "prop": target({ name: string }, { value: checkLiteral, preconditions: checkPreconditions }); break;
    case "instanceProp": target({ name: string }, { value: string }); break;
    case "style": target({ breakpoint: checkBreakpoint, property: checkStyleProperty }, { value: checkStyleValue, preconditions: checkPreconditions }); break;
    case "styles": target({ breakpoint: checkBreakpoint, values: declarations(checkStyleProperty, true) }); break;
    case "styleRange": target({ breakpoint: checkBreakpoint, until: width, values: declarations(checkStyleProperty, true) }); break;
    case "resize": target({ breakpoint: checkBreakpoint, width: finite, height: finite }, { until: width }); break;
    case "token": check({ name: identifier, token: (token, at) => parseTokens({ [String(source.name)]: token }, at) }); break;
    case "tokenReplace": check({ from: identifier, to: identifier }); break;
    case "textStyle": check({ name: identifier, style: checkTextStyle }); break;
    case "keyframes": check({ value: checkKeyframes }); break;
    case "nodeTextStyle": target({}, { name: identifier, detach: boolean }); break;
    case "state": target({ state: oneOf(stateNames), values: declarations(oneOf(stateProperties), true) }, { also: array(oneOf(stateNames), 0, stateNames.length) }); break;
    case "appear": target({}, { value: checkAppear }); break;
    case "hidden": target({}, { ranges: checkHidden }); break;
    case "itemList": target({ value: checkItemList }); break;
    case "itemListConversion": target({ enabled: boolean }); break;
    case "motionPreset": target({}, { style: checkMotion, previous: checkMotion }); break;
    case "add": check({ parentId: checkParent, node: checkNode }, { index, anchor: checkAnchor }); if (source.index !== undefined && source.anchor !== undefined) fail(path, "index and anchor are mutually exclusive"); break;
    case "addMany": check({ parentId: checkParent, nodes: array(checkNode, 1, 5000) }, { index, anchor: checkAnchor }); if (source.index !== undefined && source.anchor !== undefined) fail(path, "index and anchor are mutually exclusive"); break;
    case "image": target({ source: checkSource(true) }, { alt: string }); break;
    case "video": target({ source: checkSource(false) }); break;
    case "embedSource": target({ source: (value, at) => string(value, at, 16384) }); break;
    case "embedTitle": target({ title: string }); break;
    case "loopBox": target({ speed: finite, pauseOnHover: boolean }); break;
    case "background": target({ breakpoint: checkBreakpoint }, { asset: parseAssetReference }); break;
    case "move": target({ parentId: checkParent }, { index, anchor: checkAnchor }); if ((source.index === undefined) === (source.anchor === undefined)) fail(path, "move requires exactly one of index or anchor"); break;
    case "slotStyle": target({ slot: identifier, breakpoint: checkBreakpoint, property: checkStyleProperty }, { value: checkStyleValue }); break;
    case "richTextStyle": target({ part: oneOf(richTextStyleParts), breakpoint: checkBreakpoint, property: checkStyleProperty }, { value: checkStyleValue }); break;
    case "pseudoStyle": target({ pseudo: oneOf(pseudoNames), breakpoint: checkBreakpoint, property: checkStyleProperty }, { value: checkStyleValue }); break;
    case "pseudoState": target({ pseudo: oneOf(pseudoNames), state: oneOf(stateNames), values: declarations(oneOf(stateProperties), true) }); break;
    case "whenStyle": target({ index: integer(0, MAX_WHEN_RULES - 1), property: checkStyleProperty }, { value: checkStyleValue }); break;
    case "removeWhen": target({ index: integer(0, MAX_WHEN_RULES - 1) }); break;
    case "wrap": check({ nodeIds: array(identifier, 1, BOX_GROUP_NODE_LIMIT), wrapperId: boxGroupId }, { allowLayoutChange: boolean }); break;
    case "unwrap": check({ nodeId: boxGroupId }, { allowLayoutChange: boolean }); break;
    case "duplicate": case "remove": case "detach": target(); break;
    default: fail(path, "unsupported operation");
  }
  if (source.type !== "text" && source.preconditions !== undefined && Object.hasOwn(record(source.preconditions, `${path}.preconditions`), "textPathContext")) {
    fail(`${path}.preconditions.textPathContext`, "text path context is only valid for text operations");
  }
  if (source.type === "styles" || source.type === "styleRange" || source.type === "state" || source.type === "pseudoState") {
    const values = Object.fromEntries(Object.entries(record(source.values, path)).map(([key, entry]) => [key, entry === null ? undefined : entry]));
    return { ...source, values } as EditorOperationById;
  }
  return source as EditorOperationById;
}

/** Only inspect named nodes, including inside pasted subtrees, without matching attrs.name or props.name. */
export function pageNodesHaveNames(nodes: readonly unknown[]): boolean {
  const pending = [...nodes], seen = new WeakSet<object>();
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object" || !("type" in node)) continue;
    if (node.type !== "element" && node.type !== "component" && node.type !== "instance") continue;
    if ("name" in node && node.name !== undefined) return true;
    if (node.type === "element" && "children" in node && Array.isArray(node.children) && !seen.has(node)) {
      seen.add(node);
      for (const child of node.children) pending.push(child);
    }
  }
  return false;
}
export function pageOperationUsesNodeNames(operation: EditorOperation | EditorOperationById): boolean {
  return operation.type === "name"
    || operation.type === "add" && pageNodesHaveNames([operation.node])
    || operation.type === "addMany" && pageNodesHaveNames(operation.nodes)
    || operation.type === "replaceChildren" && pageNodesHaveNames(operation.children)
    || operation.type === "restore" && pageNodesHaveNames(operation.document.body);
}

function nodeNamesById(nodes: readonly PageNode[]): Map<string, string | undefined> {
  const names = new Map<string, string | undefined>(), pending = [...nodes];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === "text") continue;
    names.set(node.id, node.name);
    if (node.type === "element") pending.push(...node.children);
  }
  return names;
}
function nodeNamesChanged(beforeNodes: readonly PageNode[], afterNodes: readonly PageNode[]): boolean {
  const before = nodeNamesById(beforeNodes), after = nodeNamesById(afterNodes);
  for (const [id, name] of after) if ((before.has(id) && before.get(id) !== name) || (name !== undefined && !before.has(id))) return true;
  for (const [id, name] of before) if (after.has(id) && after.get(id) !== name) return true;
  return false;
}

/** Whether an edit changes a name, allowing localized rich-text edits to preserve inherited names. */
export function pageOperationChangesNodeNames(document: PageDocument, operation: EditorOperation): boolean {
  if (operation.type === "name") {
    try {
      const node = nodeAt(document, operation.path);
      return node.type !== "text" && node.name !== operation.value;
    } catch { return pageOperationUsesNodeNames(operation); }
  }
  if (operation.type === "replaceChildren") {
    let parent: PageNode;
    try { parent = nodeAt(document, operation.path); }
    catch { return pageOperationUsesNodeNames(operation); }
    if (parent.type !== "element") return pageOperationUsesNodeNames(operation);
    return nodeNamesChanged(parent.children, operation.children);
  }
  if (operation.type === "restore") return nodeNamesChanged(document.body, operation.document.body);
  return pageOperationUsesNodeNames(operation);
}

type MapOperation = Extract<EditorOperationById, { type: "styles" | "styleRange" | "state" | "pseudoState" }>;
type WireMapOperation<T extends MapOperation> = T extends MapOperation ? Omit<T, "values"> & { readonly values: Readonly<Partial<Record<keyof T["values"], Exclude<T["values"][keyof T["values"]], undefined> | null>>> } : never;
export type PageOperationWire = Exclude<EditorOperationById, MapOperation> | WireMapOperation<MapOperation>;
export function pageOperationWire(operation: EditorOperationById): PageOperationWire {
  if (operation.type === "styles" || operation.type === "styleRange" || operation.type === "state" || operation.type === "pseudoState") {
    const values = Object.fromEntries(Object.entries(operation.values).map(([key, entry]) => [key, entry ?? null]));
    return { ...operation, values };
  }
  return operation;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return Object.fromEntries(entries.map(([key, entry]) => [key, canonical(entry)]));
}
export async function pageOperationHash(target: EditingPageTarget, input: Omit<EditingPageApplyInput, "dryRun">): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(canonical({ target, ...input, operations: input.operations.map(pageOperationWire) })));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
export function editingOperationProblem(error: unknown, index: number): Extract<ApplyRejection, { status: "validation_failed" }> {
  return { status: "validation_failed", index, reason: error instanceof DocumentValidationError ? error.reason : error instanceof Error ? error.message : "invalid operation" };
}

export function changedPageNodeIds(before: PageDocument, after: PageDocument): string[] {
  const entries = (document: PageDocument) => new Map(walkNodes(document).flatMap(({ node, path }) => {
    if (node.type === "text") return [];
    const { children, ...rest } = node.type === "element" ? node : { ...node, children: undefined };
    return [[node.id, JSON.stringify([path, rest, children?.map((child) => child.type === "text" ? child.text : { id: child.id })])] as const];
  }));
  const old = entries(before), next = entries(after);
  return [...new Set([...old.keys(), ...next.keys()])].filter((id) => old.get(id) !== next.get(id));
}
type RebaseOperation = Extract<EditorOperationById, { type: "text" | "style" | "attribute" | "prop" }>;
function sameValue(left: unknown, right: unknown): boolean { return JSON.stringify(canonical(left ?? null)) === JSON.stringify(canonical(right ?? null)); }
function locatedNode(document: PageDocument, nodeId: string) {
  const matches = walkNodes(document).filter(({ node }) => node.type !== "text" && node.id === nodeId);
  return matches.length === 1 ? matches[0] : undefined;
}
function parentIdAt(document: PageDocument, path: readonly number[]): string | null | undefined {
  if (path.length === 1) return null;
  try {
    const parent = nodeAt(document, path.slice(0, -1));
    return parent.type === "element" ? parent.id : undefined;
  } catch { return undefined; }
}
function rebaseTarget(document: PageDocument, operation: RebaseOperation): { parentId: string | null; oldValue: unknown } | undefined {
  if (operation.type === "text") {
    const parentPath = operation.parentId === null ? [] : locatedNode(document, operation.parentId)?.path;
    if (!parentPath) return undefined;
    try {
      const path = [...parentPath, ...operation.childPath], node = nodeAt(document, path);
      if (node.type !== "text") return undefined;
      const parentId = parentIdAt(document, path);
      return parentId === undefined ? undefined : { parentId, oldValue: node.text };
    } catch { return undefined; }
  }
  const located = locatedNode(document, operation.nodeId);
  if (!located) return undefined;
  const parentId = parentIdAt(document, located.path);
  if (parentId === undefined) return undefined;
  const node = located.node;
  if (operation.type === "style") {
    if (node.type === "text") return undefined;
    const declarations = operation.breakpoint === "base" ? node.style?.base : node.style?.responsive?.find(({ minWidth }) => minWidth === operation.breakpoint)?.declarations;
    return { parentId, oldValue: declarations?.[operation.property] };
  }
  if (operation.type === "attribute") return node.type === "element" ? { parentId, oldValue: node.attrs?.[operation.name] } : undefined;
  return node.type === "component" ? { parentId, oldValue: node.props[operation.name] } : undefined;
}
function unmetRebasePreconditions(document: PageDocument, operation: EditorOperationById, index: number): PageOperationUnmetPrecondition[] {
  if (!["text", "style", "attribute", "prop"].includes(operation.type)) return [{ index, condition: "rebase_supported" }];
  const change = operation as RebaseOperation, preconditions = change.preconditions as PageOperationPreconditions | undefined;
  if (!preconditions) return [{ index, condition: "preconditions" }];
  if (change.type === "text") {
    if (change.childPath.length !== 1) return [{ index, condition: "rebase_supported" }];
    if (!preconditions.textPathContext) return [{ index, condition: "preconditions" }];
    const textPathContext = pageOperationTextPathContext(document, change.parentId, change.childPath);
    if (!textPathContext) return [{ index, condition: "rebase_supported" }];
    if (!sameValue(textPathContext, preconditions.textPathContext)) return [{ index, condition: "child_path" }];
  }
  const target = rebaseTarget(document, change);
  if (!target) return [{ index, condition: "node_exists" }];
  if (change.type === "attribute") {
    const node = locatedNode(document, change.nodeId)?.node;
    if (node?.type !== "element") return [{ index, condition: "node_exists" }];
    const pairedFormField = ["input", "select", "textarea", "button", "option", "fieldset", "label"].includes(node.tag)
      && ["id", "name", "htmlFor", "for", "type"].includes(change.name);
    if (change.name === "id" || change.name === "htmlFor" || pairedFormField) return [{ index, condition: "rebase_supported" }];
  }
  return [
    ...(target.parentId === preconditions.parentId ? [] : [{ index, condition: "parent_id" as const }]),
    ...(sameValue(target.oldValue, preconditions.oldValue) ? [] : [{ index, condition: "old_value" as const }]),
  ];
}
export function preparePageOperations(snapshot: EditingPageSnapshot, context: PageEditingValidationContext, input: EditingPageApplyInput, journal: PageOperationJournal, dryRun: boolean): ReturnType<PageOperationTransaction["prepare"]> {
  if (PAGE_OPERATION_VERSIONS.some((name) => input[name] !== undefined && snapshot[name] !== input[name])) return { status: "conflict" };
  const options = { ...(context.components ? { components: context.components } : {}), ...(context.siteStyles ? { siteStyles: context.siteStyles } : {}) };
  let before: PageDocument;
  try { before = parsePageDocument(snapshot.document, context.blocks, options); }
  catch { return { status: "host_contract_violation" }; }
  if (before.siteId !== journal.target.siteId || before.pageId !== journal.target.pageId || before.locale !== journal.target.locale) return { status: "host_contract_violation" };
  const stale = snapshot.version !== input.baseVersion;
  if (stale && input.cmsBindings !== undefined) return { status: "conflict" };
  let document = before, index = 0;
  try {
    for (const operation of input.operations) {
      if (stale) {
        const unmetPreconditions = unmetRebasePreconditions(document, operation, index);
        if (unmetPreconditions.length) return { status: "conflict", unmetPreconditions };
      }
      document = editDocumentById(document, operation, context.blocks, context.locks, context.components, context.siteStyles);
      index++;
    }
    document = parsePageDocument(document, context.blocks, options);
  } catch (error) { return editingOperationProblem(error, Math.max(0, Math.min(index, input.operations.length - 1))); }
  const cmsBindings = input.cmsBindings === undefined ? snapshot.cmsBindings : input.cmsBindings;
  if (input.cmsBindings !== undefined && snapshot.cmsBindings === undefined) {
    return { status: "validation_failed", index: Math.max(0, input.operations.length - 1), reason: "このページでは CMS の結び付けを使用できません。" };
  }
  if (cmsBindings) {
    if (!context.cmsSchema) return { status: "host_contract_violation" };
    const problem = cmsPageBindingProblems(document, cmsBindings, context.cmsSchema)[0];
    if (problem) return { status: "validation_failed", index: Math.max(0, input.operations.length - 1), reason: problem.message };
    if (cmsBindings.detail && context.cmsPagePath !== undefined && cmsDetailBaseInvalid(cmsDetailBasePath(cmsBindings.detail, context.cmsPagePath))) {
      return { status: "validation_failed", index: Math.max(0, input.operations.length - 1), reason: "詳細ページの URL を設定してください。" };
    }
  }
  if (dryRun) {
    const diff = diffDocuments(before, document, input.cmsBindings === undefined ? {} : { limit: 299 });
    if (input.cmsBindings !== undefined && JSON.stringify(snapshot.cmsBindings) !== JSON.stringify(cmsBindings)) {
      const summary = (bindings: CmsPageBindingsDocument | null | undefined) => bindings ? "リスト " + bindings.lists.length + " 件 / 詳細 " + (bindings.detail ? "あり" : "なし") : "（なし）";
      diff.push({ path: "CMS の結び付け", before: summary(snapshot.cmsBindings), after: summary(cmsBindings) });
    }
    return { status: "valid", diff, touched: changedPageNodeIds(before, document) };
  }
  return { status: "ready", document, journal: stale ? { ...journal, rebasedFromVersion: snapshot.version } : journal,
    ...(cmsBindings === undefined ? {} : { cmsBindings }) };
}
