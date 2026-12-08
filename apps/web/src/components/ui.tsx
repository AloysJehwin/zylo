import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Address } from 'viem';
import { addressUrl, network, txUrl } from '../lib/config.ts';
import { countdown, dateParts, shortAddress, shortHex } from '../lib/format.ts';
import { useCopy, useNow } from '../lib/hooks.tsx';
import { coverStyle, type ThemeId } from '../lib/themes.ts';
import { Icon, type IconName } from './Icon.tsx';
import { Tip } from './pickers.tsx';

export function CopyBlock({ label, text, hint }: { label?: string; text: string; hint?: ReactNode }) {
  const [copied, copy] = useCopy();
  const id = useId();
  return (
    <div className="min-w-0">
      {label && (
        <span id={id} className="mb-1.5 block text-[0.8125rem] font-medium text-[var(--t-muted)]">
          {label}
        </span>
      )}
      <div className="relative">
        <pre className="code-block pr-[5.5rem]" aria-labelledby={label ? id : undefined}>
          {text}
        </pre>
        <button type="button" className="btn btn-secondary btn-sm absolute right-2 top-2" onClick={() => copy('x', text)} aria-label={label ? `Copy ${label}` : 'Copy'}>
          <Icon name={copied ? 'check' : 'copy'} size={14} />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {hint && <p className="field-hint">{hint}</p>}
      <span className="sr-only" aria-live="polite">
        {copied ? 'Copied to clipboard' : ''}
      </span>
    </div>
  );
}

export function CopyInline({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, copy] = useCopy();
  return (
    <Tip text={copied ? 'Copied' : label}>
      <button
        type="button"
        onClick={() => copy('x', text)}
        className="inline-grid h-7 w-7 place-items-center rounded-full text-[var(--t-muted)] hover:bg-[var(--t-surface-2)] hover:text-[var(--t-fg)]"
        aria-label={label}
      >
        <Icon name={copied ? 'check' : 'copy'} size={14} />
        <span className="sr-only" aria-live="polite">
          {copied ? 'Copied' : ''}
        </span>
      </button>
    </Tip>
  );
}

export function AddressText({ address, chars = 4, link = true }: { address: Address | string; chars?: number; link?: boolean }) {
  const url = link ? addressUrl(address) : null;
  const text = <span className="font-mono tnum text-[0.92em]">{shortAddress(address, chars)}</span>;
  return (
    <Tip text={address} mono>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className="underline decoration-[var(--t-rule-strong)] hover:decoration-current">
          {text}
        </a>
      ) : (
        text
      )}
    </Tip>
  );
}

export function TxLink({ hash, children }: { hash: string; children?: ReactNode }) {
  const url = txUrl(hash);
  const label = children ?? <span className="font-mono">{shortHex(hash)}</span>;
  if (!url)
    return (
      <Tip text={hash} mono>
        <span>{label}</span>
      </Tip>
    );
  return (
    <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline hover:no-underline">
      {label}
      <Icon name="external" size={13} />
      <span className="sr-only">(opens {network.explorer?.replace('https://', '')})</span>
    </a>
  );
}

export function Countdown({ until, expiredText = 'now' }: { until: number; expiredText?: string }) {
  const now = useNow();
  const left = until - now;
  // Past a day a ticking clock is noise: "28 d 23 h" reads better than "695:57:48".
  return <span className="tnum">{left <= 0 ? expiredText : left > 86_400 ? humanLeft(left) : countdown(left)}</span>;
}

/** "in 2 d 4 h", "in 3 h 12 m", "in 4:05" — for payout and expiry hints. */
export function humanLeft(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return h ? `${d} d ${h} h` : `${d} d`;
  if (h > 0) return m ? `${h} h ${m} m` : `${h} h`;
  return countdown(s);
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <span aria-hidden="true" className={`skeleton block ${className}`} />;
}

export function Note({ tone, icon, children, className = '' }: { tone: 'ok' | 'bad' | 'warn' | 'info'; icon?: IconName; children: ReactNode; className?: string }) {
  const fallback: Record<string, IconName> = { ok: 'check', bad: 'alert', warn: 'alert', info: 'info' };
  return (
    <div className={`note note-${tone} flex gap-2.5 ${className}`} role={tone === 'bad' ? 'alert' : undefined}>
      <Icon name={icon ?? fallback[tone]!} size={17} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Accessible tabs (roving focus, arrow keys). */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  scope = '',
  variant = 'line',
}: {
  tabs: { id: T; label: ReactNode; icon?: IconName }[];
  value: T;
  onChange(id: T): void;
  label: string;
  /** keeps element ids unique when several tab sets share a page */
  scope?: string;
  variant?: 'line' | 'pill';
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const next = (i + dir + tabs.length) % tabs.length;
    const tab = tabs[next];
    if (!tab) return;
    onChange(tab.id);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className={variant === 'pill' ? 'seg max-w-full overflow-x-auto' : 'tab-list'}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          role="tab"
          type="button"
          id={`tab-${scope}${t.id}`}
          aria-selected={value === t.id}
          aria-controls={`panel-${scope}${t.id}`}
          tabIndex={value === t.id ? 0 : -1}
          className={variant === 'pill' ? 'inline-flex items-center gap-1.5' : 'tab inline-flex items-center gap-2'}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.icon && <Icon name={t.icon} size={15} />}
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, children, scope = '', className = 'pt-5' }: { id: string; children: ReactNode; scope?: string; className?: string }) {
  return (
    <div role="tabpanel" id={`panel-${scope}${id}`} aria-labelledby={`tab-${scope}${id}`} className={className}>
      {children}
    </div>
  );
}

