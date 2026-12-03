'use client';

import { useTranslations } from 'next-intl';
import React, { createContext, useContext, useState, useCallback, useEffect } from 'react';

interface Toast {
  id: string;
  type: 'success' | 'error' | 'warning' | 'info';
  message: string;
  duration?: number;
}

interface ToastContextType {
  addToast: (toast: Omit<Toast, 'id'>) => void;
  removeToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextType>({
  addToast: () => {},
  removeToast: () => {},
});

export const useToast = () => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return context;
};

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const addToast = useCallback((toast: Omit<Toast, 'id'>) => {
    const id = crypto.randomUUID();
    const newToast = { ...toast, id };

    setToasts((prev) => [...prev, newToast]);

    // Auto-remove after duration
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, toast.duration || 6000);
  }, []);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return (
    <ToastContext.Provider value={{ addToast, removeToast }}>
      {children}
      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </ToastContext.Provider>
  );
};

const ToastContainer: React.FC<{
  toasts: Toast[];
  onRemove: (id: string) => void;
}> = ({ toasts, onRemove }) => {
  const t = useTranslations('Shell.toast');
  if (toasts.length === 0) return null;

  return (
    // Mobile: inset on BOTH sides (long messages otherwise stretch to the raw
    // left viewport edge — measured left=0 on 320px screens). ≥sm keeps the
    // original right-anchored shrink-to-fit behaviour. Items carry ml-auto so
    // they stay right-anchored when the container is wider than max-w-sm
    // (416–639px viewports, e.g. landscape phones).
    <div
      className="fixed top-[max(env(safe-area-inset-top,0px),1rem)] right-[max(env(safe-area-inset-right,0px),1rem)] left-[max(env(safe-area-inset-left,0px),1rem)] sm:left-auto z-toast space-y-2"
      aria-label={t('region')}
    >
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onRemove={() => onRemove(toast.id)} />
      ))}
    </div>
  );
};

const ToastItem: React.FC<{
  toast: Toast;
  onRemove: () => void;
}> = ({ toast, onRemove }) => {
  const t = useTranslations('Shell.toast');
  const tCommon = useTranslations('Common');
  const [isVisible, setIsVisible] = useState(false);
  // SSR-safe lazy initialization: Check on first render if window exists
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  // Reactive reduced motion preference - responds to system setting changes
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(mediaQuery.matches);

    const handler = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  useEffect(() => {
    // Trigger entrance animation
    const timer = setTimeout(() => setIsVisible(true), 10);
    return () => clearTimeout(timer);
  }, []);

  const handleClose = () => {
    setIsVisible(false);
    setTimeout(onRemove, 150); // Allow exit animation
  };

  // The 8px band on the left edge carries the type; the frame and the 2px rule stay stone.
  const typeStyles = {
    success: 'border-l-stone-600',
    error: 'border-l-red-500',
    warning: 'border-l-amber-500',
    info: 'border-l-stone-400',
  };

  // Error toasts use role="alert" with assertive for immediate announcement
  // Other types use role="status" with polite for non-intrusive notification
  const isError = toast.type === 'error';

  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      aria-atomic="true"
      className={`
        ${
          prefersReducedMotion
            ? isVisible
              ? 'opacity-100'
              : 'opacity-0'
            : `transform transition-all duration-300 ease-in-out
             ${isVisible ? 'translate-x-0 opacity-100' : 'translate-x-full opacity-0'}`
        }
        max-w-sm w-full ml-auto bg-white pointer-events-auto
        border border-l-8 border-stone-600 pl-0.5 pr-[23px]
        ${typeStyles[toast.type]}
      `}
    >
      {/* Figma "Toast": a square paper card whose left edge is an 8px band, a 2px gap and a
          2px rule. The rule runs the card's full height however many lines the message takes;
          items-start + mt-0.5 centres the close button on the first line (Figma centres it on
          the single line) and keeps it there when the message wraps. */}
      <div className="flex items-start gap-4 border-l-2 border-stone-600 py-[15px] pl-4">
        <p className="min-w-0 flex-1 break-words text-pretty text-sm font-medium text-stone-900">
          <span className="sr-only">{t('type', { type: toast.type })}</span>
          {toast.message}
        </p>
        <button
          className="mt-0.5 shrink-0 text-stone-400 hover:text-stone-600 transition-colors focus:outline-none focus:ring-2 focus:ring-stone-400 focus:ring-offset-2 rounded"
          onClick={handleClose}
          aria-label={t('close')}
        >
          <span className="sr-only">{tCommon('close')}</span>
          <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path
              fillRule="evenodd"
              d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
              clipRule="evenodd"
            />
          </svg>
        </button>
      </div>
    </div>
  );
};
