/**
 * 一覧の、読み手が操作する絞り込みと並べ替え（`lists[].refine`）。
 * 条件の形と、公開物に足す値・選択肢を扱う。結び付けの検証と解決は cms-page-bindings、ブラウザの操作は cms-list-runtime。
 */
import { cmsArray, cmsId, type CmsField } from "./cms-v2-schema.js";
import { isIsoTimestamp } from "./collection-model.js";
import type { ElementNode, PageNode } from "./types.js";
import { fail, identifier, keys, record, string } from "./validation-utils.js";

/** 選択肢は `templateNodeId`（チェックボックスは複数、ラジオは1つ）、はい/いいえは `inputNodeId`、数値・日時の範囲は `minNodeId` / `maxNodeId`。 */
export type CmsPageReaderFilter =
  | { readonly fieldId: string; readonly templateNodeId: string }
  | { readonly fieldId: string; readonly inputNodeId: string }
  | { readonly fieldId: string; readonly minNodeId?: string; readonly maxNodeId?: string; readonly timeZone?: string };
/** `fieldId` の無い選択肢は一覧の最初の並び（`order` の指定どおり）。 */
export type CmsPageSortOption = { readonly label: string; readonly fieldId?: string; readonly direction?: "asc" | "desc" };
export type CmsPageListSort = { readonly templateNodeId: string; readonly options: readonly CmsPageSortOption[] };
export type CmsPageListRefine = {
  readonly filters: readonly CmsPageReaderFilter[];
  readonly sort?: CmsPageListSort;
  /** 条件をすべて外すボタン。 */
  readonly clearNodeId?: string;
  /** 件数と0件の説明。一覧に `search` があれば、その要素を使うので指定しない。 */
  readonly statusNodeId?: string;
  readonly emptyNodeId?: string;
};

const FILTER_LIMIT = 8, SORT_LIMIT = 12;

export function isCmsChoiceFilter(filter: CmsPageReaderFilter): filter is Extract<CmsPageReaderFilter, { templateNodeId: string }> {
  return "templateNodeId" in filter;
}
export function isCmsBooleanFilter(filter: CmsPageReaderFilter): filter is Extract<CmsPageReaderFilter, { inputNodeId: string }> {
  return "inputNodeId" in filter;
}
export function isCmsRangeFilter(filter: CmsPageReaderFilter): filter is Extract<CmsPageReaderFilter, { minNodeId?: string }> {
  return !isCmsChoiceFilter(filter) && !isCmsBooleanFilter(filter);
}

/** 読み手の絞り込みに使える型と、その操作の形。 */
export function cmsReaderFilterKind(type: CmsField["type"] | undefined): "choice" | "boolean" | "range" | undefined {
  if (type === "select" || type === "tags" || type === "reference") return "choice";
  if (type === "boolean") return "boolean";
  if (type === "number" || type === "datetime") return "range";
  return undefined;
}

