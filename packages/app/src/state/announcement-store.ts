import { create } from 'zustand';

/** How long a confirmation stays on screen, ms. */
const SHOWN_MS = 5000;

/**
 * A short confirmation that something was done ("… is in the library"). Unlike the
 * notice, which reports what could not be done and stays until dismissed, it is quiet and
 * goes away by itself.
 */
interface AnnouncementState {
  readonly announcement: string | null;
  announce(text: string): void;
  dismiss(): void;
}

let timer: ReturnType<typeof setTimeout> | undefined;

export const useAnnouncementStore = create<AnnouncementState>()((set) => ({
  announcement: null,
  announce: (text) => {
    if (timer !== undefined) clearTimeout(timer);
    set({ announcement: text });
    timer = setTimeout(() => {
      set({ announcement: null });
    }, SHOWN_MS);
  },
  dismiss: () => {
    if (timer !== undefined) clearTimeout(timer);
    set({ announcement: null });
  },
}));
