# プロジェクト一覧・ダッシュボードの接続契約

`ProjectDirectory` は日常のサイト選択、`ProjectDashboard` は選択した1 Project・1 Siteの運用状況を表示します。作成・参加者追加・解除は Studio のホストが担当します。React不要の型・parserは `src/project-read-model.ts` にあります。

## 正本と責務

`Project` / `ProjectCatalog` の契約は変更しません。表示用の公開状態・更新日時・画像・解析・集計は、ホストの読み取りadapterから別のread modelとして受け取ります。ライブラリは認証、認可、Project参加資格、解析サービス、画像の利用権、永続化、本番APIを所有しません。

ホストは各呼び出しで現在の認証・対象Projectへの参加資格・唯一のSiteへの権限を検証します。ディレクトリは閲覧できるProjectだけを返します。Projectもsummaryも返せない場合は `forbidden` を返し、秘密や非公開原稿をエラー文に含めません。例外は画面上で一般的な取得失敗になります。権限喪失を取得失敗と区別するには明示的に `forbidden` を返してください。

Studio host のメンバー管理は `GET /api/projects/{projectId}/sites/{siteId}/membership` と、`POST` の `/invitations`・`/invitations/revoke`・`/members/role`・`/members/remove` を使います。各要求で人の Access identity と対象 Site の owner 権限を確認し、書込みは JSON・same-origin のみ受け付けます。招待は7日間で、招待・取消・権限変更・削除は既存の監査記録を残します。自分自身の降格・削除は `409 self_mutation_rejected`、最後の owner の降格・削除は `409 final_owner_required` で拒否します。

画面から渡されるProjectやcallbackは認可の証明ではありません。Dashboard・Editor・設定を開くときにもホストが認可してください。Editorには既存 `createProjectEditorAdapter` を使用できます。

## ProjectDirectory

```tsx
import { ProjectDirectory, type ProjectDirectoryAdapter } from '../src/project-directory.js';

const adapter: ProjectDirectoryAdapter = {
  loadDirectory: (signal) => authenticatedHost.readProjectDirectory(signal),
  isThumbnailUrlAllowed: (url) => publicOrAuthorizedAssetUrls.has(url),
};

<ProjectDirectory
  adapter={adapter}
  onCreateProject={openCreateProject}
  onOpenDashboard={openProjectDashboard}
  onOpenEditor={openProjectEditor}
  onPreloadEditor={preloadEditorChunk}
  initialFocusProjectId={returningProjectId}
/>;
```

host shellに検索欄を置く場合は、`searchValue` / `onSearchValueChange` をcontrolledで渡し、`searchControl="external"` にします。ライブラリ内の検索欄だけが隠れ、名前・サイト名・ドメインのfilter、検索0件、検索解除は同じ契約で動きます。shellのロゴ、global nav、アカウント表示はhostの責務です。

`loadDirectory` は `unknown` を返し、runtime parserで検証します。

`onPreloadEditor` は任意の先読み通知です。Editor項目にポインターが入るかフォーカスしたときに呼ばれます。ホストは必要なコードを先読みできます。この通知や画面へ渡すProjectは認可の証明にならず、遷移先で通常どおり認可してください。

```ts
{
  status: 'ready',
  entries: [{
    project, // 既存Project。membersは別Projectにも重複参加できる
    summary: {
      projectId: project.id,
      siteId: project.site.id,
      publicationStatus: 'published', // published | unpublished | unknown
      publishedUrl: 'https://demo.example.test', // string | null
      thumbnail: { url: '/public-preview.svg', alt: '合成サイトのプレビュー' }, // またはnull
      updatedAt: '2026-10-20T09:00:00Z', // string | null
      lastAccessedAt: null, // string | null
      members: { status: 'ready', data: [ // 任意。Directory表示専用
        { displayName: 'オーナー', role: 'owner' },
      ] },
    },
  }],
}
// 権限なし: { status: 'forbidden' }
```

