// Icon set as data (no {@html}, no inline sprite: CSP). Mirrors design/icons/icons.svg symbol for symbol;
// icons.test.ts fails if the two drift. 24x24 grid, round caps and joins, currentColor.
type Shape =
  | readonly ['path', string]
  | readonly ['rect', number, number, number, number, number]
  | readonly ['circle', number, number, number];

interface IconDef {
  /** viewBox */
  box: string;
  /** Stroke width; 0 means the shapes are filled (the mark). */
  sw: number;
  shapes: readonly Shape[];
}

const g = (...shapes: Shape[]): IconDef => ({ box: '0 0 24 24', sw: 1.75, shapes });

export const ICONS = {
  file: g(['path', 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z'], ['path', 'M14 3v5h5']),
  folder: g(['path', 'M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z']),
  text: g(['path', 'M5 6h14M5 10.5h14M5 15h9'], ['path', 'M5 19.5h6']),
  link: g(
    ['path', 'M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1'],
    ['path', 'M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1'],
  ),
  copy: g(['rect', 8, 8, 12, 12, 2.5], ['path', 'M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2']),
  check: { box: '0 0 24 24', sw: 2, shapes: [['path', 'M5 12.5l4.5 4.5L19 7.5']] },
  close: g(['path', 'M6 6l12 12M18 6L6 18']),
  alert: g(['circle', 12, 12, 9], ['path', 'M12 7.5v5.5'], ['path', 'M12 16.5v.01']),
  download: g(['path', 'M12 4v11'], ['path', 'M7.5 10.5L12 15l4.5-4.5'], ['path', 'M5 19.5h14']),
  share: g(
    ['path', 'M12 3.5v11'],
    ['path', 'M8 7.5l4-4 4 4'],
    [
      'path',
      'M8 11H6.5A1.5 1.5 0 0 0 5 12.5v6A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-6a1.5 1.5 0 0 0-1.5-1.5H16',
    ],
  ),
  retry: g(['path', 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3'], ['path', 'M19.5 4.5v4h-4']),
  plus: g(['path', 'M12 5v14M5 12h14']),
  screen: g(['rect', 7, 2.5, 10, 19, 2.5], ['path', 'M11 18.5h2']),
  qr: g(
    ['rect', 4, 4, 6, 6, 1],
    ['rect', 14, 4, 6, 6, 1],
    ['rect', 4, 14, 6, 6, 1],
    ['path', 'M14 14h2v2M20 14v.01M14 20h.01M17 17h3v3h-3z'],
  ),
  lock: g(['rect', 5, 10.5, 14, 10, 2.5], ['path', 'M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5']),
  // The mark: two device nodes joined by the beam. Filled.
  mark: {
    box: '0 0 32 16',
    sw: 0,
    shapes: [
      ['circle', 5, 8, 4.5],
      ['rect', 7, 6, 18, 4, 2],
      ['circle', 27, 8, 4.5],
    ],
  },
} as const satisfies Record<string, IconDef>;

export type IconName = keyof typeof ICONS;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];
export type { IconDef, Shape };
