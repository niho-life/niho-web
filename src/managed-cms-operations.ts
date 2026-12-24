export const MANAGED_CMS_EXTRA_OPERATIONS = {
  "cms.items.create": "cms.edit", "cms.items.list": "cms.read", "cms.items.read": "cms.read",
  "cms.preview.prepare": "cms.read", "cms.preview.read": "cms.read",
  "cms.release.current": "cms.read", "cms.release.snapshot": "cms.read", "cms.items.public-urls": "cms.read",
  // 英語の自動翻訳（#909）。translate は要求の中で訳す（公開はしない。失敗した公開後の翻訳の再試行だけは公開まで）。
  "cms.localization.items.translate": "cms.edit", "cms.localization.jobs.read": "cms.read"
} as const;
