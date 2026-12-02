/**
 * 公開ページに出る、描画部品の固定の文言。文書の locale が英語（`en`・`en-US` など）なら英語、それ以外は日本語。
 * CMS の一覧の「もっとみる」（cms-page-bindings）と同じ切り替え方。編集画面だけに出る案内は対象外。
 */
type SocialProvider = "facebook" | "x" | "instagram";

export type PublicRenderText = {
  readonly openOriginal: string;
  readonly openInNewTab: (label: string) => string;
  readonly playVideo: string;
  readonly pauseVideo: string;
  readonly play: string;
  readonly pause: string;
  readonly video: string;
  readonly frameBlocked: string;
  readonly close: (label: string) => string;
  readonly socialPending: (provider: SocialProvider) => string;
  readonly socialShow: (provider: SocialProvider) => string;
  readonly socialView: (provider: SocialProvider) => string;
  readonly xFallback: string;
};

const service = { facebook: "Facebook", x: "X", instagram: "Instagram" } as const;
const ja: PublicRenderText = {
  openOriginal: "元URLを新しいタブで開く",
  openInNewTab: (label) => `${label}を新しいタブで開く`,
  playVideo: "動画を再生",
  pauseVideo: "動画を一時停止",
  play: "再生",
  pause: "一時停止",
  video: "動画",
  frameBlocked: "外部コンテンツを表示できません",
  close: (label) => `${label}を閉じる`,
  socialPending: (provider) => `${service[provider]} の${provider === "x" ? "ポスト" : "投稿"}はまだ読み込まれていません。`,
  socialShow: (provider) => `${service[provider]} の${provider === "x" ? "ポスト" : "投稿"}を表示`,
  socialView: (provider) => `${service[provider]} で${provider === "x" ? "ポスト" : "投稿"}を見る`,
  xFallback: "表示されない場合は元投稿をXで開いてください。"
};
const en: PublicRenderText = {
  openOriginal: "Open the original page in a new tab",
  openInNewTab: (label) => `Open ${label} in a new tab`,
  playVideo: "Play video",
  pauseVideo: "Pause video",
  play: "Play",
  pause: "Pause",
  video: "Video",
  frameBlocked: "This external content cannot be shown",
  close: (label) => `Close ${label}`,
  socialPending: (provider) => `The ${service[provider]} post has not loaded yet.`,
  socialShow: (provider) => `Show the ${service[provider]} post`,
  socialView: (provider) => `View the post on ${service[provider]}`,
  xFallback: "If the post does not appear, open it on X."
};

export function publicRenderText(locale: string | null | undefined): PublicRenderText {
  return locale?.toLowerCase().startsWith("en") ? en : ja;
}
