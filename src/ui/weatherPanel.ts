/**
 * Hidden Aqua Retro-Futurism Weather Selector toggled with [P].
 * Mirrors the Biome Teleport panel styling.
 * Deliberately omitted from menus and permanent HUD hints.
 */

import {
  WEATHER_MODE_OPTIONS,
  type ActiveWeatherKind,
  type WeatherMode,
} from '../world/weather';
import { createAqButton, createAqTitleBar } from './aquaKit';

export interface WeatherPanelCallbacks {
  onSelectMode: (mode: WeatherMode) => void;
  onIntensityChange: (intensity01: number) => void;
  onTriggerThunder: () => void;
  onOpenChange?: (open: boolean) => void;
}

export interface WeatherPanelSyncState {
  mode: WeatherMode;
  activeKind: ActiveWeatherKind;
  intensityTarget: number;
  precipAmount: number;
  localSnowFactor: number;
  windSpeed: number;
  wetness: number;
}

function fmtKind(kind: ActiveWeatherKind): string {
  switch (kind) {
    case 'clear':
      return 'Clear';
    case 'light_rain':
      return 'Light Rain';
    case 'rain':
      return 'Moderate Rain';
    case 'heavy_rain':
      return 'Heavy Rain';
    case 'snow':
      return 'Snow';
    case 'distant_thunder':
      return 'Far Thunder';
    case 'thunderstorm':
      return 'Heavy Storm';
  }
}

export class WeatherPanel {
  private readonly panel: HTMLElement;
  private readonly statusLineEl: HTMLElement;
  private readonly metaLineEl: HTMLElement;
  private readonly sliderEl: HTMLInputElement;
  private readonly intensityValEl: HTMLElement;
  private readonly modeBtns = new Map<
    WeatherMode,
    { btn: HTMLButtonElement; nameEl: HTMLElement; subEl: HTMLElement }
  >();
  private readonly cb: WeatherPanelCallbacks;
  private readonly onWindowKeyDown: (e: KeyboardEvent) => void;
  private open = false;

