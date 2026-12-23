export const NIHO_EDIT_USAGE = `Studio認証: --studio は NIHO_EDIT_TOKEN、Access Service Auth、または cloudflared の保存済みAccess tokenを使います。保存済みtokenがない/期限切れの場合、対話端末では cloudflared のログインを開始します。自動実行には対象siteだけにgrantしたService Tokenを使ってください。

niho-edit setup --origin <trusted-studio-https-origin> --site-url <public-https-site-url>
niho-edit auth status
niho-edit auth login
setupで保存した単一profileを使う通常のStudioコマンドは、--studio --origin <studio-origin> --site <site-id> の代わりに --profile を指定します。--profileとorigin/site/token/Service Authは併用できません。

niho-edit --origin <https-origin> --site <site-id> mcp
niho-edit --origin <https-origin> --site <site-id> discover
niho-edit --studio --origin <studio-origin> projects
niho-edit --studio --origin <studio-origin> project-create --title <title> --slug <slug> [--locale <locale>] --confirm
niho-edit --studio --origin <studio-origin> --site <site-id> members list
niho-edit --studio --origin <studio-origin> --site <site-id> members invite --email <email> [--role <owner|editor>] --confirm [--show-invitation-url]
niho-edit --studio --origin <studio-origin> --site <site-id> members revoke --invitation-id <uuid> --confirm
niho-edit --studio --origin <studio-origin> --site <site-id> members role --subject <subject> --role <owner|editor> --confirm
niho-edit --studio --origin <studio-origin> --site <site-id> members remove --subject <subject> --confirm
niho-edit [--studio] --origin <https-origin> --site <site-id> read <page-id> --locale <locale>
niho-edit --origin <https-origin> --site <site-id> outline <page-id> --locale <locale> [--node <id>] [--depth <n>]
niho-edit --origin <https-origin> --site <site-id> find <page-id> --locale <locale> (--text <text> | --name <name> | --tag <tag> | --style <property=value> | --uses-token <name> | --block <id> | --node <id>)
niho-edit --origin <https-origin> --site <site-id> find --url <public-url> --locale <locale> --node <data-nw-node>
niho-edit --origin <https-origin> --site <site-id> get <page-id> <node-id> --locale <locale> [--effective-style]
niho-edit --origin <https-origin> --site <site-id> apply <page-id> --locale <locale> [--ops <file|->] [--cms-bindings <file|->] [--dry-run] [--expected-version <version>] [--operation-id <uuid-v4>]
niho-edit --studio --origin <https-origin> --site <site-id> apply <page-id> --locale <locale> [--ops <file|->] [--cms-bindings <file|->] [--dry-run] [--expected-version <version>] [--operation-id <uuid-v4>]
niho-edit --origin <https-origin> --site <site-id> lint <page-id> --locale <locale>
niho-edit --origin <https-origin> --site <site-id> lint all
niho-edit normalize analyze --json <入力ファイル|->
niho-edit normalize plan --json <入力ファイル|->
niho-edit [--studio] --origin <https-origin> --site <site-id> normalize apply --json <計画ファイル> --checkpoint <記録ファイル> [--approve <提案ID> ...]
niho-edit [--studio] --origin <https-origin> --site <site-id> normalize resume --json <記録ファイル>
niho-edit [--studio] --origin <https-origin> --site <site-id> normalize undo --json <記録ファイル>
niho-edit [--studio] --origin <https-origin> --site <site-id> normalize verify --json <記録ファイル>
niho-edit --origin <https-origin> --site <site-id> preview <page-id> --locale <locale> --widths 375,768,1280 [--compare published] [--out <dir>]
niho-edit [--studio] --origin <https-origin> --site <site-id> save <page-id> --locale <locale> --json <snapshot-file|->
niho-edit [--studio] --origin <https-origin> --site <site-id> release-plan <page-id> --locale <locale> --action <publish|rollback> (--json <snapshot-file|-> | --expected-version <version>) [--revision <number>]
niho-edit [--studio] --origin <https-origin> --site <site-id> release <page-id> --locale <locale> --json <plan-file|-> --operation-id <uuid-v4>
niho-edit --studio --origin <studio-origin> --site <site-id> changes
niho-edit --studio --origin <studio-origin> --site <site-id> publish [--selection <json-file|->] [--expected-version <version>]
niho-edit --studio --origin <studio-origin> --site <site-id> publish-preview [--selection <json-file|->] [--expected-version <version>]
niho-edit --studio --origin <studio-origin> --site <site-id> pull [dir]
niho-edit --studio --origin <studio-origin> --site <site-id> check [dir] [--all] [--html <out-dir>]
niho-edit --studio --origin <studio-origin> --site <site-id> push [dir]
niho-edit --studio --origin <studio-origin> --site <site-id> import-html <input-dir> --out <pulled-dir> [--locale <locale>]
niho-edit --studio --origin <studio-origin> --site <site-id> site-history
niho-edit --studio --origin <studio-origin> --site <site-id> rollback <release-id>
niho-edit --studio --origin <studio-origin> --site <site-id> publish --migration-all
niho-edit [--studio] --origin <https-origin> --site <site-id> history <page-id> --locale <locale> [--cursor <cursor>]
niho-edit [--studio] --origin <https-origin> --site <site-id> restore <page-id> <revision> --locale <locale> (--expected-version <version> | --json <snapshot-file|->)
niho-edit --origin <https-origin> --site <site-id> page-release-set-plan --json <items-file|-> --operation-id <uuid-v4>
niho-edit --origin <https-origin> --site <site-id> page-release-set-apply --json <plan-file|->
niho-edit --origin <https-origin> --site <site-id> page-release-set-status --operation-id <uuid-v4>
niho-edit --origin <https-origin> --site <site-id> breakpoints-read
niho-edit --origin <https-origin> --site <site-id> breakpoints-save --json <settings-snapshot-file|->
niho-edit --studio --origin <studio-origin> --site <site-id> site-identity-read
niho-edit --studio --origin <studio-origin> --site <site-id> site-identity-save --json <identity-snapshot-file|->
niho-edit --studio --origin <studio-origin> --site <site-id> site-seo-read
niho-edit --studio --origin <studio-origin> --site <site-id> site-seo-save --json <settings-snapshot-file|->
niho-edit --studio --origin <studio-origin> --site <site-id> site-public-read
niho-edit --studio --origin <studio-origin> --site <site-id> site-public-save --json <public-settings-snapshot-file|->
niho-edit --studio --origin <studio-origin> --site <site-id> site-live-preview-read
niho-edit --studio --origin <studio-origin> --site <site-id> site-live-preview-issue --expected-version <version>
niho-edit --studio --origin <studio-origin> --site <site-id> site-live-preview-disable --expected-version <version>
niho-edit --studio --origin <studio-origin> --site <site-id> site-domain-status
niho-edit --studio --origin <studio-origin> --site <site-id> site-forms-test
niho-edit --studio --origin <studio-origin> --site <site-id> site-redirects-read
niho-edit --studio --origin <studio-origin> --site <site-id> site-redirects-save --json <redirect-snapshot-file|->
niho-edit [--studio] --origin <https-origin> --site <site-id> styles read
niho-edit [--studio] --origin <https-origin> --site <site-id> styles edit --json <edit-request-file|->
niho-edit [--studio] --origin <https-origin> --site <site-id> pages-catalog
niho-edit --studio --origin <studio-origin> --site <site-id> page-change --expected-version <version> --json <change-file|->
niho-edit --studio --origin <studio-origin> --site <site-id> page-embed-register <page-id> --locale <locale> --json <embed-file|->
niho-edit --origin <https-origin> --site <site-id> page-change-prepare --expected-version <version> --json <change-file|->
niho-edit --origin <https-origin> --site <site-id> page-change-apply --json <plan-file|->
niho-edit --origin <https-origin> --site <site-id> cms-schema
niho-edit --studio --origin <studio-origin> --site <site-id> cms-schema-save --json <schema-draft-file|->
niho-edit --studio --origin <studio-origin> --site <site-id> cms-schema-plan --json <schema-draft-file|->
niho-edit --studio --origin <studio-origin> --site <site-id> cms-schema-apply --json <schema-plan-file|-> [--confirm-data-loss]
niho-edit --origin <https-origin> --site <site-id> cms-list <collection-id>
niho-edit --origin <https-origin> --site <site-id> cms-read <collection-id> <item-id>
niho-edit --origin <https-origin> --site <site-id> cms-create <collection-id> --operation-id <uuid-v4>
niho-edit --origin <https-origin> --site <site-id> cms-save <collection-id> <item-id> --json <item-snapshot|-> --operation-id <uuid-v4>
niho-edit cms-diff --base <item-snapshot> --json <edited-item-snapshot>
niho-edit --origin <https-origin> --site <site-id> cms-publish-plan <collection-id> <item-id> --expected-version <version> --operation-id <uuid-v4> [--redirect <true|false>]
niho-edit --origin <https-origin> --site <site-id> cms-publish --json <publish-plan|->
niho-edit --studio --origin <studio-origin> --site <site-id> cms-publish <collection-id> <item-id> --expected-version <version> --operation-id <uuid-v4> [--redirect <true|false>] [--translate <true|false>]
niho-edit --origin <https-origin> --site <site-id> cms-status --operation-id <uuid-v4>
niho-edit --studio --origin <studio-origin> --site <site-id> cms-discover
niho-edit --studio --origin <studio-origin> --site <site-id> cms-v2 <cms.operation> --json <input-file|-> [--operation-id <uuid-v4>]
Use --studio with existing cms-* commands for a Studio-native site.
niho-edit --origin <https-origin> --site <site-id> assets-list [--search <text>] [--kind <kind>] [--provider <provider>] [--limit <number>] [--cursor <cursor>] [--folder-id <id>] [--recent]
niho-edit --origin <https-origin> --site <site-id> assets-usages <provider> <asset-id>
niho-edit --origin <https-origin> --site <site-id> assets-resolve --json <references-file|->
niho-edit --studio --origin <studio-origin> --site <site-id> assets-resolve --json <references-file|->
niho-edit --studio --origin <studio-origin> --site <site-id> assets-list [--provider <studio-upload|kamakura-source>] [--limit <number>] [--cursor <cursor>]
niho-edit --studio --origin <studio-origin> --site <site-id> assets-upload --file <image-file> [--name <name>]
niho-edit --origin <https-origin> --site <site-id> assets-update <provider> <asset-id> --json <update-file|->
niho-edit --origin <https-origin> --site <site-id> assets-upload <file> --mime-type <mime> --provider <provider> [--name <name>] [--folder-id <id>] [--upload-origin <https-origin>]
niho-edit --origin <https-origin> --site <site-id> assets-delete <provider> <asset-id> --expected-version <version>
niho-edit --origin <https-origin> --site <site-id> assets-restore <provider> <asset-id> --expected-version <version>
niho-edit --origin <https-origin> --site <site-id> localization-overview
niho-edit --origin <https-origin> --site <site-id> localization-items-list [--cursor <cursor>]
niho-edit --origin <https-origin> --site <site-id> localization-items-read <item-key>
niho-edit --origin <https-origin> --site <site-id> localization-items-command <item-key> --json <input-file|->
niho-edit --origin <https-origin> --site <site-id> localization-items-translate <item-key> --json <input-file|->
niho-edit --origin <https-origin> --site <site-id> localization-jobs-read <job-id>
niho-edit --origin <https-origin> --site <site-id> localization-catalog-advance --json <input-file|->
niho-edit --origin <https-origin> --site <site-id> localization-preview <item-key> <preview-id> [--cursor <cursor>]
niho-edit --origin <https-origin> --site <site-id> localization-release-read
niho-edit --origin <https-origin> --site <site-id> localization-release-prepare --json <input-file|->
niho-edit --origin <https-origin> --site <site-id> localization-release-apply --json <input-file|->
niho-edit --origin <https-origin> --site <site-id> localization-settings-save --json <input-file|->

Set NIHO_EDIT_TOKEN to a short-lived bearer token. read returns { document, version }.
Edit document while keeping version, then pass the snapshot to save for version-checked persistence.
Review the release plan before applying it. Keep and reuse the same operation ID when retrying a release.
styles read returns { draft: { version, styles }, published: { version, styles } }. styles edit accepts { expectedVersion, edits }; rename rewrites references atomically and a referenced delete reports usages. styles edit は下書きに保存します。公開は publish です。
Studio 内サイトの公開の入口は2つです。publish は未公開の変更（ページの本文・URL・公開範囲、共通スタイル、SEO・公開許可、転送、ドメインに合わせた HTML）をまとめて公開します。変更が無くても実行でき、全 URL を確かめます。CMS の項目は cms-publish で項目ごとに公開します。
cms-publish（--studio）は日本語の下書きと、英語の訳がそろっていれば英語も1回で公開します。英語を出さなかったときは日本語だけを公開し、理由を warnings に返します。Workers AI がつながった Studio では、英語の訳が足りなければ自動で訳して数分後に英語も公開します（warnings の translation-queued。--translate false でその項目は自動で訳さない、設定は項目ごとに残る）。localization-items-translate（--studio）は今すぐ訳して英語の下書きに入れます（自動公開が失敗していた項目は、訳して英語も公開し直します）。英語だけを公開する入口と予約公開はありません（--studio の cms-publish-plan・localization-release-prepare / apply は理由付きの誤りです）。
restore は選んだ版を下書きに戻すだけで、公開しません。page-change・site-seo-save・site-public-save の許可 origin・site-redirects-save・styles edit も下書きに保存し、publish で公開されます。独自ドメイン（site-public-save の domain）はすぐ効きます。
site-identity-read returns { projectName, siteName, version }. Edit the names and pass that snapshot to site-identity-save; only project owners can save. These are the names shown in Studio and invitations. The SEO site name is a separate setting.
site-seo-read returns { settings, version } with the version shared by the site's public settings. Edit its settings object and pass the snapshot to site-seo-save; the write uses version checking. The SEO fields include site name, description, default OGP image, verification tags, organization data, robots policy, and GA4 measurement ID.
site-public-read は独自ドメインと許可 origin を個別の版付きで返します。編集した snapshot を site-public-save に渡します。
site-domain-status は保存済みの独自ドメインが公開配信につながっているか（state: none / connected / not_connected / unknown）と、フォームの送信が届くか（forms: ready / not_configured / blocked / null）を返します。
site-public-read の forms.notifyEmails はフォームの通知先（5件まで。版は origins と同じ）です。site-forms-test は保存済みの通知先へ確認のメールを送ります。
site-live-preview-read が返す version を site-live-preview-issue または site-live-preview-disable に指定します。発行し直すと前のリンクが無効になります。
page-embed-register は { "src": "NIHOで発行した埋め込みURL" }、または{ "refId": "現在の参照ID", "accent": "476c41", "look": { "fontFamily": "mincho" } } を受け付けます。accent と look は任意です。accent に null、look に空のオブジェクトを指定すると、拠点の設定へ戻ります。結果の refId は ManagedEmbed ブロックに設定して下書きに保存します。
site-redirects-read returns { redirects, version }. Edit the redirects array and pass the snapshot to site-redirects-save; the write uses version checking. Each entry is { locale, fromPath, toPath }; paths are site-local and each fromPath can appear once. Invalid paths, duplicates, and redirect loops are rejected.
For a page release set, items-file contains 1 to 50 items: { "items": [{ "target": { "siteId", "pageId", "locale" }, "expectedVersion", "componentsVersion?", "presentationVersion?" }, ...] }.
The plan is bound to the changed targets and versions. Results report each page as released, conflict, or pending.
Apply the same saved plan again after a timeout to resume unfinished pages without republishing completed pages, then query page-release-set-status with its operation ID.
pull はサイトを dir（既定は .）へ書き出します。pages/<locale>/<page-id>.json、cms/<collection-id>/<item-id>.json、site/seo.json・redirects.json・public.json・styles.json を編集し、版と操作 ID を持つ .niho/ は触りません。check はサーバーに問い合わせず、変わったファイル（--all で全ファイル）を検証し、--html で本文の参考描画も書きます。push は変わったファイルだけを版照合付きで下書きに保存します（公開しません）。競合したファイルは保存せず報告し、ほかのファイルの保存は続けます。公開は publish です（CMS の項目は cms-publish）。
lint は指定したページ、または catalog にある全ページの問題をJSONで表示します。問題があれば終了コード1、なければ0です。normalize analyze と plan はローカルで実行します。apply は版照合付きで適用し、状態を記録します。色の置換と表示幅の変更には --approve が必要です。resume は未確定のページ操作を再試行し、undo は適用済みの変更を戻します。verify は現在の文書を読み直して描画入力を比較します。

Studio 内サイトの GUI 操作と niho-edit --studio の対応
  GUI 操作                                  CLI コマンド
  プロジェクト一覧・新規作成                  projects / project-create
  メンバー・招待・権限管理                    members list / invite / revoke / role / remove
  プロジェクト名・Studio 上のサイト名      site-identity-read → site-identity-save
  ページの一覧・作成・URL・公開状態（下書き）  pages-catalog → page-change
  ページの読取・下書き編集・CMS ブロック設定  read → apply / save
  版履歴・この版を下書きに戻す                history / restore
  右上の「公開」（未公開の変更の一覧・公開）  changes → publish
  サイト全体の公開履歴・復元                  site-history / rollback <release-id>
  noindex 検証 host へ取り込みページを分割反映  publish --migration-all（取込専用）
  NIHO フォームの接続                        page-embed-register → apply / save
  独自ドメイン・noindex・許可 origin           site-public-read → site-public-save
  独自ドメインの接続状態                     site-domain-status
  フォームの通知先・テスト送信                 site-public-save（forms）・site-forms-test
  ライブプレビューの共有リンク                 site-live-preview-read・site-live-preview-issue・site-live-preview-disable
  サイト共通 SEO                             site-seo-read → site-seo-save
  サイト共通スタイル（下書き）               styles read / edit
  旧 URL の転送                              site-redirects-read → site-redirects-save
  CMS の項目一覧・作成・編集・公開（日英）    cms-list / cms-create / cms-read / cms-save / cms-publish
  CMS のプレビュー・取下げ・ごみ箱            cms-v2（操作は cms-discover で確認）
  CMS の定義を編集                           cms-schema / cms-schema-save（計画の確認だけは cms-schema-plan / cms-schema-apply）
  CMS の英語の訳（公開は cms-publish）        localization-overview / localization-items-* または cms-v2

プロジェクト作成・一覧とメンバー管理も \`niho-edit --studio\` から実行できます。管理操作には \`--confirm\` が必要です。招待 URL は既定で出力せず、表示する場合は \`--show-invitation-url\` を付けてください。プロジェクト管理 CLI は人のCloudflare Accessログインを使い、Service Authには対応していません。

素材ライブラリは、Studio 内サイトの GUI では提供していません。サイト共通スタイルは、Studio GUI と \`niho-edit --studio styles\` で共通操作を使います。
Studio-native site の未公開変更は GUI の右上の「公開」と CLI の changes / publish で共通の一覧です。`;

