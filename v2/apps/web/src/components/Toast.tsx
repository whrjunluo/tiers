export interface ToastItem {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => Promise<void> | void;
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className="toast">
          <span>{toast.message}</span>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {toast.actionLabel && toast.onAction && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  void toast.onAction?.();
                  onDismiss(toast.id);
                }}
              >
                {toast.actionLabel}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onDismiss(toast.id)}
            >
              ×
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
