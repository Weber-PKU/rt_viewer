// Checks what the antenna designer keeps and whom it follows, on demo_8s and on a still run that lacks its station N: drafts that were not applied, the
// keyboard, orientations set elsewhere, stations with a wrong antenna, two windows, Export's Facing, and a change of run.
//
//     node tests/designer_state_check.mjs <address of the page> <id of the still run>
//
// Prints one JSON object per check; exit code 1 if one is wrong.
import { click, failed, finish, go, judge, press, run } from './designer_page.mjs';

const still = process.argv[3], open = (of, name) => run(`await Z.openDesigner('${of}'${name ? `, '${name}'` : ''}); await until(() => $('.dn-quick button'), 20); await W(50);`);
const page = `[S.linkId, S.tick].join()`;
try {
  await go('?run=demo:campus_pku/demo&link=6&tick=3210');

  // ---- the keyboard, with real keys
  await open('user'); await run(`await quick('2 × 2 V/H, 8 ports'); $('#designer details').open = true; window.__page = ${page};`);
  await click(`button('All')`); await press('ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowDown');
  await judge('after a button the arrow keys move the elements, not the page', `const p = now().now.m.elements[0].position, g = now().now.m.lam; return { ok: ${page} === window.__page && Math.abs(p[1] - (-g / 4 + g / 8)) < 1e-6 && Math.abs(p[2] - (g / 4 - g / 8)) < 1e-6 && $('#designer').contains(document.activeElement), p, page: ${page} };`);
  await press('Ctrl z');
  await judge('Ctrl Z takes the nudges back', `return { ok: !now().now.antenna.elements && ${page} === window.__page };`);
  await click(`row('Rows').querySelector('input')`); await press('Ctrl a', '3', 'Tab', '4', 'Tab'); await run(`await until(() => now().now.params.num_cols === 4, 20); await W(150);`);
  await judge('two fields filled one after the other are both taken', `const n = now().now, f = document.activeElement; return { ok: n.params.num_rows === 3 && n.params.num_cols === 4 && n.m.elements.length === 12 && f.closest('.prow').firstChild.textContent === 'Row spacing', rows: n.params.num_rows, cols: n.params.num_cols, focus: f.outerHTML.slice(0, 80) };`);
  await run(`const real = window.fetch; window.__late = null; window.fetch = async (...a) => { const r = await real(...a); if (String(a[0]).endsWith('/build') && window.__late !== null) await new Promise(go => { window.__late = go; }); return r; }; window.__late = 0;`);
  await click(`row('Rows').querySelector('input')`); await press('Ctrl a', '5', 'Tab', '6'); await run(`await until(() => typeof window.__late === 'function', 20); const go = window.__late; window.__late = null; go(); await until(() => now().now.params.num_rows === 5, 20); await W(50);`);
  const half = await run(`return [document.activeElement.value, now().now.params.num_cols];`); await press('Tab'); await run(`await until(() => now().now.params.num_cols === 6, 20); await W(50);`);
  await judge('an answer that comes while the next field is typed in changes neither', `const p = now().now.params; return { ok: ${JSON.stringify('6,4')} === '${half.join()}' && p.num_rows === 5 && p.num_cols === 6, half: '${half.join()}', rows: p.num_rows, cols: p.num_cols };`);
  await press('Ctrl z', 'Ctrl z');
  await press('Ctrl z'); await judge('Ctrl Z in a field that was not typed in belongs to the designer', `return { ok: now().now.params.num_cols === 2 && now().now.params.num_rows === 3, params: now().now.params };`);
  await run(`button('Reset').parentElement.querySelector('button').focus(); $$('#designer button').filter(b => !b.disabled && b.offsetParent).at(-1).focus();`); await press('Tab', 'Shift Tab', 'Shift Tab');
  await judge('Tab goes round in the panel', `return { ok: $('#designer').contains(document.activeElement) && ${page} === window.__page };`);
  await click(`row('Rows').querySelector('input')`); await press('Escape');
  await judge('Esc in a field leaves the field only', `return { ok: !!now() && !$('#designer').hidden && document.activeElement === $('#designer') };`);
  await run(`await quick('2 × 2 V/H, 8 ports'); const v = now().view; v.told.select(new Set([0]));`); await run(`$('#designer').focus();`); await press('ArrowLeft', 'ArrowLeft'); await run(`now().view.told.select(new Set([1])); $('#designer').focus();`); await press('ArrowLeft', 'Ctrl z');
  await judge('another choice of elements is another step of undo', `const m = now().now.m, g = m.lam; return { ok: Math.abs(m.elements[0].position[1]) < 1e-6 && Math.abs(m.elements[1].position[1] + g / 4) < 1e-6, y: m.elements.slice(0, 2).map(e => e.position[1]) };`);

  // ---- drafts
  const waits = of => `!$('.an-open[data-of=${of}] .an-draft').hidden`;
  await press('Escape');
  await judge('a draft that was closed waits, and Parameters say so', `return { ok: !now() && ${waits('user')} && !(${waits('station')}) };`);
  await open('station'); await run(`await quick('8 × 8 ±45°, 32 ports'); Z.openDesigner('user'); await W(100);`);
  await judge('it comes back with its undo, also after the other side', `const n = now(), ok = n.of === 'user' && !!n.now.antenna.elements && n.undo.length > 1 && ${waits('station')};return { ok: ok && now().undo.length === n.undo.length - 0, undo: n.undo.length };`.replace('await key_z(); ', '').replace(' && now().undo.length === n.undo.length - 0', ''));
  await run(`(await M('tabs')).setMode('export'); await until(() => $('#exRight .an-open'), 20); await W(200);`);
  await judge('another view closes the panel and has no draft of its own', `return { ok: !now() && $$('#exRight .an-draft').every(e => e.hidden) };`);
  await run(`(await M('tabs')).setMode('explore'); await W(200); (await M('params')).buildParams(); await Z.openDesigner('station'); await calm();`);
  await judge('back in Explore the drafts of both sides are there', `const n = now().now.m.numPorts; hit('Apply'); await calm(); return { ok: n === 32 && S.resp.A.resolved.station_antenna.ports === 32 && !(${waits('station')}) && ${waits('user')} };`);
  await judge('Reset in Parameters is taken over once, and a later draft stays', `Z.openDesigner('user'); hit('Apply'); await calm(); $('#resetParams').click(); await calm(); const taken = now().now.m.elements.length, undo = now().undo.length > 0; await quick('Phone, 8 antennas'); const L = await M('links'), other = S.det.A.links.find(l => l.station === 'N' && l.ue === 1); L.selectLink(other.id); await calm(); const kept = now().now.m.elements.length; L.selectLink(6); await calm(); return { ok: taken === 1 && undo && kept === 8, taken, kept };`);

  // ---- orientations set in Parameters
  const turnJ = `const g = $$('.pgroup').find(x => x.dataset.key === 'bs'); g.classList.remove('closed'); if (!S.settings.bs.orientation_deg) g.querySelector('.toggle').click(); const az = g.querySelector('input[type=range]'); az.value = 90; az.oninput(); az.onchange(); await calm();`;
  await run(`hit('Reset'); await calm(); await Z.openDesigner('station'); ${turnJ}`);
  await judge('the open designer hears that the station was turned', `return { ok: now().view.marked.size === 32 && /^None of the 32/.test($('.dn-hint').textContent), hint: $('.dn-hint').textContent };`);
  await judge('Fit again takes the orientation back, when applied', `hit('Fit again'); await W(50); const draft = $('.dn-hint').textContent === '' && !!S.settings.bs.orientation_deg && !button('Apply').disabled; hit('Apply'); await calm(); return { ok: draft && S.settings.bs.orientation_deg === null && S.resp.A.misfit === null && $('.dn-foot').textContent.includes('Applied') };`);
  await run(turnJ); await judge('and so does Reset', `hit('Reset'); await calm(); return { ok: S.settings.bs.orientation_deg === null && now().view.marked.size === 0 && S.resp.A.misfit === null };`);

  // ---- stations of their own
  await run(`$('.dn-group .toggle').click(); await W(50); $$('.dn-st .toggle')[1].click(); await W(50); await quick('Omni small cell'); hit('Add'); await W(50); const v = now().view; v.told.select(new Set([0, 1])); hit('Wire together'); await W(50); v.told.select(new Set([0])); const s = $$('#designer .dn-elements select').find(x => [...x.options].some(o => o.value === 'cross')); s.value = 'cross'; s.onchange(); await W(50);`);
  await judge('Apply stays off while any station cannot be wired, and its row says so', `const here = button('Apply').disabled; $$('.dn-st')[0].click(); await W(50); const J = $$('.dn-st')[2]; return { ok: here && now().name === null && button('Apply').disabled && J.classList.contains('bad') && /one feed/.test(J.title) };`);
  await judge('the common antenna is not measured by a link of another one', `const far = $('.dn-far').textContent; hit('Reset'); await calm(); return { ok: far === 'Far field: needs 2.5 m' && /nearest path/.test($('.dn-far').textContent), far, own: $('.dn-far').textContent };`);
  await judge('paths without points are told of, also when none is left', `const a = now().now.antenna, f = Z.farLine(a, null, { paths: 3, share: 0.4 }), g = Z.farLine(a, { distance_m: 9, cls: 1, types: [4], at: null }, { paths: 1, share: 0.02 }), m = Z.farLine(a, { distance_m: 9, cls: 1, types: [1], at: null }, null); return { ok: f.title.includes('3 paths without stored points, 40 %') && g.title.includes('1 path without') && !g.title.includes('mirror') && m.title.includes('mirror') };`);

  // ---- names, and two windows
  const save = (name, more = '') => `await fetch('/api/antennas/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '${name}', for: 'station', carrier_hz: 3.5e9, preset: 'ring', params: {} }) });`;
  await judge('an antenna kept in another window is there when the panel opens', `${save('Ring')} Z.closeDesigner(); await Z.openDesigner('station'); pickOwn('Ring'); await until(() => now().now.own && now().now.own.name === 'Ring', 20); return { ok: now().now.m.elements.length === 8 };`);
  await judge('an own antenna that was changed is kept under its name after a question', `now().view.told.select(new Set([0])); $('#designer details').open = true; hit('Delete'); await W(50); hit('Keep as…'); const name = $('.dn-foot input').value; hit('Save'); await W(100); const asks = !!button('Replace it?'), before = (await (await fetch('/api/antennas')).json()).own[0].preset; hit('Replace it?'); await until(() => !$('.dn-foot input'), 20); const own = (await (await fetch('/api/antennas')).json()).own; return { ok: name === 'Ring' && asks && before === 'ring' && own.length === 1 && own[0].antenna.elements.length === 7 && now().now.own.name === 'Ring' };`);

  // ---- what is exported looks as the page says
  await run(`hit('Reset'); await calm(); $('.dn-group .toggle').click(); await W(50); $$('.dn-st .toggle')[1].click(); await W(50); await quick('8 × 8 ±45°, 32 ports'); hit('Apply'); await calm(); S.settings.stations.J.orientation_deg = [100, 9, 0]; (await M('params')).buildParams(); await calm(); (await M('tabs')).setMode('export'); await until(() => $$('#exRight button').some(b => b.textContent === 'As in Explore'), 30);`);
  const says = `($$('.xp-facts').at(-1)?.textContent ?? '').split('Facing').at(-1)`, sent = `(await M('exportview')).exportSettings()`, pill = t => `$$('#exRight .pills button').find(b => b.textContent === '${t}' && b.closest('.xp-row').firstChild.textContent === 'Facing')`;
  await judge('Export says how a station of its own is turned', `$$('#exRight button').find(b => b.textContent === 'As in Explore').click(); await until(() => /J 100°/.test(${says}), 20); const s = ${sent}; return { ok: s.stations.J.orientation_deg.join() === '100,9,0' && Object.keys(s.stations).join() === 'J' && ${pill('as in Explore')}.className === 'on' && /N −90° down 10.3°, J 100° down 9.0°/.test(${says}), says: ${says} };`);
  await judge('as in the run sends none of the orientations', `${pill('as in the run')}.click(); await until(() => /J 60°/.test(${says}), 20); const s = ${sent}; return { ok: s.stations.J.orientation_deg === undefined && s.stations.J.elements.length === 64 && s.bs.orientation_deg === null, says: ${says} };`);
  await run(`S.settings.stations = {}; S.settings.bs.orientation_deg = [100, 9, 0]; ${pill('as in Explore')}.click(); await W(100); await Z.openDesigner('station'); await until(() => $('.dn-quick button'), 20);`);
  await judge('a station given its own antenna in Export is sent as the page says', `const far = $('.dn-far').textContent, marked = now().view.marked.size; if (!now().draft.each) $('.dn-group .toggle').click(); await W(50); if (!now().draft.own.N) $$('.dn-st .toggle')[0].click(); await W(50); await quick('4 × 8 ±45°, 64 ports'); hit('Apply'); await W(400); const s = ${sent}; window.__settings = s; return { ok: far === 'Far field: needs 2.5 m' && marked === 32 && s.bs.orientation_deg.join() === '100,9,0' && s.stations.N.orientation_deg.join() === '100,9,0' && /N 100°, J 100°, S 100°; tilt 9.0°/.test(${says}), far, marked, says: ${says}, settings: { bs: s.bs, ue: s.ue, stations: s.stations } };`);
  await judge('Fit again in Export lets the stations look as in the run', `hit('Fit again'); await W(50); hit('Apply'); await until(() => /N −90°, J 60°/.test(${says}), 20); return { ok: ${sent}.bs.orientation_deg === null && now().view.marked.size === 0 };`);

  // ---- another run
  await run(`Z.closeDesigner(); (await M('tabs')).setMode('explore'); S.settings.stations = { N: { num_rows: 2, num_cols: 1, vertical_spacing: 0.5, horizontal_spacing: 0.5, pattern: 'iso', polarization: 'V' }, J: { num_rows: 1, num_cols: 3, vertical_spacing: 0.5, horizontal_spacing: 0.5, pattern: 'iso', polarization: 'V' } }; S.settings.bs.orientation_deg = null; await Z.openDesigner('user'); await quick('Phone, 8 antennas'); hit('Apply'); await calm(); await quick('Phone, 4 antennas');`);
  await judge('a run without a station drops its antenna and says so', `await (await M('run')).loadRun('${still}', null); await until(() => S.resp.A && S.resp.A.run === '${still}', 60); await calm(); return { ok: !now() && Object.keys(S.settings.stations).join() === 'J' && /Station N of the run before/.test($('#runBody').textContent), says: $('#runBody .note').textContent };`);
  await judge('the mark of the present user alone makes room for its antenna', `const users = S.det.A.links.filter(l => l.station === S.resp.A.link.station), L = await M('links'), size = l => { const m = new T.Matrix4(); scene.userMesh.getMatrixAt(scene.userLinks.findIndex(x => x.id === l.id), m); return +m.getMaxScaleOnAxis().toFixed(3); }; L.selectLink(users[0].id); await calm(); const a = [size(users[0]), size(users[1])]; L.selectLink(users[1].id); await calm(); const b = [size(users[0]), size(users[1])]; return { ok: a.join() === '0.2,1' && b.join() === '1,0.2', a, b };`);
  await judge('the draft of the other run waits there', `await (await M('run')).loadRun('demo:campus_pku/demo', 6, 3210); await calm(); const w = ${waits('user')}; await Z.openDesigner('user'); return { ok: w && now().now.m.elements.length === 4 };`);
} catch (e) { failed(e); }
finish();
