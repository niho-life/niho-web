# NIHO Web Studio 運用

Studio Worker の配備、D1 migration、secret、切り戻しの手順です。画面機能と API 契約は [共通編集 API](../docs/editing-api-contract.md)、[Studio CLI](../docs/studio-cli.md)、[Studio-native site](../docs/studio-managed-sites.md) を参照してください。

## 配備の準備

本番配備は owner の依頼がある場合に行います。同じ環境への配備、migration、切り戻しは同時に行わないでください。Node.js 22.12 以上で `npm ci` を済ませます。ローカル配備認証には `npx wrangler login --use-keyring` を使います。WranglerはOAuthのrefresh tokenをOS keychainで保護し、期限切れ時に更新できます。CIなどの無人配備では必要な権限だけの `CLOUDFLARE_API_TOKEN` を承認済みsecret管理から渡します。どちらもStudio利用者のAccess認証やsmoke用Service Tokenとは別の認証経路です。Cloudflare の管理画面で Worker、D1、R2、Access application、公開 Worker の domain と検証 Worker の `workers.dev` hostname を照合します。

次の値を、ローカルの非公開設定または承認済みの secret 管理から実行環境へ渡します。配備スクリプトは非公開の一時ファイルを Wrangler 設定として使い、終了時に削除します。値をリポジトリ、ログ、Issue、PR、shell history に記録しないでください。

| 環境変数 | 設定値 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | 配備先の Cloudflare account ID |
| `STUDIO_DATABASE_ID` | 既存の Studio D1 database ID |
| `STUDIO_ORIGIN` | Access で保護された Studio の HTTPS origin |
| `STUDIO_PROJECT_CREATORS` | 新規プロジェクトを作れる運営担当者の Access メールアドレス。複数はカンマ区切り。未設定なら新規作成を停止する。配備前に作成担当者を確認する |
| `PUBLIC_SITES_ORIGIN` | Studio と異なる公開配信用の HTTPS origin |
| `PUBLIC_SITES_PREVIEW_ORIGIN` | 検証 Worker 用の `https://<worker-name>.<account-subdomain>.workers.dev` origin。公開 origin と異なる host を使う |
| `LIVE_PREVIEW_ORIGIN` | 共有下書きプレビュー専用の HTTPS origin。Studio・公開 origin・検証 origin と別の custom hostname を使う |
| `PUBLIC_SITES_WORKER_NAME` | 検証用 `workers.dev` hostname に使う専用 Worker 名。公開配信用 Worker と異なる名前を使う |
| `PUBLIC_SITES_SMOKE_PATH` | 検証 host 上で HTTP 200 の HTML と noindex を確認する、公開済みページのパス |
| `STUDIO_ACCESS_ISSUER` / `STUDIO_ACCESS_AUDIENCE` | Studio の Access JWT の `iss` と application の AUD。Worker では `ACCESS_ISSUER` / `ACCESS_AUDIENCE` |
| `STUDIO_SMOKE_PROJECT_ID` / `STUDIO_SMOKE_SITE_ID` | smoke で開く既存プロジェクトとサイトの ID |
| `STUDIO_SMOKE_PUBLIC_PATH` | 公開中は代表ページの正規パス。未公開サイトでは `/s/<site-slug>/` を指定し、安全な404を確認。どちらも D1 に登録された対象サイトの slug と照合 |
| `STUDIO_SMOKE_PUBLIC_ORIGIN` | 任意。公開ページ smoke の接続先。既定は `PUBLIC_SITES_ORIGIN`。検証サイトを確認するときは `PUBLIC_SITES_PREVIEW_ORIGIN` を指定 |
| `STUDIO_SMOKE_CANONICAL_ORIGIN` | 任意。代表ページの `og:url` に期待する origin。既定は `PUBLIC_SITES_ORIGIN`。検証用 manifest が preview origin を canonical に使う場合だけ `PUBLIC_SITES_PREVIEW_ORIGIN` を指定 |
| `PUBLIC_IMAGE_RESIZING` | 任意。`cloudflare` で Cloudflare Image Resizing を使う。ゾーン側で有効化済みの場合に設定する |
| `STUDIO_WORKER_CPU_LIMIT_MS` | 任意。Cloudflare Workers Paid plan を確認済みの場合のCPU上限。30,000〜300,000 ms。省略時はアカウント既定値を使う |
| `STUDIO_SMOKE_ACCESS_CLIENT_ID` / `STUDIO_SMOKE_ACCESS_CLIENT_SECRET` | smoke 専用の Access service token の Client ID と Client Secret |

