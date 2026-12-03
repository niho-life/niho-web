import { pathToFileURL } from "node:url";
import { parse } from "parse5";

const GOOGLE_ORIGIN = "https://accounts.google.com";
const GOOGLE_AUTH_PATHS = new Set(["/o/oauth2/auth", "/o/oauth2/v2/auth"]);

class LoginCheckError extends Error {}

function httpsOrigin(value, name) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (url?.protocol !== "https:" || url.origin !== value) {
    throw new LoginCheckError(`${name} に末尾スラッシュなしの HTTPS origin を指定してください。`);
  }
  return url;
}

function* links(node) {
  if (node.tagName === "a") {
    const href = node.attrs.find((attribute) => attribute.name === "href")?.value;
    if (href) yield href;
  }
  for (const child of node.childNodes ?? []) yield* links(child);
}

function googleAuthorization(url, callback) {
  if (url?.origin !== GOOGLE_ORIGIN || url.username || url.password || url.hash || !GOOGLE_AUTH_PATHS.has(url.pathname)) return null;
  const params = url.searchParams;
  return params.get("redirect_uri") === callback && params.get("response_type") === "code"
    && params.get("client_id") && params.get("state") ? params : null;
}

export async function checkStudioGoogleLogin({
  studioOrigin,
  accessIssuer,
  loginPath = "/",
  fetchLogin = fetch
}) {
  const studio = httpsOrigin(studioOrigin, "STUDIO_ORIGIN");
  const issuer = httpsOrigin(accessIssuer, "STUDIO_ACCESS_ISSUER");
  if (studio.origin === issuer.origin) throw new LoginCheckError("Studio と Access に別の origin を指定してください。");
  if (!["/", "/projects", "/sign-in/google"].includes(loginPath)) {
    throw new LoginCheckError("STUDIO_LOGIN_PATH に /、/projects、/sign-in/google のいずれかを指定してください。");
  }

  const options = { redirect: "manual", signal: AbortSignal.timeout(10_000) };
  const callback = new URL("/cdn-cgi/access/callback", issuer).href;
  const edge = await fetchLogin(new URL(loginPath, studio).href, options);
  const location = edge.headers.get("location");
  await edge.body?.cancel();
  const entry = location ? URL.parse(location, studio) : null;
  let googleOptions;
  if (loginPath === "/sign-in/google" && edge.status === 302 && entry?.origin === GOOGLE_ORIGIN) {
    googleOptions = [googleAuthorization(entry, callback)];
  } else {
    if (edge.status !== 302 || entry?.origin !== issuer.origin || entry.username || entry.password || entry.hash
      || entry.pathname !== `/cdn-cgi/access/login/${studio.hostname}`) {
      throw new LoginCheckError("Studio から指定の Access ログイン画面への遷移を確認できませんでした。");
    }
    const login = await fetchLogin(entry.href, options);
    if (loginPath === "/sign-in/google" && login.status === 302) {
      const next = login.headers.get("location");
      await login.body?.cancel();
      googleOptions = [next ? googleAuthorization(URL.parse(next, entry), callback) : null];
    } else {
      if (login.status !== 200 || !/^text\/html\b/i.test(login.headers.get("content-type") ?? "")) {
        await login.body?.cancel();
        throw new LoginCheckError("Access のログイン画面を取得できませんでした。");
      }
      googleOptions = [...links(parse(await login.text()))].map((href) => googleAuthorization(URL.parse(href, entry), callback));
    }
  }
  googleOptions = googleOptions.filter(Boolean);

  if (googleOptions.length === 0) throw new LoginCheckError("Access の Google ログインを確認できませんでした。");

  const accountChoices = googleOptions.filter((params) => {
    const prompts = params.getAll("prompt");
    return prompts.length === 1 && prompts[0] === "select_account" && !params.has("login_hint");
  }).length;
  if (accountChoices === 0) {
    throw new LoginCheckError("Google の認証リクエストにアカウント選択の指定がありません。");
  }

  return { googleOptions: googleOptions.length, accountChoices };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await checkStudioGoogleLogin({
      studioOrigin: process.env.STUDIO_ORIGIN,
      accessIssuer: process.env.STUDIO_ACCESS_ISSUER,
      loginPath: process.env.STUDIO_LOGIN_PATH
    });
    console.log(`Google ボタン ${result.googleOptions} 件中 ${result.accountChoices} 件でアカウント選択を確認しました。`);
  } catch (error) {
    console.error(error instanceof LoginCheckError ? error.message : "Google ログインの確認に失敗しました。");
    process.exitCode = 1;
  }
}
