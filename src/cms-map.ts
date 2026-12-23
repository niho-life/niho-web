/**
 * CMS の一覧・詳細の項目を地図に並べる設定と、公開ページの印（data-nw-cms-map-*）の値。
 * 地図のプログラム（Leaflet など）は host が持ち、公開 runtime は枠が画面に近づいたときだけ読み込む。
 */
import { cmsId } from "./cms-v2-schema.js";
import { identifier, keys, record } from "./validation-utils.js";

/** 枠の要素は、繰り返しの外にある子の無い div か section。`fieldId` は位置の型の項目。 */
export type CmsPageMap = { readonly frameNodeId: string; readonly fieldId: string };
/** `areaButtonNodeId` のボタンは、読み手が地図の表示範囲で一覧を絞る（検索か絞り込みのある一覧だけ）。 */
export type CmsPageListMap = CmsPageMap & { readonly areaButtonNodeId?: string };
/** 地図の表示範囲。南・西・北・東の順。 */
export type CmsMapArea = readonly [number, number, number, number];

export function parseCmsPageMap(input: unknown, path: string, list: boolean): CmsPageListMap {
  const source = record(input, path);
  keys(source, list ? ["frameNodeId", "fieldId", "areaButtonNodeId"] : ["frameNodeId", "fieldId"], path);
  return { frameNodeId: identifier(source.frameNodeId, path + ".frameNodeId"), fieldId: cmsId(source.fieldId, path + ".fieldId"),
    ...(source.areaButtonNodeId === undefined ? {} : { areaButtonNodeId: identifier(source.areaButtonNodeId, path + ".areaButtonNodeId") }) };
}

export const cmsMapNodeIds = (map: CmsPageListMap): string[] => [map.frameNodeId, ...(map.areaButtonNodeId ? [map.areaButtonNodeId] : [])];

const coordinate = (value: unknown, limit: number): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;

/** 公開する版の位置（丸め済み。出さない位置は null）を `緯度,経度` にする。位置が無ければ undefined。 */
export function cmsMapPosition(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { lat, lng } = value as { lat?: unknown; lng?: unknown };
  return coordinate(lat, 90) && coordinate(lng, 180) ? `${lat},${lng}` : undefined;
}

export function parseCmsMapPosition(text: string | undefined): readonly [number, number] | undefined {
  const [lat, lng, ...rest] = (text ?? "").split(",").map((part) => part.trim() ? Number(part) : NaN);
  return !rest.length && coordinate(lat, 90) && coordinate(lng, 180) ? [lat, lng] : undefined;
}

/** URL の `bbox`（南,西,北,東）。読めなければ undefined。経度は地図を回して ±180 を超えることがある。 */
export function parseCmsMapArea(text: string | undefined): CmsMapArea | undefined {
  const parts = (text ?? "").split(",").map((part) => part.trim() ? Number(part) : NaN);
  const [south, west, north, east] = parts;
  return parts.length === 4 && coordinate(south, 90) && coordinate(north, 90) && south <= north && coordinate(west, 540) && coordinate(east, 540) && west <= east
    ? [south, west, north, east] : undefined;
}

export const formatCmsMapArea = (area: CmsMapArea): string => area.map((value) => Number(value.toFixed(5))).join(",");

export function isInCmsMapArea([lat, lng]: readonly [number, number], [south, west, north, east]: CmsMapArea): boolean {
  // 地図を回して表示した範囲は、経度が ±360 ずれる。
  return lat >= south && lat <= north && [lng - 360, lng, lng + 360].some((value) => value >= west && value <= east);
}

/** 画面の座標（px）で近い点をまとめる。各まとまりは点の番号の配列で、最初の点が中心。 */
export function clusterCmsMapPoints(points: readonly { readonly x: number; readonly y: number }[], radius: number): number[][] {
  const clusters: number[][] = [];
  points.forEach((point, index) => {
    const near = clusters.find((cluster) => Math.hypot(points[cluster[0]!]!.x - point.x, points[cluster[0]!]!.y - point.y) < radius);
    if (near) near.push(index); else clusters.push([index]);
  });
  return clusters;
}
