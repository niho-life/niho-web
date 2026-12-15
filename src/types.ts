/** JSON の契約。実行可能コード、HTML、任意 CSS は保存しない。 */
export type TokenKind = "color" | "length" | "fontFamily" | "number";
export type DesignToken = { type: TokenKind; value: string | number; /** 編集画面の表示名（任意）。 */ label?: string };
export type TokenReference = { token: string };
export type StyleValue = string | number | TokenReference;
export type StyleProperty =
  | "color" | "backgroundColor" | "borderColor"
  | "fontFamily" | "fontSize" | "fontWeight" | "lineHeight" | "letterSpacing" | "wordSpacing" | "fontVariantEastAsian" | "textAlign"
  | "width" | "height" | "minWidth" | "maxWidth" | "minHeight" | "maxHeight"
  | "margin" | "marginTop" | "marginRight" | "marginBottom" | "marginLeft"
  | "padding" | "paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft"
  | "display" | "flexDirection" | "flexWrap" | "justifyContent" | "alignItems" | "alignSelf"
  | "alignContent"
  | "flexGrow" | "flexShrink" | "flexBasis" | "gap" | "rowGap" | "columnGap"
  | "gridTemplateColumns" | "gridTemplateRows" | "gridColumn" | "gridRow"
  | "position" | "top" | "right" | "bottom" | "left" | "zIndex"
  | "borderWidth" | "borderTopWidth" | "borderRightWidth" | "borderBottomWidth" | "borderLeftWidth"
  | "borderStyle" | "borderTopStyle" | "borderRightStyle" | "borderBottomStyle" | "borderLeftStyle"
  | "borderTopColor" | "borderRightColor" | "borderBottomColor" | "borderLeftColor"
  | "borderRadius" | "overflow" | "objectFit" | "objectPosition" | "aspectRatio" | "clipShape" | "opacity" | "overflowWrap" | "wordBreak"
  | "listStyleType" | "listStylePosition" | "verticalAlign"
  | "backgroundSize" | "backgroundPosition" | "backgroundRepeat" | "backgroundFilter"
  | "fontStyle" | "textDecorationLine" | "writingMode" | "boxShadow" | "textShadow" | "outlineOffset"
  | "translate" | "rotate" | "scale" | "skew" | "transformOrigin"
  | "transitionDuration" | "transitionDelay" | "transitionTimingFunction"
  | "overflowX" | "scrollSnapType" | "scrollSnapAlign";
/** 素材ライブラリの参照。URL はホストが描画時に解決し、文書には保存しない。 */
export type AssetReference = { provider: string; id: string };
export type BackgroundImageValue = { asset: AssetReference };
export type StyleDeclarations = Partial<Record<StyleProperty, StyleValue>> & { backgroundImage?: BackgroundImageValue | "none" };
/** 文字スタイルで共通化できる見た目。色はカラーの token で共通化する。 */
export type TextStyleProperty = "fontFamily" | "fontSize" | "fontWeight" | "lineHeight" | "letterSpacing" | "wordSpacing" | "fontVariantEastAsian" | "fontStyle" | "textDecorationLine";
export type TextStyleDeclarations = Partial<Record<TextStyleProperty, StyleValue>>;
export type TextStyle = {
  label?: string;
  base: TextStyleDeclarations;
  responsive?: { minWidth: number; declarations: TextStyleDeclarations }[];
};
/** 状態スタイルで変えられる見た目。レイアウトを動かさないものだけ。 */
export type StateProperty = "color" | "backgroundColor" | "borderColor" | "opacity" | "textDecorationLine" | "translate" | "rotate" | "scale" | "skew";
export type StateName = "hover" | "focus" | "active";
export type StateDeclarations = Partial<Record<StateProperty, StyleValue>>;
export type MotionEasing = "ease" | "ease-in" | "ease-out" | "ease-in-out" | "linear";
export type AppearEffect = "fade" | "fade-up" | "fade-down" | "fade-left" | "fade-right" | "zoom";
/** 登場の演出。動きを減らす設定の利用者と未対応ブラウザでは動かさず、内容はそのまま見える。 */
export type Appear = {
  effect: AppearEffect;
  /** load: ページを開いたとき。view: 画面に入ったとき（スクロール量に合わせて動く）。 */
  trigger: "load" | "view";
  /** ms。100〜3000。view では使わない。 */
  duration: number;
  /** ms。0〜3000。view では使わない。 */
  delay: number;
  easing?: MotionEasing;
};
/** この幅の範囲で非表示。minWidth は 0 または 320〜3840、maxWidth は範囲の最後の幅（含む）。 */
export type HiddenRange = { minWidth: number; maxWidth?: number };
/**
 * CMS の本文を入れる要素（div・section・article）の中で、見た目を変えられる要素の種類。
 * p・h2〜h4・ul・ol・blockquote・figure・nav（目次）は直下、li は直下のリストの項目、a・strong・img・figcaption は中のすべて。
 */
