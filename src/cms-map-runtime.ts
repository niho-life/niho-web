/**
 * 公開ページの CMS の地図。地図のプログラムは host が持ち、枠が画面に近づいたときだけ読み込む。
 * 地図の無いページと、読み手が地図まで進まないときは、読み込まない。
 */
export type CmsMapModule = { readonly mountCmsMap: (frame: HTMLElement, root: ParentNode) => () => void };
export type CmsMapLoader = (url: string) => Promise<CmsMapModule>;

export function initializeCmsMaps(scope: ParentNode, ownerDocument: Document, cleanups: Array<() => void>, load: CmsMapLoader): void {
  const view = ownerDocument.defaultView;
  // 位置のある項目が無い枠は、公開物で hidden のまま。
  const frames = Array.from(scope.querySelectorAll<HTMLElement>("[data-nw-cms-map][data-nw-cms-map-script]")).filter((frame) => !frame.hidden);
  if (!frames.length) return;
  let disposed = false, observer: IntersectionObserver | undefined;
  const mounted: Array<() => void> = [];
  const mount = (frame: HTMLElement) => {
    load(frame.dataset.nwCmsMapScript!).then((module) => {
      if (!disposed) mounted.push(module.mountCmsMap(frame, scope));
    }).catch(() => { /* 地図を読み込めなくても、一覧はそのまま使える。 */ });
  };
  if (view && "IntersectionObserver" in view) {
    observer = new view.IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) { observer!.unobserve(entry.target); mount(entry.target as HTMLElement); }
    }, { rootMargin: "300px 0px" });
    for (const frame of frames) observer.observe(frame);
  } else for (const frame of frames) mount(frame);
  cleanups.push(() => {
    disposed = true;
    observer?.disconnect();
    for (const unmount of mounted.splice(0)) unmount();
  });
}