- summaryの `projectId` / `siteId` は同じentryのProjectと一致必須です。Project・Siteの重複や未知フィールドも拒否します。
- 名前・サイト名・公開ドメインを検索し、既定では `updatedAt` の新しい順に並べます。日時未取得は末尾、同時刻は名前順です。未取得日時を合成しません。
- 画像は安全なHTTPS URLまたは `/` から始まる同一originの公開・素材URLで、さらに `isThumbnailUrlAllowed` が同期的に許可したものだけを描画します。任意URLへのアクセス確認・画像生成・スクリーンショット取得はしません。資格情報付きURL、data、javascript、protocol relative、fragmentは拒否し、許可外・画像失敗時は灰色面にSite名の頭文字を表示します。「プレビューなし」など取得不能を示す文言は出しません。ホストは非公開原稿や閲覧不能な素材、内部サービスのURLを許可しないでください。
- 公開URLは `published` のときだけ設定でき、Projectの `site.domains` のHTTPS originに所属する必要があります。設定ドメイン自体は公開の証明として扱いません。
- 0件と検索結果0件を区別し、検索解除の導線を提供します。`createAction="enabled"` のときだけ右上に新規作成ボタンを表示し、`disabled` では代替の無効ボタンを出しません。作成・メンバー管理のフォームは日常一覧に置きません。
- カードは画像、Project名、設定済みドメインと、`publicationStatus: "published"` のときだけ公開中の点を表示します。状態不明、ドメインなし、日時なしを文言で補いません。
- カードの下に同じ検索結果・並び順のコンパクトな一覧を表示します。一覧はProject名とドメイン、メンバーのavatar相当、値がある最終更新、Dashboard / Editorのメニューを表示します。`memberDetails="visible"` は従来どおりProject正本の`members`、`"summary"`はsummaryの表示専用`members`だけを使い、取得不能時に相互を代用しません。`editorAction="hidden"` ではEditor項目を出しません。プランや請求情報はProject契約に無いため表示しません。狭い画面でもカードを1列表示し、表は名前・取得済みメンバー・取得済み最終更新・操作メニューを縦の一覧行にして、320pxで横スクロールを使いません。

Studio hostは認可済みの最大100 Projectについて参加者をD1から1 queryで読み、表示名・役割だけをsummaryへ返します。Access subject・メールアドレスは選択もブラウザ返却もせず、失敗は`members: { status: "unavailable" }`としてUIを空欄にします。D1の`public_origin`はそのまま汎用fetch先にせず、接続済み公開originの固定表に一致する場合だけ、redirect拒否・2秒timeout・HTML 256 KiB上限で公開ページの`og:image`を読みます。同じoriginはProject間で1回だけ取得するため、100 Projectでも外部fetchは最大3件です。公開ページのHTML取得に成功した場合だけ公開中と判定します。画像URLもHTTPSかつ公開origin、または鎌倉の固定画像origin `kamakura-media.niho.life` に限定し、画像がない場合はそのentryの`thumbnail: null`へ縮退します。認証・membership確認とProject正本の分離は従来どおりです。

Studio 内サイトのカードは、一覧に含まれる Site の現在の公開 manifest からトップの公開ルートを解決し、R2 の HTML の先頭 256 KiB にある `<head>` から `og:image` を読みます。公開トップのソーシャルカバーとサイトの既定の共有画像の優先順位は、公開 HTML の生成時に決まります。画像は公開時のサイト URL、公開時に許可した素材配信元、Studio の公開素材配信 URL の範囲で表示します。Studio の管理画面と共有下書きプレビューの origin は許可しません。画像を解決できない Site は頭文字で表示します。取得結果は公開 manifest の参照で再利用し、公開や公開版の復元で参照が替わると一覧も追従します。

## ProjectDashboard

