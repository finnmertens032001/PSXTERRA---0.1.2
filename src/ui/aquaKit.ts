/**
 * Reusable Aero / Technozen / Dark Glass UI component builders.
 * Foundation for all current PSX Terra screens and future interfaces
 * (3D Earth globe selector, location search, inventory, crafting, survival HUD).
 */

import { createAqIcon, type AqIconName } from './icons';

export type AqButtonVariant =
  | 'aqua'
  | 'silver'
  | 'seafoam'
  | 'danger'
  | 'dangerSolid'
  | 'active';

export type AqButtonSize = 'xs' | 'sm' | 'md' | 'lg';

export interface AqButtonOptions {
  variant?: AqButtonVariant;
  size?: AqButtonSize;
  icon?: AqIconName;
  iconSize?: number;
  title?: string;
  extraClass?: string;
  onClick?: () => void;
}

const VARIANT_CLASS: Record<AqButtonVariant, string> = {
  aqua: 'aq-btn-aqua',
  silver: 'aq-btn-silver',
  seafoam: 'aq-btn-seafoam',
  danger: 'aq-btn-danger',
  dangerSolid: 'aq-btn-danger-solid',
  active: 'aq-btn-active',
};

const SIZE_CLASS: Record<AqButtonSize, string> = {
  xs: 'aq-btn-xs',
  sm: 'aq-btn-sm',
  md: '',
  lg: 'aq-btn-lg',
};

export function createAqButton(label: string, opts: AqButtonOptions = {}): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  const variant = opts.variant ?? 'silver';
  const size = opts.size ?? 'md';
  btn.className = ['aq-btn', VARIANT_CLASS[variant], SIZE_CLASS[size], opts.extraClass ?? '']
    .filter(Boolean)
    .join(' ');
  if (opts.title) btn.title = opts.title;

  if (opts.icon) {
    btn.appendChild(createAqIcon(opts.icon, opts.iconSize ?? (size === 'xs' ? 11 : size === 'sm' ? 12 : 14)));
  }
  const span = document.createElement('span');
  span.textContent = label;
  btn.appendChild(span);

  if (opts.onClick) btn.addEventListener('click', opts.onClick);
  return btn;
}

export function setAqButtonVariant(btn: HTMLButtonElement, variant: AqButtonVariant): void {
  for (const cls of Object.values(VARIANT_CLASS)) {
    btn.classList.remove(cls);
  }
  btn.classList.add(VARIANT_CLASS[variant]);
}

export interface AqTitleBarOptions {
  title: string;
  icon?: AqIconName;
  leftSlot?: HTMLElement;
  onClose?: () => void;
  closeLabel?: string;
  rightSlot?: HTMLElement;
}

/**
 * Centered Aero/Technozen glass title bar with zero Mac traffic-light orbs
 * and a crisp rounded-glass close button on the right when closable.
 */
export function createAqTitleBar(opts: AqTitleBarOptions): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'aq-titlebar';

  const left = document.createElement('div');
  left.className = 'aq-titlebar-left';
  if (opts.leftSlot) left.appendChild(opts.leftSlot);

  const center = document.createElement('div');
  center.className = 'aq-titlebar-center';
  if (opts.icon) {
    center.appendChild(createAqIcon(opts.icon, 13, 'aq-ink-accent'));
  }
  const titleEl = document.createElement('span');
  titleEl.className = 'aq-titlebar-title truncate';
  titleEl.textContent = opts.title;
  center.appendChild(titleEl);

  const right = document.createElement('div');
  right.className = 'aq-titlebar-right';
  if (opts.rightSlot) right.appendChild(opts.rightSlot);
  if (opts.onClose) {
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aq-win-close';
    closeBtn.setAttribute('aria-label', opts.closeLabel ?? 'Close');
    closeBtn.appendChild(createAqIcon('close', 11));
    closeBtn.addEventListener('click', opts.onClose);
    right.appendChild(closeBtn);
  }

  bar.append(left, center, right);
  return bar;
}

export function createAqBadge(
  text: string,
  tone: 'info' | 'warn' | 'ok' | 'gold' = 'info',
): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = `aq-badge aq-badge-${tone}`;
  el.textContent = text;
  return el;
}
