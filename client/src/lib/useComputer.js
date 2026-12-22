import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

/** The computers BolBhai may use, checked every few seconds. `touched` is called whenever the user works on the cloud one. */
export function useComputer() {
  const [computer, setComputer] = useState({ online: false, info: null, mode: '', devices: [], cloud: null });
  const used = useRef(false); // the user worked on the cloud computer since the last check
  const reload = useCallback(async () => {
    const active = used.current;
    used.current = false;
    try {
      setComputer(await api.get(`/bridge/status${active ? '?active=1' : ''}`));
    } catch {
      /* the next check may work */
    }
  }, []);
  const touched = useCallback(() => {
    used.current = true;
  }, []);

  const starting = computer.cloud?.state === 'starting';
  useEffect(() => {
    reload();
    const timer = setInterval(reload, starting ? 2000 : 5000);
    return () => clearInterval(timer);
  }, [reload, starting]);

  return { computer, reload, touched };
}
