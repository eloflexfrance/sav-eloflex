// server/tarif-distributeurs.js
// ─────────────────────────────────────────────────────────────────────────────
// Tarif distributeurs interactif (repris du PDF « Tarifs distributeurs France — Juillet 2026 »).
// Les données du tarif (fauteuils, configurations, accessoires, pièces, conditions, photos) sont
// stockées en base (table tarifs, JSONB) ; la 1re fois, elles sont chargées depuis
// server/data/tarif-juillet-2026.json. Chaque référence est reliée aux éclatés de l'appli
// (modèle / vue / repère) pour ouvrir directement la pièce sur le schéma.
// Accès : comptes ayant le module Éclatés (dont l'espace distributeur, en lecture).
// ─────────────────────────────────────────────────────────────────────────────
const fs = require('fs');
const path = require('path');

const FICHIER_INITIAL = path.join(__dirname, 'data', 'tarif-juillet-2026.json');
const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Fauteuil : on relie la référence de base (sans -E / -O / -W / -A) au modèle d'éclaté actuel (hors « Pre 2022 »)
const MODELES_EN_PLUS = ['H2', 'L2'];   // modèles absents du PDF mais repris dans le tarif interactif (avec leur éclaté)
const refBase = r => String(r || '').toUpperCase().replace(/-[A-Z0-9]+$/, '').replace(/[^0-9]/g, '');

