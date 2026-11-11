// The icon map must equal design/icons/icons.svg (the designer's source) symbol for symbol.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ICONS, ICON_NAMES } from './icons';

const svg = readFileSync(new URL('../../../design/icons/icons.svg', import.meta.url), 'utf8');
const symbols = [...svg.matchAll(/<symbol id="i-([^"]+)"([^>]*)>([\s\S]*?)<\/symbol>/g)];

describe('icons', () => {
  it('has exactly the sprite symbols', () => {
    expect(symbols.map((m) => m[1]).sort()).toEqual([...ICON_NAMES].sort());
  });

  it.each(symbols.map((m) => [m[1], m[2], m[3]] as const))('%s matches its symbol', (name, attrs, body) => {
    const def = ICONS[name as keyof typeof ICONS];
    expect(attrs).toContain(`viewBox="${def.box}"`);
    const sw = /stroke-width="([\d.]+)"/.exec(attrs ?? '');
    expect(sw ? Number(sw[1]) : 0).toBe(def.sw);
    const shapes = [...(body ?? '').matchAll(/<(path|rect|circle)\b([^>]*)\/>/g)].map((m) => {
      const a = (k: string) => (m[2] ?? '').match(new RegExp(`\\b${k}="([^"]*)"`))?.[1] ?? '';
      if (m[1] === 'path') return ['path', a('d')];
      if (m[1] === 'rect') return ['rect', ...['x', 'y', 'width', 'height', 'rx'].map((k) => Number(a(k)))];
      return ['circle', ...['cx', 'cy', 'r'].map((k) => Number(a(k)))];
    });
    // every drawn element must have been parsed (a self-closing-only regex would silently skip others)
    expect(shapes.length).toBe([...(body ?? '').matchAll(/<(path|rect|circle)\b/g)].length);
    expect(shapes).toEqual(def.shapes.map((s) => [...s]));
  });
});
