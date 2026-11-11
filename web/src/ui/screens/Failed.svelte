<script lang="ts">
  import type { ErrorCode } from '../../flows/errors';
  import Button from '../Button.svelte';
  import { errorCopy } from '../errors';
  import Notice from '../Notice.svelte';

  // Full error screen for the owner shell (a session check or sign out that could not reach the server).
  interface Props {
    code: ErrorCode;
    onretry: () => void;
  }
  let { code, onretry }: Props = $props();
  const c = $derived(errorCopy(code, 's'));
</script>

<Notice center title={c.title} lead={c.body}>
  {#snippet actions()}
    <Button variant="primary" onclick={onretry}>Try again</Button>
  {/snippet}
</Notice>
