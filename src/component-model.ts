import { COMPONENT_LIMITS, instancesOf, instantiate, ownElements } from "./component-expand.js";
import { fitsPropField, parseComponentLibrary } from "./components.js";
import { parsePageDocument } from "./document.js";
import type { EditorLock } from "./editor-types.js";
import { copyId, nodeAt, remapWhenTargets, siblingsAt, walkNodes, type NodePath } from "./node-tree.js";
import { resolvePageStyles, type SiteStyles } from "./site-styles.js";
import type {
  BlockContracts, ComponentDefinition, ComponentKind, ComponentLibrary, ComponentPropDefinition, NodeStyle, PageDocument, PageNode, StyleDeclarations, StyleProperty
} from "./types.js";

// 部品の編集操作。すべて検証済みの新しいライブラリ・文書を返す。ページでの使用状況の確認は呼び出し側が行う。
const declarationSets = (style: NodeStyle | undefined): StyleDeclarations[] => style ? [style.base ?? {}, ...(style.responsive ?? []).map((entry) => entry.declarations), ...Object.values(style.states ?? {}),
  ...Object.values(style.pseudo ?? {}).flatMap((layer) => [layer.base ?? {}, ...(layer.responsive ?? []).map((entry) => entry.declarations), ...Object.values(layer.states ?? {})]),
  ...(style.when ?? []).map((entry) => entry.declarations),
  ...Object.values(style.richText ?? {}).flatMap(declarationSets)] : [];
/** ノードの style と、業務ブロックなら表示領域（slots）の style のすべての宣言。 */
const nodeDeclarations = (node: Exclude<PageNode, { type: "text" }>): StyleDeclarations[] =>
  [...declarationSets(node.style), ...(node.type === "component" ? Object.values(node.slots ?? {}).flatMap(declarationSets) : [])];
function componentIndex(library: ComponentLibrary, componentId: string): number {
  const index = library.components.findIndex((component) => component.id === componentId);
  if (index < 0) throw new Error("コンポーネントが見つかりません。");
  return index;
}
function replaced(library: ComponentLibrary, index: number, definition: ComponentDefinition): ComponentLibrary {
  return { ...library, components: library.components.map((component, current) => current === index ? definition : component) };
}
function checkedName(library: ComponentLibrary, name: string, except?: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("コンポーネント名を入力してください。");
  if (library.components.some((component) => component.id !== except && component.name.trim() === trimmed)) throw new Error("同じ名前のコンポーネントがあります。");
  return trimmed;
}
// 新しい部品の ID は乱数で作る。連番だと、2人が同じライブラリから同時に部品を追加したときに同じ ID になる。
// 文字は紛らわしい i・l・o・u を除いた32種で、乱数1バイトの下位5ビットを1文字にする（偏りなし。10文字で50ビット）。
const idAlphabet = "0123456789abcdefghjkmnpqrstvwxyz";
const randomComponentId = () => `component_${Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) => idAlphabet.charAt(byte & 31)).join("")}`;
function nextComponentId(library: ComponentLibrary): string {
  const used = new Set(library.components.map((component) => component.id));
  let id = randomComponentId();
  while (used.has(id)) id = randomComponentId();
  return id;
}

/** ページのノードIDに結び付くロックは、部品へ移せない。 */
export function componentCreationLock(document: PageDocument, path: NodePath, locks: readonly EditorLock[]): EditorLock | undefined {
  if (!locks.length) return undefined;
  const ids = new Set(walkNodes({ ...document, body: [nodeAt(document, path)] }).flatMap(({ node }) => node.type === "text" ? [] : [node.id]));
  return locks.find((lock) => ids.has(lock.nodeId));
}

/**
 * 選択した element を部品にしてインスタンスへ置き換える。ノード ID は前順に n1, n2… と振り直し、HTML ID は保つ。
 * siteStyles は保存形式のページの検証と、選択範囲が参照するサイト共通 token の写しに使い、返す文書へは書き戻さない。
 */
