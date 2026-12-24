/**
 * Minecraft-style top hotbar (slots 1–9) with authentic PSX textures,
 * Bayer 4×4 dithering, beveled stone/iron frames, and crisp pixel-art icons.
 */

import { bayerThreshold } from '../style/dither';
import { HOTBAR_SLOT_COUNT, HotbarState } from '../world/hotbarState';

export interface HotbarCallbacks {
  onSelectChange?: (slotIndex: number, torchEquipped: boolean) => void;
}

function makeSlotBgDataUrl(selected: boolean): string {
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

      let r = 24;
      let g = 22;
      let bl = 18;
      let a = 228;

      if (selected) {
        if (outer) {
          r = 16; g = 12; bl = 8; a = 255;
        } else if (border) {
          // Warm burnished brass/amber bevel frame
          const shade = topLeft ? 1.15 : botRight ? 0.72 : 0.92;
          r = Math.min(255, Math.round((214 + b * 24) * shade));
          g = Math.min(255, Math.round((166 + b * 20) * shade));
          bl = Math.min(255, Math.round((86 + b * 14) * shade));
          a = 255;
        } else {
          // Subtle dithered inner dark recess with faint warm center
          const cx = Math.abs(x - s * 0.5) / (s * 0.5);
          const cy = Math.abs(y - s * 0.5) / (s * 0.5);
          const grad = 1 - Math.max(cx, cy) * 0.4;
          r = Math.round(46 * grad + b * 14);
          g = Math.round(37 * grad + b * 12);
          bl = Math.round(25 * grad + b * 10);
          a = 236;
        }
      } else {
        if (outer) {
          r = 10; g = 9; bl = 8; a = 245;
        } else if (border) {
          // Classic muted PS1 stone/iron bevel
          const isHi = topLeft && !botRight;
          r = Math.round((isHi ? 92 : 42) + b * 16);
          g = Math.round((isHi ? 86 : 39) + b * 14);
          bl = Math.round((isHi ? 74 : 33) + b * 12);
          a = 245;
        } else {
          const cx = Math.abs(x - s * 0.5) / (s * 0.5);
          const cy = Math.abs(y - s * 0.5) / (s * 0.5);
          const grad = 0.72 + Math.max(cx, cy) * 0.25;
          r = Math.round(28 * grad + b * 12);
          g = Math.round(26 * grad + b * 10);
          bl = Math.round(22 * grad + b * 9);
          a = 212;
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
  private readonly normalBgUrl: string;
  private readonly selectedBgUrl: string;
  private readonly cb: HotbarCallbacks;
  private labelTimer = 0;

  constructor(parent: HTMLElement, cb: HotbarCallbacks = {}, initialSlot = 1) {
    this.cb = cb;
    this.state = new HotbarState(initialSlot);
    this.normalBgUrl = makeSlotBgDataUrl(false);
    this.selectedBgUrl = makeSlotBgDataUrl(true);
    const torchIconUrl = makeTorchIconDataUrl();

    this.root = document.createElement('div');
    this.root.className =
      'hidden pointer-events-none fixed left-1/2 top-2.5 z-20 flex -translate-x-1/2 flex-col items-center gap-1 select-none';
    this.root.setAttribute('aria-label', 'Item bar');

    const bar = document.createElement('div');
    bar.className =
      'pointer-events-auto flex items-center gap-[3px] border-2 border-[#12100d] bg-[#161411]/90 p-[3px]';
    bar.style.boxShadow = '0 2px 0 rgba(0,0,0,0.85)';

    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const slot = this.state.slots[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.tabIndex = -1;
      btn.setAttribute('aria-label', slot.label ? `Slot ${i + 1}: ${slot.label}` : `Slot ${i + 1}: Empty`);
      btn.className =
        'relative flex h-10 w-10 cursor-pointer items-center justify-center border-0 bg-transparent p-0 focus:outline-none sm:h-11 sm:w-11';
      btn.style.backgroundSize = '100% 100%';
      btn.style.backgroundRepeat = 'no-repeat';
      btn.style.imageRendering = 'pixelated';

      // Crisp slot number badge (1..9)
      const num = document.createElement('span');
      num.textContent = String(i + 1);
      num.className =
        'pointer-events-none absolute left-[3px] top-[1px] font-mono text-[9px] font-bold leading-none text-[#c6bca6]';
      num.style.textShadow = '1px 1px 0 #090806';
      btn.appendChild(num);

      if (slot.item === 'torch') {
        const icon = document.createElement('img');
        icon.src = torchIconUrl;
        icon.alt = 'Torch';
        icon.draggable = false;
        icon.className = 'pointer-events-none h-7 w-7 sm:h-8 sm:w-8';
        icon.style.imageRendering = 'pixelated';
        btn.appendChild(icon);
        this.torchIconEl = icon;

        const countBadge = document.createElement('span');
        countBadge.className =
          'pointer-events-none absolute bottom-[1px] right-[3px] font-mono text-[10px] font-bold leading-none tabular-nums text-[#fff3cf]';
        countBadge.style.textShadow = '1px 1px 0 #090806, -1px 0 0 #090806, 0 -1px 0 #090806';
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
      'pointer-events-none px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-[#f0d090] transition-opacity duration-200';
    this.labelEl.style.textShadow = '1px 1px 0 #090806';
    this.labelEl.style.opacity = '0';

    this.root.append(bar, this.labelEl);
    parent.appendChild(this.root);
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
      this.torchCountEl.style.color = cnt > 0 ? '#fff3cf' : '#8c8070';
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
    this.root.remove();
  }
}
