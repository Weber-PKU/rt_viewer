// The switch for looking into the building of a user, one for all views of the page.
import { h } from './util.js';
import { S } from './state.js';

const ICON = '<svg viewBox="0 0 16 16"><path d="M2.5 7.5v6h11v-6M1.5 6.2 8 2l6.5 4.2" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M4.8 10.5h6.4" stroke="currentColor" stroke-width="1.2"/><circle cx="8" cy="8.4" r="1.1" fill="currentColor"/></svg>';
export function insideButton(then) {
  const b = h('button', { class: 'btn-round glass inside', title: 'Look inside: the building of the user is opened down to the floor', hidden: true }, h('span', { html: ICON }));
  b.onclick = () => { S.view.inside = !S.view.inside; b.classList.toggle('on', S.view.inside); then(); };
  return b;
}
