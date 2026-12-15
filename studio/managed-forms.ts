import type { ElementNode, PageDocument, PageNode } from "../src/types.js";

/**
 * Studio 内サイトのフォーム（#731）。送信内容は保存せず、通知先へメールで送るだけにする。
 * ここには I/O を持たない処理だけを置く: 公開時の部品の一覧と検査、送信の検査、通知メールの文面。
 */

export type ManagedFormFieldKind = "text" | "email" | "tel" | "textarea" | "select" | "radio" | "checkbox";
export type ManagedFormOption = { readonly value: string; readonly label: string };
export type ManagedFormField = {
  readonly name: string;
  readonly kind: ManagedFormFieldKind;
  /** メールに出す項目名。label の文字、無ければ name。 */
  readonly label: string;
  readonly required: boolean;
  /** select・radio・複数の checkbox の選択肢。1 つの checkbox は送られる値を 1 件持つ。 */
  readonly options?: readonly ManagedFormOption[];
};
export type ManagedFormSchema = {
  /** form の節点の ID。送信の要求の formId。 */
  readonly id: string;
  /** 件名に使う名前（編集用の名前、無ければ form の name）。 */
  readonly title: string;
  readonly fields: readonly ManagedFormField[];
  /** 公開時に解決した完了ページの path。無ければ決まった文を出す。 */
  readonly completionPath?: string;
};
export type ManagedFormProblemCode = "unsupported_control" | "duplicate_name" | "missing_submit" | "too_many_controls";
export type ManagedFormProblem = { readonly formId: string; readonly code: ManagedFormProblemCode; readonly name?: string };

export const MANAGED_FORM_MAX_CONTROLS = 30;
export const MANAGED_FORM_MAX_NOTIFY_EMAILS = 5;
/** 送信の要求の本文の上限（バイト）。 */
export const MANAGED_FORM_MAX_BODY = 32 * 1024;
const LIMITS: Readonly<Record<"text" | "email" | "tel" | "textarea", number>> = { text: 200, email: 254, tel: 30, textarea: 5000 };
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/u;

/** 通知先・返信先に使えるメールアドレスか。表示名・コメント・改行を含む形は受け付けない。 */
export function isManagedFormEmail(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 && EMAIL.test(value);
}

function textOf(node: PageNode): string {
  if (node.type === "text") return node.text;
  if (node.type !== "element" || ["input", "select", "textarea", "button", "option"].includes(node.tag)) return "";
  return node.children.map(textOf).join("");
}
const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
const elements = (nodes: readonly PageNode[], visit: (node: ElementNode, parents: readonly ElementNode[]) => void, parents: readonly ElementNode[] = []) => {
  for (const node of nodes) if (node.type === "element") { visit(node, parents); elements(node.children, visit, [...parents, node]); }
};

type Control = { node: ElementNode; kind: ManagedFormFieldKind | "unsupported"; name: string; fieldset?: ElementNode | undefined };

/**
 * 公開する文書から、Studio が受け付けるフォームの一覧と、公開を止める問題を作る。
 * 完了ページの path はホストが解決して渡す（`completionPath`）。
 */
