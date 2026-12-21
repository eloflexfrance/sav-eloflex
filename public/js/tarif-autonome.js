// public/js/tarif-autonome.js
// ─────────────────────────────────────────────────────────────────────────────
// Script du fichier HTML autonome « Tarif distributeurs » (exporté depuis l'appli, recopié tel quel
// dans le fichier). Fonctionne hors connexion : tarif (TarifUI), éclatés interactifs (pages SVG
// compressées dans le fichier), demande de devis préparée puis envoyée par e-mail.
// N'est pas chargé par l'appli elle-même.
// ─────────────────────────────────────────────────────────────────────────────
(function(){
'use strict';
const D = JSON.parse(document.getElementById('ta-data').textContent);
const ECL = JSON.parse(document.getElementById('ta-ecl').textContent || '{"modeles":{}}');
const { e_, eur, nRef } = window.TarifUI;
const $ = id => document.getElementById(id);
const CLE = 'eloflex_tarif_devis_' + nRef(D.edition || '');
const MAIL = 'sav@eloflex.fr';
const metaV = n => { const m = document.querySelector(`meta[name="${n}"]`); return m ? m.getAttribute('content') : ''; };
const EMPREINTE = metaV('eloflex-empreinte'), EXPORT_LE = metaV('eloflex-export');
const APP = /^https?:\/\/[\w.-]+(:\d+)?$/.test(metaV('eloflex-app') || '') ? metaV('eloflex-app') : '';

// ── Styles (fenêtres, éclaté) ──
const st = document.createElement('style');
st.textContent = `
.ta-ov{position:fixed;inset:0;background:rgba(15,23,32,.55);z-index:50;display:flex;align-items:center;justify-content:center;padding:14px}
.ta-win{background:#fff;border-radius:14px;max-width:880px;width:100%;max-height:92vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.3)}
.ta-win.big{max-width:none;width:100%;height:100%;max-height:none}
.ta-hd{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid #e2e8f0}
.ta-hd h2{font-size:17px;margin:0;flex:1}
.ta-bd{padding:14px 16px;overflow:auto}
.ta-btn{border:1px solid #d5dde5;background:#fff;color:#1F5C8C;border-radius:8px;height:34px;padding:0 11px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px;font-size:13px}
.ta-btn.pr{background:#1F5C8C;color:#fff;border-color:#1F5C8C}
.ta-ecl{display:flex;flex:1;min-height:0}
.ta-paper{flex:1;position:relative;background:#fff;overflow:hidden;cursor:grab}
.ta-paper svg{width:100%;height:100%;display:block}
.ta-side{width:380px;border-left:1px solid #e2e8f0;overflow:auto;background:#fafbfc}
.ta-row{display:flex;gap:10px;padding:9px 12px;border-bottom:1px solid #edf1f4;cursor:pointer;align-items:flex-start}
.ta-row:hover{background:#eef5fb}.ta-row.on{background:#fff2e6}
.ta-pos{min-width:30px;height:24px;border-radius:12px;background:#1F5C8C;color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;padding:0 6px}
.ta-tabs{display:flex;gap:4px;flex-wrap:wrap;padding:8px 12px;border-bottom:1px solid #e2e8f0;background:#fafbfc}
.ta-tabs button{border:1px solid #d5dde5;background:#fff;border-radius:16px;padding:4px 10px;font-size:12.5px;cursor:pointer}
.ta-tabs button.on{background:#1F5C8C;color:#fff;border-color:#1F5C8C}
.ta-ring{fill:transparent;stroke:transparent;stroke-width:2;cursor:pointer}
.ta-ring:hover{stroke:#E8792B;fill:rgba(232,121,43,.12)}
.ta-ring.on{stroke:#E8792B;stroke-width:3;fill:rgba(232,121,43,.25)}
.ta-tools{position:absolute;right:10px;bottom:10px;display:flex;gap:6px}
.ta-tools button{width:34px;height:34px;border-radius:8px;border:1px solid #d5dde5;background:#fff;font-size:17px;cursor:pointer}
.ta-t{width:100%;border-collapse:collapse;font-size:13px}.ta-t td,.ta-t th{padding:7px 8px;border-bottom:1px solid #edf1f4;text-align:left}
.ta-t input{width:56px;height:30px;border:1px solid #d5dde5;border-radius:6px;padding:0 6px}
.ta-bloc{border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;margin-top:12px}.ta-bloc-pr{border-color:#1f5c8c;background:#f3f8fc}
.ta-fg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 10px}.ta-f{display:flex;flex-direction:column;gap:3px;font-size:12px;color:#55606b;font-weight:600}
.ta-f input{height:34px;border:1px solid #d5dde5;border-radius:8px;padding:0 9px;font:inherit;font-weight:400;color:#1d2530}.ta-f input.ta-err{border-color:#d92d20;background:#fff5f4}
@media (max-width:560px){.ta-fg{grid-template-columns:1fr 1fr}}
@media (max-width:820px){.ta-ecl{flex-direction:column}.ta-side{width:auto;border-left:none;border-top:1px solid #e2e8f0;height:42%}}
`;
document.head.appendChild(st);

// ── Demande de devis (gardée dans le navigateur) ──
const lire = () => { try { return JSON.parse(localStorage.getItem(CLE) || '[]') || []; } catch (_) { return window._taP || []; } };
const ecrire = p => { window._taP = p; try { localStorage.setItem(CLE, JSON.stringify(p)); } catch (_) {} majN(); };
function majN(){ const n = lire().reduce((s, l) => s + (+l.qte || 0), 0); const b = $('ta-n'); if (b) b.textContent = n ? '(' + n + ')' : ''; }
function ajouter(l){
  const p = lire(); const k = nRef(l.ref) || l.designation;
  const ex = p.find(x => (nRef(x.ref) || x.designation) === k);
  if (ex) ex.qte = (+ex.qte || 1) + 1; else p.push({ ref: l.ref || '', designation: l.designation || '', modele: l.modele || '', pu: l.pu == null ? null : +l.pu, qte: 1 });
  ecrire(p); flash((l.ref ? l.ref + ' — ' : '') + 'ajouté à la demande de devis');
}
function flash(t){ const d = document.createElement('div'); d.textContent = t;
  d.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);background:#1d2530;color:#fff;padding:10px 16px;border-radius:10px;z-index:99;font-size:13.5px';
  document.body.appendChild(d); setTimeout(() => d.remove(), 2200); }
function fenetre(titre, corps, big){
  fermer();
  const ov = document.createElement('div'); ov.className = 'ta-ov'; ov.id = 'ta-ov';
  ov.innerHTML = `<div class="ta-win ${big ? 'big' : ''}"><div class="ta-hd"><h2>${titre}</h2><button class="ta-btn" id="ta-x">✕</button></div>${corps}</div>`;
  document.body.appendChild(ov);
  $('ta-x').onclick = fermer; ov.addEventListener('click', ev => { if (ev.target === ov) fermer(); });
  return ov;
}
function fermer(){ const o = $('ta-ov'); if (o) o.remove(); }
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') fermer(); });

// Coordonnées du demandeur (+ adresse de livraison différente), gardées dans le navigateur
const CHAMPS = [['magasin', 'Nom du magasin'], ['nom', 'Nom Prénom'], ['adresse', 'Adresse'], ['cp', 'CP'], ['ville', 'Ville'], ['tel', 'Téléphone'], ['mail', 'Mail']];
const coordLire = () => { try { return JSON.parse(localStorage.getItem(CLE + '_coord') || '{}') || {}; } catch (_) { return window._taC || {}; } };
const coordEcrire = c => { window._taC = c; try { localStorage.setItem(CLE + '_coord', JSON.stringify(c)); } catch (_) {} };
function blocCoord(pre, c){
  const f = (k, lab, type, span) => `<label class="ta-f" style="grid-column:${span || 'auto'}"><span>${lab}${pre === '' || k !== 'mail' && k !== 'tel' ? ' *' : ''}</span><input type="${type || 'text'}" data-co="${pre}${k}" value="${e_(c[pre + k] || '')}"></label>`;
  return `<div class="ta-fg">${f('magasin', 'Nom du magasin', 'text', '1/-1')}${f('nom', 'Nom Prénom', 'text', '1/-1')}${f('adresse', 'Adresse', 'text', '1/-1')}${f('cp', 'CP', 'text')}${f('ville', 'Ville', 'text', 'span 2')}${f('tel', 'Téléphone', 'tel')}${f('mail', 'Mail', 'email', 'span 2')}</div>`;
}
function formCoord(){
  const c = coordLire();
  return `<div style="font-weight:700;font-size:14px;margin:16px 0 6px">Vos coordonnées</div>${blocCoord('', c)}
    <label style="display:flex;gap:8px;align-items:center;margin:12px 0 6px;font-size:13.5px;font-weight:600;cursor:pointer"><input type="checkbox" data-co="diff" ${c.diff ? 'checked' : ''}> Adresse de livraison différente</label>
    <div id="ta-livr" style="${c.diff ? '' : 'display:none'}"><div style="font-weight:700;font-size:14px;margin:4px 0 6px">Adresse de livraison</div>${blocCoord('l_', c)}</div>`;
}
function coordValide(){
  const c = coordLire(); let ok = true;
  const req = [...CHAMPS.map(([k]) => k), ...(c.diff ? ['l_magasin', 'l_nom', 'l_adresse', 'l_cp', 'l_ville'] : [])];
  req.forEach(k => { if (!String(c[k] || '').trim()) { ok = false; const i = document.querySelector(`[data-co="${k}"]`); if (i) i.classList.add('ta-err'); } });
  if (c.mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.mail)) { ok = false; const i = document.querySelector('[data-co="mail"]'); if (i) i.classList.add('ta-err'); }
  if (!ok) { flash('Merci de compléter vos coordonnées (champs en rouge)'); const e = document.querySelector('.ta-err'); if (e) e.focus(); }
  return ok;
}
function coordTexte(){
  const c = coordLire();
  const bloc = pre => CHAMPS.filter(([k]) => String(c[pre + k] || '').trim()).map(([k, lab]) => `${lab} : ${c[pre + k]}`).join('\n');
  return `Coordonnées :\n${bloc('')}` + (c.diff ? `\n\nAdresse de livraison différente :\n${bloc('l_')}` : '\n\nLivraison à l’adresse ci-dessus.');
}

