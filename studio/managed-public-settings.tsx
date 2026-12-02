import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createPageEditingApiClient, EditingApiClientError } from "../src/editing-client.js";
import type { EditingSitePublishResult } from "../src/editing-api.js";
import type { Project } from "../src/projects.js";
import { parseManagedSiteRedirects, type ManagedSiteRedirect } from "../src/managed-site-redirects.js";
import { api, ApiError, record, SessionExpiredError, text } from "./api-client.js";
import { LocalBusinessFields, localBusinessDraft, localBusinessFromDraft } from "./managed-local-business-fields.js";
import { createManagedAssetLibrary } from "./managed-asset-library.js";
import { ManagedAssetPicker } from "./managed-asset-picker.js";

export function ManagedPublicSettings({ project, expire }: { project: Project; expire: () => void }) {
  const path = `/api/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}/editor/public-settings`;
  const seoPath = `/api/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}/editor/seo-settings`;
  const domainPath = `/api/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}/editor/public-domain`;
  const redirectsPath = `/api/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}/editor/redirects`;
  const formsTestPath = `/api/projects/${encodeURIComponent(project.id)}/sites/${encodeURIComponent(project.site.id)}/editor/forms-test`;
  const client = useMemo(() => createPageEditingApiClient({ origin: window.location.origin, basePath: "/api/edit/v1",
    siteId: project.site.id, credentials: "same-origin", preferLegacyDiscovery: true }), [project.site.id]);
  const [published, setPublished] = useState<Extract<EditingSitePublishResult, { status: "released" }> | null>(null);
  const [version, setVersion] = useState("");
  const [seoVersion, setSeoVersion] = useState("");
  const [frames, setFrames] = useState("");
  const [resources, setResources] = useState("");
  // フォームの通知先（#731）。保存済みの origin は、通知先だけの保存で送り直すために持つ。
  const [notifyEmails, setNotifyEmails] = useState("");
  const [savedOrigins, setSavedOrigins] = useState<{ frameOrigins: string[]; resourceOrigins: string[] }>({ frameOrigins: [], resourceOrigins: [] });
  const [siteName, setSiteName] = useState("");
  const [description, setDescription] = useState("");
  const [defaultOgImage, setDefaultOgImage] = useState("");
  const [favicon, setFavicon] = useState(""), [pickingFavicon, setPickingFavicon] = useState(false);
  // ファビコンは画像で選ぶ（選んだ素材の公開 URL を入れる。本文に URL で置いた素材と同じ扱い。#708 の 3）。
  const faviconAssets = useMemo(() => createManagedAssetLibrary(project.site.id), [project.site.id]);
  const [verificationTags, setVerificationTags] = useState("[]");
  const [organization, setOrganization] = useState("null");
  const [business, setBusiness] = useState(() => localBusinessDraft(undefined));
  const [robotsPolicy, setRobotsPolicy] = useState<"index" | "noindex">("index");
  const [measurementId, setMeasurementId] = useState("");
  const [message, setMessage] = useState("");
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0), [loadFailed, setLoadFailed] = useState(false);
  const [domainVersion, setDomainVersion] = useState("");
  const [domain, setDomain] = useState("");
  const [domainNoindex, setDomainNoindex] = useState(true);
  const [savedDomain, setSavedDomain] = useState("");
  const [redirectVersion, setRedirectVersion] = useState("");
  const [redirects, setRedirects] = useState<ManagedSiteRedirect[]>([]);
  const [newRedirectLocale, setNewRedirectLocale] = useState("ja");
  const [newRedirectFrom, setNewRedirectFrom] = useState("");
  const [newRedirectTo, setNewRedirectTo] = useState("");

  function apply(value: unknown) {
    const source = record(value), settings = record(source.settings);
    if (!Array.isArray(settings.frameOrigins) || !Array.isArray(settings.resourceOrigins)) throw new Error("配信設定の形式を確認できません。");
    setFrames(settings.frameOrigins.map((entry) => text(entry, 253)).join("\n"));
    setResources(settings.resourceOrigins.map((entry) => text(entry, 253)).join("\n"));
    setSavedOrigins({ frameOrigins: settings.frameOrigins.map((entry) => text(entry, 253)), resourceOrigins: settings.resourceOrigins.map((entry) => text(entry, 253)) });
    const forms = settings.forms === undefined ? null : record(settings.forms);
    setNotifyEmails(forms && Array.isArray(forms.notifyEmails) ? forms.notifyEmails.map((entry) => text(entry, 254)).join("\n") : "");
    setVersion(text(source.version, 200));
  }
  function applySeo(value: unknown) {
    const source = record(value), settings = record(source.settings);
    setSiteName(settings.siteName === null ? "" : text(settings.siteName, 200));
    setDescription(settings.description === null ? "" : text(settings.description, 500));
    setDefaultOgImage(settings.defaultOgImage === null ? "" : text(settings.defaultOgImage, 2048));
    setFavicon(typeof settings.favicon === "string" ? text(settings.favicon, 2048) : "");
    setVerificationTags(JSON.stringify(Array.isArray(settings.verificationTags) ? settings.verificationTags : []));
    setOrganization(JSON.stringify(settings.organization ?? null, null, 2));
    setBusiness(localBusinessDraft(settings.localBusiness));
    setRobotsPolicy(settings.robotsPolicy === "noindex" ? "noindex" : "index");
    setMeasurementId(settings.ga4MeasurementId === null ? "" : text(settings.ga4MeasurementId, 22));
    const currentVersion = text(source.version, 200);
    setSeoVersion(currentVersion);
    setVersion(currentVersion);
  }
  function applyDomain(value: unknown) {
    const source = record(value);
    const saved = source.domain === null ? "" : text(source.domain, 253);
    setDomain(saved);
    setSavedDomain(saved);
    setDomainNoindex(source.noindex !== false);
    setDomainVersion(text(source.version, 200));
  }
  function applyRedirects(value: unknown) {
    const source = record(value), parsed = parseManagedSiteRedirects(source.redirects, undefined, { includeCmsPaths: true });
    if (!parsed) throw new Error("転送の設定の形式を確認できません。");
    setRedirects(parsed);
    setRedirectVersion(text(source.version, 200));
  }

  // 別の変更と競合したら、競合した設定だけを最新に読み直して知らせる（再読込のボタンは置かない）。
  // ほかのフォームの未保存の入力は書き換えない。古いままのフォームは、その保存が競合したときに読み直す。
  async function reloadAfterConflict(section: "policy" | "seo" | "domain" | "redirects") {
    setMessage("別の変更が先に保存されていたため、この設定を最新に読み直しました。確認して、もう一度保存してください。");
    try {
      const value = await api(section === "policy" ? path : section === "seo" ? seoPath : section === "domain" ? domainPath : redirectsPath);
      if (section === "policy") apply(value); else if (section === "seo") applySeo(value); else if (section === "domain") applyDomain(value); else applyRedirects(value);
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else setMessage("最新の設定を読み込めませんでした。時間をおいて、もう一度お試しください。");
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([api(path, { signal: controller.signal }), api(seoPath, { signal: controller.signal }), api(domainPath, { signal: controller.signal }), api(redirectsPath, { signal: controller.signal })]).then(([value, seoValue, domainValue, redirectsValue]) => {
      if (!controller.signal.aborted) { apply(value); applySeo(seoValue); applyDomain(domainValue); applyRedirects(redirectsValue); }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.status === 403) setHidden(true);
      else { setLoadFailed(true); setMessage("公開配信の設定を読み込めませんでした。"); }
    });
    return () => controller.abort();
  }, [path, seoPath, domainPath, redirectsPath, expire, attempt]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!version || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const frameOrigins = [...new Set(frames.split(/\s+/u).filter(Boolean))];
      const resourceOrigins = [...new Set(resources.split(/\s+/u).filter(Boolean))];
      const result = await api(path, { method: "POST", body: { expectedVersion: version, settings: { frameOrigins, resourceOrigins } } });
      apply(result);
      const updatedVersion = text(record(result).version, 200);
      setSeoVersion(updatedVersion);
      setMessage("公開配信の設定を保存しました。");
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.status === 409) void reloadAfterConflict("policy");
      else if (error instanceof ApiError && error.status === 422) setMessage("サイトの URL（https:// から始まる形）を確認してください。");
      else setMessage("公開配信の設定を保存できませんでした。");
    } finally { setBusy(false); }
  }

  async function saveForms(event: FormEvent) {
    event.preventDefault();
    if (!version || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const emails = [...new Set(notifyEmails.split(/\s+/u).filter(Boolean))];
      const result = await api(path, { method: "POST", body: { expectedVersion: version, settings: { ...savedOrigins, forms: { notifyEmails: emails } } } });
      apply(result);
      setSeoVersion(text(record(result).version, 200));
      setMessage("フォームの通知先を保存しました。サイトを公開すると反映されます。");
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.status === 409) void reloadAfterConflict("policy");
      else if (error instanceof ApiError && error.status === 422) setMessage("メールアドレスを1行に1件（5件まで）で確認してください。");
      else setMessage("フォームの通知先を保存できませんでした。");
    } finally { setBusy(false); }
  }

  async function sendFormsTest() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await api(formsTestPath, { method: "POST", body: {} });
      setMessage("保存済みの通知先に、確認のメールを送りました。届いたか（迷惑メールに入っていないか）確かめてください。");
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.status === 409) setMessage("通知先を保存してから送ってください。");
      else setMessage("確認のメールを送れませんでした。時間をおいてもう一度お試しください。");
    } finally { setBusy(false); }
  }

  async function saveSeo(event: FormEvent) {
    event.preventDefault();
    if (!seoVersion || busy) return;
    setBusy(true);
    setMessage("");
    try {
      let tags: unknown, structured: unknown;
      try { tags = JSON.parse(verificationTags); structured = JSON.parse(organization); }
      catch { setMessage("確認タグと組織データのJSON形式を確認してください。"); return; }
      const localBusiness = localBusinessFromDraft(business);
      if (typeof localBusiness === "string") { setMessage(localBusiness); return; }
      const settings = { siteName: siteName.trim() || null, description: description.trim() || null,
        defaultOgImage: defaultOgImage.trim() || null, ...(favicon.trim() ? { favicon: favicon.trim() } : {}), verificationTags: tags, organization: structured,
        ...(localBusiness ? { localBusiness } : {}), robotsPolicy, ga4MeasurementId: measurementId.trim() || null };
      const result = await api(seoPath, { method: "POST", body: { expectedVersion: seoVersion, settings } });
      applySeo(result);
      setMessage("SEO の設定を保存しました。「共通設定を公開」で公開中のページに反映されます。");
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.status === 409) void reloadAfterConflict("seo");
      else if (error instanceof ApiError && error.status === 422) setMessage("SEO設定のURL・確認タグ・組織データ・事業所の情報（URL は https、電話は数字とハイフン、緯度経度・人数は数）を確認してください。");
      else setMessage("SEO の設定を保存できませんでした。");
    } finally { setBusy(false); }
  }

  async function saveDomain(event: FormEvent) {
    event.preventDefault();
    if (!domainVersion || busy) return;
    setBusy(true);
    setMessage("");
    try {
      // 新しいドメインは公開前の確認中（検索に出さない）から始め、「検索に出す」で出す（#708）。
      // 同じドメインかどうかは、サーバーと同じく小文字にしてから比べる（大文字で打ち直しても検索から外さない）。
      const next = domain.trim();
      const changed = next.toLowerCase() !== savedDomain.toLowerCase();
      applyDomain(await api(domainPath, { method: "POST", body: { expectedVersion: domainVersion, domain: next || null, noindex: changed ? true : domainNoindex } }));
      setMessage("独自ドメインを保存しました。DNS の設定が済むと、このドメインで公開されます。");
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.status === 409) { if (error.code === "domain_taken") setMessage("このドメインは別のサイトで使用されています。"); else void reloadAfterConflict("domain"); }
      else if (error instanceof ApiError && error.status === 422) setMessage("独自ドメインはホスト名だけで入力してください（例: www.example.com）。");
      else setMessage("独自ドメインを保存できませんでした。");
    } finally { setBusy(false); }
  }

  /** 公開前の確認を終えて、このドメインを検索エンジンに出す。一度だけの操作（確認中に戻すときは niho-edit の site-public-save）。 */
  async function launchDomain() {
    if (!domainVersion || busy || !savedDomain) return;
    if (!window.confirm(`${savedDomain} を検索エンジンに出します。よろしいですか？（サイトの SEO の「検索エンジン」が「検索に出さない」のあいだは出しません）`)) return;
    setBusy(true);
    setMessage("");
    try {
      applyDomain(await api(domainPath, { method: "POST", body: { expectedVersion: domainVersion, domain: savedDomain, noindex: false } }));
      setMessage("このドメインを検索エンジンに出すようにしました。");
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.status === 409) void reloadAfterConflict("domain");
      else setMessage("変更できませんでした。時間をおいてもう一度お試しください。");
    } finally { setBusy(false); }
  }

  function addRedirect(event: FormEvent) {
    event.preventDefault();
    const updated = parseManagedSiteRedirects([...redirects, { locale: newRedirectLocale.trim(), fromPath: newRedirectFrom.trim(), toPath: newRedirectTo.trim() }],
      undefined, { includeCmsPaths: true });
    if (!updated) { setMessage("言語とURLパスを確認してください。転送元の重複や転送ループは登録できません。"); return; }
    setRedirects(updated);
    setNewRedirectFrom("");
    setNewRedirectTo("");
    setMessage("変更はまだ保存されていません。");
  }

  async function saveRedirects() {
    if (!redirectVersion || busy) return;
    setBusy(true);
    setMessage("");
    try {
      applyRedirects(await api(redirectsPath, { method: "PUT", body: { expectedVersion: redirectVersion, redirects } }));
      setMessage("転送を保存しました。");
    } catch (error) {
      if (error instanceof SessionExpiredError) expire();
      else if (error instanceof ApiError && error.status === 409) void reloadAfterConflict("redirects");
      else if (error instanceof ApiError && error.status === 422) setMessage("転送の言語と URL のパスを確認してください。");
      else setMessage("転送を保存できませんでした。");
    } finally { setBusy(false); }
  }

  async function publishSettings() {
    if (busy || !version) return;
    const startedAt = performance.now();
    setBusy(true);
    setMessage("");
    setPublished(null);
    try {
      const pending = await client.readPublicationChanges(AbortSignal.timeout(30_000));
      if (!pending.changes.some((change) => change.kind === "shared")) {
        setMessage("未公開の共通設定はありません。");
        return;
      }
      const result = await client.publishSiteNow(pending.version, "site", AbortSignal.timeout(60_000));
      if (result.status === "conflict") setMessage("公開する内容が変わりました。もう一度「共通設定を公開」を押してください。");
      else if (result.status === "failed") setMessage(result.failedUrl + " の生成に失敗しました。 " + result.message);
      else {
        const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
        setPublished({ ...result, elapsedMs });
        setMessage(result.urls.length + " URLを更新しました（" + elapsedMs + " ms、SEO警告 " + result.warnings.length + "件）。");
      }
    } catch (error) {
      if (error instanceof EditingApiClientError && error.status === 401) expire();
      else setMessage("共通設定を公開できませんでした。時間をおいてもう一度お試しください。");
    } finally { setBusy(false); }
  }

  if (hidden) return null;
  return <section className="studio-members" aria-label="公開配信">
    <div className="studio-section-heading"><h2>公開配信</h2></div>
    {domainVersion && <form className="studio-public-settings-form" onSubmit={(event) => void saveDomain(event)}>
      <label><span className="studio-label-row">独自ドメイン<Help label="独自ドメイン">例: www.example.com（https:// や / は付けません）。管理者が DNS を設定すると、このドメインで公開されます。</Help></span>
        <input disabled={busy} maxLength={253} type="text" autoComplete="off" spellCheck={false} value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="www.example.com" />
      </label>
      {/* 「検索に出さない」はサイトの SEO（サイト全体）とページ設定（ページごと）にある。ここは公開前の確認の状態だけを出す（#708）。 */}
      {savedDomain && domainNoindex && <p className="studio-domain-state">{savedDomain} は公開前の確認中で、検索エンジンには出していません。
        <button type="button" className="studio-secondary" disabled={busy} onClick={() => void launchDomain()}>検索に出す</button></p>}
      <div><button type="submit" disabled={busy} aria-label="独自ドメインを保存">保存</button></div>
    </form>}
    {version && <form className="studio-public-settings-form" onSubmit={(event) => void save(event)}>
      <label><span className="studio-label-row">埋め込みを許可するサイト<Help label="埋め込みを許可するサイト">地図・動画・予約フォームなど、ページに埋め込むサイトの URL（https:// とドメイン）を1行に1件入れます。保存した後、「共通設定を公開」で公開中のページに反映されます。</Help></span>
        <textarea disabled={busy} rows={4} maxLength={6100} spellCheck={false} value={frames} onChange={(event) => setFrames(event.target.value)} placeholder="https://www.youtube-nocookie.com" />
      </label>
      <label><span className="studio-label-row">画像・動画を読み込むサイト<Help label="画像・動画を読み込むサイト">ページの画像・動画・フォントを置いているサイトの URL（https:// とドメイン）を1行に1件入れます。</Help></span>
        <textarea disabled={busy} rows={4} maxLength={6100} spellCheck={false} value={resources} onChange={(event) => setResources(event.target.value)} placeholder="https://media.example.com" />
      </label>
      <div><button type="submit" disabled={busy} aria-label="埋め込みと画像のサイトを保存">保存</button></div>
    </form>}
    {version && <form className="studio-public-settings-form" onSubmit={(event) => void saveForms(event)}>
      <label><span className="studio-label-row">フォームの通知先<Help label="フォームの通知先">ページのフォームから送信があると、このメールアドレスに内容を送ります。1行に1件、5件まで。送信の内容は Studio に保存しません。</Help></span>
        <textarea disabled={busy} rows={3} maxLength={1300} spellCheck={false} value={notifyEmails} onChange={(event) => setNotifyEmails(event.target.value)} placeholder="info@example.com" />
      </label>
      <div><button type="submit" disabled={busy} aria-label="フォームの通知先を保存">保存</button> <button type="button" disabled={busy} onClick={() => void sendFormsTest()}>テスト送信</button></div>
    </form>}
    {seoVersion && <form className="studio-public-settings-form" onSubmit={(event) => void saveSeo(event)}>
      <h3>サイトの SEO</h3>
      <label>サイト名
        <input disabled={busy} maxLength={200} type="text" value={siteName} onChange={(event) => setSiteName(event.target.value)} placeholder={project.site.name} />
      </label>
      <label>サイトの説明
        <textarea disabled={busy} rows={3} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} />
      </label>
      <label><span className="studio-label-row">SNS で共有したときの画像（URL）<Help label="SNS で共有したときの画像">ページに画像を設定していないときに使います。</Help></span>
        <input disabled={busy} maxLength={2048} type="text" autoComplete="off" spellCheck={false} value={defaultOgImage} onChange={(event) => setDefaultOgImage(event.target.value)} placeholder="https://example.com/og.png または /images/og.png" />
      </label>
      <div className="studio-favicon-field" role="group" aria-label="ファビコン"><span className="studio-label-row">ファビコン<Help label="ファビコン">ブラウザのタブと、スマートフォンのホーム画面に出るアイコンです。</Help></span>
        <div className="studio-favicon-row">{favicon ? <img className="studio-favicon" src={favicon} alt="" /> : <span className="studio-help">未設定</span>}
          <button type="button" className="studio-secondary" disabled={busy} onClick={() => setPickingFavicon(true)}>{favicon ? "画像を変更" : "画像を選ぶ"}</button>
          {favicon && <button type="button" className="studio-secondary" disabled={busy} onClick={() => setFavicon("")}>外す</button>}</div>
        {pickingFavicon && <ManagedAssetPicker assets={faviconAssets} siteId={project.site.id} onPick={(asset) => { if (asset.thumbnailUrl) setFavicon(asset.thumbnailUrl); setPickingFavicon(false); }} onClose={() => setPickingFavicon(false)} />}
      </div>
      <label>検索エンジン（サイト全体）
        <select disabled={busy} value={robotsPolicy} onChange={(event) => setRobotsPolicy(event.target.value === "noindex" ? "noindex" : "index")}>
          <option value="index">検索に出す</option><option value="noindex">検索に出さない</option>
        </select>
      </label>
      <label>Google アナリティクスの測定 ID
        <input disabled={busy} maxLength={22} type="text" autoComplete="off" spellCheck={false} value={measurementId} onChange={(event) => setMeasurementId(event.target.value)} placeholder="G-XXXXXXXXXX" />
      </label>
      <LocalBusinessFields draft={business} change={setBusiness} disabled={busy} />
      {/* 普段は使わない JSON の設定は畳む。 */}
      <details className="studio-advanced"><summary>上級者向けの設定</summary>
        <label><span className="studio-label-row">所有権の確認タグ（JSON の配列）<Help label="所有権の確認タグ">Google Search Console などの所有権の確認に使うタグです。例: {`[{"name":"google-site-verification","content":"…"}]`}</Help></span>
          <textarea disabled={busy} rows={3} maxLength={5000} spellCheck={false} value={verificationTags} onChange={(event) => setVerificationTags(event.target.value)} />
        </label>
        <label><span className="studio-label-row">組織の構造化データ（JSON）<Help label="組織の構造化データ">null または {`{"name":"組織名","url":"https://example.com","logo":null,"sameAs":[]}`} を入れます。会社などは任意で {`"legalName"`}（正式名）・{`"address"`}（事業所の情報と同じ形の住所）・{`"telephone"`}・{`"email"`} も足せます。事業所の情報が無いサイトでは、これが llms.txt の基本情報になります。</Help></span>
          <textarea disabled={busy} rows={6} maxLength={5000} spellCheck={false} value={organization} onChange={(event) => setOrganization(event.target.value)} />
        </label>
      </details>
      <div><button type="submit" disabled={busy} aria-label="SEO の設定を保存">保存</button></div>
    </form>}
    {redirectVersion && <div className="studio-public-settings-form">
      <h3 className="studio-label-row">旧 URL からの転送<Help label="旧 URL からの転送">古い URL を開いた人を、新しい URL へ自動で移します（301）。同じ旧 URL は1件だけ登録できます。言語は一覧の整理用です。</Help></h3>
      <form onSubmit={addRedirect}>
        <label>言語
          <input disabled={busy} maxLength={40} type="text" value={newRedirectLocale} onChange={(event) => setNewRedirectLocale(event.target.value)} placeholder="ja" />
        </label>
        <label>旧URLパス
          <input disabled={busy} maxLength={160} type="text" autoComplete="off" spellCheck={false} value={newRedirectFrom} onChange={(event) => setNewRedirectFrom(event.target.value)} placeholder="/old-page" />
        </label>
        <label>新URLパス
          <input disabled={busy} maxLength={160} type="text" autoComplete="off" spellCheck={false} value={newRedirectTo} onChange={(event) => setNewRedirectTo(event.target.value)} placeholder="/new-page" />
        </label>
        <button type="submit" disabled={busy}>一覧に追加</button>
      </form>
      {redirects.length ? <ul aria-label="登録済みの転送">
        {redirects.map((redirect) => <li key={redirect.fromPath}>
          <code>{redirect.fromPath}</code> → <code>{redirect.toPath}</code> <span>({redirect.locale})</span>
          <button className="studio-secondary" type="button" disabled={busy} onClick={() => { setRedirects(redirects.filter(({ fromPath }) => fromPath !== redirect.fromPath)); setMessage("変更はまだ保存されていません。"); }}>削除</button>
        </li>)}
      </ul> : <p className="studio-help">転送は登録されていません。</p>}
      <div><button type="button" disabled={busy} onClick={() => void saveRedirects()} aria-label="転送を保存">保存</button></div>
    </div>}
    {version && <button type="button" disabled={busy} onClick={() => void publishSettings()}>共通設定を公開</button>}
    {published && (published.urls.length > 0 || published.warnings.length > 0) && <details>
      <summary>公開した URL と SEO 警告</summary>
      <ul>{published.urls.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{url}</a></li>)}</ul>
      <ul>{published.warnings.map((warning, index) => <li key={index}>{warning.message}</li>)}</ul>
    </details>}
    {(message || !version) && <p role="status">{message || "公開配信の設定を読み込んでいます。"}</p>}
    {loadFailed && <button className="studio-secondary" type="button" onClick={() => { setLoadFailed(false); setMessage(""); setVersion(""); setAttempt((value) => value + 1); }}>再試行</button>}
  </section>;
}

/** 説明は STUDIO と同じく「?」を押したときだけ出す。 */
function Help({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <details className="studio-help-tip" onClick={(event) => event.stopPropagation()}>
    <summary aria-label={`${label}の説明`} title={`${label}の説明`}>?</summary>
    <p>{children}</p>
  </details>;
}
