// public/js/commandes-tableur.js
// ─────────────────────────────────────────────────────────────────────────────
// « Test suivi commandes » : le Suivi commandes présenté comme le fichier Excel de l'équipe
// (mêmes colonnes, même ordre, mêmes couleurs, onglets par année), avec saisie directe
// dans les cases, navigation au clavier, copier-coller depuis Excel et rafraîchissement auto.
// Toutes les options de l'appli restent accessibles par l'icône ↗ (fiche complète).
// Les enregistrements passent par les routes existantes (POST /commandes, PUT /commandes/:id).
// ─────────────────────────────────────────────────────────────────────────────
(function(){
'use strict';

const BANDES = {           // couleurs des colonnes du fichier Excel (teintes légères pour le mode sombre)
  bleu:  'rgba(180,198,231,.45)', vert: 'rgba(198,224,180,.45)', peche: 'rgba(252,228,214,.6)',
  bleu2: 'rgba(189,215,238,.5)',  jaune: 'rgba(255,242,204,.75)',
};
const GROUPES = ['De Base','Distri Club','Providom','Négocié','Bastide','Particulier','VYV','Facturation Eloflex AB'];
const STATUTS = ['Auto','En attente confirmation','À préparer','En préparation','Expédié','Livré','Facturé','Problème','Annulé','Avoir'];
const DOCS = ['', 'Oui', 'Non', 'Partielle'];
const TRANSPORTEURS = ['', 'DSV', 'UPS', 'La Poste', 'Chronopost'];
const DUREES_DEMO = ['', '1 mois', '3 mois', '6 mois'];   // '' = pas une démo
const estDemo = r => !!(r && (r.modele_demo || r.type_fauteuil_demo));

const COLS = [
  { k:'groupe',          l:'Groupe',       w:96,  type:'liste', options:GROUPES, libre:true },
  { k:'edi',             l:'EDI',          w:44,  ro:true, aide:'X = prélèvement SEPA (fiche distributeur) · P = paiement d’avance (proforma)' },
  { k:'distributeur_nom',l:'Distributeur', w:230, type:'distrib' },
  { k:'adresse',         l:'Adresse',      w:250, ro:true, aide:'Adresse de la fiche distributeur — en rouge : livraison à une adresse inhabituelle (patient)' },
  { k:'client_tel',      l:'Téléphone',    w:118, ro:true, aide:'Fiche distributeur' },
  { k:'client_email',    l:'Email',        w:200, ro:true, aide:'Fiche distributeur' },
  { k:'articles',        l:'Fauteuil / accessoires', w:330, bande:'vert', type:'articles', aide:'Un article par ligne : fauteuil en bleu, accessoires en gris, avec la quantité. Double-clic ou Entrée pour modifier.' },
  { k:'bdc',             l:'Bdc',          w:100, bande:'bleu', mono:true },
  { k:'date_commande',   l:'Date',         w:90,  bande:'bleu', type:'date' },
  { k:'vf_order_id',     l:'Order',        w:76,  bande:'bleu' },
  { k:'client_final',    l:'Client',       w:120, bande:'peche' },
  { k:'num_suivi',       l:'N° Suivi',     w:165, bande:'peche', mono:true, aide:'En rouge : livraison en cours · en noir : livré · ↗ = suivi chez le transporteur' },
  { k:'transporteur',    l:'Transporteur', w:100, bande:'peche', type:'liste', options:TRANSPORTEURS, aide:'Transporteur du colis : donne le bon lien de suivi' },
  { k:'date_livraison',  l:'Livraison',    w:90,  bande:'peche', type:'date' },
  { k:'num_serie',       l:'N° de série',  w:150, bande:'peche', mono:true },
  { k:'docs_fre',        l:'Docs FRE',     w:80,  bande:'peche', type:'liste', options:DOCS, aide:'Double-clic : envoyer la notice du modèle et les documents pour le transport aérien' },
  { k:'num_facture',     l:'Facture',      w:92,  bande:'bleu2', aide:'En vert : payée · en rouge : impayée · ↗ = ouvrir dans Pennylane' },
  { k:'invoice_se',      l:'Invoice SE',   w:88,  bande:'jaune' },
  { k:'informations',    l:'Informations', w:320 },
  { k:'statut',          l:'Statut',       w:130, type:'statut', aide:'« Auto » = calculé par l’appli (bordereau, suivi, livraison, facture…)' },
  { k:'demo_duree',      l:'Démo',         w:110, bande:'jaune', type:'liste', options:DUREES_DEMO, aide:'Fauteuil de démonstration : durée du prêt (1, 3 ou 6 mois) → date de rappel de retour (depuis la livraison). Vide = pas une démo.' },
];
const NB_FIGEES = 3;   // Groupe, EDI, Distributeur restent visibles en défilant à droite

let CT = { annee: new Date().getFullYear(), rows: [], vue: [], sel: { r: 0, c: 2 }, edit: null, filtres: {}, tri: null,
           q: '', depuis: null, timer: null, annees: [], undo: [], brouillon: {}, largeurs: {}, miens: {},
           articles: true, replies: new Set() };   // articles : une sous-ligne par fauteuil / accessoire
try { CT.articles = localStorage.getItem('ct_articles') !== '0'; } catch (_) {}
try { CT.largeurs = JSON.parse(localStorage.getItem('ct_largeurs') || '{}') || {}; } catch (_) {}
try { const a = parseInt(localStorage.getItem('ct_annee')); if (a) CT.annee = a; } catch (_) {}

const _e = s => (typeof esc === 'function') ? esc(s) : String(s == null ? '' : s);
const _T = s => (typeof TR === 'function') ? TR(s) : s;
const largeur = c => CT.largeurs[c.k] || Math.round(c.w * 1.15);   // police agrandie (15 px)
const actif = () => STATE.view === 'commandes-tableur';

// ── Valeurs affichées ──────────────────────────────────────────────
function articlesVisibles(r){
  return ((r && r.articles) || []).filter(a => a.type !== 'frais').slice().sort((a, b) => (a.type === 'fauteuil' ? 0 : 1) - (b.type === 'fauteuil' ? 0 : 1));
}
function htmlArticles(liste, demo){
  return liste.map(a => { const f = a.type === 'fauteuil';
    return `<div class="ct-a ${f ? 'f' : 'a'}" title="${_e((f ? _T('Fauteuil') : _T('Accessoire')) + ' : ' + a.designation + ' ×' + (a.quantite || 1) + (a.reference ? ' — ' + a.reference : ''))}"><i class="ti ${f ? 'ti-wheelchair' : 'ti-tool'}"></i><span class="ct-ad">${_e(a.designation)}${f && demo ? ' <span class="ct-demo-tag">' + _T('démo') + '</span>' : ''}</span><b class="ct-aq">×${_e(a.quantite || 1)}</b></div>`; }).join('');
}
function dateFr(v){ const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : (v || ''); }
function brut(r, c){
  switch (c.k) {
    case 'edi': return [r.client_edi ? 'X' : '', (r.proforma && !r.proforma_payee) ? 'P' : ''].join('');
    case 'adresse': return r.cf_adresse ? [r.cf_adresse, r.cf_ville].filter(Boolean).join(' - ') : (r.client_adresse || '');
    case 'client_tel': return r.client_tel || r.client_portable || '';
    case 'num_facture': return r.num_facture || r.num_facture_pennylane || '';
    case 'statut': return r.statut_calc || r.statut || '';
    case 'date_commande': case 'date_livraison': return dateFr(r[c.k]);
    case 'demo_duree': return estDemo(r) ? `${[1, 3, 6].includes(+r.demo_duree_mois) ? +r.demo_duree_mois : 1} mois` : '';
    case 'articles': return articlesVisibles(r).map(a => `${a.designation} ×${a.quantite || 1}`).join(', ');
    default: return r[c.k] == null ? '' : String(r[c.k]);
  }
}
function styleCellule(r, c){
  const st = [];
  if (c.bande) st.push(`background:${BANDES[c.bande]}`);
  if (c.k === 'num_suivi' && r.num_suivi && !r.date_livraison) st.push('color:#d00000;font-weight:600');
  if (c.k === 'adresse' && r.cf_adresse) st.push('color:#d00000');
  if (c.k === 'num_facture') {
    const fp = String(r.facture_paiement_statut || '').toLowerCase();
    if (/^(paye|payé|paid)$/.test(fp)) st.push('color:#00a040;font-weight:600');
    else if (/^(impaye|impayé)$/.test(fp)) st.push('color:#d00000;font-weight:600');
  }
  if (c.k === 'edi' && r.proforma && !r.proforma_payee) st.push('color:#d00000;font-weight:700');
  if (c.mono) st.push('font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13.5px');
  return st.join(';');
}
function htmlCellule(r, c){
  if (c.k === 'articles') return htmlArticles(articlesVisibles(r), estDemo(r));
  if (c.k === 'statut') {
    const s = r.statut_calc || '';
    const cls = (typeof cmdStatutClass === 'function') ? cmdStatutClass(s) : '';
    return `<span class="badge ${cls}" style="font-size:12.5px">${_e(s)}</span>${(r.statut && r.statut !== 'Auto') ? ' <i class="ti ti-hand-finger" title="' + _T('Statut forcé à la main') + '" style="font-size:11px;color:var(--text3)"></i>' : ''}`;
  }
  if (c.k === 'demo_duree') {
    if (!estDemo(r)) return '';
    const fin = r.demo_suivi_resultat ? ({ retour: _T('revenu'), facture: _T('vendu'), avoir: _T('avoir') }[r.demo_suivi_resultat] || '') : (r.demo_rappel_date ? '→ ' + dateFr(r.demo_rappel_date).slice(0, 5) : '');
    return `<span style="color:#b45309;font-weight:600">${_e(brut(r, c))}</span>${fin ? ` <span style="font-size:10.5px;color:var(--text3)" title="${_T('Échéance de retour de la démo')}">${_e(fin)}</span>` : ''}`;
  }
  if (c.k === 'bdc' && r.nb_confirmations) return `<a href="#" class="ct-lien" title="${_T('Confirmation du distributeur archivée — ouvrir la fiche')}" onclick="event.preventDefault();event.stopPropagation();ctFiche(${r.id})">📎</a> ${_e(brut(r, c))}`;
  if (c.k === 'docs_fre') { const v = r.docs_fre || ''; return (v === 'Oui' ? '✔ Oui' : v === 'Non' ? '✘ Non' : _e(v)) + ` <a href="#" class="ct-lien" title="${_T('Envoyer les documents (notice, transport aérien)')}" onclick="event.preventDefault();event.stopPropagation();ctDocs(${r.id})"><i class="ti ti-mail-forward"></i></a>`; }
  if (c.k === 'num_suivi' && r.num_suivi) {
    const u = (typeof lienhSuiviInter === 'function') ? lienhSuiviInter(r.transporteur, r.num_suivi) : '#';
    return `<a href="${_e(u)}" target="_blank" rel="noopener" class="ct-lien" title="${_T('Suivre le colis')}${r.transporteur ? ' (' + _e(r.transporteur) + ')' : ''}" onclick="event.stopPropagation()"><i class="ti ti-external-link"></i></a> ${_e(r.num_suivi)}`;
  }
  if (c.k === 'num_facture' && (r.num_facture || r.num_facture_pennylane)) {
    const n = r.num_facture || r.num_facture_pennylane;
    return `<a href="#" class="ct-lien" title="${_T('Ouvrir la facture dans Pennylane')}" onclick="event.preventDefault();event.stopPropagation();ouvrirPennylaneParNumero('${_e(String(n).replace(/'/g, ''))}','customer_invoices')"><i class="ti ti-external-link"></i></a> ${_e(n)}`;
  }
  return _e(brut(r, c));
}

// ── Chargement ─────────────────────────────────────────────────────
async function renderCommandesTableur(ttl, c, a){
  ttl.textContent = _T('Test suivi commandes');
  a.innerHTML = `<span id="ct-maj" style="font-size:12px;color:var(--text3);margin-right:6px"></span>
    <button class="btn sm" onclick="ctLegende()"><i class="ti ti-palette"></i>${_T('Légende')}</button>
    <button class="btn sm primary" onclick="ctDevisPennylane()" title="${_T('Créer des commandes à partir des devis et bons de commande Pennylane')}"><i class="ti ti-file-import"></i>${_T('Importer devis Pennylane')}</button>
    <button class="btn sm" onclick="ctRapprocherExcel()" title="${_T('Comparer avec le fichier Excel de l’équipe et reporter ce qui manque')}"><i class="ti ti-arrows-diff"></i>${_T('Rapprocher mon Excel')}</button>
    <button class="btn sm success" onclick="API.exportExcel('commandes',{annee:${CT.annee}})"><i class="ti ti-file-spreadsheet"></i>Excel</button>
    <button class="btn sm" onclick="setView('commandes')" title="${_T('Revenir au Suivi commandes habituel')}"><i class="ti ti-list"></i>${_T('Vue classique')}</button>
    <button class="btn sm primary" onclick="ctNouvelleLigne()"><i class="ti ti-plus"></i>${_T('Nouvelle ligne')}</button>`;
  c.innerHTML = `<div class="empty" style="padding-top:40px"><i class="ti ti-loader-2"></i>${_T('Chargement…')}</div>`;
  try {
    const [d, an] = await Promise.all([
      API.get('/commandes-tableur?annee=' + CT.annee),
      API.get('/commandes-tableur/annees').catch(() => []),
    ]);
    CT.rows = d.rows || []; CT.depuis = d.maintenant; CT.annees = an || [];
    if (!CT.annees.some(x => x.annee === CT.annee)) CT.annees.unshift({ annee: CT.annee, n: CT.rows.length });
  } catch (e) { c.innerHTML = `<div class="empty"><i class="ti ti-alert-circle"></i>Erreur : ${_e(e.message)}</div>`; return; }
  if (!window._DISTRIB_CLIENTS) { try { window._DISTRIB_CLIENTS = await API.clients(); } catch (_) { window._DISTRIB_CLIENTS = []; } }

  c.innerHTML = `
    <style>
      #ct-wrap{position:relative;height:calc(100vh - 205px);min-height:320px;overflow:auto;border:1px solid var(--border);border-radius:10px;background:var(--surface,#fff)}
      #ct-tbl{border-collapse:separate;border-spacing:0;table-layout:fixed;font-size:15px}
      #ct-tbl th,#ct-tbl td{border-right:1px solid rgba(0,0,0,.09);border-bottom:1px solid rgba(0,0,0,.09);padding:0 7px;height:32px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:cell;user-select:none}
      #ct-tbl thead th{position:sticky;top:0;z-index:3;background:#f3f4f6;font-weight:700;font-size:13.5px;text-align:left;height:34px}
      #ct-tbl thead tr.ct-f th{top:34px;padding:2px 3px;background:#fafafa}
      #ct-tbl thead tr.ct-f input{width:100%;box-sizing:border-box;border:1px solid var(--border);border-radius:4px;padding:3px 6px;font-size:13px;background:#fff}
      #ct-wrap{background:#fff}
      #ct-tbl .ct-fig{position:sticky;z-index:2;background:#fff}
      #ct-tbl thead th.ct-fig{z-index:4;background:#f3f4f6}
      #ct-tbl thead tr.ct-f th.ct-fig{background:#fafafa}
      #ct-tbl tr.ct-new td.ct-fig{background:#f4f8f5} #ct-tbl tr.ct-brouillon td.ct-fig{background:#fff6d9}
      #ct-tbl tr td.ct-fig[data-c="2"]{box-shadow:2px 0 0 rgba(0,0,0,.12)}
      #ct-tbl td.ct-sel{outline:2px solid #217346;outline-offset:-2px}
      #ct-tbl tr.ct-ligne-sel td{box-shadow:inset 0 0 0 9999px rgba(33,115,70,.05)}
      #ct-tbl tr.ct-demo td:not(.ct-fig){background-image:linear-gradient(rgba(0,176,240,.18),rgba(0,176,240,.18))}
      #ct-tbl tr.ct-demo td.ct-fig{background:#d6f1fb}
      #ct-tbl tr.ct-annule td{color:var(--text3);text-decoration:line-through}
      #ct-tbl tr.ct-flash td{animation:ctflash 2.2s ease-out}
      @keyframes ctflash{0%{box-shadow:inset 0 0 0 9999px rgba(255,200,0,.55)}100%{box-shadow:inset 0 0 0 9999px rgba(255,200,0,0)}}
      #ct-tbl td.ct-ok{animation:ctok 1.2s ease-out}
      @keyframes ctok{0%{box-shadow:inset 0 0 0 9999px rgba(0,160,64,.35)}100%{box-shadow:inset 0 0 0 9999px rgba(0,160,64,0)}}
      #ct-tbl td.ct-err{box-shadow:inset 0 0 0 9999px rgba(220,0,0,.18)}
      #ct-tbl td.ct-ro{color:var(--text2)}
      #ct-tbl button.ct-suppr{border:0;background:none;padding:1px 3px;margin-left:1px;font-size:14px;color:#c0c4cc;cursor:pointer;border-radius:4px;vertical-align:middle}
      #ct-tbl button.ct-suppr:hover{color:#fff;background:var(--danger,#dc2626)} #ct-tbl button.ct-suppr.ct-dbl{color:#d97706}
      #ct-tbl a.ct-lien{color:#1F5C8C;text-decoration:none;font-size:13.5px;padding:0 1px} #ct-tbl a.ct-lien:hover{color:#217346}
      #ct-tbl tr.ct-new td{background:rgba(33,115,70,.04);color:var(--text3);font-style:italic}
      #ct-tbl tr.ct-brouillon td{background:rgba(255,200,0,.12)}
      #ct-tbl td input.ct-ed,#ct-tbl td select.ct-ed{width:100%;height:30px;box-sizing:border-box;border:none;outline:none;font:inherit;padding:0 2px;background:#fff;color:#111}
      #ct-tbl .ct-res{position:absolute;right:0;top:0;bottom:0;width:6px;cursor:col-resize}
      #ct-tbl th .ct-h{display:flex;align-items:center;gap:3px;cursor:pointer}
      #ct-tbl td.ct-art-c{white-space:normal;vertical-align:top;padding:4px 8px;height:auto}
      #ct-tbl tbody tr td{border-bottom:2px solid #9aa5b1}
      #ct-tbl tbody tr:nth-child(even):not(.ct-demo) td:not(.ct-fig){background-color:#f6f8fa}
      #ct-tbl td.ct-art-c .ct-a+.ct-a{border-top:1px dashed rgba(0,0,0,.12)}
      #ct-tbl .ct-a{display:flex;align-items:baseline;gap:6px;line-height:1.4}
      #ct-tbl .ct-a i{font-size:15px;flex:none} #ct-tbl .ct-a.f i{color:#1d4ed8} #ct-tbl .ct-a.a i{color:#9ca3af}
      #ct-tbl .ct-a .ct-ad{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      #ct-tbl .ct-a.f .ct-ad{font-weight:700;color:#1e3a8a} body.dark #ct-tbl .ct-a.f .ct-ad{color:#93c5fd}
      #ct-tbl .ct-a .ct-aq{flex:none;color:#b45309} #ct-tbl .ct-a.f .ct-aq{color:#1d4ed8}
      #ct-tbl .ct-demo-tag{font-size:11px;font-weight:700;color:#0369a1;background:#e0f2fe;border-radius:4px;padding:0 4px;margin-left:3px}
      #ct-tbl tr.ct-sub td{height:auto;padding:0;border-bottom:1px solid rgba(0,0,0,.05);overflow:visible;cursor:default;background:#fafbfc}
      #ct-tbl tr.ct-sub td.ct-fig{background:#fafbfc}
      #ct-tbl tr.ct-sub-der td{border-bottom:1px solid rgba(0,0,0,.14)}
      #ct-tbl .ct-art{position:sticky;left:${COL0 + 6}px;display:grid;width:820px;grid-template-columns:24px 112px 480px 56px 1fr;align-items:center;gap:8px;padding:4px 0;font-size:15px}
      #ct-tbl .ct-art .ct-type{font-size:12.5px;font-weight:700;text-transform:uppercase;letter-spacing:.03em}
      #ct-tbl .ct-art .ct-q{font-weight:800;font-size:15px;text-align:right}
      #ct-tbl .ct-art .ct-ref{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;color:var(--text3)}
      #ct-tbl .ct-art.f .ct-ico,#ct-tbl .ct-art.f .ct-type{color:#1d4ed8} #ct-tbl .ct-art.f .ct-des{font-weight:700;color:#1e3a8a}
      #ct-tbl .ct-art.a .ct-ico,#ct-tbl .ct-art.a .ct-type{color:#6b7280}
      #ct-tbl .ct-art.f .ct-q{color:#1d4ed8} #ct-tbl .ct-art.a .ct-q{color:#b45309}
      #ct-tbl button.ct-tog{border:0;background:none;padding:0 2px;font-size:15px;cursor:pointer;color:#475569;vertical-align:middle;width:20px}
      body.dark #ct-tbl tr.ct-sub td,body.dark #ct-tbl tr.ct-sub td.ct-fig{background:#20252b}
      #ct-tabs{display:flex;gap:2px;margin-top:6px;flex-wrap:wrap;align-items:center}
      #ct-tabs button{border:1px solid var(--border);border-top:none;border-radius:0 0 6px 6px;background:#f3f4f6;padding:5px 16px;font-size:14px;cursor:pointer;color:var(--text2)}
      #ct-tabs button.on{background:#fff;color:#217346;font-weight:700;border-bottom:3px solid #217346}
      body.dark #ct-tbl thead th{background:#2a2f36} body.dark #ct-tbl thead tr.ct-f th{background:#23272d}
      body.dark #ct-tbl thead tr.ct-f input,body.dark #ct-tbl td input.ct-ed,body.dark #ct-tbl td select.ct-ed{background:#1d2126;color:#eee}
      body.dark #ct-wrap,body.dark #ct-tbl .ct-fig{background:#1d2126} body.dark #ct-tbl thead th.ct-fig{background:#2a2f36} body.dark #ct-tbl thead tr.ct-f th.ct-fig{background:#23272d}
      body.dark #ct-tbl tr.ct-new td.ct-fig{background:#1f2a24} body.dark #ct-tbl tr.ct-brouillon td.ct-fig{background:#3a321a}
      body.dark #ct-tbl tr.ct-demo td.ct-fig{background:#173847} body.dark #ct-tabs button{background:#2a2f36} body.dark #ct-tabs button.on{background:#1d2126}
    </style>
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap">
      <div style="position:relative"><i class="ti ti-search" style="position:absolute;left:9px;top:9px;color:var(--text3)"></i>
        <input class="form-input" id="ct-q" placeholder="${_T('Rechercher dans toutes les colonnes…')}" value="${_e(CT.q)}" style="padding:7px 10px 7px 30px;width:300px" oninput="ctRecherche(this.value)"></div>
      <span id="ct-compte" style="font-size:13px;color:var(--text2)"></span>
      <span style="font-size:13px;color:var(--text3);margin-left:auto"><i class="ti ti-keyboard"></i> ${_T('Cliquez puis tapez · Entrée / Tab pour valider · Échap pour annuler · Ctrl+C / Ctrl+V · Ctrl+Z pour annuler la dernière saisie')}</span>
    </div>
    <div id="ct-wrap" tabindex="0"><table id="ct-tbl"></table></div>
    <div id="ct-tabs"></div>`;
  ctConstruire();
  ctOnglets();
  // Comme dans le fichier Excel : on arrive en bas, sur les dernières commandes
  const w = $('ct-wrap');
  if (w) { if (window._CT_SCROLL && window._CT_SCROLL.annee === CT.annee) { w.scrollTop = window._CT_SCROLL.top; w.scrollLeft = window._CT_SCROLL.left; } else w.scrollTop = w.scrollHeight; }
  w.addEventListener('scroll', () => { window._CT_SCROLL = { annee: CT.annee, top: w.scrollTop, left: w.scrollLeft }; });
  ctDemarrerRafraichissement();
}

function ctOnglets(){
  const t = $('ct-tabs'); if (!t) return;
  t.innerHTML = CT.annees.slice().sort((x, y) => y.annee - x.annee).map(a =>
    `<button class="${a.annee === CT.annee ? 'on' : ''}" onclick="ctAnnee(${a.annee})">${a.annee} <span style="opacity:.55;font-size:12px">(${a.n})</span></button>`).join('')
    + `<span style="font-size:12px;color:var(--text3);margin-left:10px">${_T('Onglets par année, comme dans le fichier Excel')}</span>`;
}
function ctAnnee(a){ CT.annee = a; CT.sel = { r: 0, c: 2 }; CT.brouillon = {}; window._CT_SCROLL = null; try { localStorage.setItem('ct_annee', a); } catch (_) {} render(); }

// ── Filtrage / tri ─────────────────────────────────────────────────
function ctCalculerVue(){
  const q = CT.q.trim().toLowerCase();
  let v = CT.rows.filter(r => {
    if (q && !COLS.some(c => brut(r, c).toLowerCase().includes(q))) return false;
    for (const k in CT.filtres) {
      const f = String(CT.filtres[k] || '').trim().toLowerCase(); if (!f) continue;
      const c = COLS.find(x => x.k === k); if (!c) continue;
      const val = brut(r, c).toLowerCase();
      if (f === '(vide)' ? val !== '' : !val.includes(f)) return false;
    }
    return true;
  });
  if (!CT.tri) {
    v = v.slice().sort((a, b) => { const x = String(a.date_commande || '9999'), y = String(b.date_commande || '9999'); return x < y ? -1 : x > y ? 1 : a.id - b.id; });
  } else {
    const c = COLS.find(x => x.k === CT.tri.k), s = CT.tri.sens;
    const cle = r => (c.type === 'date' ? String(r[c.k] || '') : brut(r, c).toLowerCase());
    v = v.slice().sort((a, b) => { const x = cle(a), y = cle(b); return (x < y ? -1 : x > y ? 1 : 0) * s; });
  }
  CT.vue = v;
}
let _tq = null;
function ctRecherche(v){ CT.q = v; clearTimeout(_tq); _tq = setTimeout(() => { ctCalculerVue(); ctCorps(); }, 180); }
function ctFiltre(k, v){ CT.filtres[k] = v; clearTimeout(_tq); _tq = setTimeout(() => { ctCalculerVue(); ctCorps(); }, 180); }
function ctTrier(k){
  if (!CT.tri || CT.tri.k !== k) CT.tri = { k, sens: 1 };
  else if (CT.tri.sens === 1) CT.tri.sens = -1; else CT.tri = null;
  ctCalculerVue(); ctConstruire();
}

// ── Rendu de la grille ─────────────────────────────────────────────
const COL0 = 92;
function _gauche(i){ let x = COL0; for (let j = 0; j < i; j++) x += largeur(COLS[j]); return x; }
function ctConstruire(){
  const t = $('ct-tbl'); if (!t) return;
  ctCalculerVue();
  const totalW = COL0 + COLS.reduce((s, c) => s + largeur(c), 0);
  t.style.width = totalW + 'px';
  const fig = i => i < NB_FIGEES ? ` ct-fig" style="left:${_gauche(i)}px;` : '" style="';
  t.innerHTML = `<colgroup><col style="width:${COL0}px">${COLS.map(c => `<col style="width:${largeur(c)}px">`).join('')}</colgroup>
    <thead>
      <tr><th class="ct-fig" style="left:0;text-align:center" title="${_T('Fiche complète')}">↗</th>${COLS.map((c, i) => `<th class="${fig(i)}position:sticky;${c.bande ? 'background:' + BANDES[c.bande].replace(/[\d.]+\)$/, '1)') : ''}" title="${_e(c.aide || '')}">
        <div class="ct-h" onclick="ctTrier('${c.k}')">${_e(c.l)}${c.ro ? ' <i class="ti ti-lock" style="font-size:10px;opacity:.45"></i>' : ''}${CT.tri && CT.tri.k === c.k ? (CT.tri.sens === 1 ? ' ▲' : ' ▼') : ''}</div>
        <span class="ct-res" onmousedown="ctRedim(event,'${c.k}')"></span></th>`).join('')}</tr>
      <tr class="ct-f"><th class="ct-fig" style="left:0"><i class="ti ti-filter" style="font-size:12px;color:var(--text3)"></i></th>${COLS.map((c, i) => `<th class="${fig(i)}"><input placeholder="${_T('filtre')}" value="${_e(CT.filtres[c.k] || '')}" oninput="ctFiltre('${c.k}',this.value)" title="${_T('Contient… (tapez « (vide) » pour les cases vides)')}"></th>`).join('')}</tr>
    </thead><tbody id="ct-body"></tbody>`;
  ctCorps();
}
function ligneHtml(r, idx){
  const cls = [(r.modele_demo || r.type_fauteuil_demo) ? 'ct-demo' : '', ['Annulé', 'Avoir'].includes(r.statut_calc) ? 'ct-annule' : ''].join(' ');
  return `<tr data-i="${idx}" data-id="${r.id}" class="${cls}"><td class="ct-fig" style="left:0;text-align:center;padding:0;white-space:nowrap"><button class="btn sm" style="padding:2px 6px;font-size:12.5px" title="${_T('Ouvrir la fiche complète (Pennylane, expédition, notes…)')}${r.notes_count ? ' — ' + r.notes_count + ' note(s)' : ''}" onclick="ctFiche(${r.id})"><i class="ti ti-external-link"></i>${r.notes_count ? '<sup style="font-size:9px">' + r.notes_count + '</sup>' : ''}</button><button class="ct-suppr${CT._doublons && CT._doublons.has(r.id) ? ' ct-dbl' : ''}" title="${CT._doublons && CT._doublons.has(r.id) ? _T('Doublon possible (même Bdc) — ') : ''}${_T('Supprimer cette ligne')}" onclick="ctSupprimer(${r.id})"><i class="ti ti-trash"></i></button></td>${
    COLS.map((c, j) => `<td data-c="${j}" class="${j < NB_FIGEES ? 'ct-fig ' : ''}${c.ro ? 'ct-ro' : ''}${c.type === 'articles' ? ' ct-art-c' : ''}" style="${j < NB_FIGEES ? 'left:' + _gauche(j) + 'px;' : ''}${styleCellule(r, c)}"${c.type === 'articles' ? '' : ` title="${_e(brut(r, c))}"`}>${htmlCellule(r, c)}</td>`).join('')}</tr>`;
}
function ctCorps(){
  const b = $('ct-body'); if (!b) return;
  const br = CT.brouillon || {};
  const aBrouillon = Object.keys(br).length > 0;
  const nouvelle = `<tr data-i="${CT.vue.length}" class="${aBrouillon ? 'ct-brouillon' : 'ct-new'}"><td class="ct-fig" style="left:0;text-align:center"><i class="ti ti-plus" style="font-size:12px"></i></td>${
    COLS.map((c, j) => `<td data-c="${j}" class="${j < NB_FIGEES ? 'ct-fig' : ''}" style="${j < NB_FIGEES ? 'left:' + _gauche(j) + 'px;' : ''}">${
      c.type === 'articles' && (br.modele || br.accessoire) ? htmlArticles([...(br.modele ? [{ type: 'fauteuil', designation: br.modele, quantite: 1 }] : []), ...String(br.accessoire || '').split(/\s*,\s*/).filter(Boolean).map(x => ({ type: 'accessoire', designation: x, quantite: 1 }))], false)
      : br[c.k] != null ? _e(c.type === 'date' ? dateFr(br[c.k]) : br[c.k]) : (j === 2 && !aBrouillon ? _T('Nouvelle commande : tapez ici…') : (j === 2 ? '<span style="color:#b45309">' + _T('← distributeur requis') + '</span>' : ''))}</td>`).join('')}</tr>`;
  CT._doublons = ctDoublons();
  b.innerHTML = CT.vue.map(ligneHtml).join('') + nouvelle;
  const n = CT.vue.length, tot = CT.rows.length;
  const ong = CT.annees.find(x => x.annee === CT.annee); if (ong && ong.n !== tot) { ong.n = tot; ctOnglets(); }
  const cpt = $('ct-compte'); if (cpt) cpt.textContent = n === tot ? `${tot} ${_T('commande(s)')}` : `${n} / ${tot} ${_T('commande(s) affichée(s)')}`;
  ctMontrerSel(false);
}
function cellule(r, c){ const tr = document.querySelector(`#ct-body tr[data-i="${r}"]`); return tr ? tr.querySelector(`td[data-c="${c}"]`) : null; }
function ctMontrerSel(defiler){
  document.querySelectorAll('#ct-body td.ct-sel').forEach(x => x.classList.remove('ct-sel'));
  document.querySelectorAll('#ct-body tr.ct-ligne-sel').forEach(x => x.classList.remove('ct-ligne-sel'));
  const td = cellule(CT.sel.r, CT.sel.c); if (!td) return;
  td.classList.add('ct-sel'); td.parentElement.classList.add('ct-ligne-sel');
  if (defiler !== false) {
    const w = $('ct-wrap'); const r = td.getBoundingClientRect(), wr = w.getBoundingClientRect();
    const gaucheFig = _gauche(NB_FIGEES);
    if (r.top < wr.top + 58) w.scrollTop -= (wr.top + 58 - r.top);
    else if (r.bottom > wr.bottom - 4) w.scrollTop += (r.bottom - wr.bottom + 4);
    if (CT.sel.c >= NB_FIGEES) {
      if (r.left < wr.left + gaucheFig) w.scrollLeft -= (wr.left + gaucheFig - r.left);
      else if (r.right > wr.right - 4) w.scrollLeft += (r.right - wr.right + 4);
    }
  }
}
function majLigne(r){
  const i = CT.vue.findIndex(x => x.id === r.id); const j = CT.rows.findIndex(x => x.id === r.id);
  if (j >= 0) CT.rows[j] = r; else CT.rows.push(r);
  if (i >= 0) { CT.vue[i] = r; document.querySelectorAll(`#ct-body tr.ct-sub[data-pid="${r.id}"]`).forEach(x => x.remove());
    const tr = document.querySelector(`#ct-body tr[data-i="${i}"]`); if (tr) { tr.outerHTML = ligneHtml(r, i); } }
  return i;
}

// ── Sélection / clavier ────────────────────────────────────────────
document.addEventListener('mousedown', ev => {
  if (!actif()) return;
  const td = ev.target.closest && ev.target.closest('#ct-body td[data-c]');
  if (!td) return;
  if (CT.edit && CT.edit.td === td) return;
  if (CT.edit) ctValider(false);
  CT.sel = { r: parseInt(td.parentElement.dataset.i), c: parseInt(td.dataset.c) };
  ctMontrerSel(false);
  const w = $('ct-wrap'); if (w && document.activeElement !== w) w.focus({ preventScroll: true });
});
document.addEventListener('dblclick', ev => {
  if (!actif()) return;
  const td = ev.target.closest && ev.target.closest('#ct-body td[data-c]');
  if (td) ctEditer(null);
});
document.addEventListener('keydown', ev => {
  if (!actif()) return;
  const ma = $('modal-area'); if (ma && ma.innerHTML.trim()) return;
  if (CT.edit) return ctToucheEdition(ev);
  const w = $('ct-wrap'); if (document.activeElement !== w) return;   // filtres, recherche… : comportement normal
  const max = CT.vue.length, k = ev.key;
  const bouge = (dr, dc) => { CT.sel.r = Math.max(0, Math.min(max, CT.sel.r + dr)); CT.sel.c = Math.max(0, Math.min(COLS.length - 1, CT.sel.c + dc)); ctMontrerSel(); ev.preventDefault(); };
  if (k === 'ArrowDown') return bouge(1, 0);
  if (k === 'ArrowUp') return bouge(-1, 0);
  if (k === 'ArrowLeft') return bouge(0, -1);
  if (k === 'ArrowRight') return bouge(0, 1);
  if (k === 'Tab') return bouge(0, ev.shiftKey ? -1 : 1);
  if (k === 'PageDown') return bouge(20, 0);
  if (k === 'PageUp') return bouge(-20, 0);
  if (k === 'Home' && (ev.ctrlKey || ev.metaKey)) { CT.sel = { r: 0, c: 2 }; ctMontrerSel(); return ev.preventDefault(); }
  if (k === 'End' && (ev.ctrlKey || ev.metaKey)) { CT.sel = { r: max, c: 2 }; ctMontrerSel(); return ev.preventDefault(); }
  if (k === 'Enter' || k === 'F2') { ev.preventDefault(); return ctEditer(null); }
  if ((k === 'Delete' || k === 'Backspace')) { ev.preventDefault(); if (COLS[CT.sel.c] && COLS[CT.sel.c].type === 'articles') return ctArticlesEditer(CT.sel.r); return ctEnregistrer(CT.sel.r, CT.sel.c, ''); }
  if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === 'z') { ev.preventDefault(); return ctAnnuler(); }
  if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === 'c') { ev.preventDefault(); return ctCopier(); }
  if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === 'v') return;   // géré par l'événement « paste »
  if (k.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { ev.preventDefault(); return ctEditer(k); }
});

