/**
 * 公開ページの CMS の地図（#969）。presentation runtime が、地図の枠が画面に近づいたときだけ読み込む。
 * 印は公開物に書いた位置（丸めた値だけ）を使い、画像は公開設定の配信元（既定は地理院タイル）から読む。
 */
import * as L from "leaflet";
import leafletCss from "leaflet/dist/leaflet.css";
import { clusterCmsMapPoints, formatCmsMapArea, parseCmsMapArea, parseCmsMapPosition } from "../src/cms-map.js";

type Place = { readonly item: HTMLElement; readonly position: [number, number]; readonly label: string };

// 作り手の文字の見た目を地図の部品（Leaflet の既定の書体・色）で上書きしない。
const STYLES = leafletCss
  + ".nw-map{position:absolute;inset:0;z-index:0;isolation:isolate}"
  + ".leaflet-container.nw-map{font-family:inherit;font-size:inherit;line-height:inherit}"
  + ".nw-map .leaflet-control-attribution{font-size:10px;line-height:1.4}"
  + ".nw-map-popup .leaflet-popup-content{margin:10px;line-height:inherit;font-size:inherit}"
  + ".nw-map-cards a{color:inherit}.nw-map-cards p{margin:0}.nw-map-cards ul,.nw-map-cards ol{list-style:none;margin:0;padding:0}"
  + ".nw-map-cards>*+*{margin-top:12px}"
  + ".nw-map-cards>*,.nw-map-cards li{width:100%!important;max-width:100%!important;min-width:0!important;margin-left:0!important;margin-right:0!important}"
  + ".nw-map-pin,.nw-map-cluster{box-sizing:border-box;border:3px solid #fff;border-radius:50%;box-shadow:0 1px 4px rgb(0 0 0/.45);cursor:pointer}"
  + ".nw-map-pin{background:#2563eb}"
  + ".nw-map-cluster{display:flex;align-items:center;justify-content:center;border-width:2px;background:#1f2937;color:#fff;font:700 13px/1 system-ui,sans-serif}"
  + ".nw-map-pin:focus-visible,.nw-map-cluster:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}";

function words(english: boolean) {
  return english
    ? { map: "Map", zoomIn: "Zoom in", zoomOut: "Zoom out", close: "Close", twoFingers: "Use two fingers to move the map", count: (n: number) => `${n} places` }
    : { map: "地図", zoomIn: "拡大", zoomOut: "縮小", close: "閉じる", twoFingers: "2本指で地図を動かせます", count: (n: number) => `${n}件` };
}