```tsx
import { ProjectDashboard, type ProjectDashboardAdapter } from '../src/project-dashboard.js';

const adapter: ProjectDashboardAdapter = {
  loadDashboard: ({ projectId, siteId }, signal) =>
    authenticatedHost.readProjectDashboard({ projectId, siteId }, signal),
};

<ProjectDashboard
  project={selectedProject}
  adapter={adapter}
  onBackToProjects={openProjectDirectory}
  onOpenEditor={openProjectEditor}
  onPreloadEditor={preloadEditorChunk}
  onOpenSettings={(project, section) => openHostSettings(project, section)}
/>;
```

`onOpenSettings` の `section` は `site` または `analytics` です。設定ボタンと解析未接続のCTAは、ホストが実装した設定画面へ接続してください。概要とアクセス解析は実際の表示切替で、未実装のCMS・フォーム・課金タブは出しません。公開サイト確認は別タブで開き、元のDashboardを残します。

`onPreloadEditor` は任意です。Editorボタンへのポインター移動またはフォーカス時に呼び、ホストは遷移前にEditorのコードを先読みできます。認可は遷移先で別途確認してください。

- `settingsContent` を渡すと「プロジェクト設定」はDashboardの中でその中身を開き、`onOpenSettings(project, "site")` は呼びません。渡さなければ従来どおり `onOpenSettings` を呼びます。
- `settingsAction: "disabled"` は設定画面の無いホストの表示です。`settingsContent` を渡していないホストでは「プロジェクト設定（準備中）」として無効にし、どのホストでも解析の接続操作を「解析接続（準備中）」として無効にします（接続設定の画面を持たないホストが、押しても何も起きないボタンを出さないため）。
- サイトの言語を設定するホストは `settingsContent` に `SiteLanguageSettings`（`src/site-language-settings.tsx`）を置けます。`value` は明示した `sourceLocale` ともう一方の `targetLocale`、`locked` は初回サブ公開済みの状態です。`onSave` は保存した2言語の組を返します。画面の固定だけに依存せず、ホストが権限・原文の整合・版の競合・初回公開後の変更禁止を確認してから保存します。未対応ホストは `onSave` を渡さず現在値を表示します。
- Studio の既存サイトでは、信頼するサイト登録に鎌倉=`ja`、Experience=`en` の原文言語を明記し、この設定画面で表示します。既存原文と公開履歴を移す保存経路はまだ無いため、既存サイトには `onSave` を渡しません。登録外のサイトに原文言語を推測して表示しません。
- `siteViews` はホストが接続したサイト機能（CMS・素材・翻訳など）です。上のタブの「ホーム」と「アナリティクス」の間に `label` の順で並び、選ぶとホームの左のメニューを閉じて、全幅で `content` を出します（CMSモード）。開いている機能は `activeSiteView` / `onSiteViewChange` でホストが持ち、URLと合わせます。`actions` を渡すと、その機能を開いている間だけ帯の右側（「デザインエディタ」の左）に出します（必要な操作）。
- `analyticsContent` を渡すと、「アナリティクス」タブでは組込みの要約パネルと「解析接続設定」の代わりにその中身（`SiteAnalytics` と `SiteApps` など）を出し、`onOpenSettings(project, "analytics")` は呼びません。ホームの要約の「アクセス解析を見る」はこのタブを開きます。渡さなければ従来どおりです。
- `headerEnd` は帯の右端にホストが置くもの（アカウントのメニューなど）です。ホストが自分のヘッダーを出さず、この帯をプロジェクトの中の1段のヘッダーとして使うときに渡します。

