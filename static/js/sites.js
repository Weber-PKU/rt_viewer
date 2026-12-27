// Stations that stand on one mast. The engine makes of a site with three sectors three stations, M-1, M-2 and M-3, each with its own azimuth, and
// says in every record to which `site` it belongs and as which `sector`. No drawing here.
export const isSector = s => !!s.site && s.sector > 0;
// The stations as they belong together, in their order, the sectors of a site by their number: [{name, sectors: whether it is a site with sectors, stations}].
export function bySite(stations) {
  const out = [], at = new Map();
  for (const s of stations) {
    if (!isSector(s)) { out.push({ name: s.name, sectors: false, stations: [s] }); continue; }
    if (!at.has(s.site)) { const g = { name: s.site, sectors: true, stations: [] }; at.set(s.site, g); out.push(g); }
    at.get(s.site).stations.push(s);
  }
  for (const g of out) g.stations.sort((a, b) => a.sector - b.sector);
  return out;
}
export const hasSites = stations => stations.some(isSector);
// How far a panel of this width stands before the middle of the mast, so that n of them close round it without touching.
export const beforeMast = (width, n) => n > 1 ? width / (2 * Math.tan(Math.PI / Math.max(n, 3))) : 0;
// "J, S and M with 3 sectors"
export function sitesInWords(stations) {
  const names = bySite(stations).map(g => g.sectors ? `${g.name} with ${g.stations.length} sector${g.stations.length > 1 ? 's' : ''}` : g.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join('');
}
