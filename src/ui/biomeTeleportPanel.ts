/**
 * Aqua Retro-Futurism Biome Teleport Menu toggled with [B].
 * Lets players jump straight to any biome (especially the rare Sunny Glade)
 * and test Golden Hour vs midday lighting directly.
 */

import { BIOME_TELEPORT_OPTIONS, type BiomeTeleportId } from '../world/sunnyGlade';
import { createAqBadge, createAqButton, createAqTitleBar } from './aquaKit';

export interface BiomePanelCallbacks {
  onTeleport: (id: BiomeTeleportId) => void;
  onJumpGoldenHour: (preferEvening: boolean) => void;
  onJumpNoon: () => void;
  onOpenChange?: (open: boolean) => void;
}

export interface BiomePanelSyncState {
  sunElevationDeg: number;
  goldenHourFactor: number;
  activeGladeId: number;
  organicGladeCount: number;
  totalGladeCount: number;
  distances: Partial<Record<BiomeTeleportId, number | null>>;
}

function fmtDist(
  distM: number | null | undefined,
  id: BiomeTeleportId,
  totalGlades: number,
): string {
  if (id === 'sunnyGlade' && totalGlades === 0) return 'visit';
  if (distM === undefined) return '...';
  if (distM === null) return 'none';
  if (distM < 1000) return `${Math.round(distM)}m`;
  return `${(distM / 1000).toFixed(1)}km`;
}

export class BiomeTeleportPanel {
  private readonly panel: HTMLElement;
  private readonly sunStatusEl: HTMLElement;
  private readonly gladeNoteEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly distBadges = new Map<BiomeTeleportId, HTMLElement>();
  private readonly cb: BiomePanelCallbacks;
  private readonly onWindowKeyDown: (e: KeyboardEvent) => void;
  private open = false;