各 Worker の通常の環境変数は、配備スクリプトが環境設定から登録します。Worker secrets は Cloudflare の secret 管理を使います。

HTTPS origin は末尾に `/` を付けずに指定します。公開ページはリダイレクト後の URL のパスを指定します。shell のトレースを無効にし、`npm run studio:release -- --target studio` を実行します。Studio が既定の配備先で、`npm run studio:release` と `studio:deploy` も同じ処理を実行します。

## Google アカウント切替

Studio のログアウト後に Google のアカウント選択画面を出すには、Cloudflare Access から Google への認証リクエストに `prompt=select_account` が必要です。Studio のログアウトは Access のセッションを終了します。Google に残っているブラウザーのセッションは、Google がアカウント選択画面で使います。 [Cloudflare のセッション管理](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/#log-out-as-a-user) [Google の認証パラメータ](https://developers.google.com/identity/openid-connect/reference)

### Preview での設定と受入

1. Access の対象アプリで許可しているログイン方法と、それを参照するポリシーを非公開の運用記録に控えます。新しい ID プロバイダーは、全 ID プロバイダーを許可するアプリにも表示されます。対象アプリを事前に確認し、意図せず他アプリに追加される構成なら、隔離した環境で先に検証します。
2. 個人の Google アカウントも対象にする場合は、Google OAuth の Web クライアントと Cloudflare Access の汎用 OIDC を Preview で試します。Google に登録するコールバックは Access チームの `/cdn-cgi/access/callback` です。汎用 OIDC に Google の discovery document の認証・token・JWKS URL、`openid email profile`、PKCE を設定します。Auth URL の固定クエリに `prompt=select_account` を設定し、実際の認証リクエストに残ることを確認します。OAuth クライアントの秘密値は承認済みの秘密管理から設定します。 [Cloudflare の汎用 OIDC](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/generic-oidc/)
3. Preview のログイン方法に追加し、従来の Google とメールコードも使える状態にします。Preview の `STUDIO_ORIGIN` と `STUDIO_ACCESS_ISSUER` を環境に設定した状態で、次のコマンドを実行します。ログインリンクに `prompt=select_account` が1つだけあり、`login_hint` が無いことを確認します。URL や OAuth state は出力しません。

   ```sh
   node scripts/check-studio-google-login.mjs
   ```

4. 同じメールで従来の Google と新しいログイン方法を試し、Access の利用者 ID と Studio のプロジェクト・役割が一致することを確認します。別アカウントに前のアカウントの権限が引き継がれないことも確認します。招待の承諾は従来どおり確認済みのメールと照合します。
5. 同じ Chrome プロファイルで A からログアウトし、Google から B を選びます。招待途中での切替も試し、保持期限内なら元の招待へ戻れることを確認します。Google に到達する前に前の ID に戻る場合は Access セッションを調べます。Google 側の選択設定で解決できるのは、Google の認証に到達した場合です。

### 切替と切戻し

Preview の受入が済んだら、対象の本番 Access アプリだけで Google の割り当てを切り替えます。画面上の Google は1つにし、メールコードも使える状態にします。従来の Google プロバイダーは切戻し用に保管します。本番の環境値で同じコマンドを実行し、Google ボタン1件に対して選択指定1件であることを確かめます。

Cloudflare が固定クエリを保持しない、アカウント選択が効かない、または既存の権限や招待へ戻れない場合は、Access アプリの ID プロバイダーの割り当てを直前の記録へ戻します。切戻し後は、従来の Google とメールコードでログインし、既存のプロジェクトを開けることを確認します。

### Studio のログイン画面

Studio の入口では [Google の公式ロゴ](https://developers.google.com/identity/branding-guidelines) とメールコードのリンクを表示します。ログインとメールコードの送信は Access が担当します。ログイン済みのプロジェクト一覧は `/projects` をブックマークできます。

以下を Preview で実施し、受入が済んだら本番に同じ手順で適用します。

1. Worker を配備し、既存の Access からサインインして `/projects` を開けることを確認します。
2. Studio のホストで `/sign-in/google` と `/sign-in/email` を別々の Access アプリにします。Google 側はアカウント選択を設定済みの Google OIDC だけを許可し、Instant Auth を使います。メール側は One-time PIN だけを許可します。両方のアプリで Cookie Path Attribute を有効にし、既存の Studio の利用条件に対応するポリシーを割り当てます。 [Cloudflare の Cookie 設定](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/#cookie-path-attribute)
3. Studio 本体の Access アプリの public destination に `{ "behavior": "public", "path_pattern": "/" }` を追加します。`/` にだけ適用し、`/projects`、`/api/session`、招待、アセットへの未認証リクエストが遮断されることを確認します。 [Cloudflare Access アプリの設定](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/methods/get/)
4. `STUDIO_LOGIN_PATH=/sign-in/google node scripts/check-studio-google-login.mjs` で Google の認証リクエストを確認します。Studio 本体の Access 画面の確認には `STUDIO_LOGIN_PATH=/projects` を使います。
5. Chrome で Google のボタンから個人 Gmail を選び `/projects` を開きます。ログアウト直後とセッション切れからのアカウント選択、メールコードでのログイン、どちらも従来のプロジェクトと役割に対応することを確かめます。既存の Studio セッションとメールログインのセッションがある状態からも、入口を開いてリダイレクトのループが起きないことを確認します。

切り戻す場合は、`/` の public override を削除すると従来の Access ログイン画面に戻ります。Worker も `/projects` の導入前に戻す場合は、一覧を `/` で開きます。

## 招待メール

Studio Worker は Cloudflare Email Service の `EMAIL` binding で `no-reply@studio-mail.niho.life` から招待メールを送ります。release が送信元をこのアドレスに制限した binding を設定します。利用前に Email Sending で `studio-mail.niho.life` を送信元 subdomain として有効化してください（[domain 設定](https://developers.cloudflare.com/email-service/configuration/domains/)）。Cloudflare Workers Free ではアカウント内で確認済みの宛先だけへ送信でき、任意の招待先へ送るには Workers Paid plan が必要です（[送信条件](https://developers.cloudflare.com/email-service/)）。

Email Sending は送信 subdomain に DNS レコードを追加します。既存のルート domain の SPF / MX / DMARC は使わず、送信設定を分離してください。DNS 設定は release からは実行しません。送信 binding 未設定、domain 未設定、宛先制限、送信失敗のいずれの場合も招待自体は作成され、Studio 画面に共有用 URL が表示されます。

Studio の編集 API にだけ Access service token を付けます。公開ページ smoke は `STUDIO_SMOKE_PUBLIC_ORIGIN` の公開配信へ認証情報なしで接続し、`og:url` は `STUDIO_SMOKE_CANONICAL_ORIGIN`（未指定なら `PUBLIC_SITES_ORIGIN`）の URL と照合します。接続先と canonical origin は別に指定でき、それぞれ公開 origin または設定済みの preview origin のどちらかに限ります。

release が生成する Wrangler 設定では、Worker invocation logs を全件保存し、URL query string を redaction します。CPU time と wall time の確認に使います。`STUDIO_WORKER_CPU_LIMIT_MS` は plan 確認後にだけ指定し、Paid plan の全量公開計測では `300000` を設定します。ローカル開発設定にはCPU上限を注入しません。

### smoke 用 service token

smoke は人のログインを使わず、Access service token で Studio に接続します。初回と token の期限切れのときだけ次を行います。

1. Cloudflare Zero Trust で smoke 専用の service token を作ります。期限は 1 年を目安にし、Client Secret は非公開設定にだけ保存します。
2. Studio の Access application に、この token を含む Service Auth のポリシーを追加します。
3. smoke 対象サイトの owner が委任した `pages.read` の grant を D1 に登録します。読み取りだけを委任し、期限は token と揃えます。

```sh
npx wrangler d1 execute DB --remote --config <非公開の Wrangler 設定> --command \
  "INSERT INTO studio_cli_grants (client_id, project_id, site_id, capability, delegated_by_subject, expires_at)
   VALUES ('<client-id>', '<project-id>', '<site-id>', 'pages.read', '<owner の access_subject>', unixepoch() + 365 * 86400)"
```

Worker は service token に対し、`/api/edit/` の委任済み操作と版付きのビルドファイル（`/assets/app-*.js`、`/assets/chunks/*`、版付き CSS）だけを返します。Dashboard の画面と API は人の Access ログインに限ります。期限が切れた場合は Zero Trust で token を更新し、grant を登録し直します。

検証用公開配信 Worker は `npm run studio:release -- --target public-preview`（`npm run studio:public:release`）で配備します。この手順は `studio/public-sites.wrangler.json` から一時設定を作り、公開 Worker と異なる名前の `workers.dev` Worker だけを有効にします。`PUBLIC_SITES_PREVIEW_ORIGIN` の hostname は Worker 名と一致させます。検証 Worker に custom domain や route は追加しません。D1 migration は適用せず、公開 Worker が使う migration が適用済みの場合だけ続行します。必要な migration は `studio/public-sites-release.mjs` の `requiredPublicMigrations` で管理します。配備後は指定したページが HTML と `noindex, nofollow` を返すことを確認します。

本番公開配信 Worker は `npm run studio:release -- --target public-production`（`npm run studio:public:production:release`）で配備します。共有 origin と検証 origin の変数は配備時の環境設定から登録します。`studio/public-sites.wrangler.json` の固定 Worker 名を使い、`PUBLIC_SITES_PREVIEW_ORIGIN` と同じ Cloudflare account suffix から本番 `workers.dev` origin を導出します。preview と production で同じ D1・R2・静的 asset binding を使い、D1 migration は適用しません。対象 migration の適用状況と既存の production traffic を読取確認し、既存 traffic が単一 version の 100% の場合だけ進みます。release は full test・Studio typecheck・Studio build を実行し、main SHA と環境設定の不可逆 fingerprint を version tag/message に記録します。同じ SHA でも D1・origin の設定が変われば別 version として配備します。Mac Studio の GUI-domain Wrangler OAuth を使い、`CLOUDFLARE_API_TOKEN` は release process から除外します。Wrangler の `versions upload` でコードと設定を登録し、`versions deploy <version-id>@100% --yes` で version traffic だけを切替えます。`triggers deploy` は実行しません。配備後は traffic 100% と SHA を readback し、version 付き埋め込み JS の checksum、noindex、immutable cache、nosniff を認証なしで smoke します。custom domain、route、DNS binding は変更しません。

共有 origin と独自ドメインは公開 Worker に割り当てます。Studio release は管理画面と共有ライブプレビューの Custom Domain を登録します。共有 origin の割当変更が要るときは、先に公開 Worker を配備して Workers の設定で割当を移し、共有 origin と独自ドメインの応答を確認してから Studio を配備します。割当変更前の状態は非公開の運用記録へ控えます。切り戻す場合は公開配信に対応する Studio の版へ戻してから共有 origin を戻します。

独自ドメインは `npm run studio:domain:connect -- --hostname <host>` で1件ずつ足します（[手順](../docs/site-domain-cutover-runbook.md#新しいサイトに独自ドメインを足す)）。Studio Worker の `global_fetch_strictly_public` は、同じ zone の Worker route で配信するサイトの接続状態を、外からの閲覧と同じ経路で確かめるために使います。

公開 Worker は manifest の知らない項目を無視して読みます。Studio が manifest に項目を足す変更でも、Studio Worker と本番公開配信 Worker のどちらを先に配備しても配信は止まらず、公開 Worker を前の版へ切り戻しても配信を続けます。

## フォームの送信の設定（#731）

Studio 内サイトのフォームを使うには、次をそろえます。値は repo・Issue・文書に書きません。

- Turnstile のウィジェットを Cloudflare で1つ作り、共有の公開 origin の host をホスト名に足します。各サイトの独自ドメインは `npm run studio:domain:connect` が足します。
- site key（公開値）は、`npm run studio:release` を実行する環境の `STUDIO_TURNSTILE_SITE_KEY` に入れます（必須。無いと release は配備の前に止まります）。release は本番の設定（`STUDIO_*`）を test と build に渡しませんが、この鍵だけは Studio の build に渡し、Worker に入ったことを確かめてから配備します。Studio が公開 HTML に書き、無ければフォームを含むページの公開は止まります。
- secret は本番公開配信 Worker に `wrangler secret put TURNSTILE_SECRET_KEY` で入れます。無ければ送信は 503 です。
- メールは Studio の招待と同じ送信元（Cloudflare Email Service）を使います。Studio Worker の招待・テスト通知は `EMAIL`、公開フォームは公開 Worker の `FORM_EMAIL` binding と `FORM_RATE_LIMIT`（1分5回）を使います。
- 配備の後、公開設定の「テスト送信」で通知先に届くこと（迷惑メールに入らないこと）を確かめます。

## CMS の自動翻訳の設定（#909）

CMS 項目の公開後の自動翻訳（[CMS 翻訳の契約](../docs/cms-localization-contract.md)）は、Studio Worker の次の 2 つを使います。

- Worker secret `ANTHROPIC_API_KEY`（Claude API のキー）。[Claude Console](https://platform.claude.com/) で Studio 専用のキーを作り、[Worker secret](#worker-secret-と設定診断)の手順で入れます。release は、この secret が無い Worker への配備を止めます。モデルは `claude-opus-5-6` で、送るのは公開する CMS 項目の文章です。利用量はキーの組織のクレジットから引かれ、4,000 字の記事 1 本で約 0.15 ドルです。クレジットが切れると翻訳だけが失敗し、理由が英語の画面に出ます。日本語の公開は通ります。
- `studio/wrangler.json` の 1 分ごとの Cron Trigger。公開の応答は翻訳を待たず、予約した翻訳をこの定期実行が処理します。

キーが無い Worker は自動翻訳を予約せず、画面にも出しません。切り戻した版に定期実行の処理が無い場合、Cron の呼び出しが失敗の記録になるだけで、公開と配信は変わりません。手元の `wrangler dev` にはキーを入れないので、自動翻訳は動きません。

## 配備と smoke

1. `npm test`（パッケージの build と全テスト）、`npm run studio:typecheck`、`npm run studio:build` を実行します。
2. 切り戻し先、Worker secret、service token で読める対象サイトの `pages.read` を確認します。現在の Worker は単一 version が 100% のトラフィックを受けている必要があります。
3. Wrangler で D1 の適用状況を確認し、配備前に適用できる未適用 migration があれば適用します。再確認で未適用が 0 件になってから配備します。
4. Wrangler で Worker と静的 asset を配備します。`studio:build` は Studio 用 `dist/public` と公開 Worker 用 `dist/public-sites` を生成し、公開配信用には許可した `/_niho/` のランタイムだけを含めます。
5. service token で対象サイトの編集 API の操作一覧を読み、今回のビルドと一致する entry script と Dashboard の遅延読込 chunk を確認します。smoke path の slug が D1 の対象サイトに登録された slug と一致することも確認します。D1 で公開ページがあれば代表ページの `og:url`、なければ公開 path が no-store・nosniff と `default-src 'none'`・`frame-ancestors 'none'` の CSP 付きの404を返すことを確認します。認証情報は Studio のリクエストにだけ付け、リダイレクトは追跡しません。

失敗したステップを表示し、終了コードは非 0 になります。配備を開始した後の失敗では、切り戻し手順も表示します。

## D1 migration

SQL の正本は `studio/migrations/` です。適用済みの SQL は保持し、修正は新規 migration を追加します。配備前に、対象 D1 と復元できるバックアップがあることを確認します。

- 新 Worker の配備前に実行できるのは、旧 Worker の読み書きがそのまま動く列、表、index、補助的な trigger の追加だけです。`0016_static_page_publication.sql` は旧 Worker の `managed_sites` INSERT を変えずに公開 pointer を初期化します。`0017`〜`0020` は embed・domain・redirect・公開 path を追加し、`0021_managed_page_sources.sql` は既存の版行と旧 Worker の INSERT を保ったまま R2 参照欄を追加します。`0022` は redirect 編集の版番号、`0023` は公開 host、`0024` はページ一覧の版、`0025` は検証用移行受領・素材・対応表、`0026` はサイト共通スタイルの版参照表、`0027` は公開履歴の実行者と変更 URL、`0028` は Studio の素材、`0029` は移行専用 Service Token grant、`0033` は共有プレビュー専用の表と rate limit index、`0034` は Project の `archived_at` 列、`0035` は CMS 項目の自動翻訳の状態の表、`0036` は Project / Site 名の同時更新用 `identity_version` 列を追加します。`0036` の既定値により旧 Worker の明示的な列指定の INSERT は引き続き動きます。D1 はファイル名で適用済みを判定するため、適用した migration のファイル名は変えません。既存行と旧 Worker の INSERT・UPDATE・SELECT への影響を確認した SQL を、`studio/release-shared.mjs` の `beforeDeployMigrations` に追加します。未登録の migration が保留中なら配備を止めます。
- 列や表の削除、既存データの意味や制約の変更は、新 Worker が安定して旧 schema に依存する version が切り戻し対象から外れた後、別の release で行います。対象 D1 のバックアップと復元手順を確認し、その作業用の非公開 Wrangler 設定で `d1 migrations list DB --remote` と `d1 migrations apply DB --remote` を使います。
- `studio/post-deploy/0025_drop_managed_editor_plans.sql` は Studio の旧確認計画テーブルとその index を削除します。一回要求の Worker を配備・検証し、その表を参照する旧 Worker が稼働中の版と切り戻し候補の両方から外れたことを確認してください。復元可能な D1 バックアップを用意し、対象環境の非公開 Wrangler 設定で `wrangler d1 execute DB --remote --file studio/post-deploy/0025_drop_managed_editor_plans.sql` を実行します。SQLite schema から表が消え、ページの公開・復元・管理が動作することを確認します。
- `studio/post-deploy/0026_drop_managed_site_domain_mirror.sql` は `managed_site_hosts` に移した後の重複列 `managed_sites.public_domain` / `public_domain_noindex` と旧一意 index を削除します。これらの列を読む Worker が稼働中の版と切り戻し候補の両方から外れた後、復元可能な D1 バックアップを用意して `wrangler d1 execute DB --remote --file studio/post-deploy/0026_drop_managed_site_domain_mirror.sql` を実行します。主 host・noindex の読み書きとページ公開を確認します。
- `studio/post-deploy/0031_drop_managed_cms_delivery.sql` は、撤去した外部 CMS 配信の表 `managed_cms_delivery_acks` / `managed_cms_delivery_events` / `managed_cms_delivery_credentials` を削除します。配信 API を持たず配信 event を書かない Worker を配備・検証し、それより前の version が稼働中の版と切り戻し候補の両方から外れた後、復元可能な D1 バックアップを用意して `wrangler d1 execute DB --remote --file studio/post-deploy/0031_drop_managed_cms_delivery.sql` を実行します。SQLite schema から3表が消え、CMS の公開・予約公開・復元が動作することを確認します。同じ時期に、対象環境の非公開 Wrangler 設定で `wrangler secret delete CMS_DELIVERY_MASTER_KEY` を実行し、Studio Worker の secret を削除します。新しい Worker はこの secret を読みません。
- `0014` までの履歴 migration は事前適用済みであることを前提にしています。空の D1 の初期化は、既存 Worker への通常配備と別に行います。

## Project のアーカイブと復元

Studio と公開配信の Worker を `0034` 対応版に配備し、smoke が通ってから操作します。CLI の discovery は Site ごとに 404 を返し、Studio の一覧からも Project が外れます。公開 host と共有ライブプレビューはアーカイブ済みの Project を配信対象から外します。

1. 非公開の運用記録と、対象 D1 の Project・Site・公開 host を ID で照合します。残す本番と smoke の Site ID を確かめ、対象に含まれないことを確認します。以前から無効な host は `enabled = 0` です。
2. 下の単一 SQL 文を、承認済みの Project ID だけを指定した非公開ファイルに置きます。`npx wrangler d1 execute DB --remote --config <非公開の Wrangler 設定> --file <非公開の SQL>` で実行します。Project と全 host の有効状態が同じ D1 の更新で切り替わります。host の登録と個別の `enabled` は保持されます。
3. Studio の一覧、アーカイブ対象の編集 API と公開 URL、残した Site の公開応答を照合します。

```sql
UPDATE projects
SET archived_at = unixepoch()
WHERE id IN ('<archive-project-id>') AND archived_at IS NULL;
```

復元するときは、同じ D1 で選んだ Project の `archived_at` を `NULL` に戻します。一覧・編集・公開が再開し、以前から無効だった host は無効のままです。対応前の Worker へ切り戻すと、該当 Worker の一覧や公開配信にアーカイブした Project が出るため、本番の切り戻し先はアーカイブ対応版を選びます。

```sql
UPDATE projects
SET archived_at = NULL
WHERE id IN ('<restore-project-id>') AND archived_at IS NOT NULL;
```

## Worker secret と設定診断

`KAMAKURA_STUDIO_BRIDGE_SECRET` を事前に設定します。値は Wrangler の対話入力または承認済みの secret 管理を使って設定し、環境ごとに分けます。

release 前に、共有下書きプレビュー専用 hostname の DNS と Cloudflare custom domain を用意し、`LIVE_PREVIEW_ORIGIN` と `LIVE_PREVIEW_SECRET` を必ず設定します。origin は Studio、公開サイト、公開検証用 origin と重ならない HTTPS origin にします。`LIVE_PREVIEW_SECRET` は32〜512文字の印字可能な ASCII にし、環境ごとに異なるランダム値を使います。release はこの origin と secret の設定を検査します。secret の値はリポジトリ、ログ、Issue、PR、shell history に記録しません。

共有プレビューは認証なしの bearer link です。リンクを知っている人は、無効化されるまでサイトの現在の下書きを閲覧できます。専用 origin では Studio Access を有効にせず、他サイトや別 Worker と共有しないでください。リンクは Studio のサイト設定から発行・更新・無効化します。

```sh
WRANGLER_WRITE_LOGS=false npx wrangler secret put <SECRET_NAME> --name niho-web-studio
```

Worker は最初の HTTP または cron イベントで設定を確認します。必要な binding、Access 設定、公開 origin、Kamakura bridge の鍵に不足や形式違いがあると、設定名だけをエラーログに出します。cron は 5 分ごとに実行します。

## Worker と asset の切り戻し

配備直前の version ID は `studio/.studio-rollback-version` に保存されます。切り戻しの前に配備履歴を開き、問題の version が現在有効であることを確認します。ページ本文を R2 に保存・移行した環境では、切り戻し先も版付き R2 正本を読める version を使います。[ページ正本と操作](../docs/studio-managed-sites.md#ページ正本と操作)

同じ Cloudflare account で次を実行します。

```sh
npx wrangler rollback "$(cat studio/.studio-rollback-version)" --name niho-web-studio
```

ローカルに記録がない場合は、Cloudflare 管理画面の Deployments から問題の配備の直前に有効だった version に戻します。切り戻し後は新しく開いた Dashboard、参照される entry script と遅延読込 chunk、代表公開ページを確認します。asset が揃わない場合は既知の正常な source SHA の bundle を使い、同じ配備手順で反映します。詳細は [Cloudflare の Worker rollback 手順](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) を参照してください。

D1 に適用した migration は残ります。D1 の復元が必要な場合は、確認済みのバックアップから復元し、参照先 object との整合性を検証します。

## ローカル開発

`studio/wrangler.json` は `npm run studio:dev` 用です。ローカル D1 を用意するには `npx wrangler d1 migrations apply DB --local --config studio/wrangler.json` を実行します。ローカルで認証や接続を確認する場合は、開発用の設定や値を `studio/.dev.vars` に渡します。
