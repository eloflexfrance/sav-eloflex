// server/liens-fauteuil.js
// ─────────────────────────────────────────────────────────────────────────────
// Liens croisés d'un fauteuil prêté / en démo : une saisie suffit, les autres fiches suivent.
//
//   Prêt (prets) ──commande_id──► Commande démo (commandes)
//     ▲ pret_id                      ▲ commande_id
//   Transfert de retour (transferts_fauteuils) ◄─transfert_id─ Retour démo (retours_demo)
//
//  • N° de série : modifié sur le prêt, la commande ou le retour démo → recopié sur les autres.
//  • Suivi aller : transporteur / n° de suivi / date de livraison du prêt ⇄ de la commande.
//  • Suivi retour : le transfert de retour remplit « N° retour / transporteur retour / date retour »
//    de la commande ; à l'arrivée chez Eloflex, la démo est marquée « revenue » (parc démo) ;
//    arrivée chez un autre distributeur → « Localisation actuelle » de la démo.
//  • Fin de démo : commande « retour » ⇄ prêt « Retourné » ; commande « facturé » ⇄ prêt « Racheté ».
//  • Retour démo : rattaché automatiquement au prêt / à la commande / au transfert (ou retrouvés par n° de série) ;
//    sa création = fauteuil revenu → prêt « Retourné », démo « revenue » à la date de réception.
// Toutes les mises à jour sont faites ici en SQL direct (aucun appel en cascade, pas de boucle).
// ─────────────────────────────────────────────────────────────────────────────
const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const iso = d => d ? (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) : null;
const vide = v => v == null || String(v).trim() === '';
const diff = (a, b) => String(a == null ? '' : a).trim() !== String(b == null ? '' : b).trim();
const ACTIFS_FIN = ['cloture', 'rachete'];

