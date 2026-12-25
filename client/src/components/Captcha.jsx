import { useEffect, useRef, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { api } from '../lib/api.js';
import { solveCaptcha } from '../lib/captcha.js';
import { cn } from '../lib/utils.js';

const newAnswer = async () => solveCaptcha(await api.get('/auth/captcha'));

/** The captcha of a page: what its box shows, `missing`, which asks for the tick, and `post`, which sends a request with an answer nobody used before. */
export function useCaptcha(form) {
  const [state, setState] = useState('off'); // off, busy or ok
  const [problem, setProblem] = useState('');
  const box = useRef(null);
  const ready = useRef(null); // the answer made when the box was ticked

  useEffect(() => setProblem(''), [form]); // a message stays with the form it was for

  const tick = async () => {
    if (state === 'busy') return;
    setProblem('');
    ready.current = null;
    if (state === 'ok') {
      setState('off');
      return;
    }
    setState('busy');
    try {
      ready.current = newAnswer();
      await ready.current;
      setState('ok');
    } catch (err) {
      ready.current = null;
      setState('off');
      setProblem(err.message);
    }
  };

  const missing = () => {
    if (state !== 'off') return false;
    setProblem((reason) => reason || 'Tick this box first.');
    box.current?.focus();
    return true;
  };

  const post = async (path, body) => {
    const send = async () => {
      const answer = ready.current || newAnswer(); // after the first request the box stays ticked, but the answer is new
      ready.current = null;
      return api.post(path, { ...body, captcha: await answer });
    };
    try {
      return await send();
    } catch (err) {
      if (err.code !== 'captcha') throw err;
      return send(); // the page was open for so long that the answer ran out
    }
  };

  return { state, problem, box, tick, missing, post };
}

export function CaptchaBox({ captcha: { state, problem, box, tick } }) {
  return (
    <label className={cn('check-row', problem && 'is-bad')}>
      <input ref={box} type="checkbox" checked={state !== 'off'} onChange={tick} />
      <span className="check-box" aria-hidden="true">
        {state === 'busy' ? <Loader2 size={12} className="spin" /> : <Check size={12} />}
      </span>
      <span className="check-text">
        <strong>I’m not a robot</strong>
        <em role="status">{problem || { off: 'Tick the box to go on.', busy: 'Checking this browser…', ok: 'Checked, thank you.' }[state]}</em>
      </span>
    </label>
  );
}
