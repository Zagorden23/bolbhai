import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';
import { api } from '../lib/api.js';

const AppContext = createContext(null);

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

export function AppProvider({ children }) {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);
  const [meta, setMeta] = useState(null);
  const [metaError, setMetaError] = useState('');
  const [toasts, setToasts] = useState([]);
  const timers = useRef(new Map());

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const notify = useCallback(
    (message, type = 'info', title = '') => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, message, type, title }]);
      const timer = setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
        timers.current.delete(id);
      }, type === 'error' ? 6500 : 4200);
      timers.current.set(id, timer);
      return id;
    },
    [],
  );

  const loadMeta = useCallback(async () => {
    try {
      const data = await api.get('/meta/models');
      setMeta(data);
      setMetaError('');
      return data;
    } catch (err) {
      setMetaError(err?.message || 'Could not load models.');
      return null;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [me, metaData] = await Promise.all([
        api.get('/auth/me').catch(() => null),
        api.get('/meta/models').catch((err) => {
          if (alive) setMetaError(err?.message || 'Could not load models.');
          return null;
        }),
      ]);
      if (!alive) return;
      if (me?.user) setUser(me.user);
      if (metaData) setMeta(metaData);
      setBooting(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      setUser((prev) => {
        if (prev) notify('Your session ended. Please sign in again.', 'warning');
        return null;
      });
    };
    window.addEventListener('bb:unauthorized', onUnauthorized);
    return () => window.removeEventListener('bb:unauthorized', onUnauthorized);
  }, [notify]);

  useEffect(
    () => () => {
      for (const t of timers.current.values()) clearTimeout(t);
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      /* ignore network errors on logout */
    }
    setUser(null);
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const data = await api.get('/auth/me');
      setUser(data.user);
      return data.user;
    } catch {
      return null;
    }
  }, []);

  const value = useMemo(
    () => ({
      user,
      setUser,
      refreshUser,
      logout,
      booting,
      meta,
      metaError,
      loadMeta,
      notify,
      toasts,
      dismissToast,
    }),
    [user, refreshUser, logout, booting, meta, metaError, loadMeta, notify, toasts, dismissToast],
  );

  return (
    <AppContext.Provider value={value}>
      {children}
      <div className="toast-stack" role="region" aria-live="polite" aria-label="Notifications">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.type}`}>
            <span className="toast-icon" aria-hidden="true">
              {t.type === 'success' ? <CheckCircle2 size={17} /> : t.type === 'error' || t.type === 'warning' ? <AlertTriangle size={17} /> : <Info size={17} />}
            </span>
            <div className="toast-body">
              {t.title ? <strong>{t.title}</strong> : null}
              <span>{t.message}</span>
            </div>
            <button type="button" className="toast-close" onClick={() => dismissToast(t.id)} aria-label="Dismiss notification">
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}
