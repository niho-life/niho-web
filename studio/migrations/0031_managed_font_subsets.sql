PRAGMA foreign_keys = ON;

-- 和文の書体を、サイトで使う字だけにしたサブセット（#491）。公開の後ろで Studio が作り、公開 Worker が
-- /_niho/fonts.css の後ろに css を足す。WOFF2 は R2 の managed-sites/{site_id}/artifacts/{digest}.woff2。
CREATE TABLE managed_font_subsets (
  site_id TEXT NOT NULL REFERENCES managed_sites(site_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  family TEXT NOT NULL CHECK (length(family) BETWEEN 1 AND 80),
  source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64 AND source_sha256 NOT GLOB '*[^0-9a-f]*'),
  digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
  -- サブセットに入れた字（code point 順）。足りない字があるかを比べるのに使う。
  chars TEXT NOT NULL CHECK (length(chars) BETWEEN 1 AND 100000),
  css TEXT NOT NULL CHECK (length(css) BETWEEN 1 AND 200000),
  built_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (site_id, family)
) STRICT;

-- 作り直しの lease（同時は1本）と、最後の失敗。同じ字の組で失敗したら、字が変わるまで作り直さない。
CREATE TABLE managed_font_subset_builds (
  site_id TEXT PRIMARY KEY REFERENCES managed_sites(site_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  failed_key TEXT CHECK (failed_key IS NULL OR (length(failed_key) = 64 AND failed_key NOT GLOB '*[^0-9a-f]*')),
  last_error TEXT CHECK (last_error IS NULL OR length(last_error) BETWEEN 1 AND 500),
  last_error_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