export type RichTextStylePart = "p" | "h2" | "h3" | "h4" | "ul" | "ol" | "li" | "a" | "strong" | "blockquote" | "figure" | "figcaption" | "img" | "nav";
export type NodeStyle = {
  /** 文書の textStyles のキー。ノード個別の指定が優先する。 */
  textStyle?: string;
  base?: StyleDeclarations;
  /** mobile first。minWidth は昇順・重複不可。 */
  responsive?: { minWidth: number; declarations: StyleDeclarations }[];
  /** hover は (hover:hover) の中、focus は :focus-visible、active は :active。 */
  states?: Partial<Record<StateName, StateDeclarations>>;
  appear?: Appear;
  /** 昇順・重なりなし・最大 12。 */
  hidden?: HiddenRange[];
  /** CMS の本文を入れる要素だけ。本文の要素の種類ごとの見た目（base / responsive）。本文の要素自身の指定のほうが優先する。 */
  richText?: Partial<Record<RichTextStylePart, NodeStyle>>;
};
export type ElementTag =
  | "div" | "section" | "article" | "header" | "footer" | "main" | "nav" | "aside"
  | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "p" | "span"
  | "a" | "img" | "picture" | "source" | "video" | "ul" | "ol" | "li"
  | "dl" | "dt" | "dd" | "strong" | "em" | "b" | "i" | "small"
  | "blockquote" | "figure" | "figcaption" | "br" | "hr" | "time"
  | "details" | "summary"
  | "form" | "label" | "input" | "textarea" | "select" | "option" | "button" | "fieldset" | "legend"
  | "table" | "caption" | "colgroup" | "col" | "thead" | "tbody" | "tfoot" | "tr" | "th" | "td"
  | "svg" | "g" | "path" | "circle" | "ellipse" | "line" | "polyline" | "polygon" | "rect";
export type ElementAttributes = Record<string, string | number | boolean>;
/** @internal Server-generated image hints for immutable public HTML, keyed by node ID. */
export type PublicImageRenderHints = {
  srcSet?: string;
  /** 表示幅の見込み。遅延読み込みの画像は "auto, …"（ブラウザが実際の表示幅で選ぶ）。 */
  sizes?: string;
  /** 背景画像を、画面に近づくまで読まない（公開の head の script が外す data-nw-lazy-bg を付ける）。 */
  lazyBackground?: true;
  fetchPriority?: "high";
  loading?: "lazy";
  decoding?: "async";
};
/** 任意の SVG/HTML ではなく、trusted code の閉じたカタログだけを参照する。 */
export type IconName = "arrow-right" | "arrow-left" | "check" | "close" | "plus" | "minus" | "star" | "heart" | "location" | "info";
/** 標準埋め込みは trusted renderer が知る静的 provider だけ。blank / url も iframe 権限は保存しない。 */
export type EmbedProvider = "map" | "youtube" | "vimeo" | "lottie" | "facebook" | "x" | "instagram" | "blank" | "url";
export type EmbedDescriptor = {
  provider: EmbedProvider;
  /** iframe のアクセシブルな名前。 */
  title: string;
  /** provider ごとの canonical URL。blank だけはホスト登録済みの短い key。url は検証済み公開HTTPS URL。未設定なら公開 renderer は何も読み込まない。 */
  source?: string;
};
/** 実行コードやID参照を持たず、検証済みの固定部分木だけへ結び付く標準操作。 */
export type ElementInteraction =
  | { type: "video-toggle" }
  /** flexDirection が進行軸と向きを決める、trusted runtime の無限マーキー。 */
  | { type: "loop-box"; /** px/秒。0 は停止。 */ speed: number; pauseOnHover: boolean }
  | { type: "carousel"; binding: CarouselBinding };