let _ok = false;
async function assurer(db) {
  if (_ok) return;
  await db.run(`CREATE TABLE IF NOT EXISTS tarifs (
    id SERIAL PRIMARY KEY, nom TEXT, edition TEXT, data JSONB NOT NULL, actif BOOLEAN DEFAULT TRUE,
    importe_par TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
  const n = await db.get('SELECT COUNT(*)::int AS n FROM tarifs');
  if (n && n.n === 0 && fs.existsSync(FICHIER_INITIAL)) {
    const d = JSON.parse(fs.readFileSync(FICHIER_INITIAL, 'utf8'));
    await db.run(`INSERT INTO tarifs (nom, edition, data, actif, importe_par) VALUES ($1,$2,$3,TRUE,'PDF Eloflex_Distributeurs_juillet2026')`,
      [d.titre || 'Tarifs distributeurs France', d.edition || '', JSON.stringify(d)]);
  }
  _ok = true;
}

// Où se trouve chaque référence dans les éclatés : { REFNORM: [{modele_id, modele, vue_id, vue, pos}] }
async function emplacements(db, inclus) {
  const rows = await db.all(`SELECT regexp_replace(UPPER(COALESCE(l.ref,'')),'[^A-Z0-9]','','g') AS r, m.id AS modele_id, m.nom AS modele,
      v.id AS vue_id, COALESCE(NULLIF(v.nom_fr,''), v.nom_en) AS vue, l.pos
    FROM eclates_lignes l JOIN eclates_vues v ON v.id = l.vue_id JOIN eclates_modeles m ON m.id = v.modele_id
    WHERE COALESCE(l.ref,'') <> '' AND COALESCE(l.cable,false) = false
    ORDER BY (m.nom ILIKE '%pre 2022%'), m.nom, v.ordre, l.ordre`).catch(() => []);
  const out = {};
  for (const x of rows) {
    if (inclus && !inclus.has(x.modele_id)) continue;   // seulement les modèles repris dans le tarif
    const a = out[x.r] = out[x.r] || [];
    if (a.length < 12 && !a.some(y => y.vue_id === x.vue_id)) a.push({ modele_id: x.modele_id, modele: x.modele, vue_id: x.vue_id, vue: x.vue, pos: x.pos });
  }
  return out;
}

module.exports = function monterTarif(router, { db, adminOnly }) {
  router.get('/tarif', async (req, res) => {
    try {
      await assurer(db);
      const t = await db.get('SELECT id, nom, edition, data, created_at FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (!t) return res.status(404).json({ error: 'Aucun tarif chargé' });
      const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
      // Modèles d'éclatés repris dans le tarif : ceux du tarif (par référence, hors « Pre 2022 ») + modèles complémentaires
      const mods = await db.all(`SELECT id, nom, slug, ref_modele, caracteristiques FROM eclates_modeles WHERE nom NOT ILIKE '%pre 2022%'`).catch(() => []);
      const parRef = {};
      mods.forEach(m => { const k = refBase(m.ref_modele); if (k && !parRef[k]) parRef[k] = { id: m.id, nom: m.nom }; });
      (d.modeles || []).forEach(m => { m.eclate = parRef[refBase(m.ref)] || null; });
      // Modèles hors tarif PDF ajoutés à la demande : H2 et L2 (prix du catalogue de l'appli)
      const cat = await db.all(`SELECT ref, designation, pxht, prix_public_ttc FROM catalogue WHERE designation ILIKE '%fauteuil%'`).catch(() => []);
      for (const code of MODELES_EN_PLUS) {
        if ((d.modeles || []).some(m => m.code === code)) continue;
        const m = mods.find(x => new RegExp('\\b' + code + '$', 'i').test(String(x.nom).trim()));
        if (!m) continue;
        const base = refBase(m.ref_modele);
        const fauteuils = cat.filter(c => (base && refBase(c.ref) === base) || new RegExp('mod[eè]le\\s+' + code + '\\b', 'i').test(c.designation || ''));
        let car = m.caracteristiques; try { if (typeof car === 'string') car = JSON.parse(car); } catch (_) { car = null; }
        (d.modeles = d.modeles || []).push({ code, nom: 'Modèle ' + code, lpp: false, hors_tarif: true, classe: 'Hors tarif juillet 2026', ref: m.ref_modele || '',
          photo: `/api/eclates/${m.id}/photo`, atouts: [], equipements: [],
          caracteristiques: (car && Array.isArray(car.specs) ? car.specs : []).filter(x => Array.isArray(x) && x.length >= 2).map(x => [String(x[0]), String(x[1])]),
          configs: fauteuils.length ? fauteuils.map(c => ({ designation: c.designation, ref: c.ref, lppr: null, prix_ht: c.pxht != null ? +c.pxht : null, prix_public: c.prix_public_ttc != null ? +c.prix_public_ttc : null }))
            : [{ designation: 'Modèle ' + code, ref: m.ref_modele || '', lppr: null, prix_ht: null, prix_public: null }],
          eclate: { id: m.id, nom: m.nom } });
      }
      const inclus = new Set((d.modeles || []).map(m => m.eclate && m.eclate.id).filter(Boolean));
      const ecl = await emplacements(db, inclus);
      const refs = new Set();
      (d.modeles || []).forEach(m => (m.configs || []).forEach(c => refs.add(norm(c.ref))));
      (d.accessoires || []).forEach(a => (a.variantes || []).forEach(v => refs.add(norm(v.ref))));
      (d.pieces || []).forEach(p => refs.add(norm(p.ref)));
      const eclates = {};
      refs.forEach(r => { if (ecl[r]) eclates[r] = ecl[r]; });
      res.json({ id: t.id, nom: t.nom, edition: t.edition, maj: t.created_at, ...d, eclates });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Remplacement du tarif par un nouveau fichier JSON (même structure), réservé à l'administrateur
  router.post('/tarif/importer', adminOnly, async (req, res) => {
    try {
      await assurer(db);
      const d = req.body && req.body.data;
      if (!d || !Array.isArray(d.modeles) || !Array.isArray(d.pieces)) return res.status(400).json({ error: 'Fichier de tarif invalide (modeles / pieces attendus).' });
      await db.run('UPDATE tarifs SET actif=FALSE WHERE actif');
      const u = res.locals.user || {};
      const r = await db.get(`INSERT INTO tarifs (nom, edition, data, actif, importe_par) VALUES ($1,$2,$3,TRUE,$4) RETURNING id`,
        [d.titre || 'Tarifs distributeurs', d.edition || '', JSON.stringify(d), u.nom || u.email || null]);
      res.json({ ok: true, id: r.id });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
module.exports.assurer = assurer;
