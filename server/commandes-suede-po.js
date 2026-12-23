// server/commandes-suede-po.js
// ─────────────────────────────────────────────────────────────────────────────
// Bons de commande (Purchase Orders) vers Eloflex AB — créés dans l'appli, sans VosFactures.
//  Cycle : brouillon → validée (Brice, Lyes, Frédéric ou Olivier) → envoyée (PDF par e-mail à
//          order@eloflex.se, copie sav@eloflex.fr) → expédiée (date d'envoi + suivi UPS / DSV
//          confirmés par la Suède) → livrée → réceptionnée (intégration au stock, route existante).
//  Traçabilité : créé par, validé par / le, envoyé par / le / à, historique JSON.
//  Options : référence commande client (n° imposé par un distributeur), adresse de livraison
//            complète (téléphone + e-mail), affichage ou non des prix (EUR) sur le PDF.
//  Les anciennes commandes importées de VosFactures (etape NULL) restent gérées comme avant.
// ─────────────────────────────────────────────────────────────────────────────
const TO_SUEDE = 'order@eloflex.se';
const CC_SAV = 'sav@eloflex.fr';
const VALIDATEURS_DEFAUT = 'brice, lyes, frederic, olivier';
const ACCES_ECLATES_DEFAUT = 'brice, frederic, lyes, linnea, olivier';
const ADR_LAGORD = 'Éloflex France\n41 rue des Maraichers\n17140 LAGORD';
// Livraison à Malakoff (code interne « paris ») : coordonnées fixes (e-mail : info@ et/ou sav@, au choix dans le bon)
const PRESET_PARIS = { nom: 'ELOFLEX FRANCE', contact: '', adresse: '40 AVENUE AUGUSTIN DUMONT\n92240 MALAKOFF', pays: 'France', tel: '+33 9 67 66 51 29', email: 'info@eloflex.fr' };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
// Fauteuils : modèle → référence du pantographe (joystick mount swing-away) gauche
const EAN_MODELES = { '7350006080067': 'L', '7350006080531': 'P', '7350006080616': 'D2', '7350006080623': 'X', '7350006080685': 'F', '7350006080852': 'H',
  '7350006084737': 'K', '7350006085994': 'C3', '7350006086007': 'R', '7350006088162': 'H2' };
