// The list scrolls independently of the fixed form. Only claim a downward
// single-finger drag that began at the top, never the end of a scroll.
export function enablePull(
  pane: HTMLElement,
  status: HTMLElement,
  available: () => boolean,
  hasDraft: () => boolean,
) {
  let start: Touch | undefined;
  let ready = false;
  let timer = 0;
  const enabled = () =>
    pane.scrollTop <= 0 &&
    !document.hidden &&
    !document.body.inert &&
    (window.visualViewport?.scale ?? 1) === 1 &&
    available();
  const blocked = () =>
    !navigator.onLine
      ? "オフラインです"
      : hasDraft()
        ? "入力中のため更新できません"
        : "";
  function cancel() {
    if (!start) return;
    start = undefined;
    ready = false;
    status.textContent = "";
  }
  document.addEventListener("visibilitychange", cancel);
  document.addEventListener(
    "touchstart",
    (event) => {
      cancel();
      const target = event.target;
      if (
        event.touches.length !== 1 ||
        !(target instanceof Element) ||
        !pane.contains(target) ||
        target.closest("button, input, a") ||
        !enabled()
      )
        return;
      clearTimeout(timer);
      status.textContent = "";
      start = event.touches[0];
    },
    { passive: true },
  );
  pane.addEventListener("touchcancel", cancel);
  pane.addEventListener(
    "touchmove",
    (event) => {
      if (!start) return;
      const point = event.touches[0];
      if (
        !event.cancelable ||
        event.touches.length !== 1 ||
        point.identifier !== start.identifier ||
        !enabled()
      )
        return cancel();
      const dy = point.clientY - start.clientY;
      if (dy <= 0 || Math.abs(point.clientX - start.clientX) >= dy)
        return cancel();
      event.preventDefault();
      ready = dy >= 72;
      status.textContent =
        blocked() || (ready ? "離して再読み込み" : "下に引いて再読み込み");
    },
    { passive: false },
  );
  pane.addEventListener("touchend", (event) => {
    const reload = ready && !event.touches.length && enabled();
    cancel();
    if (!reload) return;
    const reason = blocked();
    if (reason) {
      status.textContent = reason;
      timer = window.setTimeout(() => {
        status.textContent = "";
      }, 1500);
      return;
    }
    status.textContent = "再読み込み中…";
    // Block a second pull or an edit while navigation is pending.
    document.body.inert = true;
    window.setTimeout(() => {
      document.body.inert = false;
      status.textContent = "";
    }, 10000);
    location.reload();
  });
}