export function createComponentFromNode(document: PageDocument, path: NodePath, library: ComponentLibrary, input: { name: string; kind: ComponentKind },
  blocks: BlockContracts = {}, locks: readonly EditorLock[] = [], siteStyles?: SiteStyles): { document: PageDocument; library: ComponentLibrary; componentId: string } {
  const draft = structuredClone(document), node = nodeAt(draft, path);
  if (node.type !== "element") throw new Error("要素を選択してください。");
  const subtree = walkNodes({ ...draft, body: [node] });
  // ページ固有のロックはページのノード ID に結び付くため、部品の中へ持ち込まない。
  if (componentCreationLock(draft, path, locks)) throw new Error("データ連動値を含む要素はコンポーネントにできません。");
  const name = checkedName(library, input.name), componentId = nextComponentId(library), tokens = structuredClone(library.tokens);
  // ライブラリはサイト共通スタイルを持たないため、サイトの定義も実効値（同名はページが優先）で写す。ページで描画するときはページ・サイトの定義が写しより優先される。
  const available = resolvePageStyles(draft, siteStyles).tokens;
  for (const { node: current } of subtree) {
    if (current.type === "text") continue;
    for (const declarations of nodeDeclarations(current)) for (const value of Object.values(declarations)) {
      if (typeof value === "object" && "token" in value && !Object.hasOwn(tokens, value.token) && Object.hasOwn(available, value.token)) tokens[value.token] = structuredClone(available[value.token]!);
    }
  }
  const root = structuredClone(node);
  let counter = 0;
  const ids = new Map<string, string>();
  const renumber = (current: PageNode): void => {
    if (current.type === "text") return;
    const previous = current.id;
    current.id = `n${++counter}`;
    ids.set(previous, current.id);
    if (current.type === "element") current.children.forEach(renumber);
  };
  renumber(root);
  const rewriteWhen = (current: PageNode): void => {
    if (current.type === "text") return;
    if (current.style?.when) current.style.when = current.style.when.map((entry) => "node" in entry ? ({ ...entry, node: ids.get(entry.node) ?? entry.node }) : entry);
    if (current.type === "element") current.children.forEach(rewriteWhen);
  };
  rewriteWhen(root);
  siblingsAt(draft, path)[path.at(-1)!] = { type: "instance", id: node.id, component: componentId, ...(node.name === undefined ? {} : { name: node.name }) };
  const next = parseComponentLibrary({ ...library, tokens, components: [...library.components, { id: componentId, name, kind: input.kind, version: 1, root }] }, blocks);
  return { document: parsePageDocument(draft, blocks, { components: next, ...(siteStyles ? { siteStyles } : {}) }), library: next, componentId };
}
export function renameComponent(library: ComponentLibrary, componentId: string, name: string, blocks: BlockContracts = {}): ComponentLibrary {
  const index = componentIndex(library, componentId);
  return parseComponentLibrary(replaced(library, index, { ...library.components[index]!, name: checkedName(library, name, componentId) }), blocks);
}
export function setComponentKind(library: ComponentLibrary, componentId: string, kind: ComponentKind, blocks: BlockContracts = {}): ComponentLibrary {
  const index = componentIndex(library, componentId);
  return parseComponentLibrary(replaced(library, index, { ...library.components[index]!, kind }), blocks);
}
/** 新しい ID と「<名前> のコピー」（重複時は末尾に 2, 3…）で複製する。version は 1 から。 */
export function duplicateComponent(library: ComponentLibrary, componentId: string, blocks: BlockContracts = {}): { library: ComponentLibrary; componentId: string } {
  const source = library.components[componentIndex(library, componentId)]!, id = nextComponentId(library);
  const names = new Set(library.components.map((component) => component.name.trim()));
  const named = (suffix: string) => `${source.name.trim().slice(0, COMPONENT_LIMITS.nameLength - suffix.length)}${suffix}`;
  let index = 1, name = named(" のコピー");
  while (names.has(name)) name = named(` のコピー ${++index}`);
  const copy: ComponentDefinition = { ...structuredClone(source), id, name, version: 1 };
  return { library: parseComponentLibrary({ ...library, components: [...library.components, copy] }, blocks), componentId: id };
}
export function removeComponent(library: ComponentLibrary, componentId: string, blocks: BlockContracts = {}): ComponentLibrary {
  const index = componentIndex(library, componentId);
  if (library.components.some((component) => component.id !== componentId && instancesOf([component.root]).some((instance) => instance.component === componentId))) {
    throw new Error("他のコンポーネントから使われているため削除できません。");
  }
  return parseComponentLibrary({ ...library, components: library.components.filter((_, current) => current !== index) }, blocks);
}
/** 公開 props を設定する。definition が undefined なら公開をやめる（インスタンスの値は文書に残る）。 */
export function setComponentProp(library: ComponentLibrary, componentId: string, name: string, definition: ComponentPropDefinition | undefined, blocks: BlockContracts = {}): ComponentLibrary {
  const index = componentIndex(library, componentId), current = library.components[index]!;
  const entries = Object.entries(current.props ?? {}), position = entries.findIndex(([key]) => key === name);
  if (definition) {
    if (position < 0) entries.push([name, definition]); else entries[position] = [name, definition];
  } else if (position >= 0) entries.splice(position, 1);
  const { id, name: componentName, kind, version, root } = current;
  return parseComponentLibrary(replaced(library, index, { id, name: componentName, kind, version, root, ...(entries.length ? { props: Object.fromEntries(entries) } : {}) }), blocks);
}
/** 部品の root を1つだけ持つ編集用の文書。tokens はライブラリの値（表示・検証では resolveComponentStyles でサイト共通の同名の定義を優先する）。 */
export function componentDocument(library: ComponentLibrary, componentId: string, locale: string): PageDocument {
  const definition = library.components[componentIndex(library, componentId)]!;
  return { schemaVersion: 1, siteId: library.siteId, pageId: "component", locale, revision: library.revision, title: definition.name, tokens: structuredClone(library.tokens), body: [structuredClone(definition.root)] };
}
/** componentDocument で編集した文書を部品へ書き戻す。公開 props の対象は先に公開をやめないと削除・変更できない。 */
export function withComponentDocument(library: ComponentLibrary, componentId: string, document: PageDocument, blocks: BlockContracts = {}): ComponentLibrary {
  const index = componentIndex(library, componentId), current = library.components[index]!, root = document.body[0];
  if (document.body.length !== 1 || root?.type !== "element") throw new Error("コンポーネントには外枠の要素が1つだけ必要です。");
  const elements = ownElements(root);
  if (Object.values(current.props ?? {}).some((prop) => { const target = elements.get(prop.node); return !target || !fitsPropField(target, prop.field); })) {
    throw new Error("ページごとの値に使っている要素は削除・変更できません。先にページごとの値を解除してください。");
  }
  return parseComponentLibrary({ ...replaced(library, index, { ...current, root: structuredClone(root) }), tokens: structuredClone(document.tokens) }, blocks);
}
/** 保存済みの定義と内容（version 以外）が異なる部品だけ、保存済みの version + 1 にする。 */
export function bumpChangedComponentVersions(library: ComponentLibrary, saved: ComponentLibrary | undefined): ComponentLibrary {
  const previous = new Map((saved?.components ?? []).map((component) => [component.id, component]));
  const content = (component: ComponentDefinition) => JSON.stringify({ ...component, version: 0 });
  const result = structuredClone(library);
  for (const component of result.components) {
    const before = previous.get(component.id);
    if (before) component.version = content(component) === content(before) ? before.version : before.version + 1;
  }
  return result;
}
/**
 * インスタンスを1段だけ展開した element に置き換える。root はインスタンスの ID を保ち、内側は部品の ID
 * （文書で使用済みなら _copy<n> を付ける）にする。入れ子の部品はインスタンスのまま残す。
 * 文書にない部品ライブラリの token は値として埋め込む。文書へ token を写すと、同じ文書の他のインスタンスが
 * 以後のライブラリの token の変更を受けなくなるため。
 */
