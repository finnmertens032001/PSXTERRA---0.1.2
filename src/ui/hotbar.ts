/**
 * Classic top hotbar (slots 1–9) blending translucent glossy glass
 * (Aero / Technozen / Dark Glass) with authentic PSX Bayer 4×4 dithering.
 */

import { bayerThreshold } from '../style/dither';
import { HOTBAR_SLOT_COUNT, HotbarState } from '../world/hotbarState';
import { getCurrentUiTheme, type UiTheme } from './theme';

export interface HotbarCallbacks {
  onSelectChange?: (slotIndex: number, torchEquipped: boolean) => void;
}

interface SlotPalette {
  selOuter: [number, number, number];
  selBevel: [number, number, number];
  selInner: [number, number, number];
  normOuter: [number, number, number];
  normHi: [number, number, number];
  normLo: [number, number, number];
  normInner: [number, number, number];
}

const SLOT_PALETTES: Record<UiTheme, SlotPalette> = {
  aero: {
    selOuter: [10, 52, 92],
    selBevel: [96, 206, 248],
    selInner: [22, 82, 132],
    normOuter: [12, 42, 68],
    normHi: [192, 228, 250],
    normLo: [76, 128, 168],
    normInner: [18, 56, 88],
  },
  technozen: {
    selOuter: [20, 68, 20],
    selBevel: [148, 232, 76],
    selInner: [36, 98, 34],
    normOuter: [18, 52, 20],
    normHi: [206, 242, 164],
    normLo: [88, 152, 72],
    normInner: [24, 68, 26],
  },
  dark: {
    selOuter: [12, 16, 22],
    selBevel: [168, 202, 228],
    selInner: [28, 36, 46],
    normOuter: [6, 8, 12],
    normHi: [128, 142, 156],
    normLo: [48, 56, 68],
    normInner: [16, 20, 26],
  },
};

