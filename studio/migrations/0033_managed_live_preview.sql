CREATE TABLE managed_live_previews (
  site_id TEXT PRIMARY KEY NOT NULL
    REFERENCES managed_sites(site_id) ON UPDATE RESTRICT ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  issued_at TEXT,
  issued_by TEXT,
  CHECK ((enabled = 0 AND issued_at IS NULL AND issued_by IS NULL)
    OR (enabled = 1 AND issued_at IS NOT NULL AND issued_by IS NOT NULL))
) STRICT;

CREATE TABLE managed_live_preview_rate_limits (
  site_id TEXT NOT NULL REFERENCES managed_sites(site_id) ON UPDATE RESTRICT ON DELETE CASCADE,
  request_key TEXT NOT NULL CHECK (length(request_key) = 64),
  window_start INTEGER NOT NULL CHECK (window_start >= 0),
  request_count INTEGER NOT NULL CHECK (request_count > 0),
  PRIMARY KEY (site_id, request_key, window_start)
) STRICT;

CREATE INDEX managed_live_preview_rate_limits_expiry
  ON managed_live_preview_rate_limits(window_start);