  constructor(root: HTMLElement, cb: WeatherPanelCallbacks) {
    this.cb = cb;

    this.panel = document.createElement('div');
    this.panel.id = 'weather-selector-panel';
    this.panel.className =
      'aq-window-compact aq-enter pointer-events-auto fixed right-3 top-14 z-30 hidden max-h-[calc(100dvh-68px)] w-[294px] max-w-[calc(100vw-24px)] flex-col text-[11px]';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-label', 'Weather Selector');

    const stop = (e: Event) => e.stopPropagation();
    this.panel.addEventListener('click', stop);
    this.panel.addEventListener('mousedown', stop);
    this.panel.addEventListener('pointerdown', stop);
    this.panel.addEventListener('wheel', stop);
    this.panel.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        this.setOpen(false);
      }
      e.stopPropagation();
    });
    this.panel.addEventListener('keyup', stop);

    // Centered glossy glass title bar
    this.panel.appendChild(
      createAqTitleBar({
        title: 'Weather [P]',
        icon: 'cloud',
        onClose: () => this.setOpen(false),
        closeLabel: 'Close weather selector',
      }),
    );

    // Live readout bar
    const readoutWrap = document.createElement('div');
    readoutWrap.className = 'border-b aq-divider px-2.5 pt-2.5 pb-2';

    const readoutBox = document.createElement('div');
    readoutBox.className = 'aq-well flex flex-col gap-0.5 px-2.5 py-2';
    this.statusLineEl = document.createElement('div');
    this.statusLineEl.className = 'aq-readout flex items-center justify-between text-[10.5px] font-bold';
    this.statusLineEl.textContent = 'Clear · Dry';
    this.metaLineEl = document.createElement('div');
    this.metaLineEl.className = 'aq-readout aq-ink-muted text-[9.5px]';
    this.metaLineEl.textContent = 'Wind 0.7 · Wet 0%';
    readoutBox.append(this.statusLineEl, this.metaLineEl);
    readoutWrap.appendChild(readoutBox);
    this.panel.appendChild(readoutWrap);

    // Mode buttons
    const list = document.createElement('div');
    list.className = 'aq-scroll flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2';

    for (const opt of WEATHER_MODE_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.mode = opt.id;
      btn.className =
        'aq-focus aq-card aq-card-interactive flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left';
      btn.addEventListener('click', () => this.cb.onSelectMode(opt.id));

      const left = document.createElement('div');
      left.className = 'flex min-w-0 items-center gap-2';

      const swatch = document.createElement('span');
      swatch.className =
        'h-3.5 w-3.5 shrink-0 rounded-[4px] border border-white/55 shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_1px_2px_rgba(0,0,0,0.28)]';
      swatch.style.backgroundColor = opt.swatchHex;

      const textWrap = document.createElement('div');
      textWrap.className = 'flex min-w-0 flex-col';

      const nameEl = document.createElement('span');
      nameEl.className = 'aq-ink-strong font-semibold';
      nameEl.textContent = opt.label;

      const subEl = document.createElement('span');
      subEl.className = 'aq-ink-muted truncate text-[9.5px]';
      subEl.textContent = opt.subtitle;

      textWrap.append(nameEl, subEl);
      left.append(swatch, textWrap);
      btn.appendChild(left);
      this.modeBtns.set(opt.id, { btn, nameEl, subEl });
      list.appendChild(btn);
    }

    this.panel.appendChild(list);

    // Intensity slider + instant thunder trigger
    const footer = document.createElement('div');
    footer.className = 'aq-pane-tint flex flex-col gap-2 border-t aq-divider px-2.5 py-2.5';

    const sliderRow = document.createElement('div');
    sliderRow.className = 'flex items-center justify-between text-[10px] font-semibold';
    const sliderLabel = document.createElement('span');
    sliderLabel.className = 'aq-section-label';
    sliderLabel.textContent = 'Intensity';
    this.intensityValEl = document.createElement('span');
    this.intensityValEl.className = 'aq-readout text-[10px] font-bold';
    this.intensityValEl.textContent = '75%';
    sliderRow.append(sliderLabel, this.intensityValEl);

    this.sliderEl = document.createElement('input');
    this.sliderEl.type = 'range';
    this.sliderEl.min = '25';
    this.sliderEl.max = '100';
    this.sliderEl.step = '5';
    this.sliderEl.value = '75';
    this.sliderEl.className = 'aq-slider';
    this.sliderEl.addEventListener('input', () => {
      const pct = Number(this.sliderEl.value);
      this.intensityValEl.textContent = `${pct}%`;
      this.cb.onIntensityChange(pct / 100);
    });

    const thunderBtn = createAqButton('Trigger Thunder', {
      variant: 'aqua',
      size: 'xs',
      icon: 'thunder',
      extraClass: 'w-full justify-center',
      onClick: () => this.cb.onTriggerThunder(),
    });

    footer.append(sliderRow, this.sliderEl, thunderBtn);
    this.panel.appendChild(footer);

    root.appendChild(this.panel);

    this.onWindowKeyDown = (e) => {
      if (this.open && e.code === 'Escape') {
        e.preventDefault();
        this.setOpen(false);
      }
    };
    window.addEventListener('keydown', this.onWindowKeyDown);
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.panel.classList.toggle('hidden', !open);
    this.panel.classList.toggle('flex', open);
    this.cb.onOpenChange?.(open);
  }

  toggle(): boolean {
    this.setOpen(!this.open);
    return this.open;
  }

  syncState(state: WeatherPanelSyncState): void {
    // Highlight selected mode with theme active jewel state
    for (const [id, refs] of this.modeBtns) {
      const active = id === state.mode;
      refs.btn.className = active
        ? 'aq-focus aq-btn-active flex w-full cursor-pointer items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left transition-[filter,transform] duration-100 hover:brightness-105'
        : 'aq-focus aq-card aq-card-interactive flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left';
      refs.nameEl.className = active ? 'font-bold text-current' : 'aq-ink-strong font-semibold';
      refs.subEl.className = active
        ? 'truncate text-[9.5px] text-current opacity-85'
        : 'aq-ink-muted truncate text-[9.5px]';
    }

    const pct = Math.round(state.intensityTarget * 100);
    if (document.activeElement !== this.sliderEl) {
      this.sliderEl.value = String(pct);
    }
    this.intensityValEl.textContent = `${pct}%`;

    const snowPct = Math.round(state.localSnowFactor * 100);
    let precipText = 'Dry';
    if (state.precipAmount > 0.04) {
      if (state.localSnowFactor >= 0.85) precipText = 'Snow';
      else if (state.localSnowFactor <= 0.15) precipText = 'Rain';
      else precipText = `Sleet (${snowPct}% snow)`;
    }

    this.statusLineEl.textContent = `${fmtKind(state.activeKind)} · ${precipText}`;
    this.metaLineEl.textContent = `Wind ${state.windSpeed.toFixed(1)} · Wet ${Math.round(state.wetness * 100)}%`;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onWindowKeyDown);
    this.panel.remove();
  }
}