export function extractManagedForms(document: PageDocument, completionPath: (form: ElementNode) => string | null = () => null): { forms: ManagedFormSchema[]; problems: ManagedFormProblem[] } {
  const forms: ManagedFormSchema[] = [], problems: ManagedFormProblem[] = [];
  elements(document.body, (form) => {
    if (form.tag !== "form") return;
    const labels = new Map<string, string>(), wrappedLabels = new Map<ElementNode, string>(), controls: Control[] = [];
    let submit = false;
    elements(form.children, (node, parents) => {
      if (node.tag === "label" && typeof node.attrs?.htmlFor === "string") labels.set(node.attrs.htmlFor, clean(node.children.map(textOf).join("")));
      const label = [...parents].reverse().find((parent) => parent.tag === "label");
      if (label && (label.attrs?.htmlFor === undefined || label.attrs.htmlFor === node.attrs?.id))
        wrappedLabels.set(node, clean(label.children.map(textOf).join("")));
      if (node.tag === "button" && node.attrs?.type === "submit") submit = true;
      const name = typeof node.attrs?.name === "string" ? node.attrs.name : "";
      if (node.tag === "textarea") controls.push({ node, kind: "textarea", name });
      if (node.tag === "select") controls.push({ node, kind: "select", name });
      if (node.tag === "input") {
        const type = String(node.attrs?.type ?? "text");
        if (type === "submit") { submit = true; return; }
        const kind = type === "search" ? "text" : ["text", "email", "tel", "radio", "checkbox"].includes(type) ? type as ManagedFormFieldKind : "unsupported";
        controls.push({ node, kind, name, fieldset: [...parents].reverse().find((parent) => parent.tag === "fieldset") });
      }
    });
    const id = form.id, title = clean(form.name ?? String(form.attrs?.name ?? "フォーム")) || "フォーム";
    const labelOf = (node: ElementNode) => (typeof node.attrs?.id === "string" ? labels.get(node.attrs.id) : undefined) || wrappedLabels.get(node) || "";
    const fields: ManagedFormField[] = [], seen = new Set<string>();
    let failed = false;
    if (!submit) { problems.push({ formId: id, code: "missing_submit" }); failed = true; }
    if (controls.length > MANAGED_FORM_MAX_CONTROLS) { problems.push({ formId: id, code: "too_many_controls" }); failed = true; }
    for (const control of controls) {
      if (control.kind === "unsupported") { problems.push({ formId: id, code: "unsupported_control", name: control.name }); failed = true; continue; }
      if (seen.has(control.name)) continue;
      const group = controls.filter((other) => other.name === control.name);
      const grouped = control.kind === "radio" || control.kind === "checkbox";
      if (group.length > 1 && (!grouped || group.some((other) => other.kind !== control.kind))) {
        problems.push({ formId: id, code: "duplicate_name", name: control.name }); failed = true; seen.add(control.name); continue;
      }
      seen.add(control.name);
      const required = group.some((other) => other.node.attrs?.required === true);
      if (control.kind === "select") {
        const options = control.node.children.flatMap((option) => option.type === "element" && option.tag === "option" && option.attrs?.disabled !== true
          ? [{ value: String(option.attrs?.value ?? clean(option.children.map((child) => child.type === "text" ? child.text : "").join(""))), label: clean(option.children.map((child) => child.type === "text" ? child.text : "").join("")) }] : []);
        fields.push({ name: control.name, kind: "select", label: labelOf(control.node) || control.name, required, options: options.filter((option) => option.value !== "") });
        continue;
      }
      if (grouped) {
        const options = group.map((other) => ({ value: String(other.node.attrs?.value ?? "on"), label: labelOf(other.node) || String(other.node.attrs?.value ?? "on") }));
        const legend = control.fieldset?.children.find((child): child is ElementNode => child.type === "element" && child.tag === "legend");
        const caption = (legend ? clean(legend.children.map(textOf).join("")) : "") || (group.length === 1 ? labelOf(control.node) : "") || control.name;
        fields.push({ name: control.name, kind: control.kind, label: caption, required, options });
        continue;
      }
      fields.push({ name: control.name, kind: control.kind, label: labelOf(control.node) || control.name, required });
    }
    if (failed) return;
    const path = completionPath(form);
    forms.push({ id, title, fields, ...(path ? { completionPath: path } : {}) });
  });
  return { forms, problems };
}

export type ManagedFormEntry = { readonly name: string; readonly label: string; readonly value: string };
export type ManagedFormSubmissionResult =
  | { readonly ok: true; readonly entries: readonly ManagedFormEntry[]; readonly replyTo?: string }
  | { readonly ok: false; readonly errors: Readonly<Record<string, "required" | "invalid" | "too_long" | "unknown">> };