function makeSlotBgDataUrl(selected: boolean, theme: UiTheme): string {
  const pal = SLOT_PALETTES[theme];
  const s = 32;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const idx = (y * s + x) * 4;
      const b = bayerThreshold(x, y);
      const border = x < 3 || y < 3 || x >= s - 3 || y >= s - 3;
      const outer = x === 0 || y === 0 || x === s - 1 || y === s - 1;
      const topLeft = x < 3 || y < 3;
      const botRight = x >= s - 3 || y >= s - 3;

      let r = 18;
      let g = 46;
      let bl = 72;
      let a = 184;

      if (selected) {
        if (outer) {
          [r, g, bl] = pal.selOuter;
          a = 232;
        } else if (border) {
          const shade = topLeft ? 1.18 : botRight ? 0.78 : 0.98;
          r = Math.min(255, Math.round((pal.selBevel[0] + b * 22) * shade));
          g = Math.min(255, Math.round((pal.selBevel[1] + b * 22) * shade));
          bl = Math.min(255, Math.round((pal.selBevel[2] + b * 18) * shade));
          a = 244;
        } else {
          const cx = Math.abs(x - s * 0.5) / (s * 0.5);
          const cy = Math.abs(y - s * 0.5) / (s * 0.5);
          const grad = 1.04 - Math.max(cx, cy) * 0.30;
          const sheen = y < s * 0.44 ? (1 - y / (s * 0.44)) * 34 : 0;
          r = Math.round(pal.selInner[0] * grad + sheen + b * 9);
          g = Math.round(pal.selInner[1] * grad + sheen * 1.08 + b * 11);
          bl = Math.round(pal.selInner[2] * grad + sheen * 1.12 + b * 12);
          a = 204;
        }
      } else {
        if (outer) {
          [r, g, bl] = pal.normOuter;
          a = 188;
        } else if (border) {
          const base = topLeft && !botRight ? pal.normHi : pal.normLo;
          r = Math.round(base[0] + b * 14);
          g = Math.round(base[1] + b * 14);
          bl = Math.round(base[2] + b * 14);
          a = 198;
        } else {
          const cx = Math.abs(x - s * 0.5) / (s * 0.5);
          const cy = Math.abs(y - s * 0.5) / (s * 0.5);
          const grad = 0.80 + Math.max(cx, cy) * 0.16;
          const sheen = y < s * 0.36 ? (1 - y / (s * 0.36)) * 22 : 0;
          r = Math.round(pal.normInner[0] * grad + sheen + b * 8);
          g = Math.round(pal.normInner[1] * grad + sheen * 1.06 + b * 9);
          bl = Math.round(pal.normInner[2] * grad + sheen * 1.1 + b * 10);
          a = 152;
        }
      }

      d[idx] = Math.max(0, Math.min(255, r));
      d[idx + 1] = Math.max(0, Math.min(255, g));
      d[idx + 2] = Math.max(0, Math.min(255, bl));
      d[idx + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

function makeTorchIconDataUrl(): string {
  const s = 16;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;

  // Subtle dithered warm glow pixels behind the torch flame
  const glowImg = ctx.createImageData(s, s);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = x - 7.5;
      const dy = y - 4.2;
      const dist = Math.hypot(dx, dy);
      const b = bayerThreshold(x, y);
      if (dist < 4.5 + b * 1.8) {
        const idx = (y * s + x) * 4;
        glowImg.data[idx] = 255;
        glowImg.data[idx + 1] = 148;
        glowImg.data[idx + 2] = 44;
        glowImg.data[idx + 3] = dist < 2.6 ? 95 : 42;
      }
    }
  }
  ctx.putImageData(glowImg, 0, 0);

  // Hand-crafted 16x16 PSX pixel torch (angled slightly right-up like classic Minecraft/PS1 icons)
  const px = (x: number, y: number, col: string) => {
    ctx.fillStyle = col;
    ctx.fillRect(x, y, 1, 1);
  };

  // Wooden shaft
  const wood: Array<[number, number, string]> = [
    [5, 13, '#4e3521'], [6, 13, '#3b2617'],
    [5, 12, '#69472b'], [6, 12, '#4e3521'],
    [6, 11, '#7a5534'], [7, 11, '#583b24'],
    [6, 10, '#6c492d'], [7, 10, '#4e3521'],
    [7, 9, '#7a5534'], [8, 9, '#523821'],
    [7, 8, '#66452a'], [8, 8, '#3f2b1a'],
  ];
  for (const [x, y, col] of wood) px(x, y, col);

  // Iron collar & charred pitch head
  const head: Array<[number, number, string]> = [
    [7, 7, '#645e56'], [8, 7, '#46423d'], [9, 7, '#34302d'],
    [7, 6, '#38302b'], [8, 6, '#241c18'], [9, 6, '#3d281c'],
  ];
  for (const [x, y, col] of head) px(x, y, col);

  // Pixel flame (crimson -> orange -> amber -> cream core)
  const flame: Array<[number, number, string]> = [
    [7, 5, '#c84214'], [8, 5, '#ff8e28'], [9, 5, '#e05818'],
    [7, 4, '#f0781f'], [8, 4, '#ffd052'], [9, 4, '#ff8826'],
    [7, 3, '#c84214'], [8, 3, '#fff0b2'], [9, 3, '#f0781f'],
    [8, 2, '#ffbc3e'], [9, 2, '#c84214'],
    [8, 1, '#d95416'],
  ];
  for (const [x, y, col] of flame) px(x, y, col);

  // Tiny drifting ember pixel
  px(10, 2, '#ffb644');
  px(6, 2, '#e66c22');

  return c.toDataURL('image/png');
}

export class HotbarUI {
  readonly state: HotbarState;
  private readonly root: HTMLElement;
  private readonly slotEls: HTMLButtonElement[] = [];
  private readonly labelEl: HTMLElement;
  private torchIconEl: HTMLImageElement | null = null;
  private torchCountEl: HTMLSpanElement | null = null;
  private normalBgUrl: string;
  private selectedBgUrl: string;
  private readonly cb: HotbarCallbacks;
  private readonly onThemeChange: () => void;
  private labelTimer = 0;

