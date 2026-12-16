ALTER TABLE sites ADD COLUMN identity_version TEXT NOT NULL DEFAULT 'identity-v1'
  CHECK (length(identity_version) BETWEEN 1 AND 200);
