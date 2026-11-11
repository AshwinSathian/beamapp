// Dedicated worker for the OPFS staging sink (sinks.md 1b). Sync access handles exist only in workers. All logic is
// in sinks/opfsStore.ts; this file only binds it to the real origin private file system and the worker port.
import { OpfsStore, serveStore, webLockGuard, type OpfsDirLike } from '../sinks/opfsStore';

const scope = self as unknown as Parameters<typeof serveStore>[0];
serveStore(
  scope,
  new OpfsStore(
    () => navigator.storage.getDirectory() as Promise<unknown> as Promise<OpfsDirLike>,
    webLockGuard,
  ),
);
