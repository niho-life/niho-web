-- CMS 項目の英語の自動翻訳（#909）。項目ごとに1行で、自動で訳して公開するかの設定と、公開後の翻訳の予約・実行の状態を持つ。
-- CMS の state（JSON）には足さない。状態の更新は source_revision を条件にし、古いジョブが新しい公開の予約を消さない。
CREATE TABLE managed_cms_translation_jobs (
  site_id TEXT NOT NULL REFERENCES managed_sites(site_id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  -- 「英語も自動で訳して公開する」。既定はオン。
  auto_publish INTEGER NOT NULL DEFAULT 1 CHECK (auto_publish IN (0, 1)),
  state TEXT NOT NULL DEFAULT 'idle' CHECK (state IN ('idle', 'queued', 'translating', 'failed')),
  -- 訳す対象の、公開した日本語の revision。
  source_revision TEXT,
  -- 予約した人（公開を依頼した actor）。実行時の権限はこの actor で確かめる。
  project_id TEXT,
  actor_id TEXT,
  actor_client_id TEXT,
  actor_cli INTEGER NOT NULL DEFAULT 0 CHECK (actor_cli IN (0, 1)),
  attempts INTEGER NOT NULL DEFAULT 0,
  -- queued は次に実行できる時刻、translating は実行の期限（unix 秒）。
  run_after INTEGER,
  -- 利用者向けの失敗の理由。
  failure_reason TEXT,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (site_id, item_key)
) WITHOUT ROWID;

CREATE INDEX managed_cms_translation_jobs_due ON managed_cms_translation_jobs (state, run_after)
  WHERE state IN ('queued', 'translating');
