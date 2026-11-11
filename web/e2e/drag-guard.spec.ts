// Q57 / Q60(3): a Files drop anywhere without a drop zone must not make the browser navigate to (open) the file,
// so the window-level guard cancels dragover and drop for Files only. Other drags (text) are left alone.
import { test, expect } from './fixtures';

for (const path of ['/login', '/r/k3Jw9Qe2Vt7LmP0aXs4rYb#BwcHBwcHBwcHBwcHBwcHBw', '/i/short']) {
  test(`a stray file drop on ${path.split('#')[0]} is cancelled; a text drag is not`, async ({
    receiver,
  }) => {
    await receiver.goto(path);
    const r = await receiver.evaluate(() => {
      const files = new DataTransfer();
      files.items.add(new File(['x'], 'x.txt'));
      const text = new DataTransfer();
      text.setData('text/plain', 'hello');
      const fire = (type: string, dt: DataTransfer) => {
        const e = new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true });
        document.body.dispatchEvent(e);
        return e.defaultPrevented;
      };
      return {
        filesOver: fire('dragover', files),
        filesDrop: fire('drop', files),
        textOver: fire('dragover', text),
        textDrop: fire('drop', text),
      };
    });
    expect(r).toEqual({ filesOver: true, filesDrop: true, textOver: false, textDrop: false });
    expect(new URL(receiver.url()).pathname).toBe(path.split('#')[0]); // still here
  });
}
