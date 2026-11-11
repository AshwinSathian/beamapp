import { mount } from 'svelte';
import App from './ui/App.svelte';
import './styles/app.css';

const target = document.getElementById('app');
if (!target) throw new Error('missing #app');
mount(App, { target });

// sinks.md 3: /sw.js, scope /. The build emits sw.js as an ES module (it imports the shared streams chunk), so it must
// be registered as one: a classic registration fails with "script evaluation failed" and swStream is never true (Q66).
// A failed registration only costs the stream download path (sink select falls back).
if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js', { scope: '/', type: 'module' }).catch(() => {});
}