/** `allowNoCondition` は、地図の範囲で絞る一覧。絞り込みが無くても、件数・0件・解除の要素を持てる。 */
export function parseCmsListRefine(input: unknown, path: string, allowNoCondition = false): CmsPageListRefine {
  const source = record(input, path);
  keys(source, ["filters", "sort", "clearNodeId", "statusNodeId", "emptyNodeId"], path);
  const filters = cmsArray(source.filters, path + ".filters", FILTER_LIMIT).map((entry, index): CmsPageReaderFilter => {
    const at = `${path}.filters[${index}]`, value = record(entry, at);
    if (value.templateNodeId !== undefined) {
      keys(value, ["fieldId", "templateNodeId"], at);
      return { fieldId: cmsId(value.fieldId, at + ".fieldId"), templateNodeId: identifier(value.templateNodeId, at + ".templateNodeId") };
    }
    if (value.inputNodeId !== undefined) {
      keys(value, ["fieldId", "inputNodeId"], at);
      return { fieldId: cmsId(value.fieldId, at + ".fieldId"), inputNodeId: identifier(value.inputNodeId, at + ".inputNodeId") };
    }
    keys(value, ["fieldId", "minNodeId", "maxNodeId", "timeZone"], at);
    if (value.minNodeId === undefined && value.maxNodeId === undefined) fail(at, "filter needs a control element");
    let timeZone: string | undefined;
    if (value.timeZone !== undefined) {
      timeZone = string(value.timeZone, at + ".timeZone", 64);
      try { new Intl.DateTimeFormat(undefined, { timeZone }); } catch { fail(at + ".timeZone", "unsupported time zone"); }
    }
    return { fieldId: cmsId(value.fieldId, at + ".fieldId"),
      ...(value.minNodeId === undefined ? {} : { minNodeId: identifier(value.minNodeId, at + ".minNodeId") }),
      ...(value.maxNodeId === undefined ? {} : { maxNodeId: identifier(value.maxNodeId, at + ".maxNodeId") }),
      ...(timeZone === undefined ? {} : { timeZone }) };
  });
  if (new Set(filters.map(({ fieldId }) => fieldId)).size !== filters.length) fail(path + ".filters", "expected distinct filter field IDs");
  let sort: CmsPageListSort | undefined;
  if (source.sort !== undefined) {
    const at = path + ".sort", value = record(source.sort, at);
    keys(value, ["templateNodeId", "options"], at);
    const options = cmsArray(value.options, at + ".options", SORT_LIMIT).map((entry, index): CmsPageSortOption => {
      const optionPath = `${at}.options[${index}]`, option = record(entry, optionPath);
      keys(option, ["label", "fieldId", "direction"], optionPath);
      const label = string(option.label, optionPath + ".label", 80);
      if (!label.trim()) fail(optionPath + ".label", "sort option needs a label");
      if (index === 0) {
        if (option.fieldId !== undefined || option.direction !== undefined) fail(optionPath, "the first sort option is the list order");
        return { label };
      }
      if (option.direction !== "asc" && option.direction !== "desc") fail(optionPath + ".direction", "invalid CMS order direction");
      return { label, fieldId: cmsId(option.fieldId, optionPath + ".fieldId"), direction: option.direction };
    });
    if (options.length < 2) fail(at + ".options", "sort needs at least two options");
    if (new Set(options.map(({ fieldId, direction }) => `${fieldId}:${direction}`)).size !== options.length) fail(at + ".options", "expected distinct sort options");
    sort = { templateNodeId: identifier(value.templateNodeId, at + ".templateNodeId"), options };
  }
  if (!filters.length && !sort && !allowNoCondition) fail(path, "refine needs a filter or a sort");
  return { filters, ...(sort ? { sort } : {}),
    ...(source.clearNodeId === undefined ? {} : { clearNodeId: identifier(source.clearNodeId, path + ".clearNodeId") }),
    ...(source.statusNodeId === undefined ? {} : { statusNodeId: identifier(source.statusNodeId, path + ".statusNodeId") }),
    ...(source.emptyNodeId === undefined ? {} : { emptyNodeId: identifier(source.emptyNodeId, path + ".emptyNodeId") }) };
}

/** 条件が使うページの要素の ID。 */
export function cmsRefineNodeIds(refine: CmsPageListRefine): string[] {
  return [...refine.filters.flatMap((filter) => isCmsChoiceFilter(filter) ? [filter.templateNodeId]
    : isCmsBooleanFilter(filter) ? [filter.inputNodeId]
    : [filter.minNodeId, filter.maxNodeId].filter((id): id is string => id !== undefined)),
    ...(refine.sort ? [refine.sort.templateNodeId] : []),
    ...[refine.clearNodeId, refine.statusNodeId, refine.emptyNodeId].filter((id): id is string => id !== undefined)];
}

