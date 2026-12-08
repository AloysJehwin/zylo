import { lazy, Suspense, useId, useState } from 'react';
import { Icon } from './Icon.tsx';

const QrScanner = lazy(() => import('./QrScanner.tsx'));

/**
 * Read a Zylo code by camera or by pasting it. `prefix` filters unrelated QR codes. Codes only
 * carry data (signed proofs, sign-in text); nothing read here pairs or logs in a wallet.
 */
export function ScanOrPaste({
  label,
  prefix,
  onValue,
  placeholder,
  scanHint,
  defaultMode = 'paste',
  submitLabel = 'Read code',
}: {
  label: string;
  prefix: string | readonly string[];
  onValue(text: string): void;
  placeholder?: string;
  scanHint?: string;
  defaultMode?: 'scan' | 'paste';
  submitLabel?: string;
}) {
  const prefixes = typeof prefix === 'string' ? [prefix] : prefix;
  const [mode, setMode] = useState<'scan' | 'paste'>(defaultMode);
  const [text, setText] = useState('');
  const id = useId();

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={mode === 'paste' ? id : undefined} className="field-label mb-0">
          {label}
        </label>
        <div className="seg" role="group" aria-label="Input method">
          <button type="button" aria-pressed={mode === 'paste'} onClick={() => setMode('paste')} className="inline-flex items-center gap-1.5">
            <Icon name="copy" size={14} /> Paste
          </button>
          <button type="button" aria-pressed={mode === 'scan'} onClick={() => setMode('scan')} className="inline-flex items-center gap-1.5">
            <Icon name="camera" size={14} /> Camera
          </button>
        </div>
      </div>
      {mode === 'scan' ? (
        <Suspense fallback={<div className="skeleton aspect-square w-full max-w-[36rem] sm:aspect-[4/3]" />}>
          <QrScanner onResult={onValue} accept={(t) => prefixes.some((p) => t.trim().startsWith(p))} hint={scanHint} />
        </Suspense>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) onValue(text.trim());
          }}
        >
          <textarea
            id={id}
            className="input font-mono text-[0.8125rem]"
            rows={4}
            spellCheck={false}
            autoComplete="off"
            placeholder={placeholder ?? `${prefixes[0]}{…}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
            {submitLabel}
          </button>
        </form>
      )}
    </div>
  );
}
