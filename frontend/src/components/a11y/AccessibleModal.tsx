import React, {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import './a11y.css';

export interface AccessibleModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
  closeOnOverlayClick?: boolean;
  closeOnEscape?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement>;
  /** Optional async action rendered in the modal footer. */
  onConfirm?: () => void | Promise<void>;
  confirmLabel?: string;
  loadingLabel?: string;
  successMessage?: string;
}

type OperationState = 'idle' | 'loading' | 'success' | 'error';

export const AccessibleModal: React.FC<AccessibleModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  size = 'md',
  closeOnOverlayClick = true,
  closeOnEscape = true,
  initialFocusRef,
  onConfirm,
  confirmLabel = 'Save',
  loadingLabel = 'Saving…',
  successMessage = 'Saved successfully.',
}) => {
  const modalRef = useRef<HTMLDivElement>(null);
  const previousActiveElement = useRef<Element | null>(null);
  const onCloseRef = useRef(onClose);
  const closeOnEscapeRef = useRef(closeOnEscape);
  const previousOverflow = useRef('');
  const titleId = useId();
  const [operationState, setOperationState] = useState<OperationState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const isLoading = operationState === 'loading';

  useEffect(() => {
    onCloseRef.current = onClose;
    closeOnEscapeRef.current = closeOnEscape;
  }, [closeOnEscape, onClose]);

  useEffect(() => {
    if (isOpen) {
      setOperationState('idle');
      setErrorMessage(null);
    }
  }, [isOpen]);

  const handleClose = useCallback(() => {
    if (!isLoading) onClose();
  }, [isLoading, onClose]);

  const handleConfirm = useCallback(async () => {
    if (!onConfirm || isLoading) return;

    setOperationState('loading');
    setErrorMessage(null);
    try {
      await onConfirm();
      setOperationState('success');
      onClose();
    } catch (error) {
      setOperationState('error');
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Something went wrong. Please try again.',
      );
    }
  }, [isLoading, onClose, onConfirm]);

  // Trap focus within modal.
  const trapFocus = useCallback(
    (e: KeyboardEvent) => {
      if (!modalRef.current || e.key !== 'Tab') return;

      const focusableElements = Array.from(
        modalRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(
        (element) =>
          !element.hasAttribute('disabled') &&
          element.getAttribute('aria-hidden') !== 'true',
      );

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];

      if (!firstElement || !lastElement) {
        modalRef.current.focus();
        e.preventDefault();
        return;
      }

      if (!modalRef.current.contains(document.activeElement)) {
        (e.shiftKey ? lastElement : firstElement).focus();
        e.preventDefault();
        return;
      }

      if (e.shiftKey) {
        if (
          document.activeElement === firstElement ||
          document.activeElement === modalRef.current
        ) {
          lastElement.focus();
          e.preventDefault();
        }
      } else if (document.activeElement === lastElement) {
        firstElement.focus();
        e.preventDefault();
      }
    },
    [],
  );

  // Handle Escape, while keeping it disabled during a critical operation.
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape' && closeOnEscapeRef.current && !isLoading) {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
      trapFocus(e);
    },
    [isLoading, trapFocus],
  );

  useEffect(() => {
    if (isOpen) {
      previousActiveElement.current = document.activeElement;
      document.addEventListener('keydown', handleKeyDown);
      previousOverflow.current = document.body.style.overflow;
      document.body.style.overflow = 'hidden';

      setTimeout(() => {
        if (initialFocusRef?.current) {
          initialFocusRef.current.focus();
        } else if (modalRef.current) {
          modalRef.current.focus();
        }
      }, 0);
    }

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow.current;

      if (previousActiveElement.current instanceof HTMLElement) {
        previousActiveElement.current.focus();
      }
    };
  }, [isOpen, handleKeyDown, initialFocusRef]);

  if (!isOpen) return null;

  const sizeClasses = {
    sm: 'a11y-modal-sm',
    md: 'a11y-modal-md',
    lg: 'a11y-modal-lg',
  };

  return (
    <div
      className="a11y-modal-overlay"
      onClick={closeOnOverlayClick ? handleClose : undefined}
    >
      <div
        ref={modalRef}
        className={`a11y-modal ${sizeClasses[size]}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={isLoading}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="a11y-modal-header">
          <h2 id={titleId} className="a11y-modal-title">
            {title}
          </h2>
          <button
            type="button"
            className="a11y-modal-close"
            onClick={handleClose}
            disabled={isLoading}
            aria-label="Close modal"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="a11y-modal-content">
          {children}
          {operationState === 'error' && (
            <div className="a11y-modal-error" role="alert">
              <p>{errorMessage}</p>
              <button type="button" onClick={handleConfirm} disabled={isLoading}>
                Retry
              </button>
            </div>
          )}
          {operationState === 'success' && (
            <p className="a11y-modal-success" role="status">
              {successMessage}
            </p>
          )}
          {onConfirm && (
            <div className="a11y-modal-actions">
              <button type="button" onClick={handleClose} disabled={isLoading}>
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirm}
                disabled={isLoading}
                aria-busy={isLoading}
              >
                {isLoading && (
                  <span className="a11y-btn-spinner" aria-hidden="true">
                    <svg className="a11y-btn-spinner-icon" viewBox="0 0 24 24">
                      <circle
                        className="a11y-btn-spinner-circle"
                        cx="12"
                        cy="12"
                        r="10"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="4"
                      />
                    </svg>
                  </span>
                )}
                {isLoading ? loadingLabel : confirmLabel}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AccessibleModal;
