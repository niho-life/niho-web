---
name: niho-site-edit
description: 登録済みの NIHO Web Studio サイトで固定ページを読み取り、文章、画像、リンクを編集して下書き・プレビュー・公開する。サイトを変更してほしいと依頼されたときに使う。
---

# NIHO Web Studio の固定ページを編集する

`"$HOME/.local/niho-web/bin/niho-edit" --studio --profile` に続けてコマンドを実行する。`auth status` と `auth login` は `--studio --profile` を付けずに使う。認証が必要なら、本人にターミナルの再ログインコマンドを伝える。

1. `pages-catalog` で依頼された公開パスと対象言語を照合し、`read <pageId> --locale <言語>` で最新版を読む。曖昧なら公開サイト名・ページを確認する。
2. `apply` で対象箇所を変更するか、読んだスナップショットに必要な変更を加えて `save` する。保存の版が競合したら最新の下書きを読み直して、依頼の差分だけを適用する。他の人の変更に重なる箇所は差分を示して確認する。
3. `changes` で対象とその版を確認する。`discover` に `site.publication-preview` があれば、対象ページ・言語だけの `--selection` と `--expected-version` を `publish-preview` に渡してプレビューを返す。操作がなければ Studio でその下書きを確認できることを伝える。
4. 公開依頼がある場合は、確認した対象ページと言語だけを `publish --selection` と `--expected-version` で公開する。選択公開が利用できない場合は、ほかの下書きを巻き込まずに公開できる入口が利用可能になるまで止める。公開した URL と反映された内容を確認する。

CLI のオプションは `--help`、接続先が提供する操作は `discover` で確認する。
