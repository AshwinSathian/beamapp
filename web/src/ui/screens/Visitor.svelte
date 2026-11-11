<script lang="ts">
  import Notice from '../Notice.svelte';

  // screens.md 4 visitor-home. "Owner sign in" is a plain text link to /login.
  interface Props {
    onnavigate: (path: string) => void;
  }
  let { onnavigate }: Props = $props();
</script>

<Notice
  center
  title="This BeamApp belongs to someone else"
  lead="If someone is sending you files, open the link they gave you."
>
  <p>
    <a
      href="/login"
      onclick={(e) => {
        e.preventDefault();
        onnavigate('/login');
      }}>Owner sign in</a
    >
  </p>
</Notice>
