import type { LunarTheme } from '../special-scenes';

/** Colours of the shaded side, window or lamp, and fabric reflecting light
 * from below. Kept out of the illustration so the same cut-outs also work
 * by day and in the transparent gallery. */
export const nightRooms: Partial<
  Record<
    LunarTheme,
    {
      shade: string;
      side: string;
      bounce: string;
    }
  >
> = {
  'palm-seal': { shade: '#948db4', side: '#ffdeb6', bounce: '#cad0c4' },
  'after-midnight': { shade: '#a287b4', side: '#ffd292', bounce: '#f8d0c5' },
  'hush-bell': { shade: '#9fa6d0', side: '#ffe4b3', bounce: '#f1dfd8' },
  'spring-tide': { shade: '#828cb8', side: '#f5eff8', bounce: '#c8d6f1' },
  'star-embrace': { shade: '#9483c1', side: '#ffe0bc', bounce: '#d5bde9' },
};
