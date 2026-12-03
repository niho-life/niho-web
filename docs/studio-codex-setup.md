# スタッフの Mac で Studio を Codex から編集する

対象は、Studio のプロジェクトへの参加が済んでいる編集者です。セットアップは本人が操作する Mac のターミナルから始めます。

1. 対象サイト用のセットアップコマンドをターミナルに貼り付けて実行します。同梱する Node.js と `cloudflared` をユーザーのフォルダに置くため、管理者権限や事前のソフト導入は必要ありません。
2. ブラウザで Studio の招待を受けたメールアドレスでログインします。ターミナルに出るアカウント・サイト・権限を確認します。
3. 同じ Mac 上の Codex で `$niho-site-edit` を選び、対象ページと直したいことを伝えます。例「備品のページの案内文を直して、下書きで見せて」。公開する場合は対象ページと言語を確認して依頼します。

接続状態は `"$HOME/.local/niho-web/bin/niho-edit" auth status` で確認できます。認証が切れたら `"$HOME/.local/niho-web/bin/niho-edit" auth login` でブラウザ認証を行います。サイトを登録し直す場合は対象サイト向けのコマンドを再実行します。

## 配布を準備する人向け

`Studio CLI for macOS` workflow を配布対象の main で実行すると、Apple Silicon と Intel のアーカイブと SHA-256 が作られます。Node.js と `cloudflared` は配布スクリプトが指定する版・SHA-256 で取得します。ライセンス文書はアーカイブに含めます。配布する commit と成果物を対応させ、両方を同じ `niho-edit-vX.Y.Z` タグの GitHub Release に添付します。下のコマンドから出る1行をスタッフに渡します。

```sh
node scripts/studio-macos-install-command.mjs niho-edit-vX.Y.Z ./release-files \
  https://studio.example https://site.example
```

セットアップコマンドは CPU に合うアーカイブをダウンロードし、埋め込んだ SHA-256 と照合してから、アーカイブ内の実行環境で起動します。導入先は `$HOME/.local/niho-web` と `$HOME/.agents/skills/niho-site-edit` です。サイトの設定に成功した場合だけ今回の配布版を使用するように切り替えます。Cloudflare Access の有効期限やアカウント管理は既存の Studio と共通です。

セットアップを試す場合は、Node.js と `cloudflared` の無い Mac を使い、本人の認証から始めます。Codex が登録済みサイトを読み、下書き、プレビュー、対象指定の公開までできることを確認します。対象指定のプレビューと公開には対応する Studio の配備版が必要です。
