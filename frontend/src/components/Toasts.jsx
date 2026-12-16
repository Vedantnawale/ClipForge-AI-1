import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { X } from 'lucide-react';
import { dismissToast } from '../store/uiSlice.js';

function ToastItem({ toast }) {
  const dispatch = useDispatch();
  useEffect(() => {
    const t = setTimeout(() => dispatch(dismissToast(toast.id)), toast.type === 'error' ? 8000 : 4000);
    return () => clearTimeout(t);
  }, [toast, dispatch]);
  const cls = { success: 'alert-success', error: 'alert-error', info: 'alert-info' }[toast.type] || '';
  return (
    <div className={`alert ${cls} shadow-lg`}>
      <span className="text-sm">{toast.message}</span>
      <button className="btn btn-ghost btn-xs" onClick={() => dispatch(dismissToast(toast.id))} aria-label="Dismiss"><X size={14} /></button>
    </div>
  );
}

export default function Toasts() {
  const toasts = useSelector((s) => s.ui.toasts);
  if (!toasts.length) return null;
  return (
    <div className="toast toast-end toast-bottom z-50 max-w-sm">
      {toasts.map((t) => <ToastItem key={t.id} toast={t} />)}
    </div>
  );
}
