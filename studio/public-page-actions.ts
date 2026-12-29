// 公開済みの HTML にも使う固定のブラウザコード。サイトの文字列をコードやセレクターに入れない。
const source = String.raw`(() => {
  const hero = document.querySelector("[data-niho-hero]");
  const links = document.querySelectorAll("a[data-niho-to-toc]");
  if (hero && links.length && "IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => {
      for (const link of links) link.dataset.shown = String(!entry.isIntersecting);
    }).observe(hero);
  } else {
    for (const link of links) link.dataset.shown = "true";
  }

  const japanese = document.documentElement.lang.toLowerCase().startsWith("ja");
  for (const button of document.querySelectorAll("button[data-copy]")) {
    const label = Array.from(button.childNodes);
    button.setAttribute("aria-live", "polite");
    let reset, copying = false;
    button.addEventListener("click", async () => {
      const text = button.dataset.copy;
      if (!text || copying) return;
      copying = true;
      clearTimeout(reset);
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = button.dataset.copied || (japanese ? "コピーしました" : "Copied");
      } catch {
        button.textContent = button.dataset.copyFailed || (japanese ? "コピーできませんでした" : "Copy failed");
      }
      copying = false;
      reset = setTimeout(() => button.replaceChildren(...label), 1800);
    });
  }

  const svg = document.querySelector("svg[data-niho-thread-line]");
  const path = svg?.querySelector("path");
  const start = document.querySelector("[data-niho-hero-seal]");
  if (!start || !path || !path.getTotalLength || !path.getPointAtLength) return;
  svg.style.pointerEvents = "none";
  svg.setAttribute("aria-hidden", "true");
  const sections = document.querySelectorAll("[data-thread]");
  const end = document.querySelector("[data-niho-closing-seal]");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let length = 0, frame = 0, layoutFrame = 0, width = 0;
  function paint() {
    frame = 0;
    const target = scrollY + innerHeight * 0.8;
    let lo = 0, hi = length;
    if (!reduced.matches) {
      for (let i = 0; i < 14; i++) {
        const middle = (lo + hi) / 2;
        if (path.getPointAtLength(middle).y < target) lo = middle;
        else hi = middle;
      }
    }
    path.style.strokeDashoffset = String(length - hi);
  }
  function layout() {
    layoutFrame = 0;
    width = document.documentElement.clientWidth;
    svg.style.height = "0px";
    const height = document.documentElement.scrollHeight;
    svg.style.height = height + "px";
    svg.setAttribute("viewBox", [0, 0, width, height].join(" "));
    const anchor = start.getBoundingClientRect();
    let x = anchor.left + anchor.width / 2, y = anchor.bottom + scrollY + 10;
    const commands = ["M", x, y];
    const margin = Math.max(12, Math.min(width * 0.034, 46));
    function curve(nextX, nextY) {
      if (nextY <= y) return;
      const middle = (y + nextY) / 2;
      commands.push("C", x, middle, nextX, middle, nextX, nextY);
      x = nextX;
      y = nextY;
    }
    sections.forEach((section, index) => {
      const top = section.getBoundingClientRect().top + scrollY;
      const padding = parseFloat(getComputedStyle(section).paddingTop) || 140;
      curve(x, top + padding * 0.18);
      curve(index % 2 ? width - margin : margin, top + padding * 0.78);
    });
    if (end) {
      const rect = end.getBoundingClientRect();
      const bottom = rect.top + scrollY + rect.height / 2;
      curve(x, bottom - 110);
      curve(x < width / 2 ? rect.left - 6 : rect.right + 6, bottom);
    }
    path.setAttribute("d", commands.join(" "));
    length = path.getTotalLength();
    path.style.strokeDasharray = String(length);
    paint();
  }
  addEventListener("scroll", () => { if (!frame) frame = requestAnimationFrame(paint); }, { passive: true });
  function scheduleLayout() {
    if (!layoutFrame) layoutFrame = requestAnimationFrame(layout);
  }
  addEventListener("resize", () => {
    if (width !== document.documentElement.clientWidth) scheduleLayout();
    else if (!frame) frame = requestAnimationFrame(paint);
  });
  reduced.addEventListener?.("change", paint);
  document.fonts?.ready.then(scheduleLayout);
  if ("ResizeObserver" in window) new ResizeObserver(scheduleLayout).observe(document.body);
  layout();
})();`;

// 配信時に変わるのはこの固定コードだけ。版が変わったら旧 HTML の 304 とキャッシュを使わない。
let fingerprint: Promise<string> | undefined;
export async function pageActionsPolicy(csp: string) {
  const hash = await (fingerprint ??= crypto.subtle.digest("SHA-256", new TextEncoder().encode(source))
    .then((digest) => btoa(String.fromCharCode(...new Uint8Array(digest)))));
  const policy = csp.replace(/\bscript-src(?: 'none')?(?= |;|$)/u, `script-src 'sha256-${hash}'`);
  return policy === csp ? null : { policy, version: `1.${hash}` };
}

export function addPageActions(html: string): string {
  if (!/\s(?:data-copy|data-niho-to-toc|data-niho-thread-line)(?=[=\s>/])/u.test(html)) return html;
  const end = html.lastIndexOf("</body>");
  if (end < 0) return html;
  return html.slice(0, end) + "<script>" + source + "</script>" + html.slice(end);
}