// ── Édition d'une case ─────────────────────────────────────────────
function ctEditer(premiereTouche){
  const c = COLS[CT.sel.c], td = cellule(CT.sel.r, CT.sel.c); if (!td) return;
  const r = CT.vue[CT.sel.r];   // undefined = ligne « nouvelle commande »
  if (c.k === 'docs_fre' && r && premiereTouche == null) return ctDocs(r.id);
  if (c.type === 'articles') return ctArticlesEditer(CT.sel.r);
  if (c.ro) {
    if (r && r.client_id && ['adresse', 'client_tel', 'client_email', 'edi'].includes(c.k))
      toast(_T('Information de la fiche distributeur : double-cliquez sur ↗ ou modifiez la fiche client.'), 'ti-lock');
    return;
  }
  let val = r ? (c.k === 'demo_duree' ? brut(r, c) : c.type === 'date' ? dateFr(r[c.k]) : (c.k === 'statut' ? (r.statut || 'Auto') : (c.k === 'num_facture' ? (r.num_facture || '') : (r[c.k] == null ? '' : String(r[c.k]))))) : ((CT.brouillon || {})[c.k] != null ? (c.type === 'date' ? dateFr(CT.brouillon[c.k]) : CT.brouillon[c.k]) : '');
  let el;
  if (c.type === 'statut' || (c.type === 'liste' && !c.libre)) {
    el = document.createElement('select'); el.className = 'ct-ed';
    let opts = c.type === 'statut' ? STATUTS : c.options;
    if (val && !opts.includes(val)) opts = opts.concat([val]);   // ancienne valeur (ex. Colissimo, DB Schenker) conservée
    el.innerHTML = opts.map(o => `<option value="${_e(o)}" ${o === val ? 'selected' : ''}>${o === 'Auto' ? _T('Auto (calculé)') : (o || '—')}</option>`).join('');
  } else {
    el = document.createElement('input'); el.className = 'ct-ed'; el.type = 'text';
    el.value = premiereTouche != null ? premiereTouche : val;
    if (c.type === 'distrib' || c.type === 'liste') {
      const id = 'ct-dl-' + c.k; let dl = document.getElementById(id);
      if (!dl) { dl = document.createElement('datalist'); dl.id = id; document.body.appendChild(dl); }
      dl.innerHTML = (c.type === 'distrib' ? (window._DISTRIB_CLIENTS || []).map(x => x.nom) : c.options).filter(Boolean).map(n => `<option value="${_e(n)}">`).join('');
      el.setAttribute('list', id);
    }
    if (c.type === 'date') el.placeholder = 'jj/mm/aaaa';
  }
  CT.edit = { td, r, c, avant: val, el, ligne: CT.sel.r, col: CT.sel.c };
  td.dataset.html = td.innerHTML; td.innerHTML = ''; td.appendChild(el);
  el.focus();
  if (el.tagName === 'INPUT') { if (premiereTouche == null) el.select(); else el.setSelectionRange(el.value.length, el.value.length); }
  el.addEventListener('blur', () => { setTimeout(() => { if (CT.edit && CT.edit.el === el) ctValider(false); }, 120); });
  if (el.tagName === 'SELECT') el.addEventListener('change', () => { if (CT.edit && CT.edit.el === el) { ctValider(false); ctBouge(1, 0); } });
}
function ctToucheEdition(ev){
  const k = ev.key;
  if (k === 'Escape') { ev.preventDefault(); return ctValider(true); }
  if (k === 'Enter') { ev.preventDefault(); ctValider(false); return ctBouge(1, 0); }
  if (k === 'Tab') { ev.preventDefault(); ctValider(false); return ctBouge(0, ev.shiftKey ? -1 : 1); }
}
function ctBouge(dr, dc){
  CT.sel.r = Math.max(0, Math.min(CT.vue.length, CT.sel.r + dr)); CT.sel.c = Math.max(0, Math.min(COLS.length - 1, CT.sel.c + dc));
  ctMontrerSel(); const w = $('ct-wrap'); if (w) w.focus({ preventScroll: true });
}
function ctValider(annuler){
  const e = CT.edit; if (!e) return; CT.edit = null;
  const v = e.el.value;
  e.td.innerHTML = e.td.dataset.html || '';
  const w = $('ct-wrap'); if (w && actif()) w.focus({ preventScroll: true });
  if (annuler || v === e.avant) return;
  ctEnregistrer(e.ligne, e.col, v);
}

