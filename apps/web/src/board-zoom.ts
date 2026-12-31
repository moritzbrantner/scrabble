import { useCallback, useEffect, useRef, type RefObject } from "react";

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

const middleOf = (element: Element): Point => {
  const bounds = element.getBoundingClientRect();
  return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
};

/**
 * Two-finger, trackpad (Ctrl + wheel) and keyboard zoom for the scrollable placement board.
 * The size lives in the region's `--cell` property, so zooming never renders React.
 * Zooming out stops once the whole board fits.
 */
export function useBoardZoom(
  board: RefObject<HTMLElement | null>,
  {
    size,
    hex,
    onPinch,
    onWhole,
  }: {
    size: number;
    hex: boolean;
    onPinch: RefObject<() => void>;
    /** Reports only changes between the whole board and a closer view, not every zoom step. */
    onWhole?: ((whole: boolean) => void) | undefined;
  },
) {
  const whole = useRef(false);
  const closeUp = useRef<{ cell: number; anchor: Point }>(undefined);
  const reportWhole = useRef(onWhole);
  useEffect(() => {
    reportWhole.current = onWhole;
  }, [onWhole]);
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
  /** The square size at which the whole board fits, within the readable limits. */
  const smallestCell = useCallback(
    (region: HTMLElement) => {
      const gaps = hex ? 0 : size - 1;
      const rows = hex ? ((size * 0.75 + 0.25) * 51) / 44 : size;
      const fitting = Math.min(
        (region.clientWidth - gaps) / size,
        (region.clientHeight - gaps) / rows,
      );
      return Math.max(MIN_CELL_PX, Math.min(fitting, DEFAULT_CELL_PX));
    },
    [size, hex],
  );
  const observeWhole = useCallback((next: boolean) => {
    if (whole.current !== next) {
      whole.current = next;
      reportWhole.current?.(next);
    }
  }, []);
  /** Resizes the squares and scrolls so that `anchor` on the board lies under `point`. */
  const resize = useCallback(
    (requested: number, anchor: Point, point: Point) => {
      const region = board.current;
      const grid = region?.firstElementChild;
      if (region === null || grid === null || grid === undefined) {
        return;
      }
      const smallest = smallestCell(region);
      const next = Math.max(smallest, Math.min(requested, MAX_CELL_PX));
      region.style.setProperty("--cell", `${next}px`);
      observeWhole(next <= smallest);
      const bounds = grid.getBoundingClientRect();
      region.scrollLeft += bounds.left + anchor.x * bounds.width - point.x;
      region.scrollTop += bounds.top + anchor.y * bounds.height - point.y;
    },
    [board, smallestCell, observeWhole],
  );
  // The whole board stays whole when the phone turns or feedback takes some of its height.
  useEffect(() => {
    const region = board.current;
    if (region === null) {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (region.clientHeight === 0) {
        return; // covered
      }
      if (whole.current) {
        resize(0, { x: 0.5, y: 0.5 }, middleOf(region));
      } else {
        observeWhole(cell() <= smallestCell(region));
      }
    });
    observer.observe(region);
    return () => observer.disconnect();
  }, [board, cell, resize, smallestCell, observeWhole]);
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
  const zoom = useCallback(
    (factor: number, target: Element) => {
      const point = middleOf(target);
      resize(cell() * factor, locate(point), point);
    },
    [cell, locate, resize],
  );
  /** Shows the whole board, or returns to the close view: at `focus` if given, else as it was. */
  const toggleWhole = useCallback(
    (focus: Element | null) => {
      const region = board.current;
      if (region === null) {
        return;
      }
      const point = middleOf(region);
      if (!whole.current) {
        closeUp.current = { cell: cell(), anchor: locate(point) };
        resize(0, { x: 0.5, y: 0.5 }, point);
        return;
      }
      const smallest = smallestCell(region);
      const saved = closeUp.current;
      resize(
        // A small board can fit at its usual size; a closer view must still be closer.
        saved !== undefined && saved.cell > smallest
          ? saved.cell
          : Math.max(DEFAULT_CELL_PX, smallest * 1.3),
        focus === null ? (saved?.anchor ?? { x: 0.5, y: 0.5 }) : locate(middleOf(focus)),
        point,
      );
    },
    [board, cell, locate, resize, smallestCell],
  );
  return { zoom, toggleWhole };
}
