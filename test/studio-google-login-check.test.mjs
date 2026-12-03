import assert from "node:assert/strict";
import test from "node:test";
import { checkStudioGoogleLogin } from "../scripts/check-studio-google-login.mjs";

const studioOrigin = "https://studio.example.test";
const accessIssuer = "https://team.example.test";
const loginUrl = `${accessIssuer}/cdn-cgi/access/login/studio.example.test?meta=fixture`;

function googleLink(overrides = {}, authOrigin = "https://accounts.google.com") {
  const url = new URL("/o/oauth2/v2/auth", authOrigin);
  url.search = new URLSearchParams({
    response_type: "code",
    redirect_uri: `${accessIssuer}/cdn-cgi/access/callback`,
    client_id: "fixture",
    state: "fixture-state",
    ...overrides
  });
  return `<a href="${url.href.replaceAll("&", "&amp;")}">Google</a>`;
}

function loginFixture(html, location = loginUrl, path = "/") {
  return async (url, { redirect }) => {
    assert.equal(redirect, "manual");
    if (url === `${studioOrigin}${path}`) return new Response(null, { status: 302, headers: { location } });
    assert.equal(url, loginUrl);
    return new Response(html, { headers: { "content-type": "text/html; charset=UTF-8" } });
  };
}

test("Preview can offer the existing Google provider and the account chooser together", async () => {
  const fetchLogin = loginFixture(googleLink() + googleLink({ prompt: "select_account" }));
  assert.deepEqual(await checkStudioGoogleLogin({ studioOrigin, accessIssuer, fetchLogin }), {
    googleOptions: 2, accountChoices: 1
  });
});

test("the checker can verify the protected directory when the sign-in page is public", async () => {
  const fetchLogin = loginFixture(googleLink({ prompt: "select_account" }), loginUrl, "/projects");
  assert.deepEqual(await checkStudioGoogleLogin({ studioOrigin, accessIssuer, loginPath: "/projects", fetchLogin }), {
    googleOptions: 1, accountChoices: 1
  });
});

test("Instant Auth checks the Google redirect without visiting Google", async () => {
  const google = /href="([^"]+)"/u.exec(googleLink({ prompt: "select_account" }))[1].replaceAll("&amp;", "&");
  for (const throughAccess of [false, true]) {
    const calls = [];
    const fetchLogin = async (url) => {
      calls.push(url);
      const location = throughAccess && calls.length === 1 ? loginUrl : google;
      return new Response(null, { status: 302, headers: { location } });
    };
    assert.deepEqual(await checkStudioGoogleLogin({ studioOrigin, accessIssuer, loginPath: "/sign-in/google", fetchLogin }), {
      googleOptions: 1, accountChoices: 1
    });
    assert.deepEqual(calls, [`${studioOrigin}/sign-in/google`, ...(throughAccess ? [loginUrl] : [])]);
  }
});

test("Google default, a login hint, and duplicate prompts do not pass the chooser check", async () => {
  const duplicatePrompt = googleLink({ prompt: "select_account" }).replace('">Google', '&amp;prompt=none">Google');
  for (const html of [googleLink(), googleLink({ prompt: "select_account", login_hint: "fixture" }), duplicatePrompt]) {
    await assert.rejects(checkStudioGoogleLogin({ studioOrigin, accessIssuer, fetchLogin: loginFixture(html) }), /アカウント選択の指定がありません/u);
  }
});

test("the checker skips unrelated Google links and never follows an unexpected Access redirect", async () => {
  const html = googleLink({ prompt: "select_account" }, "https://accounts.google.com.example.test")
    + googleLink({ prompt: "select_account", redirect_uri: "https://other.example.test" });
  await assert.rejects(checkStudioGoogleLogin({ studioOrigin, accessIssuer, fetchLogin: loginFixture(html) }), /Access の Google ログインを確認できませんでした/u);
  await assert.rejects(checkStudioGoogleLogin({
    studioOrigin, accessIssuer, fetchLogin: loginFixture("", "https://other.example.test")
  }), /指定の Access ログイン画面への遷移/u);
});
