/**
 * 公開した CMS 一覧の検索・絞り込み・並べ替え。`cms-page-bindings` が足した data-nw-cms-* の印だけを読む。
 * 条件は URL の query に入れ、チェックや並べ替えは履歴を足すので「戻る」で前の条件に戻る。JavaScript が無ければ全件がそのまま読める。
 */
type Listen = (target: EventTarget, type: string, listener: EventListener) => void;
type ItemValues = { readonly v: readonly unknown[]; readonly s: readonly unknown[] };

const ITEM_LIMIT = 100;

export function initializeCmsLists(scope: ParentNode, ownerDocument: Document, listen: Listen, cleanups: Array<() => void>): void {
  const view = ownerDocument.defaultView;
  const all = <E extends HTMLElement = HTMLElement>(selector: string) => Array.from(scope.querySelectorAll<E>(selector));
  const lang = () => ownerDocument.documentElement.lang || undefined;
  const lower = (value: string) => value.normalize("NFKC").toLocaleLowerCase(lang());
  const currentUrl = () => { try { return new URL(ownerDocument.location.href); } catch { return undefined; } };
  const controllers: Array<() => void> = [];
  const keys = new Set(all("[data-nw-cms-search-status]").map((node) => node.dataset.nwCmsSearchStatus ?? ""));
  for (const key of keys) {
    const statuses = all("[data-nw-cms-search-status]").filter((node) => node.dataset.nwCmsSearchStatus === key);
    const emptyMessages = all("[data-nw-cms-search-empty]").filter((node) => node.dataset.nwCmsSearchEmpty === key);
    const input = all<HTMLInputElement>('input[type="search"][data-nw-cms-search-input]').find((node) => node.dataset.nwCmsSearchInput === key);
    const controls = all<HTMLInputElement>("input[data-nw-cms-filter]").filter((node) => node.dataset.nwCmsFilter === key);
    const clears = all("[data-nw-cms-filter-clear]").filter((node) => node.dataset.nwCmsFilterClear === key);
    const items = all("[data-nw-cms-search-item],[data-nw-cms-filter-item]")
      .filter((node) => node.dataset.nwCmsSearchItem === key || node.dataset.nwCmsFilterItem === key);
    if (!key || statuses.length !== 1 || emptyMessages.length !== 1 || !input && !controls.length || items.length > ITEM_LIMIT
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
      const anchor = after?.parentNode === siblings ? after : null;
      for (const index of order) siblings.insertBefore(items[index]!, anchor);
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
      status.textContent = ownerDocument.documentElement.lang.toLowerCase().startsWith("en") ? `${count} results` : `${count}件`;
      status.hidden = false;
      empty.hidden = count !== 0;
    };
    const read = () => {
      const query = currentUrl()?.searchParams;
      if (input) {
        const q = query?.get("q") ?? "";
        input.value = q.length <= 200 ? q : "";
      }
      for (const control of controls) {
        const name = param(control), kind = control.dataset.nwCmsFilterKind;
        if (kind === "choice") control.checked = control.value !== "" && !!query?.getAll(name).includes(control.value);
        else if (kind === "boolean") control.checked = query?.get(name) === "1";
        else if (kind === "sort") control.checked = control.value === (query?.get(name) ?? "");
        else control.value = (query?.get(name) ?? "").slice(0, 40);
      }
      checkDefault();
    };
    const write = (mode: "push" | "replace") => {
      const url = currentUrl();
      if (!url || !view) return;
      const before = url.href;
      if (input) url.searchParams.delete("q");
      for (const control of controls) url.searchParams.delete(param(control));
      if (input?.value) url.searchParams.set("q", input.value);
      for (const control of controls) {
        const kind = control.dataset.nwCmsFilterKind;
        if (kind === "boolean") { if (control.checked) url.searchParams.set(param(control), "1"); }
        else if (kind === "choice" || kind === "sort") { if (control.checked && control.value !== "") url.searchParams.append(param(control), control.value); }
        else if (control.value !== "") url.searchParams.set(param(control), control.value);
      }
      if (url.href === before) return;
      try {
        if (mode === "push") view.history.pushState(null, "", url.href);
        else view.history.replaceState(view.history.state, "", url.href);
      } catch { /* 履歴が使えなくても、絞り込みは動く。 */ }
    };
    if (input) {
      input.disabled = false;
      input.autocomplete = "off";
      listen(input, "input", () => {
        if (input.value.length > 200) input.value = input.value.slice(0, 200);
        render();
        write("replace");
      });
    }
    for (const control of controls) {
      control.disabled = false;
      listen(control, "change", () => { render(); write("push"); });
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
        render();
        write("push");
      });
    }
    read();
    render();
    controllers.push(() => { read(); render(); });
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
        const anchor = after?.parentNode === siblings ? after : null;
        for (const item of items) siblings.insertBefore(item, anchor);
      }
      status.hidden = initial.statusHidden; status.textContent = initial.statusText;
      empty.hidden = initial.emptyHidden;
      items.forEach((item, index) => { item.hidden = initial.itemHidden[index] ?? false; });
    });
  }
  if (controllers.length && view) listen(view, "popstate", () => { for (const restore of controllers) restore(); });
}
