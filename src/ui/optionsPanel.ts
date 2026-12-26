/**
 * Unified Aqua Retro-Futurism tabbed Options screen shared by Main Menu and Pause Menu.
 * Tabs: Picture, Forest, Graphics, PS1 Filter, Controls.
 * Supports Low/Medium/High presets, Reset to defaults, live preview, keyboard navigation,
 * and compact responsive layout for small laptop screens.
 */

import {
  applyForestPreset,
  applyPreset,
  cloneOptions,
  createDefaultOptions,
  type CloudOption,
  type GameOptions,
  type OptionsPreset,
  type PlacedTorchLightOption,
  type ResolutionOption,
  type ShadowOption,
} from '../storage/optionsStore';
import { createAqButton, createAqTitleBar, setAqButtonVariant } from './aquaKit';
import { applyUiTheme, getCurrentUiTheme, UI_THEME_OPTIONS, type UiTheme } from './theme';

export type OptionsTab = 'picture' | 'forest' | 'graphics' | 'ps1' | 'controls';

export interface OptionsChangeMeta {
  timeChanged?: boolean;
}

export interface OptionsPanelCallbacks {
  onApply: (opts: GameOptions, meta?: OptionsChangeMeta) => void;
  onBack: () => void;
}

const TAB_DEFS: ReadonlyArray<{ id: OptionsTab; label: string }> = [
  { id: 'picture', label: 'Picture' },
  { id: 'forest', label: 'Forest' },
  { id: 'graphics', label: 'Graphics' },
  { id: 'ps1', label: 'PS1 Filter' },
  { id: 'controls', label: 'Controls' },
];

const RESOLUTION_OPTIONS: ReadonlyArray<{ value: ResolutionOption; label: string }> = [
  { value: '400x225', label: '400×225' },
  { value: '560x315', label: '560×315' },
  { value: '640x360', label: '640×360' },
  { value: '960x540', label: '960×540' },
  { value: 'native', label: 'Native' },
];

const SHADOW_OPTIONS: ReadonlyArray<{ value: ShadowOption; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

const TORCH_LIGHT_OPTIONS: ReadonlyArray<{ value: PlacedTorchLightOption; label: string }> = [
  { value: 'low', label: 'Low (1)' },
  { value: 'medium', label: 'Medium (2)' },
  { value: 'high', label: 'High (4)' },
];

const CLOUD_OPTIONS: ReadonlyArray<{ value: CloudOption; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'auto', label: 'Auto' },
];

