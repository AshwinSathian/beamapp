// QR matrix -> one SVG path `d` (no canvas, no data URL, no {@html}). One rect per horizontal run of dark modules,
// in module units; the caller sets viewBox="0 0 n n". Pure, so it is unit-tested without a DOM.
export function qrPath(data: readonly (readonly boolean[])[]): string {
  const out: string[] = [];
  data.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      if (!row[x]) {
        x++;
        continue;
      }
      let len = 1;
      while (row[x + len]) len++;
      out.push(`M${x} ${y}h${len}v1h-${len}z`);
      x += len;
    }
  });
  return out.join('');
}