/** 送信の値を、公開版のフォームの一覧だけで 1 回だけ検査する。知らない項目は受け付けない。 */
export function parseManagedFormSubmission(input: unknown, form: ManagedFormSchema): ManagedFormSubmissionResult {
  const errors = Object.create(null) as Record<string, "required" | "invalid" | "too_long" | "unknown">;
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: { $fields: "invalid" } };
  const source = input as Record<string, unknown>;
  for (const key of Object.keys(source)) if (!form.fields.some((field) => field.name === key)) errors[key] = "unknown";
  const entries: ManagedFormEntry[] = [];
  let replyTo: string | undefined;
  const emails = form.fields.filter((field) => field.kind === "email");
  for (const field of form.fields) {
    // 送られなかった欄は、name が constructor などでもプロトタイプの値を読まない。
    const raw = Object.hasOwn(source, field.name) ? source[field.name] : undefined;
    const multiple = field.kind === "checkbox" && (field.options?.length ?? 0) > 1;
    const values = raw === undefined || raw === null || raw === "" ? [] : Array.isArray(raw) ? raw : [raw];
    if (!values.every((value): value is string => typeof value === "string") || !multiple && values.length > 1 || values.length > 50) { errors[field.name] = "invalid"; continue; }
    const normalized = values.map((value) => field.kind === "textarea" ? value.replace(/\r\n?/gu, "\n") : value.trim());
    if (!normalized.length || normalized.every((value) => !value.trim())) { if (field.required) errors[field.name] = "required"; continue; }
    const control = field.kind === "textarea" ? /[\u0000-\u0009\u000b-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u;
    if (normalized.some((value) => control.test(value))) { errors[field.name] = "invalid"; continue; }
    if (field.kind in LIMITS && normalized.some((value) => [...value].length > LIMITS[field.kind as keyof typeof LIMITS])) { errors[field.name] = "too_long"; continue; }
    if (field.kind === "email" && !isManagedFormEmail(normalized[0])) { errors[field.name] = "invalid"; continue; }
    if (field.kind === "tel" && !/^[0-9+\-() ]+$/u.test(normalized[0]!)) { errors[field.name] = "invalid"; continue; }
    if (field.options && normalized.some((value) => !field.options!.some((option) => option.value === value))) { errors[field.name] = "invalid"; continue; }
    const shown = field.options ? normalized.map((value) => field.options!.find((option) => option.value === value)?.label || value) : normalized;
    entries.push({ name: field.name, label: field.label, value: shown.join("、") });
    if (field.kind === "email" && emails.length === 1) replyTo = normalized[0];
  }
  return Object.keys(errors).length ? { ok: false, errors: { ...errors } } : { ok: true, entries, ...(replyTo ? { replyTo } : {}) };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/gu, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
const subjectText = (value: string) => clean(value).slice(0, 120);

/** 日本時間の「2026年12月2日 21:05」。 */
export function managedFormReceivedAt(date: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}年${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
}

/** 通知メールの文面。件名に入力値を入れない。本文はテキストと escape した HTML。 */
export function managedFormNotification(input: { siteName: string; form: ManagedFormSchema; pageUrl: string; receivedAt: Date; entries: readonly ManagedFormEntry[] }): { subject: string; text: string; html: string } {
  const site = subjectText(input.siteName) || "サイト", title = subjectText(input.form.title);
  const subject = `【${site}】${title}に送信がありました`;
  const head = [`${site} のフォーム「${title}」に送信がありました。`, `受付日時: ${managedFormReceivedAt(input.receivedAt)}（日本時間）`, `ページ: ${input.pageUrl}`];
  const text = [...head, "", ...input.entries.flatMap((entry) => [`■ ${entry.label}`, entry.value, ""]),
    "このメールは送信の内容を保存せずに送っています。返信すると、送信者のメールアドレス（入力があれば）に届きます。"].join("\n");
  const html = `${head.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}<dl>${input.entries.map((entry) =>
    `<dt><strong>${escapeHtml(entry.label)}</strong></dt><dd style="margin:0 0 16px;white-space:pre-wrap">${escapeHtml(entry.value)}</dd>`).join("")}</dl>`
    + "<p>このメールは送信の内容を保存せずに送っています。返信すると、送信者のメールアドレス（入力があれば）に届きます。</p>";
  return { subject, text, html };
}

/** テスト送信の文面。 */
export function managedFormTestNotification(siteName: string, sentAt: Date): { subject: string; text: string; html: string } {
  const site = subjectText(siteName) || "サイト";
  const lines = [`${site} のフォームの通知先の確認です。`, `送信日時: ${managedFormReceivedAt(sentAt)}（日本時間）`, "このメールが届いていれば、フォームの通知はこの宛先に届きます。迷惑メールに入っていないかも確かめてください。"];
  return { subject: `【${site}】フォームの通知の確認`, text: lines.join("\n"), html: lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("") };
}

const FORM_KINDS: readonly string[] = ["text", "email", "tel", "textarea", "select", "radio", "checkbox"];
const plainText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const pick = (value: Record<string, unknown>, keys: readonly string[], ignoreUnknownKeys: boolean) => ignoreUnknownKeys
  ? Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]))
  : Object.keys(value).every((key) => keys.includes(key)) ? value : null;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** 公開 manifest の route が持つフォームの一覧を確かめる。書くときは項目の完全一致、読むときは後の版が足した項目を読み飛ばす。 */
