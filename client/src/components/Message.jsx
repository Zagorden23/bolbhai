import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, Feather, Loader2, Sparkles, Square, ThumbsDown, ThumbsUp, Volume2 } from 'lucide-react';
import Markdown from './Markdown.jsx';
import ToolCard from './ToolCard.jsx';
import { BrandName, LogoMark } from './Logo.jsx';
import { voiceCall, copyText, formatDuration, formatNumber, formatDateTime, linkTitles, speakText, stopSpeaking, stripMarkdown } from '../lib/utils.js';
import { modelName } from '../lib/models.js';
import { api } from '../lib/api.js';
import { useApp } from '../context/AppContext.jsx';

const MODE_LABEL = { chat: 'Chat', agent: 'Agent', research: 'Research', create: 'Create', guide: 'Guide', act: 'Act' };

export default function Message({ message, streaming = false, statusNote = '', onOpenArtifact }) {
  const { notify, meta } = useApp();
  const [copied, setCopied] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const speakingRef = useRef(false);
  speakingRef.current = speaking;
  const [rating, setRating] = useState(message.rating || 0);
  useEffect(() => () => { if (speakingRef.current) stopSpeaking(); }, []);

  if (message.role === 'user') {
    const attachments = message.attachments || [];
    return (
      <article className="msg msg-user">
        <div className="msg-user-inner">
          {attachments.length ? (
            <div className="msg-attachments">
              {attachments.map((a) => (
                <a key={a.id || a.assetId} className="msg-attach" href={a.url} target="_blank" rel="noopener noreferrer">
                  {a.kind === 'image' || String(a.mime || '').startsWith('image/') ? (
                    <img src={a.url} alt={a.name || 'attachment'} loading="lazy" />
                  ) : (
                    <span className="msg-attach-file">
                      <Feather size={14} />
                      {a.name || 'file'}
                    </span>
                  )}
                  {a.kind === 'image' ? <span className="msg-attach-name">{a.name}</span> : null}
                </a>
              ))}
            </div>
          ) : null}
          {message.content ? <div className="msg-user-text">{message.content}</div> : null}
        </div>
        <div className="msg-user-meta">
          {message.createdAt ? <span>{formatDateTime(message.createdAt)}</span> : null}
          {message.content ? (
            <button
              type="button"
              className="msg-mini-btn"
              onClick={async () => {
                const ok = await copyText(message.content);
                if (ok) {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }
              }}
              aria-label="Copy message"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
            </button>
          ) : null}
        </div>
      </article>
    );
  }

  const blocks = linkTitles(message.blocks?.length ? message.blocks : message.content ? [{ type: 'text', text: message.content }] : []);
  const lastBlock = blocks[blocks.length - 1];
  const showThinking = streaming && blocks.length === 0;
  const showWorking = streaming && blocks.length > 0 && (lastBlock?.type !== 'text' || Boolean(statusNote)); // new text clears the note
  const footerText = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n') || message.content || '';
  const usage = message.usage || {};
  const isError = message.status === 'error';
  const isStopped = message.status === 'stopped';
  const savedId = message.serverId || message.id;
  const canRate = message.status === 'done' && /^[0-9a-f]{24}$/.test(savedId);

  const rate = async (next) => {
    setRating(next);
    try {
      await api.patch(`/conversations/messages/${savedId}`, { rating: next });
      if (next === -1) notify('Thank you. Write what was wrong, and BolBhai does it better next time.');
    } catch (err) {
      setRating(rating);
      notify(err.message, 'error');
    }
  };

  const toggleSpeak = () => {
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
      return;
    }
    if (!footerText.trim()) return;
    const started = speakText(footerText, { onEnd: () => setSpeaking(false) });
    if (!started) {
      notify(voiceCall.on ? 'End the voice call first, then press Listen.' : 'Voice output is not supported in this browser.', 'warning');
      return;
    }
    setSpeaking(true);
  };

  return (
    <article className={`msg msg-assistant ${streaming ? 'is-streaming' : ''} ${isError ? 'is-error' : ''}`}>
      <div className="msg-avatar" aria-hidden="true">
        <LogoMark size={28} />
      </div>
      <div className="msg-assistant-body">
        <header className="msg-head">
          <span className="msg-author">
            <BrandName />
          </span>
          {message.mode ? <span className={`mode-chip mode-${message.mode}`}>{MODE_LABEL[message.mode] || message.mode}</span> : null}
          {message.model ? <span className="msg-model">{message.modelName || modelName(message.model, meta)}</span> : null}
          {isStopped ? <span className="pill pill-muted">Stopped</span> : null}
        </header>

        <div className="msg-blocks">
          {showThinking ? (
            <div className="thinking-card">
              <span className="thinking-orb">
                <Sparkles size={15} />
              </span>
              <div className="thinking-copy">
                <strong>{statusNote || 'Thinking it through…'}</strong>
                <span>{streaming && message.step ? `Step ${message.step}${message.maxSteps ? ` of ${message.maxSteps}` : ''}` : 'Connecting the right tools'}</span>
              </div>
              <span className="thinking-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </div>
          ) : null}

          {blocks.map((block, idx) => {
            if (block.type === 'text') {
              const isLast = idx === blocks.length - 1;
              return (
                <div key={`t-${idx}`} className="block-text">
                  <Markdown>{block.text || ''}</Markdown>
                  {streaming && isLast ? <span className="stream-caret" aria-hidden="true" /> : null}
                </div>
              );
            }
            if (block.type === 'tool') {
              const lists = blocks.filter((b) => b.name === block.name && b.display?.count).length;
              return <ToolCard key={block.id || `tool-${idx}`} block={block} live={streaming || message.status === 'streaming'} short={lists > 1} onOpenArtifact={onOpenArtifact} />;
            }
            if (block.type === 'error') {
              return (
                <div key={`e-${idx}`} className="block-error">
                  <AlertTriangle size={16} />
                  <div>
                    <strong>The run hit a snag</strong>
                    <p>{block.message || 'Something went wrong.'}</p>
                  </div>
                </div>
              );
            }
            return null;
          })}

          {showWorking ? (
            <div className="stream-status">
              <Loader2 size={14} className="spin" />
              <span>{statusNote || (lastBlock?.status === 'running' ? `${lastBlock.label || 'Tool'} is running…` : 'Putting it together…')}</span>
              {message.step ? <em>Step {message.step}{message.maxSteps ? ` / ${message.maxSteps}` : ''}</em> : null}
            </div>
          ) : null}
        </div>

        {!streaming ? (
          <footer className="msg-foot">
            <div className="msg-actions">
              {footerText.trim() ? (
                <>
                  <button
                    type="button"
                    className="msg-mini-btn"
                    onClick={async () => {
                      const ok = await copyText(footerText);
                      if (ok) {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      }
                    }}
                    title="Copy answer"
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                  <button type="button" className={`msg-mini-btn ${speaking ? 'is-active' : ''}`} onClick={toggleSpeak} title={speaking ? 'Stop reading' : 'Read aloud'}>
                    {speaking ? <Square size={12} /> : <Volume2 size={13} />}
                    {speaking ? 'Stop' : 'Listen'}
                  </button>
                </>
              ) : null}
              {canRate ? (
                <>
                  <button type="button" className={`msg-mini-btn ${rating === 1 ? 'is-active' : ''}`} onClick={() => rate(rating === 1 ? 0 : 1)} aria-pressed={rating === 1} title="Good answer: do it this way again">
                    <ThumbsUp size={13} />
                    Good
                  </button>
                  <button type="button" className={`msg-mini-btn ${rating === -1 ? 'is-active' : ''}`} onClick={() => rate(rating === -1 ? 0 : -1)} aria-pressed={rating === -1} title="Bad answer: do it another way next time">
                    <ThumbsDown size={13} />
                    Bad
                  </button>
                </>
              ) : null}
            </div>
            <div className="msg-stats">
              {message.durationMs ? <span>{formatDuration(message.durationMs)}</span> : null}
              {usage.totalTokens ? <span>{formatNumber(usage.totalTokens)} tokens</span> : null}
              {message.createdAt ? <span>{formatDateTime(message.createdAt)}</span> : null}
            </div>
          </footer>
        ) : null}
      </div>
    </article>
  );
}
