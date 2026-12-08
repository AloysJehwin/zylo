import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon.tsx';

/*
 * The console's own dropdown, date-and-time picker and tooltip. They replace the browser's
 * <select>, <input type="datetime-local"> and title="" popups so every popup on the page has the
 * console's look, in dark and light, with the page's theme tint.
 */

// ------------------------------------------------------------------ popover placement

const GAP = 6;
const EDGE = 8;

/**
 * Places a popup under its anchor (above when there is more room there), clamped to the window.
 * It follows the anchor while the page scrolls or resizes, and carries the page's --tint, which a
 * portal at the end of <body> would otherwise lose.
 */
function usePopover(anchor: RefObject<HTMLElement | null>, pop: RefObject<HTMLElement | null>, open: boolean, align: 'start' | 'end' = 'start', matchWidth = true) {
  const [style, setStyle] = useState<CSSProperties>({ position: 'fixed', top: 0, left: 0, visibility: 'hidden' });
  const place = useCallback(() => {
    const a = anchor.current;
    const p = pop.current;
    if (!a || !p) return;
    const r = a.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = p.offsetWidth;
    const h = p.offsetHeight;
    const below = vh - r.bottom - GAP - EDGE;
    const above = r.top - GAP - EDGE;
    const top = h <= below || below >= above ? r.bottom + GAP : Math.max(EDGE, r.top - GAP - h);
    const left = align === 'end' ? r.right - w : r.left;
    setStyle({
      position: 'fixed',
      top,
      left: Math.min(Math.max(EDGE, left), Math.max(EDGE, vw - w - EDGE)),
      minWidth: matchWidth ? r.width : undefined,
      maxHeight: Math.max(160, h <= below || below >= above ? below : above),
      '--tint': getComputedStyle(a).getPropertyValue('--tint') || undefined,
    } as CSSProperties);
  }, [anchor, pop, align, matchWidth]);
  useLayoutEffect(() => {
    if (!open) return;
    place();
    // A second pass once fonts and content have their final size.
    const raf = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, place]);
  return style;
}

/** Closes a popup on a press outside it and its anchor. */
function useOutsidePress(open: boolean, refs: RefObject<HTMLElement | null>[], onOutside: () => void) {
  const cb = useRef(onOutside);
  cb.current = onOutside;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!refs.some((r) => r.current?.contains(t))) cb.current();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
    // refs are stable objects
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

function Portal({ children }: { children: ReactNode }) {
  return typeof document === 'undefined' ? null : createPortal(children, document.body);
}

// ------------------------------------------------------------------ Select

export interface SelectOption<T extends string> {
  value: T;
  /** Shown in the field and the list; also what type-ahead matches. */
  label: string;
  /** A second, muted line in the list. */
  description?: ReactNode;
  disabled?: boolean;
}