```ts
{
  status: 'ready', projectId: project.id, siteId: project.site.id,
  fetchedAt: '2026-10-20T09:00:00Z',
  overview: { status: 'ready', data: {
    publicationStatus: 'published', publishedUrl: 'https://demo.example.test',
    lastPublishedAt: '2026-10-20T09:00:00Z',
    publishedPageCount: 4, assetBytes: null,
    recentChanges: [{ id: 'change_one', label: '合成ページの見出しを更新', changedAt: '2026-10-20T09:00:00Z' }],
  } },
  analytics: { status: 'ready', data: {
    period: { start: '2026-10-01T00:00:00Z', end: '2026-10-20T09:00:00Z' },
    fetchedAt: '2026-10-20T09:00:00Z', activeUsers: 0, pageViews: null,
  } },
  members: { status: 'ready', data: [ // 任意。表示名と役割（owner | editor | null）だけ
    { displayName: 'オーナー（架空）', role: 'owner' }, { displayName: '編集者（架空）', role: 'editor' },
  ] },
}
// overview取得失敗: overview: { status: 'unavailable' }
// 解析取得失敗: analytics: { status: 'unavailable' }
// 解析未接続: analytics: { status: 'disconnected' }
// メンバー取得失敗: members: { status: 'unavailable' }（members を省略すると Project.members を役割なしで表示）
// 権限なし: { status: 'forbidden', projectId: project.id, siteId: project.site.id }
```

- 要求と応答のProject・Site IDは両方一致必須です。`forbidden` 応答も照合します。公開URLも選択Siteの公開ドメインと照合します。
- 数値は非負のsafe integerまたは `null` です。`null` を0へ変換せず、その値の行を表示しません。0はホストが確認した実際の0件として表示します。公開状態が不明なときは状態badgeを隠し、未取得のURLや日時にも補った文言を出しません。
- 日時はtimezone付きISO timestampです。解析対象期間の開始・終了、解析取得日時、Dashboard取得日時を表示します。表示は日本時間です。期間の逆転を拒否します。
- 公開情報と解析の部分失敗を別々に表示します。未公開サイトに公開リンクを出しません。直近変更0件と取得失敗も別の状態です。変更は内容と更新日時の表に、ホストが返した順で最大20件表示します。
- 解析の要約の指標は GA4 の名前のまま `activeUsers`（「アクティブユーザー」）と `pageViews`（screenPageViews、「ページ表示」）です。訪問者数（Visitor）と読み替えません。旧ホストの `uniqueVisitors` は互換のため検証だけして捨て、`activeUsers` は `null`（未取得）にします（`uniqueVisitors` と `activeUsers` の両方は拒否）。
- 概要には解析の要約（取得できたアクティブユーザー／ページ表示、対象期間、解析取得日時）とアクセス解析画面への導線を表示します。解析が未接続なら一文と導線だけ、取得失敗なら失敗状態と導線を表示し、公開情報の成否とは独立させます。`null` の指標は隠し、`0` は実数値として表示します。
- メンバー画面は読み取り専用の表です。ホストが `members` を返せば、その表示名・役割（オーナー／編集者。`null` は役割なし）・人数をホストの順で表示します。表示名は1〜120文字、最大500名です。返さないホストでは選択Projectの `members` を役割なしで表示します。0名は空状態、`unavailable` は取得失敗として公開情報と別に表示し、再試行できます。ホストのユーザーID・メールアドレスは契約に含めません。追加・解除・権限変更の操作は置かず、設定画面を持つホストでは表の上の「プロジェクト設定を開く」だけを出します。
- `membersContent(readOnlyList)` を渡すと、「メンバー」の画面にホストのメンバー管理（招待・権限の変更・参加解除）を出します（STUDIO と同じく、メンバーの画面の右上で招待する）。引数は上の読み取り専用の表で、管理できない人（オーナーでない等）にはホストがそれを出します。このときは「プロジェクト設定を開く」を出しません。Studio はオーナーに「メンバーを招待」でフォームを開く画面と、メンバー・招待履歴の表を出し、プロジェクト設定にはメンバー管理を置きません。
- DashboardはSTUDIOを参考に、64pxの1段の帯の左にプロジェクト名・公開ドメイン、中央にタブ（ホーム・ホストが接続したサイト機能・アナリティクス）、右に開いている機能の `actions`・「デザインエディタ」・`headerEnd` を置きます。タブは画面全体の切り替え（モード）です。左220pxのメニュー（ダッシュボード／メンバー／プロジェクト設定）はホームの中だけに出し、サイト機能とアナリティクスでは出しません。サイト機能は全幅で中身を出し、ダッシュボード・メンバー・設定・アナリティクスの本文列は最大992px（内側の余白を除く本文は最大920px）で中央に置きます。同じ画面を2か所から開く入口は作らず、CMS・フォーム・課金などホストに機能がない導線は表示しません。ダッシュボード本文の公開状態は点と文字で示し、ドメイン・取得できた数値・直近の変更と解析概要を表示します。幅900px以下はタブを帯の2段目に、ホームのメニューを本文の上に置いて折り返し、600px以下は右側の操作も1段下げます。横スクロールは使いません（320pxで全項目と現在地が見えます）。現在地は、開いているタブとホームのメニューの項目を `aria-current="page"`（ホームのタブは `aria-current="true"`）で示し、各項目はnative buttonでfocus-visibleを持ちます。

