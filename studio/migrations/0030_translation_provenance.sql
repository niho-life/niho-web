ALTER TABLE managed_pages ADD COLUMN source_page_id TEXT
  CHECK (source_page_id IS NULL OR length(source_page_id) BETWEEN 1 AND 128);
ALTER TABLE managed_page_versions ADD COLUMN source_revision INTEGER
  CHECK (source_revision IS NULL OR source_revision >= 1);

CREATE UNIQUE INDEX managed_pages_by_imported_source
  ON managed_pages(site_id, source_page_id, locale)
  WHERE source_page_id IS NOT NULL;

DROP TRIGGER managed_page_versions_are_immutable;
CREATE TRIGGER managed_page_versions_are_immutable
BEFORE UPDATE ON managed_page_versions
WHEN NOT (
  OLD.document_key IS NULL AND OLD.document_digest IS NULL AND OLD.link_index_json IS NULL
  AND NEW.document_key IS NOT NULL AND NEW.document_digest IS NOT NULL AND NEW.link_index_json IS NOT NULL
  AND NEW.document_json = '{}'
  AND NEW.site_id = OLD.site_id AND NEW.page_id = OLD.page_id AND NEW.locale = OLD.locale
  AND NEW.revision = OLD.revision AND NEW.kind = OLD.kind
  AND NEW.created_by_subject = OLD.created_by_subject AND NEW.created_at = OLD.created_at
  AND NEW.bindings_json IS OLD.bindings_json AND NEW.source_revision IS OLD.source_revision
  OR OLD.kind = 'initial' AND OLD.source_revision IS NULL AND NEW.source_revision IS NOT NULL
  AND NEW.site_id = OLD.site_id AND NEW.page_id = OLD.page_id AND NEW.locale = OLD.locale
  AND NEW.revision = OLD.revision AND NEW.document_json = OLD.document_json AND NEW.kind = OLD.kind
  AND NEW.created_by_subject = OLD.created_by_subject AND NEW.created_at = OLD.created_at
  AND NEW.bindings_json IS OLD.bindings_json AND NEW.document_key IS OLD.document_key
  AND NEW.document_digest IS OLD.document_digest AND NEW.link_index_json IS OLD.link_index_json
  AND EXISTS (
    SELECT 1 FROM managed_pages AS english
    JOIN managed_pages AS japanese ON japanese.site_id = english.site_id
      AND japanese.source_page_id = english.source_page_id
      AND lower(substr(japanese.locale, 1, 2)) = 'ja'
    JOIN managed_page_versions AS source ON source.site_id = japanese.site_id
      AND source.page_id = japanese.page_id AND source.locale = japanese.locale
      AND source.revision = NEW.source_revision
    WHERE english.site_id = OLD.site_id AND english.page_id = OLD.page_id
      AND english.locale = OLD.locale AND english.source_page_id IS NOT NULL
      AND lower(substr(english.locale, 1, 2)) = 'en'
  )
)
BEGIN
  SELECT RAISE(ABORT, 'managed page versions are immutable');
END;