// ── Conversion des saisies ─────────────────────────────────────────
function lireDate(s){
  s = String(s || '').trim(); if (!s) return '';
  if (/^(\.|aujourd'?hui|auj|today)$/i.test(s)) return new Date().toISOString().slice(0, 10);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?$/);
  if (m) { let y = m[3] ? parseInt(m[3]) : CT.annee; if (y < 100) y += 2000; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  const n = parseFloat(s); if (/^\d{5}$/.test(s) && n > 30000) { const d = new Date(Date.UTC(1899, 11, 30) + n * 86400000); return d.toISOString().slice(0, 10); }  // n° de série de date Excel
  return null;
}
function convertir(c, v){
  v = String(v == null ? '' : v).replace(/\r/g, '').trim();
  if (c.type === 'date') { const d = lireDate(v); if (d === null) throw new Error(_T('Date non reconnue : ') + v + ' (jj/mm/aaaa)'); return d; }
  if (c.k === 'docs_fre') { if (/^(vrai|true|oui|x|1|ok)$/i.test(v)) return 'Oui'; if (/^(faux|false|non|0)$/i.test(v)) return 'Non'; if (/^part/i.test(v)) return 'Partielle'; return v ? v : ''; }
  if (c.k === 'statut') { const s = STATUTS.find(x => x.toLowerCase() === v.toLowerCase()); return s || 'Auto'; }
  if (c.k === 'groupe') { const g = GROUPES.find(x => x.toLowerCase() === v.toLowerCase()); return g || v; }
  if (c.k === 'demo_duree') { if (!v || /^(non|0|-)$/i.test(v)) return ''; const n = parseInt(v); if ([1, 3, 6].includes(n)) return n + ' mois';
    if (/^(oui|x|d[ée]mo)$/i.test(v)) return '1 mois'; throw new Error(_T('Durée de démo : 1, 3 ou 6 mois')); }
  return v;
}

// ── Enregistrement ─────────────────────────────────────────────────
async function ctEnregistrer(iLigne, iCol, saisie, opts){
  opts = opts || {};
  const c = COLS[iCol]; if (!c || c.ro) return;
  const r = CT.vue[iLigne];
  let val; try { val = convertir(c, saisie); } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); return; }
  if (c.type === 'articles') {   // valeur collée dans la colonne : reprise comme liste d'accessoires
    if (!r) { CT.brouillon = CT.brouillon || {}; CT.brouillon.accessoire = val; return ctBrouillonArticles(); }
    try { await API.updateCommande(r.id, { accessoire: val }); CT.miens[r.id] = Date.now(); majLigne(await API.get(`/commandes-tableur/ligne/${r.id}`)); ctMontrerSel(false); }
    catch (e) { toast(_T('Non enregistré : ') + e.message, 'ti-alert-circle', 'var(--danger)'); }
    return;
  }
  if (!r) return ctBrouillon(c, val, opts);
  const corps = {};
  if (c.k === 'distributeur_nom') {
    if (!val) { toast(_T('Le distributeur ne peut pas être vide.'), 'ti-alert-circle', 'var(--warning)'); return; }
    const cl = (window._DISTRIB_CLIENTS || []).find(x => (x.nom || '').trim().toLowerCase() === val.toLowerCase());
    if (cl) { corps.distributeur_nom = cl.nom; corps.client_id = cl.id; }
    else {
      if (!opts.silencieux && !confirm(_T('« ') + val + _T(' » ne correspond à aucune fiche distributeur.') + '\n' + _T('Enregistrer quand même (la commande ne sera plus rattachée à une fiche) ?'))) return;
      corps.distributeur_nom = val; corps.client_id = '';
    }
  } else if (c.k === 'demo_duree') {
    const n = parseInt(val) || null;
    if (n && !estDemo(r) && !opts.silencieux && !confirm(_T('Marquer cette commande comme fauteuil de démonstration (') + val + ') ?')) return;
    if (!n && estDemo(r) && !opts.silencieux && !confirm(_T('Retirer le statut « démo » de cette commande ? (son rappel de retour est supprimé)'))) return;
    if (n) Object.assign(corps, { demo_duree_mois: n, modele_demo: true, type_fauteuil_demo: true });
    else Object.assign(corps, { modele_demo: false, type_fauteuil_demo: false, demo_duree_mois: '' });
  } else corps[c.k] = val;
  const avant = c.k === 'distributeur_nom' ? { distributeur_nom: r.distributeur_nom, client_id: r.client_id || '' }
    : c.k === 'demo_duree' ? { modele_demo: !!r.modele_demo, type_fauteuil_demo: !!r.type_fauteuil_demo, demo_duree_mois: r.demo_duree_mois || '' }
    : { [c.k]: r[c.k] == null ? '' : r[c.k] };
  const td = cellule(iLigne, iCol);
  try {
    await API.updateCommande(r.id, corps);
    CT.miens[r.id] = Date.now();
    if (!opts.sansUndo) { CT.undo.push({ id: r.id, avant, k: c.k }); if (CT.undo.length > 50) CT.undo.shift(); }
    const frais = await API.get(`/commandes-tableur/ligne/${r.id}`);
    const i = majLigne(frais);
    const td2 = cellule(i, iCol); if (td2) { td2.classList.add('ct-ok'); setTimeout(() => td2.classList.remove('ct-ok'), 1300); }
    ctMontrerSel(false);
    if (c.k === 'bdc' && val && !opts.silencieux) ctBdcLigne(frais, val);
  } catch (e) {
    if (td) td.classList.add('ct-err');
    toast(_T('Non enregistré : ') + e.message, 'ti-alert-circle', 'var(--danger)');
  }
}
async function ctAnnuler(){
  const u = CT.undo.pop(); if (!u) { toast(_T('Rien à annuler'), 'ti-arrow-back-up'); return; }
  try {
    await API.updateCommande(u.id, u.avant); CT.miens[u.id] = Date.now();
    const frais = await API.get(`/commandes-tableur/ligne/${u.id}`);
    majLigne(frais); ctMontrerSel(false);
    toast(_T('Saisie annulée'), 'ti-arrow-back-up');
  } catch (e) { toast(_T('Annulation impossible : ') + e.message, 'ti-alert-circle', 'var(--danger)'); }
}

// Nouvelle ligne : les cases se remplissent en brouillon ; la commande est créée dès que le distributeur est connu.
async function ctBrouillon(c, val, opts){
  CT.brouillon = CT.brouillon || {};
  if (c.k === 'statut' && val === 'Auto') val = '';
  if (val === '') delete CT.brouillon[c.k]; else CT.brouillon[c.k] = val;
  if (c.k === 'bdc' && val && !CT.brouillon.distributeur_nom && !(opts && opts.silencieux)) {
    ctCorps();
    const info = await ctBdcChercher(val); if (!info) { ctCorps(); return; }
    const b = CT.brouillon;
    b.distributeur_nom = (info.fiche && info.fiche.nom) || info.distributeur;
    if (info.modele && !b.modele) b.modele = info.modele;
    if (info.accessoire && !b.accessoire) b.accessoire = info.accessoire;
    if (!b.date_commande) b.date_commande = new Date().toISOString().slice(0, 10);
    b._pl = info;
  }
  if (!CT.brouillon.distributeur_nom) { ctCorps(); return; }
  const r = await ctCreer(CT.brouillon, opts);
  if (r) { CT.brouillon = {}; ctCorps(); ctMontrerSel(); }
  else ctCorps();
}
async function ctCreer(d, opts){
  opts = opts || {};
  const nom = String(d.distributeur_nom || '').trim();
  const cl = (window._DISTRIB_CLIENTS || []).find(x => (x.nom || '').trim().toLowerCase() === nom.toLowerCase());
  if (!cl && !(d._pl && d._pl.fiche) && !opts.silencieux && !confirm(_T('« ') + nom + _T(' » ne correspond à aucune fiche distributeur.') + '\n' + _T('Une nouvelle fiche distributeur sera créée (sav@eloflex.fr est prévenu). Continuer ?'))) return null;
  const pl = d._pl || null;
  const body = { ...d, distributeur_nom: cl ? cl.nom : nom, client_id: cl ? cl.id : (pl && pl.fiche ? pl.fiche.id : undefined), annee_onglet: CT.annee };
  delete body._pl;
  if (body.demo_duree !== undefined) { const n = parseInt(body.demo_duree); if (n) Object.assign(body, { demo_duree_mois: n, modele_demo: true, type_fauteuil_demo: true }); delete body.demo_duree; }
  if (pl) { body.pl_customer_id = pl.pl_customer_id || undefined; if (pl.client) { body.email = pl.client.email || undefined; body.tel = pl.client.tel || undefined; }
    if (pl.demo) { body.modele_demo = true; body.type_fauteuil_demo = true; } else if (pl.fauteuil) body.type_fauteuil_neuf = true; }
  if (!body.date_commande) body.date_commande = new Date().toISOString().slice(0, 10);
  const docs = body.docs_fre; delete body.docs_fre;
  if (body.statut === '') delete body.statut;
  try {
    const cree = await API.createCommande(body);
    const id = cree.id || (cree.commande && cree.commande.id);
    CT.miens[id] = Date.now();
    if (docs && id) await API.updateCommande(id, { docs_fre: docs });
    if (!cl) { try { window._DISTRIB_CLIENTS = await API.clients(); } catch (_) {} }
    if (pl && pl.client) await ctCompleterFiche(id, pl);
    const frais = await API.get(`/commandes-tableur/ligne/${id}`);
    CT.rows.push(frais); ctCalculerVue();
    const i = CT.vue.findIndex(x => x.id === id);
    if (!opts.silencieux) { CT.sel.r = i >= 0 ? i : CT.vue.length; toast(_T('Commande créée'), 'ti-check', 'var(--success)'); }
    return frais;
  } catch (e) { toast(_T('Création impossible : ') + e.message, 'ti-alert-circle', 'var(--danger)'); return null; }
}
function ctNouvelleLigne(){
  CT.sel = { r: CT.vue.length, c: 2 }; ctMontrerSel();
  const w = $('ct-wrap'); if (w) { w.scrollTop = w.scrollHeight; w.focus({ preventScroll: true }); }
  setTimeout(() => ctEditer(null), 60);
}

// ── Copier / coller (compatible Excel) ─────────────────────────────
function ctCopier(){
  const r = CT.vue[CT.sel.r], c = COLS[CT.sel.c]; const v = r ? brut(r, c) : '';
  try { navigator.clipboard.writeText(v); toast(_T('Copié'), 'ti-copy'); } catch (_) {}
}
document.addEventListener('paste', async ev => {
  if (!actif() || CT.edit) return;
  if (document.activeElement !== $('ct-wrap')) return;
  const txt = (ev.clipboardData || window.clipboardData).getData('text'); if (!txt) return;
  ev.preventDefault();
  const lignes = txt.replace(/\r/g, '').replace(/\n$/, '').split('\n').map(l => l.split('\t')).filter(l => l.some(x => String(x).trim()));
  const nbCases = lignes.reduce((s, l) => s + l.length, 0);
  if (nbCases === 1) return ctEnregistrer(CT.sel.r, CT.sel.c, lignes[0][0]);
  const debutR = CT.sel.r, debutC = CT.sel.c;
  const existantes = lignes.filter((_, i) => CT.vue[debutR + i]).length, nouvelles = lignes.length - existantes;
  if (!confirm(_T('Coller ') + lignes.length + _T(' ligne(s) × ') + Math.max(...lignes.map(l => l.length)) + _T(' colonne(s) ?') + '\n'
    + (existantes ? '• ' + existantes + _T(' ligne(s) existante(s) modifiée(s)') + '\n' : '') + (nouvelles ? '• ' + nouvelles + _T(' nouvelle(s) commande(s) créée(s)') + '\n' : '')
    + _T('Les colonnes verrouillées (EDI, adresse, téléphone, e-mail) sont ignorées.'))) return;
  toast(_T('Collage en cours…'), 'ti-loader-2');
  // Colonnes « virtuelles » du collage : comme dans le fichier Excel, Modèle et Accessoire sont deux colonnes
  const VC = []; COLS.forEach((c, i) => { if (c.type === 'articles') VC.push({ i, sous: 'modele' }, { i, sous: 'accessoire' }); else VC.push({ i }); });
  const v0 = VC.findIndex(x => x.i === debutC);
  let ok = 0, ko = 0;
  for (let i = 0; i < lignes.length; i++) {
    const r = CT.vue[debutR + i];
    if (r) {
      const art = {};
      for (let j = 0; j < lignes[i].length; j++) {
        const vc = VC[v0 + j]; if (!vc) continue;
        if (vc.sous) { art[vc.sous] = String(lignes[i][j]).trim(); continue; }   // Modèle / Accessoire du fichier Excel
        const ci = vc.i, c = COLS[ci]; if (!c || c.ro) continue;
        const v = lignes[i][j]; const avant = brut(r, c);
        if (String(v).trim() === avant) continue;
        try { await ctEnregistrer(debutR + i, ci, v, { silencieux: true }); ok++; } catch (_) { ko++; }
      }
      if (Object.keys(art).length && (('modele' in art && art.modele !== (r.modele || '')) || ('accessoire' in art && art.accessoire !== (r.accessoire || '')))) {
        try { await API.updateCommande(r.id, art); CT.miens[r.id] = Date.now(); majLigne(await API.get(`/commandes-tableur/ligne/${r.id}`)); ok++; } catch (_) { ko++; }
      }
    } else {
      const d = {};
      for (let j = 0; j < lignes[i].length; j++) {
        const vc = VC[v0 + j]; if (!vc) continue;
        if (vc.sous) { if (String(lignes[i][j]).trim()) d[vc.sous] = String(lignes[i][j]).trim(); continue; }
        const c = COLS[vc.i]; if (!c) continue;
        // Téléphone / e-mail collés : servent à créer la fiche distributeur si elle n'existe pas encore
        if (c.k === 'client_tel' && lignes[i][j].trim()) { d.tel = lignes[i][j].trim(); continue; }
        if (c.k === 'client_email' && lignes[i][j].trim()) { d.email = lignes[i][j].trim().split(/[,;\s]+/)[0]; continue; }
        if (c.ro) continue;
        try { const v = convertir(c, lignes[i][j]); if (v !== '' && !(c.k === 'statut' && v === 'Auto')) d[c.k] = v; } catch (_) {}
      }
      if (!d.distributeur_nom) { ko++; continue; }
      (await ctCreer(d, { silencieux: true })) ? ok++ : ko++;
    }
  }
  ctCalculerVue(); ctCorps();
  toast(`${_T('Collage terminé')} : ${ok} ${_T('enregistrement(s)')}${ko ? ', ' + ko + ' ' + _T('ignoré(s)') : ''}`, ko ? 'ti-alert-triangle' : 'ti-check', ko ? 'var(--warning)' : 'var(--success)');
});

// ── Fiche complète, redimensionnement, légende ─────────────────────
// Doublons possibles : même n° de Bdc (hors vide) sur plusieurs lignes de l'onglet
function ctDoublons(){
  const par = {}, ids = new Set();
  CT.rows.forEach(r => { const k = String(r.bdc || '').trim().toUpperCase(); if (k) (par[k] = par[k] || []).push(r.id); });
  Object.values(par).forEach(l => { if (l.length > 1) l.forEach(id => ids.add(id)); });
  return ids;
}
async function ctSupprimer(id){
  const r = CT.rows.find(x => x.id === id); if (!r) return;
  const dateTxt = r.date_commande ? dateFr(String(r.date_commande).slice(0, 10)) : '';
  const desc = [r.distributeur_nom, r.bdc ? _T('Bdc ') + r.bdc : '', r.modele, dateTxt].filter(Boolean).join(' — ');
  const autres = String(r.bdc || '').trim() ? CT.rows.filter(x => x.id !== id && String(x.bdc || '').trim().toUpperCase() === String(r.bdc).trim().toUpperCase()).length : 0;
  if (!confirm(_T('Supprimer définitivement cette ligne ?') + '\n\n' + desc
      + (autres ? '\n\n' + _T('Doublon : ') + autres + _T(' autre(s) ligne(s) avec ce même Bdc restent dans le tableau.') : '')
      + (r.notes_count ? '\n\n' + _T('Attention : ') + r.notes_count + _T(' note(s) liée(s) seront aussi supprimées.') : ''))) return;
  try {
    await API.del(`/commandes/${id}`);
    CT.rows = CT.rows.filter(x => x.id !== id);
    ctCalculerVue();
    if (CT.sel.r >= CT.vue.length) CT.sel.r = Math.max(0, CT.vue.length - 1);
    ctCorps();
    toast(_T('Ligne supprimée'), 'ti-trash', 'var(--success)');
  } catch (e) { toast((e && e.message) || _T('Suppression impossible'), 'ti-alert-circle', 'var(--danger)'); }
}
function ctFiche(id){ const w = $('ct-wrap'); if (w) window._CT_SCROLL = { annee: CT.annee, top: w.scrollTop, left: w.scrollLeft }; modalCommande(id); }
function ctRedim(ev, k){
  ev.preventDefault(); ev.stopPropagation();
  const c = COLS.find(x => x.k === k), x0 = ev.clientX, w0 = largeur(c);
  const mv = e => { CT.largeurs[k] = Math.max(36, w0 + e.clientX - x0); const t = $('ct-tbl'); const col = t && t.querySelectorAll('col')[COLS.indexOf(c) + 1]; if (col) col.style.width = CT.largeurs[k] + 'px'; };
  const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); try { localStorage.setItem('ct_largeurs', JSON.stringify(CT.largeurs)); } catch (_) {} ctConstruire(); };
  document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
}
function ctLegende(){
  const l = (st, t) => `<tr><td style="padding:6px 10px;border:1px solid var(--border);${st}">Exemple</td><td style="padding:6px 10px;border:1px solid var(--border)">${t}</td></tr>`;
  showModal(`<div class="modal-header"><i class="ti ti-palette" style="color:var(--accent)"></i><h2>${_T('Légende — comme dans le fichier Excel')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body"><table style="border-collapse:collapse;font-size:13.5px;width:100%">
      ${l('background:#d6f1fb', 'Ligne en bleu = essai / fauteuil de démonstration')}
      ${l('color:#d00000;font-weight:600', 'N° de suivi en rouge = livraison en cours (pas encore arrivée) · en noir = livré')}
      ${l('color:#d00000', 'Adresse en rouge = livraison à une adresse inhabituelle (patient)')}
      ${l('color:#00a040;font-weight:600', 'Facture en vert = payée · en rouge = impayée')}
      ${l('font-weight:700', 'EDI : X = prélèvement SEPA · P (rouge) = paiement d’avance (proforma non réglée)')}
      ${l('text-decoration:line-through;color:#999', 'Ligne barrée = commande annulée ou avoir')}
      ${l('background:rgba(255,200,0,.25)', 'Ligne jaune clignotante = modifiée à l’instant par un collègue')}
    </table>
    <p style="font-size:13px;color:var(--text2);margin-top:12px">${_T('Colonnes avec un cadenas : informations de la fiche distributeur (à modifier dans la fiche). Le statut « Auto » est calculé par l’appli. Toutes les autres options (Pennylane, VosFactures, bordereau, expédition, notes, démo…) sont dans la fiche complète : bouton')} <i class="ti ti-external-link"></i>.</p></div>`);
}