export function mountCmsMap(frame: HTMLElement, root: ParentNode): () => void {
  const document = frame.ownerDocument, view = document.defaultView!;
  const text = words(document.documentElement.lang.toLowerCase().startsWith("en"));
  if (!document.head.querySelector("style[data-nw-map-style]")) {
    const style = document.createElement("style");
    style.setAttribute("data-nw-map-style", "");
    style.textContent = STYLES;
    document.head.append(style);
  }
  const scope = frame.dataset.nwCmsMap ?? "";
  // 詳細の地図は、枠が位置を持つ。一覧の地図は、一覧の項目が持つ。
  const detail = frame.dataset.nwCmsMapPosition !== undefined;
  const owned = (selector: string, key: "nwCmsMapItem" | "nwCmsMapArea") =>
    Array.from(root.querySelectorAll<HTMLElement>(selector)).filter((node) => node.dataset[key] === scope);
  const places: Place[] = (detail ? [frame] : owned("[data-nw-cms-map-item]", "nwCmsMapItem")).flatMap((item) => {
    const position = parseCmsMapPosition(item.dataset.nwCmsMapPosition);
    return position ? [{ item, position: [position[0], position[1]] as [number, number], label: item.dataset.nwCmsMapLabel || text.map }] : [];
  });
  if (!places.length) return () => {};
  const visible = () => places.filter(({ item }) => detail || !item.hidden);

  const previous = { position: frame.style.position, overflow: frame.style.overflow, minHeight: frame.style.minHeight };
  if (view.getComputedStyle(frame).position === "static") frame.style.position = "relative";
  frame.style.overflow = "hidden";
  // 作り手が高さを決めていない枠は、地図が見える高さにする。
  if (frame.getBoundingClientRect().height < 40) frame.style.minHeight = "360px";
  const canvas = document.createElement("div");
  canvas.className = "nw-map";
  canvas.setAttribute("role", "region");
  canvas.setAttribute("aria-label", text.map);
  frame.append(canvas);

  // 指で触る画面では、1本指はページの送りに使い、地図は2本指で動かす。
  const touch = view.matchMedia?.("(pointer: coarse)").matches ?? false;
  const map = L.map(canvas, { zoomControl: false, scrollWheelZoom: false, dragging: !touch, minZoom: 2, maxZoom: 18 });
  L.control.zoom({ zoomInTitle: text.zoomIn, zoomOutTitle: text.zoomOut }).addTo(map);
  // カードのリンクにフォーカスがあるときも Escape で閉じる（Leaflet は地図の枠にフォーカスがあるときだけ）。
  canvas.addEventListener("keydown", (event) => { if (event.key === "Escape") map.closePopup(); });
  map.attributionControl.setPrefix(touch ? text.twoFingers : false);
  const html = (value: string, href?: string) => {
    const node = document.createElement(href ? "a" : "span");
    node.textContent = value;
    if (href) { node.setAttribute("href", href); node.setAttribute("target", "_blank"); node.setAttribute("rel", "noopener"); }
    return node.outerHTML;
  };
  const { nwCmsMapTiles: tiles = "", nwCmsMapAttribution: attribution = "", nwCmsMapAttributionUrl: attributionUrl,
    nwCmsMapLowAttribution: lowAttribution } = frame.dataset;
  L.tileLayer(tiles, { maxZoom: 18, attribution: html(attribution, attributionUrl) }).addTo(map);
  // 既定の地理院タイルは、広い範囲を表示している間だけ、海岸線のもとになったデータの表記を足す。
  const low = lowAttribution ? html(lowAttribution) : "";
  let lowShown = false;
  const attributeZoom = () => {
    const needed = !!low && map.getZoom() <= 8;
    if (needed === lowShown) return;
    lowShown = needed;
    if (needed) map.attributionControl.addAttribution(low); else map.attributionControl.removeAttribution(low);
  };
  const markers = L.layerGroup().addTo(map);

  function card(item: HTMLElement): HTMLElement {
    const copy = item.cloneNode(true) as HTMLElement;
    for (const node of [copy, ...Array.from(copy.querySelectorAll<HTMLElement>("*"))]) {
      for (const name of node.getAttributeNames()) if (name === "id" || name === "data-nw-lazy-bg" || name.startsWith("data-nw-cms-")) node.removeAttribute(name);
    }
    copy.hidden = false;
    if (copy.tagName !== "LI") return copy;
    const list = document.createElement("ul");
    list.append(copy);
    return list;
  }
  function open(position: L.LatLngExpression, members: readonly Place[], keyboard: boolean, marker: HTMLElement | undefined) {
    const content = document.createElement("div");
    content.className = "nw-map-cards";
    content.append(...members.map(({ item }) => card(item)));
    const popup = L.popup({ className: "nw-map-popup", maxWidth: 260, minWidth: 220, maxHeight: Math.max(160, canvas.clientHeight - 80), autoPanPadding: [16, 16] })
      .setLatLng(position).setContent(content).openOn(map);
    const element = popup.getElement();
    element?.querySelector(".leaflet-popup-close-button")?.setAttribute("aria-label", text.close);
    if (!keyboard) return;
    (content.querySelector<HTMLElement>("a[href],button") ?? element?.querySelector<HTMLElement>(".leaflet-popup-close-button"))?.focus({ preventScroll: true });
    // 閉じたら、開いた印に戻す。
    map.once("popupclose", () => { if (marker?.isConnected) marker.focus({ preventScroll: true }); });
  }
  /** 印を押せるようにする。Enter と空白キーでも同じ。 */
  function activate(marker: L.Marker, label: string, run: (keyboard: boolean) => void) {
    marker.on("add", () => {
      const element = marker.getElement()!;
      element.setAttribute("role", "button");
      element.setAttribute("aria-label", label);
      element.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        run(true);
      });
    });
    marker.on("click", () => run(false));
    markers.addLayer(marker);
  }
  function draw() {
    markers.clearLayers();
    const shown = visible();
    if (detail) {
      for (const { position, label } of shown) {
        const marker = L.marker(position, { icon: L.divIcon({ className: "nw-map-pin", iconSize: [26, 26] }), interactive: false, keyboard: false });
        marker.on("add", () => { marker.getElement()!.setAttribute("role", "img"); marker.getElement()!.setAttribute("aria-label", label); });
        markers.addLayer(marker);
      }
      return;
    }
    const zoom = map.getZoom();
    for (const indexes of clusterCmsMapPoints(shown.map(({ position }) => map.project(position, zoom)), 40)) {
      const members = indexes.map((index) => shown[index]!);
      if (members.length === 1) {
        const [{ item, position, label }] = members as [Place];
        const marker = L.marker(position, { icon: L.divIcon({ className: "nw-map-pin", iconSize: [26, 26] }), title: label });
        activate(marker, label, (keyboard) => open(position, [{ item, position, label }], keyboard, marker.getElement()));
        continue;
      }
      const bounds = L.latLngBounds(members.map(({ position }) => position));
      const center = bounds.getCenter(), label = text.count(members.length);
      const marker = L.marker(center, { icon: L.divIcon({ className: "nw-map-cluster", html: String(members.length), iconSize: [34, 34] }), title: label });
      activate(marker, label, (keyboard) => {
        const target = Math.min(map.getBoundsZoom(bounds, false, L.point(60, 60)), 18);
        // 拡大しても分かれない（同じ位置に丸めた項目など）まとまりは、カードを並べて出す。
        if (bounds.getNorthEast().equals(bounds.getSouthWest()) || target <= map.getZoom()) { open(center, members, keyboard, marker.getElement()); return; }
        map.setView(center, target);
        if (keyboard) canvas.focus({ preventScroll: true });
      });
    }
  }
  function fit(targets: readonly Place[]) {
    if (targets.length === 1) map.setView(targets[0]!.position, detail ? 15 : 14, { animate: false });
    else map.fitBounds(L.latLngBounds(targets.map(({ position }) => position)), { padding: [32, 32], maxZoom: 15, animate: false });
  }
  const area = parseCmsMapArea(frame.dataset.nwCmsMapView);
  if (area) map.fitBounds([[area[0], area[1]], [area[2], area[3]]], { animate: false });
  else fit(visible().length ? visible() : places);
  draw();
  attributeZoom();
  map.on("zoomend", () => { draw(); attributeZoom(); });

  const update = () => {
    map.closePopup();
    const shown = visible(), area = parseCmsMapArea(frame.dataset.nwCmsMapView);
    if (!area) { if (shown.length) fit(shown); }
    else {
      // 範囲で絞っている間は、読み手が選んだ表示のまま。「戻る」などで範囲が表示の外に出たときだけ合わせる。
      const bounds = L.latLngBounds([area[0], area[1]], [area[2], area[3]]);
      if (!map.getBounds().pad(0.01).contains(bounds)) map.fitBounds(bounds, { animate: false });
    }
    draw();
  };
  frame.addEventListener("nw-cms-list-change", update);
  const applyArea = () => {
    const bounds = map.wrapLatLngBounds(map.getBounds());
    frame.dispatchEvent(new view.CustomEvent("nw-cms-area", { detail: formatCmsMapArea([bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()]) }));
  };
  const buttons = owned("[data-nw-cms-map-area]", "nwCmsMapArea");
  for (const button of buttons) { button.hidden = false; button.addEventListener("click", applyArea); }
  const resize = "ResizeObserver" in view ? new view.ResizeObserver(() => map.invalidateSize()) : undefined;
  resize?.observe(canvas);

  return () => {
    resize?.disconnect();
    frame.removeEventListener("nw-cms-list-change", update);
    for (const button of buttons) { button.removeEventListener("click", applyArea); button.hidden = true; }
    map.remove();
    canvas.remove();
    Object.assign(frame.style, previous);
  };
}
