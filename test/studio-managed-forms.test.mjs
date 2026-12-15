import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const bundle = await build({
  stdin: { contents: 'export * from "./studio/managed-forms.ts";', resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
  bundle: true, format: "esm", platform: "node", target: "node22", write: false
});
const forms = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

const t = (text) => ({ type: "text", text });
const el = (id, tag, attrs = {}, children = [], extra = {}) => ({ type: "element", id, tag, attrs, children, ...extra });
const label = (id, htmlFor, text) => el(id, "label", { htmlFor }, [t(text)]);
const contactForm = (children, extra = {}) => ({
  schemaVersion: 1, siteId: "site", pageId: "contact", locale: "ja", revision: 1, title: "お問い合わせ", meta: {}, tokens: {},
  body: [el("contact", "form", { name: "contact" }, children, { name: "お問い合わせフォーム", ...extra })]
});
const standard = () => contactForm([
  label("l-name", "name", "お名前"), el("name", "input", { id: "name", name: "name", type: "text", required: true }),
  label("l-org", "org", "会社・団体名"), el("org", "input", { id: "org", name: "organization", type: "text" }),
  label("l-mail", "mail", "メールアドレス"), el("mail", "input", { id: "mail", name: "email", type: "email", required: true }),
  label("l-tel", "tel", "電話番号"), el("tel", "input", { id: "tel", name: "phone", type: "tel" }),
  el("kind", "fieldset", { name: "category" }, [
    el("kind-legend", "legend", {}, [t("ご相談の種類")]),
    el("k1", "input", { id: "k1", name: "category", type: "radio", value: "service", required: true }), label("lk1", "k1", "サービスの導入"),
    el("k2", "input", { id: "k2", name: "category", type: "radio", value: "press" }), label("lk2", "k2", "取材")
  ]),
  label("l-msg", "msg", "お問い合わせ内容"), el("msg", "textarea", { id: "msg", name: "message", required: true }),
  el("agree", "input", { id: "agree", name: "consent", type: "checkbox", value: "yes", required: true }), label("l-agree", "agree", "個人情報の取り扱いに同意します"),
  el("send", "button", { type: "submit" }, [t("送信する")])
]);

test("a published form is listed with labels, options and required fields", () => {
  const { forms: list, problems } = forms.extractManagedForms(standard(), () => "/contact/thanks");
  assert.deepEqual(problems, []);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "contact"); assert.equal(list[0].title, "お問い合わせフォーム"); assert.equal(list[0].completionPath, "/contact/thanks");
  assert.deepEqual(list[0].fields.map((field) => [field.name, field.kind, field.label, field.required]), [
    ["name", "text", "お名前", true], ["organization", "text", "会社・団体名", false], ["email", "email", "メールアドレス", true], ["phone", "tel", "電話番号", false],
    ["category", "radio", "ご相談の種類", true], ["message", "textarea", "お問い合わせ内容", true], ["consent", "checkbox", "個人情報の取り扱いに同意します", true]
  ]);
  assert.deepEqual(list[0].fields[4].options, [{ value: "service", label: "サービスの導入" }, { value: "press", label: "取材" }]);
});

test("wrapped labels are used for fields and choice notifications", () => {
  const document = contactForm([
    el("name-label", "label", {}, [t("お名前"), el("name", "input", { name: "name" })]),
    el("group", "fieldset", {}, [
      el("legend", "legend", {}, [t("種類")]),
      el("choice-label", "label", {}, [el("choice", "input", { name: "category", type: "checkbox", value: "1" }), t("ご相談")])
    ]),
    el("send", "button", { type: "submit" }, [t("送信")])
  ]);
  const [form] = forms.extractManagedForms(document).forms;
  assert.equal(form.fields[0].label, "お名前");
  assert.equal(form.fields[1].label, "種類");
  assert.deepEqual(form.fields[1].options, [{ value: "1", label: "ご相談" }]);
  assert.equal(forms.parseManagedFormSubmission({ name: "例", category: "1" }, form).entries[1].value, "ご相談");
});

test("form publication inspection ignores standalone presentation controls", () => {
  const document = contactForm([
    label("l-name", "name", "お名前"), el("name", "input", { id: "name", name: "name", type: "text" }),
    el("send", "button", { type: "submit" }, [t("送信")])
  ]);
  document.body.unshift(
    label("l-toggle", "toggle", "表示を切り替える"),
    el("toggle", "input", { id: "toggle", type: "checkbox" }),
    el("open", "button", { type: "button" }, [t("開く")])
  );
  const result = forms.extractManagedForms(document);
  assert.equal(result.forms.length, 1);
  assert.deepEqual(result.forms[0].fields.map(({ name }) => name), ["name"]);
  assert.deepEqual(result.problems, []);
});

