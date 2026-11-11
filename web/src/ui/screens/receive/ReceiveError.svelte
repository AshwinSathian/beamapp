<script lang="ts">
  import Button from '../../Button.svelte';
  import ErrorPanel from '../../ErrorPanel.svelte';
  import Screen from '../../Screen.svelte';
  import StageHeader from '../../StageHeader.svelte';
  import { copyText } from '../../clipboard';
  import { errorCopy, type ErrorAction } from '../../errors';
  import { formatSize } from '../../format';
  import type { ReceiverSession } from '../../../flows/receiver.session.svelte';
  import { blobCap } from '../../../sinks/select';

  // Failed receiver states (screens.md 3 "Receiver errors"). Title, body, actions and detail come from the catalog
  // (errors.ts, copy.md 7); the BeamLine above shows the stage and the failed end. An action that cannot be honoured
  // from here (the link is already used, the transfer is over) is not shown: the screen never offers a dead button.
  interface Props {
    session: ReceiverSession;
    browser: string;
    ios: boolean;
    android: boolean;
  }
  let { session, browser, ios, android }: Props = $props();
  const FSI = String.fromCharCode(0x2068); // isolate an untrusted folder name for bidi
  const PDI = String.fromCharCode(0x2069);
  const s = $derived(session.state);
  const code = $derived(s.error ?? 'unexpected');
  const c = $derived(
    errorCopy(code, 'r', {
      ...(session.inAppName && { app: session.inAppName }),
      browser,
      cap: formatSize(blobCap(ios)),
      size:
        code === 'too_large_for_browser'
          ? formatSize(Math.max(0, ...session.entries.map((e) => e.size))) // the reducer drops a refused manifest
          : formatSize(Math.max(0, s.progress.totalBytes - s.progress.writtenBytes)),
      folder: session.destination?.folder
        ? `${FSI}${session.destination.folder}${PDI}`
        : 'the folder you chose',
      n: s.doneFiles.length,
    }),
  );

  async function copyLink() {
    const link = session.link;
    if (link) session.toast = (await copyText(link)) ? 'Link copied' : 'Press Ctrl+C or ⌘C to copy';
  }
  function openInChrome() {
    const k = session.link?.split('/r/')[1];
    if (k)
      location.href = `intent://${location.host}/r/${k}#Intent;scheme=https;package=com.android.chrome;end`;
  }

  // What each catalog action does on this screen, or null when it cannot (link gone, transfer over).
  const handlers: Partial<Record<ErrorAction, () => void>> = $derived({
    reload: () => {
      location.reload();
    },
    close: () => {
      session.close();
    },
    decline: () => {
      session.close(); // the transfer already stopped; nothing is left to decline
    },
    ...(session.link && { copyLink: () => void copyLink() }),
    ...(session.link && android && code === 'in_app_browser' && { openInChrome }),
    ...(session.canRetry && {
      tryAgain: () => {
        session.retry();
      },
    }),
  });
  // connect_failed: the claim is used and the key is gone, so Try again / Start over cannot work; Close is all there is.
  const closeOnly = $derived(code === 'connect_failed' || code === 'connect_failed_relay_off');
  const actions = $derived(
    closeOnly
      ? [{ id: 'close' as const, label: 'Close' }]
      : [c.primary, c.secondary].filter((a) => a !== undefined && handlers[a.id] !== undefined),
  );
</script>

{#snippet closedStage()}
  <!-- recv-closed on an error screen: the tab would not close; no "everything arrived" lead. -->
  <div class="head" data-reveal style:--i={0}>
    <StageHeader title="You can close this tab" />
  </div>
{/snippet}
{#snippet stage()}
  <div class="head" data-reveal style:--i={0}>
    <StageHeader title={c.title} lead={c.body} />
  </div>
  {#if actions.length > 0}
    <div class="actions" data-reveal style:--i={1}>
      {#each actions as a, i (a?.id)}
        {#if a}
          <Button
            variant={i === 0 ? (a.id === 'close' ? 'secondary' : 'primary') : 'secondary'}
            icon={a.id === 'copyLink' ? 'copy' : a.id === 'tryAgain' ? 'retry' : undefined}
            onclick={() => {
              handlers[a.id]?.();
            }}>{a.label}</Button
          >
        {/if}
      {/each}
    </div>
  {/if}
  {#if c.meta}<p class="meta" data-reveal style:--i={2}>{c.meta}</p>{/if}
{/snippet}
{#snippet object()}
  {#if c.detail}<ErrorPanel heading={c.detail.heading} body={c.detail.body} />{/if}
{/snippet}

{#if session.closed}
  <Screen stage={closedStage} />
{:else}
  <Screen {stage} object={c.detail ? object : undefined} />
{/if}

<style>
  .head {
    display: grid;
    gap: var(--b-space-5);
  }
  .meta {
    margin: 0;
    font-size: var(--b-fs-meta);
    color: var(--b-text-3);
  }
</style>