export type TextNode = { type: "text"; text: string };
export type ItemListFieldKind = "text" | "image" | "link" | "backgroundImage" | "backgroundColor" | "color";
export type ItemListImageValue = { asset: AssetReference; alt: string } | { src: string; alt: string };
/** picture/source の候補画像。代替テキストは末尾の img が所有する。 */
export type ItemListSourceValue = { asset: AssetReference } | { src: string };
export type ItemListBackgroundImageValue = BackgroundImageValue | "none";
export type ItemListColorValue = string | TokenReference;
export type ItemListValue = string | ItemListImageValue | ItemListSourceValue | ItemListBackgroundImageValue | ItemListColorValue | null;
export type ItemListField = {
  id: string; label: string; kind: ItemListFieldKind;
  /** Canonical template element ID. */ binding?: string;
  /** Remove an optional paragraph or link when its text cell is empty. */ omitWhenEmpty?: true;
};
export type ItemListRow = { id: string; values: Record<string, ItemListValue> };
/** Page-local ordered data projected through the list's single canonical li template. */
export type ItemList = { fields: ItemListField[]; rows: ItemListRow[] };
export type ElementNode = {
  type: "element";
  id: string;
  /** 編集用の名前。公開時のマークアップと見た目には使わない。 */
  name?: string;
  tag: ElementTag;
  /** form だけが持てる、送信成功後の候補ページ ID。URL や送信処理はホストが所有する。 */
  formCompletionPageId?: string;
  /** img / video と picture 直下の source が持てる。source の場合 attrs.srcSet は持たない。 */
  asset?: AssetReference;
  /** span だけが持てる組み込みアイコン名。glyph や markup は trusted code から描画する。 */
  icon?: IconName;
  /** div だけが持てる、閉じた標準埋め込み descriptor。 */
  embed?: EmbedDescriptor;
  /** div だけが持てる、trusted runtime 用の閉じた標準操作 descriptor。 */
  interaction?: ElementInteraction;
  /** ul/ol only. Its single li child remains the ordinary editable canonical template. */
  itemList?: ItemList;
  attrs?: ElementAttributes;
  style?: NodeStyle;
  children: PageNode[];
};
export type PublicPropValue = string | number | boolean;
export type ComponentNode = {
  type: "component";
  id: string;
  /** 編集用の名前。公開時のマークアップと見た目には使わない。 */
  name?: string;
  block: string;
  props: Record<string, PublicPropValue>;
  style?: NodeStyle;
  /** registry が宣言した表示領域ごとの見た目。ブロックが描画する同じ領域（繰り返すカード等）すべてに適用する。 */
  slots?: Record<string, NodeStyle>;
};
/** 共通部品の参照。公開前に resolvePageDocument で element へ展開する。 */
export type InstanceNode = {
  type: "instance";
  id: string;
  /** 編集用の名前。公開時のマークアップと見た目には使わない。 */
  name?: string;
  component: string;
  /** 部品が公開した props の値。公開をやめた名前の値も保持する。 */
  props?: Record<string, string>;
  /** 部品の root だけに重ねる見た目。 */
  style?: NodeStyle;
};
export type PageNode = TextNode | ElementNode | ComponentNode | InstanceNode;
/** URL か素材参照のどちらか一方。素材の URL はホストが描画時に解決し、文書には保存しない。 */
export type PageImage = { src: string; alt: string } | { asset: AssetReference; alt: string };
/** 公開メタ情報。値が無い項目は保存しない。 */
export type PageMeta = {
  description?: string;
  ogImage?: PageImage;
  favicon?: string;
  noindex?: boolean;
  /** Studio-native publication skips the shared SiteStyles.frame for this page. */
  withoutSiteFrame?: boolean;
  /** 旧設定（サブの言語を確認してから公開する）。確認の工程は廃止（2026-11-12）。画面には出さず、読み込んだ値（false を含む）を保持だけする。 */
  targetReviewBeforePublish?: boolean;
  /** ホストが許可した構造化データの ID。JSON-LD はホストが生成する。 */
  structuredData?: string[];
};
export type PageDocument = {
  schemaVersion: 1;
  siteId: string;
  pageId: string;
  locale: string;
  revision: number;
  title: string;
  meta?: PageMeta;
  tokens: Record<string, DesignToken>;
  textStyles?: Record<string, TextStyle>;
  body: PageNode[];
};