let _ok = false;
async function assurer(db) {
  if (_ok) return;
  await db.run('ALTER TABLE transferts_fauteuils ADD COLUMN IF NOT EXISTS commande_id INTEGER');
  await db.run('ALTER TABLE transferts_fauteuils ADD COLUMN IF NOT EXISTS pret_id INTEGER');
  try { await db.run('ALTER TABLE retours_demo ADD COLUMN IF NOT EXISTS transfert_id INTEGER'); } catch (_) {}
  for (const c of ['transporteur TEXT', 'num_suivi TEXT', 'date_livraison_estimee DATE', 'date_livraison_effective DATE'])
    await db.run(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS ${c}`);
  _ok = true;
}

function articlesDe(p) {
  let a = p && p.articles; if (typeof a === 'string') { try { a = JSON.parse(a); } catch (_) { a = null; } }
  return Array.isArray(a) ? a : [];
}
function serieDuPret(p) {
  if (!p) return '';
  const a = articlesDe(p).find(x => x && !vide(x.num_serie));
  return String((a && a.num_serie) || p.num_serie || '').trim();
}

// Retrouve le groupe complet { P, C, T, R } à partir de n'importe lequel de ses éléments
async function groupe(db, { pret, commande, transfert, retour }) {
  await assurer(db);
  let P = null, C = null, T = null, R = null;
  if (retour) R = await db.get('SELECT * FROM retours_demo WHERE id=$1', [retour]);
  if (transfert) T = await db.get('SELECT * FROM transferts_fauteuils WHERE id=$1', [transfert]);
  let pid = pret || (R && R.pret_id) || (T && T.pret_id) || null;
  let cid = commande || (R && R.commande_id) || (T && T.commande_id) || null;
  if (pid) P = await db.get('SELECT * FROM prets WHERE id=$1', [pid]);
  if (!P && cid) P = await db.get('SELECT * FROM prets WHERE commande_id=$1 ORDER BY id DESC LIMIT 1', [cid]);
  if (!cid && P && P.commande_id) cid = P.commande_id;
  if (cid) C = await db.get('SELECT * FROM commandes WHERE id=$1', [cid]);
  if (!T && (P || C)) T = await db.get(`SELECT * FROM transferts_fauteuils WHERE COALESCE(statut,'') <> 'Annulé'
      AND ((pret_id IS NOT NULL AND pret_id=$1) OR (commande_id IS NOT NULL AND commande_id=$2)) ORDER BY id DESC LIMIT 1`,
    [P ? P.id : null, C ? C.id : null]);
  if (!R && (P || C || T)) {
    try {
      R = await db.get(`SELECT * FROM retours_demo WHERE (pret_id IS NOT NULL AND pret_id=$1) OR (commande_id IS NOT NULL AND commande_id=$2)
          OR (transfert_id IS NOT NULL AND transfert_id=$3) ORDER BY id DESC LIMIT 1`, [P ? P.id : null, C ? C.id : null, T ? T.id : null]);
    } catch (_) { R = null; }
  }
  return { P, C, T, R };
}

// ── N° de série : recopié partout sauf sur la fiche d'où vient la modification ──
async function propagerSerie(db, g, serie, ancienne, source) {
  serie = String(serie || '').trim();
  if (!serie) return;
  const { P, C, R } = g;
  if (P && source !== 'pret' && norm(serieDuPret(P)) !== norm(serie)) {
    const arts = articlesDe(P);
    let changeArts = false;
    if (arts.length) {
      const i = arts.findIndex(a => a && !vide(ancienne) && norm(a.num_serie) === norm(ancienne));
      const j = i >= 0 ? i : (arts.length === 1 ? 0 : arts.findIndex(a => a && vide(a.num_serie)));
      if (j >= 0) { arts[j] = { ...arts[j], num_serie: serie }; changeArts = true; }
    }
    await db.run(`UPDATE prets SET num_serie=$1${changeArts ? ', articles=$3' : ''}, updated_at=NOW() WHERE id=$2`,
      changeArts ? [serie, P.id, JSON.stringify(arts)] : [serie, P.id]);
  }
  if (C && source !== 'commande' && norm(C.num_serie) !== norm(serie))
    await db.run('UPDATE commandes SET num_serie=$1, updated_at=NOW() WHERE id=$2', [serie, C.id]);
  if (R && source !== 'retour' && norm(R.num_serie) !== norm(serie))
    await db.run('UPDATE retours_demo SET num_serie=$1, updated_at=NOW() WHERE id=$2', [serie, R.id]);
}

// Le fauteuil arrive-t-il chez Eloflex (SAV Lagord / Eloflex France) ?
async function arriveeEloflex(db, clientId) {
  if (!clientId) return false;
  const c = await db.get('SELECT nom FROM clients WHERE id=$1', [clientId]);
  return !!(c && /eloflex|sav\s*lagord/i.test(c.nom || ''));
}

// ── Après enregistrement d'un PRÊT (fiche, statut, suivi d'envoi, livraison effective) ──
async function apresPret(db, pretId, avant) {
  try {
    const g = await groupe(db, { pret: pretId });
    const { P, C } = g;
    if (!P) return;
    // N° de série
    const s = serieDuPret(P), sAvant = serieDuPret(avant);
    if (!vide(s) && (!avant || norm(s) !== norm(sAvant))) await propagerSerie(db, g, s, sAvant, 'pret');
    if (!C) return;
    // Suivi aller (envoi du fauteuil prêté)
    const sets = [], vals = [];
    const maj = (col, v) => { sets.push(`${col}=$${sets.length + 1}`); vals.push(v); };
    if (!vide(P.num_suivi) && (!avant || diff(P.num_suivi, avant.num_suivi) || vide(C.num_suivi)) && diff(P.num_suivi, C.num_suivi)) maj('num_suivi', P.num_suivi);
    if (!vide(P.transporteur) && (!avant || diff(P.transporteur, avant.transporteur) || vide(C.transporteur)) && diff(P.transporteur, C.transporteur)) maj('transporteur', P.transporteur);
    const liv = iso(P.date_livraison_effective);
    if (liv && (!avant || diff(liv, iso(avant.date_livraison_effective)) || !C.date_livraison) && diff(liv, iso(C.date_livraison))) maj('date_livraison', liv);
    // Fin du prêt → fin de la démo
    if (avant && P.statut !== avant.statut && !C.demo_suivi_resultat) {
      if (P.statut === 'cloture' && !g.T) { maj('demo_suivi_resultat', 'retour'); maj('demo_retour_date', new Date().toISOString().slice(0, 10)); maj('demo_rappel_date', null); }
      if (P.statut === 'rachete') { maj('demo_suivi_resultat', 'facture'); maj('demo_rappel_date', null); }
    }
    if (sets.length) { vals.push(C.id); await db.run(`UPDATE commandes SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length}`, vals); }
  } catch (e) { console.error('[liens] prêt :', e.message); }
}

// ── Après enregistrement d'une COMMANDE (fiche, clôture de démo) ──
async function apresCommande(db, cmdId, avant) {
  try {
    const g = await groupe(db, { commande: cmdId });
    const { P, C, T } = g;
    if (!C) return;
    if (!vide(C.num_serie) && (!avant || norm(C.num_serie) !== norm(avant.num_serie))) await propagerSerie(db, g, C.num_serie, avant && avant.num_serie, 'commande');
    if (P) {
      const sets = [], vals = [];
      const maj = (col, v) => { sets.push(`${col}=$${sets.length + 1}`); vals.push(v); };
      if (!vide(C.num_suivi) && (!avant || diff(C.num_suivi, avant.num_suivi)) && diff(C.num_suivi, P.num_suivi)) maj('num_suivi', C.num_suivi);
      if (!vide(C.transporteur) && (!avant || diff(C.transporteur, avant.transporteur)) && diff(C.transporteur, P.transporteur)) maj('transporteur', C.transporteur);
      // Livraison saisie sur la commande → début du prêt (si pas encore confirmé côté prêt)
      const liv = iso(C.date_livraison);
      if (liv && (!avant || diff(liv, iso(avant.date_livraison))) && !P.date_livraison_effective) {
        const { finDuPret } = require('./prets-livraison');
        maj('date_livraison_effective', liv); maj('date_remise', liv); maj('date_retour_prevue', finDuPret(P, liv));
        if (['brouillon', 'envoye', 'signe'].includes(P.statut)) maj('statut', 'en_cours');
      }
      // Démo clôturée sur la commande → prêt
      if (avant && C.demo_suivi_resultat !== avant.demo_suivi_resultat && !ACTIFS_FIN.includes(P.statut)) {
        if (C.demo_suivi_resultat === 'retour') maj('statut', 'cloture');
        if (C.demo_suivi_resultat === 'facture') maj('statut', 'rachete');
      }
      if (sets.length) { vals.push(P.id); await db.run(`UPDATE prets SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length}`, vals); }
    }
    // Suivi retour saisi sur la commande → transfert de retour (champs vides seulement)
    if (T && T.statut !== 'Arrivé') {
      if (!vide(C.num_retour) && vide(T.num_suivi)) await db.run('UPDATE transferts_fauteuils SET num_suivi=$1, updated_at=NOW() WHERE id=$2', [C.num_retour, T.id]);
      if (!vide(C.transporteur_retour) && vide(T.transporteur)) await db.run('UPDATE transferts_fauteuils SET transporteur=$1, updated_at=NOW() WHERE id=$2', [C.transporteur_retour, T.id]);
    }
  } catch (e) { console.error('[liens] commande :', e.message); }
}

// ── Après enregistrement d'un TRANSFERT ──
async function apresTransfert(db, tr, avant) {
  try {
    if (!tr || !tr.id) return;
    await assurer(db);
    const T = await db.get(`SELECT t.*, f.serie, ca.nom AS arrivee_nom FROM transferts_fauteuils t
      LEFT JOIN fauteuils f ON f.id=t.fauteuil_id LEFT JOIN clients ca ON ca.id=t.client_arrivee_id WHERE t.id=$1`, [tr.id]);
    if (!T) return;
    // Commande démo concernée : celle du prêt, sinon la démo en cours de ce n° de série chez le distributeur de départ
    let C = null;
    if (T.pret_id) { const p = await db.get('SELECT commande_id FROM prets WHERE id=$1', [T.pret_id]); if (p && p.commande_id) C = await db.get('SELECT * FROM commandes WHERE id=$1', [p.commande_id]); }
    if (!C && T.commande_id) C = await db.get('SELECT * FROM commandes WHERE id=$1', [T.commande_id]);
    if (!C && !vide(T.serie)) C = await db.get(`SELECT * FROM commandes WHERE (modele_demo OR type_fauteuil_demo)
        AND regexp_replace(upper(COALESCE(num_serie,'')),'[^A-Z0-9]','','g')=$1 AND demo_suivi_resultat IS NULL
        ORDER BY (client_id IS NOT DISTINCT FROM $2) DESC, date_commande DESC NULLS LAST, id DESC LIMIT 1`, [norm(T.serie), T.client_depart_id]);
    if (!C) { if (T.commande_id) await db.run('UPDATE transferts_fauteuils SET commande_id=NULL WHERE id=$1', [T.id]); return; }
    if (T.commande_id !== C.id) await db.run('UPDATE transferts_fauteuils SET commande_id=$1 WHERE id=$2', [C.id, T.id]);
    tr.commande_id = C.id;
    if (T.statut === 'Annulé') return;
    // N° de série : celui du fauteuil choisi dans le transfert
    if (!vide(T.serie) && norm(T.serie) !== norm(C.num_serie) && (vide(C.num_serie) || (avant && avant.fauteuil_id && avant.fauteuil_id !== T.fauteuil_id))) await propagerSerie(db, await groupe(db, { transfert: T.id }), T.serie, C.num_serie, 'transfert');
    const versEloflex = await arriveeEloflex(db, T.client_arrivee_id);
    const sets = [], vals = [];
    const maj = (col, v) => { sets.push(`${col}=$${sets.length + 1}`); vals.push(v); };
    if (versEloflex) {
      const num = T.num_suivi || T.reference_transport || null;
      if (num && diff(num, C.num_retour)) maj('num_retour', num);
      if (T.transporteur && diff(T.transporteur, C.transporteur_retour)) maj('transporteur_retour', T.transporteur);
      const dr = iso(T.date_arrivee) || iso(T.date_depart);
      if (dr && diff(dr, iso(C.date_retour))) maj('date_retour', dr);
    }
    const arrive = T.statut === 'Arrivé' && (!avant || avant.statut !== 'Arrivé');
    if (arrive) {
      if (T.arrivee_nom && diff(T.arrivee_nom, C.demo_localisation_actuelle)) maj('demo_localisation_actuelle', T.arrivee_nom);
      if (versEloflex && !C.demo_suivi_resultat) {
        maj('demo_suivi_resultat', 'retour'); maj('demo_retour_date', iso(T.date_arrivee) || new Date().toISOString().slice(0, 10)); maj('demo_rappel_date', null);
      }
    }
    if (sets.length) { vals.push(C.id); await db.run(`UPDATE commandes SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length}`, vals); }
  } catch (e) { console.error('[liens] transfert :', e.message); }
}

// ── Après enregistrement d'un RETOUR DÉMO ──
async function apresRetourDemo(db, retourId, avant) {
  try {
    await assurer(db);
    let R = await db.get('SELECT * FROM retours_demo WHERE id=$1', [retourId]);
    if (!R) return null;
    const out = { retour: R.id, pret: null, commande: null };
    // Fiches non encore reliées : retrouvées par le n° de série (prêt / démo encore en cours, même distributeur de préférence)
    const sn = norm(R.num_serie);
    if (!R.pret_id && sn) {
      // prêt antérieur au retour uniquement (un fauteuil re-prêté ensuite ne doit pas être clôturé par un ancien retour)
      const ps = (await db.all(`SELECT * FROM prets WHERE COALESCE(statut,'') NOT IN ('cloture','rachete','brouillon')
          AND COALESCE(date_remise::date, created_at::date) <= COALESCE($1::date, CURRENT_DATE)`, [iso(R.date_reception)]))
        .filter(p => norm(serieDuPret(p)) === sn || articlesDe(p).some(a => a && norm(a.num_serie) === sn) || norm(p.num_serie) === sn);
      const p = ps.find(x => R.client_id && x.client_id === R.client_id) || (ps.length === 1 ? ps[0] : null);
      if (p) await db.run('UPDATE retours_demo SET pret_id=$1 WHERE id=$2', [p.id, R.id]);
    }
    if (!R.commande_id && sn) {
      const c = await db.get(`SELECT id FROM commandes WHERE (modele_demo OR type_fauteuil_demo) AND demo_suivi_resultat IS NULL
          AND regexp_replace(upper(COALESCE(num_serie,'')),'[^A-Z0-9]','','g')=$1
          AND (date_commande IS NULL OR date_commande !~ '^\\d{4}-\\d{2}-\\d{2}' OR substring(date_commande,1,10) <= COALESCE($3::text, to_char(CURRENT_DATE,'YYYY-MM-DD')))
          ORDER BY (client_id IS NOT DISTINCT FROM $2) DESC, date_commande DESC NULLS LAST, id DESC LIMIT 1`, [sn, R.client_id || null, iso(R.date_reception)]);
      if (c) await db.run('UPDATE retours_demo SET commande_id=$1 WHERE id=$2', [c.id, R.id]);
    }
    const g = await groupe(db, { retour: retourId });
    const { P, C, T } = g; R = g.R;
    const sets = [], vals = [];
    const maj = (col, v) => { sets.push(`${col}=$${sets.length + 1}`); vals.push(v); };
    if (!R.commande_id && C) maj('commande_id', C.id);
    if (!R.pret_id && P) maj('pret_id', P.id);
    if (!R.transfert_id && T) maj('transfert_id', T.id);
    if (sets.length) { vals.push(R.id); await db.run(`UPDATE retours_demo SET ${sets.join(', ')} WHERE id=$${vals.length}`, vals); }
    // Le compte rendu de retour existe = le fauteuil est revenu : prêt « Retourné », démo « revenue »
    const dateRetour = iso(R.date_reception) || new Date().toISOString().slice(0, 10);
    if (P && !ACTIFS_FIN.includes(P.statut) && P.statut !== 'brouillon') {
      await db.run(`UPDATE prets SET statut='cloture', updated_at=NOW() WHERE id=$1`, [P.id]);
      out.pret = { id: P.id, avant: P.statut };
    }
    if (C && !C.demo_suivi_resultat) {
      await db.run(`UPDATE commandes SET demo_suivi_resultat='retour', demo_retour_date=COALESCE(demo_retour_date,$1), demo_rappel_date=NULL, updated_at=NOW() WHERE id=$2`, [dateRetour, C.id]);
      out.commande = { id: C.id };
    }
    if (!vide(R.num_serie) && (!avant || !avant.id || norm(R.num_serie) !== norm(avant.num_serie)))
      await propagerSerie(db, g, R.num_serie, avant && avant.num_serie, 'retour');
    return out;
  } catch (e) { console.error('[liens] retour démo :', e.message); return null; }
}

// Mise à niveau des retours démo déjà saisis (une seule fois, au démarrage) : prêts « Retourné », démos « revenue »
async function rattrapageRetoursDemo(db) {
  await assurer(db);
  const deja = await db.get("SELECT valeur FROM parametres WHERE cle='liens_rd_rattrapage_1'");
  if (deja) return;
  const rows = await db.all('SELECT * FROM retours_demo ORDER BY id');
  const faits = [];
  for (const r of rows) { const o = await apresRetourDemo(db, r.id, r); if (o && (o.pret || o.commande)) faits.push(o); }
  await db.run(`INSERT INTO parametres (cle, valeur) VALUES ('liens_rd_rattrapage_1', $1) ON CONFLICT (cle) DO NOTHING`, [JSON.stringify({ le: new Date().toISOString(), faits })]);
  console.log('[liens] rattrapage retours démo :', faits.length, 'mise(s) à jour', JSON.stringify(faits));
}

// Liens à afficher sur une fiche (commande, prêt, transfert, retour démo)
async function liens(db, quoi, id) {
  const g = await groupe(db, { [quoi]: id });
  return {
    pret: g.P ? { id: g.P.id, statut: g.P.statut, bdc: g.P.bdc_vf || null } : null,
    commande: g.C ? { id: g.C.id, bdc: g.C.bdc || null, num_serie: g.C.num_serie || null, demo_suivi_resultat: g.C.demo_suivi_resultat || null } : null,
    transfert: g.T ? { id: g.T.id, statut: g.T.statut, num_suivi: g.T.num_suivi || g.T.reference_transport || null } : null,
    retour_demo: g.R ? { id: g.R.id, statut: g.R.statut } : null,
  };
}

function monter(router, { db }) {
  assurer(db).then(() => setTimeout(() => rattrapageRetoursDemo(db).catch(e => console.error('[liens] rattrapage :', e.message)), 20000))
    .catch(e => console.error('[liens] migration :', e.message));
  router.get('/liens-fauteuil/:quoi/:id', async (req, res) => {
    try {
      const q = { prets: 'pret', commandes: 'commande', transferts: 'transfert', 'retours-demo': 'retour' }[req.params.quoi];
      if (!q) return res.status(400).json({ error: 'Type inconnu' });
      res.json(await liens(db, q, parseInt(req.params.id)));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { assurer, groupe, apresPret, apresCommande, apresTransfert, apresRetourDemo, liens, monter, serieDuPret };
