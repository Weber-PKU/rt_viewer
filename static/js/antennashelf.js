// The antennas kept under a name, and what the engine offers. Every answer of the server holds the whole list and a number; answers may arrive in another
// order than they were given, so only a list newer than the one at hand is taken.
import { get, postJson } from './state.js';

let offer = null, own = [], seen = 0;
export const offered = () => offer;                                      // presets, patterns, polarizations, most_elements; null until the first answer
export const kept = () => own;                                           // [{name, rev, preset, params | antenna, outline | problem}]
// The kept antenna that an entry {own: {name, rev}} is, if it is still there and still the same.
export const keptAs = e => e.own ? own.find(x => x.name === e.own.name && x.rev === e.own.rev) : undefined;
function take(r) { if (r.at > seen) { seen = r.at; own = r.own; } return r.item; }

export async function renewShelf() { const r = await get('/api/antennas'); offer ??= r; take(r); }
const ask = async (what, body) => take(await postJson(`/api/antennas/${what}`, body));
export const saveAntenna = body => ask('save', body);                    // -> {name, rev}
export const renameAntenna = (x, to) => ask('rename', { name: x.name, rev: x.rev, to });
export const deleteAntenna = x => ask('delete', { name: x.name, rev: x.rev });
