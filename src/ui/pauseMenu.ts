/**
 * Aqua Retro-Futurism Pause Menu overlay toggled with Esc or pointer lock release.
 * Provides Resume, Options, Save, Load, Quit to Map Selector, and Quit to Map Generator,
 * with inline save-name prompt and unsaved-changes confirmation (no window.alert/confirm).
 */

import { createAqButton, createAqTitleBar } from './aquaKit';

export type PauseAction = 'load' | 'quitMaps' | 'quitGenerator';

export interface PauseMenuCallbacks {
  onResume: () => void;
  onOptions: () => void;
  onSave: (nameOverride?: string) => Promise<{ ok: boolean; message: string; needsName?: boolean }>;
  onLoad: () => void;
  onQuitToMaps: () => void;
  onQuitToGenerator: () => void;
  isDirty: () => boolean;
  getDefaultSaveName: () => string;
  hasSavedId: () => boolean;
}

type PauseSubView = 'main' | 'saveName' | 'unsaved';

export class PauseMenu {
  private readonly el: HTMLElement;
  private readonly subtitleEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly mainView: HTMLElement;
  private readonly saveNameView: HTMLElement;
  private readonly saveNameInput: HTMLInputElement;
  private readonly unsavedView: HTMLElement;
  private readonly unsavedText: HTMLElement;
  private readonly mainButtons: HTMLButtonElement[] = [];
  private readonly cb: PauseMenuCallbacks;

  private open = false;
  private busy = false;
  private subView: PauseSubView = 'main';
  private pendingAction: PauseAction | null = null;
  private afterSaveAction: PauseAction | null = null;

  constructor(parent: HTMLElement, cb: PauseMenuCallbacks) {
    this.cb = cb;

    this.el = document.createElement('div');
    this.el.className =
      'hidden aq-dialog-scrim pointer-events-auto fixed inset-0 z-35 flex items-center justify-center p-2 sm:p-4';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Pause Menu');

    this.el.addEventListener('keydown', (e) => {
      if (!this.open) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (this.subView !== 'main') {
          this.setSubView('main');
          return;
        }
        if (!this.busy) this.cb.onResume();
        return;
      }
      if (this.subView === 'main' && (e.code === 'ArrowDown' || e.code === 'ArrowUp')) {
        e.preventDefault();
        e.stopPropagation();
        const dir = e.code === 'ArrowDown' ? 1 : -1;
        const idx = this.mainButtons.indexOf(document.activeElement as HTMLButtonElement);
        const nextIdx =
          idx < 0
            ? dir > 0
              ? 0
              : this.mainButtons.length - 1
            : (idx + dir + this.mainButtons.length) % this.mainButtons.length;
        this.mainButtons[nextIdx]?.focus();
      }
    });

    const card = document.createElement('div');
    card.className = 'aq-window aq-enter flex max-h-[calc(100dvh-16px)] w-full max-w-[360px] flex-col sm:max-h-[90vh]';

    card.appendChild(
      createAqTitleBar({
        title: 'Paused',
        onClose: () => {
          if (!this.busy) this.cb.onResume();
        },
        closeLabel: 'Resume game',
      }),
    );

    const body = document.createElement('div');
    body.className = 'aq-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 sm:gap-4 sm:px-6 sm:py-5';

    // Subtitle readout
    this.subtitleEl = document.createElement('div');
    this.subtitleEl.className =
      'aq-well aq-readout truncate px-2.5 py-1.5 text-center text-[11px] font-medium';
    body.appendChild(this.subtitleEl);

    // Main menu buttons
    this.mainView = document.createElement('div');
    this.mainView.className = 'flex flex-col gap-2';

    const pushMain = (
      label: string,
      variant: 'aqua' | 'silver',
      icon: 'play' | 'sliders' | 'save' | 'folder' | 'map' | 'globe',
      onClick: () => void,
    ) => {
      const b = createAqButton(label, {
        variant,
        icon,
        extraClass: 'w-full justify-center py-2',
        onClick,
      });
      this.mainButtons.push(b);
      return b;
    };

