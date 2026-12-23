// Copyright (C) 2026 Raimond Brookman and contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  useEffect,
  useRef,
  type JSX,
  type ReactNode,
  type WheelEvent,
} from "react";

/**
 * A panel that slides in from the right (ADR-0046 §3): beside the map on wide
 * screens, full width on a phone. Modal: Escape or a tap on the backdrop asks
 * to close (the owner decides whether there is something to discard), and a
 * wheel over a focused number/range field never changes it.
 */
export function SlideInPanel({
  title,
  onRequestClose,
  children,
  footer,
}: {
  title: ReactNode;
  /** Escape, the backdrop, or the close button. */
  onRequestClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null);

  // The owner may pass a new callback on every render; reading it through a
  // ref keeps the effect to mount only, so a re-render never takes focus away
  // from a field in the panel.
  const closeRef = useRef(onRequestClose);
  closeRef.current = onRequestClose;

  useEffect(() => {
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // A wheel over a focused number/range field scrolls the panel instead of
  // changing the value.
  const onWheelCapture = (e: WheelEvent) => {
    const el = document.activeElement;
    if (
      el instanceof HTMLInputElement &&
      (el.type === "number" || el.type === "range") &&
      el.contains(e.target as Node)
    ) {
      el.blur();
    }
  };

  return (
    <div className="slide-in">
      <div
        className="slide-in__backdrop"
        onClick={onRequestClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        className="slide-in__panel"
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : undefined}
        tabIndex={-1}
        onWheelCapture={onWheelCapture}
      >
        <header className="slide-in__header">
          <h2 className="slide-in__title">{title}</h2>
          <button
            type="button"
            className="slide-in__close"
            aria-label="Close"
            onClick={onRequestClose}
          >
            ×
          </button>
        </header>
        <div className="slide-in__body">{children}</div>
        {footer && <footer className="slide-in__footer">{footer}</footer>}
      </div>
    </div>
  );
}