export function parseManagedFormSchemas(value: unknown, options: { readonly ignoreUnknownKeys?: boolean } = {}): ManagedFormSchema[] | null {
  const loose = options.ignoreUnknownKeys === true;
  if (!Array.isArray(value) || value.length > 20) return null;
  const forms: ManagedFormSchema[] = [], ids = new Set<string>();
  for (const raw of value) {
    const form = isObject(raw) ? pick(raw, ["id", "title", "fields", "completionPath"], loose) : null;
    if (!form || typeof form.id !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,119}$/u.test(form.id) || ids.has(form.id) || !plainText(form.title, 200)
      || !Array.isArray(form.fields) || form.fields.length > MANAGED_FORM_MAX_CONTROLS
      || form.completionPath !== undefined && (!plainText(form.completionPath, 2048) || !form.completionPath.startsWith("/") || form.completionPath.startsWith("//"))) return null;
    const fields: ManagedFormField[] = [], names = new Set<string>();
    for (const rawField of form.fields) {
      const field = isObject(rawField) ? pick(rawField, ["name", "kind", "label", "required", "options"], loose) : null;
      if (!field || typeof field.name !== "string" || !/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/u.test(field.name) || names.has(field.name)
        || typeof field.kind !== "string" || !FORM_KINDS.includes(field.kind) || !plainText(field.label, 300) || typeof field.required !== "boolean") return null;
      let options: ManagedFormOption[] | undefined;
      if (field.options !== undefined) {
        if (!Array.isArray(field.options) || field.options.length > 100) return null;
        options = [];
        for (const rawOption of field.options) {
          const option = isObject(rawOption) ? pick(rawOption, ["value", "label"], loose) : null;
          if (!option || !plainText(option.value, 500) || !plainText(option.label, 300)) return null;
          options.push({ value: option.value, label: option.label });
        }
      }
      names.add(field.name);
      fields.push({ name: field.name, kind: field.kind as ManagedFormFieldKind, label: field.label, required: field.required, ...(options ? { options } : {}) });
    }
    ids.add(form.id);
    forms.push({ id: form.id, title: form.title, fields, ...(form.completionPath !== undefined ? { completionPath: form.completionPath as string } : {}) });
  }
  return forms;
}