function formatHour(h: number): string {
  const norm = ((h % 24) + 24) % 24;
  const hh = Math.floor(norm);
  const mm = Math.floor((norm - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export class OptionsPanel {
  private readonly el: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly presetBtns = new Map<OptionsPreset, HTMLButtonElement>();
  private readonly tabBtns = new Map<OptionsTab, HTMLButtonElement>();
  private readonly cb: OptionsPanelCallbacks;
  private draft: GameOptions;
  private activeTab: OptionsTab = 'picture';
  private open = false;

  constructor(parent: HTMLElement, initial: GameOptions, cb: OptionsPanelCallbacks) {
    this.draft = cloneOptions(initial);
    this.cb = cb;

    this.el = document.createElement('div');
    this.el.className =
      'hidden aq-dialog-scrim pointer-events-auto fixed inset-0 z-40 flex items-center justify-center p-2 text-[12px] sm:p-4';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Options');

    this.el.addEventListener('keydown', (e) => {
      if (!this.open) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.cb.onBack();
      }
    });

    const card = document.createElement('div');
    card.className = 'aq-window aq-enter flex max-h-[calc(100dvh-16px)] w-full max-w-2xl flex-col sm:max-h-[90vh]';

    card.appendChild(
      createAqTitleBar({
        title: 'Options',
        icon: 'sliders',
        onClose: () => this.cb.onBack(),
        closeLabel: 'Close Options',
      }),
    );

    // Preset & Reset strip
    const presetBar = document.createElement('div');
    presetBar.className =
      'aq-pane-tint flex shrink-0 flex-wrap items-center justify-between gap-2 border-b aq-divider px-3 py-2 sm:px-4 sm:py-2.5';

    const presetGroup = document.createElement('div');
    presetGroup.className = 'flex flex-wrap items-center gap-2';
    const presetLabel = document.createElement('span');
    presetLabel.className = 'aq-section-label';
    presetLabel.textContent = 'Preset';
    presetGroup.appendChild(presetLabel);

    const seg = document.createElement('div');
    seg.className = 'aq-seg';
    for (const p of ['low', 'medium', 'high'] as const) {
      const btn = createAqButton(p === 'low' ? 'Low' : p === 'medium' ? 'Medium' : 'High', {
        variant: 'silver',
        size: 'xs',
        onClick: () => {
          this.draft = applyPreset(this.draft, p);
          this.emitAndRefresh();
        },
      });
      this.presetBtns.set(p, btn);
      seg.appendChild(btn);
    }
    presetGroup.appendChild(seg);

    const resetBtn = createAqButton('Reset to defaults', {
      variant: 'silver',
      size: 'xs',
      icon: 'undo',
      onClick: () => {
        this.draft = createDefaultOptions();
        this.emitAndRefresh({ timeChanged: true });
      },
    });

    presetBar.append(presetGroup, resetBtn);
    card.appendChild(presetBar);

    // Tabs bar
    const tabBar = document.createElement('div');
    tabBar.className = 'aq-tabs';
    tabBar.setAttribute('role', 'tablist');

    for (const t of TAB_DEFS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = t.label;
      btn.setAttribute('role', 'tab');
      btn.addEventListener('click', () => {
        this.activeTab = t.id;
        this.renderChrome();
        this.renderBody();
      });
      btn.addEventListener('keydown', (e) => {
        if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
          e.preventDefault();
          const idx = TAB_DEFS.findIndex((x) => x.id === t.id);
          const nextIdx = (idx + (e.code === 'ArrowRight' ? 1 : -1) + TAB_DEFS.length) % TAB_DEFS.length;
          const next = TAB_DEFS[nextIdx].id;
          this.activeTab = next;
          this.renderChrome();
          this.renderBody();
          this.tabBtns.get(next)?.focus();
        }
      });
      this.tabBtns.set(t.id, btn);
      tabBar.appendChild(btn);
    }
    card.appendChild(tabBar);

    // Scrollable body
    this.bodyEl = document.createElement('div');
    this.bodyEl.className =
      'aq-scroll aq-pane-body flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-3 sm:gap-2.5 sm:px-5 sm:py-4';
    card.appendChild(this.bodyEl);

    // Footer
    const footer = document.createElement('div');
    footer.className =
      'aq-pane-tint flex shrink-0 flex-wrap items-center justify-between gap-2 border-t aq-divider px-3 py-2 sm:gap-3 sm:px-5 sm:py-3';
    const hint = document.createElement('span');
    hint.className = 'aq-ink-muted text-[11px] font-medium';
    hint.textContent = 'Applied live · Saved automatically';
    const backBtn = createAqButton('Back', {
      variant: 'aqua',
      size: 'sm',
      icon: 'arrowLeft',
      onClick: () => this.cb.onBack(),
    });
    footer.append(hint, backBtn);
    card.appendChild(footer);

    this.el.appendChild(card);
    parent.appendChild(this.el);

    this.renderChrome();
    this.renderBody();
  }

  private emitAndRefresh(meta?: OptionsChangeMeta): void {
    this.renderChrome();
    this.renderBody();
    this.cb.onApply(cloneOptions(this.draft), meta);
  }

  private emitLive(meta?: OptionsChangeMeta): void {
    this.renderChrome();
    this.cb.onApply(cloneOptions(this.draft), meta);
  }

  private renderChrome(): void {
    for (const [p, btn] of this.presetBtns.entries()) {
      const active = this.draft.preset === p;
      setAqButtonVariant(btn, active ? 'active' : 'silver');
    }

    for (const [id, btn] of this.tabBtns.entries()) {
      const active = this.activeTab === id;
      btn.setAttribute('aria-selected', String(active));
      btn.className = active ? 'aq-tab aq-tab-active' : 'aq-tab';
    }
  }

  private makeSliderRow(
    label: string,
    min: number,
    max: number,
    step: number,
    value: number,
    format: (v: number) => string,
    onChange: (v: number) => void,
    disabled = false,
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = `aq-well flex flex-col gap-1 px-3.5 py-2.5 ${disabled ? 'opacity-45' : ''}`;

    const top = document.createElement('div');
    top.className = 'flex items-center justify-between gap-3';
    const lbl = document.createElement('span');
    lbl.className = 'aq-ink-strong text-[11px] font-semibold';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = 'aq-readout text-[11px] font-bold';
    val.textContent = format(value);
    top.append(lbl, val);

    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.disabled = disabled;
    input.className = 'aq-slider';
    input.addEventListener('input', () => {
      const next = Number(input.value);
      val.textContent = format(next);
      onChange(next);
    });

    row.append(top, input);
    return row;
  }

  private makeToggleRow(
    label: string,
    checked: boolean,
    onChange: (next: boolean) => void,
    subtitle?: string,
    disabled = false,
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = `aq-well flex items-center justify-between gap-4 px-3.5 py-2.5 ${disabled ? 'opacity-45' : ''}`;

    const left = document.createElement('div');
    left.className = 'flex flex-col gap-0.5';
    const lbl = document.createElement('span');
    lbl.className = 'aq-ink-strong text-[11px] font-semibold';
    lbl.textContent = label;
    left.appendChild(lbl);
    if (subtitle) {
      const sub = document.createElement('span');
      sub.className = 'aq-ink-muted text-[10px] leading-snug';
      sub.textContent = subtitle;
      left.appendChild(sub);
    }

    const btn = createAqButton(checked ? 'On' : 'Off', {
      variant: checked ? 'active' : 'silver',
      size: 'xs',
      extraClass: 'min-w-[62px] justify-center',
    });
    btn.disabled = disabled;
    btn.setAttribute('aria-pressed', String(checked));
    const paint = (on: boolean) => {
      const span = btn.querySelector('span');
      if (span) span.textContent = on ? 'On' : 'Off';
      setAqButtonVariant(btn, on ? 'active' : 'silver');
    };
    btn.addEventListener('click', () => {
      if (disabled) return;
      const next = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(next));
      paint(next);
      onChange(next);
    });

    row.append(left, btn);
    return row;
  }

  private makeChoiceRow<T extends string>(
    label: string,
    options: ReadonlyArray<{ value: T; label: string }>,
    current: T,
    onSelect: (v: T) => void,
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = 'aq-well flex flex-col gap-2 px-3.5 py-2.5';

    const lbl = document.createElement('span');
    lbl.className = 'aq-ink-strong text-[11px] font-semibold';
    lbl.textContent = label;
    row.appendChild(lbl);

    const group = document.createElement('div');
    group.className = 'flex flex-wrap gap-1.5';
    const btns: Array<{ value: T; el: HTMLButtonElement }> = [];
    const paintAll = (activeVal: T) => {
      for (const b of btns) {
        const active = b.value === activeVal;
        b.el.setAttribute('aria-pressed', String(active));
        setAqButtonVariant(b.el, active ? 'active' : 'silver');
      }
    };

    for (const opt of options) {
      const b = createAqButton(opt.label, {
        variant: 'silver',
        size: 'xs',
        extraClass: 'flex-1 min-w-[70px] justify-center',
        onClick: () => {
          paintAll(opt.value);
          onSelect(opt.value);
        },
      });
      btns.push({ value: opt.value, el: b });
      group.appendChild(b);
    }
    paintAll(current);
    row.appendChild(group);
    return row;
  }

  private makeThemeRow(): HTMLElement {
    const row = document.createElement('div');
    row.className = 'aq-well flex flex-col gap-2 px-3.5 py-2.5';

    const head = document.createElement('div');
    head.className = 'flex items-center justify-between gap-2';
    const lbl = document.createElement('span');
    lbl.className = 'aq-ink-strong text-[11px] font-semibold';
    lbl.textContent = 'UI Theme';
    const sub = document.createElement('span');
    sub.className = 'aq-ink-muted text-[10px]';
    sub.textContent = 'Glass color & atmosphere';
    head.append(lbl, sub);
    row.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-1 gap-1.5 sm:grid-cols-3';

    const themeBtns: Array<{ value: UiTheme; el: HTMLButtonElement }> = [];
    const paintAll = (activeTheme: UiTheme) => {
      for (const b of themeBtns) {
        const active = b.value === activeTheme;
        b.el.setAttribute('aria-pressed', String(active));
        setAqButtonVariant(b.el, active ? 'active' : 'silver');
      }
    };

    for (const opt of UI_THEME_OPTIONS) {
      const btn = createAqButton(opt.label, {
        variant: 'silver',
        size: 'sm',
        extraClass: 'w-full justify-start gap-2 px-2.5 py-2',
        title: opt.subtitle,
        onClick: () => {
          applyUiTheme(opt.value);
          paintAll(opt.value);
        },
      });
      const swatch = document.createElement('span');
      swatch.className =
        'h-3.5 w-3.5 shrink-0 rounded-full border border-white/80 shadow-[inset_0_2px_2px_rgba(255,255,255,0.75),0_1px_2px_rgba(0,0,0,0.28)]';
      swatch.style.background = opt.swatch;
      btn.insertBefore(swatch, btn.firstChild);

      themeBtns.push({ value: opt.value, el: btn });
      grid.appendChild(btn);
    }

    paintAll(getCurrentUiTheme());
    row.appendChild(grid);
    return row;
  }

  private renderBody(): void {
    this.bodyEl.innerHTML = '';

    if (this.activeTab === 'picture') {
      const p = this.draft.picture;
      this.bodyEl.append(
        this.makeThemeRow(),
        this.makeSliderRow('Exposure', 0.6, 1.6, 0.02, p.exposure, (v) => `${v.toFixed(2)}×`, (v) => {
          p.exposure = v;
          this.emitLive();
        }),
        this.makeSliderRow('Saturation', 0.5, 1.8, 0.02, p.saturation, (v) => `${Math.round(v * 100)}%`, (v) => {
          p.saturation = v;
          this.emitLive();
        }),
        this.makeSliderRow('Ambient Light', 0.4, 1.8, 0.05, p.ambient, (v) => `${Math.round(v * 100)}%`, (v) => {
          p.ambient = v;
          this.emitLive();
        }),
        this.makeSliderRow('Sun Light', 0.4, 1.8, 0.05, p.sun, (v) => `${Math.round(v * 100)}%`, (v) => {
          p.sun = v;
          this.emitLive();
        }),
        this.makeSliderRow('Fog Density', 0.3, 2.0, 0.05, p.fog, (v) => `${v.toFixed(2)}×`, (v) => {
          p.fog = v;
          this.emitLive();
        }),
        this.makeSliderRow('Clouds', 0.0, 1.0, 0.02, p.clouds, (v) => `${Math.round(v * 100)}%`, (v) => {
          p.clouds = v;
          this.emitLive();
        }),
        this.makeSliderRow('Time of Day', 0.0, 23.95, 0.05, p.timeHour, (v) => formatHour(v), (v) => {
          p.timeHour = v;
          this.emitLive({ timeChanged: true });
        }),
      );
      return;
    }

    if (this.activeTab === 'forest') {
      const f = this.draft.forest;
      const note = document.createElement('div');
      note.className = 'aq-ink-muted text-[10px] leading-relaxed';
      note.textContent =
        'Adjusts level-of-detail distances and procedural undergrowth density. Individual baked trees never move or disappear.';

      this.bodyEl.append(
        this.makeChoiceRow<OptionsPreset>(
          'Forest Quality Preset',
          [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
          (f.quality === 'custom' ? 'medium' : f.quality) as OptionsPreset,
          (preset) => {
            this.draft = applyForestPreset(this.draft, preset);
            this.emitAndRefresh();
          },
        ),
        this.makeSliderRow('Full-Tree Distance', 60, 250, 5, f.fullTreeDistM, (v) => `${Math.round(v)} m`, (v) => {
          f.fullTreeDistM = v;
          if (f.billboardDistM < v + 60) f.billboardDistM = Math.min(900, v + 60);
          f.quality = 'custom';
          this.draft.preset = 'custom';
          this.emitLive();
        }),
        this.makeSliderRow('Billboard Distance', 500, 900, 10, f.billboardDistM, (v) => `${Math.round(v)} m`, (v) => {
          f.billboardDistM = Math.max(500, f.fullTreeDistM + 60, v);
          if (f.farForestDistM < f.billboardDistM + 150) f.farForestDistM = Math.min(8000, f.billboardDistM + 150);
          f.quality = 'custom';
          this.draft.preset = 'custom';
          this.emitLive();
        }),
        this.makeSliderRow('Far Forest Distance', 800, 8000, 50, f.farForestDistM, (v) => `${Math.round(v)} m`, (v) => {
          f.farForestDistM = Math.max(f.billboardDistM + 150, v);
          f.quality = 'custom';
          this.draft.preset = 'custom';
          this.emitLive();
        }),
        this.makeSliderRow('Undergrowth Density', 0.0, 1.5, 0.05, f.undergrowthDensity, (v) => `${Math.round(v * 100)}%`, (v) => {
          f.undergrowthDensity = v;
          f.quality = 'custom';
          this.draft.preset = 'custom';
          this.emitLive();
        }),
        note,
      );
      return;
    }

    if (this.activeTab === 'graphics') {
      const g = this.draft.graphics;
      this.bodyEl.append(
        this.makeSliderRow('View Distance', 800, 8000, 100, g.viewDistanceM, (v) => `${Math.round(v)} m`, (v) => {
          g.viewDistanceM = v;
          this.draft.preset = 'custom';
          this.emitLive();
        }),
        this.makeChoiceRow<ShadowOption>('Shadows', SHADOW_OPTIONS, g.shadows, (v) => {
          g.shadows = v;
          this.draft.preset = 'custom';
          this.emitLive();
        }),
        (() => {
          const hint = document.createElement('p');
          hint.className = 'aq-ink-muted px-1 text-[10px] leading-snug -mt-1';
          hint.textContent =
            'Off · Low/Med/High real directional sun shadows (texel-snapped, updated on movement or sun angle for smooth FPS).';
          return hint;
        })(),
        this.makeChoiceRow<PlacedTorchLightOption>('Torch Lights', TORCH_LIGHT_OPTIONS, g.placedTorchLights, (v) => {
          g.placedTorchLights = v;
          this.draft.preset = 'custom';
          this.emitLive();
        }),
        (() => {
          const hint = document.createElement('p');
          hint.className = 'aq-ink-muted px-1 text-[10px] leading-snug -mt-1';
          hint.textContent = 'Placed-torch light budget (other torches show flame glow). Applies when loading a map.';
          return hint;
        })(),
        this.makeChoiceRow<CloudOption>('Cloud Quality', CLOUD_OPTIONS, g.clouds, (v) => {
          g.clouds = v;
          this.draft.preset = 'custom';
          this.emitLive();
        }),
        (() => {
          const hint = document.createElement('p');
          hint.className = 'aq-ink-muted px-1 text-[10px] leading-snug -mt-1';
          hint.textContent = 'Off fastest · Low 4.8 km · Medium 7.5 km + rays · High 10.5 km full puffs · Auto scales FPS.';
          return hint;
        })(),
        this.makeChoiceRow<ResolutionOption>('Resolution', RESOLUTION_OPTIONS, g.resolution, (v) => {
          g.resolution = v;
          this.draft.preset = 'custom';
          this.emitLive();
        }),
        this.makeToggleRow(
          'Show FPS',
          g.showFps,
          (on) => {
            g.showFps = on;
            this.emitLive();
          },
          'Minimal frame-rate readout during play (off by default).',
        ),
        this.makeToggleRow(
          'Outside landscape',
          g.outsideLandscape,
          (on) => {
            g.outsideLandscape = on;
            this.emitLive();
          },
          'Low-poly distant hills, rivers, and horizon trees beyond the border.',
        ),
      );
      return;
    }

    if (this.activeTab === 'ps1') {
      const p = this.draft.ps1;
      const disabled = !p.enabled;
      this.bodyEl.append(
        this.makeToggleRow(
          'PS1 Filter',
          p.enabled,
          (on) => {
            p.enabled = on;
            this.emitAndRefresh();
          },
          'Master toggle for dithering, color quantization, vertex snap, and affine warp.',
        ),
        this.makeSliderRow(
          'Dither Strength',
          0.0,
          1.0,
          0.02,
          p.ditherStrength,
          (v) => `${Math.round(v * 100)}%`,
          (v) => {
            p.ditherStrength = v;
            this.emitLive();
          },
          disabled,
        ),
        this.makeSliderRow(
          'Color Depth',
          4,
          8,
          1,
          p.colorDepthBits,
          (v) => `${Math.round(v)}-bit`,
          (v) => {
            p.colorDepthBits = Math.round(v);
            this.emitLive();
          },
          disabled,
        ),
        this.makeToggleRow(
          'Vertex Snap',
          p.vertexSnap,
          (on) => {
            p.vertexSnap = on;
            this.emitLive();
          },
          undefined,
          disabled,
        ),
        this.makeToggleRow(
          'Affine Texture Warp',
          p.affineWarp,
          (on) => {
            p.affineWarp = on;
            this.emitLive();
          },
          undefined,
          disabled,
        ),
      );
      return;
    }

    // Controls tab
    const c = this.draft.controls;
    const keysBox = document.createElement('div');
    keysBox.className = 'aq-well flex flex-col gap-2 px-3.5 py-3';
    const keysTitle = document.createElement('div');
    keysTitle.className = 'aq-section-label';
    keysTitle.textContent = 'Controls';
    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-1 gap-x-6 gap-y-2 text-[11px] sm:grid-cols-2';
    const bindings: ReadonlyArray<[string, string]> = [
      ['WASD', 'Move'],
      ['Shift', 'Crouch / Descend'],
      ['Space', 'Jump / Ascend'],
      ['Ctrl / W×2', 'Run / Fast swim'],
      ['Caps Lock', 'Slow walk'],
      ['F', 'Fly toggle'],
      ['Esc', 'Pause'],
    ];
    for (const [k, desc] of bindings) {
      const item = document.createElement('div');
      item.className = 'flex items-center justify-between gap-2';
      const kEl = document.createElement('kbd');
      kEl.className = 'aq-kbd px-1.5 py-0.5 text-[10px] font-bold';
      kEl.textContent = k;
      const dEl = document.createElement('span');
      dEl.className = 'aq-ink-muted';
      dEl.textContent = desc;
      item.append(kEl, dEl);
      grid.appendChild(item);
    }
    keysBox.append(keysTitle, grid);

    this.bodyEl.append(
      this.makeSliderRow('Mouse Sensitivity', 0.3, 2.5, 0.05, c.mouseSensitivity, (v) => `${v.toFixed(2)}×`, (v) => {
        c.mouseSensitivity = v;
        this.emitLive();
      }),
      this.makeSliderRow('Volume', 0.0, 1.0, 0.02, c.volume, (v) => `${Math.round(v * 100)}%`, (v) => {
        c.volume = v;
        this.emitLive();
      }),
      keysBox,
    );
  }

  isOpen(): boolean {
    return this.open;
  }

  show(current: GameOptions, liveTimeHour?: number): void {
    this.open = true;
    this.draft = cloneOptions(current);
    if (typeof liveTimeHour === 'number' && Number.isFinite(liveTimeHour)) {
      this.draft.picture.timeHour = ((liveTimeHour % 24) + 24) % 24;
    }
    this.el.classList.remove('hidden');
    this.renderChrome();
    this.renderBody();
  }

  hide(): void {
    this.open = false;
    this.el.classList.add('hidden');
  }

  dispose(): void {
    this.el.remove();
  }
}
