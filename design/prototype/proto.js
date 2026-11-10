// Prototype renderer. Not app code. ?s=<screen id> renders one <template>; no query shows the index.
// Each <template> carries the shell state as data attributes so the header and BeamLine stay identical everywhere.
const ICONS = '../icons/icons.svg';
const icon = (name, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="${ICONS}#i-${name}"/></svg>`;

const params = new URLSearchParams(location.search);
const id = params.get('s');
const root = document.getElementById('root');

function header(kind) {
  if (kind === 'none') return '';
  const right =
    kind === 'owner'
      ? `<div class="c-header-actions"><a class="c-btn c-btn--ghost c-btn--sm" href="?s=invites">Invites</a><button class="c-btn c-btn--ghost c-btn--sm">Sign out</button></div>`
      : '';
  return `<header class="c-header"><a class="c-wordmark" href="?s=send-home"><svg aria-hidden="true" viewBox="0 0 32 16"><use href="${ICONS}#i-mark"/></svg><span translate="no">BeamApp</span></a>${right}</header>`;
}

function beamline(d) {
  if (!d.track) return '';
  const p = Number(d.p ?? 0);
  const track = {
    rest: `<div class="c-track c-track--rest"><span class="c-track__fill b-beam-draw" style="--p:${p}"></span></div>`,
    glint: `<div class="c-track c-track--rest"><span class="c-track__glint b-glint"></span></div>`,
    fill: `<div class="c-track" role="progressbar" aria-label="Transfer progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(p * 100)}"><span class="c-track__fill" style="--p:${p}"></span></div>`,
    done: `<div class="c-track"><span class="c-track__fill b-beam-draw" style="--p:1"></span></div>`,
    error: `<div class="c-track c-track--rest c-track--error"><span class="c-track__fill" style="--p:${p}"></span></div>`,
  }[d.track];
  const toNode = `<span class="c-node c-node--${d.toNode ?? 'empty'} ${d.track === 'done' ? 'b-arrive' : ''} c-beamline__nto"></span>`;
  const stage = d.stage
    ? `<p class="c-beamline__stage ${d.stageKind ? 'c-beamline__stage--' + d.stageKind : ''}" aria-live="polite">${d.stage}</p>`
    : '';
  const path = d.path ? `<span class="c-pathtag ${d.path === 'Relayed' ? 'c-pathtag--relayed' : ''}">${d.path}</span>` : '';
  const fromNode = `<span class="c-node ${d.fromNode ? 'c-node--' + d.fromNode : ''} c-beamline__nfrom"></span>`;
  return `<div class="c-beamline" role="group" aria-label="Connection">
    <div class="c-beamline__head"><span class="c-beamline__who c-beamline__who--from"><span class="c-beamline__name">${d.from}</span><span class="c-beamline__state">${d.fromState ?? ''}</span></span>
    <span class="c-beamline__who c-beamline__who--to"><span class="c-beamline__name">${d.to}</span><span class="c-beamline__state">${d.toState ?? ''}</span></span></div>
    ${fromNode}${track}${toNode}
    <div class="c-beamline__foot">${stage}${path}</div>
  </div>`;
}

function render() {
  const tpl = id && document.getElementById(id);
  if (!tpl) {
    const items = [...document.querySelectorAll('template')]
      .map((t) => `<li><a href="?s=${t.id}">${t.dataset.title ?? t.id}</a></li>`)
      .join('');
    root.innerHTML = `<main class="proto-index"><h1 class="t-title">BeamApp prototype</h1><p class="t-lead">Every screen and state. Open one, then resize between 390 and 1440 pixels.</p><ul>${items}</ul></main>`;
    return;
  }
  const d = tpl.dataset;
  document.title = `${d.title ?? id} · BeamApp prototype`;
  const banner = d.banner
    ? `<div class="c-banner" role="status">${icon('screen')}<span>${d.banner}</span></div>`
    : '';
  root.innerHTML = `<div class="c-shell">${header(d.header ?? 'owner')}${beamline(d)}${banner}<main class="c-main ${d.single ? 'c-main--single' : ''}" id="main"></main></div>`;
  const main = root.querySelector('main');
  main.append(tpl.content.cloneNode(true));
  // Expand <i data-i="name"> placeholders into sprite icons.
  root.querySelectorAll('i[data-i]').forEach((el) => (el.outerHTML = icon(el.dataset.i, el.className)));
  // Stagger arrivals: --i on each [data-reveal] in order.
  root.querySelectorAll('[data-reveal]').forEach((el, i) => el.style.setProperty('--i', i));
  // Glint travels the measured width of its track.
  root.querySelectorAll('.c-track').forEach((t) => t.style.setProperty('--track-w', t.clientWidth + 'px'));
  if (d.overlay) {
    // Dialogs move focus to their title (not to a button: Allow must be a deliberate choice).
    const o = document.getElementById(d.overlay);
    root.append(o.content.cloneNode(true));
    root.querySelectorAll('i[data-i]').forEach((el) => (el.outerHTML = icon(el.dataset.i, el.className)));
    root.querySelector('.c-dialog__title')?.focus();
  }
}

render();
