// Scrolls a view back to where it was (ADR-151). Text, pictures and neighbouring scenes arrive
// one after another and push the place away, so it is held until nothing has moved it for a
// moment, and no longer than WAIT_MS. The author's own scrolling, typing or clicking ends it at once.

const LOOK_MS = 50;
const WAIT_MS = 8000;
const HOLD_MS = 1200;
const INPUT = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

export function keepPlace(options: {
  scroller: () => HTMLElement | null;
  /** The wanted scroll position now, or null while the text isn't there yet. */
  target: () => number | null;
  /** Called once, when the text is there. */
  onThere?: () => void;
  onDone?: () => void;
  /** Something that can still push the place away is loading: keep holding. */
  loading?: () => boolean;
}): () => void {
  const started = Date.now();
  let there = false;
  let still = started;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    if (timer) clearTimeout(timer);
    for (const name of INPUT) window.removeEventListener(name, end, true);
    options.onDone?.();
  };
  const look = () => {
    if (ended) return;
    const scroller = options.scroller();
    const visible = scroller !== null && scroller.clientHeight > 0;
    let target = visible ? options.target() : null;
    if (scroller && target !== null) {
      if (!there) {
        there = true;
        still = Date.now();
        options.onThere?.();
        target = options.target() ?? target;
      }
      const before = scroller.scrollTop;
      if (Math.abs(before - target) > 1) scroller.scrollTop = target;
      // At the end of the text the wanted position can't be reached: that isn't a move.
      if (scroller.scrollTop !== before || options.loading?.()) still = Date.now();
    }
    const now = Date.now();
    if (now - started > WAIT_MS || (there && now - still > HOLD_MS)) end();
    else timer = setTimeout(look, LOOK_MS);
  };
  for (const name of INPUT) window.addEventListener(name, end, { capture: true, passive: true });
  look();
  return end;
}