const commandUsageLines = NIHO_EDIT_USAGE.split("\n")
  .filter((line) => line.startsWith("niho-edit "))
  .map((line) => {
    const command = line.replace(/^niho-edit\s+(?:(?:--studio|\[--studio\])\s+)?--origin <[^>]+>\s+(?:--site <[^>]+>\s+)?/u, "").replace(/^niho-edit\s+/u, "").split(/\s/u)[0];
    return [command, line];
  })
  .filter(([command]) => command && !["mcp", "normalize"].includes(command));

export const NIHO_EDIT_COMMANDS = Object.freeze([...new Set(commandUsageLines.map(([command]) => command))]);
export const NIHO_EDIT_COMMAND_USAGE = Object.freeze(Object.fromEntries(
  NIHO_EDIT_COMMANDS.map((command) => [command, commandUsageLines.filter(([name]) => name === command).map(([, line]) => line).join("\n")])
));

/** 公開の入口は2つ（サイトの公開・CMS 項目の公開）。MCP の説明に足す。 */
export const NIHO_EDIT_COMMAND_NOTES = Object.freeze({
  projects: "Studio のログイン中ユーザーが参加しているプロジェクトを一覧する。人のCloudflare Accessログインが必要で、Service Authは使えない。MCPでは --studio を渡し、設定済みのStudio originを使う。",
  "project-create": "Studio にプロジェクトを作る。実行には --confirm と人のCloudflare Accessログインが必要。MCPでは --studio を渡し、設定済みのStudio originを使う。",
  members: "プロジェクトのメンバー管理。list / invite / revoke / role / remove はオーナーのみ。変更には --confirm が必要で、自分自身の降格・削除は拒否される。MCPでは --studio を渡し、設定済みのSiteを使う。",
  publish: "Studio 内サイトの公開の入口（サイトの公開）。未公開の変更（ページ・共通スタイル・SEO・公開許可・転送・ドメインに合わせた HTML）をまとめて公開する。変更が無くても全 URL を確かめる。CMS の項目は含めない（cms-publish）。",
  "cms-publish": "CMS の項目ごとの公開の入口。日本語と、英語の訳がそろっていれば英語も1回で公開する。英語を出さなかった理由は warnings。サイトの未公開の変更は含めない（publish）。",
  "localization-release-prepare": "--studio では使えない。Studio の英語は cms-publish で日本語と一緒に公開する。",
  "localization-release-apply": "--studio では使えない。Studio の英語は cms-publish で日本語と一緒に公開する。",
  "cms-publish-plan": "--studio では使えない。Studio の CMS 項目は cms-publish <collection-id> <item-id> で公開する。",
  changes: "publish が公開する未公開の変更の一覧と、その版。",
  restore: "選んだ版を下書きに戻すだけで、公開しない。公開は publish。",
  "page-change": "ページの作成・URL・公開範囲の変更を下書きに保存する。公開は publish。",
  "import-html": "HTML・CSS・JavaScript の案を pull 済みディレクトリの新規ページと共通スタイルへ変換する。既存ページは上書きせず、確認後に push で下書きへ登録する。",
  "site-redirects-save": "転送の一覧を下書きに保存する。公開は publish。",
  styles: "共通スタイルの下書きを読み書きする。公開は publish。"
});
