import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from './api.js';

/** Loads `fn()` on mount and whenever `key` changes. Returns `{ data, error, loading, reload }`. */
export function useLoad(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: '', loading: true });
  const latest = useRef(fn);
  latest.current = fn;
  const key = JSON.stringify(deps);
  const load = useCallback(() => {
    setState((s) => ({ ...s, loading: true, error: '' }));
    return latest.current().then((data) => setState({ data, error: '', loading: false })).catch((e) => setState({ data: null, error: errorMessage(e), loading: false }));
  }, []);
  useEffect(() => { load(); }, [load, key]);
  return { ...state, reload: load };
}