/**
 * A dropdown in the console's style (select-only combobox with a listbox). Arrow keys, Home/End,
 * Enter, Escape and type-ahead work as in a native select. Name it with `labelledBy` (the id of a
 * visible label) or `label`.
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  id,
  labelledBy,
  label,
  invalid,
  className = 'input w-auto min-h-0 py-1 text-sm',
  align = 'start',
  chevron = 14,
}: {
  value: T;
  options: SelectOption<T>[];
  onChange(v: T): void;
  id?: string;
  labelledBy?: string;
  label?: string;
  invalid?: boolean;
  /** Classes for the closed field; defaults to a compact input. */
  className?: string;
  align?: 'start' | 'end';
  chevron?: number;
}) {
  const auto = useId();
  const btnId = id ?? `sel${auto}`;
  const listId = `${btnId}-list`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = options[selectedIndex];
  const style = usePopover(btn, list, open, align);

  const enabled = (i: number) => Boolean(options[i] && !options[i]!.disabled);
  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < options.length; i += dir) if (enabled(i)) return i;
    return from;
  };
  const first = () => step(-1, 1);
  const last = () => step(options.length, -1);

  const show = () => {
    setActive(enabled(selectedIndex) ? selectedIndex : first());
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  const pick = (i: number) => {
    const o = options[i];
    if (!o || o.disabled) return;
    if (o.value !== value) onChange(o.value);
    close();
  };
  useOutsidePress(open, [btn, list], () => close(false));

  useEffect(() => {
    if (open) list.current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, listId]);

  const typeAhead = (key: string): number | null => {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > 700 ? key.toLowerCase() : t.text + key.toLowerCase();
    t.at = now;
    // A first letter moves past the current option (so repeating it cycles); a longer prefix
    // may match the current one.
    const start = (open ? active : Math.max(0, selectedIndex)) + (t.text.length === 1 ? 1 : 0);
    for (let k = 0; k < options.length; k++) {
      const j = (start + k) % options.length;
      if (enabled(j) && options[j]!.label.toLowerCase().startsWith(t.text)) return j;
    }
    return null;
  };

  const onListKey = (e: KeyboardEvent) => {
    let next: number | null = null;
    switch (e.key) {
      case 'ArrowDown':
        next = step(active, 1);
        break;
      case 'ArrowUp':
        next = step(active, -1);
        break;
      case 'Home':
      case 'PageUp':
        next = first();
        break;
      case 'End':
      case 'PageDown':
        next = last();
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        pick(active);
        return;
      case 'Escape':
      case 'Tab':
        e.preventDefault();
        close();
        return;
      default:
        if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) next = typeAhead(e.key);
    }
    if (next !== null) {
      e.preventDefault();
      setActive(next);
    }
  };
  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      show();
    } else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Like a closed native select: typing picks the matching option without opening.
      const i = typeAhead(e.key);
      if (i !== null && options[i]!.value !== value) onChange(options[i]!.value);
    }
  };

  return (
    <>
      <button
        ref={btn}
        id={btnId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={labelledBy ? `${labelledBy} ${btnId}` : undefined}
        aria-label={labelledBy ? undefined : label}
        aria-invalid={invalid || undefined}
        className={`select-trigger ${className}`}
        onClick={() => (open ? close() : show())}
        onKeyDown={onButtonKey}
      >
        <span className="min-w-0 flex-1 truncate text-left">{selected?.label ?? 'Choose…'}</span>
        <Icon name="chevronDown" size={chevron} className={`select-chevron shrink-0 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <Portal>
          <ul
            ref={list}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-labelledby={labelledBy}
            aria-label={labelledBy ? undefined : label}
            aria-activedescendant={`${listId}-${active}`}
            className="pop listbox tinted"
            style={style}
            onKeyDown={onListKey}
          >
            {options.map((o, i) => (
              <li
                key={o.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={o.value === value}
                aria-disabled={o.disabled || undefined}
                data-active={i === active || undefined}
                className="option"
                onPointerMove={() => enabled(i) && i !== active && setActive(i)}
                onClick={() => pick(i)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{o.label}</span>
                  {o.description && <span className="option-desc">{o.description}</span>}
                </span>
                <Icon name="check" size={15} className="option-check shrink-0" />
              </li>
            ))}
          </ul>
        </Portal>
      )}
    </>
  );
}

// ------------------------------------------------------------------ DateTimeField

interface Parts {
  y: number;
  m: number; // 0-11
  d: number;
  hh: number;
  mm: number;
}

/** "2026-12-22T19:30" (the datetime-local format the forms already use) → parts. */
function parse(v: string): Parts | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  return { y: +m[1]!, m: +m[2]! - 1, d: +m[3]!, hh: +m[4]!, mm: +m[5]! };
}
const pad = (n: number) => String(n).padStart(2, '0');
function format(p: Parts): string {
  return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}T${pad(p.hh)}:${pad(p.mm)}`;
}
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
function addMonths(d: Date, n: number): Date {
  const t = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const days = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  return new Date(t.getFullYear(), t.getMonth(), Math.min(d.getDate(), days));
}

/** 0 = Sunday … 6 = Saturday, from the browser's locale when it says. */
const FIRST_DAY = (() => {
  try {
    const loc = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?(): { firstDay: number }; weekInfo?: { firstDay: number } };
    const info = loc.getWeekInfo?.() ?? loc.weekInfo;
    return info ? info.firstDay % 7 : 0;
  } catch {
    return 0;
  }
})();

const fieldFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const dayLabelFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const weekdayNarrow = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

/** Every quarter hour, plus the current time when it is between two of them. */
function timeSlots(current: Parts | null): { hh: number; mm: number }[] {
  const slots: { hh: number; mm: number }[] = [];
  for (let i = 0; i < 96; i++) slots.push({ hh: Math.floor(i / 4), mm: (i % 4) * 15 });
  if (current && current.mm % 15 !== 0) {
    slots.push({ hh: current.hh, mm: current.mm });
    slots.sort((a, b) => a.hh * 60 + a.mm - (b.hh * 60 + b.mm));
  }
  return slots;
}

/**
 * A date-and-time field with the console's own calendar and time list. `value` and `onChange`
 * use the "YYYY-MM-DDTHH:mm" local-time string of <input type="datetime-local">.
 */
export function DateTimeField({
  value,
  onChange,
  id,
  labelledBy,
  label,
  invalid,
  className = 'input w-auto min-h-0 py-1 text-sm',
}: {
  value: string;
  onChange(v: string): void;
  id?: string;
  labelledBy?: string;
  /** Accessible name when there is no visible label to point at. */
  label?: string;
  invalid?: boolean;
  className?: string;
}) {
  const auto = useId();
  const btnId = id ?? `dt${auto}`;
  const dialogId = `${btnId}-dialog`;
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLTableElement>(null);
  const times = useRef<HTMLDivElement>(null);
  const style = usePopover(btn, pop, open, 'start', false);
  const parts = parse(value);
  const selectedDate = parts ? new Date(parts.y, parts.m, parts.d) : null;
  const today = new Date();
  const [focusDay, setFocusDay] = useState<Date>(() => selectedDate ?? today);
  const moveFocus = useRef(false);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  useOutsidePress(open, [btn, pop], () => close(false));

  const show = () => {
    setFocusDay(selectedDate ?? new Date());
    moveFocus.current = true;
    setOpen(true);
  };

  // Focus the day button whenever keyboard navigation (or opening) moves the focused day.
  useEffect(() => {
    if (!open || !moveFocus.current) return;
    moveFocus.current = false;
    grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true });
  }, [open, focusDay]);
  // Centre the chosen time in the list when the picker opens.
  useLayoutEffect(() => {
    if (!open) return;
    const box = times.current;
    const on = box?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? box?.querySelector<HTMLElement>('[data-slot="19:00"]');
    if (!box || !on) return;
    // A column on wide screens, a sideways strip on phones.
    if (box.scrollWidth > box.clientWidth) box.scrollLeft = on.offsetLeft - box.clientWidth / 2 + on.offsetWidth / 2;
    else box.scrollTop = on.offsetTop - box.clientHeight / 2 + on.offsetHeight / 2;
  }, [open]);

  const viewYear = focusDay.getFullYear();
  const viewMonth = focusDay.getMonth();
  const weeks = useMemo(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const lead = (firstOfMonth.getDay() - FIRST_DAY + 7) % 7;
    const start = addDays(firstOfMonth, -lead);
    return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)));
  }, [viewYear, viewMonth]);
  const weekdays = weeks[0]!;
  const slots = useMemo(() => timeSlots(parts), [parts?.hh, parts?.mm]); // eslint-disable-line react-hooks/exhaustive-deps

  const chooseDay = (d: Date) => {
    setFocusDay(d);
    onChange(format({ y: d.getFullYear(), m: d.getMonth(), d: d.getDate(), hh: parts?.hh ?? 19, mm: parts?.mm ?? 0 }));
  };
  const chooseTime = (t: { hh: number; mm: number }) => {
    const d = selectedDate ?? focusDay;
    onChange(format({ y: d.getFullYear(), m: d.getMonth(), d: d.getDate(), ...t }));
    close();
  };
  const go = (d: Date) => {
    moveFocus.current = true;
    setFocusDay(d);
  };

  const onGridKey = (e: KeyboardEvent) => {
    const map: Record<string, () => Date> = {
      ArrowLeft: () => addDays(focusDay, -1),
      ArrowRight: () => addDays(focusDay, 1),
      ArrowUp: () => addDays(focusDay, -7),
      ArrowDown: () => addDays(focusDay, 7),
      PageUp: () => (e.shiftKey ? addMonths(focusDay, -12) : addMonths(focusDay, -1)),
      PageDown: () => (e.shiftKey ? addMonths(focusDay, 12) : addMonths(focusDay, 1)),
      Home: () => addDays(focusDay, -((focusDay.getDay() - FIRST_DAY + 7) % 7)),
      End: () => addDays(focusDay, 6 - ((focusDay.getDay() - FIRST_DAY + 7) % 7)),
    };
    const f = map[e.key];
    if (!f) return;
    e.preventDefault();
    go(f());
  };
  // A small focus trap: Tab cycles inside the open picker; Escape closes it.
  const onPopKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab' || !pop.current) return;
    const items = [...pop.current.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"])')];
    if (items.length === 0) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey && i <= 0) {
      e.preventDefault();
      items[items.length - 1]!.focus();
    } else if (!e.shiftKey && i === items.length - 1) {
      e.preventDefault();
      items[0]!.focus();
    }
  };

  const shown = parts ? fieldFmt.format(new Date(parts.y, parts.m, parts.d, parts.hh, parts.mm)) : 'Pick a date and time';
  return (
    <>
      <button
        ref={btn}
        id={btnId}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-labelledby={labelledBy ? `${labelledBy} ${btnId}` : undefined}
        aria-label={labelledBy ? undefined : label ? `${label}: ${shown}` : undefined}
        aria-invalid={invalid || undefined}
        className={`select-trigger ${className}`}
        onClick={() => (open ? close() : show())}
      >
        <Icon name="calendar" size={14} className="select-chevron shrink-0" />
        <span className={`tnum truncate text-left ${parts ? '' : 'text-[var(--t-faint)]'}`}>{shown}</span>
      </button>
      {open && (
        <Portal>
          <div ref={pop} id={dialogId} role="dialog" aria-label={`${label ?? 'Date and time'}: choose`} className="pop dtp tinted" style={style} onKeyDown={onPopKey}>
            <div className="dtp-cal">
              <div className="flex items-center justify-between gap-2 pb-2">
                <button type="button" className="dtp-nav" aria-label="Previous month" onClick={() => setFocusDay(addMonths(focusDay, -1))}>
                  <Icon name="chevronLeft" size={16} />
                </button>
                <p className="text-sm font-semibold" aria-live="polite">
                  {monthFmt.format(new Date(viewYear, viewMonth, 1))}
                </p>
                <button type="button" className="dtp-nav" aria-label="Next month" onClick={() => setFocusDay(addMonths(focusDay, 1))}>
                  <Icon name="chevronRight" size={16} />
                </button>
              </div>
              <table ref={grid} role="grid" className="dtp-grid" onKeyDown={onGridKey} aria-label={monthFmt.format(new Date(viewYear, viewMonth, 1))}>
                <thead>
                  <tr>
                    {weekdays.map((d) => (
                      <th key={d.getDay()} scope="col" abbr={weekdayFmt.format(d)}>
                        {weekdayNarrow.format(d)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {weeks.map((week, w) => (
                    <tr key={w}>
                      {week.map((d) => {
                        const inMonth = d.getMonth() === viewMonth;
                        const isSel = selectedDate !== null && sameDay(d, selectedDate);
                        const isFocus = sameDay(d, focusDay);
                        return (
                          <td key={d.getTime()} role="gridcell" aria-selected={isSel}>
                            <button
                              type="button"
                              tabIndex={isFocus ? 0 : -1}
                              aria-label={dayLabelFmt.format(d)}
                              aria-current={sameDay(d, today) ? 'date' : undefined}
                              aria-pressed={isSel}
                              data-outside={!inMonth || undefined}
                              className="dtp-day tnum"
                              onClick={() => chooseDay(d)}
                            >
                              {d.getDate()}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="dtp-side">
              <p className="px-1 pb-2 text-xs font-medium text-[var(--t-muted)]">Time</p>
              <div ref={times} className="dtp-times" role="group" aria-label="Time">
                {slots.map((t) => {
                  const on = parts !== null && parts.hh === t.hh && parts.mm === t.mm;
                  return (
                    <button key={`${t.hh}:${t.mm}`} type="button" data-slot={`${pad(t.hh)}:${pad(t.mm)}`} aria-pressed={on} className="dtp-time tnum" onClick={() => chooseTime(t)}>
                      {timeFmt.format(new Date(2000, 0, 1, t.hh, t.mm))}
                    </button>
                  );
                })}
              </div>
              <button type="button" className="btn btn-primary btn-sm mt-2 w-full" onClick={() => close()}>
                Done
              </button>
            </div>
          </div>
        </Portal>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Tip

/**
 * A small tooltip in the console's style, in place of the browser's title="" bubble. It shows on
 * hover (after a short pause) and on keyboard focus, and Escape hides it.
 */
export function Tip({ text, children, mono = false, className = '' }: { text: string; children: ReactNode; mono?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const tipId = useId();
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' });

  useLayoutEffect(() => {
    if (!open || !anchor.current || !tip.current) return;
    const r = anchor.current.getBoundingClientRect();
    const w = tip.current.offsetWidth;
    const h = tip.current.offsetHeight;
    const top = r.top - h - GAP >= EDGE ? r.top - h - GAP : r.bottom + GAP;
    const left = Math.min(Math.max(EDGE, r.left + r.width / 2 - w / 2), window.innerWidth - w - EDGE);
    setStyle({ position: 'fixed', top, left });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const hide = () => setOpen(false);
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && hide();
    window.addEventListener('scroll', hide, true);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', hide, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const showSoon = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(true), 350);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
    setStyle({ visibility: 'hidden' });
  };
  return (
    <span
      ref={anchor}
      className={`inline-flex ${className}`}
      onPointerEnter={(e) => e.pointerType === 'mouse' && showSoon()}
      onPointerLeave={hide}
      onFocus={(e) => (e.target as HTMLElement).matches(':focus-visible') && setOpen(true)}
      onBlur={hide}
    >
      {children}
      {open && (
        <Portal>
          <span ref={tip} id={tipId} role="tooltip" className={`tip ${mono ? 'font-mono tnum' : ''}`} style={style}>
            {text}
          </span>
        </Portal>
      )}
    </span>
  );
}
