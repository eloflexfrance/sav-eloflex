// public/js/tarif.js
// ─────────────────────────────────────────────────────────────────────────────
// Vue « Tarif distributeurs » de l'appli (et de l'espace distributeur) + export du tarif
// en fichier HTML autonome (avec ou sans les éclatés). L'affichage est fait par TarifUI (tarif-ui.js).
// ─────────────────────────────────────────────────────────────────────────────
(function(){
'use strict';
const TF = window._TARIF = window._TARIF || { data: null };
const $ = id => document.getElementById(id);
const e_ = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const _toast = (m, ic, c) => (typeof toast === 'function') ? toast(m, ic, c) : alert(m);
const estDistrib = () => typeof window.estDistributeur === 'function' && window.estDistributeur();

function boutonDevis(){
  if (typeof window.eclPeutCommander !== 'function' || !window.eclPeutCommander()) return '';
  const n = typeof window.eclPanierNb === 'function' ? window.eclPanierNb() : 0;
  return `<button class="btn" onclick="ouvrirPanier()" title="Demande de devis (pièces, accessoires, fauteuils)"><i class="ti ti-file-invoice"></i> Demande de devis <span id="tf-pan-n" style="background:var(--accent,#2e7cf6);color:#fff;border-radius:10px;padding:0 7px;font-size:12px;${n ? '' : 'display:none'}">${n}</span></button>`;
}
function majBadge(){ const b = $('tf-pan-n'); if (!b || typeof window.eclPanierNb !== 'function') return; const n = window.eclPanierNb(); b.textContent = n; b.style.display = n ? '' : 'none'; }

async function renderTarif(ttl, c, a){
  TF.args = [ttl, c, a];
  ttl.textContent = 'Tarif distributeurs';
  a.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">${boutonDevis()}
    ${estDistrib() ? '' : `<button class="btn" onclick="tarifVerifier()" title="Contrôler qu’un fichier HTML reçu n’a pas été modifié"><i class="ti ti-fingerprint"></i> Vérifier un fichier</button><button class="btn" onclick="tarifExporter()" title="Fichier HTML autonome à envoyer ou à mettre en ligne"><i class="ti ti-file-export"></i> Exporter en HTML</button>`}
    ${!estDistrib() && typeof isAdmin === 'function' && isAdmin() ? `<button class="btn" onclick="tarifEcartsCatalogue()" title="Comparer les prix du tarif avec les articles du catalogue et les mettre à jour"><i class="ti ti-arrows-diff"></i> Comparer au catalogue</button>` : ''}</div>`;
  if (!TF.data) {
    c.innerHTML = '<div style="padding:20px;color:var(--text2)">Chargement du tarif…</div>';
    try { TF.data = await API.get('/tarif'); } catch (e) { c.innerHTML = `<div style="padding:20px;color:var(--danger)">${e_(e.message)}</div>`; return; }
  }
  ttl.textContent = `Tarif distributeurs — ${TF.data.edition || ''}`;
  const zone = document.createElement('div'); c.innerHTML = ''; c.appendChild(zone);
  if (TF.etat) zone._tf = TF.etat;
  window.TarifUI.render(zone, TF.data, {
    peutCommander: () => typeof window.eclPeutCommander === 'function' && window.eclPeutCommander(),
    ajouter: l => { if (typeof window.eclPanierAjouter === 'function') { window.eclPanierAjouter({ ...l, qte: 1, tva: 5.5 }); majBadge(); } },
    ouvrirEclate: (locs, titre, code) => ouvrirEclate(locs, titre, code),
    // Modification des prix : équipe ayant le droit d'écriture sur le catalogue (jamais l'espace distributeur)
    sauverPrix: !estDistrib() && typeof canWrite === 'function' && (canWrite('catalogue') || canWrite('eclates'))
      ? p => API.put('/tarif/prix', p) : null,
    vignette: loc => vignetteEclate(loc),
    choisirImage: !estDistrib() && typeof canWrite === 'function' && (canWrite('catalogue') || canWrite('eclates')) ? (ref, opt) => choisirImage(ref, opt) : null,
    message: (m, err) => _toast(m, err ? 'ti-alert-circle' : 'ti-check', err ? 'var(--danger)' : undefined),
    ajouterArticle: !estDistrib() && typeof canWrite === 'function' && (canWrite('catalogue') || canWrite('eclates')) ? (type, ctx) => tarifFormArticle(type, ctx) : null,
    renommer: !estDistrib() && typeof canWrite === 'function' && (canWrite('catalogue') || canWrite('eclates')) ? (type, nom, info, cats) => tarifRenommer(type, nom, info, cats) : null,
    ordonner: !estDistrib() && typeof canWrite === 'function' && (canWrite('catalogue') || canWrite('eclates')) ? body => API.post('/tarif/ordre', body).catch(e => { _toast(e.message, 'ti-alert-circle', 'var(--danger)'); tarifRecharger(); }) : null,
    editerConditions: !estDistrib() && typeof canWrite === 'function' && (canWrite('catalogue') || canWrite('eclates')) ? D => tarifConditions(D) : null,
    supprimerArticle: !estDistrib() && typeof canWrite === 'function' && (canWrite('catalogue') || canWrite('eclates')) ? (type, ref, des) => tarifSupprimerArticle(type, ref, des) : null,
    apresRendu: () => { TF.etat = zone._tf; },
  });
}
window.renderTarif = renderTarif;

// ── Ajout / retrait d'articles (accessoires, pièces détachées) dans le tarif ──
async function tarifRecharger(){ try { TF.data = await API.get('/tarif'); } catch (_) {} if (TF.args) renderTarif(...TF.args); }
function tarifFormArticle(type, ctx){
  ctx = ctx || {};
  const ch = (id, lab, ph, extra) => `<div class="form-group"><label class="form-label">${lab}</label><input class="form-input" id="${id}" placeholder="${e_(ph || '')}" ${extra || ''}></div>`;
  const corps = type === 'piece' ? `
      <div class="form-group"><label class="form-label">Catégorie *</label><input class="form-input" id="ta-a-cat" list="ta-a-cats" placeholder="ex. Batteries">
        <datalist id="ta-a-cats">${(ctx.categories || []).map(c => `<option value="${e_(c)}">`).join('')}</datalist></div>
      ${ch('ta-a-des', 'Désignation *', 'ex. Batterie modèle L2')}
      <div class="grid-2">${ch('ta-a-ref', 'Référence *', '73500060…')}<div></div>${ch('ta-a-ht', 'Tarif distributeur HT (€)', '', 'inputmode="decimal"')}${ch('ta-a-ttc', 'Prix public TTC (€)', '', 'inputmode="decimal"')}</div>`
    : `
      <div class="form-group"><label class="form-label">Rechercher dans le catalogue</label><input class="form-input" id="ta-a-rech" placeholder="Référence ou désignation (ex. adaptateur H, 7350006081088)" autofocus></div>
      <div class="form-group"><label class="form-label">Accessoire *</label><input class="form-input" id="ta-a-nom" list="ta-a-noms" value="${e_(ctx.nom || '')}" ${ctx.nom ? 'readonly style="background:var(--bg)" title="Variante ajoutée à cet accessoire"' : ''} placeholder="Nouvel accessoire, ou nom d’un accessoire existant pour lui ajouter une variante">
        <datalist id="ta-a-noms">${(ctx.noms || []).map(c => `<option value="${e_(c)}">`).join('')}</datalist></div>
      <div id="ta-a-neuf" style="${ctx.nom ? 'display:none' : ''}">
        <div class="form-group"><label class="form-label">Description (une ligne par point)</label><textarea class="form-input" id="ta-a-desc" rows="3"></textarea></div>
        <div class="form-group"><label class="form-label">Rubrique</label><select class="form-input" id="ta-a-grp"><option>Accessoires</option><option>Gamme Ease</option></select></div>
      </div>
      <div class="grid-2">${ch('ta-a-mod', 'Pour modèles', 'ex. L/F/D2/P')}${ch('ta-a-ref', 'Référence *', '73500060…')}
        ${ch('ta-a-ht', 'Tarif distributeur HT (€)', '', 'inputmode="decimal"')}${ch('ta-a-ttc', 'Prix public TTC (€)', '', 'inputmode="decimal"')}
        ${ch('ta-a-lppr', 'Code LPPR (facultatif)', '')}${ch('ta-a-un', 'Unité (facultatif)', 'ex. l’unité, la paire')}</div>`;
  showModal(`<div class="modal-header"><i class="ti ti-plus" style="color:var(--accent)"></i><h2>${type === 'piece' ? 'Ajouter une pièce détachée' : ctx.nom ? 'Ajouter une variante — ' + e_(ctx.nom) : 'Ajouter un accessoire'}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">${corps}<div style="font-size:12.5px;color:var(--text3)">L’article est ajouté au tarif en ligne (appli et espace distributeurs) et aux prochains exports HTML. La photo s’ajoute ensuite avec le bouton « Photo ».</div><div id="ta-a-msg" style="min-height:16px;font-size:13px;margin-top:6px"></div></div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">Annuler</button><button class="btn primary" id="ta-a-go"><i class="ti ti-check"></i> Ajouter</button></div>`);
  // Recherche dans le catalogue pendant la saisie du nom / de la désignation ou de la référence
  const champsRech = type === 'piece' ? ['ta-a-des', 'ta-a-ref'] : ['ta-a-rech', 'ta-a-ref'];
  let minut = null, dern = '';
  const fmt = v => v == null ? '—' : (+v).toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' €';
  champsRech.forEach(id => {
    const inp = $(id); if (!inp) return;
    const boite = document.createElement('div'); boite.className = 'ta-sugg'; boite.style.cssText = 'display:none;border:1px solid var(--border);border-radius:10px;margin:-6px 0 10px;max-height:240px;overflow:auto;background:var(--card,#fff);box-shadow:0 6px 18px rgba(0,0,0,.08)';
    inp.closest('.form-group').after(boite);
    inp.addEventListener('input', () => {
      clearTimeout(minut);
      const q = inp.value.trim();
      document.querySelectorAll('.ta-sugg').forEach(b => { if (b !== boite) b.style.display = 'none'; });
      if (q.length < 2 || (id === 'ta-a-nom' && (ctx.noms || []).includes(q))) { boite.style.display = 'none'; return; }
      minut = setTimeout(async () => {
        dern = q; let l = [];
        try { l = await API.get('/tarif/recherche-catalogue?q=' + encodeURIComponent(q)); } catch (_) {}
        if (dern !== q) return;
        boite.innerHTML = l.length ? `<div style="font-size:11.5px;color:var(--text3);padding:6px 10px">Articles du catalogue — cliquez pour reprendre la référence, la désignation et les prix</div>` + l.map((x, i) => `<div class="ta-sg" data-i="${i}" style="display:flex;gap:10px;align-items:center;padding:7px 10px;border-top:1px solid var(--border);cursor:${x.au_tarif ? 'not-allowed' : 'pointer'};${x.au_tarif ? 'opacity:.55' : ''}">
            <span style="font-family:monospace;font-size:12px;min-width:120px">${e_(x.ref)}</span><span style="flex:1;font-size:13px">${e_(x.designation || '')}${x.has_image ? ' <i class="ti ti-photo" title="Photo au catalogue" style="color:var(--text3)"></i>' : ''}</span>
            <span style="font-size:12px;white-space:nowrap">${fmt(x.pxht)} HT · ${fmt(x.prix_public_ttc)} TTC</span>${x.au_tarif ? '<span style="font-size:11px;color:var(--warning,#b54708);white-space:nowrap">déjà au tarif</span>' : ''}</div>`).join('')
          : `<div style="font-size:12.5px;color:var(--text3);padding:8px 10px">Aucun article du catalogue ne correspond : saisissez l’article manuellement.</div>`;
        boite.style.display = '';
        boite.querySelectorAll('.ta-sg').forEach(el => el.onclick = () => {
          const x = l[+el.dataset.i]; if (!x || x.au_tarif) return;
          const met = (i, v) => { const e = $(i); if (e && v != null && v !== '') e.value = String(v).replace('.', ','); };
          met('ta-a-ref', x.ref); met('ta-a-ht', x.pxht); met('ta-a-ttc', x.prix_public_ttc);
          if (type === 'piece') met('ta-a-des', x.designation);
          else {
            // Accessoire : le nom n'est rempli que pour un nouvel accessoire (jamais pour une variante d'un accessoire existant)
            const n = $('ta-a-nom'); if (n && !n.readOnly && !n.value.trim()) n.value = x.designation || '';
            const mo = $('ta-a-mod'), mm = /mod[eè]les?\s+([A-Z0-9][A-Z0-9\/+]*)/i.exec(x.designation || '');
            if (mo && !mo.value.trim() && mm) mo.value = mm[1].toUpperCase();
            const r = $('ta-a-rech'); if (r) r.value = ''; const z = $('ta-a-neuf'); if (z && n) z.style.display = (ctx.noms || []).includes(n.value.trim()) ? 'none' : ''; }
          boite.style.display = 'none';
        });
      }, 250);
    });
  });
  const nomI = $('ta-a-nom');
  if (nomI) nomI.oninput = () => { const z = $('ta-a-neuf'); if (z) z.style.display = (ctx.noms || []).includes(nomI.value.trim()) ? 'none' : ''; };
  $('ta-a-go').onclick = async () => {
    const v = id => (($(id) || {}).value || '').trim();
    const body = type === 'piece'
      ? { type, categorie: v('ta-a-cat'), designation: v('ta-a-des'), ref: v('ta-a-ref'), prix_ht: v('ta-a-ht'), prix_ttc: v('ta-a-ttc') }
      : { type, nom: v('ta-a-nom'), description: v('ta-a-desc'), groupe: v('ta-a-grp'), modeles: v('ta-a-mod'), ref: v('ta-a-ref'), prix_ht: v('ta-a-ht'), prix_public: v('ta-a-ttc'), lppr: v('ta-a-lppr'), unite: v('ta-a-un') };
    const b = $('ta-a-go'); b.disabled = true;
    try { await API.post('/tarif/article', body); closeModal(); _toast(`${body.ref} ajouté au tarif`, 'ti-check'); tarifRecharger(); }
    catch (e) { $('ta-a-msg').innerHTML = `<span style="color:var(--danger)">${e_(e.message)}</span>`; b.disabled = false; }
  };
}
function tarifRenommer(type, nom, info, cats){
  info = info || {};
  const acc = type !== 'categorie';
  showModal(`<div class="modal-header"><i class="ti ti-pencil" style="color:var(--accent)"></i><h2>${acc ? 'Modifier l’accessoire' : 'Renommer la catégorie'}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-group"><label class="form-label">${acc ? 'Nom de l’accessoire' : 'Nom de la catégorie'}</label><input class="form-input" id="ta-r-nom" value="${e_(nom)}" ${acc ? '' : 'list="ta-r-cats"'}>
        ${acc ? '' : `<datalist id="ta-r-cats">${(cats || []).filter(c => c !== nom).map(c => `<option value="${e_(c)}">`).join('')}</datalist>`}</div>
      ${acc ? `<div class="form-group"><label class="form-label">Description (une ligne par point)</label><textarea class="form-input" id="ta-r-desc" rows="4">${e_((info.description || []).join('\n'))}</textarea></div>
        <div class="form-group"><label class="form-label">Rubrique</label><select class="form-input" id="ta-r-grp"><option ${info.groupe !== 'Gamme Ease' ? 'selected' : ''}>Accessoires</option><option ${info.groupe === 'Gamme Ease' ? 'selected' : ''}>Gamme Ease</option></select></div>`
        : `<div style="font-size:12.5px;color:var(--text3)">Toutes les pièces de « ${e_(nom)} » passent dans la catégorie indiquée. Si elle existe déjà, les deux catégories sont fusionnées.</div>`}
      <div id="ta-r-msg" style="min-height:16px;font-size:13px;margin-top:6px"></div></div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">Annuler</button><button class="btn primary" id="ta-r-go"><i class="ti ti-check"></i> Enregistrer</button></div>`);
  $('ta-r-go').onclick = async () => {
    const nouveau = ($('ta-r-nom').value || '').trim();
    const body = { type: acc ? 'accessoire' : 'categorie', ancien: nom, nouveau };
    if (acc) { body.description = ($('ta-r-desc').value || '').split('\n'); body.groupe = $('ta-r-grp').value; }
    const b = $('ta-r-go'); b.disabled = true;
    try { await API.post('/tarif/renommer', body); closeModal(); _toast('Modifications enregistrées', 'ti-check'); tarifRecharger(); }
    catch (e) { $('ta-r-msg').innerHTML = `<span style="color:var(--danger)">${e_(e.message)}</span>`; b.disabled = false; }
  };
}
// Conditions : CGV saisies en texte simple — « ## Titre » pour une section, « - » pour une puce, sinon un paragraphe
function cgvVersTexte(secs){
  return (secs || []).map(sec => ['## ' + (sec.titre || '')].concat((sec.p || []).map(x => typeof x === 'string' ? x : (x.liste || []).map(li => '- ' + li).join('\n'))).join('\n\n')).join('\n\n');
}
function texteVersCgv(txt){
  const secs = []; let cur = null, liste = null;
  String(txt || '').replace(/\r/g, '').split('\n').forEach(l => {
    const t = l.trim();
    if (/^##\s*/.test(t)) { cur = { titre: t.replace(/^##\s*/, ''), p: [] }; secs.push(cur); liste = null; return; }
    if (!t) { liste = null; return; }
    if (!cur) { cur = { titre: '', p: [] }; secs.push(cur); }
    if (/^[-•]\s*/.test(t)) { if (!liste) { liste = { liste: [] }; cur.p.push(liste); } liste.liste.push(t.replace(/^[-•]\s*/, '')); return; }
    liste = null;
    cur.p.push(t);
  });
  return secs;
}
function tarifConditions(D){
  const ta = (id, lab, val, rows, aide) => `<div class="form-group"><label class="form-label">${lab}</label>${aide ? `<div style="font-size:12px;color:var(--text3);margin-bottom:4px">${aide}</div>` : ''}<textarea class="form-input" id="${id}" rows="${rows}">${e_(val || '')}</textarea></div>`;
  const ip = (id, lab, val) => `<div class="form-group"><label class="form-label">${lab}</label><input class="form-input" id="${id}" value="${e_(val || '')}"></div>`;
  showModal(`<div class="modal-header"><i class="ti ti-file-text" style="color:var(--accent)"></i><h2>Modifier les conditions</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div style="font-weight:700;margin-bottom:6px">Informations</div>
      ${ta('tc-ment', 'Mentions (TVA, port, délais)', D.mentions, 3)}${ta('tc-val', 'Validité', D.validite, 2)}
      <div style="font-weight:700;margin:14px 0 6px">Offre de prêt / d’essai</div>
      ${ip('tc-et', 'Titre', D.essai_titre)}${ip('tc-en', 'Note', D.essai_note)}${ta('tc-e', 'Conditions (une ligne par point)', (D.essai || []).join('\n'), 8)}
      <div style="font-weight:700;margin:14px 0 6px">Conditions générales</div>
      ${ip('tc-ct', 'Titre du bloc', D.cgv_titre || 'Conditions et garanties 2026')}
      ${ta('tc-cgv', 'Texte des conditions', cgvVersTexte(D.cgv_sections), 16, '« ## » en début de ligne = titre de section (affiché en gras) ; « - » = puce ; une ligne vide sépare les paragraphes.')}
      ${ta('tc-pied', 'Pied de page (une ligne par ligne)', (D.cgv_pied || []).join('\n'), 2)}${ip('tc-contact', 'Contact (bas de page)', D.contact)}
      <div id="tc-msg" style="min-height:16px;font-size:13px"></div></div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">Annuler</button><button class="btn primary" id="tc-go"><i class="ti ti-check"></i> Enregistrer</button></div>`);
  const m = document.querySelector('#modal-area .modal'); if (m) m.style.maxWidth = '860px';
  $('tc-go').onclick = async () => {
    const v = id => ($(id) || {}).value || '';
    const body = { mentions: v('tc-ment'), validite: v('tc-val'), essai_titre: v('tc-et'), essai_note: v('tc-en'), essai: v('tc-e').split('\n'),
      cgv_titre: v('tc-ct'), cgv_sections: texteVersCgv(v('tc-cgv')), cgv_pied: v('tc-pied').split('\n'), contact: v('tc-contact') };
    const b = $('tc-go'); b.disabled = true;
    try { await API.post('/tarif/conditions', body); closeModal(); _toast('Conditions enregistrées', 'ti-check'); tarifRecharger(); }
    catch (e) { $('tc-msg').innerHTML = `<span style="color:var(--danger)">${e_(e.message)}</span>`; b.disabled = false; }
  };
}
async function tarifSupprimerArticle(type, ref, des){
  if (!confirm(`Retirer « ${des} » (${ref}) du tarif ?\nL’article du catalogue n’est pas supprimé.`)) return;
  try { await API.post('/tarif/article/supprimer', { type, ref }); _toast(`${ref} retiré du tarif`, 'ti-check'); tarifRecharger(); }
  catch (e) { _toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}

// ── Comparaison tarif ↔ catalogue (administrateur) : choisir les références à mettre à jour ──
const eurx = v => v == null ? '—' : (+v).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
async function tarifEcartsCatalogue(){
  showModal(`<div class="modal-header"><i class="ti ti-arrows-diff" style="color:var(--accent)"></i><h2>Tarif ↔ catalogue</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" id="tf-ec-b"><div style="color:var(--text2)">Comparaison en cours…</div></div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">Fermer</button><button class="btn primary" id="tf-ec-go" onclick="tarifAppliquerCatalogue()" disabled><i class="ti ti-check"></i> Appliquer au catalogue</button></div>`);
  const m = document.querySelector('#modal-area .modal'); if (m) m.style.maxWidth = '1000px';
  let r; try { r = await API.get('/tarif/ecarts-catalogue'); } catch (e) { $('tf-ec-b').innerHTML = `<div style="color:var(--danger)">${e_(e.message)}</div>`; return; }
  TF.ecarts = r;
  const cel = (cat, tar, diff) => diff ? `<td style="text-align:right;white-space:nowrap"><s style="color:var(--text3)">${eurx(cat)}</s><br><b style="color:var(--accent)">${eurx(tar)}</b></td>` : `<td style="text-align:right;color:var(--text3)">${eurx(cat)}</td>`;
  $('tf-ec-b').innerHTML = `<p style="margin:0 0 10px;font-size:13.5px;color:var(--text2)">Tarif <b>${e_(r.edition || '')}</b> : <b>${r.ecarts.length}</b> article(s) du catalogue ont un prix différent. Cochez ceux à mettre à jour (prix distributeur HT et/ou prix public TTC). ${r.absents.length ? `${r.absents.length} référence(s) du tarif ne sont pas au catalogue (liste en bas).` : ''}</p>
    ${r.ecarts.length ? `<label style="display:flex;gap:6px;align-items:center;margin-bottom:6px;font-size:13px"><input type="checkbox" id="tf-ec-all" checked onchange="document.querySelectorAll('.tf-ec-c').forEach(x=>x.checked=this.checked);tarifEcartsNb()"> Tout cocher</label>
    <div style="max-height:52vh;overflow:auto;border:1px solid var(--border);border-radius:8px"><table class="table" style="width:100%;font-size:12.5px"><thead><tr><th></th><th>Référence</th><th>Tarif</th><th>Article du catalogue</th><th style="text-align:right">HT</th><th style="text-align:right">TTC</th></tr></thead><tbody>
    ${r.ecarts.map(x => `<tr><td><input type="checkbox" class="tf-ec-c" value="${e_(x.ref)}" checked onchange="tarifEcartsNb()"></td><td style="font-family:monospace;white-space:nowrap">${e_(x.ref)}</td><td>${e_(x.designation)}</td><td style="color:var(--text2)">${e_(x.cat_designation || '')}${x.articles > 1 ? ` <small>(${x.articles} articles)</small>` : ''}</td>${cel(x.cat_ht, x.ht, x.d_ht)}${cel(x.cat_ttc, x.ttc, x.d_ttc)}</tr>`).join('')}
    </tbody></table></div>` : '<div style="padding:10px;color:var(--success,#1a7f37)"><i class="ti ti-check"></i> Le catalogue est à jour avec le tarif.</div>'}
    ${r.absents.length ? `<details style="margin-top:10px;font-size:12.5px"><summary>Références du tarif absentes du catalogue (${r.absents.length})</summary><div style="margin-top:6px;columns:2">${r.absents.map(x => `<div><span style="font-family:monospace">${e_(x.ref)}</span> — ${e_(x.designation)}</div>`).join('')}</div></details>` : ''}`;
  tarifEcartsNb();
}
function tarifEcartsNb(){
  const n = document.querySelectorAll('.tf-ec-c:checked').length, b = $('tf-ec-go');
  if (b) { b.disabled = !n; b.innerHTML = `<i class="ti ti-check"></i> Appliquer au catalogue${n ? ' (' + n + ')' : ''}`; }
}
async function tarifAppliquerCatalogue(){
  const refs = [...document.querySelectorAll('.tf-ec-c:checked')].map(x => x.value);
  if (!refs.length) return;
  const b = $('tf-ec-go'); if (b) { b.disabled = true; b.textContent = 'Mise à jour…'; }
  try {
    const r = await API.post('/tarif/appliquer-catalogue', { refs });
    _toast(`Catalogue mis à jour : ${r.references} référence(s), ${r.articles} article(s)`, 'ti-check');
    tarifEcartsCatalogue();
  } catch (e) { _toast(e.message, 'ti-alert-circle', 'var(--danger)'); if (b) { b.disabled = false; tarifEcartsNb(); } }
}
window.tarifEcartsCatalogue = tarifEcartsCatalogue; window.tarifEcartsNb = tarifEcartsNb; window.tarifAppliquerCatalogue = tarifAppliquerCatalogue;

// ── Vignette d'une pièce tirée de l'éclaté (zone du repère, recadrée) ──
const ECL_C = TF.eclC = TF.eclC || {}, PAGE_C = TF.pageC = TF.pageC || {};
function expandPos(p){
  const out = [];
  String(p || '').split(/[,\s]+/).forEach(part => { if (!part) return; const m = part.match(/^(\d+)[-–](\d+)$/);
    if (m) { const a = +m[1], b = +m[2]; if (b > a && b - a < 60) for (let k = a; k <= b; k++) out.push(String(k)); }
    else { const n = part.replace(/[^0-9]/g, ''); if (n) out.push(n); } });
  return out;
}
async function imagePage(id, page, W, H){
  const k = id + ':' + page;
  if (!PAGE_C[k]) PAGE_C[k] = (async () => {
    let txt = await fetch(new URL(`api/eclates/${id}/pages/${page}`, location.origin)).then(r => r.text());
    txt = txt.replace(/<svg\b([^>]*)>/, (m, a) => '<svg' + a.replace(/\s(width|height)="[^"]*"/g, '') + ` width="${W}" height="${H}">`);
    const url = URL.createObjectURL(new Blob([txt], { type: 'image/svg+xml' }));
    const img = new Image(); img.src = url; await img.decode(); return img;
  })();
  return PAGE_C[k];
}
async function vignetteEclate(loc){
  if (!loc || !loc.modele_id) return null;
  const d = await (ECL_C[loc.modele_id] = ECL_C[loc.modele_id] || API.get(`/eclates/${loc.modele_id}`));
  const v = d.vues.find(x => x.id === loc.vue_id) || d.vues[0]; if (!v) return null;
  const nums = new Set(expandPos(loc.pos));
  const reps = (Array.isArray(v.reperes) ? v.reperes : []).filter(b => !b.deleted && nums.has(String(b.num)));
  if (!reps.length) return null;
  const pts = reps.map(b => b.px != null ? [b.px, b.py] : [b.cx, b.cy]);
  const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  const W = +d.largeur || 842, H = +d.hauteur || 596, side = Math.min(W, H) * 0.18;
  const img = await imagePage(d.id, v.page, W, H);
  const c = document.createElement('canvas'); c.width = c.height = 200;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 200, 200);
  g.drawImage(img, cx - side / 2, cy - side / 2, side, side, 0, 0, 200, 200);
  g.strokeStyle = 'rgba(232,121,43,.9)'; g.lineWidth = 3; g.beginPath(); g.arc(100, 100, 16, 0, Math.PI * 2); g.stroke();
  return c.toDataURL('image/jpeg', 0.8);
}
// ── Photo d'une pièce : choisie sur le poste, réduite, enregistrée sur l'article du catalogue ──
function choisirImage(ref, opt){
  opt = opt || {};
  return new Promise(ok => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0]; if (!f) return ok(null);
      try {
        const img = new Image(); img.src = URL.createObjectURL(f); await img.decode();
        const k = Math.min(1, (opt.cible === 'fauteuil' ? 1000 : 800) / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        const data = c.toDataURL('image/jpeg', 0.82);
        const r = await API.post('/tarif/image', { ref, data, ...opt });
        _toast(opt.cible === 'fauteuil' ? `${opt.titre || ''} : photo enregistrée${r.eclate ? ' (aussi sur l’éclaté)' : ' dans le tarif'}`
          : opt.cible === 'accessoire' ? `${opt.nom} : photo enregistrée dans le tarif`
          : `${ref} : photo enregistrée${r.catalogue ? ' sur l’article du catalogue' : ' dans le tarif (référence absente du catalogue)'}`, 'ti-check');
        ok(data);
      } catch (e) { _toast('Erreur : ' + e.message, 'ti-alert-circle', 'var(--danger)'); ok(null); }
    };
    inp.click();
  });
}
function ouvrirEclate(locs, titre, code){
  if (!locs || !locs.length || typeof window.eclOuvrir !== 'function') return;
  const pref = window.TarifUI.emplacementPrefere(locs, code);
  if (locs.length === 1) return window.eclOuvrir(pref.modele_id, pref.vue_id, pref.pos);
  const tri = [pref, ...locs.filter(l => l !== pref)];
  showModal(`<div class="modal-header"><i class="ti ti-schema" style="color:var(--accent)"></i><h2>${e_(titre)}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body"><p style="margin:0 0 10px;color:var(--text2);font-size:13.5px">Cette pièce figure sur plusieurs éclatés. Lequel ouvrir ?</p>
      <div style="display:flex;flex-direction:column;gap:6px">${tri.map((l, i) => `<button class="btn" style="justify-content:flex-start;text-align:left" onclick="closeModal();eclOuvrir(${+l.modele_id},${+l.vue_id || 'null'},'${e_(String(l.pos || '')).replace(/'/g, '')}')">
        <i class="ti ti-schema"></i><b>${e_(l.modele)}</b>${l.vue ? ` — ${e_(l.vue)}` : ''}${l.pos ? ` <span style="color:var(--text3)">(repère ${e_(l.pos)})</span>` : ''}</button>`).join('')}</div></div>`);
}

// ── Export HTML autonome ───────────────────────────────────────────
function tarifExporter(){
  showModal(`<div class="modal-header"><i class="ti ti-file-export" style="color:var(--accent)"></i><h2>Exporter le tarif en HTML</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="margin:0 0 10px;font-size:13.5px">Un seul fichier <b>.html</b>, consultable hors connexion dans n’importe quel navigateur : tarif complet, recherche, filtre par modèle, demande de devis par e-mail.</p>
      <label style="display:flex;gap:8px;align-items:flex-start;font-size:13.5px;margin:10px 0"><input type="checkbox" id="tf-x-ecl" checked> <span><b>Inclure les éclatés interactifs</b> des modèles du tarif (L, F, D2, P, R, X, H, C3, K) + H2 et L2<br><span style="color:var(--text3)">Fichier plus lourd (environ 8 à 12 Mo) ; sans les éclatés : moins de 1 Mo.</span></span></label>
      <div style="font-size:12.5px;color:var(--warning);background:var(--bg);border-radius:8px;padding:8px 10px"><i class="ti ti-alert-triangle"></i> Les prix distributeurs sont lisibles par toute personne qui reçoit le fichier : réservez-le à un envoi ciblé.</div>
      <div class="form-group" style="margin-top:10px"><label class="form-label">Destinataire (facultatif, pour votre suivi)</label><input class="form-input" id="tf-x-dest" placeholder="ex. Bastide Nantes"></div>
      <div style="font-size:12.5px;color:var(--text2);margin-top:6px"><i class="ti ti-fingerprint"></i> Chaque fichier reçoit une <b>empreinte</b> enregistrée dans l’appli : avec « Vérifier un fichier », vous saurez si un fichier reçu a été modifié.</div>
      <div id="tf-x-prog" style="font-size:13px;margin-top:10px;min-height:18px;color:var(--text2)"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">Annuler</button><button class="btn primary" id="tf-x-go" onclick="tarifExporterGo()"><i class="ti ti-download"></i> Générer le fichier</button></div>`);
}
async function sha256(txt){
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const codeEmpreinte = h => h.slice(0, 16).toUpperCase().match(/.{4}/g).join('-');
// Remet l'emplacement du code à vide : l'empreinte d'un fichier reçu se recalcule exactement comme à l'export
const gabaritDe = txt => txt.replace(/(<meta name="eloflex-empreinte" content=")[^"]*(")/, '$1__EMPREINTE__$2');
async function gzB64(txt){
  const cs = new Blob([txt]).stream().pipeThrough(new CompressionStream('gzip'));
  const buf = new Uint8Array(await new Response(cs).arrayBuffer());
  let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(s);
}
async function tarifExporterGo(){
  const prog = $('tf-x-prog'), btn = $('tf-x-go'), avecEcl = $('tf-x-ecl') && $('tf-x-ecl').checked;
  const P = t => { if (prog) prog.textContent = t; };
  if (btn) btn.disabled = true;
  try {
    P('Lecture du tarif…');
    const D = JSON.parse(JSON.stringify(TF.data || await API.get('/tarif')));
    const statique = f => fetch(new URL('js/' + f, location.origin)).then(r => r.text());   // fichiers statiques de l'appli
    const [ui, auto] = await Promise.all([statique('tarif-ui.js'), statique('tarif-autonome.js')]);
    const ecl = { modeles: {} };
    if (avecEcl) {
      const ids = [...new Set((D.modeles || []).map(m => m.eclate && m.eclate.id).filter(Boolean))];
      const prixTarif = {};
      (D.modeles || []).forEach(m => (m.configs || []).forEach(c => prixTarif[window.TarifUI.nRef(c.ref)] = c.prix_ht));
      (D.accessoires || []).forEach(a => (a.variantes || []).forEach(v => prixTarif[window.TarifUI.nRef(v.ref)] = v.prix_ht));
      (D.pieces || []).forEach(p => prixTarif[window.TarifUI.nRef(p.ref)] = p.prix_ht);
      let k = 0;
      for (const id of ids) {
        k++; const d = await API.get(`/eclates/${id}`);
        P(`Éclaté ${d.nom} (${k}/${ids.length})…`);
        const pages = {};
        for (const pg of d.pages) pages[pg] = await gzB64(await fetch(`/api/eclates/${id}/pages/${pg}`).then(r => r.text()));
        ecl.modeles[id] = { id, nom: d.nom, largeur: d.largeur, hauteur: d.hauteur, pages,
          vues: d.vues.map(v => ({ id: v.id, code: v.code, page: v.page, nom: v.nom_fr || v.assembly_designation || v.nom_en || ('Page ' + v.page), clip: v.clip, reperes: (Array.isArray(v.reperes) ? v.reperes : []).filter(b => !b.deleted).map(b => ({ num: b.num, cx: b.cx, cy: b.cy, r: b.r, w: b.w, h: b.h, px: b.px, py: b.py })) })),
          lignes: d.lignes.filter(l => !l.cable).map(l => { const r = window.TarifUI.nRef(l.ref);
            // Prix affiché sur l'éclaté : celui de l'appli (catalogue), comme dans l'interface ; à défaut celui du tarif
            const pu = l.cat_prix_distrib != null ? +l.cat_prix_distrib : (prixTarif[r] != null ? prixTarif[r] : null);
            return { v: l.vue_id, pos: l.pos, ref: l.ref || '', des: l.desc_fr || l.cat_designation || l.desc_fr_auto || l.desc_en || '', q: l.qty || '', pu, vc: l.vue_cible || null }; }) };
      }
      // Emplacements : seulement vers les éclatés inclus
      Object.keys(D.eclates || {}).forEach(r => { D.eclates[r] = D.eclates[r].filter(l => ecl.modeles[l.modele_id]); if (!D.eclates[r].length) delete D.eclates[r]; });
    } else { D.eclates = {}; (D.modeles || []).forEach(m => { m.eclate = null; }); }
    // Pièces : photo de l'article (intégrée) ou, à défaut, vignette tirée de l'éclaté
    const enDataUrl = async u => { const bl = await fetch(new URL(u, location.origin)).then(r => r.blob());
      const v = await new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => ok(null); fr.readAsDataURL(bl); });
      return /^data:image\//.test(v || '') ? v : null; };
    let kp = 0;
    for (const p of (D.pieces || [])) {
      kp++; if (kp % 10 === 0) P(`Images des pièces (${kp}/${D.pieces.length})…`);
      try {
        if (p.img && !p.photo) { p.photo = await enDataUrl(p.img); delete p.img; }
        if (!p.photo) { const locs = (TF.data.eclates || {})[window.TarifUI.nRef(p.ref)];
          if (locs && locs.length) p.vignette = await vignetteEclate(window.TarifUI.emplacementPrefere(locs, '')); }
      } catch (_) {}
    }
    // Photos servies par l'appli (modèles H2, L2…) : intégrées au fichier
    for (const m of (D.modeles || [])) {
      if (m.photo && /^\/api\//.test(m.photo)) {
        try { const bl = await fetch(new URL(m.photo, location.origin)).then(r => r.blob());
          m.photo = await new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => ok(null); fr.readAsDataURL(bl); }); } catch (_) { m.photo = null; }
        if (!/^data:image\//.test(m.photo || '')) m.photo = null;   // pas d'image (page d'erreur, etc.)
      }
    }
    P('Assemblage du fichier…');
    const json = s => JSON.stringify(s).replace(/</g, '\\u003c');
    const titre = `${D.titre || 'Tarif distributeurs'} — ${D.edition || ''}`;
    const exporteLe = new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const dest = (($('tf-x-dest') || {}).value || '').trim();
    const gabarit = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="eloflex-empreinte" content="__EMPREINTE__"><meta name="eloflex-export" content="${e_(exporteLe)}"><meta name="eloflex-app" content="${e_(location.origin)}">
<title>${e_(titre)} — Eloflex</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.19.0/dist/tabler-icons.min.css">
<style>
:root{--bg:#f4f6f8;--card:#fff;--border:#e2e8f0;--text2:#55606b;--text3:#8a949e;color-scheme:light}
*{box-sizing:border-box}body{margin:0;background:var(--bg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1d2530}
header{background:#1F5C8C;color:#fff;padding:16px 20px;display:flex;align-items:center;gap:14px;flex-wrap:wrap;position:sticky;top:0;z-index:5}
header h1{font-size:19px;margin:0;flex:1;min-width:220px}header small{display:block;font-weight:500;opacity:.85;font-size:12.5px;margin-top:2px}
header .hb{background:#fff;color:#1F5C8C;border:none;border-radius:9px;height:36px;padding:0 12px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:6px;font-size:13.5px}
main{max-width:1280px;margin:0 auto;padding:16px}
</style></head><body>
<header><h1>Eloflex — ${e_(titre)}<small>${e_(D.validite || '')}</small></h1><button class="hb" id="ta-devis"><i class="ti ti-file-invoice"></i> Demande de devis <span id="ta-n"></span></button></header>
<main id="ta-root"></main>
<script type="application/json" id="ta-data">${json(D)}</script>
<script type="application/json" id="ta-ecl">${json(ecl)}</script>
<script>${ui.replace(/<\/script/gi, '<\\/script')}</script>
<script>${auto.replace(/<\/script/gi, '<\\/script')}</script>
</body></html>`;
    // Empreinte SHA-256 du fichier (avec l'emplacement du code vide) : enregistrée avant le téléchargement
    P('Calcul de l’empreinte…');
    const emp = await sha256(gabarit);
    const code = codeEmpreinte(emp);
    await API.post('/tarif/exports', { empreinte: emp, code, edition: D.edition || '', avec_eclates: avecEcl, taille: gabarit.length, destinataire: dest });
    const html = gabarit.replace('__EMPREINTE__', code);
    const blob = new Blob([html], { type: 'text/html' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `Tarif_distributeurs_Eloflex_${String(D.edition || '').replace(/\s+/g, '_')}${avecEcl ? '_avec_eclates' : ''}.html`;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    P(`Fichier généré (${(blob.size / 1048576).toFixed(1)} Mo) — empreinte ${code}.`);
    _toast('Tarif exporté en HTML', 'ti-check');
  } catch (e) { P('Erreur : ' + e.message); }
  finally { if (btn) btn.disabled = false; }
}
window.tarifExporter = tarifExporter;

// ── Vérification d'un fichier HTML reçu ────────────────────────────
async function tarifVerifier(){
  let liste = []; try { liste = await API.get('/tarif/exports'); } catch (_) {}
  const dt = d => d ? new Date(d).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '';
  showModal(`<div class="modal-header"><i class="ti ti-fingerprint" style="color:var(--accent)"></i><h2>Vérifier un fichier de tarif</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="margin:0 0 10px;font-size:13.5px">Choisissez le fichier <b>.html</b> reçu (ou renvoyé) par un distributeur : l’appli recalcule son empreinte et la compare à celles des fichiers exportés.</p>
      <input type="file" accept=".html,.htm,text/html" class="form-input" onchange="tarifVerifierFichier(this.files[0])">
      <div id="tf-v-res" style="margin-top:12px"></div>
      <h4 style="margin:18px 0 6px;font-size:13.5px">Derniers fichiers exportés</h4>
      ${liste.length ? `<table class="t" style="font-size:12.5px;width:100%"><thead><tr><th>Empreinte</th><th>Date</th><th>Par</th><th>Destinataire</th><th>Éclatés</th></tr></thead><tbody>${liste.map(x => `<tr><td class="mono">${e_(x.code)}</td><td>${dt(x.created_at)}</td><td>${e_(x.cree_par || '')}</td><td>${e_(x.destinataire || '')}</td><td>${x.avec_eclates ? 'oui' : 'non'}</td></tr>`).join('')}</tbody></table>` : '<div style="font-size:12.5px;color:var(--text3)">Aucun export enregistré pour l’instant.</div>'}
    </div>`);
  const m = document.querySelector('#modal-area .modal'); if (m) m.style.maxWidth = '760px';
}
async function tarifVerifierFichier(f){
  const z = $('tf-v-res'); if (!f || !z) return;
  z.innerHTML = '<div style="color:var(--text2)">Vérification…</div>';
  try {
    const txt = await f.text();
    const mc = txt.match(/<meta name="eloflex-empreinte" content="([^"]*)"/);
    if (!mc) { z.innerHTML = `<div style="padding:10px 12px;border-radius:10px;background:#fdecec;color:#b42828"><b>Ce fichier ne porte pas d’empreinte Eloflex</b> : il n’a pas été exporté par l’appli (ou il a été exporté avant la mise en place des empreintes).</div>`; return; }
    const emp = await sha256(gabaritDe(txt));
    const r = await API.post('/tarif/verifier', { empreinte: emp, code: mc[1] });
    const x = r.export, info = x ? ` — exporté le ${new Date(x.created_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}${x.cree_par ? ' par ' + e_(x.cree_par) : ''}${x.destinataire ? ', destinataire : ' + e_(x.destinataire) : ''}` : '';
    z.innerHTML = r.statut === 'conforme'
      ? `<div style="padding:10px 12px;border-radius:10px;background:#e5f5ea;color:#1d7a3e"><b><i class="ti ti-circle-check"></i> Fichier conforme</b> : identique au fichier exporté (empreinte <span class="mono">${e_(mc[1])}</span>)${info}.</div>`
      : r.statut === 'modifie'
        ? `<div style="padding:10px 12px;border-radius:10px;background:#fdecec;color:#b42828"><b><i class="ti ti-alert-triangle"></i> Fichier MODIFIÉ</b> : il annonce l’empreinte <span class="mono">${e_(mc[1])}</span>, mais son contenu ne correspond plus au fichier d’origine${info}. Ne tenez pas compte des prix qu’il affiche.</div>`
        : `<div style="padding:10px 12px;border-radius:10px;background:#fdecec;color:#b42828"><b><i class="ti ti-alert-triangle"></i> Fichier inconnu ou modifié</b> : son empreinte (<span class="mono">${e_(mc[1])}</span>) ne correspond à aucun fichier exporté par l’appli.</div>`;
  } catch (e) { z.innerHTML = `<div style="color:var(--danger)">${e_(e.message)}</div>`; }
}
window.tarifVerifier = tarifVerifier;
window.tarifVerifierFichier = tarifVerifierFichier;
window.tarifExporterGo = tarifExporterGo;
})();
