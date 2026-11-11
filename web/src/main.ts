import { mount } from 'svelte';
import App from './ui/App.svelte';
import './styles/app.css';

const target = document.getElementById('app');
if (!target) throw new Error('missing #app');
mount(App, { target });

// sinks.md 3: /sw.js, scope /. A failed registration only costs the stream download path (sink select falls back).
if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}