  constructor(root: HTMLElement, cb: BiomePanelCallbacks) {
    this.cb = cb;

    this.panel = document.createElement('div');
    this.panel.id = 'biome-teleport-panel';
    this.panel.className =
      'aq-window-compact aq-enter pointer-events-auto fixed left-3 top-14 z-30 hidden max-h-[calc(100dvh-68px)] w-[320px] max-w-[calc(100vw-24px)] flex-col text-[11px]';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-label', 'Biome Teleport Menu');

    const stop = (e: Event) => e.stopPropagation();
    this.panel.addEventListener('click', stop);
    this.panel.addEventListener('mousedown', stop);
    this.panel.addEventListener('pointerdown', stop);
    this.panel.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' || e.code === 'KeyB') {
        e.preventDefault();
        this.setOpen(false);
      }
      e.stopPropagation();
    });
    this.panel.addEventListener('keyup', stop);

    // Centered glossy glass title bar
    this.panel.appendChild(
      createAqTitleBar({
        title: 'Biome Teleport [B]',
        icon: 'compass',
        onClose: () => this.setOpen(false),
        closeLabel: 'Close biome menu',
      }),
    );

    // Golden Hour status + quick time jump bar
    const timeWrap = document.createElement('div');
    timeWrap.className = 'border-b aq-divider px-2.5 pt-2.5 pb-2';

    const timeBox = document.createElement('div');
    timeBox.className = 'aq-well flex flex-col gap-1.5 px-2.5 py-2';

    this.sunStatusEl = document.createElement('div');
    this.sunStatusEl.className = 'aq-readout flex items-center justify-between text-[10px]';
    this.sunStatusEl.textContent = 'Sun: --° · Normal Clearing';
    timeBox.appendChild(this.sunStatusEl);

    const timeBtns = document.createElement('div');
    timeBtns.className = 'grid grid-cols-3 gap-1.5';
    timeBtns.append(
      createAqButton('Golden AM', {
        variant: 'silver',
        size: 'xs',
        title: 'Jump to morning Golden Hour',
        extraClass: 'aq-ink-gold',
        onClick: () => this.cb.onJumpGoldenHour(false),
      }),
      createAqButton('Golden PM', {
        variant: 'silver',
        size: 'xs',
        title: 'Jump to evening Golden Hour',
        extraClass: 'aq-ink-gold',
        onClick: () => this.cb.onJumpGoldenHour(true),
      }),
      createAqButton('Noon', {
        variant: 'silver',
        size: 'xs',
        title: 'Jump to midday (normal clearing)',
        onClick: () => this.cb.onJumpNoon(),
      }),
    );
    timeBox.appendChild(timeBtns);

    this.gladeNoteEl = document.createElement('div');
    this.gladeNoteEl.className = 'aq-ink-muted text-[9.5px] leading-snug';
    this.gladeNoteEl.textContent = 'Sunny Glade aura & sunbeams activate only at Golden Hour.';
    timeBox.appendChild(this.gladeNoteEl);

    timeWrap.appendChild(timeBox);
    this.panel.appendChild(timeWrap);

    // Biome list
    const list = document.createElement('div');
    list.className = 'aq-scroll flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2';

    for (const opt of BIOME_TELEPORT_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = opt.rare
        ? 'aq-focus aq-card-rare flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left'
        : 'aq-focus aq-card aq-card-interactive flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left';
      btn.addEventListener('click', () => this.cb.onTeleport(opt.id));

      const left = document.createElement('div');
      left.className = 'flex min-w-0 items-center gap-2';

      const swatch = document.createElement('span');
      swatch.className =
        'h-3.5 w-3.5 shrink-0 rounded-[4px] border border-white/55 shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_1px_2px_rgba(0,0,0,0.28)]';
      swatch.style.backgroundColor = opt.swatchHex;

      const textWrap = document.createElement('div');
      textWrap.className = 'flex min-w-0 flex-col';

      const nameRow = document.createElement('div');
      nameRow.className = 'flex items-center gap-1.5';
      const nameEl = document.createElement('span');
      nameEl.className = opt.rare ? 'aq-ink-gold font-bold' : 'aq-ink-strong font-semibold';
      nameEl.textContent = opt.label;
      nameRow.appendChild(nameEl);

      if (opt.rare) {
        nameRow.appendChild(createAqBadge('RARE', 'gold'));
      }

      const subEl = document.createElement('span');
      subEl.className = 'aq-ink-muted truncate text-[9.5px]';
      subEl.textContent = opt.subtitle;

      textWrap.append(nameRow, subEl);
      left.append(swatch, textWrap);

      const distEl = document.createElement('span');
      distEl.className = 'aq-readout aq-ink-muted shrink-0 text-[9.5px]';
      distEl.textContent = '...';
      this.distBadges.set(opt.id, distEl);

      btn.append(left, distEl);
      list.appendChild(btn);
    }

    this.panel.appendChild(list);

    // Bottom status bar
    this.statusEl = document.createElement('div');
    this.statusEl.className = 'aq-pane-tint aq-ink-muted border-t aq-divider px-2.5 py-1.5 text-[10px]';
    this.statusEl.textContent = 'Pick a biome to teleport instantly.';
    this.panel.appendChild(this.statusEl);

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

  setStatus(msg: string, isError = false): void {
    this.statusEl.textContent = msg;
    this.statusEl.className = isError
      ? 'aq-pane-tint aq-ink-err border-t aq-divider px-2.5 py-1.5 text-[10px] font-semibold'
      : 'aq-pane-tint aq-ink-accent border-t aq-divider px-2.5 py-1.5 text-[10px] font-medium';
  }

  syncState(state: BiomePanelSyncState): void {
    const elevStr = `${state.sunElevationDeg.toFixed(1)}°`;
    const isGolden = state.goldenHourFactor > 0.08;
    const pct = Math.round(state.goldenHourFactor * 100);
    if (isGolden) {
      this.sunStatusEl.innerHTML = '';
      const s1 = document.createElement('span');
      s1.textContent = `Sun ${elevStr}`;
      const s2 = document.createElement('span');
      s2.className = 'aq-ink-gold font-bold';
      s2.textContent = `GOLDEN HOUR ${pct}%`;
      this.sunStatusEl.append(s1, s2);
    } else {
      this.sunStatusEl.innerHTML = '';
      const s1 = document.createElement('span');
      s1.textContent = `Sun ${elevStr}`;
      const s2 = document.createElement('span');
      s2.className = 'aq-ink-muted';
      s2.textContent = 'Normal Clearing';
      this.sunStatusEl.append(s1, s2);
    }

    if (state.activeGladeId > 0 && isGolden) {
      this.gladeNoteEl.textContent = 'Inside Sunny Glade · Golden Hour glow & sunbeams active.';
      this.gladeNoteEl.className = 'aq-ink-gold text-[9.5px] font-medium leading-snug';
    } else if (state.organicGladeCount > 0) {
      this.gladeNoteEl.textContent = `Organic Sunny Glade${state.organicGladeCount === 1 ? '' : 's'} nearby: ${state.organicGladeCount}.`;
      this.gladeNoteEl.className = 'aq-ink text-[9.5px] leading-snug';
    } else if (state.totalGladeCount > 0) {
      this.gladeNoteEl.textContent = 'Visiting rare Sunny Glade · shines at Golden Hour.';
      this.gladeNoteEl.className = 'aq-ink-muted text-[9.5px] leading-snug';
    } else {
      this.gladeNoteEl.textContent = 'Sunny Glade: none rolled here. Click Sunny Glade to visit one.';
      this.gladeNoteEl.className = 'aq-ink-muted text-[9.5px] leading-snug';
    }

    for (const opt of BIOME_TELEPORT_OPTIONS) {
      const badge = this.distBadges.get(opt.id);
      if (!badge) continue;
      const dist = state.distances[opt.id];
      badge.textContent = fmtDist(dist, opt.id, state.totalGladeCount);
      const isLazyVisit = opt.id === 'sunnyGlade' && state.totalGladeCount === 0;
      badge.className =
        dist === null && !isLazyVisit
          ? 'aq-readout aq-ink-subtle shrink-0 text-[9.5px] opacity-65'
          : opt.rare
            ? 'aq-readout aq-ink-gold shrink-0 text-[9.5px] font-bold'
            : 'aq-readout aq-ink-muted shrink-0 text-[9.5px]';
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onWindowKeyDown);
    this.panel.remove();
  }
}