// ── Rafraîchissement automatique (modifications des collègues) ─────
function ctDemarrerRafraichissement(){
  clearInterval(CT.timer);
  CT.timer = setInterval(async () => {
    if (!actif()) { clearInterval(CT.timer); return; }
    if (document.hidden || CT.edit || !CT.depuis) return;
    try {
      const d = await API.get('/commandes-tableur?annee=' + CT.annee + '&depuis=' + encodeURIComponent(CT.depuis));
      CT.depuis = d.maintenant;
      const m = $('ct-maj'); if (m) m.textContent = _T('À jour') + ' · ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      if (!d.rows || !d.rows.length) return;
      const ids = [];
      d.rows.forEach(r => { const j = CT.rows.findIndex(x => x.id === r.id); if (j >= 0) CT.rows[j] = r; else CT.rows.push(r); ids.push(r.id); });
      ctCalculerVue(); ctCorps();
      // Surligne uniquement les lignes modifiées par quelqu'un d'autre (pas mes propres saisies récentes)
      ids.filter(id => !(CT.miens[id] && Date.now() - CT.miens[id] < 45000)).forEach(id => { const tr = document.querySelector(`#ct-body tr[data-id="${id}"]`); if (tr) tr.classList.add('ct-flash'); });
    } catch (_) {}
  }, 30000);
}

