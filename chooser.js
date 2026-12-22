// chooser.js: search a place, then pick one of its rivers.

import { search, rivers } from './sites/anywhere.js';

const $ = id => document.getElementById(id);

export async function choosePlace(message) {
  document.title = 'Released Rivers: choose a place';
  document.querySelector('#places [data-place="anywhere"]').setAttribute('aria-current', 'page');
  $('title').innerHTML = 'Anywhere<br>Released';
  $('subtitle').textContent = 'Any river in Switzerland on swisstopo terrain | beta version';
  $('status').textContent = 'Choose a place';
  $('dot').className = 'status-dot';
  const box = $('chooser'), say = t => { $('ch-say').textContent = t; }, list = $('ch-list');
  const extent = () => $('ch-extent').querySelector('input:checked').value;
  const button = (a, b, go) => { const e = document.createElement('button'); e.type = 'button'; e.append(a); if (b) { const s = document.createElement('small'); s.textContent = b; e.append(s); } e.onclick = go; list.append(e); };
  let place = null, turn = 0;

  async function pickRiver() {
    const mine = ++turn;
    list.replaceChildren(); say(`Looking for rivers around ${place.label}`);
    try {
      const found = (await rivers(place.e, place.n, extent())).list.filter(r => r.length > 1200).slice(0, 14);
      if (mine !== turn) return;
      say(found.length ? `Rivers around ${place.label}` : 'No named river here. Try the larger extent or another place.');
      for (const r of found) button(r.name.replaceAll(' | ', ' / '), `${(r.length / 1000).toFixed(1)} km`, () => {
        location.search = new URLSearchParams({ place: 'anywhere', e: place.e, n: place.n, extent: extent(), river: r.name });
      });
    } catch (e) {
      console.error(e);
      if (mine === turn) say(e.message === 'outside' ? 'This place is too close to the edge of the map of Switzerland.' : 'swisstopo did not answer. Search again to retry.');
    }
  }
  $('ch-form').onsubmit = async e => {
    e.preventDefault();
    const text = $('ch-text').value.trim(), mine = ++turn;
    if (!text) return;
    list.replaceChildren(); say('Searching');
    try {
      const found = await search(text);
      if (mine !== turn) return;
      say(found.length ? 'Which one?' : 'Nothing found. Try another name.');
      for (const p of found) button(p.label, '', () => { place = p; pickRiver(); });
    } catch (err) { console.error(err); if (mine === turn) say('The search did not answer. Try again.'); }
  };
  $('ch-extent').onchange = () => { if (place) pickRiver(); };
  say(message || '');
  box.showModal();
}