test("forms that cannot be sent stop the publish with a reason", () => {
  const file = contactForm([el("f", "input", { name: "attachment", type: "file" }), el("s", "button", { type: "submit" }, [t("送信")])]);
  assert.deepEqual(forms.extractManagedForms(file).problems, [{ formId: "contact", code: "unsupported_control", name: "attachment" }]);
  const password = contactForm([el("p", "input", { name: "secret", type: "password" }), el("s", "button", { type: "submit" }, [t("送信")])]);
  assert.equal(forms.extractManagedForms(password).problems[0].code, "unsupported_control");
  const duplicate = contactForm([el("a", "input", { name: "name" }), el("b", "textarea", { name: "name" }), el("s", "button", { type: "submit" }, [t("送信")])]);
  assert.deepEqual(forms.extractManagedForms(duplicate).problems, [{ formId: "contact", code: "duplicate_name", name: "name" }]);
  assert.deepEqual(forms.extractManagedForms(contactForm([el("a", "input", { name: "name" })])).problems, [{ formId: "contact", code: "missing_submit" }]);
  const many = contactForm([...Array.from({ length: 31 }, (_, index) => el(`i${index}`, "input", { name: `f${index}` })), el("s", "button", { type: "submit" }, [t("送信")])]);
  assert.equal(forms.extractManagedForms(many).problems[0].code, "too_many_controls");
  assert.equal(forms.extractManagedForms(file).forms.length, 0, "a form with problems is not listed");
});

test("submissions are checked once against the published form", () => {
  const [form] = forms.extractManagedForms(standard()).forms;
  const valid = { name: " 鎌倉 花子 ", email: "hanako@example.com", phone: "0467-00-0000", category: "press", message: "1行目\r\n2行目", consent: "yes" };
  const ok = forms.parseManagedFormSubmission(valid, form);
  assert.equal(ok.ok, true); assert.equal(ok.replyTo, "hanako@example.com");
  assert.deepEqual(ok.entries.map((entry) => [entry.label, entry.value]), [
    ["お名前", "鎌倉 花子"], ["メールアドレス", "hanako@example.com"], ["電話番号", "0467-00-0000"], ["ご相談の種類", "取材"], ["お問い合わせ内容", "1行目\n2行目"], ["個人情報の取り扱いに同意します", "個人情報の取り扱いに同意します"]
  ]);
  const errors = (values) => forms.parseManagedFormSubmission(values, form).errors;
  assert.deepEqual(errors({ ...valid, extra: "x" }), { extra: "unknown" });
  assert.deepEqual(errors({ ...valid, name: "  " }), { name: "required" });
  assert.deepEqual(errors({ ...valid, consent: undefined }), { consent: "required" });
  assert.deepEqual(errors({ ...valid, consent: "no" }), { consent: "invalid" });
  assert.deepEqual(errors({ ...valid, category: "other" }), { category: "invalid" });
  assert.deepEqual(errors({ ...valid, email: "hanako@example.com\r\nBcc: x@example.com" }), { email: "invalid" });
  assert.deepEqual(errors({ ...valid, email: "not-an-address" }), { email: "invalid" });
  assert.deepEqual(errors({ ...valid, phone: "call me" }), { phone: "invalid" });
  assert.deepEqual(errors({ ...valid, name: "あ".repeat(201) }), { name: "too_long" });
  assert.deepEqual(errors({ ...valid, message: "a\u0000b" }), { message: "invalid" });
  assert.deepEqual(errors({ ...valid, name: ["a", "b"] }), { name: "invalid" });
  assert.equal(forms.parseManagedFormSubmission(null, form).ok, false);
});

test("the notification keeps input out of the subject and escapes the HTML body", () => {
  const [form] = forms.extractManagedForms(standard()).forms;
  const mail = forms.managedFormNotification({ siteName: "NIHO株式会社", form, pageUrl: "https://example.com/contact", receivedAt: new Date("2026-12-02T12:05:00Z"),
    entries: [{ name: "name", label: "お名前", value: "<script>alert(1)</script>" }] });
  assert.equal(mail.subject, "【NIHO株式会社】お問い合わせフォームに送信がありました");
  assert.match(mail.text, /受付日時: 2026年12月2日 21:05（日本時間）/);
  assert.ok(mail.text.includes("<script>alert(1)</script>"), "the text body keeps the value as typed");
  assert.ok(!mail.html.includes("<script>") && mail.html.includes("&lt;script&gt;"));
  assert.equal(forms.isManagedFormEmail("a@example.com"), true);
  for (const bad of ["Name <a@example.com>", "a@example.com\n", "a@localhost", "a b@example.com"]) assert.equal(forms.isManagedFormEmail(bad), false, bad);
});

test("field names that match built-in object members are read only from the submitted values", () => {
  const document = contactForm([el("c", "input", { name: "constructor" }), el("t", "textarea", { name: "toString", required: true }), el("s", "button", { type: "submit" }, [t("送信")])]);
  const [form] = forms.extractManagedForms(document).forms;
  const ok = forms.parseManagedFormSubmission(JSON.parse('{"toString":"本文"}'), form);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.entries.map((entry) => [entry.name, entry.value]), [["toString", "本文"]]);
  assert.deepEqual(forms.parseManagedFormSubmission(JSON.parse('{"constructor":"x"}'), form).errors, { toString: "required" });
  const proto = forms.parseManagedFormSubmission(JSON.parse('{"toString":"本文","__proto__":"x"}'), form);
  assert.equal(proto.ok, false); assert.equal(proto.errors.__proto__, "unknown");
});