// ── Bon de commande : récupération Pennylane ──────────────────────
async function ctBdcChercher(numero){
  toast(_T('Recherche du bon de commande dans Pennylane…'), 'ti-loader-2');
  try {
    const r = await API.get(`/commandes-tableur/bdc?numero=${encodeURIComponent(numero)}`);
    if (r.configured === false) { toast(_T('Pennylane non configuré'), 'ti-alert-circle', 'var(--warning)'); return null; }
    if (!r.found) { toast(_T('Bon de commande introuvable dans Pennylane : ') + numero, 'ti-alert-circle', 'var(--warning)'); return null; }
    return r;
  } catch (e) { toast(_T('Recherche Pennylane impossible : ') + e.message, 'ti-alert-circle', 'var(--danger)'); return null; }
}
// Complète la fiche distributeur (champs vides seulement) avec les coordonnées Pennylane
async function ctCompleterFiche(commandeId, info){
  try {
    const r = await API.get(`/commandes-tableur/ligne/${commandeId}`);
    if (!r.client_id || !info.client) return [];
    const c = info.client;
    const x = await API.post(`/commandes-tableur/completer-fiche/${r.client_id}`, { email: c.email, tel: c.tel, adresse: c.adresse, cp: c.cp, ville: c.ville, pl_customer_id: info.pl_customer_id });
    return x.completes || [];
  } catch (_) { return []; }
}
// N° de BDC saisi sur une ligne existante : on complète ce qui est vide (modèle, accessoires, date, fiche)
async function ctBdcLigne(r, numero){
  const info = await ctBdcChercher(numero); if (!info) return;
  const corps = {}, faits = [];
  const nomPL = (info.fiche && info.fiche.nom) || info.distributeur;
  if (!r.client_id && info.fiche) { corps.client_id = info.fiche.id; corps.distributeur_nom = info.fiche.nom; faits.push(_T('distributeur')); }
  if (info.modele && !r.modele) { corps.modele = info.modele; faits.push(_T('modèle')); }
  if (info.accessoire && !r.accessoire) { corps.accessoire = info.accessoire; faits.push(_T('accessoires')); }
  if (!r.date_commande) { corps.date_commande = new Date().toISOString().slice(0, 10); faits.push(_T('date')); }
  if (info.demo && !r.modele_demo) { corps.modele_demo = true; corps.type_fauteuil_demo = true; }
  try {
    if (Object.keys(corps).length) { await API.updateCommande(r.id, corps); CT.miens[r.id] = Date.now(); }
    const f = await ctCompleterFiche(r.id, info);
    if (f.length) faits.push(_T('fiche distributeur') + ' (' + f.join(', ') + ')');
    const frais = await API.get(`/commandes-tableur/ligne/${r.id}`); majLigne(frais); ctMontrerSel(false);
    const autre = nomPL && r.distributeur_nom && nomPL.trim().toLowerCase() !== String(r.distributeur_nom).trim().toLowerCase();
    toast(faits.length ? _T('Pennylane : ') + faits.join(', ') + (autre ? ' — ⚠ ' + _T('client Pennylane : ') + nomPL : '')
      : _T('Bon de commande trouvé (cases déjà remplies conservées)') + (autre ? ' — ⚠ ' + _T('client Pennylane : ') + nomPL : ''), autre ? 'ti-alert-triangle' : 'ti-check', autre ? 'var(--warning)' : 'var(--success)');
  } catch (e) { toast(_T('Non enregistré : ') + e.message, 'ti-alert-circle', 'var(--danger)'); }
}

