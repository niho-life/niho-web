import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const bundle = await build({
  stdin: { contents: 'export { initializePublicForms } from "./studio/public-forms.ts";', resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
  bundle: true, format: "esm", platform: "neutral", target: "es2022", write: false
});
const source = `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`;

function page() {
  const dom = new JSDOM(`<!doctype html><html lang="ja"><head><script type="application/json" id="nw-forms-config">${JSON.stringify({ siteKey: "site-key", submitPath: "/s/demo/_niho/forms/submit", forms: ["contact"] })}</script></head><body>
    <form data-nw-node="contact" method="dialog"><label for="name">お名前</label><input id="name" name="name" required>
    <label for="mail">メール</label><input id="mail" name="email" type="email">
    <button type="submit">送信する</button></form></body></html>`, { url: "https://sites.example/s/demo/contact" });
  const rendered = [];
  dom.window.turnstile = {
    // 本物と同じく、部品の中に応答の隠し入力を作る。
    render(container, options) {
      const response = dom.window.document.createElement("input");
      response.type = "hidden"; response.name = "cf-turnstile-response"; response.value = "token-in-dom";
      container.append(response);
      rendered.push({ container, options }); return "widget-1";
    },
    reset() { rendered.push("reset"); }
  };
  dom.window.__NIHO_FORMS_TEST__ = true;
  return { dom, rendered };
}

async function load(dom) {
  for (const key of ["window", "document", "location", "HTMLElement", "FormData"]) globalThis[key] = dom.window[key];
  const { initializePublicForms } = await import(`${source}#${Math.random()}`);
  initializePublicForms(dom.window.document);
  await new Promise((resolve) => setTimeout(resolve, 0));
}
const submit = async (dom) => {
  const form = dom.window.document.querySelector("form");
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise((resolve) => setTimeout(resolve, 0)); await new Promise((resolve) => setTimeout(resolve, 0));
};

test("the form runtime shows Turnstile, posts JSON to the site path and replaces the form when sent", async () => {
  const { dom, rendered } = page();
  const requests = [];
  globalThis.fetch = async (url, init) => { requests.push({ url, body: JSON.parse(init.body), credentials: init.credentials }); return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
  await load(dom);
  assert.equal(rendered.length, 1); assert.equal(rendered[0].options.sitekey, "site-key"); assert.equal(rendered[0].options.action, "form");
  const document = dom.window.document;
  document.querySelector("#name").value = "鎌倉 花子";
  await submit(dom);
  assert.equal(requests.length, 0, "nothing is sent before Turnstile passes");
  assert.match(document.querySelector(".nw-form-status").textContent, /確認/u);
  rendered[0].options.callback("token-1");
  await submit(dom);
  assert.deepEqual(requests, [{ url: "/s/demo/_niho/forms/submit", credentials: "omit",
    body: { path: "/s/demo/contact", formId: "contact", fields: { name: "鎌倉 花子", email: "" }, turnstileToken: "token-1" } }]);
  assert.equal(document.querySelector("form"), null);
  assert.match(document.querySelector(".nw-form-done").textContent, /送信しました/u);
});

test("field errors stay next to the fields, keep the input and reset Turnstile", async () => {
  const { dom, rendered } = page();
  globalThis.fetch = async () => new Response(JSON.stringify({ error: "invalid_fields", fields: { email: "invalid" } }), { status: 400 });
  await load(dom);
  const document = dom.window.document;
  document.querySelector("#name").value = "鎌倉 花子"; document.querySelector("#mail").value = "hanako@example";
  rendered[0].options.callback("token-1");
  await submit(dom);
  assert.equal(document.querySelector("#mail").getAttribute("aria-invalid"), "true");
  assert.match(document.querySelector(".nw-form-error").textContent, /入力の形/u);
  assert.equal(document.querySelector("#name").value, "鎌倉 花子");
  assert.ok(rendered.includes("reset"));
  globalThis.fetch = async () => new Response(JSON.stringify({ error: "delivery_failed" }), { status: 503 });
  rendered[0].options.callback("token-2");
  await submit(dom);
  assert.match(document.querySelector(".nw-form-status").textContent, /送信できませんでした/u);
  assert.equal(document.querySelector("#name").value, "鎌倉 花子");
});

test("a config with a foreign submit path is ignored", async () => {
  const { dom, rendered } = page();
  dom.window.document.getElementById("nw-forms-config").textContent = JSON.stringify({ siteKey: "k", submitPath: "https://evil.example/_niho/forms/submit", forms: ["contact"] });
  await load(dom);
  assert.equal(rendered.length, 0);
});

test("a custom domain posts to the root submit path and keeps names that match built-in members", async () => {
  const { dom, rendered } = page();
  const document = dom.window.document;
  document.getElementById("nw-forms-config").textContent = JSON.stringify({ siteKey: "site-key", submitPath: "/_niho/forms/submit", forms: ["contact"] });
  document.querySelector("#mail").setAttribute("name", "constructor");
  const requests = [];
  globalThis.fetch = async (url, init) => { requests.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
  await load(dom);
  assert.equal(rendered.length, 1, "the root submit path is accepted");
  document.querySelector("#name").value = "鎌倉 花子"; document.querySelector("#mail").value = "hanako@example.test";
  rendered[0].options.callback("token-1");
  await submit(dom);
  assert.equal(requests[0].url, "/_niho/forms/submit");
  assert.deepEqual(requests[0].body.fields, { name: "鎌倉 花子", constructor: "hanako@example.test" });
});
