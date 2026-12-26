import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';
import IdleGuard, { endReports } from '../components/IdleGuard.jsx';
import { api } from '../lib/api.js';
import { stopSpeaking, voiceCall } from '../lib/utils.js';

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
  const [signedOutWhy, setSignedOutWhy] = useState(''); // shown on the sign-in page until the next sign-in
  const [words, setWords] = useState({}); // the user's own texts, for the word suggestions
  const timers = useRef(new Map());
  const metaFor = useRef(null); // whose model list is loaded: the user's own AI models are in it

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
      }, Math.max(type === 'error' ? 6500 : 4200, String(message).length * 60)); // long enough to read it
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
      metaFor.current = me?.user?.id || '';
      setBooting(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onUnauthorized = (e) => {
      setSignedOutWhy(e.detail || 'Your session ended. Please sign in again.');
      setUser(null);
    };
    window.addEventListener('bb:unauthorized', onUnauthorized);
    return () => window.removeEventListener('bb:unauthorized', onUnauthorized);
  }, []);

  const userId = user?.id;
  useEffect(() => {
    if (metaFor.current === null || metaFor.current === (userId || '')) return;
    metaFor.current = userId || '';
    loadMeta();
  }, [userId, loadMeta]);
  const loadWords = useCallback(async () => {
    setWords(await api.get('/insights/words').catch(() => ({}))); // suggestions are a comfort, never an error
  }, []);
  useEffect(() => {
    setWords({});
    if (!userId) return undefined;
    setSignedOutWhy('');
    loadWords();
    window.addEventListener('bb:conversations-changed', loadWords); // every new chat teaches it something
    return () => window.removeEventListener('bb:conversations-changed', loadWords);
  }, [userId, loadWords]);

  useEffect(() => {
    voiceCall.gender = user?.prefs?.voice || 'female';
  }, [user]);

  useEffect(
    () => () => {
      for (const t of timers.current.values()) clearTimeout(t);
    },
    [],
  );

  const logout = useCallback(async () => {
    stopSpeaking();
    try {
      await endReports();
      await api.post('/auth/logout');
    } catch {
      /* ignore network errors on logout */
    }
    setUser(null);
  }, []);

  const onIdle = useCallback(async () => {
    await logout();
    setSignedOutWhy('You were signed out after 30 minutes without activity, to keep your account safe.');
  }, [logout]);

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
      signedOutWhy,
      words,
      loadWords,
    }),
    [user, refreshUser, logout, booting, meta, metaError, loadMeta, notify, toasts, dismissToast, signedOutWhy, words, loadWords],
  );

  return (
    <AppContext.Provider value={value}>
      {children}
      {user ? <IdleGuard onIdle={onIdle} /> : null}
      {createPortal(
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
        </div>,
        document.body,
      )}
    </AppContext.Provider>
  );
}