const refNorm = r => { r = String(r || '').replace(/\s+/g, '').toUpperCase(); return /^350006\d/.test(r) ? '7' + r : r; };
function modeleFauteuil(l) {
  const r = refNorm(l.reference);
  for (const [e, m] of Object.entries(EAN_MODELES)) if (r === e || r.startsWith(e + '-')) return m;
  const es = /^ESSAI-([A-Z][0-9]?)-\d{2}CM$/.exec(r); if (es) return es[1];
  const m = /mod[eè]le\s+([A-Z][0-9]?)\b/i.exec(String(l.designation || '')) || /eloflex\s+([A-Z][0-9]?)\b/i.exec(String(l.designation || ''));
  return m ? m[1].toUpperCase() : null;
}
function refPantographeGauche(modele) {
  if (['L', 'F'].includes(modele)) return '7350006087813';
  if (['P', 'D2', 'R'].includes(modele)) return '7350006087790';
  return null;
}
const optionsJSON = o => (o && typeof o === 'object') ? JSON.stringify({ droit: !!o.droit, protections: !!o.protections, feux: !!o.feux, gauche: !!o.gauche, ...(o.auto ? { auto: String(o.auto).slice(0, 20) } : {}) }) : null;
const esc = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const isoJ = d => !d ? null : (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
const txt = (v, n = 500) => { const s = String(v == null ? '' : v).trim(); return s ? s.slice(0, n) : null; };
const nomU = u => (u && (u.nom || u.email)) || null;


// ── Correspondances références Pennylane → références attendues par la Suède ──
// Tableau « REFERENCES_INTERNES_ET_SUEDE » (modèles L, F, P, D2, R ; le H2 reste géré par la règle
// codée dans commande-suede-po.js). Une ligne = réf. du devis Pennylane (+ taille si la réf. ne la
// porte pas) → réf(s) Suède séparées par « + » + commentaire (désignation envoyée à la Suède).
// Pré-rempli une seule fois (table vide) ; ensuite modifiable depuis l'onglet Commande Suède.
const CORRESP_SEED = [
  ["L", "7350006080067-E", null, "7350006080067-2", "Model L, new nomenclature, size 45 cm"],
  ["L", "7350006080067-O", 45, "7350006080067-2 + 7350006084225", "Model L (new nomenclature), size 45 cm + Ease One cushion, 42.5 cm"],
  ["L", "7350006080067-O", 48, "7350006080067-3 + 7350006084256", "Model L (new nomenclature), size 48 cm + Ease One cushion, 47.5 cm"],
  ["L", "7350006080067-O", 50, "7350006080067-4 + 7350006084256", "Model L (new nomenclature), size 50 cm + Ease One cushion, 47.5 cm"],
  ["L", "7350006080067-O", 55, "7350006080067-5 + 7350006084263", "Model L (new nomenclature), size 55 cm + Ease One cushion, 52.5 cm"],
  ["L", "7350006080067-W", 45, "7350006080067-2 + 7350006085253", "Model L (new nomenclature) size 45 cm + Ease Wedge cushion 42.5 cm"],
  ["L", "7350006080067-W", 48, "7350006080067-3 + 7350006085819", "Model L (new nomenclature), size 48 cm + Ease Wedge cushion, 47.5 cm"],
  ["L", "7350006080067-W", 50, "7350006080067-4 + 7350006085819", "Model L (new nomenclature) size 50 cm + Ease Wedge cushion 47.5 cm"],
  ["L", "7350006080067-W", 55, "7350006080067-5 + 7350006085826", "Model L (new nomenclature), size 55 cm + Ease Wedge cushion, 52.5 cm"],
  ["L", "7350006080067-A", 45, "7350006080067-2 + 7350006086021", "Model L (new nomenclature) size 45 cm + Kit A (new nomenclature)"],
  ["L", "7350006080067-A", 48, "7350006080067-3 + 7350006086021", "Model L (new nomenclature) size 48 cm + Kit A (new nomenclature)"],
  ["L", "7350006080067-A", 50, "7350006080067-4 + 7350006086021", "Model L (new nomenclature) size 50 cm + Kit A (new nomenclature)"],
  ["L", "7350006080067-A", 55, "7350006080067-5 + 7350006086021", "Model L (new nomenclature) size 55 cm + Kit A (new nomenclature)"],
  ["L", "7350006080067-E 45", null, "7350006080067-2", "Model L, new nomenclature, size 45 cm"],
  ["L", "7350006080067-E 48", null, "7350006080067-3", "Model L, new nomenclature, size 48 cm"],
  ["L", "7350006080067-E 50", null, "7350006080067-4", "Model L, new nomenclature, size 50 cm"],
  ["L", "7350006080067-E 55", null, "7350006080067-5", "Model L, new sizing nomenclature, size 55 cm"],
  ["L", "ESSAI-L-45CM", null, "7350006080067-2", "information indicating that this is a demonstration model"],
  ["L", "ESSAI-L-48CM", null, "7350006080067-3", "information indicating that this is a demonstration model"],
  ["L", "ESSAI-L-50CM", null, "7350006080067-4", "information indicating that this is a demonstration model"],
  ["L", "ESSAI-L-55CM", null, "7350006080067-5", "information indicating that this is a demonstration model"],
  ["F", "7350006080685-E", null, "7350006080685-2", "Model F (new nomenclature)"],
  ["F", "7350006080685-O", 45, "7350006080685-2 + 7350006084225", "Model F (new nomenclature), size 45 cm + Ease One cushion, 42.5 cm"],
  ["F", "7350006080685-O", 48, "7350006080685-3 + 7350006084256", "Model F (new nomenclature), size 48 cm + Ease One cushion, 47.5 cm"],
  ["F", "7350006080685-O", 50, "7350006080685-4 + 7350006084256", "Model F (new nomenclature), size 50 cm + Ease One cushion, 47.5 cm"],
  ["F", "7350006080685-O", 55, "7350006080685-5 + 7350006084263", "Model F (new nomenclature), size 55 cm + Ease One cushion, 52.5 cm"],
  ["F", "7350006080685-W", 45, "7350006080685-2 + 7350006085253", "Model F (new nomenclature) size 45 cm + Ease Wedge cushion 42.5 cm"],
  ["F", "7350006080685-W", 48, "7350006080685-3 + 7350006085819", "Model F (new nomenclature), size 48 cm + Ease Wedge cushion, 47.5 cm"],
  ["F", "7350006080685-W", 50, "7350006080685-4 + 7350006085819", "Model F (new nomenclature) size 50 cm + Ease Wedge cushion 47.5 cm"],
  ["F", "7350006080685-W", 55, "7350006080685-5 + 7350006085826", "Model F (new nomenclature), size 55 cm + Ease Wedge cushion, 52.5 cm"],
  ["F", "7350006080685-A", 45, "7350006080685-2 + 7350006086021", "Model F (new nomenclature) size 45 cm + Kit A (new nomenclature)"],
  ["F", "7350006080685-A", 48, "7350006080685-3 + 7350006086021", "Model F (new nomenclature) size 48 cm + Kit A (new nomenclature)"],
  ["F", "7350006080685-A", 50, "7350006080685-4 + 7350006086021", "Model F (new nomenclature) size 50 cm + Kit A (new nomenclature)"],
  ["F", "7350006080685-A", 55, "7350006080685-5 + 7350006086021", "Model F (new nomenclature) size 55 cm + Kit A (new nomenclature)"],
  ["F", "7350006080685-E 45", null, "7350006080685-2", "Model F, new nomenclature, size 45 cm"],
  ["F", "7350006080685-E 48", null, "7350006080685-3", "Model F, new nomenclature, size 48 cm"],
  ["F", "7350006080685-E 50", null, "7350006080685-4", "Model F, new nomenclature, size 50 cm"],
  ["F", "7350006080685-E 55", null, "7350006080685-5", "Model F, new sizing nomenclature, size 55 cm"],
  ["F", "ESSAI-F-45CM", null, "7350006080685-2", "information indicating that this is a demonstration model"],
  ["F", "ESSAI-F-48CM", null, "7350006080685-3", "information indicating that this is a demonstration model"],
  ["F", "ESSAI-F-50CM", null, "7350006080685-4", "information indicating that this is a demonstration model"],
  ["F", "ESSAI-F-55CM", null, "7350006080685-5", "information indicating that this is a demonstration model"],
  ["P", "7350006080531-E", null, "7350006080531-2", "Model P (new nomenclature)"],
  ["P", "7350006080531-O", 45, "7350006080531-2 + 7350006084225", "Model P (new nomenclature), size 45 cm + Ease One cushion, 42.5 cm"],
  ["P", "7350006080531-O", 48, "7350006080531-3 + 7350006084256", "Model P (new nomenclature), size 48 cm + Ease One cushion, 47.5 cm"],
  ["P", "7350006080531-O", 50, "7350006080531-4 + 7350006084256", "Model P (new nomenclature), size 50 cm + Ease One cushion, 47.5 cm"],
  ["P", "7350006080531-O", 55, "7350006080531-5 + 7350006084263", "Model P (new nomenclature), size 55 cm + Ease One cushion, 52.5 cm"],
  ["P", "7350006080531-W", 45, "7350006080531-2 + 7350006085253", "Model P (new nomenclature) size 45 cm + Ease Wedge cushion 42.5 cm"],
  ["P", "7350006080531-W", 48, "7350006080531-3 + 7350006085819", "Model P (new nomenclature), size 48 cm + Ease Wedge cushion, 47.5 cm"],
  ["P", "7350006080531-W", 50, "7350006080531-4 + 7350006085819", "Model P (new nomenclature) size 50 cm + Ease Wedge cushion 47.5 cm"],
  ["P", "7350006080531-W", 55, "7350006080531-5 + 7350006085826", "Model P (new nomenclature), size 55 cm + Ease Wedge cushion, 52.5 cm"],
  ["P", "7350006080531-A", 45, "7350006080531-2 + 7350006086021", "Model P (new nomenclature) size 45 cm + Kit A (new nomenclature)"],
  ["P", "7350006080531-A", 48, "7350006080531-3 + 7350006086021", "Model P (new nomenclature) size 48 cm + Kit A (new nomenclature)"],
  ["P", "7350006080531-A", 50, "7350006080531-4 + 7350006086021", "Model P (new nomenclature) size 50 cm + Kit A (new nomenclature)"],
  ["P", "7350006080531-A", 55, "7350006080531-5 + 7350006086021", "Model P (new nomenclature) size 55 cm + Kit A (new nomenclature)"],
  ["P", "7350006080531-E 45", null, "7350006080531-2", "Model P, new nomenclature, size 45 cm"],
  ["P", "7350006080531-E 48", null, "7350006080531-3", "Model P, new nomenclature, size 48 cm"],
  ["P", "7350006080531-E 50", null, "7350006080531-4", "Model P, new nomenclature, size 50 cm"],
  ["P", "7350006080531-E 55", null, "7350006080531-5", "Model P, new sizing nomenclature, size 55 cm"],
  ["P", "ESSAI-P-45CM", null, "7350006080531-2", "information indicating that this is a demonstration model"],
  ["P", "ESSAI-P-48CM", null, "7350006080531-3", "information indicating that this is a demonstration model"],
  ["P", "ESSAI-P-50CM", null, "7350006080531-4", "information indicating that this is a demonstration model"],
  ["P", "ESSAI-P-55CM", null, "7350006080531-5", "information indicating that this is a demonstration model"],
  ["D2", "7350006080616-E", null, "7350006080616-2", "Model D2 (new nomenclature), size 45 cm"],
  ["D2", "7350006080616-O", 45, "7350006080616-2 + 7350006084225", "Model D2 (new nomenclature), size 45 cm + Ease One cushion, 42.5 cm"],
  ["D2", "7350006080616-O", 48, "7350006080616-3 + 7350006084256", "Model D2 (new nomenclature), size 48 cm + Ease One cushion, 47.5 cm"],
  ["D2", "7350006080616-O", 50, "7350006080616-4 + 7350006084256", "Model D2 (new nomenclature), size 50 cm + Ease One cushion, 47.5 cm"],
  ["D2", "7350006080616-O", 55, "7350006080616-5 + 7350006084263", "Model D2 (new nomenclature), size 55 cm + Ease One cushion, 52.5 cm"],
  ["D2", "7350006080616-W", 45, "7350006080616-2 + 7350006085253", "Model D2 (new nomenclature) size 45 cm + Ease Wedge cushion 42.5 cm"],
  ["D2", "7350006080616-W", 48, "7350006080616-3 + 7350006085819", "Model D2 (new nomenclature), size 48 cm + Ease Wedge cushion, 47.5 cm"],
  ["D2", "7350006080616-W", 50, "7350006080616-4 + 7350006085819", "Model D2 (new nomenclature) size 50 cm + Ease Wedge cushion 47.5 cm"],
  ["D2", "7350006080616-W", 55, "7350006080616-5 + 7350006085826", "Model D2 (new nomenclature), size 55 cm + Ease Wedge cushion, 52.5 cm"],
  ["D2", "7350006080616-A", 45, "7350006080616-2 + 7350006086021", "Model D2 (new nomenclature) size 45 cm + Kit A (new nomenclature)"],
  ["D2", "7350006080616-A", 48, "7350006080616-3 + 7350006086021", "Model D2 (new nomenclature) size 48 cm + Kit A (new nomenclature)"],
  ["D2", "7350006080616-A", 50, "7350006080616-4 + 7350006086021", "Model D2 (new nomenclature) size 50 cm + Kit A (new nomenclature)"],
  ["D2", "7350006080616-A", 55, "7350006080616-5 + 7350006086021", "Model D2 (new nomenclature) size 55 cm + Kit A (new nomenclature)"],
  ["D2", "7350006080616-E 45", null, "7350006080616-2", "Model D2, new nomenclature, size 45 cm"],
  ["D2", "7350006080616-E 48", null, "7350006080616-3", "Model D2, new nomenclature, size 48 cm"],
  ["D2", "7350006080616-E 50", null, "7350006080616-4", "Model D2, new nomenclature, size 50 cm"],
  ["D2", "7350006080616-E 55", null, "7350006080616-5", "Model D2, new sizing nomenclature, size 55 cm"],
  ["D2", "ESSAI-D2-45CM", null, "7350006080616-2", "information indicating that this is a demonstration model"],
  ["D2", "ESSAI-D2-48CM", null, "7350006080616-3", "information indicating that this is a demonstration model"],
  ["D2", "ESSAI-D2-50CM", null, "7350006080616-4", "information indicating that this is a demonstration model"],
  ["D2", "ESSAI-D2-55CM", null, "7350006080616-5", "information indicating that this is a demonstration model"],
  ["R", "7350006086007-E", null, "7350006086007-2", "Model R (new nomenclature), size 43 cm"],
  ["R", "7350006086007-O", 43, "7350006086007-2 + 7350006084225", "Model R (new nomenclature), size 43 cm + Ease One cushion, 42.5 cm"],
  ["R", "7350006086007-O", 48, "7350006086007-3 + 7350006084256", "Model R (new nomenclature), size 48 cm + Ease One cushion, 47.5 cm"],
  ["R", "7350006086007-O", 50, "7350006086007-4 + 7350006084256", "Model R (new nomenclature), size 50 cm + Ease One cushion, 47.5 cm"],
  ["R", "7350006086007-O", 55, "7350006086007-5 + 7350006084263", "Model R (new nomenclature), size 55 cm + Ease One cushion, 52.5 cm"],
  ["R", "7350006086007-W", 45, "7350006086007-2 + 7350006085253", "Model R (new nomenclature) size 45 cm + Ease Wedge cushion 42.5 cm"],
  ["R", "7350006086007-W", 48, "7350006086007-3 + 7350006085819", "Model R (new nomenclature), size 48 cm + Ease Wedge cushion, 47.5 cm"],
  ["R", "7350006086007-W", 50, "7350006086007-4 + 7350006085819", "Model R (new nomenclature) size 50 cm + Ease Wedge cushion 47.5 cm"],
  ["R", "7350006086007-W", 55, "7350006086007-5 + 7350006085826", "Model R (new nomenclature), size 55 cm + Ease Wedge cushion, 52.5 cm"],
  ["R", "7350006086007-A", 45, "7350006086007-2 + 7350006088131", "Model R (new nomenclature) size 45 cm + Kit A model R/H2 (new nomenclature)"],
  ["R", "7350006086007-A", 48, "7350006086007-3 + 7350006088131", "Model R (new nomenclature) size 48 cm + Kit A model R/H2 (new nomenclature)"],
  ["R", "7350006086007-A", 50, "7350006086007-4 + 7350006088131", "Model R (new nomenclature) size 50 cm + Kit A model R/H2 (new nomenclature)"],
  ["R", "7350006086007-A", 55, "7350006086007-5 + 7350006088131", "Model R (new nomenclature) size 55 cm + Kit A model R/H2 (new nomenclature)"],
  ["R", "7350006086007-E 45", null, "7350006086007-2", "Model R, new nomenclature, size 45 cm"],
  ["R", "7350006086007-E 48", null, "7350006086007-3", "Model R, new nomenclature, size 48 cm"],
  ["R", "7350006086007-E 50", null, "7350006086007-4", "Model R, new nomenclature, size 50 cm"],
  ["R", "7350006086007-E 55", null, "7350006086007-5", "Model R, new sizing nomenclature, size 55 cm"],
  ["R", "ESSAI-R-43CM", null, "7350006086007-2", "information indicating that this is a demonstration model"],
  ["R", "ESSAI-R-48CM", null, "7350006086007-3", "information indicating that this is a demonstration model"],
  ["R", "ESSAI-R-50CM", null, "7350006086007-4", "information indicating that this is a demonstration model"],
  ["R", "ESSAI-R-55CM", null, "7350006086007-5", "information indicating that this is a demonstration model"]
];
let _corrOk = false;
async function assurerCorresp(db) {
  if (_corrOk) return;
  await db.run(`CREATE TABLE IF NOT EXISTS suede_correspondances (
    id SERIAL PRIMARY KEY, modele TEXT, ref_pennylane TEXT NOT NULL, taille INTEGER,
    refs_suede TEXT NOT NULL, commentaire TEXT, ordre INTEGER DEFAULT 0,
    maj_par TEXT, maj_le TIMESTAMPTZ DEFAULT NOW())`);
  const n = await db.get('SELECT COUNT(*)::int AS n FROM suede_correspondances');
  const deja = await db.get(`SELECT valeur FROM parametres WHERE cle='suede_corresp_init'`).catch(() => null);
  if (n && n.n === 0 && !deja) {
    let i = 0;
    for (const [modele, ref, taille, refs, com] of CORRESP_SEED)
      await db.run(`INSERT INTO suede_correspondances (modele, ref_pennylane, taille, refs_suede, commentaire, ordre, maj_par)
        VALUES ($1,$2,$3,$4,$5,$6,'import tableau 27/11/2026')`, [modele, ref, taille, refs, com, (i += 10)]);
    await setParam(db, 'suede_corresp_init', new Date().toISOString());
  }
  // Correction (19/12/2026) : sur les lignes « + PAP Ease One » (-O), 7350006084683 / 7350006084690 sont les housses
  // d'incontinence 47,5 / 52,5 cm ; les coussins Ease One correspondants sont 7350006084256 / 7350006084263.
  const fix = await db.get(`SELECT valeur FROM parametres WHERE cle='suede_corresp_fix_easeone'`).catch(() => null);
  if (!fix) {
    await db.run(`UPDATE suede_correspondances SET refs_suede = replace(replace(refs_suede, '7350006084683', '7350006084256'), '7350006084690', '7350006084263'),
        maj_par = 'correction coussins Ease One', maj_le = NOW()
      WHERE UPPER(ref_pennylane) LIKE '%-O%' AND (refs_suede LIKE '%7350006084683%' OR refs_suede LIKE '%7350006084690%')`);
    await setParam(db, 'suede_corresp_fix_easeone', new Date().toISOString());
  }
  // Déménagement (déc. 2026) : plus aucune mention de l'ancienne adresse des Champs-Élysées.
  // Bons de commande Suède pas encore envoyés + adresse mémorisée des transferts de stock → Malakoff.
  const dem = await db.get(`SELECT valeur FROM parametres WHERE cle='adresse_malakoff_2026'`).catch(() => null);
  if (!dem) {
    try { await db.run(`UPDATE commandes_suede SET livraison_adresse=$1 WHERE livraison_adresse ILIKE '%champs%' AND COALESCE(etape,'') IN ('', 'brouillon', 'validee', 'modification')`,
      ['40 AVENUE AUGUSTIN DUMONT\n92240 MALAKOFF']); } catch (_) {}
    try { await db.run(`UPDATE parametres SET valeur=$1 WHERE cle='transfert_adresse_paris' AND valeur ILIKE '%champs%'`,
      ['Eloflex France\n40 Avenue Augustin Dumont\n92240 Malakoff']); } catch (_) {}
    try { await db.run(`DELETE FROM parametres WHERE cle LIKE 'po_suede_livraison_%' AND valeur ILIKE '%champs%'`); } catch (_) {}
    await setParam(db, 'adresse_malakoff_2026', new Date().toISOString());
  }
  _corrOk = true;
}
const refsPropres = v => String(v || '').split('+').map(x => x.trim().toUpperCase()).filter(Boolean).join(' + ');
function lireCorresp(b) {
  const ref = String(b.ref_pennylane || '').trim().toUpperCase().replace(/\s+/g, ' ');
  const refs = refsPropres(b.refs_suede);
  if (!ref || !refs) return { erreur: 'La référence Pennylane et la ou les références Suède sont obligatoires.' };
  const t = b.taille === '' || b.taille == null ? null : parseInt(b.taille, 10);
  if (t != null && (isNaN(t) || t < 30 || t > 70)) return { erreur: 'Taille invalide (en cm, ex. 45).' };
  return { modele: txt(b.modele, 10) ? String(b.modele).trim().toUpperCase() : null, ref, taille: t, refs, com: txt(b.commentaire, 300) };
}

let _ok = false;
async function assurer(db) {
  if (_ok) return;
  for (const c of ['etape TEXT', 'reference_client TEXT', 'client_id INTEGER', 'livraison_type TEXT', 'livraison_nom TEXT',
    'livraison_contact TEXT', 'livraison_adresse TEXT', 'livraison_pays TEXT', 'livraison_tel TEXT', 'livraison_email TEXT',
    'afficher_prix BOOLEAN DEFAULT FALSE', 'notes TEXT', 'cree_par TEXT', 'valide_par TEXT', 'valide_le TIMESTAMPTZ',
    'envoye_par TEXT', 'envoye_le TIMESTAMPTZ', 'envoye_a TEXT', 'date_expedition DATE', 'historique JSONB', 'devis_pennylane TEXT', 'annule_par TEXT', 'annule_le TIMESTAMPTZ', 'annule_motif TEXT'])
    await db.run(`ALTER TABLE commandes_suede ADD COLUMN IF NOT EXISTS ${c}`);
  for (const c of ['prix_unitaire NUMERIC(12,2)', 'ref_fournisseur TEXT', 'note TEXT', 'joystick TEXT', 'options JSONB'])
    await db.run(`ALTER TABLE commandes_suede_lignes ADD COLUMN IF NOT EXISTS ${c}`);
  // Éclatés : article commandé par « Commander ce fauteuil » (réglé par l'administrateur)
  for (const c of ['cmd_catalogue_id INTEGER', 'cmd_reference TEXT', 'cmd_designation TEXT', 'cmd_note TEXT'])
    await db.run(`ALTER TABLE eclates_modeles ADD COLUMN IF NOT EXISTS ${c}`).catch(() => {});
  await db.run(`CREATE TABLE IF NOT EXISTS documents_signes (
    id SERIAL PRIMARY KEY, objet TEXT NOT NULL, objet_id INTEGER NOT NULL,
    nom TEXT, mime TEXT, taille INTEGER, data TEXT NOT NULL, ajoute_par INTEGER, created_at TIMESTAMPTZ DEFAULT NOW())`);
  _ok = true;
}
async function param(db, cle, defaut) {
  const r = await db.get('SELECT valeur FROM parametres WHERE cle=$1', [cle]).catch(() => null);
  return r && r.valeur != null && String(r.valeur).trim() !== '' ? r.valeur : defaut;
}
async function setParam(db, cle, valeur) {
  const ex = await db.get('SELECT cle FROM parametres WHERE cle=$1', [cle]);
  if (ex) await db.run('UPDATE parametres SET valeur=$1 WHERE cle=$2', [valeur, cle]);
  else await db.run('INSERT INTO parametres (cle, valeur) VALUES ($1,$2)', [cle, valeur]);
}

// Validateurs : prénoms (ou e-mails) de la liste « validateurs_commande_suede » (paramètre modifiable).
// Un utilisateur est reconnu par un mot de son nom ou par le début de son e-mail (accents ignorés).
async function listeValidateurs(db) {
  return String(await param(db, 'validateurs_commande_suede', VALIDATEURS_DEFAUT)).split(/[,;\n]+/).map(norm).filter(Boolean);
}
function estValidateur(user, liste) {
  if (!user) return false;
  const mots = norm(user.nom).split(/[\s.\-_']+/).filter(Boolean);
  const mail = norm(user.email), local = mail.split('@')[0];
  return liste.some(v => v.includes('@') ? v === mail : (mots.includes(v) || local === v || local.split(/[.\-_]/)[0] === v));
}

async function prochainNumero(db) {
  const an = new Date().getFullYear(), pre = `PO-FR-${an}-`;
  const r = await db.get(`SELECT MAX(NULLIF(regexp_replace(substr(numero_bc, $2), '\\D', '', 'g'), '')::int) AS n
    FROM commandes_suede WHERE numero_bc LIKE $1`, [pre + '%', pre.length + 1]);
  return pre + String(((r && r.n) || 0) + 1).padStart(3, '0');
}

async function lire(db, id) {
  const cs = await db.get('SELECT * FROM commandes_suede WHERE id=$1', [id]);
  if (!cs) return null;
  for (const k of ['date_commande', 'date_livraison', 'date_expedition']) cs[k] = isoJ(cs[k]);
  cs.lignes = await db.all(`SELECT l.*, c.ref AS catalogue_ref_actuelle, c.designation AS catalogue_designation_actuelle, c.stock AS catalogue_stock_actuel
    FROM commandes_suede_lignes l LEFT JOIN catalogue c ON c.id=l.catalogue_id WHERE l.commande_id=$1 ORDER BY l.ordre, l.id`, [id]);
  return cs;
}

// Ce qui manque pour valider / envoyer
function manques(cs) {
  const m = [];
  if (!cs.lignes || !cs.lignes.length) m.push('au moins une ligne');
  if (!cs.livraison_nom) m.push('le nom du destinataire');
  if (!cs.livraison_adresse) m.push("l'adresse de livraison");
  if (!cs.livraison_tel) m.push('le téléphone de livraison');
  if (!cs.livraison_email) m.push("l'e-mail de livraison");
  return m;
}

module.exports = function monterPO(router, { db, adminOrOp, envoyerEmailPret, SIGNATURE_EMAIL_HTML }) {
  assurer(db).catch(e => console.error('[COMMANDE SUEDE PO]', e.message));
  const histo = async (id, user, action, detail) => {
    const h = JSON.stringify([{ date: new Date().toISOString(), par: nomU(user), action, ...(detail ? { detail } : {}) }]);
    await db.run(`UPDATE commandes_suede SET historique=COALESCE(historique,'[]'::jsonb) || $2::jsonb WHERE id=$1`, [id, h]);
  };

  // En-tête + lignes envoyés par le formulaire (création et modification)
  async function ecrire(pg, id, b) {
    await pg.query(`UPDATE commandes_suede SET reference_client=$2, client_id=$3, livraison_type=$4, livraison_nom=$5, livraison_contact=$6,
        livraison_adresse=$7, livraison_pays=$8, livraison_tel=$9, livraison_email=$10, afficher_prix=$11, notes=$12,
        date_commande=COALESCE($13::date, date_commande), updated_at=NOW() WHERE id=$1`,
      [id, txt(b.reference_client, 120), parseInt(b.client_id) || null, txt(b.livraison_type, 20), txt(b.livraison_nom, 200), txt(b.livraison_contact, 200),
        txt(b.livraison_adresse, 600), txt(b.livraison_pays, 80) || 'France', txt(b.livraison_tel, 60), txt(b.livraison_email, 200),
        !!b.afficher_prix, txt(b.notes, 3000), ISO.test(String(b.date_commande || '')) ? b.date_commande : null]);
    await pg.query('DELETE FROM commandes_suede_lignes WHERE commande_id=$1', [id]);
    let ordre = 0;
    for (const l of (Array.isArray(b.lignes) ? b.lignes : [])) {
      const q = parseInt(l.quantite) || 0;
      if (q <= 0 || !(txt(l.designation) || txt(l.reference))) continue;
      const px = l.prix_unitaire === '' || l.prix_unitaire == null ? null : Number(String(l.prix_unitaire).replace(',', '.'));
      await pg.query(`INSERT INTO commandes_suede_lignes (commande_id, catalogue_id, reference, ref_fournisseur, designation, note, quantite_commandee, prix_unitaire, ordre, joystick, options)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, parseInt(l.catalogue_id) || null, txt(l.reference, 80), txt(l.ref_fournisseur, 80), txt(l.designation, 300) || txt(l.reference, 80),
          txt(l.note, 600), q, isFinite(px) ? px : null, ordre++, null, optionsJSON(l.options)]);
    }
  }
  // Mémorise les coordonnées de livraison Lagord / Paris pour les prochaines commandes
  async function memoriser(b) {
    if (b.livraison_type !== 'lagord') return;   // Paris : coordonnées fixes
    await setParam(db, 'po_suede_livraison_' + b.livraison_type, JSON.stringify({
      nom: txt(b.livraison_nom, 200), contact: txt(b.livraison_contact, 200), adresse: txt(b.livraison_adresse, 600),
      pays: txt(b.livraison_pays, 80), tel: txt(b.livraison_tel, 60), email: txt(b.livraison_email, 200) }));
  }

  router.get('/commandes-suede-po/config', async (req, res) => {
    try {
      await assurer(db);
      try { await assurerCorresp(db); } catch (_) {}   // corrections ponctuelles (dont adresse Malakoff)
      const liste = await listeValidateurs(db);
      const users = await db.all(`SELECT nom, email FROM users WHERE actif IS NOT FALSE ORDER BY nom`);
      const preset = async (type, adrDefaut) => {
        let p = {}; try { p = JSON.parse(await param(db, 'po_suede_livraison_' + type, '{}')) || {}; } catch (_) { p = {}; }
        const adr = p.adresse || adrDefaut || '';
        const lignes = adr.split('\n'), nom = p.nom || lignes[0] || '';
        return { nom, contact: p.contact || '', adresse: p.adresse || lignes.slice(1).join('\n'), pays: p.pays || 'France', tel: p.tel || '', email: p.email || CC_SAV };
      };
      res.json({
        to: TO_SUEDE, cc: CC_SAV,
        peut_valider: estValidateur(res.locals.user, liste),
        validateurs: users.filter(u => estValidateur(u, liste)).map(u => u.nom),
        validateurs_liste: liste,
        prochain_numero: await prochainNumero(db),
        presets: {
          lagord: await preset('lagord', await param(db, 'transfert_adresse_lagord', ADR_LAGORD)),
          paris: { ...PRESET_PARIS },
        },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Depuis les éclatés : ajouter un fauteuil ou une pièce à un bon de commande Suède ──
  // Réservé aux personnes de la liste « acces_bc_eclates » (Brice, Frédéric, Lyes, Linnea, Olivier par défaut).
  const listeEclates = async () => String(await param(db, 'acces_bc_eclates', ACCES_ECLATES_DEFAUT)).split(/[,;\n]+/).map(norm).filter(Boolean);
  router.get('/eclates-bc-suede', async (req, res) => {
    try {
      await assurer(db);
      if (!estValidateur(res.locals.user, await listeEclates())) return res.json({ autorise: false });
      const en_attente = await db.all(`SELECT cs.id, cs.numero_bc, cs.etape, cs.reference_client, cs.livraison_nom, cs.cree_par, cs.created_at,
          (SELECT COUNT(*)::int FROM commandes_suede_lignes l WHERE l.commande_id=cs.id) AS nb_lignes,
          (SELECT COALESCE(SUM(quantite_commandee),0)::int FROM commandes_suede_lignes l WHERE l.commande_id=cs.id) AS nb_articles
        FROM commandes_suede cs WHERE cs.etape IN ('brouillon','validee') ORDER BY cs.updated_at DESC NULLS LAST, cs.id DESC LIMIT 15`);
      const modeles = {};
      try {
        for (const m of await db.all(`SELECT m.id, m.cmd_catalogue_id, m.cmd_reference, m.cmd_designation, m.cmd_note, c.ref AS cat_ref, c.designation AS cat_designation
            FROM eclates_modeles m LEFT JOIN catalogue c ON c.id=m.cmd_catalogue_id
            WHERE m.cmd_catalogue_id IS NOT NULL OR COALESCE(m.cmd_reference,'')<>'' OR COALESCE(m.cmd_designation,'')<>'' OR COALESCE(m.cmd_note,'')<>''`))
          modeles[m.id] = { catalogue_id: m.cmd_catalogue_id, reference: m.cmd_reference || m.cat_ref || '', designation: m.cmd_designation || m.cat_designation || '', note: m.cmd_note || '' };
      } catch (_) {}
      res.json({ autorise: true, admin: (res.locals.user || {}).role === 'admin', modeles, en_attente, prochain_numero: await prochainNumero(db) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // Article commandé par « Commander ce fauteuil » pour un modèle d'éclaté — administrateur uniquement
  router.put('/eclates-bc-suede/modele/:id', async (req, res) => {
    try {
      await assurer(db);
      if ((res.locals.user || {}).role !== 'admin') return res.status(403).json({ error: 'Réservé à l’administrateur' });
      const b = req.body || {};
      const r = await db.get(`UPDATE eclates_modeles SET cmd_catalogue_id=$2, cmd_reference=$3, cmd_designation=$4, cmd_note=$5, updated_at=NOW() WHERE id=$1 RETURNING id`,
        [req.params.id, parseInt(b.catalogue_id) || null, txt(b.reference, 80), txt(b.designation, 300), txt(b.note, 600)]);
      if (!r) return res.status(404).json({ error: 'Modèle introuvable' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // { commande_id (vide = nouveau bon), lignes:[{ catalogue_id, reference, designation, note, quantite }] }
  router.post('/eclates-bc-suede/ajouter', async (req, res) => {
    await assurer(db);
    const u = res.locals.user, b = req.body || {};
    if (!estValidateur(u, await listeEclates())) return res.status(403).json({ error: 'Réservé à Brice, Frédéric, Lyes, Linnea et Olivier.' });
    const lignes = (Array.isArray(b.lignes) ? b.lignes : []).filter(l => (parseInt(l.quantite) || 0) > 0 && (txt(l.designation) || txt(l.reference)));
    if (!lignes.length) return res.status(400).json({ error: 'Rien à ajouter' });
    const pg = await db.pool.connect();
    try {
      await pg.query('BEGIN');
      let id = parseInt(b.commande_id) || null, numero, nouveau = false, revalider = false;
      if (id) {
        const { rows: [cs] } = await pg.query('SELECT id, numero_bc, etape FROM commandes_suede WHERE id=$1 FOR UPDATE', [id]);
        if (!cs) { await pg.query('ROLLBACK'); return res.status(404).json({ error: 'Bon de commande introuvable' }); }
        if (!['brouillon', 'validee'].includes(cs.etape)) { await pg.query('ROLLBACK'); return res.status(409).json({ error: `Le bon ${cs.numero_bc} est déjà envoyé : choisissez-en un autre ou créez-en un nouveau.` }); }
        numero = cs.numero_bc;
        if (cs.etape === 'validee') { revalider = true; await pg.query(`UPDATE commandes_suede SET etape='brouillon', valide_par=NULL, valide_le=NULL WHERE id=$1`, [id]); }
      } else {
        numero = await prochainNumero(db); nouveau = true;
        // Nouveau bon vierge : livraison à Malakoff par défaut
        const p = PRESET_PARIS;
        const { rows: [cs] } = await pg.query(`INSERT INTO commandes_suede (numero_bc, fournisseur, statut, etape, cree_par, date_commande, livraison_type,
            livraison_nom, livraison_contact, livraison_adresse, livraison_pays, livraison_tel, livraison_email, afficher_prix)
          VALUES ($1,'Eloflex AB','En cours','brouillon',$2,CURRENT_DATE,'paris',$3,$4,$5,$6,$7,$8,TRUE) RETURNING id`,
          [numero, nomU(u), p.nom, null, p.adresse, p.pays, p.tel, p.email]);
        id = cs.id;
      }
      const { rows: [mx] } = await pg.query('SELECT COALESCE(MAX(ordre),-1)+1 AS o FROM commandes_suede_lignes WHERE commande_id=$1', [id]);
      let ordre = mx.o;
      for (const l of lignes) {
        const q = parseInt(l.quantite) || 1, note = txt(l.note, 600);
        // Rattachement au catalogue (id fourni, sinon référence identique sans espaces ni tirets)
        let cat = null;
        if (parseInt(l.catalogue_id)) cat = (await pg.query('SELECT id, ref, designation, ref_fournisseur, prix_achat_suede FROM catalogue WHERE id=$1', [parseInt(l.catalogue_id)])).rows[0] || null;
        if (!cat && txt(l.reference)) cat = (await pg.query(`SELECT id, ref, designation, ref_fournisseur, prix_achat_suede FROM catalogue
            WHERE upper(regexp_replace(ref, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace($1, '[^A-Za-z0-9]', '', 'g')) LIMIT 1`, [txt(l.reference)])).rows[0] || null;
        const ref = cat ? cat.ref : txt(l.reference, 80);
        // Même article déjà présent sans configuration particulière → on augmente la quantité
        const opt = l.options && typeof l.options === 'object' && refPantographeGauche(modeleFauteuil({ reference: l.reference, designation: l.designation })) ? l.options : null;
        const ex = !note && !opt && (await pg.query(`SELECT id FROM commandes_suede_lignes WHERE commande_id=$1 AND COALESCE(note,'')='' AND
            ${cat ? 'catalogue_id=$2' : "catalogue_id IS NULL AND upper(COALESCE(reference,''))=upper($2)"} LIMIT 1`, [id, cat ? cat.id : (ref || '')])).rows[0];
        if (ex && (cat || ref)) await pg.query('UPDATE commandes_suede_lignes SET quantite_commandee=quantite_commandee+$1 WHERE id=$2', [q, ex.id]);
        else {
          const des = txt(l.designation, 300) || (cat && cat.designation) || ref;
          await pg.query(`INSERT INTO commandes_suede_lignes (commande_id, catalogue_id, reference, ref_fournisseur, designation, note, quantite_commandee, prix_unitaire, ordre, options)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [id, cat ? cat.id : null, ref, cat ? cat.ref_fournisseur : null, des, note, q,
              cat && cat.prix_achat_suede != null ? cat.prix_achat_suede : null, ordre++, optionsJSON(opt)]);
          // Pantographe à gauche coché : article ajouté en complément, à 0 €
          if (opt && opt.gauche) {
            // Compléments à 0 € selon le modèle, puis la ligne « IMPORTANT : LEFT HANDED »
            const comp = { P: ['7350006088148', '7350006084652'], D2: ['7350006088148', '7350006084652'],
              L: ['7350006088070', '7350006084157'], F: ['7350006088070', '7350006084157'], R: ['7350006088155', '7350006084157'] }[modeleFauteuil({ reference: ref, designation: des })] || [];
            for (const r of comp) {
              const c = (await pg.query(`SELECT designation, ref_fournisseur FROM catalogue WHERE regexp_replace(ref, '\\s', '', 'g')=$1 LIMIT 1`, [r])).rows[0];
              await pg.query(`INSERT INTO commandes_suede_lignes (commande_id, reference, ref_fournisseur, designation, quantite_commandee, prix_unitaire, ordre, options)
                  VALUES ($1,$2,$3,$4,$5,0,$6,$7)`, [id, r, c ? c.ref_fournisseur : null, (c && c.designation) || r, q, ordre++, JSON.stringify({ auto: 'gauche' })]);
            }
            await pg.query(`INSERT INTO commandes_suede_lignes (commande_id, reference, designation, quantite_commandee, prix_unitaire, ordre, options)
                VALUES ($1,NULL,'IMPORTANT : LEFT HANDED',1,0,$2,$3)`, [id, ordre++, JSON.stringify({ auto: 'gauche' })]);
          }
        }
      }
      await pg.query('UPDATE commandes_suede SET updated_at=NOW() WHERE id=$1', [id]);
      await pg.query('COMMIT');
      await histo(id, u, nouveau ? 'création depuis les éclatés' : 'ajout depuis les éclatés' + (revalider ? ' (validation annulée)' : ''),
        lignes.map(l => `${parseInt(l.quantite) || 1} × ${txt(l.reference) || txt(l.designation)}`).join(', ').slice(0, 300));
      res.json({ ok: true, id, numero_bc: numero, nouveau, revalider });
    } catch (e) { await pg.query('ROLLBACK').catch(() => {}); res.status(500).json({ error: e.message }); }
    finally { pg.release(); }
  });

  // Aperçu du devis Pennylane (PDF relayé par le serveur, pour l'afficher à côté du bon de commande)
  const _pdfCache = new Map();
  router.get('/commandes-suede-po/devis-pdf', async (req, res) => {
    try {
      const numero = String(req.query.numero || '').trim();
      if (!numero) return res.status(400).send('Numéro de devis manquant');
      if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.status(400).send('Pennylane non configuré');
      const c = _pdfCache.get(numero.toUpperCase());
      let buf = c && Date.now() - c.t < 10 * 60 * 1000 ? c.buf : null;
      if (!buf) {
        const r = await require('../scripts/sync-pennylane').lookupDocumentPennylane(numero);
        if (!r || !r.found) return res.status(404).send(`Devis ${numero} introuvable dans Pennylane`);
        if (!r.url_doc) return res.status(404).send('Pennylane ne fournit pas de PDF pour ce devis');
        const axios = require('axios');
        const d = await axios.get(r.url_doc, { responseType: 'arraybuffer', timeout: 25000, maxRedirects: 5, validateStatus: () => true,
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EloflexSAV/1.0)', Accept: 'application/pdf,*/*' } });
        buf = Buffer.from(d.data);
        if (buf.slice(0, 5).toString('latin1') !== '%PDF-') return res.status(502).send('Le document renvoyé par Pennylane n’est pas un PDF');
        _pdfCache.set(numero.toUpperCase(), { t: Date.now(), buf });
        if (_pdfCache.size > 30) _pdfCache.delete(_pdfCache.keys().next().value);
      }
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${numero.replace(/[^\w.\-]+/g, '_')}.pdf"`);
      res.send(buf);
    } catch (e) { res.status(500).send(e.message); }
  });

  // ── Correspondances Pennylane → Suède (lecture : tous ; écriture : admin / opérateur / droit écriture) ──
  router.get('/commandes-suede-po/correspondances', async (req, res) => {
    try {
      await assurerCorresp(db);
      res.json(await db.all(`SELECT id, modele, ref_pennylane, taille, refs_suede, commentaire, ordre, maj_par, maj_le
        FROM suede_correspondances ORDER BY ordre, id`));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.post('/commandes-suede-po/correspondances', adminOrOp, async (req, res) => {
    try {
      await assurerCorresp(db);
      const c = lireCorresp(req.body || {});
      if (c.erreur) return res.status(400).json({ error: c.erreur });
      const dbl = await db.get(`SELECT id FROM suede_correspondances WHERE upper(ref_pennylane)=$1 AND taille IS NOT DISTINCT FROM $2`, [c.ref, c.taille]);
      if (dbl) return res.status(409).json({ error: 'Cette référence Pennylane existe déjà pour cette taille.' });
      const o = await db.get('SELECT COALESCE(MAX(ordre),0)+10 AS o FROM suede_correspondances WHERE modele IS NOT DISTINCT FROM $1', [c.modele]);
      const r = await db.get(`INSERT INTO suede_correspondances (modele, ref_pennylane, taille, refs_suede, commentaire, ordre, maj_par, maj_le)
        VALUES ($1,$2,$3,$4,$5,$6,$7,NOW()) RETURNING *`, [c.modele, c.ref, c.taille, c.refs, c.com, o.o, nomU(res.locals.user)]);
      res.status(201).json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.put('/commandes-suede-po/correspondances/:cid', adminOrOp, async (req, res) => {
    try {
      await assurerCorresp(db);
      const c = lireCorresp(req.body || {});
      if (c.erreur) return res.status(400).json({ error: c.erreur });
      const dbl = await db.get(`SELECT id FROM suede_correspondances WHERE upper(ref_pennylane)=$1 AND taille IS NOT DISTINCT FROM $2 AND id<>$3`, [c.ref, c.taille, req.params.cid]);
      if (dbl) return res.status(409).json({ error: 'Cette référence Pennylane existe déjà pour cette taille.' });
      const r = await db.get(`UPDATE suede_correspondances SET modele=$2, ref_pennylane=$3, taille=$4, refs_suede=$5, commentaire=$6, maj_par=$7, maj_le=NOW()
        WHERE id=$1 RETURNING *`, [req.params.cid, c.modele, c.ref, c.taille, c.refs, c.com, nomU(res.locals.user)]);
      if (!r) return res.status(404).json({ error: 'Introuvable' });
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.delete('/commandes-suede-po/correspondances/:cid', adminOrOp, async (req, res) => {
    try {
      await assurerCorresp(db);
      await db.run('DELETE FROM suede_correspondances WHERE id=$1', [req.params.cid]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.get('/commandes-suede-po/:id', async (req, res) => {
    try {
      await assurer(db);
      const cs = await lire(db, req.params.id);
      if (!cs) return res.status(404).json({ error: 'Introuvable' });
      cs.pdfs = await db.all(`SELECT id, nom, taille, created_at FROM documents_signes WHERE objet='commande_suede' AND objet_id=$1 ORDER BY created_at DESC`, [cs.id]);
      cs.manques = manques(cs);
      res.json(cs);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/commandes-suede-po', adminOrOp, async (req, res) => {
    await assurer(db);
    const b = req.body || {};
    const pg = await db.pool.connect();
    try {
      await pg.query('BEGIN');
      const numero = txt(b.numero_bc, 60) || await prochainNumero(db);
      const existe = await pg.query('SELECT 1 FROM commandes_suede WHERE upper(numero_bc)=upper($1)', [numero]);
      if (existe.rows.length) { await pg.query('ROLLBACK'); return res.status(409).json({ error: `Le numéro ${numero} existe déjà.` }); }
      const { rows: [cs] } = await pg.query(`INSERT INTO commandes_suede (numero_bc, fournisseur, statut, etape, cree_par, date_commande)
        VALUES ($1,'Eloflex AB','En cours','brouillon',$2,CURRENT_DATE) RETURNING id`, [numero, nomU(res.locals.user)]);
      await ecrire(pg, cs.id, b);
      if (txt(b.devis_pennylane)) await pg.query('UPDATE commandes_suede SET devis_pennylane=$2 WHERE id=$1', [cs.id, txt(b.devis_pennylane, 60)]);
      await pg.query('COMMIT');
      await histo(cs.id, res.locals.user, txt(b.devis_pennylane) ? 'création depuis le devis Pennylane' : 'création', txt(b.devis_pennylane, 60));
      await memoriser(b).catch(() => {});
      res.status(201).json({ ok: true, id: cs.id, numero_bc: numero });
    } catch (e) { await pg.query('ROLLBACK').catch(() => {}); res.status(500).json({ error: e.message }); }
    finally { pg.release(); }
  });

  // Modification : possible tant que la commande n'est pas envoyée. Une commande validée qui est
  // modifiée repasse en brouillon (il faudra la revalider).
  router.put('/commandes-suede-po/:id', adminOrOp, async (req, res) => {
    await assurer(db);
    const b = req.body || {};
    const pg = await db.pool.connect();
    try {
      await pg.query('BEGIN');
      const { rows: [cs] } = await pg.query('SELECT id, etape FROM commandes_suede WHERE id=$1 FOR UPDATE', [req.params.id]);
      if (!cs) { await pg.query('ROLLBACK'); return res.status(404).json({ error: 'Introuvable' }); }
      if (!['brouillon', 'validee'].includes(cs.etape)) { await pg.query('ROLLBACK'); return res.status(409).json({ error: 'Commande déjà envoyée : elle ne peut plus être modifiée.' }); }
      await ecrire(pg, cs.id, b);
      if (b.devis_pennylane !== undefined) await pg.query('UPDATE commandes_suede SET devis_pennylane=$2 WHERE id=$1', [cs.id, txt(b.devis_pennylane, 60)]);
      // N° du bon modifiable tant qu'il n'est pas envoyé (unique)
      const nouveauNum = txt(b.numero_bc, 60);
      if (nouveauNum) {
        const ex = await pg.query('SELECT 1 FROM commandes_suede WHERE upper(numero_bc)=upper($1) AND id<>$2', [nouveauNum, cs.id]);
        if (ex.rows.length) { await pg.query('ROLLBACK'); return res.status(409).json({ error: `Le numéro ${nouveauNum} est déjà utilisé par un autre bon.` }); }
        await pg.query('UPDATE commandes_suede SET numero_bc=$2 WHERE id=$1', [cs.id, nouveauNum]);
      }
      if (cs.etape === 'validee') await pg.query(`UPDATE commandes_suede SET etape='brouillon', valide_par=NULL, valide_le=NULL WHERE id=$1`, [cs.id]);
      await pg.query('COMMIT');
      await histo(cs.id, res.locals.user, cs.etape === 'validee' ? 'modification (validation annulée)' : 'modification');
      await memoriser(b).catch(() => {});
      res.json({ ok: true, revalider: cs.etape === 'validee' });
    } catch (e) { await pg.query('ROLLBACK').catch(() => {}); res.status(500).json({ error: e.message }); }
    finally { pg.release(); }
  });

  router.post('/commandes-suede-po/:id/valider', async (req, res) => {
    try {
      await assurer(db);
      if (!estValidateur(res.locals.user, await listeValidateurs(db)))
        return res.status(403).json({ error: 'Validation réservée à Brice, Lyes, Frédéric ou Olivier.' });
      const cs = await lire(db, req.params.id);
      if (!cs) return res.status(404).json({ error: 'Introuvable' });
      if (cs.etape !== 'brouillon') return res.status(409).json({ error: 'Seul un brouillon peut être validé.' });
      const m = manques(cs);
      if (m.length) return res.status(400).json({ error: 'À compléter avant validation : ' + m.join(', ') + '.' });
      await db.run(`UPDATE commandes_suede SET etape='validee', valide_par=$2, valide_le=NOW(), updated_at=NOW() WHERE id=$1`, [cs.id, nomU(res.locals.user)]);
      await histo(cs.id, res.locals.user, 'validation');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Annulation (validateurs ou administrateur) : le bon reste visible, en lecture seule. Option : prévenir la Suède.
  router.post('/commandes-suede-po/:id/annuler', async (req, res) => {
    try {
      await assurer(db);
      const u = res.locals.user, b = req.body || {};
      if (u.role !== 'admin' && !estValidateur(u, await listeValidateurs(db))) return res.status(403).json({ error: 'Annulation réservée à Brice, Lyes, Frédéric ou Olivier.' });
      const cs = await db.get('SELECT * FROM commandes_suede WHERE id=$1', [req.params.id]);
      if (!cs) return res.status(404).json({ error: 'Introuvable' });
      if (cs.stock_integre) return res.status(409).json({ error: 'Commande déjà réceptionnée et intégrée au stock : elle ne peut plus être annulée.' });
      if (cs.etape === 'annulee') return res.status(409).json({ error: 'Commande déjà annulée.' });
      const motif = txt(b.motif, 500);
      const envoyee = !!cs.envoye_le;
      if (b.prevenir && envoyee) {
        await envoyerEmailPret({ to: TO_SUEDE, cc: CC_SAV, subject: `CANCELLED — Purchase order ${cs.numero_bc} — Eloflex France`,
          html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;max-width:620px"><p>Hello,</p>
            <p>Please <b>cancel</b> our purchase order <b>${esc(cs.numero_bc)}</b>${cs.reference_client ? ' (customer ref. ' + esc(cs.reference_client) + ')' : ''}.</p>
            ${motif ? `<p style="white-space:pre-wrap;border-left:4px solid #b42828;background:#fdf2f2;padding:10px 14px;border-radius:6px">${esc(motif)}</p>` : ''}
            <p>Could you please confirm the cancellation by e-mail?</p><p>Best regards,<br>${esc(nomU(u) || 'Eloflex France')}</p>
            <div style="margin-top:20px">${SIGNATURE_EMAIL_HTML()}</div></div>` });
      }
      await db.run(`UPDATE commandes_suede SET etape='annulee', statut='Annulée', annule_par=$2, annule_le=NOW(), annule_motif=$3, updated_at=NOW() WHERE id=$1`, [cs.id, nomU(u), motif]);
      await histo(cs.id, u, 'annulation' + (b.prevenir && envoyee ? ' (Suède prévenue)' : ''), motif);
      res.json({ ok: true, suede_prevenue: !!(b.prevenir && envoyee) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // Suppression définitive : administrateur uniquement (sauf commande déjà intégrée au stock)
  router.delete('/commandes-suede-po/:id', async (req, res) => {
    try {
      if ((res.locals.user || {}).role !== 'admin') return res.status(403).json({ error: 'Suppression réservée à l’administrateur.' });
      const cs = await db.get('SELECT id, stock_integre FROM commandes_suede WHERE id=$1', [req.params.id]);
      if (!cs) return res.status(404).json({ error: 'Introuvable' });
      if (cs.stock_integre) return res.status(409).json({ error: 'Impossible de supprimer : le stock a déjà été intégré pour cette commande.' });
      await db.run(`DELETE FROM documents_signes WHERE objet='commande_suede' AND objet_id=$1`, [cs.id]);
      await db.run('DELETE FROM commandes_suede WHERE id=$1', [cs.id]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/commandes-suede-po/:id/devalider', async (req, res) => {
    try {
      await assurer(db);
      if (!estValidateur(res.locals.user, await listeValidateurs(db)))
        return res.status(403).json({ error: 'Réservé à Brice, Lyes, Frédéric ou Olivier.' });
      const r = await db.get(`UPDATE commandes_suede SET etape='brouillon', valide_par=NULL, valide_le=NULL, updated_at=NOW()
        WHERE id=$1 AND etape='validee' RETURNING id`, [req.params.id]);
      if (!r) return res.status(409).json({ error: 'Commande non validée ou déjà envoyée.' });
      await histo(r.id, res.locals.user, 'validation annulée');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Envoi à la Suède : PDF (généré par le navigateur) en pièce jointe. { pdf, message, apercu }
  router.post('/commandes-suede-po/:id/envoyer', async (req, res) => {
    try {
      await assurer(db);
      const u = res.locals.user, b = req.body || {};
      const cs = await lire(db, req.params.id);
      if (!cs) return res.status(404).json({ error: 'Introuvable' });
      const renvoi = ['envoyee', 'expediee'].includes(cs.etape);
      if (cs.etape !== 'validee' && !renvoi) return res.status(409).json({ error: 'La commande doit être validée avant envoi.' });
      if (renvoi && !estValidateur(u, await listeValidateurs(db))) return res.status(403).json({ error: 'Renvoi réservé aux validateurs.' });
      const nbArt = cs.lignes.reduce((s, l) => s + (+l.quantite_commandee || 0), 0);
      const message = txt(b.message, 3000);
      const sujet = `Purchase order ${cs.numero_bc} — Eloflex France${cs.reference_client ? ' — Ref. ' + cs.reference_client : ''}${renvoi ? ' (resent)' : ''}`;
      const ligne = (k, v) => `<tr><td style="padding:7px 12px;border:1px solid #e5e7eb;background:#f8fafc;width:38%;color:#555">${k}</td><td style="padding:7px 12px;border:1px solid #e5e7eb;font-weight:600">${v}</td></tr>`;
      const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;color:#222;font-size:14px;line-height:1.55">
        <p>Hello,</p>
        <p>Please find attached our purchase order <b>${esc(cs.numero_bc)}</b> (${cs.lignes.length} line(s), ${nbArt} item(s)).</p>
        <table role="presentation" style="width:100%;border-collapse:collapse;margin:8px 0 14px">
          ${ligne('PO number', esc(cs.numero_bc))}
          ${cs.reference_client ? ligne('Customer order ref.', esc(cs.reference_client)) : ''}
          ${ligne('Deliver to', esc([cs.livraison_nom, cs.livraison_contact].filter(Boolean).join(' — ')) + '<br><span style="font-weight:400">' + esc(cs.livraison_adresse || '').replace(/\n/g, '<br>') + (cs.livraison_pays ? '<br>' + esc(cs.livraison_pays) : '') + '</span>')}
          ${ligne('Phone / e-mail', esc([cs.livraison_tel, cs.livraison_email].filter(Boolean).join(' / ')))}
          ${ligne('Approved by', esc(cs.valide_par || '—'))}
        </table>
        ${message ? `<p style="white-space:pre-wrap;border-left:4px solid #1F5C8C;background:#f2f5f8;padding:10px 14px;border-radius:6px">${esc(message)}</p>` : ''}
        <p>Could you please confirm by e-mail the <b>shipping date</b> and the <b>tracking number</b> (UPS / DSV)?</p>
        <p>Best regards,<br>${esc(nomU(u) || 'Eloflex France')}</p>
        <div style="margin-top:20px">${SIGNATURE_EMAIL_HTML()}</div></div>`;
      if (b.apercu) return res.json({ ok: true, apercu: true, to: TO_SUEDE, cc: CC_SAV, sujet, html });
      const pdf = String(b.pdf || '');
      if (!/^data:application\/pdf/.test(pdf)) return res.status(400).json({ error: 'PDF du bon de commande manquant' });
      const nomPdf = `${cs.numero_bc.replace(/[^\w.\-]+/g, '_')}.pdf`;
      // Copie cachée facultative (saisie à la main)
      const bccs = String(b.bcc || '').split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
      const mauvais = bccs.filter(x => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
      if (mauvais.length) return res.status(400).json({ error: 'Adresse de copie cachée invalide : ' + mauvais.join(', ') });
      await envoyerEmailPret({ to: TO_SUEDE, cc: CC_SAV, bcc: bccs.join(',') || undefined, subject: sujet, html, attachments: [{ name: nomPdf, content: pdf }] });
      await db.run(`UPDATE commandes_suede SET etape=CASE WHEN etape='validee' THEN 'envoyee' ELSE etape END, envoye_par=$2, envoye_le=NOW(), envoye_a=$3,
          date_commande=COALESCE(date_commande, CURRENT_DATE), updated_at=NOW() WHERE id=$1`, [cs.id, nomU(u), `${TO_SUEDE} (cc ${CC_SAV}${bccs.length ? ', cci ' + bccs.join(', ') : ''})`]);
      await db.run(`INSERT INTO documents_signes (objet, objet_id, nom, mime, taille, data, ajoute_par) VALUES ('commande_suede',$1,$2,'application/pdf',$3,$4,$5)`,
        [cs.id, nomPdf, Math.round(pdf.length * 0.75), pdf, (u && u.id) || null]);
      await histo(cs.id, u, renvoi ? 'renvoi à la Suède' : 'envoi à la Suède', TO_SUEDE + (bccs.length ? ' · cci ' + bccs.join(', ') : ''));
      res.json({ ok: true, to: TO_SUEDE, cc: CC_SAV });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Confirmation de la Suède : date d'expédition + transporteur + n° de suivi ; livraison
  router.post('/commandes-suede-po/:id/expedition', adminOrOp, async (req, res) => {
    try {
      await assurer(db);
      const b = req.body || {};
      const cs = await db.get('SELECT id, etape, stock_integre FROM commandes_suede WHERE id=$1', [req.params.id]);
      if (!cs) return res.status(404).json({ error: 'Introuvable' });
      if (cs.stock_integre) return res.status(409).json({ error: 'Commande déjà réceptionnée.' });
      if (cs.etape === 'annulee') return res.status(409).json({ error: 'Commande annulée.' });
      const dExp = ISO.test(String(b.date_expedition || '')) ? b.date_expedition : null;
      const dLiv = ISO.test(String(b.date_livraison || '')) ? b.date_livraison : null;
      const transp = txt(b.transporteur, 40), suivi = txt(b.num_suivi, 80);
      const etape = (['envoyee', 'expediee'].includes(cs.etape) && (dExp || suivi)) ? 'expediee' : cs.etape;
      await db.run(`UPDATE commandes_suede SET date_expedition=$2, transporteur=$3, num_suivi=$4, date_livraison=$5, etape=$6,
          statut=$7, updated_at=NOW() WHERE id=$1`,
        [cs.id, dExp, transp, suivi, dLiv, etape, dLiv ? 'Livrée' : (suivi ? 'En transit' : 'En cours')]);
      await histo(cs.id, res.locals.user, 'expédition / livraison', [dExp && 'expédiée ' + dExp, transp, suivi, dLiv && 'livrée ' + dLiv].filter(Boolean).join(' · '));
      res.json({ ok: true, etape });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // PDF envoyé (archive)
  router.get('/commandes-suede-po/:id/pdf/:docId', async (req, res) => {
    try {
      const d = await db.get(`SELECT nom, data FROM documents_signes WHERE id=$1 AND objet='commande_suede' AND objet_id=$2`, [req.params.docId, req.params.id]);
      if (!d) return res.status(404).json({ error: 'Introuvable' });
      const buf = Buffer.from(String(d.data).replace(/^data:[^,]*,/, ''), 'base64');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${String(d.nom).replace(/"/g, '')}"`);
      res.send(buf);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
module.exports.estValidateur = estValidateur;
module.exports.assurer = assurer;
module.exports.assurerCorresp = assurerCorresp;
