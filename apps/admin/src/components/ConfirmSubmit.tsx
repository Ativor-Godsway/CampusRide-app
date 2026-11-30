import { useRef, useState, type ReactNode } from "react";
import { CONFIRM_DIALOG_FORM, ConfirmDialog } from "./ConfirmDialog";

/** Sends a held form again: requestSubmit where the browser has it (runs validation), else a submit event. */
export function resubmit(form: HTMLFormElement): void {
  if (typeof form.requestSubmit === "function") form.requestSubmit();
  else form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

/**
 * Asks "Save these changes?" before any form inside it is submitted, so
 * every Settings section saves on its own with a confirm, without each card
 * having to build one. Submits are caught on the way down (capture), held,
 * and sent again once confirmed.
 *
 * Fixed 2026-11-30 (nothing saved, in every browser): the confirm box is a
 * form too, and it used to be drawn INSIDE the catching wrapper, so pressing
 * "Save changes" submitted the box's own form, which was caught and held in
 * place of the real one: the save never ran and the box came back. Now the
 * box is drawn outside the wrapper, and no confirm box's form (this one, or a
 * card's own, like "Close CampusRide now?") is ever caught.
 */
export function ConfirmSubmit({ what, children }: { what: string; children: ReactNode }) {
  const [pending, setPending] = useState<HTMLFormElement | null>(null);
  const confirmed = useRef(false);
  return (
    <>
      <div
        onSubmitCapture={(e) => {
          const form = e.target as HTMLFormElement;
          // A confirm box's own answer: let it through untouched.
          if (form.hasAttribute?.(CONFIRM_DIALOG_FORM)) return;
          if (confirmed.current) {
            confirmed.current = false;
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          setPending(form);
        }}
      >
        {children}
      </div>
      {pending ? (
        <ConfirmDialog
          title={`Save ${what}?`}
          confirmLabel="Save changes"
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const form = pending;
            setPending(null);
            confirmed.current = true;
            resubmit(form);
          }}
        >
          <p>The change applies straight away and is written to the audit log with your name.</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
