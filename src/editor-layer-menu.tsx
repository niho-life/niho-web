import { useEffect, useRef, type KeyboardEvent } from "react";
import { editorShortcuts, type ShortcutAction, type ShortcutCommand } from "./editor-shortcuts.js";

/** レイヤーの右クリックメニューの項目。STUDIO のレイヤーと同じく、よく使う操作だけを並べる。 */
const LAYER_MENU: readonly { readonly action: ShortcutAction; readonly label: string; readonly danger?: boolean; readonly group: number }[] = [
  { action: "duplicate", label: "複製", group: 0 },
  { action: "remove", label: "削除", danger: true, group: 0 },
  { action: "moveUp", label: "上へ移動", group: 1 },
  { action: "moveDown", label: "下へ移動", group: 1 },
  { action: "wrap", label: "ボックスで囲む", group: 2 },
  { action: "unwrap", label: "囲みを解除", group: 2 },
  { action: "itemListEnable", label: "リスト化", group: 3 },
  { action: "itemListDisable", label: "リストを解除", group: 3 },
  { action: "copy", label: "コピー", group: 4 },
  { action: "cut", label: "カット", group: 4 },
  { action: "paste", label: "貼り付け", group: 4 },
  { action: "pasteInside", label: "内側に貼り付け", group: 4 }
];
const keyLabels = new Map(editorShortcuts.map(({ action, keyLabel }) => [action, keyLabel.split(" / ")[0]!.replace("（キャンバス）", "")]));

/**
 * レイヤーの行を右クリック（または Shift+F10・メニューキー）したときのメニュー。
 * 操作はショートカット・⌘K と同じ命令を使い、使えない操作は理由を title に出して押せなくする。
 */
export function LayerContextMenu({ at, commands, listAction, close, notify }: {
  at: { readonly x: number; readonly y: number; readonly returnTo: HTMLElement | null };
  commands: Readonly<Record<ShortcutAction, ShortcutCommand>>;
  listAction: "itemListEnable" | "itemListDisable" | undefined;
  close: () => void;
  notify: (message: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null), closer = useRef(close);
  closer.current = close;
  useEffect(() => {
    list.current?.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus();
    const owner = list.current?.ownerDocument;
    const outside = (event: Event) => { if (!list.current?.contains(event.target as Node | null)) closer.current(); };
    owner?.addEventListener("mousedown", outside);
    owner?.defaultView?.addEventListener("blur", closer.current);
    return () => { owner?.removeEventListener("mousedown", outside); owner?.defaultView?.removeEventListener("blur", closer.current); };
  }, []);
  const finish = () => { close(); at.returnTo?.focus(); };
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)")), index = items.indexOf(event.target as HTMLButtonElement);
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(); }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus(); }
    else if (event.key === "Tab") close();
  }
  // 初めて開くときから画面の中に収める（メニューの寸法はおよその最大値）。
  const view = at.returnTo?.ownerDocument.defaultView ?? (typeof window === "undefined" ? undefined : window);
  const left = Math.max(4, Math.min(at.x, (view?.innerWidth ?? Infinity) - 220)), top = Math.max(4, Math.min(at.y, (view?.innerHeight ?? Infinity) - 380));
  const menu = LAYER_MENU.filter(({ action }) => (action !== "itemListEnable" && action !== "itemListDisable") || action === listAction);
  return <div ref={list} className="e-menu e-context-menu" role="menu" aria-label="レイヤーの操作" style={{ left, top }} onKeyDown={keys}
    onContextMenu={(event) => event.preventDefault()}>
    {menu.map(({ action, label, danger, group }, index) => {
      const command = commands[action];
      return <button key={action} type="button" role="menuitem" className={`${danger ? "e-danger" : ""}${index > 0 && menu[index - 1]!.group !== group ? " e-menu-group" : ""}`.trim() || undefined}
        disabled={!!command.unavailable} title={command.unavailable} onClick={() => {
          finish();
          const result = command.run();
          if (typeof result === "string") notify(result);
        }}><span>{label}</span><small>{keyLabels.get(action)}</small></button>;
    })}
  </div>;
}
