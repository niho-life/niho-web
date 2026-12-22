import { lazy, type ComponentType, type LazyExoticComponent } from "react";

const RELOADED_AT_KEY = "niho-studio-screen-retry";
const RETRY_WINDOW_MS = 60_000;

/** 直近1分に読み直していなければ記録して true。記録できない環境では、繰り返しを避けて読み直さない。 */
export function claimScreenReload(storage: () => Pick<Storage, "getItem" | "setItem">, now = Date.now()): boolean {
  try {
    const reloadedAt = Number(storage().getItem(RELOADED_AT_KEY));
    if (reloadedAt && now - reloadedAt < RETRY_WINDOW_MS) return false;
    storage().setItem(RELOADED_AT_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

/**
 * 画面のファイルを読み込めないとき（配備の後に開いたままのタブ、切り替わり中）は、ページを1回読み直す。
 * 読み直すまでは読込中の表示のまま待つ。画面を外さないので、未保存の確認（beforeunload）も働く。
 */
export function loadScreen<T>(load: () => Promise<T>, claim: () => boolean, reload: () => void): Promise<T> {
  return load().catch((error: unknown) => {
    if (!claim()) throw error;
    reload();
    return new Promise<never>(() => undefined);
  });
}

export function lazyScreen<T extends ComponentType<any>>(load: () => Promise<{ default: T }>): LazyExoticComponent<T> {
  return lazy(() => loadScreen(load, () => claimScreenReload(() => window.sessionStorage), () => window.location.reload()));
}