// ── Docs FR : notice du modèle + documents transport aérien, envoyés par e-mail ──
async function ctDocs(id){
  const r = CT.rows.find(x => x.id === id); if (!r) return;
  let d; try { d = await API.get('/commandes-docs'); } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); return; }
  CT._docs = d;
  const m0 = (d.modeles || []).find(m => { const n = String(m.nom || '').replace(/^Eloflex\s+/i, '').toLowerCase(); return n && new RegExp('(mod[eè]le\\s+|^)' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(String(r.modele || '')); });
  showModal(`<div class="modal-header"><i class="ti ti-mail-forward" style="font-size:19px;color:var(--accent)"></i><h2>${_T('Envoyer les documents')} — ${_e(r.distributeur_nom || '')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-group"><label class="form-label">${_T('Modèle du fauteuil (notice d’utilisation)')}</label>
        <select class="form-input" id="ctd-modele" onchange="ctDocsListe()"><option value="">${_T('— Aucune notice —')}</option>${(d.modeles || []).map(m => `<option value="${m.id}" ${m0 && m0.id === m.id ? 'selected' : ''}>${_e(m.nom)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">${_T('Documents à envoyer')}</label><div id="ctd-liste"></div>
        <a href="#" onclick="event.preventDefault();ctDocsGerer()" style="font-size:12.5px;color:var(--accent)"><i class="ti ti-settings"></i> ${_T('Gérer les documents pour le transport aérien')}</a></div>
      <div class="form-group"><label class="form-label">${_T('Envoyer à')}</label><input class="form-input" id="ctd-email" value="${_e(String(r.client_email || '').split(/[,;\s]+/)[0] || '')}" placeholder="email@distributeur.fr"></div>
      <div style="font-size:12.5px;color:var(--text2)">${_T('Après l’envoi, « Docs FRE » passe à « Oui » et une note est ajoutée à la commande.')} ${_T('Statut actuel')} : <b>${_e(r.docs_fre || '—')}</b>
        · ${_T('Changer sans envoyer')} : ${['Oui', 'Non', 'Partielle', ''].map(v => `<a href="#" onclick="event.preventDefault();ctDocsStatut(${id},'${v}')">${v || _T('vide')}</a>`).join(' / ')}</div>
      <div id="ctd-msg" style="font-size:13px;margin-top:6px"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${_T('Fermer')}</button>
      <button class="btn primary" id="ctd-ok" onclick="ctDocsEnvoyer(${id})"><i class="ti ti-send"></i>${_T('Envoyer par e-mail')}</button></div>`);
  ctDocsListe();
}
function ctDocsListe(){
  const d = CT._docs || {}, box = $('ctd-liste'); if (!box) return;
  const m = (d.modeles || []).find(x => String(x.id) === String(($('ctd-modele') || {}).value));
  const items = [];
  if (m && m.lien_notice) items.push({ nom: _T('Notice d’utilisation') + ' ' + m.nom, url: m.lien_notice });
  (d.aerien || []).forEach(a => items.push({ nom: a.nom, url: a.url }));
  CT._docsItems = items;
  box.innerHTML = items.length ? items.map((it, i) => `<label style="display:flex;gap:8px;align-items:center;padding:4px 0;font-size:13.5px"><input type="checkbox" class="ctd-chk" data-i="${i}" checked>
      <span>${_e(it.nom)} <a href="${_e(it.url)}" target="_blank" rel="noopener" style="font-size:12px;color:var(--text3)"><i class="ti ti-external-link"></i></a></span></label>`).join('')
    : `<div style="font-size:13px;color:var(--text3)">${_T('Aucun document : choisissez un modèle ou ajoutez les documents pour le transport aérien.')}</div>`;
}
async function ctDocsEnvoyer(id){
  const docs = [...document.querySelectorAll('.ctd-chk')].filter(x => x.checked).map(x => CT._docsItems[+x.dataset.i]);
  const email = (($('ctd-email') || {}).value || '').trim(), msg = $('ctd-msg');
  if (!docs.length) { msg.innerHTML = `<span style="color:var(--danger)">${_T('Cochez au moins un document.')}</span>`; return; }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.split(/[,;\s]+/)[0] || '')) { msg.innerHTML = `<span style="color:var(--danger)">${_T('Adresse e-mail invalide.')}</span>`; return; }
  const sel = $('ctd-modele'), modele_nom = sel && sel.value ? sel.options[sel.selectedIndex].text : '';
  const b = $('ctd-ok'); b.disabled = true;
  try {
    const r = await API.post(`/commandes/${id}/envoyer-docs`, { email, docs, modele_nom });
    closeModal(); toast(_T('Documents envoyés à ') + r.envoye_a.join(', '), 'ti-mail-check', 'var(--success)');
    const f = await API.get(`/commandes-tableur/ligne/${id}`); majLigne(f); ctMontrerSel(false);
  } catch (e) { b.disabled = false; msg.innerHTML = `<span style="color:var(--danger)">${_e(e.message)}</span>`; }
}
async function ctDocsStatut(id, v){
  try { await API.updateCommande(id, { docs_fre: v }); CT.miens[id] = Date.now(); closeModal(); const f = await API.get(`/commandes-tableur/ligne/${id}`); majLigne(f); ctMontrerSel(false); }
  catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}
function ctDocsGerer(){
  const l = ((CT._docs || {}).aerien || []).slice();
  const ligne = (d, i) => `<div style="display:flex;gap:6px;margin-bottom:6px"><input class="form-input ctg-nom" placeholder="${_T('Nom du document')}" value="${_e(d.nom || '')}" style="flex:1">
    <input class="form-input ctg-url" placeholder="https://…" value="${_e(d.url || '')}" style="flex:2"><button class="btn sm" onclick="this.parentElement.remove()" title="${_T('Retirer')}"><i class="ti ti-x"></i></button></div>`;
  const box = $('ctd-liste'); if (!box) return;
  box.innerHTML = `<div style="font-size:12.5px;color:var(--text2);margin-bottom:6px">${_T('Documents envoyés pour le transport aérien (attestation batteries, fiche de sécurité, certificat UN38.3…) : un nom et un lien (PDF en ligne).')}</div>
    <div id="ctg-l">${(l.length ? l : [{}]).map(ligne).join('')}</div>
    <button class="btn sm" onclick="document.getElementById('ctg-l').insertAdjacentHTML('beforeend', ${_e(JSON.stringify(ligne({}, 0)))})"><i class="ti ti-plus"></i>${_T('Ajouter')}</button>
    <button class="btn sm primary" onclick="ctDocsSauver()"><i class="ti ti-check"></i>${_T('Enregistrer la liste')}</button>`;
}
async function ctDocsSauver(){
  const docs = [...document.querySelectorAll('#ctg-l > div')].map(x => ({ nom: x.querySelector('.ctg-nom').value, url: x.querySelector('.ctg-url').value })).filter(d => d.nom.trim() && d.url.trim());
  try { const r = await API.put('/commandes-docs/aerien', { docs }); CT._docs.aerien = r.aerien; toast(_T('Liste enregistrée'), 'ti-check', 'var(--success)'); ctDocsListe(); }
  catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}

// ── Colonne « Fauteuil / accessoires » : modification article par article ──────────
// Un fauteuil ou un accessoire par ligne, avec sa quantité. Enregistre les cases Modèle / Accessoire
// de la commande, et les lignes du bon de commande quand la commande en a (frais de port conservés).
let _CTA = null;
function _ctaLigne(a){
  const f = a.type === 'fauteuil';
  return `<div class="cta-r" style="display:grid;grid-template-columns:150px 1fr 80px ${_CTA && _CTA.refs ? '170px ' : ''}36px;gap:8px;align-items:center;margin-bottom:8px">
    <select class="form-input cta-t" style="font-size:15px;${f ? 'color:#1d4ed8;font-weight:700' : ''}" onchange="this.style.color=this.value==='fauteuil'?'#1d4ed8':'';this.style.fontWeight=this.value==='fauteuil'?'700':''">
      <option value="fauteuil" ${f ? 'selected' : ''}>${_T('Fauteuil')}</option><option value="accessoire" ${f ? '' : 'selected'}>${_T('Accessoire')}</option></select>
    <input class="form-input cta-d" style="font-size:15px" value="${_e(a.designation || '')}" placeholder="${_T('Désignation')}">
    <input class="form-input cta-q" type="number" min="1" style="font-size:15px;text-align:right" value="${_e(a.quantite || 1)}" title="${_T('Quantité')}">
    ${_CTA && _CTA.refs ? `<input class="form-input cta-ref" style="font-size:13px;font-family:monospace" value="${_e(a.reference || '')}" placeholder="${_T('Référence')}">` : ''}
    <button class="btn sm" onclick="this.closest('.cta-r').remove()" title="${_T('Retirer')}"><i class="ti ti-trash"></i></button></div>`;
}
function ctArticlesEditer(iLigne){
  const r = CT.vue[iLigne];
  let liste;
  if (r) liste = articlesVisibles(r);
  else { const b = CT.brouillon || {}; liste = [...(b.modele ? [{ type: 'fauteuil', designation: b.modele, quantite: 1 }] : []), ...String(b.accessoire || '').split(/\s*,\s*/).filter(Boolean).map(x => ({ type: 'accessoire', designation: x, quantite: 1 }))]; }
  _CTA = { r, refs: !!(r && r.a_lignes) };
  if (!liste.length) liste = [{ type: 'fauteuil', designation: '', quantite: 1 }];
  showModal(`<div class="modal-header"><i class="ti ti-wheelchair" style="font-size:19px;color:#1d4ed8"></i><h2 style="flex:1">${_T('Fauteuil / accessoires')}${r ? ' — ' + _e(r.distributeur_nom || '') + (r.bdc ? ' · ' + _e(r.bdc) : '') : ''}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="font-size:15px">
      <div style="font-size:13.5px;color:var(--text2);margin-bottom:10px">${_T('Un article par ligne. Le fauteuil apparaît en bleu dans le tableau, les accessoires en gris.')}${_CTA.refs ? ' ' + _T('Les lignes du bon de commande sont mises à jour (les frais de port sont conservés).') : ''}</div>
      <div id="cta-l">${liste.map(_ctaLigne).join('')}</div>
      <div style="display:flex;gap:8px;margin-top:6px">
        <button class="btn sm" onclick="ctArtAjout('fauteuil')"><i class="ti ti-wheelchair"></i>${_T('Ajouter un fauteuil')}</button>
        <button class="btn sm" onclick="ctArtAjout('accessoire')"><i class="ti ti-tool"></i>${_T('Ajouter un accessoire')}</button>
        <span style="flex:1"></span>
        <button class="btn" onclick="closeModal()">${_T('Annuler')}</button>
        <button class="btn primary" id="cta-go" onclick="ctArtSauver()"><i class="ti ti-check"></i>${_T('Enregistrer')}</button></div>
    </div>`);
  const m = document.querySelector('#modal-area .modal'); if (m) { m.style.maxWidth = '820px'; m.style.width = '94vw'; }
  setTimeout(() => { const d = document.querySelector('#cta-l .cta-d'); if (d) d.focus(); }, 60);
}
function ctArtAjout(type){
  const l = $('cta-l'); if (!l) return;
  l.insertAdjacentHTML('beforeend', _ctaLigne({ type, designation: '', quantite: 1 }));
  const ds = l.querySelectorAll('.cta-d'); if (ds.length) ds[ds.length - 1].focus();
}
async function ctArtSauver(){
  const rows = [...document.querySelectorAll('#cta-l .cta-r')].map(tr => ({ type: tr.querySelector('.cta-t').value, designation: tr.querySelector('.cta-d').value.trim(),
    quantite: Math.max(1, parseInt(tr.querySelector('.cta-q').value) || 1), reference: ((tr.querySelector('.cta-ref') || {}).value || '').trim() })).filter(x => x.designation);
  const f = rows.filter(x => x.type === 'fauteuil'), a = rows.filter(x => x.type !== 'fauteuil');
  const modele = f.map(x => x.designation + (x.quantite > 1 ? ' x' + x.quantite : '')).join(' + ');
  const accessoire = a.map(x => (x.quantite > 1 ? x.quantite + 'X ' : '') + x.designation).join(', ');
  const r = _CTA && _CTA.r;
  if (!r) { CT.brouillon = CT.brouillon || {}; CT.brouillon.modele = modele; CT.brouillon.accessoire = accessoire;
    if (!modele) delete CT.brouillon.modele; if (!accessoire) delete CT.brouillon.accessoire; closeModal(); return ctBrouillonArticles(); }
  const btn = $('cta-go'); if (btn) btn.disabled = true;
  try {
    if (r.a_lignes) {
      const frais = (r.articles || []).filter(x => x.type === 'frais');
      await API.saveCommandeLignes(r.id, [...rows, ...frais].map(x => ({ designation: x.designation, reference: x.reference || '', quantite: x.quantite || 1 })));
    }
    // Commande saisie à la main : les frais (non affichés) restent dans la case Accessoire
    const fraisTxt = r.a_lignes ? '' : (r.articles || []).filter(x => x.type === 'frais').map(x => (x.quantite > 1 ? x.quantite + 'X ' : '') + x.designation).join(', ');
    const corps = { modele, accessoire: [accessoire, fraisTxt].filter(Boolean).join(', ') };
    if (f.length === 1) corps.quantite = f[0].quantite;
    await API.updateCommande(r.id, corps);
    CT.miens[r.id] = Date.now();
    if (!r.a_lignes) { CT.undo.push({ id: r.id, avant: { modele: r.modele || '', accessoire: r.accessoire || '' }, k: 'articles' }); if (CT.undo.length > 50) CT.undo.shift(); }
    closeModal();
    const i = majLigne(await API.get(`/commandes-tableur/ligne/${r.id}`));
    const td = cellule(i, CT.sel.c); if (td) { td.classList.add('ct-ok'); setTimeout(() => td.classList.remove('ct-ok'), 1300); }
    ctMontrerSel(false);
    const w = $('ct-wrap'); if (w) w.focus({ preventScroll: true });
  } catch (e) { if (btn) btn.disabled = false; toast(_T('Non enregistré : ') + e.message, 'ti-alert-circle', 'var(--danger)'); }
}
// Nouvelle ligne : articles saisis avant le distributeur → gardés en brouillon jusqu'à la création
async function ctBrouillonArticles(){
  if (!CT.brouillon || !CT.brouillon.distributeur_nom) { ctCorps(); return; }
  const r = await ctCreer(CT.brouillon);
  if (r) CT.brouillon = {};
  ctCorps(); ctMontrerSel();
}

// ── Importer des devis / bons de commande Pennylane ───────────────────────────────
// Liste des documents Pennylane de l'année (synchronisés toutes les 6 h). Chaque document coché
// est recherché dans Pennylane (distributeur, fauteuil, accessoires, lignes) puis créé comme commande.
let _DP = { liste: [], q: '', tous: false };
async function ctDevisPennylane(){
  _DP = { liste: [], q: '', tous: false };
  showModal(`<div class="modal-header"><i class="ti ti-file-import" style="font-size:19px;color:var(--accent)"></i><h2 style="flex:1">${_T('Importer des devis Pennylane')} — ${CT.annee}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="font-size:15px">
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
        <input class="form-input" id="dp-q" placeholder="${_T('Rechercher : n°, distributeur, article…')}" style="flex:1;min-width:240px;font-size:15px" oninput="ctDpRecherche(this.value)">
        <label style="font-size:14px;display:flex;gap:6px;align-items:center"><input type="checkbox" onchange="ctDpTous(this.checked)"> ${_T('Afficher aussi les déjà importés')}</label>
        ${(typeof CURRENT_USER !== 'undefined' && CURRENT_USER && CURRENT_USER.role === 'admin') ? `<button class="btn sm" id="dp-sync" onclick="ctDpSync(this)" title="${_T('Récupérer tout de suite les derniers devis de Pennylane')}"><i class="ti ti-refresh"></i>${_T('Actualiser')}</button>` : ''}
      </div>
      <div id="dp-liste" style="max-height:56vh;overflow:auto"><div style="color:var(--text3)"><i class="ti ti-loader-2"></i> ${_T('Chargement…')}</div></div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:12px">
        <span id="dp-prog" style="font-size:13.5px;color:var(--text3);margin-right:auto"></span>
        <button class="btn" onclick="closeModal()">${_T('Fermer')}</button>
        <button class="btn primary" id="dp-go" onclick="ctDpImporter(this)"><i class="ti ti-download"></i>${_T('Importer la sélection')}</button></div>
    </div>`);
  const m = document.querySelector('#modal-area .modal'); if (m) { m.style.maxWidth = '1150px'; m.style.width = '96vw'; }
  try { _DP.liste = await API.get('/commandes-tableur/devis-pennylane?annee=' + CT.annee); ctDpListe(); }
  catch (e) { const z = $('dp-liste'); if (z) z.innerHTML = `<div style="color:var(--danger)">${_e(e.message)}</div>`; }
}
function ctDpListe(){
  const z = $('dp-liste'); if (!z) return;
  const q = _DP.q.trim().toLowerCase();
  const v = _DP.liste.filter(d => (_DP.tous || !d.commande_id) && (!q || [d.numero, d.distributeur, (d.contenu || []).join(' ')].join(' ').toLowerCase().includes(q)));
  if (!v.length) { z.innerHTML = `<div style="padding:24px;text-align:center;color:var(--text3)">${_DP.liste.length ? _T('Aucun devis à importer (tous sont déjà dans le suivi).') : _T('Aucun devis Pennylane pour ') + CT.annee + '.'}</div>`; return; }
  const th = t => `<th style="text-align:left;padding:7px 8px;border-bottom:1px solid var(--border);font-size:13.5px;color:var(--text2);white-space:nowrap;position:sticky;top:0;background:var(--surface,#fff)">${t}</th>`;
  const td = (t, st) => `<td style="padding:7px 8px;border-bottom:1px solid var(--border);vertical-align:top;${st || ''}">${t}</td>`;
  const eur = n => n == null ? '' : Number(n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  z.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:14.5px"><tr>${th('')}${th(_T('N°'))}${th(_T('Date'))}${th(_T('Distributeur'))}${th(_T('Contenu'))}${th(_T('Montant HT'))}${th(_T('Statut'))}</tr>` +
    v.map(d => `<tr style="${d.commande_id ? 'opacity:.55' : ''}">
      ${td(d.commande_id ? `<a href="#" onclick="event.preventDefault();closeModal();ctFiche(${d.commande_id})" title="${_T('Déjà importé — ouvrir la commande')}"><i class="ti ti-check" style="color:#16a34a"></i></a>` : `<input type="checkbox" class="dp-cb" value="${d.id}">`)}
      ${td(`<span style="font-family:monospace;font-weight:600">${_e(d.numero || '')}</span><div style="font-size:12px;color:var(--text3)">${_e(d.type)}</div>`)}
      ${td(_e(dateFr(d.date)), 'white-space:nowrap')}
      ${td(_e(d.distributeur || '') + (d.fiche_connue ? '' : `<div style="font-size:12px;color:#b45309">${_T('nouvelle fiche distributeur')}</div>`))}
      ${td((d.contenu || []).map(x => `<div>${_e(x)}</div>`).join('') || '<span style="color:var(--text3)">—</span>', 'font-size:13.5px')}
      ${td(eur(d.montant), 'text-align:right;white-space:nowrap')}
      ${td(_e(d.statut || ''), 'font-size:13px;color:var(--text2)')}</tr>`).join('') + '</table>';
}
function ctDpRecherche(v){ _DP.q = v; ctDpListe(); }
function ctDpTous(b){ _DP.tous = !!b; ctDpListe(); }
async function ctDpSync(btn){
  btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader-2"></i> ' + _T('Actualisation…');
  try { await API.post('/pennylane/sync-devis', {}); _DP.liste = await API.get('/commandes-tableur/devis-pennylane?annee=' + CT.annee); ctDpListe(); toast(_T('Devis Pennylane à jour'), 'ti-check', 'var(--success)'); }
  catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
  btn.disabled = false; btn.innerHTML = '<i class="ti ti-refresh"></i>' + _T('Actualiser');
}
async function ctDpImporter(btn){
  const ids = [...document.querySelectorAll('.dp-cb:checked')].map(c => +c.value);
  const choix = _DP.liste.filter(d => ids.includes(d.id));
  if (!choix.length) { toast(_T('Cochez au moins un devis'), 'ti-info-circle'); return; }
  const nouvelles = choix.filter(d => !d.fiche_connue).length;
  if (nouvelles && !confirm(nouvelles + _T(' devis concernent un distributeur sans fiche : une fiche sera créée (sav@eloflex.fr est prévenu). Continuer ?'))) return;
  btn.disabled = true; const prog = $('dp-prog'); let ok = 0; const ko = [];
  for (let i = 0; i < choix.length; i++) {
    const dv = choix[i]; if (prog) prog.textContent = _T('Import ') + (i + 1) + ' / ' + choix.length + ' — ' + dv.numero + '…';
    try {
      const info = await API.get(`/commandes-tableur/bdc?numero=${encodeURIComponent(dv.numero)}`);
      if (!info || !info.found) throw new Error(_T('introuvable dans Pennylane'));
      const d = { distributeur_nom: (info.fiche && info.fiche.nom) || info.distributeur || dv.distributeur, bdc: info.numero || dv.numero,
        date_commande: dv.date || new Date().toISOString().slice(0, 10), _pl: info };
      if (info.modele) d.modele = info.modele;
      if (info.accessoire) d.accessoire = info.accessoire;
      const cree = await ctCreer(d, { silencieux: true });
      if (!cree) throw new Error(_T('création refusée'));
      if (info.lignes && info.lignes.length) { try { await API.saveCommandeLignes(cree.id, info.lignes); majLigne(await API.get(`/commandes-tableur/ligne/${cree.id}`)); } catch (_) {} }
      dv.commande_id = cree.id; ok++;
    } catch (e) { ko.push(dv.numero + ' : ' + e.message); }
  }
  btn.disabled = false; if (prog) prog.textContent = '';
  ctCalculerVue(); ctCorps(); ctDpListe();
  toast(ok + _T(' commande(s) importée(s)') + (ko.length ? ' — ' + ko.length + _T(' erreur(s)') : ''), ko.length ? 'ti-alert-triangle' : 'ti-check', ko.length ? 'var(--warning)' : 'var(--success)');
  if (ko.length) alert(_T('Non importés :') + '\n' + ko.join('\n'));
}

// ── Rapprocher le fichier Excel de l'équipe (onglet de l'année affichée) ──────────
// Aperçu d'abord : rien n'est modifié avant « Appliquer la sélection ».
// À compléter (cases vides dans l'appli) : cochées par défaut · Différences : à cocher une par une
// · Lignes absentes : création possible seulement si la fiche distributeur est reconnue.
let _RX = null;
const _libCol = k => ({ modele: 'Fauteuil', accessoire: 'Accessoires' })[k] || (COLS.find(c => c.k === k) || {}).l || k;
const _fmtVal = (k, v) => (k === 'date_commande' || k === 'date_livraison') ? dateFr(v) : String(v == null ? '' : v);
function ctRapprocherExcel(){
  _RX = null;
  showModal(`<div class="modal-header"><i class="ti ti-file-spreadsheet" style="font-size:19px;color:var(--accent)"></i><h2 style="flex:1">${_T('Rapprocher mon fichier Excel')} — ${CT.annee}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" id="rx-corps">
      <p style="font-size:13.5px;color:var(--text2);margin-top:0">${_T('Choisissez le fichier Excel des commandes : seul l’onglet')} <b>${CT.annee}</b> ${_T('est lu. Chaque ligne est retrouvée dans l’appli par son n° de BDC. Vous verrez ce qui manque ou diffère avant de valider — rien n’est modifié sans votre accord.')}</p>
      <input type="file" id="rx-fichier" accept=".xlsx,.xlsm,.xls" onchange="ctRxAnalyser(this.files[0])">
      <div id="rx-res" style="margin-top:14px"></div>
    </div>`);
  const m = document.querySelector('#modal-area .modal'); if (m) { m.style.maxWidth = '1150px'; m.style.width = '96vw'; }
}
async function ctRxAnalyser(f){
  const z = $('rx-res'); if (!f || !z) return;
  z.innerHTML = `<div style="color:var(--text3)"><i class="ti ti-loader-2"></i> ${_T('Lecture du fichier et comparaison avec l’appli…')}</div>`;
  try {
    const b64 = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => ko(new Error(_T('Lecture du fichier impossible'))); r.readAsDataURL(f); });
    _RX = await API.post('/commandes-tableur/rapprocher-excel', { fichier: b64, annee: CT.annee });
    ctRxAfficher();
  } catch (e) { z.innerHTML = `<div style="color:var(--danger)"><i class="ti ti-alert-circle"></i> ${_e(e.message)}</div>`; }
}
function ctRxAfficher(){
  const R = _RX, z = $('rx-res'); if (!R || !z) return;
  const nDiff = R.differents.reduce((n, d) => n + Object.keys(d.champs).length, 0);
  const pastille = (n, lib, coul) => `<span style="display:inline-flex;gap:5px;align-items:center;border:1px solid ${coul}55;color:${coul};border-radius:20px;padding:3px 10px;font-size:12.5px;font-weight:600">${n} ${lib}</span>`;
  const th = t => `<th style="text-align:left;padding:5px 8px;border-bottom:1px solid var(--border);font-size:13.5px;color:var(--text2);white-space:nowrap">${t}</th>`;
  const td = (t, st) => `<td style="padding:5px 8px;border-bottom:1px solid var(--border);vertical-align:top;${st || ''}">${t}</td>`;
  const bloc = (id, titre, aide, n, contenu, ouvert) => `<details ${ouvert ? 'open' : ''} style="border:1px solid var(--border);border-radius:10px;margin-top:10px">
    <summary style="cursor:pointer;padding:9px 12px;font-weight:700">${titre} <span style="color:var(--text3);font-weight:500">(${n})</span></summary>
    <div style="padding:0 12px 10px"><div style="font-size:12.5px;color:var(--text3);margin-bottom:6px">${aide}</div>
    ${n ? `<label style="font-size:12.5px;display:inline-flex;gap:6px;align-items:center;margin-bottom:6px"><input type="checkbox" onchange="document.querySelectorAll('.${id}:not(:disabled)').forEach(c=>c.checked=this.checked)" ${ouvert ? 'checked' : ''}> ${_T('Tout cocher')}</label>` : ''}
    <div style="max-height:300px;overflow:auto">${contenu}</div></div></details>`;
  const champs = c => Object.entries(c).map(([k, v]) => `<span style="display:inline-block;background:var(--bg2,#f3f4f6);border-radius:6px;padding:2px 7px;margin:1px 3px 1px 0;font-size:14px"><b>${_e(_libCol(k))}</b> : ${_e(_fmtVal(k, v))}</span>`).join('');
  const tCompl = R.completer.length ? `<table style="width:100%;border-collapse:collapse;font-size:14.5px"><tr>${th('')}${th(_T('Ligne'))}${th('BDC')}${th(_T('Distributeur'))}${th(_T('Valeurs du fichier à reporter'))}</tr>` +
    R.completer.map((r, i) => `<tr>${td(`<input type="checkbox" class="rx-c" data-i="${i}" checked>`)}${td(r.ligne)}${td(_e(r.bdc || r.bdc_excel), 'font-family:monospace')}${td(_e(r.distributeur))}${td(champs(r.champs))}</tr>`).join('') + '</table>' : '';
  let lignesDiff = []; R.differents.forEach((r, i) => Object.entries(r.champs).forEach(([k, v]) => lignesDiff.push({ i, k, v, r })));
  const tDiff = lignesDiff.length ? `<table style="width:100%;border-collapse:collapse;font-size:14.5px"><tr>${th('')}${th(_T('Ligne'))}${th('BDC')}${th(_T('Distributeur'))}${th(_T('Colonne'))}${th(_T('Dans l’appli'))}${th(_T('Dans le fichier'))}</tr>` +
    lignesDiff.map(d => `<tr>${td(`<input type="checkbox" class="rx-d" data-i="${d.i}" data-k="${d.k}" title="${_T('Remplacer par la valeur du fichier')}">`)}${td(d.r.ligne)}${td(_e(d.r.bdc || d.r.bdc_excel), 'font-family:monospace')}${td(_e(d.r.distributeur))}${td('<b>' + _e(_libCol(d.k)) + '</b>')}${td(_e(_fmtVal(d.k, d.v.appli)), 'color:var(--text2)')}${td(_e(_fmtVal(d.k, d.v.excel)), 'color:#b45309;font-weight:600')}</tr>`).join('') + '</table>' : '';
  const tAbs = R.absentes.length ? `<table style="width:100%;border-collapse:collapse;font-size:14.5px"><tr>${th('')}${th(_T('Ligne'))}${th('BDC')}${th(_T('Distributeur'))}${th(_T('Date'))}${th(_T('Modèle / Accessoire'))}</tr>` +
    R.absentes.map((a, i) => `<tr>${td(`<input type="checkbox" class="rx-a" data-i="${i}" ${a.fiche ? '' : 'disabled title="' + _T('Fiche distributeur non reconnue : à créer depuis la vue tableur') + '"'}>`)}${td(a.ligne)}${td(_e(a.excel.bdc), 'font-family:monospace')}${td(_e(a.excel.distributeur_nom) + (a.fiche ? '' : ` <span style="color:var(--danger);font-size:11.5px">(${_T('fiche inconnue')})</span>`))}${td(_e(dateFr(a.excel.date_commande)))}${td(_e([a.excel.modele, a.excel.accessoire].filter(Boolean).join(' · ')))}</tr>`).join('') + '</table>' : '';
  const tSeules = R.seules_appli.length ? `<table style="width:100%;border-collapse:collapse;font-size:14.5px"><tr>${th('BDC')}${th(_T('Distributeur'))}${th(_T('Date'))}</tr>` +
    R.seules_appli.map(s => `<tr>${td(_e(s.bdc || '—'), 'font-family:monospace')}${td(_e(s.distributeur))}${td(_e(dateFr(s.date_commande)))}</tr>`).join('') + '</table>' : '';
  z.innerHTML = `<div style="display:flex;gap:6px;flex-wrap:wrap">
      ${pastille(R.lignes_excel, _T('lignes dans le fichier'), '#475569')}${pastille(R.rapprochees, _T('retrouvées dans l’appli'), '#16a34a')}
      ${pastille(R.identiques, _T('identiques'), '#16a34a')}${pastille(R.completer.length, _T('à compléter'), '#2563eb')}
      ${pastille(nDiff, _T('différences'), '#b45309')}${pastille(R.absentes.length, _T('absentes de l’appli'), '#dc2626')}</div>
    ${bloc('rx-c', _T('À compléter dans l’appli'), _T('Cases vides dans l’appli mais remplies dans le fichier : les valeurs du fichier seront recopiées. Rien n’est écrasé.'), R.completer.length, tCompl, true)}
    ${bloc('rx-d', _T('Différences'), _T('L’appli et le fichier ne disent pas la même chose. Cochez seulement ce que le fichier a de plus juste : la valeur de l’appli sera remplacée.'), lignesDiff.length, tDiff, false)}
    ${bloc('rx-a', _T('Absentes de l’appli'), _T('Lignes du fichier sans commande correspondante (n° de BDC introuvable). Cochées, elles sont créées dans l’appli avec les informations du fichier.'), R.absentes.length, tAbs, false)}
    ${bloc('rx-s', _T('Seulement dans l’appli'), _T('Commandes de l’appli absentes du fichier (souvent un 2e n° de BDC regroupé sur une seule ligne dans Excel). Pour information.'), R.seules_appli.length, tSeules, false)}
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;align-items:center">
      <span id="rx-prog" style="font-size:12.5px;color:var(--text3);margin-right:auto"></span>
      <button class="btn" onclick="closeModal()">${_T('Fermer')}</button>
      <button class="btn primary" id="rx-go" onclick="ctRxAppliquer(this)"><i class="ti ti-check"></i>${_T('Appliquer la sélection')}</button></div>`;
}
function _rxCorps(champs){
  const corps = {};
  for (const [k, v] of Object.entries(champs)) {
    const c = COLS.find(x => x.k === k);
    try { corps[k] = c ? convertir(c, c.type === 'date' ? dateFr(v) : v) : v; } catch (_) { corps[k] = v; }
  }
  return corps;
}
async function ctRxAppliquer(btn){
  const R = _RX; if (!R) return;
  const parId = {};
  document.querySelectorAll('.rx-c:checked').forEach(cb => { const r = R.completer[+cb.dataset.i]; Object.assign(parId[r.id] = parId[r.id] || {}, r.champs); });
  document.querySelectorAll('.rx-d:checked').forEach(cb => { const r = R.differents[+cb.dataset.i], k = cb.dataset.k; (parId[r.id] = parId[r.id] || {})[k] = r.champs[k].excel; });
  const aCreer = [...document.querySelectorAll('.rx-a:checked')].map(cb => R.absentes[+cb.dataset.i]);
  const nMaj = Object.keys(parId).length;
  if (!nMaj && !aCreer.length) { toast(_T('Rien de coché'), 'ti-info-circle'); return; }
  if (!confirm(_T('Mettre à jour ') + nMaj + _T(' commande(s) et en créer ') + aCreer.length + ' ?')) return;
  btn.disabled = true; const prog = $('rx-prog'); let ok = 0, ko = 0, cree = 0; const erreurs = [];
  const ids = Object.keys(parId);
  for (let i = 0; i < ids.length; i++) {
    if (prog) prog.textContent = _T('Mise à jour ') + (i + 1) + ' / ' + ids.length + '…';
    try { await API.updateCommande(ids[i], _rxCorps(parId[ids[i]])); CT.miens[ids[i]] = Date.now(); ok++; }
    catch (e) { ko++; erreurs.push('#' + ids[i] + ' : ' + e.message); }
  }
  for (let i = 0; i < aCreer.length; i++) {
    const a = aCreer[i]; if (prog) prog.textContent = _T('Création ') + (i + 1) + ' / ' + aCreer.length + '…';
    const x = a.excel, champs = {};
    ['groupe', 'modele', 'accessoire', 'bdc', 'date_commande', 'vf_order_id', 'client_final', 'num_suivi', 'date_livraison', 'num_serie', 'num_facture', 'invoice_se', 'informations'].forEach(k => { if (x[k]) champs[k] = x[k]; });
    const body = { ..._rxCorps(champs), distributeur_nom: a.fiche.nom, client_id: a.fiche.id, annee_onglet: CT.annee };
    if (!body.date_commande) body.date_commande = `${CT.annee}-01-01`;
    try {
      const c = await API.createCommande(body); const id = c.id || (c.commande && c.commande.id);
      if (id && x.docs_fre) await API.updateCommande(id, { docs_fre: x.docs_fre });
      CT.miens[id] = Date.now(); cree++;
    } catch (e) { ko++; erreurs.push(_T('Ligne ') + a.ligne + ' : ' + e.message); }
  }
  closeModal();
  toast(ok + _T(' commande(s) mise(s) à jour') + (cree ? ', ' + cree + _T(' créée(s)') : '') + (ko ? ' — ' + ko + _T(' erreur(s)') : ''), ko ? 'ti-alert-triangle' : 'ti-check', ko ? 'var(--warning)' : 'var(--success)');
  if (erreurs.length) console.warn('Rapprochement Excel :', erreurs);
  render();
}

Object.assign(window, { ctDpRecherche, ctDpTous, ctDevisPennylane, ctDpListe, ctDpSync, ctDpImporter, ctArticlesEditer, ctArtAjout, ctArtSauver, ctRapprocherExcel, ctRxAnalyser, ctRxAppliquer, ctSupprimer, ctDocs, ctDocsListe, ctDocsEnvoyer, ctDocsStatut, ctDocsGerer, ctDocsSauver, renderCommandesTableur, ctAnnee, ctRecherche, ctFiltre, ctTrier, ctNouvelleLigne, ctFiche, ctRedim, ctLegende });
})();