    const resumeBtn = pushMain('Resume', 'aqua', 'play', () => {
      if (!this.busy) this.cb.onResume();
    });
    const optionsBtn = pushMain('Options', 'silver', 'sliders', () => {
      if (!this.busy) this.cb.onOptions();
    });
    const saveBtn = pushMain('Save', 'silver', 'save', () => {
      if (!this.busy) void this.handleSaveClick(null);
    });
    const loadBtn = pushMain('Load', 'silver', 'folder', () => {
      if (!this.busy) this.requestAction('load');
    });

    const sep = document.createElement('div');
    sep.className = 'my-0.5 border-t aq-divider';

    const quitMapsBtn = pushMain('Quit to Map Selector', 'silver', 'map', () => {
      if (!this.busy) this.requestAction('quitMaps');
    });
    const quitGenBtn = pushMain('Quit to Map Generator', 'silver', 'globe', () => {
      if (!this.busy) this.requestAction('quitGenerator');
    });

    this.mainView.append(resumeBtn, optionsBtn, saveBtn, loadBtn, sep, quitMapsBtn, quitGenBtn);
    body.appendChild(this.mainView);

    // Inline save name prompt
    this.saveNameView = document.createElement('div');
    this.saveNameView.className = 'hidden flex-col gap-3';
    const saveLabel = document.createElement('label');
    saveLabel.className = 'aq-ink-label flex flex-col gap-1.5 text-[11px] font-semibold';
    saveLabel.textContent = 'Save name';
    this.saveNameInput = document.createElement('input');
    this.saveNameInput.type = 'text';
    this.saveNameInput.maxLength = 64;
    this.saveNameInput.className = 'aq-input w-full px-3 py-2 text-[12px]';
    this.saveNameInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.confirmSaveName();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.setSubView('main');
      }
    });
    saveLabel.appendChild(this.saveNameInput);

    const saveRow = document.createElement('div');
    saveRow.className = 'flex gap-2';
    const saveConfirmBtn = createAqButton('Save', {
      variant: 'aqua',
      icon: 'save',
      extraClass: 'flex-1 justify-center',
      onClick: () => void this.confirmSaveName(),
    });
    const saveCancelBtn = createAqButton('Cancel', {
      variant: 'silver',
      extraClass: 'flex-1 justify-center',
      onClick: () => {
        this.afterSaveAction = null;
        this.setSubView('main');
      },
    });
    saveRow.append(saveConfirmBtn, saveCancelBtn);
    this.saveNameView.append(saveLabel, saveRow);
    body.appendChild(this.saveNameView);

    // Inline unsaved-changes confirmation view
    this.unsavedView = document.createElement('div');
    this.unsavedView.className = 'hidden flex-col gap-3';
    this.unsavedText = document.createElement('p');
    this.unsavedText.className = 'aq-well aq-ink p-3 text-[12px] leading-relaxed';
    this.unsavedText.textContent = 'You have unsaved changes. Save before continuing?';

    const uBtns = document.createElement('div');
    uBtns.className = 'flex flex-col gap-2';
    const saveContinueBtn = createAqButton('Save & Continue', {
      variant: 'aqua',
      icon: 'save',
      extraClass: 'w-full justify-center',
      onClick: () => {
        const act = this.pendingAction;
        this.pendingAction = null;
        if (act) void this.handleSaveClick(act);
      },
    });
    const discardBtn = createAqButton('Discard & Continue', {
      variant: 'danger',
      icon: 'trash',
      extraClass: 'w-full justify-center',
      onClick: () => {
        const act = this.pendingAction;
        this.pendingAction = null;
        this.setSubView('main');
        if (act) this.runAction(act);
      },
    });
    const cancelBtn = createAqButton('Cancel', {
      variant: 'silver',
      extraClass: 'w-full justify-center',
      onClick: () => {
        this.pendingAction = null;
        this.setSubView('main');
      },
    });

    uBtns.append(saveContinueBtn, discardBtn, cancelBtn);
    this.unsavedView.append(this.unsavedText, uBtns);
    body.appendChild(this.unsavedView);

    // Status line
    this.statusEl = document.createElement('div');
    this.statusEl.className = 'aq-ink-muted min-h-[16px] text-center text-[11px] font-medium';
    body.appendChild(this.statusEl);

    card.appendChild(body);
    this.el.appendChild(card);
    parent.appendChild(this.el);
  }

  private setSubView(view: PauseSubView): void {
    this.subView = view;
    this.mainView.classList.toggle('hidden', view !== 'main');
    this.mainView.classList.toggle('flex', view === 'main');
    this.saveNameView.classList.toggle('hidden', view !== 'saveName');
    this.saveNameView.classList.toggle('flex', view === 'saveName');
    this.unsavedView.classList.toggle('hidden', view !== 'unsaved');
    this.unsavedView.classList.toggle('flex', view === 'unsaved');
    if (view === 'main') {
      this.mainButtons[0]?.focus();
    } else if (view === 'saveName') {
      this.saveNameInput.focus();
      this.saveNameInput.select();
    }
  }

  private setStatus(msg: string, tone: 'neutral' | 'ok' | 'err' = 'neutral'): void {
    this.statusEl.textContent = msg;
    this.statusEl.className =
      tone === 'ok'
        ? 'aq-ink-ok min-h-[16px] text-center text-[11px] font-semibold'
        : tone === 'err'
          ? 'aq-ink-err min-h-[16px] text-center text-[11px] font-semibold'
          : 'aq-ink-muted min-h-[16px] text-center text-[11px] font-medium';
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    for (const b of this.mainButtons) b.disabled = busy;
  }

  private runAction(action: PauseAction): void {
    if (action === 'load') this.cb.onLoad();
    else if (action === 'quitMaps') this.cb.onQuitToMaps();
    else this.cb.onQuitToGenerator();
  }

  private requestAction(action: PauseAction): void {
    if (!this.cb.isDirty()) {
      this.runAction(action);
      return;
    }
    this.pendingAction = action;
    const label =
      action === 'load'
        ? 'loading another map'
        : action === 'quitMaps'
          ? 'quitting to the map selector'
          : 'quitting to the map generator';
    this.unsavedText.textContent = `You have unsaved changes. Save before ${label}?`;
    this.setSubView('unsaved');
  }

  private async handleSaveClick(thenAction: PauseAction | null): Promise<void> {
    if (!this.cb.hasSavedId()) {
      this.afterSaveAction = thenAction;
      this.saveNameInput.value = this.cb.getDefaultSaveName();
      this.setSubView('saveName');
      return;
    }
    await this.performSave(undefined, thenAction);
  }

  private async confirmSaveName(): Promise<void> {
    const name = this.saveNameInput.value.trim() || this.cb.getDefaultSaveName();
    const act = this.afterSaveAction;
    this.afterSaveAction = null;
    this.setSubView('main');
    await this.performSave(name, act);
  }

  private async performSave(nameOverride: string | undefined, thenAction: PauseAction | null): Promise<void> {
    this.setBusy(true);
    this.setStatus('Saving...');
    try {
      const res = await this.cb.onSave(nameOverride);
      if (res.needsName) {
        this.afterSaveAction = thenAction;
        this.saveNameInput.value = this.cb.getDefaultSaveName();
        this.setSubView('saveName');
        this.setStatus('');
        return;
      }
      this.setStatus(res.message, res.ok ? 'ok' : 'err');
      if (res.ok && thenAction) {
        this.runAction(thenAction);
      }
    } finally {
      this.setBusy(false);
    }
  }

  isOpen(): boolean {
    return this.open;
  }

  show(mapLabel?: string): void {
    this.open = true;
    this.pendingAction = null;
    this.afterSaveAction = null;
    this.subtitleEl.textContent = mapLabel ?? '';
    this.subtitleEl.classList.toggle('hidden', !mapLabel);
    this.setStatus(this.cb.isDirty() ? 'Unsaved changes' : '');
    this.el.classList.remove('hidden');
    this.setSubView('main');
  }

  hide(): void {
    this.open = false;
    this.pendingAction = null;
    this.afterSaveAction = null;
    this.el.classList.add('hidden');
  }

  dispose(): void {
    this.el.remove();
  }
}
