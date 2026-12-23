// Scrolls a view back to where it was (ADR-151). Text, pictures and neighbouring scenes arrive
// one after another and push the place away, so it is held for a moment once it is there. The
// author's own scrolling, typing or clicking ends it at once.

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
}): () => void {
  const started = Date.now();
  let there: number | null = null;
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
      if (there === null) {
        there = Date.now();
        options.onThere?.();
        target = options.target() ?? target;
      }
      if (Math.abs(scroller.scrollTop - target) > 1) scroller.scrollTop = target;
    }
    const now = Date.now();
    if (there === null ? now - started > WAIT_MS : now - there > HOLD_MS) end();
    else timer = setTimeout(look, LOOK_MS);
  };
  for (const name of INPUT) window.addEventListener(name, end, { capture: true, passive: true });
  look();
  return end;
}
