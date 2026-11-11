<script lang="ts">
  import { pickedFromInput, type Picked } from './dropEntries';

  // Never shown: the Choose buttons call openFiles()/openFolder() through bind:this (components.md FilePicker).
  // The folder input is omitted on iOS, which has no folder picker (frontend.md 6).
  interface Props {
    onpick: (picked: Picked[]) => void;
    folder?: boolean;
  }
  let { onpick, folder = true }: Props = $props();
  let files: HTMLInputElement;
  let dir: HTMLInputElement | undefined = $state();

  export function openFiles() {
    files.click();
  }
  export function openFolder() {
    dir?.click();
  }

  function change(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const picked = pickedFromInput(input.files ?? []);
    input.value = ''; // choosing the same files again must fire change again
    if (picked.length) onpick(picked);
  }
</script>

<input
  bind:this={files}
  type="file"
  multiple
  hidden
  tabindex="-1"
  onchange={change}
  data-testid="pick-files"
/>
{#if folder}
  <input
    bind:this={dir}
    type="file"
    multiple
    webkitdirectory
    hidden
    tabindex="-1"
    onchange={change}
    data-testid="pick-folder"
  />
{/if}
