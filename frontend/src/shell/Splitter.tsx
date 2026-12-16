import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '@/lib/utils';
import { matchCombo, type Shortcut } from './shortcuts';

interface SplitterProps {
  orientation: 'horizontal' | 'vertical';
  label: string;
  /** The rendered size (px). */
  value: number;
  /** Finite: aria-valuemin / -valuemax, and the keys' bounds. */
  min: number;
  max: number;
  /** A size for a requested one: the bounds of the moment (drag and keys). */
  clamp: (px: number) => number;
  step: number;
  /** -1: moving toward the end (right, down) shrinks the value, as for a pane on the right. */
  sign: 1 | -1;
  /** combos[0] moves the edge toward the start (↑ / ←), combos[1] toward the end. */
  stepKey: Shortcut;
  /** combos[0] (Home) goes to `min`, combos[1] (End) to `max`. */
  boundKey: Shortcut;
  /** The live write during a drag, and the restore when one is cancelled. */
  preview: (px: number) => void;
  /** Stores a size: on release, and for a key. */
  commit: (px: number) => void;
  /** False: no inner grip, only the strip's hover / focus highlight (for a handle on an edge too short for the grip). Default true. */
  grip?: boolean;
  className?: string;
}

/**
 * A resize handle: drag, or the catalogue's keys. A drag captures the pointer, so its moves and its end reach this
 * element's own listeners, which unmount with it: an abandoned drag (pointercancel, a lost capture, an unmount) resizes
 * and stores nothing more. A drag previews the size and commits it once on release; a cancelled one previews the old
 * size again. A press by the dragging pointer, or by another once the first has lost its capture, replaces a drag that
 * lost its end event. The divider line (when `grip`) is drawn inside the strip. A key commits only a size it actually moves to, so a clamped value keeps the user's stored choice.
 */
export function Splitter({ orientation, label, value, min, max, clamp, step, sign, stepKey, boundKey, preview, commit, grip = true, className }: SplitterProps) {
  const vertical = orientation === 'vertical';
  // The live drag (its latest size read on release) and the same size as state, for aria-valuenow.
  const drag = useRef<{ pointerId: number; from: number; px: number } | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const at = (e: PointerEvent) => (vertical ? e.clientX : e.clientY);
  const end = (e: PointerEvent, save: boolean) => {
    if (drag.current?.pointerId !== e.pointerId) return;
    const { px } = drag.current;
    drag.current = null;
    if (save && px !== value) commit(px);
    else preview(value);
    setDragged(null);
  };
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const held = drag.current;
    // A second contact (a touch's other finger) must not take over a drag in progress. A held drag whose pointer lost
    // its capture (or the same pointer pressing again) lost its end event: it is abandoned, never a reason to refuse.
    if (held && held.pointerId !== e.pointerId && e.currentTarget.hasPointerCapture(held.pointerId)) return;
    if (held) preview(value);
    // preventDefault keeps text from being selected during the drag, and also suppresses the focus a click would give.
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointerId: e.pointerId, from: at(e), px: value };
    setDragged(value);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (drag.current?.pointerId !== e.pointerId) return;
    drag.current.px = clamp(value + sign * (at(e) - drag.current.from));
    preview(drag.current.px);
    setDragged(drag.current.px);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const [stepped, bound] = [matchCombo(e, stepKey), matchCombo(e, boundKey)];
    if (!stepped && !bound) return;
    e.preventDefault();
    const next = stepped ? clamp(value + (stepped === stepKey.combos[0] ? -1 : 1) * step * sign) : bound === boundKey.combos[0] ? min : max;
    if (next !== value) commit(next);
  };
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={dragged ?? value}
      aria-valuemin={min}
      aria-valuemax={max}
      data-dragging={dragged !== null ? '' : undefined}
      tabIndex={0}
      className={cn(
        'group relative flex shrink-0 touch-none items-center justify-center outline-none hover:bg-ring/40 focus-visible:bg-ring/40 data-dragging:bg-ring/40',
        vertical ? 'w-2 cursor-col-resize' : 'h-2 cursor-row-resize',
        // The divider is drawn inside the strip, so grabbing the visible line hits the handle.
        grip && 'before:absolute before:bg-border ' + (vertical ? 'before:inset-y-0 before:left-[3px] before:w-px' : 'before:inset-x-0 before:top-[3px] before:h-px'),
        // A coarse pointer gets a 24 px target; the layout size stays the strip's.
        'pointer-coarse:after:absolute pointer-coarse:after:z-10 ' + (vertical ? 'pointer-coarse:after:-inset-x-2 pointer-coarse:after:inset-y-0' : 'pointer-coarse:after:-inset-y-2 pointer-coarse:after:inset-x-0'),
        className,
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => end(e, true)}
      onPointerCancel={(e) => end(e, false)}
      onLostPointerCapture={(e) => { if (e.target === e.currentTarget) end(e, false); }}
      onKeyDown={onKeyDown}
    >
      {grip && <span className={cn('relative rounded-full bg-border group-hover:bg-ring group-focus-visible:bg-ring group-data-dragging:bg-ring', vertical ? 'h-8 w-1' : 'h-1 w-8')} />}
    </div>
  );
}
