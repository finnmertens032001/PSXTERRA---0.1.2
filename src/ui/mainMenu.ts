/**
 * Aqua Retro-Futurism Main Menu screen:
 * Launches PSX Terra with a serene 2001 Frutiger Aero atmospheric backdrop,
 * frosted Mac OS X Aqua glass window, crystal globe emblem, and glossy controls.
 * Preserves New Map, Load Map, Options, and ArrowUp/ArrowDown keyboard navigation.
 */

import backdropUrl from '../assets/images/aqua_menu_backdrop_1798288813444.jpg';
import emblemUrl from '../assets/images/psx_terra_emblem_1798288813295.jpg';
import { createAqButton, createAqTitleBar } from './aquaKit';

export interface MainMenuCallbacks {
  onNewMap: () => void;
  onLoadMap: () => void;
  onOptions: () => void;
}

export class MainMenu {
  private readonly el: HTMLElement;
  private readonly buttons: HTMLButtonElement[] = [];

  constructor(parent: HTMLElement, cb: MainMenuCallbacks) {
    this.el = document.createElement('div');
    this.el.className =
      'aq-app-backdrop pointer-events-auto fixed inset-0 z-30 flex h-[100dvh] w-full flex-col items-center justify-center overflow-hidden p-3 sm:p-6';
    this.el.setAttribute('aria-label', 'Main Menu');

    const bgImg = document.createElement('div');
    bgImg.className = 'aq-backdrop-img';
    bgImg.style.backgroundImage = `url(${backdropUrl})`;
    this.el.appendChild(bgImg);

    const scrim = document.createElement('div');
    scrim.className = 'aq-app-scrim pointer-events-none fixed inset-0';
    this.el.appendChild(scrim);

    this.el.addEventListener('keydown', (e) => {
      if (e.code !== 'ArrowDown' && e.code !== 'ArrowUp') return;
      e.preventDefault();
      const dir = e.code === 'ArrowDown' ? 1 : -1;
      const idx = this.buttons.indexOf(document.activeElement as HTMLButtonElement);
      const nextIdx =
        idx < 0
          ? dir > 0
            ? 0
            : this.buttons.length - 1
          : (idx + dir + this.buttons.length) % this.buttons.length;
      this.buttons[nextIdx]?.focus();
    });

    const win = document.createElement('div');
    win.className = 'aq-window aq-enter relative z-10 flex max-h-[calc(100dvh-24px)] w-full max-w-[390px] flex-col';

    win.appendChild(
      createAqTitleBar({
        title: 'PSX Terra',
      }),
    );

    const body = document.createElement('div');
    body.className = 'aq-scroll flex min-h-0 flex-col items-center gap-4 overflow-y-auto px-5 py-5 sm:gap-6 sm:px-8 sm:py-7';

    // Brand Lockup: Crystal globe emblem + crisp 2001 system title
    const brand = document.createElement('div');
    brand.className = 'flex flex-col items-center gap-2.5 text-center sm:gap-3';

    const socket = document.createElement('div');
    socket.className = 'aq-emblem-socket h-[52px] w-[52px] sm:h-[64px] sm:w-[64px]';
    const emblem = document.createElement('img');
    emblem.src = emblemUrl;
    emblem.alt = 'PSX Terra crystal globe emblem';
    emblem.width = 60;
    emblem.height = 60;
    emblem.draggable = false;
    emblem.className = 'h-full w-full object-cover';
    socket.appendChild(emblem);

    const titleWrap = document.createElement('div');
    titleWrap.className = 'flex flex-col items-center gap-1';

    const title = document.createElement('h1');
    title.className = 'aq-ink-strong text-[19px] font-bold tracking-[0.02em] sm:text-[22px]';
    title.textContent = 'Real Terrain Walker';

    const subtitle = document.createElement('div');
    subtitle.className = 'aq-ink-muted text-[11px] font-medium tracking-[0.06em]';
    subtitle.textContent = '1:1 Terrain Explorer · PSX Edition';

    titleWrap.append(title, subtitle);
    brand.append(socket, titleWrap);
    body.appendChild(brand);

    // Primary & secondary Aqua controls
    const nav = document.createElement('div');
    nav.className = 'flex w-full flex-col gap-2.5';

    const newMapBtn = createAqButton('New Map', {
      variant: 'aqua',
      size: 'lg',
      icon: 'globe',
      extraClass: 'w-full justify-center',
      onClick: cb.onNewMap,
    });
    const loadMapBtn = createAqButton('Load Map', {
      variant: 'silver',
      size: 'lg',
      icon: 'folder',
      extraClass: 'w-full justify-center',
      onClick: cb.onLoadMap,
    });
    const optionsBtn = createAqButton('Options', {
      variant: 'silver',
      size: 'lg',
      icon: 'sliders',
      extraClass: 'w-full justify-center',
      onClick: cb.onOptions,
    });

    this.buttons.push(newMapBtn, loadMapBtn, optionsBtn);
    nav.append(newMapBtn, loadMapBtn, optionsBtn);
    body.appendChild(nav);

    // Subtle recessed footer note
    const note = document.createElement('div');
    note.className = 'aq-well aq-ink-muted w-full px-3.5 py-2 text-center text-[11px] leading-snug';
    note.textContent = 'Generate and explore real-world terrain up to 7×7 km with offline saves.';
    body.appendChild(note);

    win.appendChild(body);
    this.el.appendChild(win);
    parent.appendChild(this.el);
  }

  show(): void {
    this.el.classList.remove('hidden');
    this.buttons[0]?.focus();
  }

  hide(): void {
    this.el.classList.add('hidden');
  }

  dispose(): void {
    this.el.remove();
  }
}
