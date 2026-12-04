import type { BlockContract, BlockContracts } from "./types.js";

export const MANAGED_EMBED_REF = /^emb_[0-9a-f]{32}$/u;
export const MANAGED_EMBED_MIN_HEIGHT = 240;
export const MANAGED_EMBED_MAX_HEIGHT = 4000;
export const managedEmbedContract = {
  props: {
    refId: { type: "string", maxLength: 36 },
    background: { type: "enum", values: ["white", "transparent"], required: true },
    initialHeight: { type: "number", min: MANAGED_EMBED_MIN_HEIGHT, max: MANAGED_EMBED_MAX_HEIGHT, required: true },
    autoHeight: { type: "boolean" }
  },
  slots: { frame: { label: "埋め込み枠", style: ["width", "borderRadius"] } }
} satisfies BlockContract;
export const managedBlockContracts = { ManagedEmbed: managedEmbedContract } satisfies BlockContracts;

export const MANAGED_EMBED_LOOK_KEYS = ["bgColor", "textColor", "fontSize", "fontFamily"] as const;
export type ManagedEmbedLook = {
  readonly bgColor?: string;
  readonly textColor?: string;
  readonly fontSize?: "standard" | "large";
  readonly fontFamily?: "standard" | "gothic" | "mincho";
};

const MANAGED_EMBED_COLOR = /^[a-f0-9]{6}$/iu;

export function parseManagedEmbedLook(value: unknown): ManagedEmbedLook | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some((key) => !MANAGED_EMBED_LOOK_KEYS.includes(key as typeof MANAGED_EMBED_LOOK_KEYS[number]))) return null;
  if (source.bgColor !== undefined && (typeof source.bgColor !== "string" || !MANAGED_EMBED_COLOR.test(source.bgColor))) return null;
  if (source.textColor !== undefined && (typeof source.textColor !== "string" || !MANAGED_EMBED_COLOR.test(source.textColor))) return null;
  if (source.fontSize !== undefined && source.fontSize !== "standard" && source.fontSize !== "large") return null;
  if (source.fontFamily !== undefined && source.fontFamily !== "standard" && source.fontFamily !== "gothic" && source.fontFamily !== "mincho") return null;
  return {
    ...(typeof source.bgColor === "string" ? { bgColor: source.bgColor.toLowerCase() } : {}),
    ...(typeof source.textColor === "string" ? { textColor: source.textColor.toLowerCase() } : {}),
    ...(typeof source.fontSize === "string" ? { fontSize: source.fontSize as "standard" | "large" } : {}),
    ...(typeof source.fontFamily === "string" ? { fontFamily: source.fontFamily as "standard" | "gothic" | "mincho" } : {}),
  };
}
