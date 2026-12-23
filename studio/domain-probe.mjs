/**
 * 独自ドメインが公開 Worker につながっているかを、外から見て判定する（#967）。Studio Worker と接続コマンドが使う。
 * 公開 Worker は、登録済みの host と公開パスの下の `/_niho/forms/submit` に決まった JSON を返す
 * （GET は 405 `method_not_allowed`、空の POST は 400 `invalid_request` か 503 `forms_not_configured`）。
 * 空の POST は入力の検査で止まるので、メールは送られない。
 */
const SUBMIT_PATH = "/_niho/forms/submit";
const TIMEOUT_MILLISECONDS = 8_000;
const MAX_BODY_BYTES = 1024;

/** 応答が小さな JSON のときだけ `error` を読む。別のサーバーの本文は読み進めない。 */
async function errorCode(response) {
  if (!/^application\/json(?:;|$)/iu.test(response.headers.get("Content-Type") ?? "") || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let text = "", total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) { await reader.cancel(); return null; }
    text += decoder.decode(value, { stream: true });
  }
  try { return JSON.parse(text + decoder.decode())?.error ?? null; } catch { return null; }
}

async function ask(url, init, request) {
  try {
    const response = await request(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS) });
    return { status: response.status, error: await errorCode(response) };
  } catch { return null; }
}

/** 530 は Cloudflare がホスト名を解決できないとき。それ以外の 5xx と通信の失敗は、一時的な障害と区別できない。 */
const undecided = (answer) => answer === null || answer.status >= 500 && answer.status !== 530;

export async function probePublicDomain({ hostname, pathPrefix }, request = fetch) {
  const origin = `https://${hostname}`, url = `${origin}${pathPrefix}${SUBMIT_PATH}`;
  const [page, form] = await Promise.all([
    ask(url, { method: "GET", headers: { Accept: "application/json", "Cache-Control": "no-cache" } }, request),
    ask(url, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: "{}" }, request)
  ]);
  if (page?.status !== 405 || page.error !== "method_not_allowed") return { state: undecided(page) ? "unknown" : "not_connected", forms: null };
  if (form?.status === 400 && form.error === "invalid_request") return { state: "connected", forms: "ready" };
  if (form?.status === 503 && form.error === "forms_not_configured") return { state: "connected", forms: "not_configured" };
  return { state: "connected", forms: undecided(form) ? null : "blocked" };
}
