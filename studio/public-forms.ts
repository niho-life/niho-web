/**
 * 公開ページのフォームの runtime（#731）。フォームのあるページだけが読み込む。
 * Turnstile を送信ボタンの前に置き、同じ host の /_niho/forms/submit へ JSON で送る。
 * 送信内容は保存しない。失敗したら入力を残し、Turnstile を作り直す。
 */
type TurnstileApi = {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
};
declare global { interface Window { turnstile?: TurnstileApi } }

const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
/** 公開時に head に置く設定（`#nw-forms-config`）。送信先はサイトの接頭辞付きの `/_niho/forms/submit`。 */
type FormsConfig = { siteKey: string; submitPath: string; forms: string[] };
function readConfig(root: Document): FormsConfig | null {
  try {
    const value = JSON.parse(root.getElementById("nw-forms-config")?.textContent ?? "null") as unknown;
    if (!value || typeof value !== "object") return null;
    const { siteKey, submitPath, forms } = value as Record<string, unknown>;
    if (typeof siteKey !== "string" || typeof submitPath !== "string" || !/^(?:\/[^/?#][^?#]*)?\/_niho\/forms\/submit$/u.test(submitPath)
      || !Array.isArray(forms) || !forms.every((id) => typeof id === "string")) return null;
    return { siteKey, submitPath, forms: forms as string[] };
  } catch { return null; }
}

type Messages = Record<"required" | "invalid" | "too_long" | "unknown" | "sending" | "sent" | "failed" | "verify" | "busy" | "network", string>;
const MESSAGES: Record<"ja" | "en", Messages> = {
  ja: {
    required: "入力してください。", invalid: "入力の形を確かめてください。", too_long: "長すぎます。短くしてください。", unknown: "入力を確かめてください。",
    sending: "送信しています…", sent: "送信しました。ありがとうございました。", failed: "送信できませんでした。時間をおいてもう一度お試しください。",
    verify: "確認に失敗しました。もう一度お試しください。", busy: "いまは送れません。しばらくしてからお試しください。", network: "通信に失敗しました。時間をおいてもう一度お試しください。"
  },
  en: {
    required: "Please fill in this field.", invalid: "Please check this field.", too_long: "This is too long.", unknown: "Please check your input.",
    sending: "Sending…", sent: "Thank you. Your message has been sent.", failed: "We could not send your message. Please try again later.",
    verify: "Verification failed. Please try again.", busy: "Too many attempts. Please try again later.", network: "Network error. Please try again later."
  }
};

let turnstileLoad: Promise<TurnstileApi> | null = null;
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  turnstileLoad ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT; script.async = true; script.defer = true;
    script.addEventListener("load", () => window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile unavailable")));
    script.addEventListener("error", () => reject(new Error("turnstile unavailable")));
    document.head.append(script);
  });
  return turnstileLoad;
}

function formValues(form: HTMLFormElement, widget: HTMLElement): Record<string, string | string[]> {
  // Turnstile は部品の中に応答の隠し入力（cf-turnstile-response）を作る。token は turnstileToken で別に送るので、部品の中の項目は集めない。
  const skip = new Set([...widget.querySelectorAll<HTMLInputElement>("[name]")].map((element) => element.name));
  // name が constructor や toString でも組み込みのプロパティを拾わないよう、プロトタイプの無い辞書にする。
  const values: Record<string, string | string[]> = Object.create(null) as Record<string, string | string[]>;
  for (const [name, value] of new FormData(form)) {
    if (typeof value !== "string" || skip.has(name)) continue;
    const previous = Object.hasOwn(values, name) ? values[name] : undefined;
    values[name] = previous === undefined ? value : Array.isArray(previous) ? [...previous, value] : [previous, value];
  }
  return values;
}

