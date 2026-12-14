// server/pret-retour.js
// ─────────────────────────────────────────────────────────────────────────────
// Retour d'un fauteuil prêté : lien entre un bon de prêt et le transfert (DSV…) qui le ramène.
//  • transferts_fauteuils.pret_id : le prêt concerné. Rempli automatiquement à l'enregistrement d'un
//    transfert (même n° de série, prêt en cours chez le distributeur de départ), ou choisi à la main.
//  • Depuis un prêt : « Organiser le retour » ouvre un transfert pré-rempli (fauteuil, distributeur,
//    arrivée SAV Lagord) — GET /prets/:id/retour-prefill.
//  • Depuis un transfert : le prêt candidat est proposé (GET /transferts-retour/candidat).
//  • Transfert lié (en préparation, en transit…) → le prêt passe « Retour en cours » ;
//    transfert « Arrivé » → le prêt passe « Retourné » (clé interne 'cloture'), et l'appli propose
//    le compte rendu Retour démo pré-rempli (retours_demo.transfert_id + pret_id).
//    La confirmation d'état est partagée entre le prêt et le transfert.
// ─────────────────────────────────────────────────────────────────────────────
let _ok = false;
async function assurer(db) {
  if (_ok) return;
  await db.run('ALTER TABLE transferts_fauteuils ADD COLUMN IF NOT EXISTS pret_id INTEGER');
  await db.run('CREATE INDEX IF NOT EXISTS idx_transferts_pret ON transferts_fauteuils(pret_id)');
  for (const t of ['transferts_fauteuils', 'prets']) {
    await db.run(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS etat_demande_at TIMESTAMPTZ`);
    await db.run(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS etat_demande_a TEXT`);
    await db.run(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS etat_confirme_at TIMESTAMPTZ`);
  }
  // Retour démo lié au transfert qui a ramené le fauteuil
  try {
    await db.run('ALTER TABLE retours_demo ADD COLUMN IF NOT EXISTS transfert_id INTEGER');
    await db.run('CREATE INDEX IF NOT EXISTS idx_retours_demo_transfert ON retours_demo(transfert_id)');
  } catch (_) {}
  _ok = true;
}

const PRET_FINIS = ['cloture', 'rachete'];   // 'cloture' = « Retourné » à l'écran
const normSerie = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Prêt en cours correspondant à un fauteuil (n° de série), de préférence chez le distributeur donné
async function candidat(db, fauteuilId, clientId) {
  await assurer(db);
  const f = fauteuilId ? await db.get('SELECT id, serie FROM fauteuils WHERE id=$1', [fauteuilId]) : null;
  const serie = normSerie(f && f.serie);
  if (!serie) return null;
  const rows = await db.all(
    `SELECT p.id, p.client_id, p.distributeur_nom, p.num_serie, p.articles, p.statut, p.date_remise, p.date_retour_prevue,
            c.nom AS client_nom
     FROM prets p LEFT JOIN clients c ON c.id=p.client_id
     WHERE COALESCE(p.statut,'') NOT IN ('cloture','rachete','brouillon')
     ORDER BY p.created_at DESC`);
  const avecSerie = rows.filter(p => {
    let arts = p.articles; if (typeof arts === 'string') { try { arts = JSON.parse(arts); } catch (_) { arts = []; } }
    const series = [p.num_serie, ...(Array.isArray(arts) ? arts.map(a => a && a.num_serie) : [])].map(normSerie).filter(Boolean);
    return series.includes(serie);
  });
  if (!avecSerie.length) return null;
  const p = avecSerie.find(x => clientId && String(x.client_id) === String(clientId)) || avecSerie[0];
  delete p.articles;
  return p;
}

// Client « Eloflex France SAV Lagord » (arrivée par défaut d'un retour)
async function clientSav(db) {
  return await db.get(`SELECT id, nom FROM clients WHERE nom ILIKE '%SAV%LAGORD%' ORDER BY id LIMIT 1`)
    || await db.get(`SELECT id, nom FROM clients WHERE nom ILIKE 'ELOFLEX%' AND (nom ILIKE '%LAGORD%' OR ville ILIKE 'LAGORD') ORDER BY id LIMIT 1`)
    || await db.get(`SELECT id, nom FROM clients WHERE nom ILIKE 'ELOFLEX%' ORDER BY id LIMIT 1`);
}

// Copie la confirmation d'état entre le transfert et son prêt (la plus complète l'emporte)
async function syncEtat(db, transfertId) {
  await assurer(db);
  const t = await db.get('SELECT id, pret_id, etat_demande_at, etat_demande_a, etat_confirme_at FROM transferts_fauteuils WHERE id=$1', [transfertId]);
  if (!t || !t.pret_id) return;
  const p = await db.get('SELECT id, etat_demande_at, etat_demande_a, etat_confirme_at FROM prets WHERE id=$1', [t.pret_id]);
  if (!p) return;
  const tsMax = (a, b) => (!a ? b : !b ? a : (new Date(a) > new Date(b) ? a : b));
  const tsMin = (a, b) => (!a ? b : !b ? a : (new Date(a) < new Date(b) ? a : b));
  const dem = tsMax(t.etat_demande_at, p.etat_demande_at);
  const demA = (dem && t.etat_demande_at && String(new Date(dem)) === String(new Date(t.etat_demande_at))) ? t.etat_demande_a : (p.etat_demande_a || t.etat_demande_a);
  const conf = tsMin(t.etat_confirme_at, p.etat_confirme_at);
  for (const [table, id] of [['transferts_fauteuils', t.id], ['prets', p.id]])
    await db.run(`UPDATE ${table} SET etat_demande_at=$2, etat_demande_a=$3, etat_confirme_at=$4 WHERE id=$1`, [id, dem || null, demA || null, conf || null]);
}

// Objets liés (pour la confirmation d'état partagée) : [{prefix, id}] — l'objet lui-même en premier
async function groupe(db, prefix, id) {
  await assurer(db);
  const out = [{ prefix, id: parseInt(id, 10) }];
  if (prefix === 'transferts') {
    const t = await db.get('SELECT pret_id FROM transferts_fauteuils WHERE id=$1', [id]);
    if (t && t.pret_id) out.push({ prefix: 'prets', id: t.pret_id });
  } else {
    const t = await db.get('SELECT id FROM transferts_fauteuils WHERE pret_id=$1 ORDER BY id DESC LIMIT 1', [id]);
    if (t) out.push({ prefix: 'transferts', id: t.id });
  }
  return out;
}

// Après enregistrement d'un transfert : lien avec le prêt + clôture du prêt à l'arrivée
//  body.pret_id : nombre = lier à ce prêt ; 0 / '' / null = aucun prêt ; absent = détection automatique
async function apresEnregistrement(db, tr, body, avant) {
  if (!tr || !tr.id) return tr;
  await assurer(db);
  const b = body || {};
  const cur = await db.get('SELECT pret_id FROM transferts_fauteuils WHERE id=$1', [tr.id]);
  const ancienPret = cur && cur.pret_id;
  let pretId;
  if (Object.prototype.hasOwnProperty.call(b, 'pret_id')) pretId = parseInt(b.pret_id, 10) || null;
  else {
    pretId = ancienPret;
    if (!pretId) { const c = await candidat(db, tr.fauteuil_id, tr.client_depart_id); pretId = c ? c.id : null; }
  }
  await db.run('UPDATE transferts_fauteuils SET pret_id=$2 WHERE id=$1', [tr.id, pretId]);
  tr.pret_id = pretId;
  // Prêt délié de ce transfert : s'il était « Retour en cours », il redevient « En cours »
  if (ancienPret && ancienPret !== pretId)
    await db.run(`UPDATE prets SET statut='en_cours', updated_at=NOW() WHERE id=$1 AND statut='retour_en_cours'`, [ancienPret]);
  if (pretId) {
    await syncEtat(db, tr.id);
    const arrive = tr.statut === 'Arrivé', annule = tr.statut === 'Annulé';
    if (arrive && (!avant || avant.statut !== 'Arrivé' || ancienPret !== pretId)) {
      // Arrivé (transition) → prêt « Retourné »
      await db.run(`UPDATE prets SET statut='cloture', updated_at=NOW() WHERE id=$1 AND COALESCE(statut,'') NOT IN ('cloture','rachete')`, [pretId]);
      tr.vient_d_arriver = true;
    } else if (annule) {
      await db.run(`UPDATE prets SET statut='en_cours', updated_at=NOW() WHERE id=$1 AND statut='retour_en_cours'`, [pretId]);
    } else if (!arrive) {
      // Transfert de retour en préparation / en transit → « Retour en cours »
      await db.run(`UPDATE prets SET statut='retour_en_cours', updated_at=NOW() WHERE id=$1 AND COALESCE(statut,'') NOT IN ('cloture','rachete','brouillon','retour_en_cours')`, [pretId]);
    }
    const rd = await retourDemo(db, tr.id, pretId);
    tr.retour_demo_id = rd ? rd.id : null;
    const p = await db.get('SELECT statut FROM prets WHERE id=$1', [pretId]);
    tr.pret_statut = p ? p.statut : null;
  }
  return tr;
}

// Compte rendu Retour démo lié au transfert (ou, à défaut, au prêt)
async function retourDemo(db, transfertId, pretId) {
  try {
    await assurer(db);
    return await db.get(`SELECT id, statut FROM retours_demo WHERE ($1::int IS NOT NULL AND transfert_id=$1) OR ($2::int IS NOT NULL AND pret_id=$2)
                          ORDER BY (transfert_id IS NOT DISTINCT FROM $1) DESC, id DESC LIMIT 1`, [transfertId || null, pretId || null]);
  } catch (_) { return null; }
}

module.exports = function monter(router, { db }) {
  assurer(db).catch(e => console.error('[pret-retour] migration :', e.message));

  // Prêt candidat pour un transfert en cours de saisie
  router.get('/transferts-retour/candidat', async (req, res) => {
    try { res.json({ pret: await candidat(db, req.query.fauteuil_id, req.query.client_id) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Données pour ouvrir le transfert de retour depuis un prêt (ou le transfert existant)
  router.get('/prets/:id/retour-prefill', async (req, res) => {
    try {
      await assurer(db);
      const p = await db.get(`SELECT p.*, c.nom AS client_nom FROM prets p LEFT JOIN clients c ON c.id=p.client_id WHERE p.id=$1`, [req.params.id]);
      if (!p) return res.status(404).json({ error: 'Prêt introuvable' });
      const ex = await db.get(`SELECT id, statut FROM transferts_fauteuils WHERE pret_id=$1 AND COALESCE(statut,'') <> 'Annulé' ORDER BY id DESC LIMIT 1`, [p.id]);
      if (ex) {
        const rd = await retourDemo(db, ex.id, p.id);
        return res.json({ transfert_id: ex.id, transfert_statut: ex.statut, pret_statut: p.statut, retour_demo_id: rd ? rd.id : null });
      }
      let arts = p.articles; if (typeof arts === 'string') { try { arts = JSON.parse(arts); } catch (_) { arts = []; } }
      const series = [...(Array.isArray(arts) ? arts.map(a => a && a.num_serie) : []), p.num_serie].map(s => String(s || '').trim()).filter(Boolean);
      let fauteuil = null;
      for (const s of series) {
        fauteuil = await db.get(`SELECT f.id, f.modele, f.serie FROM fauteuils f
          WHERE regexp_replace(upper(f.serie),'[^A-Z0-9]','','g')=$1 LIMIT 1`, [normSerie(s)]);
        if (fauteuil) break;
      }
      const sav = await clientSav(db);
      res.json({
        pret_id: p.id, pret_statut: p.statut,
        fauteuil, serie: series[0] || '',
        client_depart_id: p.client_id || null, client_depart_nom: p.client_nom || p.distributeur_nom || '',
        client_arrivee_id: sav ? sav.id : null, client_arrivee_nom: sav ? sav.nom : '',
        pret_label: [p.client_nom || p.distributeur_nom, p.date_retour_prevue ? 'retour prévu ' + String(p.date_retour_prevue instanceof Date ? p.date_retour_prevue.toISOString() : p.date_retour_prevue).slice(0, 10) : ''].filter(Boolean).join(' — '),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
module.exports.assurer = assurer;
module.exports.candidat = candidat;
module.exports.syncEtat = syncEtat;
module.exports.groupe = groupe;
module.exports.apresEnregistrement = apresEnregistrement;
module.exports.retourDemo = retourDemo;