/** 公開サイトが所有する、安全な構造化 font-face。CSS 文字列は受け付けない。 */
export type SiteFontFace = {
  family: string;
  sources: { url: string; format: "woff2" | "woff" }[];
  style?: "normal" | "italic";
  weight?: number | string;
  display?: "auto" | "block" | "swap" | "fallback" | "optional";
  unicodeRange?: string;
  /**
   * サイト共通の fonts だけが持てる。公開の後ろで、元の書体（sfnt の HTTPS URL と sha256）からサイトで使う字だけの
   * WOFF2 を作り、この面の descriptor で同じ family の他の面の後ろに足す。持つ面は sources を空、unicodeRange を省く。
   */
  subsetFrom?: { url: string; sha256: string };
};
/** JSONからは操作コードを受け取らず、既知のDOM bindingだけを許すnative overlay。 */
export type SitePresentationOverlay = {
  id: string;
  label: string;
  document: PageDocument;
  triggerIds: string[];
  closeIds: string[];
};
/** 表示文書内の空divを、検証済みHTTPS read-only iframeとして描画する。 */
export type SitePresentationExternalFrame = {
  nodeId: string;
  src: string;
  title: string;
  loading?: "lazy" | "eager";
  referrerPolicy?: "no-referrer" | "no-referrer-when-downgrade" | "strict-origin-when-cross-origin";
  allowFullScreen?: boolean;
  /** opaque sandbox内の既知embedが、親へ数値heightだけを通知するための論理ID。 */
  frameKey?: string;
  /** frameKeyを持つframeの自動高さ上限。 */
  autoHeightMax?: number;
};
/** 表示文書内の既知ノードだけへ属性を付ける、実行コードを含まないcarousel binding。 */
export type CarouselBinding = {
  slideIds: string[];
  previousIds?: string[];
  nextIds?: string[];
  playPauseIds?: string[];
  autoplayMs?: number;
  /** 重なるslide間のクロスフェード。未指定・0・reduced-motionでは即時切替。 */
  fadeMs?: number;
  initiallyPlaying?: boolean;
  loop?: boolean;
  swipe?: boolean;
};
export type SitePresentationCarousel = CarouselBinding & { rootId: string };
/** 登録済みblockと正規化済みpropsへ完全一致する、host所有の読み取り専用表示。 */
export type SitePresentationHostView = {
  id: string;
  block: string;
  props: Record<string, PublicPropValue>;
  document: PageDocument;
  slotBindings?: Record<string, string[]>;
  externalFrames?: SitePresentationExternalFrame[];
  carousel?: SitePresentationCarousel;
};
/**
 * ページ本文とは独立した、版固定のサイト表示コンテキスト。
 * header/footer はそれぞれ独立して編集・保存する canonical PageDocument であり、本文へ複製しない。
 */
/** ホストが解決した表示専用の内部URL対応。原稿の値やidentityを変更しない。 */
export type SitePresentationLinks = { origin: string; sourcePath: string; paths: Record<string, string> };
export type SitePresentation = {
  schemaVersion: 1;
  siteId: string;
  locale: string;
  version: string;
  reset: "neutral-v1";
  tokens: Record<string, DesignToken>;
  layout?: NodeStyle;
  fonts: SiteFontFace[];
  shared: { header: PageDocument; footer: PageDocument };
  /** Explicitly marks empty shared PageDocument snapshots whose bodies are resolved from versioned input documents. */
  compactSharedReferences?: ("header" | "footer")[];
  overlays?: SitePresentationOverlay[];
  hostViews?: SitePresentationHostView[];
  links?: SitePresentationLinks;
};

export type ComponentKind = "header" | "footer" | "navigation" | "section" | "part";
export type ComponentPropField = "text" | "href" | "src" | "alt";
export type ComponentPropDefinition = { label: string; node: string; field: ComponentPropField };
export type ComponentDefinition = {
  id: string;
  name: string;
  kind: ComponentKind;
  /** 定義を変更するたびに増える。 */
  version: number;
  root: ElementNode;
  props?: Record<string, ComponentPropDefinition>;
};
/** サイトごとに1つ。部品の内側は文書と同じノード規則で検証する。 */
export type ComponentLibrary = {
  schemaVersion: 1;
  siteId: string;
  revision: number;
  tokens: Record<string, DesignToken>;
  components: ComponentDefinition[];
};

export type PropRule =
  | { type: "string"; required?: boolean; maxLength?: number }
  | { type: "url"; required?: boolean }
  | { type: "number"; required?: boolean; min?: number; max?: number }
  | { type: "boolean"; required?: boolean }
  | { type: "enum"; required?: boolean; values: readonly string[] };
/** ブロックの内側で、スタッフが見た目を整えられる領域。値はホストの props・データが正本のまま。 */
export type BlockSlot = {
  /** スタッフに見せる領域名（例: カードの見出し、予約ボタン）。 */
  label: string;
  /** この領域で変更できる見た目。省略・空なら見た目も変更できない。 */
  style?: readonly StyleProperty[];
  /** この領域の文字を変える表示用の string prop。 */
  text?: string;
  /** 値がホストのデータ（価格・在庫・予約可否・送信先など）から来る場合の理由と正本。 */
  data?: { reason: string; source: string };
};
export type BlockContract = { props: Readonly<Record<string, PropRule>>; slots?: Readonly<Record<string, BlockSlot>> };
export type BlockContracts = Readonly<Record<string, BlockContract>>;