function panier(){
  const p = lire();
  const tot = p.reduce((s, l) => s + (l.pu != null ? l.pu * (+l.qte || 1) : 0), 0);
  fenetre('Demande de devis', `<div class="ta-bd">
    ${p.length ? `<table class="ta-t"><thead><tr><th>Réf.</th><th>Désignation</th><th>Qté</th><th style="text-align:right">Total HT</th><th></th></tr></thead><tbody>
      ${p.map((l, i) => `<tr><td style="font-family:monospace">${e_(l.ref)}</td><td>${e_(l.designation)}${l.modele ? `<div style="font-size:11.5px;color:#8a949e">${e_(l.modele)}</div>` : ''}</td>
        <td><input type="number" min="1" value="${+l.qte || 1}" data-q="${i}"></td><td style="text-align:right;white-space:nowrap">${l.pu != null ? eur(l.pu * (+l.qte || 1)) : 'sur devis'}</td>
        <td><button class="ta-btn" data-del="${i}">✕</button></td></tr>`).join('')}
      <tr><td colspan="3" style="text-align:right;font-weight:700">Total HT indicatif (hors port)</td><td style="text-align:right;font-weight:700;white-space:nowrap">${eur(tot)}</td><td></td></tr></tbody></table>`
      : '<p style="color:#55606b">Aucun article pour l’instant : cliquez sur « Devis » à côté d’un fauteuil, d’un accessoire ou d’une pièce.</p>'}
    <p style="font-size:12px;color:#8a949e">Montants indicatifs, tarifs distributeur HT, hors frais de port. Eloflex vous adresse le devis définitif.</p>
    ${p.length && APP ? `<div class="ta-bloc ta-bloc-pr"><div style="font-weight:700;font-size:14.5px">1. Commander en ligne <span style="font-weight:500;color:#55606b">(recommandé)</span></div>
      <p style="margin:6px 0 10px;font-size:13px;color:#55606b">Votre demande s’ouvre dans votre espace distributeur Eloflex, avec vos coordonnées déjà remplies. Connectez-vous si besoin : la demande est reprise automatiquement, il ne reste qu’à l’envoyer.</p>
      <button class="ta-btn pr" id="ta-ligne">Ouvrir ma demande dans l’espace distributeur</button></div>` : ''}
    <div class="ta-bloc"><div style="font-weight:700;font-size:14.5px">${p.length && APP ? '2. Pas d’accès en ligne ? ' : ''}Envoyer par e-mail</div>
      <p style="margin:6px 0 4px;font-size:13px;color:#55606b">Adresse : <b>${MAIL}</b> <button class="ta-btn" id="ta-cp-mail" style="height:26px;padding:0 8px;font-size:12px">Copier l’adresse</button></p>
      <p style="margin:0 0 8px;font-size:12.5px;color:#8a949e">Enregistrez le PDF de votre demande, puis joignez-le à votre e-mail. Si votre messagerie ne s’ouvre pas (messagerie en ligne), copiez le texte et collez-le dans un nouveau message.</p>
      ${formCoord()}
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:12px">
        ${p.length ? '<button class="ta-btn" id="ta-vider" style="margin-right:auto">Vider</button>' : ''}
        <button class="ta-btn" id="ta-pdf">Enregistrer en PDF</button>
        <button class="ta-btn" id="ta-copier">Copier le texte</button>
        <button class="ta-btn ${APP && p.length ? '' : 'pr'}" id="ta-mail">Ouvrir ma messagerie</button></div></div></div>`);
  document.querySelectorAll('[data-q]').forEach(inp => inp.onchange = () => { const q = lire(); q[+inp.dataset.q].qte = Math.max(1, parseInt(inp.value) || 1); ecrire(q); panier(); });
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { const q = lire(); q.splice(+b.dataset.del, 1); ecrire(q); panier(); });
  document.querySelectorAll('[data-co]').forEach(inp => inp.addEventListener(inp.type === 'checkbox' ? 'change' : 'input', () => {
    const c = coordLire(); c[inp.dataset.co] = inp.type === 'checkbox' ? inp.checked : inp.value; coordEcrire(c);
    inp.classList.remove('ta-err');
    if (inp.dataset.co === 'diff') { const z = $('ta-livr'); if (z) z.style.display = inp.checked ? '' : 'none'; }
  }));
  // Pas de confirm() (bloqué dans certains aperçus de fichiers) : 2e clic pour confirmer
  if ($('ta-vider')) $('ta-vider').onclick = () => { const b = $('ta-vider');
    if (!b.dataset.ok) { b.dataset.ok = '1'; b.textContent = 'Confirmer : tout vider ?'; b.style.color = '#b42318'; setTimeout(() => { if (b.isConnected) { delete b.dataset.ok; b.textContent = 'Vider'; b.style.color = ''; } }, 4000); return; }
    ecrire([]); panier(); flash('Demande de devis vidée'); };
  const texte = () => {
    const q = lire();
    return `Bonjour,\n\nMerci de nous établir un devis pour :\n\n${q.map(l => `- ${l.qte} x ${l.ref ? l.ref + ' — ' : ''}${l.designation}${l.modele ? ' (' + l.modele + ')' : ''}${l.pu != null ? ' — ' + eur(l.pu) + ' HT l’unité' : ''}`).join('\n')}\n\n${coordTexte()}\n\nTarif utilisé : ${D.titre || ''} — ${D.edition || ''}${EMPREINTE ? ' (empreinte ' + EMPREINTE + ')' : ''}\n\nCordialement`;
  };
  $('ta-copier').onclick = async () => { if (!coordValide()) return; try { await navigator.clipboard.writeText(texte()); flash('Demande copiée'); } catch (_) { flash('Copie impossible'); } };
  // 1. Commande en ligne : la demande part vers l'espace distributeur (adresse de l'appli enregistrée à l'export)
  if ($('ta-ligne')) $('ta-ligne').onclick = () => {
    const q = lire().slice(0, 100).map(l => ({ ref: String(l.ref || '').slice(0, 60), designation: String(l.designation || '').slice(0, 250), modele: String(l.modele || '').slice(0, 80), qte: +l.qte || 1, pu: l.pu == null ? null : +l.pu }));
    const json = JSON.stringify({ v: 1, edition: D.edition || '', empreinte: EMPREINTE || '', lignes: q });
    const code = btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    window.open(APP + '/espace#devis=' + code, '_blank', 'noopener');
  };
  $('ta-cp-mail').onclick = async () => { try { await navigator.clipboard.writeText(MAIL); flash('Adresse copiée'); } catch (_) { flash(MAIL); } };
  // PDF : page de la demande mise en forme, enregistrée avec « Enregistrer au format PDF » de l'impression
  $('ta-pdf').onclick = () => {
    if (!coordValide()) return;
    const q = lire(), c = coordLire(), tot = q.reduce((s, l) => s + (l.pu != null ? l.pu * (+l.qte || 1) : 0), 0);
    const bloc = pre => CHAMPS.filter(([k]) => String(c[pre + k] || '').trim()).map(([k, lab]) => `<div><span>${lab}</span> ${e_(c[pre + k])}</div>`).join('');
    const num = 'DDV-FIC-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const w = window.open('', '_blank'); if (!w) { flash('Autorisez les fenêtres pour ce fichier'); return; }
    w.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Demande_de_devis_${num}</title><style>
      body{font:13px/1.45 Arial,sans-serif;color:#1d2530;margin:28px}h1{font-size:20px;color:#1f5c8c;margin:0}.g{display:flex;gap:30px;margin:16px 0}.g>div{flex:1}
      h3{font-size:13px;margin:0 0 4px;color:#1f5c8c}span{color:#8a949e}table{width:100%;border-collapse:collapse;margin-top:10px}th{background:#1f5c8c;color:#fff;text-align:left;padding:6px}
      td{padding:6px;border-bottom:1px solid #e2e8f0}.n{text-align:right;white-space:nowrap}.p{font-size:11px;color:#8a949e;margin-top:18px}@media print{body{margin:10mm}}</style></head><body>
      <h1>DEMANDE DE DEVIS</h1><div style="color:#55606b">Eloflex France — ${MAIL} — N° ${num} — ${new Date().toLocaleDateString('fr-FR')}</div>
      <div class="g"><div><h3>Coordonnées</h3>${bloc('')}</div><div><h3>Livraison</h3>${c.diff ? bloc('l_') : '<div>À l’adresse ci-contre</div>'}</div></div>
      <table><tr><th>Référence</th><th>Désignation</th><th class="n">Qté</th><th class="n">PU HT</th><th class="n">Total HT</th></tr>
      ${q.map(l => `<tr><td>${e_(l.ref || '—')}</td><td>${e_(l.designation)}${l.modele ? `<br><span>${e_(l.modele)}</span>` : ''}</td><td class="n">${+l.qte || 1}</td><td class="n">${l.pu != null ? eur(l.pu) : 'sur devis'}</td><td class="n">${l.pu != null ? eur(l.pu * (+l.qte || 1)) : '—'}</td></tr>`).join('')}
      <tr><td colspan="4" class="n"><b>Total HT indicatif (hors port)</b></td><td class="n"><b>${eur(tot)}</b></td></tr></table>
      <div class="p">Tarif utilisé : ${e_(D.titre || '')} — ${e_(D.edition || '')}${EMPREINTE ? ' — empreinte ' + EMPREINTE : ''}. Document non contractuel — tarifs distributeur HT indicatifs, hors frais de port — devis définitif établi par Eloflex.</div>
      <script>setTimeout(function(){ window.print(); }, 300);<\/script></body></html>`);
    w.document.close();
  };
  $('ta-mail').onclick = () => { if (!coordValide()) return; location.href = `mailto:${MAIL}?subject=${encodeURIComponent('Demande de devis — tarif distributeurs ' + (D.edition || ''))}&body=${encodeURIComponent(texte())}`; };
}
$('ta-devis').onclick = panier;

// ── Éclatés ──
const cacheSvg = {};
async function svgPage(m, page){
  const k = m.id + ':' + page; if (cacheSvg[k]) return cacheSvg[k];
  const bin = Uint8Array.from(atob(m.pages[page] || ''), c => c.charCodeAt(0));
  const txt = await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return (cacheSvg[k] = txt);
}
function expandPos(p){
  const out = [];
  String(p || '').split(/[,\s]+/).forEach(part => { if (!part) return; const m = part.match(/^(\d+)[-–](\d+)$/);
    if (m) { const a = +m[1], b = +m[2]; if (b > a && b - a < 60) for (let k = a; k <= b; k++) out.push(String(k)); }
    else { const n = part.replace(/[^0-9]/g, ''); if (n) out.push(n); } });
  return out;
}
function ouvrirEclate(locs, titre, code){
  if (!locs || !locs.length) return;
  const dispo = locs.filter(l => ECL.modeles[l.modele_id]);
  if (!dispo.length) return flash('Éclaté non inclus dans ce fichier');
  const pref = window.TarifUI.emplacementPrefere(dispo, code);
  if (dispo.length === 1) return viewer(pref.modele_id, pref.vue_id, pref.pos);
  const tri = [pref, ...dispo.filter(l => l !== pref)];
  fenetre(e_(titre), `<div class="ta-bd"><p style="margin:0 0 10px;color:#55606b">Cette pièce figure sur plusieurs éclatés :</p>
    ${tri.map((l, i) => `<button class="ta-btn" style="display:flex;width:100%;margin-bottom:6px;justify-content:flex-start" data-i="${i}"><b>${e_(l.modele)}</b>${l.vue ? ' — ' + e_(l.vue) : ''}</button>`).join('')}</div>`);
  document.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { const l = tri[+b.dataset.i]; viewer(l.modele_id, l.vue_id, l.pos); });
}
function viewer(modeleId, vueId, pos){
  const m = ECL.modeles[modeleId]; if (!m) return flash('Éclaté non inclus dans ce fichier');
  const V = { m, vue: m.vues.find(v => v.id === vueId) || m.vues[0], sel: null };
  fenetre('Éclaté — ' + e_(m.nom), `<div class="ta-tabs" id="ta-vt"></div><div class="ta-ecl"><div class="ta-paper" id="ta-paper"></div><div class="ta-side" id="ta-side"></div></div>`, true);
  const tabs = () => { $('ta-vt').innerHTML = m.vues.map(v => `<button data-v="${v.id}" class="${v === V.vue ? 'on' : ''}">${e_(v.nom)}</button>`).join('');
    $('ta-vt').querySelectorAll('button').forEach(b => b.onclick = () => { V.vue = m.vues.find(v => v.id === +b.dataset.v); show(null); }); };
  let svg, vb, fit;
  const applyVB = () => svg && svg.setAttribute('viewBox', vb.map(n => n.toFixed(2)).join(' '));
  async function show(selPos){
    tabs();
    const v = V.vue, paper = $('ta-paper'); paper.innerHTML = '<div style="padding:30px;color:#888">Chargement…</div>';
    const txt = await svgPage(m, v.page); if (V.vue !== v) return;
    paper.innerHTML = txt + '<div class="ta-tools"><button id="ta-zi">+</button><button id="ta-zo">−</button><button id="ta-zf">⤢</button></div>';
    svg = paper.querySelector('svg'); if (!svg) return;
    svg.removeAttribute('width'); svg.removeAttribute('height'); svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    const W = +m.largeur || 842, H = +m.hauteur || 596, [x0, y0, x1, y1] = v.clip || [0, 0, W, H];
    fit = [x0, y0, x1 - x0, y1 - y0]; vb = fit.slice();
    const ns = 'http://www.w3.org/2000/svg', g = document.createElementNS(ns, 'g');
    [[0, 0, W, y0], [0, y1, W, H - y1], [0, y0, x0, y1 - y0], [x1, y0, W - x1, y1 - y0]].forEach(r => { if (r[2] <= 0 || r[3] <= 0) return;
      const re = document.createElementNS(ns, 'rect'); re.setAttribute('x', r[0]); re.setAttribute('y', r[1]); re.setAttribute('width', r[2]); re.setAttribute('height', r[3]); re.setAttribute('fill', '#fff'); g.appendChild(re); });
    svg.appendChild(g);
    const ov = document.createElementNS(ns, 'g');
    ov.innerHTML = v.reperes.map(b => b.w && b.h
      ? `<rect class="ta-ring" data-num="${e_(b.num)}" x="${b.cx - b.w / 2 - 2.5}" y="${b.cy - b.h / 2 - 2.5}" width="${b.w + 5}" height="${b.h + 5}" rx="5"/>`
      : `<circle class="ta-ring" data-num="${e_(b.num)}" cx="${b.cx}" cy="${b.cy}" r="${(+b.r || 6) + 2.5}"/>`).join('');
    svg.appendChild(ov);
    ov.querySelectorAll('.ta-ring').forEach(el => el.addEventListener('click', ev => { ev.stopPropagation();
      const it = lignes().find(l => l.vc && l.nums.includes(el.dataset.num)); const vc = it && m.vues.find(x => x.code === it.vc);
      if (vc) { V.vue = vc; return show(null); }
      select(el.dataset.num, true); }));
    applyVB(); liste(); bind();
    if (selPos) { const it = lignes().find(l => l.pos === String(selPos)) || lignes().find(l => l.nums.includes(expandPos(selPos)[0])); if (it) select(it.nums[0] || it.pos, true, true); }
  }
  const lignes = () => m.lignes.filter(l => l.v === V.vue.id).map(l => ({ ...l, nums: expandPos(l.pos) }));
  function liste(){
    const ls = lignes().sort((a, b) => (parseInt(a.pos) || 999) - (parseInt(b.pos) || 999));
    $('ta-side').innerHTML = ls.length ? ls.map((l, i) => `<div class="ta-row" data-i="${i}" data-nums="${e_(l.nums.join(' '))}"><span class="ta-pos">${e_(l.pos || '•')}</span>
      <div style="flex:1;min-width:0"><div style="font-weight:600;font-size:13.5px">${e_(l.des)}</div>
        <div style="font-size:12px;color:#55606b;font-family:monospace">${e_(l.ref)}${l.q ? ` · qté ${e_(l.q)}` : ''}</div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:5px"><b style="color:#1F5C8C">${l.pu != null ? eur(l.pu) + ' HT' : 'sur devis'}</b>
          ${l.ref ? `<button class="ta-btn" style="height:28px" data-add="${i}">+ Devis</button>` : ''}</div></div></div>`).join('')
      : '<div style="padding:16px;color:#8a949e">Aucune pièce sur cette vue.</div>';
    $('ta-side').querySelectorAll('.ta-row').forEach(r => r.onclick = () => { const l = ls[+r.dataset.i]; if (l.nums.length) select(l.nums[0], false, true); });
    $('ta-side').querySelectorAll('[data-add]').forEach(b => b.onclick = ev => { ev.stopPropagation(); const l = ls[+b.dataset.add]; ajouter({ ref: l.ref, designation: l.des, modele: m.nom, pu: l.pu }); });
  }
  function select(num, scroll, zoom){
    const its = lignes().filter(l => l.nums.includes(String(num)));
    const nums = new Set(its.flatMap(l => l.nums).concat([String(num)]));
    svg.querySelectorAll('.ta-ring').forEach(el => el.classList.toggle('on', nums.has(el.dataset.num)));
    $('ta-side').querySelectorAll('.ta-row').forEach(r => r.classList.toggle('on', r.dataset.nums.split(' ').some(n => nums.has(n))));
    if (scroll) { const r = $('ta-side').querySelector('.ta-row.on'); if (r) r.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    if (zoom) { const bs = V.vue.reperes.filter(b => nums.has(String(b.num))); if (!bs.length) return;
      const xs = bs.flatMap(b => [b.cx, b.px != null ? b.px : b.cx]), ys = bs.flatMap(b => [b.cy, b.py != null ? b.py : b.cy]);
      const w = Math.max(Math.max(...xs) - Math.min(...xs) + 80, fit[2] * .45), h = Math.max(Math.max(...ys) - Math.min(...ys) + 80, fit[3] * .45);
      vb = [(Math.min(...xs) + Math.max(...xs)) / 2 - w / 2, (Math.min(...ys) + Math.max(...ys)) / 2 - h / 2, w, h]; applyVB(); }
  }
  function bind(){
    const paper = $('ta-paper');
    const toSvg = (cx, cy) => { const r = paper.getBoundingClientRect(); const sc = Math.max(vb[2] / r.width, vb[3] / r.height);
      const ox = (r.width * sc - vb[2]) / 2, oy = (r.height * sc - vb[3]) / 2; return [vb[0] - ox + (cx - r.left) * sc, vb[1] - oy + (cy - r.top) * sc, sc]; };
    const zoom = (f, cx, cy) => { const [sx, sy] = toSvg(cx, cy); const w = Math.min(Math.max(vb[2] * f, fit[2] / 10), fit[2] * 1.4), h = w * vb[3] / vb[2];
      vb = [sx - (sx - vb[0]) * w / vb[2], sy - (sy - vb[1]) * h / vb[3], w, h]; applyVB(); };
    paper.addEventListener('wheel', ev => { ev.preventDefault(); zoom(ev.deltaY > 0 ? 1.15 : 1 / 1.15, ev.clientX, ev.clientY); }, { passive: false });
    let drag = null;
    paper.addEventListener('pointerdown', ev => { if (ev.target.closest('.ta-tools')) return; drag = { x: ev.clientX, y: ev.clientY, vb: vb.slice(), sc: toSvg(ev.clientX, ev.clientY)[2] }; });
    window.addEventListener('pointermove', ev => { if (!drag) return; vb = [drag.vb[0] - (ev.clientX - drag.x) * drag.sc, drag.vb[1] - (ev.clientY - drag.y) * drag.sc, drag.vb[2], drag.vb[3]]; applyVB(); });
    window.addEventListener('pointerup', () => { drag = null; });
    const r = () => paper.getBoundingClientRect();
    $('ta-zi').onclick = () => zoom(1 / 1.3, r().left + r().width / 2, r().top + r().height / 2);
    $('ta-zo').onclick = () => zoom(1.3, r().left + r().width / 2, r().top + r().height / 2);
    $('ta-zf').onclick = () => { vb = fit.slice(); applyVB(); };
  }
  show(pos);
}

window.TarifUI.render($('ta-root'), D, { peutCommander: () => true, ajouter, ouvrirEclate });
// Mention d'authenticité (bas de page)
const pied = document.createElement('footer');
pied.style.cssText = 'max-width:1280px;margin:0 auto 24px;padding:12px 16px;font-size:12px;color:#55606b;border-top:1px solid #e2e8f0';
pied.innerHTML = `<b>Document non contractuel.</b> Seul le devis établi par Eloflex France fait foi ; les prix sont contrôlés à réception de chaque demande. Ce fichier est authentifié par une empreinte : toute modification de son contenu est détectable par Eloflex.<br>${e_(D.titre || '')} — ${e_(D.edition || '')}${EXPORT_LE ? ' — fichier édité le ' + e_(EXPORT_LE) : ''}${EMPREINTE ? ' — empreinte <b style="font-family:monospace">' + e_(EMPREINTE) + '</b>' : ''}`;
document.body.appendChild(pied);
majN();
})();
