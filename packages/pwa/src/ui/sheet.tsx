import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';

/**
 * Modal bottom sheet / side drawer on the native `<dialog>`: focus trap, Escape and inert background
 * come from the browser. Tapping the backdrop closes it. Children render only while open.
 */
export function Sheet(props: {
  open: boolean;
  onClose(): void;
  label: string;
  variant?: 'bottom' | 'side';
  children: ComponentChildren;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { open, onClose } = props;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop tap only; Escape is handled natively by <dialog>.
    <dialog
      ref={ref}
      class={`sheet sheet-${props.variant ?? 'bottom'}`}
      aria-label={props.label}
      onClose={() => {
        if (open) onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && <div class="sheet-body">{props.children}</div>}
    </dialog>
  );
}