  constructor(parent: HTMLElement, cb: HotbarCallbacks = {}, initialSlot = 1) {
    this.cb = cb;
    this.state = new HotbarState(initialSlot);
    const theme = getCurrentUiTheme();
    this.normalBgUrl = makeSlotBgDataUrl(false, theme);
    this.selectedBgUrl = makeSlotBgDataUrl(true, theme);
    const torchIconUrl = makeTorchIconDataUrl();

    this.root = document.createElement('div');
    this.root.className =
      'hidden pointer-events-none fixed left-1/2 top-2.5 z-20 flex -translate-x-1/2 flex-col items-center gap-1.5 select-none';
    this.root.setAttribute('aria-label', 'Item bar');

    const bar = document.createElement('div');
    bar.className = 'aq-hotbar-dock pointer-events-auto flex max-w-[calc(100vw-12px)] items-center gap-[2px] p-[3px] min-[440px]:gap-[3px]';

    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const slot = this.state.slots[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.tabIndex = -1;
      btn.setAttribute('aria-label', slot.label ? `Slot ${i + 1}: ${slot.label}` : `Slot ${i + 1}: Empty`);
      btn.className =
        'relative flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 transition-transform duration-100 focus:outline-none min-[440px]:h-10 min-[440px]:w-10 sm:h-11 sm:w-11';
      btn.style.backgroundSize = '100% 100%';
      btn.style.backgroundRepeat = 'no-repeat';
      btn.style.imageRendering = 'pixelated';

      // Crisp slot number badge (1..9)
      const num = document.createElement('span');
      num.textContent = String(i + 1);
      num.className =
        'pointer-events-none absolute left-[3px] top-[2px] font-mono text-[9px] font-bold leading-none text-[#e8f8ff]';
      num.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.9)';
      btn.appendChild(num);

      if (slot.item === 'torch') {
        const icon = document.createElement('img');
        icon.src = torchIconUrl;
        icon.alt = 'Torch';
        icon.draggable = false;
        icon.className = 'pointer-events-none h-5 w-5 min-[440px]:h-7 min-[440px]:w-7 sm:h-8 sm:w-8';
        icon.style.imageRendering = 'pixelated';
        btn.appendChild(icon);
        this.torchIconEl = icon;

        const countBadge = document.createElement('span');
        countBadge.className =
          'pointer-events-none absolute bottom-[2px] right-[3px] font-mono text-[10px] font-bold leading-none tabular-nums text-[#fff3cf]';
        countBadge.style.textShadow = '1px 1px 0 #071828, -1px 0 0 #071828, 0 -1px 0 #071828';
        btn.appendChild(countBadge);
        this.torchCountEl = countBadge;
      }

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectSlot(i);
      });

      this.slotEls.push(btn);
      bar.appendChild(btn);
    }

    this.labelEl = document.createElement('div');
    this.labelEl.className =
      'aq-hud-chip pointer-events-none px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.16em] transition-opacity duration-200';
    this.labelEl.style.opacity = '0';

    this.root.append(bar, this.labelEl);
    parent.appendChild(this.root);

    this.onThemeChange = () => {
      const t = getCurrentUiTheme();
      this.normalBgUrl = makeSlotBgDataUrl(false, t);
      this.selectedBgUrl = makeSlotBgDataUrl(true, t);
      this.syncVisuals(false);
    };
    window.addEventListener('aq-theme-change', this.onThemeChange);

    this.syncVisuals(false);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (!visible) {
      this.labelTimer = 0;
      this.labelEl.style.opacity = '0';
    }
  }

  selectSlot(index: number): void {
    const changed = this.state.selectSlot(index);
    if (changed) {
      this.syncVisuals(true);
      this.cb.onSelectChange?.(this.state.selectedIndex, this.state.isTorchEquipped());
    }
  }

  cycle(delta: number): void {
    const changed = this.state.cycle(delta);
    if (changed) {
      this.syncVisuals(true);
      this.cb.onSelectChange?.(this.state.selectedIndex, this.state.isTorchEquipped());
    }
  }

  syncCount(): void {
    const cnt = this.state.getTorchCount();
    if (this.torchCountEl) {
      this.torchCountEl.textContent = String(cnt);
      this.torchCountEl.style.color = cnt > 0 ? '#fff3cf' : '#95b3c9';
    }
    if (this.torchIconEl) {
      this.torchIconEl.style.opacity = cnt > 0 ? '1' : '0.32';
      this.torchIconEl.style.filter = cnt > 0 ? 'none' : 'grayscale(0.85)';
    }
    const slot0 = this.slotEls[0];
    if (slot0) {
      slot0.setAttribute('aria-label', `Slot 1: Torch (${cnt})`);
    }
  }

  tick(dt: number): void {
    if (this.labelTimer > 0) {
      this.labelTimer = Math.max(0, this.labelTimer - dt);
      if (this.labelTimer === 0) {
        this.labelEl.style.opacity = '0';
      }
    }
  }

  private syncVisuals(flashLabel: boolean): void {
    const sel = this.state.selectedIndex;
    for (let i = 0; i < this.slotEls.length; i++) {
      const el = this.slotEls[i];
      const active = i === sel;
      el.style.backgroundImage = `url(${active ? this.selectedBgUrl : this.normalBgUrl})`;
      el.style.transform = active ? 'translateY(1px) scale(1.06)' : 'none';
      el.style.zIndex = active ? '2' : '1';
      el.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const label = this.state.activeSlot.label;
    if (flashLabel && label) {
      this.labelEl.textContent = label;
      this.labelEl.style.opacity = '1';
      this.labelTimer = 1.6;
    } else if (!label) {
      this.labelTimer = 0;
      this.labelEl.style.opacity = '0';
    }
    this.syncCount();
  }

  dispose(): void {
    window.removeEventListener('aq-theme-change', this.onThemeChange);
    this.root.remove();
  }
}
