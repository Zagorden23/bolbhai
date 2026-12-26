import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

// Tracks stacked modals so Escape only dismisses the topmost dialog and body scroll lock restores cleanly.
const openModals = [];
let savedOverflow = '';

export default function Modal({ open = true, onClose, title, subtitle, children, size = 'md', className = '', footer = null, hideClose = false }) {
  const panelRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    const prevFocus = document.activeElement;
    const token = Symbol('modal');
    if (openModals.length === 0) {
      savedOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    openModals.push(token);
    const onKey = (e) => {
      if (openModals[openModals.length - 1] !== token) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current?.();
      } else if (e.key === 'Tab' && panelRef.current) {
        const focusable = Array.from(
          panelRef.current.querySelectorAll('a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'),
        ).filter((el) => el.offsetParent !== null);
        if (!focusable.length) {
          e.preventDefault();
          panelRef.current.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    const t = setTimeout(() => {
      if (panelRef.current && !panelRef.current.contains(document.activeElement)) {
        const target = panelRef.current.querySelector('[data-autofocus]') || panelRef.current;
        target?.focus?.();
      }
    }, 30);
    return () => {
      document.removeEventListener('keydown', onKey);
      const idx = openModals.indexOf(token);
      if (idx >= 0) openModals.splice(idx, 1);
      if (openModals.length === 0) document.body.style.overflow = savedOverflow;
      clearTimeout(t);
      prevFocus?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div ref={panelRef} className={`modal-panel modal-${size} ${className}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Dialog'} tabIndex={-1}>
        {title || !hideClose ? (
          <div className="modal-head">
            <div className="modal-title-wrap">
              {title ? <h3 className="modal-title">{title}</h3> : null}
              {subtitle ? <p className="modal-subtitle">{subtitle}</p> : null}
            </div>
            {!hideClose ? (
              <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog">
                <X size={18} />
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}