function setup(form: HTMLFormElement, formId: string, config: FormsConfig): void {
  const { siteKey } = config;
  const messages = MESSAGES[(form.closest("[lang]")?.getAttribute("lang") ?? document.documentElement.lang).startsWith("en") ? "en" : "ja"];
  const submit = form.querySelector<HTMLButtonElement | HTMLInputElement>('button[type="submit"],input[type="submit"]');
  const widget = document.createElement("div");
  widget.className = "nw-form-turnstile";
  const status = document.createElement("p");
  status.className = "nw-form-status"; status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  if (submit) { submit.before(widget); submit.after(status); } else form.append(widget, status);
  let token = "", widgetId: string | null = null, sending = false;
  loadTurnstile().then((turnstile) => {
    widgetId = turnstile.render(widget, { sitekey: siteKey, action: "form", appearance: "interaction-only",
      callback: (value: string) => { token = value; }, "expired-callback": () => { token = ""; }, "error-callback": () => { token = ""; } });
  }).catch(() => { status.textContent = messages.failed; });
  const resetTurnstile = () => { token = ""; if (widgetId && window.turnstile) window.turnstile.reset(widgetId); };
  const clearErrors = () => {
    for (const node of form.querySelectorAll(".nw-form-error")) node.remove();
    for (const node of form.querySelectorAll("[aria-invalid]")) node.removeAttribute("aria-invalid");
  };
  const showErrors = (fields: Record<string, string>) => {
    let first: HTMLElement | null = null;
    for (const [name, code] of Object.entries(fields)) {
      const controls = [...form.elements].filter((element): element is HTMLInputElement => "name" in element && (element as HTMLInputElement).name === name);
      if (!controls.length) continue;
      for (const control of controls) control.setAttribute("aria-invalid", "true");
      const message = document.createElement("small");
      message.className = "nw-form-error"; message.setAttribute("role", "alert");
      message.textContent = messages[code as keyof Messages] ?? messages.invalid;
      const anchor = controls.at(-1)!.closest("fieldset") ?? controls.at(-1)!;
      anchor.after(message);
      first ??= controls[0]!;
    }
    first?.focus();
  };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (sending) return;
    clearErrors();
    if (!form.reportValidity()) return;
    if (!token) { status.textContent = messages.verify; return; }
    sending = true; if (submit) submit.disabled = true; status.textContent = messages.sending;
    try {
      const response = await fetch(config.submitPath, {
        method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: location.pathname, formId, fields: formValues(form, widget), turnstileToken: token })
      });
      const body = await response.json().catch(() => ({})) as { ok?: boolean; completionPath?: string; error?: string; fields?: Record<string, string> };
      if (response.ok && body.ok) {
        if (typeof body.completionPath === "string" && body.completionPath.startsWith("/") && !body.completionPath.startsWith("//")) { location.assign(body.completionPath); return; }
        const done = document.createElement("p");
        done.className = "nw-form-done"; done.setAttribute("role", "status"); done.textContent = messages.sent;
        form.replaceWith(done);
        return;
      }
      resetTurnstile();
      if (response.status === 400 && body.fields) { status.textContent = ""; showErrors(body.fields); }
      else status.textContent = response.status === 403 ? messages.verify : response.status === 429 ? messages.busy : messages.failed;
    } catch {
      resetTurnstile();
      status.textContent = messages.network;
    } finally {
      sending = false; if (submit) submit.disabled = false;
    }
  });
}

export function initializePublicForms(root: Document = document): void {
  const config = readConfig(root);
  if (!config) return;
  for (const id of config.forms) {
    const form = [...root.querySelectorAll<HTMLFormElement>("form[data-nw-node]")].find((candidate) => candidate.dataset.nwNode === id);
    if (form && form.dataset.nwFormReady !== "true") { form.dataset.nwFormReady = "true"; setup(form, id, config); }
  }
}

if (typeof document !== "undefined" && typeof window !== "undefined" && !("__NIHO_FORMS_TEST__" in window)) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => initializePublicForms(), { once: true });
  else initializePublicForms();
}
