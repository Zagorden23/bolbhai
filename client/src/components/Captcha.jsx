import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, RefreshCw } from 'lucide-react';
import Modal from './Modal.jsx';
import { api } from '../lib/api.js';
import { cn } from '../lib/utils.js';

/** The captcha of a page: what its box shows, the window behind it, `missing`, which asks for the tick, and `post`, which sends a request with the pass for a solved puzzle. */
export function useCaptcha(form) {
  const [pass, setPass] = useState('');
  const [open, setOpen] = useState(null); // while the window is open: { done }
  const [problem, setProblem] = useState('');
  const box = useRef(null);

  useEffect(() => setProblem(''), [form]); // a message stays with the form it was for

  /** Opens the window and waits for the pass, which is empty when the window was closed. */
  const solve = () =>
    new Promise((resolve) => {
      setProblem('');
      setOpen({
        done: (got) => {
          setOpen(null);
          setPass(got);
          box.current?.focus();
          resolve(got);
        },
      });
    });

  const tick = () => pass || solve();

  const missing = () => {
    if (pass) return false;
    setProblem('Tick this box first.');
    box.current?.focus();
    return true;
  };

  const post = async (path, body) => {
    const send = (captcha) => api.post(path, { ...body, captcha });
    try {
      return await send(pass);
    } catch (err) {
      if (err.code !== 'captcha') throw err;
    }
    const fresh = await solve(); // the pass is used up, or the page was open for too long
    if (!fresh) throw new Error('Solve the puzzle to go on.');
    return send(fresh);
  };

  return { pass, open, problem, box, tick, missing, post };
}

export function CaptchaBox({ captcha: { pass, problem, box, tick } }) {
  return (
    <label className={cn('check-row', problem && 'is-bad')}>
      <input ref={box} type="checkbox" checked={Boolean(pass)} onChange={tick} />
      <span className="check-box" aria-hidden="true">
        <Check size={12} />
      </span>
      <span className="check-text">
        <strong>I’m not a robot</strong>
        <em role="status">{problem || (pass ? 'Checked, thank you.' : 'Tick the box to go on.')}</em>
      </span>
    </label>
  );
}

/** The window with the puzzle. Keep it outside the forms of the page: React would take its submit for theirs. */
export function CaptchaPuzzle({ done }) {
  const [kind, setKind] = useState('pictures'); // or words, for people who cannot see the pictures
  const [round, setRound] = useState(0);
  const [puzzle, setPuzzle] = useState(null);
  const [answer, setAnswer] = useState(''); // the numbers of the chosen pictures in order, or what was typed
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let old = false;
    const load = async () => {
      let next = null;
      try {
        next = await api.get(`/auth/captcha?kind=${kind}`);
      } catch (err) {
        if (!old) setNote(err.message);
      }
      if (old) return;
      setPuzzle(next);
      setBusy(false);
    };
    setBusy(true);
    setAnswer('');
    load();
    return () => {
      old = true;
    };
  }, [kind, round]);

  const change = (next) => {
    setAnswer(next);
    setNote('');
  };
  const pick = (i) => change(answer.includes(i) ? answer.replace(i, '') : [...answer, i].sort().join(''));

  const verify = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { pass } = await api.post('/auth/captcha', { id: puzzle.id, answer: answer.trim() });
      done(pass);
    } catch (err) {
      setNote(err.message);
      if (err.code === 'puzzle') setRound((n) => n + 1); // each puzzle can be tried once
      else setBusy(false);
    }
  };

  let [title, hint] = ['I’m not a robot', 'One moment…'];
  if (puzzle?.image) [title, hint] = [`Select all pictures with ${puzzle.thing}`, 'Choose them all, then press Verify.'];
  if (puzzle?.question) [title, hint] = [puzzle.question, 'Type the answer as a number.'];

  return (
    <Modal
      size="sm"
      title={title}
      subtitle={
        <span role="status" className={cn(note && 'puzzle-note')}>
          {note || hint}
        </span>
      }
      onClose={() => done('')}
      footer={
        <>
          <button
            type="button"
            className="icon-btn"
            aria-label="New puzzle"
            title="New puzzle"
            disabled={busy}
            onClick={() => {
              setNote('');
              setRound((n) => n + 1);
            }}
          >
            <RefreshCw size={17} />
          </button>
          <button
            type="button"
            className="link-btn puzzle-other"
            onClick={() => {
              setNote('');
              setKind(kind === 'words' ? 'pictures' : 'words');
            }}
          >
            {kind === 'words' ? 'Use pictures' : 'I can’t see the pictures'}
          </button>
          <button type="submit" form="captcha-puzzle" className="btn btn-primary" disabled={busy || !answer}>
            {busy ? <Loader2 size={15} className="spin" /> : <Check size={15} />}
            Verify
          </button>
        </>
      }
    >
      <form id="captcha-puzzle" onSubmit={verify}>
        {puzzle?.question && (
          <input
            key={puzzle.id}
            className="input"
            autoFocus
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            aria-label={title}
            value={answer}
            onChange={(e) => change(e.target.value)}
          />
        )}
        {(puzzle?.image || (busy && !puzzle)) && (
          <div className={cn('puzzle', busy && 'is-busy')} role="group" aria-label={title}>
            {Array.from({ length: 9 }, (_, i) =>
              puzzle ? (
                <button
                  key={i}
                  type="button"
                  aria-label={`Picture ${i + 1}`}
                  aria-pressed={answer.includes(i)}
                  style={{ backgroundImage: `url(${puzzle.image})`, backgroundPosition: `${(i % 3) * 49.5 + 0.5}% ${Math.floor(i / 3) * 49.5 + 0.5}%` }}
                  onClick={() => !busy && pick(i)}
                >
                  {answer.includes(i) && <Check size={24} />}
                </button>
              ) : (
                <span key={i} className="skeleton" />
              ),
            )}
          </div>
        )}
      </form>
    </Modal>
  );
}