const elements = (node: ElementNode): ElementNode[] => [node, ...node.children.flatMap((child) => child.type === "element" ? elements(child) : [])];
const hasCaption = (node: ElementNode): boolean => node.children.some((child) => child.type === "text" ? !!child.text.trim() : child.type === "element" && hasCaption(child));
const isChoiceInput = (node: ElementNode): boolean => node.tag === "input" && (node.attrs?.type === "checkbox" || node.attrs?.type === "radio");
/** 選択肢の見本。name の無いチェックボックスかラジオを1つだけ持ち、見出しの文字がある要素なら、その入力を返す。 */
export function cmsChoiceTemplateInput(template: ElementNode): ElementNode | undefined {
  const all = elements(template);
  if (all.some((node) => ["input", "textarea", "select", "button", "a", "form"].includes(node.tag) && !isChoiceInput(node) || node.embed || node.icon || node.asset)) return undefined;
  const inputs = all.filter(isChoiceInput);
  return inputs.length === 1 && inputs[0]!.attrs?.name === undefined && hasCaption(template) ? inputs[0] : undefined;
}

export type CmsChoiceOption = { readonly value: string; readonly label: string; readonly checked?: true };

/** 見本を選択肢の数だけ複製する。要素の ID は作り直し、入力の値と最初の文字を選択肢にする。 */
export function repeatCmsChoiceTemplate(template: ElementNode, options: readonly CmsChoiceOption[], newId: () => string,
  onCopy: (renderedId: string, templateId: string) => void): { readonly nodes: ElementNode[]; readonly inputIds: string[] } {
  const inputIds: string[] = [];
  const nodes = options.map((option) => {
    const htmlIds = new Map<string, string>();
    for (const node of elements(template)) if (typeof node.attrs?.id === "string") htmlIds.set(node.attrs.id, newId());
    let captioned = false;
    const copy = (node: PageNode): PageNode => {
      if (node.type === "text") {
        if (captioned || !node.text.trim()) return { ...node };
        captioned = true;
        return { type: "text", text: option.label };
      }
      if (node.type !== "element") return node;
      const id = newId();
      onCopy(id, node.id);
      let attrs = node.attrs ? { ...node.attrs } : undefined;
      if (attrs) {
        if (typeof attrs.id === "string") attrs.id = htmlIds.get(attrs.id)!;
        if (typeof attrs.htmlFor === "string") attrs.htmlFor = htmlIds.get(attrs.htmlFor) ?? attrs.htmlFor;
      }
      if (isChoiceInput(node)) {
        attrs = { ...attrs, value: option.value };
        delete attrs.checked;
        if (option.checked) attrs.checked = true;
        if (attrs["aria-label"] !== undefined) attrs["aria-label"] = option.label;
        inputIds.push(id);
      }
      return { ...node, id, ...(attrs ? { attrs } : {}), children: node.children.map(copy) };
    };
    return copy(template) as ElementNode;
  });
  return { nodes, inputIds };
}

/** 絞り込みに使う項目の値。選択肢は文字の配列、はい/いいえは 1/0、範囲は数値か日付（`YYYY-MM-DD`）。値が無ければ null。 */
export function cmsReaderFilterValue(kind: "choice" | "boolean" | "range", value: unknown, date: (timestamp: string) => string | undefined): string[] | number | string | null {
  if (kind === "choice") return (Array.isArray(value) ? value : [value]).filter((entry): entry is string => typeof entry === "string" && !!entry);
  if (kind === "boolean") return value === true ? 1 : 0;
  if (typeof value === "number") return value;
  return isIsoTimestamp(value) ? date(value) ?? null : null;
}

/** 並べ替えに使う項目の値。数値と日時は大きさ、ほかは文字。値が無ければ null（最後に並ぶ）。 */
export function cmsSortValue(type: CmsField["type"], value: unknown): number | string | null {
  if (type === "number") return typeof value === "number" ? value : null;
  if (type === "datetime") return isIsoTimestamp(value) ? Date.parse(value) : null;
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null;
}
