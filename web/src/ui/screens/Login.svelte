<script lang="ts">
  import type { OwnerFlow } from '../../flows/owner.svelte';
  import LoginForm from '../LoginForm.svelte';
  import Notice from '../Notice.svelte';

  // screens.md 4 login: notice layout, no BeamLine. The flow posts the passphrase; this screen only wires it.
  interface Props {
    owner: OwnerFlow;
    onsignedin: () => void;
  }
  let { owner, onsignedin }: Props = $props();

  async function submit(passphrase: string) {
    if (await owner.signIn(passphrase)) onsignedin();
  }
  // No copy.md key for the countdown (Q59).
  const wait = $derived(owner.waitLeft > 0 ? `Try again in ${owner.waitLeft} s.` : undefined);
</script>

<Notice center title="Sign in to send" meta={wait}>
  <LoginForm onsubmit={submit} busy={owner.busy} error={owner.loginError} disabled={owner.waitLeft > 0} />
</Notice>
