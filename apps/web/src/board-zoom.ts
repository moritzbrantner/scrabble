import { useCallback, useEffect, type RefObject } from "react";

const DEFAULT_CELL_PX = 36;
const MAX_CELL_PX = 72;
const MIN_CELL_PX = 16;
type Point = { x: number; y: number };

const middle = ([a, b]: readonly [Touch, Touch]): Point => ({
  x: (a.clientX + b.clientX) / 2,
  y: (a.clientY + b.clientY) / 2,
});
const spread = ([a, b]: readonly [Touch, Touch]) =>
  Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

/**
 * Two-finger, trackpad (Ctrl + wheel) and keyboard zoom for the scrollable placement board.
 * The size lives in the region's `--cell` property, so zooming never renders React.
 * Zooming out stops once the whole board fits.
 */
export function useBoardZoom(
  board: RefObject<HTMLElement | null>,
  { size, hex, onPinch }: { size: number; hex: boolean; onPinch: RefObject<() => void> },
) {
  const cell = useCallback(
    () =>
      Number.parseFloat(board.current?.style.getPropertyValue("--cell") ?? "") || DEFAULT_CELL_PX,
    [board],
  );
  /** Where a screen point lies on the board, as a fraction of its width and height. */
  const locate = useCallback(
    (point: Point): Point => {
      const bounds = board.current?.firstElementChild?.getBoundingClientRect();
      return bounds === undefined
        ? { x: 0.5, y: 0.5 }
        : {
            x: (point.x - bounds.left) / bounds.width,
            y: (point.y - bounds.top) / bounds.height,
          };
    },
    [board],
  );
  /** Resizes the squares and scrolls so that `anchor` on the board lies under `point`. */
  const resize = useCallback(
    (requested: number, anchor: Point, point: Point) => {
      const region = board.current;
      const grid = region?.firstElementChild;
      if (region === null || grid === null || grid === undefined) {
        return;
      }
      const gaps = hex ? 0 : size - 1;
      const rows = hex ? ((size * 0.75 + 0.25) * 51) / 44 : size;
      const whole = Math.min(
        (region.clientWidth - gaps) / size,
        (region.clientHeight - gaps) / rows,
      );
      const smallest = Math.max(MIN_CELL_PX, Math.min(whole, DEFAULT_CELL_PX));
      const next = Math.max(smallest, Math.min(requested, MAX_CELL_PX));
      region.style.setProperty("--cell", `${next}px`);
      const bounds = grid.getBoundingClientRect();
      region.scrollLeft += bounds.left + anchor.x * bounds.width - point.x;
      region.scrollTop += bounds.top + anchor.y * bounds.height - point.y;
    },
    [board, size, hex],
  );
  useEffect(() => {
    const region = board.current;
    if (region === null) {
      return;
    }
    let pinch: { spread: number; cell: number; anchor: Point } | undefined;
    const fingers = (event: TouchEvent): readonly [Touch, Touch] | undefined => {
      const [first, second, ...rest] = Array.from(event.touches).filter(
        (touch) => touch.target instanceof Node && region.contains(touch.target),
      );
      return first === undefined || second === undefined || rest.length > 0
        ? undefined
        : [first, second];
    };
    const start = (event: TouchEvent) => {
      const touches = fingers(event);
      if (touches === undefined) {
        pinch = undefined;
        return;
      }
      if (event.cancelable) {
        event.preventDefault();
      }
      onPinch.current();
      pinch = { spread: spread(touches), cell: cell(), anchor: locate(middle(touches)) };
    };
    const move = (event: TouchEvent) => {
      const touches = fingers(event);
      if (pinch === undefined || touches === undefined || pinch.spread === 0) {
        return;
      }
      if (event.cancelable) {
        event.preventDefault();
      }
      resize((pinch.cell * spread(touches)) / pinch.spread, pinch.anchor, middle(touches));
    };
    const end = () => {
      pinch = undefined;
    };
    const wheel = (event: WheelEvent) => {
      // Browsers report a trackpad pinch as a wheel event with Ctrl held.
      if (!event.ctrlKey) {
        return;
      }
      event.preventDefault();
      const point = { x: event.clientX, y: event.clientY };
      resize(cell() * Math.exp(-event.deltaY * 0.01), locate(point), point);
    };
    region.addEventListener("touchstart", start, { passive: false });
    region.addEventListener("touchmove", move, { passive: false });
    region.addEventListener("touchend", end);
    region.addEventListener("touchcancel", end);
    region.addEventListener("wheel", wheel, { passive: false });
    return () => {
      region.removeEventListener("touchstart", start);
      region.removeEventListener("touchmove", move);
      region.removeEventListener("touchend", end);
      region.removeEventListener("touchcancel", end);
      region.removeEventListener("wheel", wheel);
    };
  }, [board, onPinch, cell, locate, resize]);
  /** Zooms around the centre of `target`, such as the focused square. */
  return useCallback(
    (factor: number, target: Element) => {
      const bounds = target.getBoundingClientRect();
      const point = { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
      resize(cell() * factor, locate(point), point);
    },
    [cell, locate, resize],
  );
}
