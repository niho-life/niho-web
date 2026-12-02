-- Studio 内サイトの画像の名前と既定の代替テキストを変えられるようにする（#708 の 9）。
-- metadata_revision は名前・代替テキストを変えるたびに 1 進め、素材の版（content_sha256.revision）の照合に使う。
ALTER TABLE managed_site_assets ADD COLUMN alt_text TEXT NOT NULL DEFAULT '' CHECK (length(alt_text) <= 1000);
ALTER TABLE managed_site_assets ADD COLUMN metadata_revision INTEGER NOT NULL DEFAULT 0 CHECK (metadata_revision >= 0);
