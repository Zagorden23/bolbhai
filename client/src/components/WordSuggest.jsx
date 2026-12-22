import { useMemo } from 'react';
import { complete, predict, train } from '../lib/predict.js';

/** Word suggestions under a text field, learned from the user's own `texts`. Tab reaches them, Enter picks one. */
export default function WordSuggest({ texts, value, onChange, inputRef }) {
  const model = useMemo(() => train(texts || []), [texts]);
  const words = useMemo(() => predict(model, value), [model, value]);
  if (!words.length) return null;
  return (
    <div className="word-suggest" role="group" aria-label="Word suggestions">
      {words.map((word) => (
        <button
          key={word}
          type="button"
          onClick={() => {
            onChange(complete(value, word));
            inputRef.current?.focus();
          }}
        >
          {word}
        </button>
      ))}
    </div>
  );
}