export function detachInstance(document: PageDocument, path: NodePath, library: ComponentLibrary, blocks: BlockContracts = {}): PageDocument {
  const draft = structuredClone(document), node = nodeAt(draft, path);
  if (node.type !== "instance") throw new Error("配置したコンポーネントを選択してください。");
  const definition = library.components.find((component) => component.id === node.component);
  if (!definition) throw new Error("コンポーネントが見つかりません。");
  const used = new Set(walkNodes(draft).flatMap(({ node }) => node.type === "text" ? [] : [node.id])), ids = new Map<string, string>();
  const rename = (current: PageNode): void => {
    if (current.type === "text") return;
    const previous = current.id;
    if (used.has(current.id)) current.id = copyId(current.id, used); else used.add(current.id);
    ids.set(previous, current.id);
    if (current.type === "element") current.children.forEach(rename);
  };
  // 部品の定義の when は部品の中を指すので、切り離した後の ID へ付け替える。インスタンスの上書きはページのノードを指すので重ねた後も触らない。
  const root = instantiate(node, definition, (local) => {
    ids.set(local.id, node.id);
    local.children.forEach(rename);
    local.id = node.id;
    remapWhenTargets([local], (id) => ids.get(id) ?? id);
  });
  const inline = (current: PageNode): void => {
    if (current.type === "text" || current.type === "instance") return;
    for (const declarations of nodeDeclarations(current)) for (const [property, value] of Object.entries(declarations)) {
      if (typeof value === "object" && "token" in value && !Object.hasOwn(draft.tokens, value.token) && Object.hasOwn(library.tokens, value.token)) declarations[property as StyleProperty] = library.tokens[value.token]!.value;
    }
    if (current.type === "element") current.children.forEach(inline);
  };
  inline(root);
  siblingsAt(draft, path)[path.at(-1)!] = root;
  return parsePageDocument(draft, blocks, { components: library });
}
