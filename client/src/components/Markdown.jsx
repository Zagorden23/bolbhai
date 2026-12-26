import { Children, isValidElement, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../lib/utils.js';

function nodeText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (isValidElement(node)) return nodeText(node.props?.children);
  return '';
}

function PreBlock({ children }) {
  const [copied, setCopied] = useState(false);
  const child = Children.toArray(children)[0];
  const codeEl = isValidElement(child) ? child : null;
  const className = codeEl?.props?.className || '';
  const language = /language-([\w+#-]+)/.exec(className)?.[1] || '';
  const text = nodeText(children).replace(/\n$/, '');

  const onCopy = async () => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div className="code-block">
      <div className="code-block-head">
        <span className="code-lang">{language || 'code'}</span>
        <button type="button" className="code-copy" onClick={onCopy} aria-label="Copy code">
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

// Links that start something on a phone. The phone asks its user before it calls or sends anything.
const PHONE_LINK = /^(tel:|sms:|facetime:|shortcuts:\/\/run-shortcut\?)/i;
const allowedUrl = (url) => (PHONE_LINK.test(url) ? url : defaultUrlTransform(url));

const components = {
  pre: PreBlock,
  a: ({ node, ...props }) => <a {...props} target={PHONE_LINK.test(props.href) ? undefined : '_blank'} rel="noopener noreferrer" />,
  table: ({ node, ...props }) => (
    <div className="table-wrap">
      <table {...props} />
    </div>
  ),
};

/** Writes the product name in bold italic, except inside code, URLs, links and longer words. */
const brandify = (text) =>
  text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/[^\s)>\]]+)/)
    .map((part, i) => (i % 2 ? part : part.replace(/(?<![\w*@/.-])BolBhai(?![\w*@/-]|\.\w)/g, '***BolBhai***')))
    .join('');

export default function Markdown({ children, className = '' }) {
  return (
    <div className={`markdown ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { ignoreMissing: true, detect: false }]]} components={components} urlTransform={allowedUrl}>
        {brandify(String(children || ''))}
      </ReactMarkdown>
    </div>
  );
}
