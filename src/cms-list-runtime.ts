import { formatCmsMapArea, isInCmsMapArea, parseCmsMapArea, parseCmsMapPosition, type CmsMapArea } from "./cms-map.js";

/**
 * 公開した CMS 一覧の検索・絞り込み・並べ替え。`cms-page-bindings` が足した data-nw-cms-* の印だけを読む。
 * 条件は URL の query に入れ、チェックや並べ替えは履歴を足すので「戻る」で前の条件に戻る。JavaScript が無ければ全件がそのまま読める。
 */
type Listen = (target: EventTarget, type: string, listener: EventListener) => void;
type ItemValues = { readonly v: readonly unknown[]; readonly s: readonly unknown[] };
type ListState = {
  /** この一覧が使う URL の条件名（f_*・min_*・max_*・sort・bbox）。検索語の `q` は全一覧で1つ（#810）。 */
  readonly bases: readonly string[];
  /** 同じ条件名を使う一覧がほかにあれば `<条件名>.<一覧>`。 */
  readonly name: (base: string) => string;
  readonly append: (query: URLSearchParams) => void;
  readonly restore: () => void;
};

const ITEM_LIMIT = 500;

export function initializeCmsLists(scope: ParentNode, ownerDocument: Document, listen: Listen, cleanups: Array<() => void>): void {
  const view = ownerDocument.defaultView;
  const all = <E extends HTMLElement = HTMLElement>(selector: string) => Array.from(scope.querySelectorAll<E>(selector));
  const lang = () => ownerDocument.documentElement.lang || undefined;
  const lower = (value: string) => value.normalize("NFKC").toLocaleLowerCase(lang());
  const currentUrl = () => { try { return new URL(ownerDocument.location.href); } catch { return undefined; } };
  const lists: ListState[] = [];
  const shared = new Set<string>();
  /** 操作した一覧の検索語と、全一覧の条件を URL に書く。同じ条件名の一覧があっても、互いの条件を消さない。 */
  const write = (mode: "push" | "replace", search: HTMLInputElement | undefined) => {
    const url = currentUrl();
    if (!url || !view) return;
    const before = url.href;
    if (search) url.searchParams.delete("q");
    if (search?.value) url.searchParams.set("q", search.value);
    for (const list of lists) for (const base of list.bases) { url.searchParams.delete(base); url.searchParams.delete(list.name(base)); }
    for (const list of lists) list.append(url.searchParams);
    if (url.href === before) return;
    try {
      if (mode === "push") view.history.pushState(null, "", url.href);
      else view.history.replaceState(view.history.state, "", url.href);
    } catch { /* 履歴が使えなくても、絞り込みは動く。 */ }
  };
  const keys = new Set(all("[data-nw-cms-search-status]").map((node) => node.dataset.nwCmsSearchStatus ?? ""));
  for (const key of keys) {
    const statuses = all("[data-nw-cms-search-status]").filter((node) => node.dataset.nwCmsSearchStatus === key);
    const emptyMessages = all("[data-nw-cms-search-empty]").filter((node) => node.dataset.nwCmsSearchEmpty === key);
    const input = all<HTMLInputElement>('input[type="search"][data-nw-cms-search-input]').find((node) => node.dataset.nwCmsSearchInput === key);
    const controls = all<HTMLInputElement>("input[data-nw-cms-filter]").filter((node) => node.dataset.nwCmsFilter === key);
    const clears = all("[data-nw-cms-filter-clear]").filter((node) => node.dataset.nwCmsFilterClear === key);
    // 地図の枠と「この範囲で絞る」。枠には、絞り込みの結果と範囲を知らせる。
    const frames = all("[data-nw-cms-map]").filter((node) => node.dataset.nwCmsMap === key);
    const areaButtons = all("[data-nw-cms-map-area]").filter((node) => node.dataset.nwCmsMapArea === key);
    let area: CmsMapArea | undefined;
    const items = all("[data-nw-cms-search-item],[data-nw-cms-filter-item]")
      .filter((node) => node.dataset.nwCmsSearchItem === key || node.dataset.nwCmsFilterItem === key);
    // 選択肢が1つも無い一覧（対象の項目が0件）は入力欄が無いが、件数と0件の説明は出す。
    if (!key || statuses.length !== 1 || emptyMessages.length !== 1 || items.length > ITEM_LIMIT
      || items.some((item) => input && (item.dataset.nwCmsSearchText?.length ?? 16_001) > 16_000)) continue;
    const values: ItemValues[] = [];
    if (controls.length) {
      try {
        for (const item of items) {
          const parsed = JSON.parse(item.dataset.nwCmsFilterValues ?? "") as ItemValues;
          if (!Array.isArray(parsed.v) || !Array.isArray(parsed.s)) throw new Error("values");
          values.push(parsed);
        }
      } catch { continue; }
    }
    // 「もっとみる」と併用する一覧は、余りの項目を一覧へ戻し、そのボタンで当てはまる項目をページに分ける。
    const anchor = all("[data-nw-cms-more]").find((node) => node.dataset.nwCmsMore === key);
    const details = anchor && (anchor.matches("details") ? anchor : anchor.querySelector(":scope > details"));
    const summary = details?.querySelector<HTMLElement>(":scope > summary");
    const size = Number(anchor?.dataset.nwCmsMoreSize);
    const more = anchor && details && summary && Number.isSafeInteger(size) && size > 0 ? { anchor, details, summary, size } : undefined;
    const moved = more ? items.filter((item) => more.details.contains(item)).map((item) => ({ item, parent: item.parentNode!, next: item.nextSibling })) : [];
    for (const { item } of moved) more!.anchor.before(item);
    // details は開かないので、開閉の状態を読み上げないボタンにする。
    more?.summary.setAttribute("role", "button");
    let pages = 1;
    const status = statuses[0]!, empty = emptyMessages[0]!;
    const sorts = controls.filter((control) => control.dataset.nwCmsFilterKind === "sort");
    const filters = controls.filter((control) => control.dataset.nwCmsFilterKind !== "sort");
    const param = (control: HTMLInputElement) => control.dataset.nwCmsFilterParam ?? "";
    const siblings = items.length && items.every((item) => item.parentNode === items[0]!.parentNode) ? items[0]!.parentNode : null;
    const after = items.at(-1)?.nextSibling ?? null;
    const initial = { input: input ? { disabled: input.disabled, value: input.value, autocomplete: input.autocomplete } : undefined,
      controls: controls.map((control) => ({ disabled: control.disabled, checked: control.checked, value: control.value, name: control.getAttribute("name") })),
      clears: clears.map((node) => node.hidden), statusHidden: status.hidden, statusText: status.textContent, emptyHidden: empty.hidden,
      itemHidden: items.map((item) => item.hidden) };
    // ラジオは同じ name でまとまり、矢印キーで選べる。name は保存できないので、ここで付ける。
    for (const control of controls) if (control.type === "radio") control.setAttribute("name", `nw-${key}-${control.dataset.nwCmsFilterIndex ?? "sort"}`);
    const checkDefault = () => {
      for (const control of controls) {
        if (control.type !== "radio" || control.value !== "") continue;
        if (!controls.some((other) => other.name === control.name && other.checked)) control.checked = true;
      }
    };
    const matches = (item: HTMLElement, index: number, tokens: readonly string[]) => {
      if (area) {
        const position = parseCmsMapPosition(item.dataset.nwCmsMapPosition);
        if (!position || !isInCmsMapArea(position, area)) return false;
      }
      if (tokens.length) {
        const haystack = lower(item.dataset.nwCmsSearchText ?? "");
        if (!tokens.every((token) => haystack.includes(token))) return false;
      }
      const selected = new Map<string, string[]>();
      for (const control of filters) {
        const position = Number(control.dataset.nwCmsFilterIndex), value = values[index]!.v[position], kind = control.dataset.nwCmsFilterKind;
        if (kind === "choice") {
          if (control.checked && control.value !== "") selected.set(String(position), [...selected.get(String(position)) ?? [], control.value]);
        } else if (kind === "boolean") {
          if (control.checked && value !== 1) return false;
        } else if (control.value !== "") {
          // 範囲。数値は大きさで、日付は `YYYY-MM-DD` の文字の順で比べる。値の無い項目は、範囲を指定したら出さない。
          const bound = control.type === "number" ? Number(control.value) : control.value;
          if (value === null || value === undefined || (kind === "min" ? (value as number | string) < bound : (value as number | string) > bound)) return false;
        }
      }
      for (const [position, chosen] of selected) {
        const value = values[index]!.v[Number(position)];
        if (!Array.isArray(value) || !chosen.some((entry) => value.includes(entry))) return false;
      }
      return true;
    };
    const sortItems = () => {
      if (!sorts.length || !siblings) return;
      const position = Math.max(0, sorts.findIndex((control) => control.checked));
      const direction = sorts[position]!.value.endsWith(":desc") ? -1 : 1;
      const order = items.map((_, index) => index);
      if (position) order.sort((left, right) => {
        const a = values[left]!.s[position], b = values[right]!.s[position];
        // 値の無い項目は、向きにかかわらず後ろに置く。
        if (a === null || b === null || a === undefined || b === undefined) return a === b ? left - right : a === null || a === undefined ? 1 : -1;
        const compared = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), lang());
        return compared * direction || left - right;
      });
      const before = after?.parentNode === siblings ? after : null;
      for (const index of order) siblings.insertBefore(items[index]!, before);
    };
    /** 画面の並びで数える。4 は「後ろにある」。 */
    const ordered = () => [...items].sort((left, right) => left.compareDocumentPosition(right) & 4 ? -1 : 1);
    const paginate = () => {
      if (!more) return;
      let count = 0;
      for (const item of ordered()) item.toggleAttribute("data-nw-cms-later", !item.hidden && ++count > more.size * pages);
      more.anchor.hidden = count <= more.size * pages;
    };
    const render = () => {
      const tokens = input ? lower(input.value.slice(0, 200)).trim().split(/\s+/u).filter(Boolean).slice(0, 16) : [];
      let count = 0;
      items.forEach((item, index) => {
        const match = matches(item, index, tokens);
        item.hidden = !match;
        if (match) count += 1;
      });
      sortItems();
      paginate();
      status.textContent = ownerDocument.documentElement.lang.toLowerCase().startsWith("en") ? `${count} results` : `${count}件`;
      status.hidden = false;
      empty.hidden = count !== 0;
      for (const frame of frames) {
        if (area) frame.dataset.nwCmsMapView = formatCmsMapArea(area);
        else delete frame.dataset.nwCmsMapView;
        frame.dispatchEvent(new (view?.Event ?? Event)("nw-cms-list-change"));
      }
    };
    const bases = [...new Set([...controls.map(param), ...(areaButtons.length ? ["bbox"] : [])])];
    const name = (base: string) => shared.has(base) ? `${base}.${key}` : base;
    const read = () => {
      const query = currentUrl()?.searchParams;
      // 一覧ごとの名前が無ければ、条件名だけの値（共有した URL の `?q=` など）を使う。
      const values = (base: string) => query?.getAll(query.has(name(base)) ? name(base) : base) ?? [];
      const value = (base: string) => values(base)[0] ?? "";
      if (input) {
        const q = query?.get("q") ?? "";
        input.value = q.length <= 200 ? q : "";
      }
      for (const control of controls) {
        const base = param(control), kind = control.dataset.nwCmsFilterKind;
        if (kind === "choice") control.checked = control.value !== "" && values(base).includes(control.value);
        else if (kind === "boolean") control.checked = value(base) === "1";
        else if (kind === "sort") control.checked = control.value === value(base);
        else control.value = value(base).slice(0, 40);
      }
      checkDefault();
      area = areaButtons.length ? parseCmsMapArea(value("bbox")) : undefined;
    };
    const append = (query: URLSearchParams) => {
      if (area) query.set(name("bbox"), formatCmsMapArea(area));
      for (const control of controls) {
        const kind = control.dataset.nwCmsFilterKind, target = name(param(control));
        if (kind === "boolean") { if (control.checked) query.set(target, "1"); }
        else if (kind === "choice" || kind === "sort") { if (control.checked && control.value !== "") query.append(target, control.value); }
        else if (control.value !== "") query.set(target, control.value);
      }
    };
    /** 条件が変わったら、最初のページから出し直す。 */
    const apply = () => { pages = 1; render(); };
    if (more) listen(more.summary, "click", (event) => {
      event.preventDefault();
      const first = ordered().find((item) => item.hasAttribute("data-nw-cms-later"));
      pages += 1;
      paginate();
      // キーボードで押してボタンが消えるときは、出した最初の項目へ移る。
      if (more.anchor.hidden && (event as MouseEvent).detail === 0) first?.querySelector<HTMLElement>("a[href],button,[tabindex]")?.focus();
    });
    if (input) {
      input.disabled = false;
      input.autocomplete = "off";
      listen(input, "input", () => {
        if (input.value.length > 200) input.value = input.value.slice(0, 200);
        apply();
        write("replace", input);
      });
    }
    for (const control of controls) {
      control.disabled = false;
      listen(control, "change", () => { apply(); write("push", input); });
    }
    for (const button of clears) {
      button.hidden = false;
      listen(button, "click", () => {
        if (input) input.value = "";
        for (const control of controls) {
          if (control.dataset.nwCmsFilterKind === "min" || control.dataset.nwCmsFilterKind === "max") control.value = "";
          else control.checked = false;
        }
        checkDefault();
        area = undefined;
        apply();
        write("push", input);
      });
    }
    // 範囲のボタンは、地図を読み込むと出る。押されたら地図が表示範囲を知らせる。
    if (areaButtons.length) for (const frame of frames) listen(frame, "nw-cms-area", (event) => {
      area = parseCmsMapArea(String((event as CustomEvent).detail));
      apply();
      write("push", input);
    });
    lists.push({ bases, name, append, restore: () => { read(); apply(); } });
    cleanups.push(() => {
      if (input && initial.input) { input.disabled = initial.input.disabled; input.value = initial.input.value; input.autocomplete = initial.input.autocomplete; }
      controls.forEach((control, index) => {
        const previous = initial.controls[index]!;
        control.disabled = previous.disabled;
        if (control.type === "checkbox" || control.type === "radio") control.checked = previous.checked; else control.value = previous.value;
        if (previous.name === null) control.removeAttribute("name"); else control.setAttribute("name", previous.name);
      });
      clears.forEach((node, index) => { node.hidden = initial.clears[index]!; });
      if (sorts.length && siblings) {
        const before = after?.parentNode === siblings ? after : null;
        for (const item of items) siblings.insertBefore(item, before);
      }
      if (more) {
        for (const { item, parent, next } of [...moved].reverse()) parent.insertBefore(item, next);
        for (const item of items) item.removeAttribute("data-nw-cms-later");
        more.anchor.hidden = false;
        more.summary.removeAttribute("role");
      }
      status.hidden = initial.statusHidden; status.textContent = initial.statusText;
      empty.hidden = initial.emptyHidden;
      items.forEach((item, index) => { item.hidden = initial.itemHidden[index] ?? false; });
      for (const frame of frames) delete frame.dataset.nwCmsMapView;
    });
  }
  const used = new Set<string>();
  for (const { bases } of lists) for (const base of bases) (used.has(base) ? shared : used).add(base);
  const restore = () => { for (const list of lists) list.restore(); };
  restore();
  if (lists.length && view) listen(view, "popstate", restore);
}
