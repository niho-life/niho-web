-- ページ名（一覧・文脈・公開の対象に出す短い名前）を、ページタイトル（公開 HTML の <title>）と別に持つ（#708 の 4）。
-- NULL はページタイトルを名前として出す（今までどおり）。
ALTER TABLE managed_pages ADD COLUMN name TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 120);
