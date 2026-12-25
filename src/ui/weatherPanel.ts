/**
 * Hidden PSX-styled Weather Selector toggled with [P].
 * Mirrors the Biome Teleport panel styling with zero backdrop-filter blur.
 * Deliberately omitted from menus and permanent HUD hints.
 */

import {
  WEATHER_MODE_OPTIONS,
  type ActiveWeatherKind,
  type WeatherMode,
} from '../world/weather';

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
  private readonly modeBtns = new Map<WeatherMode, HTMLButtonElement>();
  private readonly cb: WeatherPanelCallbacks;
  private readonly onWindowKeyDown: (e: KeyboardEvent) => void;
  private open = false;

  constructor(root: HTMLElement, cb: WeatherPanelCallbacks) {
    this.cb = cb;

    this.panel = document.createElement('div');
    this.panel.id = 'weather-selector-panel';
    this.panel.className =
      'pointer-events-auto fixed right-3 top-14 z-30 hidden max-h-[82vh] w-[288px] max-w-[92vw] flex-col border border-[#6e644f] bg-[#171511]/95 text-[11px] text-[#dcd4c0] shadow-lg';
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

    // Header
    const header = document.createElement('div');
    header.className =
      'flex items-center justify-between border-b border-[#4a4335] bg-[#1e1b15] px-2.5 py-2';
    const title = document.createElement('span');
    title.className = 'font-bold uppercase tracking-wider text-[#e8be78]';
    title.textContent = 'Weather [P]';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Close weather selector');
    closeBtn.className =
      'cursor-pointer border border-[#544d3e] bg-[#221f19] px-1.5 py-0 text-[12px] leading-tight text-[#d8d0be] hover:bg-[#312c22]';
    closeBtn.addEventListener('click', () => this.setOpen(false));
    header.append(title, closeBtn);
    this.panel.appendChild(header);

    // Live readout bar
    const readoutBox = document.createElement('div');
    readoutBox.className =
      'flex flex-col gap-1 border-b border-[#3b362b] bg-[#12100d] px-2.5 py-2';
    this.statusLineEl = document.createElement('div');
    this.statusLineEl.className =
      'flex items-center justify-between font-mono text-[10px] tabular-nums text-[#dcd4c0]';
    this.statusLineEl.textContent = 'Clear · Dry';
    this.metaLineEl = document.createElement('div');
    this.metaLineEl.className = 'font-mono text-[9px] tabular-nums text-[#9b9380]';
    this.metaLineEl.textContent = 'Wind 0.7 · Wet 0%';
    readoutBox.append(this.statusLineEl, this.metaLineEl);
    this.panel.appendChild(readoutBox);

    // Mode buttons
    const list = document.createElement('div');
    list.className = 'flex flex-1 flex-col gap-1 overflow-y-auto p-2';

    for (const opt of WEATHER_MODE_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.mode = opt.id;
      btn.className =
        'flex w-full cursor-pointer items-center justify-between gap-2 border border-[#464034] bg-[#1e1b15] px-2 py-1.5 text-left hover:bg-[#2a261e] active:bg-[#353026]';
      btn.addEventListener('click', () => this.cb.onSelectMode(opt.id));

      const left = document.createElement('div');
      left.className = 'flex min-w-0 items-center gap-2';

      const swatch = document.createElement('span');
      swatch.className = 'h-3.5 w-3.5 shrink-0 border border-[#0d0c0a]';
      swatch.style.backgroundColor = opt.swatchHex;

      const textWrap = document.createElement('div');
      textWrap.className = 'flex min-w-0 flex-col';

      const nameEl = document.createElement('span');
      nameEl.className = 'font-semibold text-[#e2dac6]';
      nameEl.textContent = opt.label;

      const subEl = document.createElement('span');
      subEl.className = 'truncate text-[9px] text-[#9b9380]';
      subEl.textContent = opt.subtitle;

      textWrap.append(nameEl, subEl);
      left.append(swatch, textWrap);
      btn.appendChild(left);
      this.modeBtns.set(opt.id, btn);
      list.appendChild(btn);
    }

    this.panel.appendChild(list);

    // Intensity slider + instant thunder trigger
    const footer = document.createElement('div');
    footer.className =
      'flex flex-col gap-2 border-t border-[#3b362b] bg-[#12100d] px-2.5 py-2';

    const sliderRow = document.createElement('div');
    sliderRow.className = 'flex items-center justify-between text-[10px] text-[#aba28d]';
    const sliderLabel = document.createElement('span');
    sliderLabel.className = 'uppercase tracking-wide';
    sliderLabel.textContent = 'Intensity';
    this.intensityValEl = document.createElement('span');
    this.intensityValEl.className = 'font-mono tabular-nums text-[#e8be78]';
    this.intensityValEl.textContent = '75%';
    sliderRow.append(sliderLabel, this.intensityValEl);

    this.sliderEl = document.createElement('input');
    this.sliderEl.type = 'range';
    this.sliderEl.min = '25';
    this.sliderEl.max = '100';
    this.sliderEl.step = '5';
    this.sliderEl.value = '75';
    this.sliderEl.className = 'w-full cursor-pointer accent-[#c89d54]';
    this.sliderEl.addEventListener('input', () => {
      const pct = Number(this.sliderEl.value);
      this.intensityValEl.textContent = `${pct}%`;
      this.cb.onIntensityChange(pct / 100);
    });

    const thunderBtn = document.createElement('button');
    thunderBtn.type = 'button';
    thunderBtn.textContent = 'Trigger Thunder';
    thunderBtn.className =
      'cursor-pointer border border-[#5d6375] bg-[#20232c] px-2 py-1 text-[10px] uppercase tracking-wider text-[#cfd6ea] hover:bg-[#2c3140] active:bg-[#363c4e]';
    thunderBtn.addEventListener('click', () => this.cb.onTriggerThunder());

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
    // Highlight selected mode
    for (const [id, btn] of this.modeBtns) {
      const active = id === state.mode;
      btn.className = active
        ? 'flex w-full cursor-pointer items-center justify-between gap-2 border border-[#b58f4c] bg-[#2d2517] px-2 py-1.5 text-left hover:bg-[#382e1d]'
        : 'flex w-full cursor-pointer items-center justify-between gap-2 border border-[#464034] bg-[#1e1b15] px-2 py-1.5 text-left hover:bg-[#2a261e] active:bg-[#353026]';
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
