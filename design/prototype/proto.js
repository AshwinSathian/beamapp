// Prototype renderer. Not app code. ?s=<screen id> renders one <template>; no query shows the index.
// Each <template> carries the shell state as data attributes so the header and BeamLine stay identical everywhere.
const ICONS = '../icons/icons.svg';
const icon = (name, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="${ICONS}#i-${name}"/></svg>`;

const params = new URLSearchParams(location.search);
const id = params.get('s');
const root = document.getElementById('root');

function header(kind) {
  if (kind === 'none') return '';
  // M1 owner header: Sign out only. Invites appears from M2 (data-header="owner-m2").
  const invites = kind === 'owner-m2' ? `<a class="c-btn c-btn--ghost c-btn--sm" href="?s=invites">Invites</a>` : '';
  const right = kind.startsWith('owner')
    ? `<div class="c-header-actions">${invites}<button class="c-btn c-btn--ghost c-btn--sm">Sign out</button></div>`
    : '';
  return `<header class="c-header"><a class="c-wordmark" href="?s=send-home"><svg aria-hidden="true" viewBox="0 0 32 16"><use href="${ICONS}#i-mark"/></svg><span translate="no">BeamApp</span></a>${right}</header>`;
}

function beamline(d) {
  if (!d.track) return '';
  const p = Number(d.p ?? 0);
  const track = {
    rest: `<div class="c-track c-track--rest"><span class="c-track__fill b-beam-draw" style="--p:${p}"></span></div>`,
    glint: `<div class="c-track c-track--rest"><span class="c-track__glint b-glint"></span></div>`,
    fill: `<div class="c-track" role="progressbar" aria-label="Transfer progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.floor(p * 100)}" aria-valuetext="${d.valuetext ?? Math.floor(p * 100) + '%'}"><span class="c-track__fill" style="--p:${p}"></span></div>`,
    done: `<div class="c-track"><span class="c-track__fill b-beam-draw" style="--p:1"></span></div>`,
    error: `<div class="c-track c-track--rest c-track--error"><span class="c-track__fill" style="--p:${p}"></span></div>`,
  }[d.track];
  // Far node: one pulse on done; breathes under reduced motion while waiting (the glint is hidden there).
  const toAnim = d.track === 'done' ? 'b-arrive' : d.track === 'glint' ? 'b-wait-pulse' : '';
  const toNode = `<span class="c-node c-node--${d.toNode ?? 'empty'} ${toAnim} c-beamline__nto"></span>`;
  // Plain text: the focused h1 already announces the state (components.md BeamLine, screen-reader rules).
  const stage = d.stage
    ? `<p class="c-beamline__stage ${d.stageKind ? 'c-beamline__stage--' + d.stageKind : ''}">${d.stage}</p>`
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
    ? `<div class="c-banner ${d.bannerAlways ? 'c-banner--always' : ''}" role="status">${icon(d.bannerIcon ?? 'screen')}<span>${d.banner}</span></div>`
    : '';
  root.innerHTML = `<div class="c-shell">${header(d.header ?? 'owner')}${beamline(d)}${banner}<main class="c-main ${d.single ? 'c-main--single' : ''}" id="main"></main></div>`;
  const main = root.querySelector('main');
  main.append(tpl.content.cloneNode(true));
  // Expand <i data-i="name"> placeholders into sprite icons.
  root.querySelectorAll('i[data-i]').forEach((el) => (el.outerHTML = icon(el.dataset.i, el.className)));
  // File names: stem ellipsises, extension always visible (components.md FileRow).
  root.querySelectorAll('.c-filerow__name > bdi').forEach(splitName);
  // The headline is described by its lead, so one focus move announces both (no live regions for state).
  const h1 = root.querySelector('h1');
  const lead = root.querySelector('.c-stage > .t-lead');
  if (h1 && lead) {
    lead.id ||= 'lead';
    h1.setAttribute('aria-describedby', lead.id);
  }
  // Touch devices: Share is the primary action on the sharing screen (screens.md send-sharing).
  if (matchMedia('(pointer: coarse)').matches) {
    root.querySelectorAll('[data-touch]').forEach((b) => {
      b.classList.remove('c-btn--primary', 'c-btn--secondary');
      b.classList.add('c-btn--' + b.dataset.touch);
    });
    const touchPrimary = root.querySelector('[data-touch="primary"]');
    touchPrimary?.parentElement.prepend(touchPrimary);
  }
  // Stagger arrivals: --i on each [data-reveal] in order.
  root.querySelectorAll('[data-reveal]').forEach((el, i) => el.style.setProperty('--i', i));
  // Glint travels the measured width of its track.
  root.querySelectorAll('.c-track').forEach((t) => t.style.setProperty('--track-w', t.clientWidth + 'px'));
  if (d.overlay) {
    // Dialogs move focus to their title (not to a button: Allow must be a deliberate choice).
    const o = document.getElementById(d.overlay);
    root.append(o.content.cloneNode(true));
    root.querySelectorAll('i[data-i]').forEach((el) => (el.outerHTML = icon(el.dataset.i, el.className)));
    root.querySelector('dialog.c-dialog')?.showModal();
    root.querySelector('.c-dialog__title')?.focus();
  }
}

// Split at the last dot when the stem is non-empty and the extension is at most 16 bytes.
function splitName(bdi) {
  const name = bdi.textContent;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const fits = ext && new TextEncoder().encode(ext).length <= 16;
  const stem = fits ? name.slice(0, dot) : name;
  bdi.classList.add('c-fname');
  bdi.innerHTML = `<span class="c-fname__stem">${stem}</span>${fits ? `<span class="c-fname__ext">${ext}</span>` : ''}`;
}

render();
