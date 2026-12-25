import { useCallback, useEffect, useState } from 'react';
import Modal from './Modal.jsx';
import { api } from '../lib/api.js';

export const IDLE_MS = 30 * 60 * 1000; // the server enforces the same limit (SESSION_IDLE_MS)
const WARN_MS = 60 * 1000;
const KEY = 'bb:last-active'; // shared, so work in one tab keeps the others signed in

let report = null; // the last one sent
let leaving = false;

/** For signing out. The answer to a report renews the session, so a late one would sign the user in again. */
export function endReports() {
  leaving = true;
  return report;
}

/** Signs the user out after 30 minutes without a click, key press, touch or movement. Warns in the last minute. */
export default function IdleGuard({ onIdle }) {
  const [secondsLeft, setSecondsLeft] = useState(null);

  useEffect(() => {
    let last = Date.now();
    let reported = 0;
    let over = false;
    leaving = false;
    const lastActive = () => {
      try {
        return Math.max(last, Number(localStorage.getItem(KEY)) || 0);
      } catch {
        return last; // storage is blocked: this tab counts alone
      }
    };
    const check = () => {
      if (over) return;
      const left = IDLE_MS - (Date.now() - lastActive());
      if (left <= 0) {
        over = true;
        onIdle();
      } else setSecondsLeft(left <= WARN_MS ? Math.ceil(left / 1000) : null);
    };
    const active = (event) => {
      if (event && !event.isTrusted && event.type !== 'bb:activity') return; // clicks made by the AI cursor
      if (Date.now() - last < 1000 && event) return;
      check(); // a laptop that wakes up is past the limit before the first movement arrives
      if (over) return;
      last = Date.now();
      try {
        localStorage.setItem(KEY, String(last));
      } catch {
        /* storage is blocked */
      }
      setSecondsLeft(null);
      if (leaving || last - reported < 60_000) return;
      reported = last;
      report = api.post('/auth/activity').catch(() => {});
    };

    // Opening the page is activity, whatever an earlier visit left behind.
    try {
      localStorage.setItem(KEY, String(last));
    } catch {
      /* storage is blocked */
    }
    active();
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove', 'bb:activity'];
    for (const name of events) window.addEventListener(name, active, { passive: true, capture: true });
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, 1000);
    return () => {
      for (const name of events) window.removeEventListener(name, active, { capture: true });
      document.removeEventListener('visibilitychange', check);
      clearInterval(timer);
    };
  }, [onIdle]);

  // Any click, key press or movement already counts; the button is there for clarity.
  const stay = useCallback(() => window.dispatchEvent(new Event('bb:activity')), []);
  return (
    <Modal
      open={secondsLeft !== null}
      onClose={stay}
      title="Are you still there?"
      size="sm"
      footer={
        <button type="button" className="btn btn-primary" onClick={stay} data-autofocus>
          Stay signed in
        </button>
      }
    >
      <p className="confirm-text">
        Nothing has happened here for a while. To keep your account safe, you will be signed out in {secondsLeft} seconds.
      </p>
    </Modal>
  );
}
