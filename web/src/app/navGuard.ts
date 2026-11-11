// The download start is a plain navigation (receiver.browser.ts startDownload); it fires `beforeunload`, and a
// "Leave site?" dialog whose Stay answer cancels the download. The guard is lifted for a moment around that click.
/** How long the leave warning stays off after a stream download starts. */
export const STREAM_START_GRACE_MS = 1000;
let until = 0;
export function streamStarting(now = Date.now()): void {
  until = now + STREAM_START_GRACE_MS;
}
export function leaveGuardOff(now = Date.now()): boolean {
  return now < until;
}
