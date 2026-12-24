/**
 * Pure 9-slot Minecraft-style hotbar state (slots 1–9) with stack count support (16 torches).
 * ZERO Three.js or DOM imports so it is directly unit-testable.
 */

export type HotbarItemId = 'torch';

export interface HotbarSlot {
  /** 0-based index (0..8), displayed as keys 1..9. */
  index: number;
  item: HotbarItemId | null;
  label: string;
  count?: number;
  maxCount?: number;
}

export const HOTBAR_SLOT_COUNT = 9;
export const MAX_TORCH_STACK = 16;

export function createDefaultHotbarSlots(torchCount = MAX_TORCH_STACK): HotbarSlot[] {
  const clamped = clampTorchCount(torchCount);
  const slots: HotbarSlot[] = [];
  for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
    if (i === 0) {
      slots.push({
        index: i,
        item: 'torch',
        label: 'Torch',
        count: clamped,
        maxCount: MAX_TORCH_STACK,
      });
    } else {
      slots.push({ index: i, item: null, label: '' });
    }
  }
  return slots;
}

export function clampTorchCount(count: number): number {
  if (!Number.isFinite(count)) return MAX_TORCH_STACK;
  return Math.max(0, Math.min(MAX_TORCH_STACK, Math.floor(count)));
}

export class HotbarState {
  readonly slots: HotbarSlot[];
  private selectedIdx: number;

  constructor(initialIndex = 1, initialTorchCount = MAX_TORCH_STACK) {
    this.slots = createDefaultHotbarSlots(initialTorchCount);
    this.selectedIdx = normalizeSlotIndex(initialIndex);
  }

  get selectedIndex(): number {
    return this.selectedIdx;
  }

  get activeSlot(): HotbarSlot {
    return this.slots[this.selectedIdx];
  }

  get activeItem(): HotbarItemId | null {
    return this.slots[this.selectedIdx].item;
  }

  getTorchCount(): number {
    return this.slots[0].count ?? 0;
  }

  setTorchCount(count: number): void {
    this.slots[0].count = clampTorchCount(count);
  }

  consumeTorch(): boolean {
    const cur = this.getTorchCount();
    if (cur <= 0) return false;
    this.slots[0].count = cur - 1;
    return true;
  }

  /** Adds torches back to slot 1 (capped at 16). Returns how many were actually added. */
  addTorch(amount = 1): number {
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    const cur = this.getTorchCount();
    const next = Math.min(MAX_TORCH_STACK, cur + Math.floor(amount));
    this.slots[0].count = next;
    return next - cur;
  }

  /** True when the torch slot is selected (even if empty, for slot selection checks). */
  isTorchEquipped(): boolean {
    return this.activeItem === 'torch';
  }

  /** True when the torch slot is selected AND the player actually holds at least 1 torch. */
  isTorchHeld(): boolean {
    return this.activeItem === 'torch' && this.getTorchCount() > 0;
  }

  selectSlot(index: number): boolean {
    const next = normalizeSlotIndex(index);
    if (next === this.selectedIdx) return false;
    this.selectedIdx = next;
    return true;
  }

  cycle(delta: number): boolean {
    if (!Number.isFinite(delta) || delta === 0) return false;
    const step = delta > 0 ? 1 : -1;
    const next = ((this.selectedIdx + step) % HOTBAR_SLOT_COUNT + HOTBAR_SLOT_COUNT) % HOTBAR_SLOT_COUNT;
    return this.selectSlot(next);
  }
}

export function normalizeSlotIndex(idx: number): number {
  if (!Number.isFinite(idx)) return 0;
  return Math.max(0, Math.min(HOTBAR_SLOT_COUNT - 1, Math.floor(idx)));
}