/** A small pill group of toggle buttons (filters, Upcoming / Past). */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: { id: T; label: ReactNode }[]; value: T; onChange(id: T): void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Number that briefly takes the accent colour when it changes (live counters). */
export function LiveNumber({ value, className = '' }: { value: bigint | number | string; className?: string }) {
  const [flash, setFlash] = useState(0);
  const prev = useRef(value);
  useEffect(() => {
    if (prev.current !== value) {
      prev.current = value;
      setFlash((f) => f + 1);
    }
  }, [value]);
  return (
    <span key={flash} className={`tnum ${flash ? 'count-flash' : ''} ${className}`}>
      {String(value)}
    </span>
  );
}

export function DateChip({ at, className = '' }: { at: number; className?: string }) {
  const p = dateParts(at);
  return (
    <span className={`date-chip ${className}`} aria-hidden="true">
      <span>{p.month}</span>
      <span>{p.day}</span>
    </span>
  );
}

/** A soft two-colour disc derived from the address bytes (no external avatars). */
export function Avatar({ address, size = 28 }: { address: string; size?: number }) {
  const hex = address.toLowerCase().replace(/^0x/, '').padEnd(12, '0');
  const h1 = parseInt(hex.slice(0, 3), 16) % 360;
  const h2 = (h1 + 40 + (parseInt(hex.slice(3, 5), 16) % 120)) % 360;
  return (
    <span
      aria-hidden="true"
      className="inline-block shrink-0 rounded-full ring-1 ring-[var(--t-rule-strong)]"
      style={{ width: size, height: size, background: `radial-gradient(circle at 30% 25%, hsl(${h1} 85% 72%), hsl(${h2} 70% 46%))` }}
    />
  );
}

export function Cover({ theme, seed, title, className = '', rounded = 'rounded-[var(--t-radius)]' }: { theme: ThemeId; seed: number; title?: string; className?: string; rounded?: string }) {
  return (
    <div className={`@container relative overflow-hidden ${rounded} ${className}`} style={coverStyle(theme, seed)} aria-hidden="true">
      {title && (
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/55 to-transparent p-4 pt-12">
          <p className="display line-clamp-3 text-[clamp(1.25rem,4.2cqi,2rem)] text-white [text-shadow:0_1px_12px_rgb(0_0_0/0.35)]">{title}</p>
        </div>
      )}
    </div>
  );
}

export function Stat({ label, value, hint, icon }: { label: string; value: ReactNode; hint?: ReactNode; icon?: IconName }) {
  return (
    <div className="min-w-0 rounded-[var(--t-radius-sm)] bg-[var(--t-surface)] p-3.5 ring-1 ring-[var(--t-rule)]">
      <p className="flex items-center gap-1.5 text-[0.8125rem] text-[var(--t-muted)]">
        {icon && <Icon name={icon} size={14} />}
        {label}
      </p>
      <p className="mt-1 truncate text-xl font-semibold tracking-tight">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-[var(--t-muted)]">{hint}</p>}
    </div>
  );
}

export function Empty({ icon = 'calendar', title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-[var(--t-radius)] border border-dashed border-[var(--t-rule-strong)] px-6 py-12 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-full bg-[var(--t-surface-2)] text-[var(--t-muted)]">
        <Icon name={icon} size={22} />
      </span>
      <p className="mt-4 font-semibold">{title}</p>
      {children && <div className="mt-1 max-w-sm text-sm text-[var(--t-muted)]">{children}</div>}
    </div>
  );
}

/** Right-side sheet for quick previews. Escape or the backdrop closes it; focus moves in and back. */
export function Sheet({ open, onClose, label, children }: { open: boolean; onClose(): void; label: string; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} aria-hidden="true" />
      <div ref={panel} className="sheet tinted outline-none" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        {children}
      </div>
    </>
  );
}

/** Modal dialog (styled <dialog>) used for destructive confirmations. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  onConfirm,
  onClose,
  danger = false,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm(): void;
  onClose(): void;
  danger?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="modal" aria-labelledby={titleId} onClose={onClose} onCancel={onClose}>
      <div className="p-5">
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        <div className="mt-2 text-sm text-[var(--t-muted)]">{children}</div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-secondary" onClick={onClose} autoFocus>
            Keep it
          </button>
          <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