## 非同期・接続切替・画面遷移

ホストは通常の再描画で `adapter` と選択 `project` の参照を維持してください。ディレクトリはadapter参照、DashboardはadapterまたはProject参照の変更で画面stateをリセットします。アカウント切替・権限喪失通知・接続先切替では参照を差し替えるかunmountし、以前の表示を持ち越さないでください。

再読込を始めると直前のデータとEditor・設定・公開サイトの操作を隠します。adapter交換・Project切替・unmountは進行中のsignalをabortし、世代照合によってabortを無視したadapterの遅延応答も捨てます。取得失敗・ID不一致・権限なしの場合は以前の値を残しません。ホストのpush通知や認証監視自体は実装しません。

ホストは一覧・Dashboard・Editorを別の画面として切り替え、スマホで一覧の下にDashboardや作成フォームを積まないでください。遷移後の見出しへのfocus・scroll復元、Editorの未保存内容の保持または確認もホストの責務です。一覧へ戻るときは任意の `initialFocusProjectId` を指定すると、読込後に対象の一覧行のボタンへ一度だけfocusを戻し、行を表示範囲へ入れます。未指定・該当Projectなしの場合はfocusを移しません。各操作はnative button/link、検索はlabel、focus-visibleを持ちます。320pxではカードを1列で維持し、表も縦の一覧行に変えて名前とURL、取得できたメンバー・日時、操作を折り返します。

CSSはpackage内にscopeし、Dashboard・CMS・素材・翻訳・分析・設定を同じ白いsurface、境界線、ボタン、neutral pill、空状態の規則で描きます。色・角丸・文字は `src/ui-tokens.ts` のトークン（`--nw-*`）だけを使います（[見た目と実装の契約](editor-ui-design.md#見た目と実装の契約)）。CSSの先頭にトークンの定義を持ち、詳細度は0なので、ホストは `:root` や `.nw-project-view` で同じ名前を上書きできます。黒のボタンは「作成」だけ、緑は公開中の点だけです。画面固有の色を状態の唯一の手掛かりにせず、NIHOappへのimportはありません。

## デモと検証

`npm run demo:projects` は日常一覧 → 選択ProjectのDashboard → Editorの導線を提供します。解析値・画像・日時・参加者はすべて合成値で、公開URLも `.example.test` です。画像はローカルサーバーが生成するSVGで、実サイトや外部画像サービスへ接続しません。設定画面はホスト接続先を示す合成画面です。デモで開いたEditorは画面切替時にunmountせず、Projectごとの入力を保持します。

`test/project-read-model.test.mjs` は正本との分離、ID・URL・画像許可・表示専用メンバー・数値・日時のruntime検証を確認します。`test/project-views-ui.test.mjs` は複数Project、内部／host検索・順序・カード／表／各導線、320px、空状態・画像失敗・未接続・部分失敗・権限喪失、adapter交換・Project切替・unmount後の遅延応答破棄を確認します。`test/studio-worker-directory.test.mjs` はStudioの認可済みメンバーbulk取得、100 Projectで最大3件のOG取得、画像origin・redirect・上限・timeoutと個別縮退を確認します。
