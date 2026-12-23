// server/tarif-distributeurs.js
// ─────────────────────────────────────────────────────────────────────────────
// Tarif distributeurs interactif (repris du PDF « Tarifs distributeurs France » — édition septembre 2026).
// Les données du tarif (fauteuils, configurations, accessoires, pièces, conditions, photos) sont
// stockées en base (table tarifs, JSONB) ; la 1re fois, elles sont chargées depuis
// server/data/tarif-septembre-2026.json ; une nouvelle édition du fichier remplace automatiquement l'édition active. Chaque référence est reliée aux éclatés de l'appli
// (modèle / vue / repère) pour ouvrir directement la pièce sur le schéma.
// Accès : comptes ayant le module Éclatés (dont l'espace distributeur, en lecture).
// ─────────────────────────────────────────────────────────────────────────────
const fs = require('fs');
const path = require('path');

const FICHIER_INITIAL = path.join(__dirname, 'data', 'tarif-septembre-2026.json');
const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Fauteuil : on relie la référence de base (sans -E / -O / -W / -A) au modèle d'éclaté actuel (hors « Pre 2022 »)
// Offre de prêt (contrat-cadre de prêt) : prioritaire sur l'« offre d'essai » imprimée dans le tarif PDF
const OFFRE_PRET = {
 "titre": "Fauteuils Eloflex France — offre de prêt (essai)",
 "note": "Conditions de l’offre de prêt en vigueur : elles remplacent l’« offre d’essai » imprimée dans le tarif PDF. Non valable sur les accessoires.",
 "lignes": [
  "Prêt à usage gratuit (commodat, articles 1875 à 1891 du Code civil) : Eloflex reste propriétaire du fauteuil. Réservé aux essais patients supervisés par un ergothérapeute.",
  "Formalités : contrat-cadre de prêt signé une fois, puis un bon de prêt signé pour chaque fauteuil (il vaut état des lieux à la livraison).",
  "Essai court : 15 à 30 jours calendaires maximum à compter de la livraison, sauf prolongation écrite.",
  "Prêt long terme (3 mois minimum, renouvelable) : réservé aux partenaires sélectionnés ; matériel maintenu en état « quasi neuf », au moins un essai patient par mois en moyenne, bilan trimestriel des essais.",
  "Expédition aux frais d’Eloflex (sauf mention contraire du bon de prêt). Conserver le carton d’origine et les mousses pendant toute la durée du prêt.",
  "Retour : confirmer d’abord par e-mail le bon état général du fauteuil, puis le retourner dans son carton d’origine avec les mousses, dans le délai prévu (7 jours calendaires après la notification de fin de prêt).",
  "Frais de retour : 50 € HT par fauteuil ; + 90 € HT si le carton d’origine et/ou les mousses manquent (140 € HT au total).",
  "Remise en état (main d’œuvre et pièces) à la charge du distributeur avant chaque nouvel essai et avant le retour ; l’usure normale n’est pas facturée. Dommages importants, perte ou vol : selon le contrat-cadre de prêt (devis de réparation ou valeur du matériel).",
  "Rachat possible à tout moment sur proposition du distributeur : prix fixé au jour de la vente, bon de commande et facture distincts."
 ]
};
// Largeurs d'assise proposées (cases à cocher) quand la fiche ne donne qu'une plage
const TAILLES_MODELE = { H2: [48, 52, 55, 60] };
const MODELES_EN_PLUS = ['H2', 'L2'];   // modèles absents du PDF mais repris dans le tarif interactif (avec leur éclaté)
const refBase = r => String(r || '').toUpperCase().replace(/-[A-Z0-9]+$/, '').replace(/[^0-9]/g, '');

// Photos HD des accessoires (site eloflex.fr), par nom d'accessoire ; prioritaires sur les vignettes du PDF
const FICHIER_PHOTOS_ACC = path.join(__dirname, 'data', 'tarif-photos-accessoires.json');
let _photosAcc;
const photosAcc = () => { if (_photosAcc === undefined) { try { _photosAcc = JSON.parse(fs.readFileSync(FICHIER_PHOTOS_ACC, 'utf8')); } catch (_) { _photosAcc = {}; } } return _photosAcc; };
// Modèle H : retiré du tarif PDF de septembre 2026 mais conservé dans les modèles hors LPP (données et prix de juillet 2026)
const FICHIER_MODELE_H = path.join(__dirname, 'data', 'tarif-modele-H.json');
let _modeleH;
const modeleH = () => { if (_modeleH === undefined) { try { _modeleH = JSON.parse(fs.readFileSync(FICHIER_MODELE_H, 'utf8')); } catch (_) { _modeleH = null; } } return _modeleH; };
let _initial;
const initial = () => { if (_initial === undefined) { try { _initial = JSON.parse(fs.readFileSync(FICHIER_INITIAL, 'utf8')); } catch (_) { _initial = null; } } return _initial; };
let _ok = false;
async function assurer(db) {
  if (_ok) return;
  await db.run(`CREATE TABLE IF NOT EXISTS tarifs (
    id SERIAL PRIMARY KEY, nom TEXT, edition TEXT, data JSONB NOT NULL, actif BOOLEAN DEFAULT TRUE,
    importe_par TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`);
  // Nouvelle édition livrée avec l'appli (fichier JSON) : chargée une seule fois, elle devient le tarif actif.
  // Les photos de pièces ajoutées depuis la page Tarif (références absentes du catalogue) sont reprises par référence.
  const f = initial();
  if (f && f.edition) {
    const deja = await db.get('SELECT id FROM tarifs WHERE edition = $1 LIMIT 1', [f.edition]);
    if (!deja) {
      const d = JSON.parse(JSON.stringify(f));
      const prec = await db.get('SELECT data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (prec) {
        const pd = typeof prec.data === 'string' ? JSON.parse(prec.data) : prec.data;
        const photos = {}; (pd.pieces || []).forEach(p => { if (p.photo) photos[norm(p.ref)] = p.photo; });
        (d.pieces || []).forEach(p => { if (!p.photo && photos[norm(p.ref)]) p.photo = photos[norm(p.ref)]; });
      }
      await db.run('UPDATE tarifs SET actif=FALSE WHERE actif');
      await db.run(`INSERT INTO tarifs (nom, edition, data, actif, importe_par) VALUES ($1,$2,$3,TRUE,$4)`,
        [d.titre || 'Tarifs distributeurs France', f.edition, JSON.stringify(d), 'PDF Tarifs_Distributeurs_Eloflex ' + f.edition]);
    }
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

// Mentions légales (déménagement du siège à Malakoff, déc. 2026) : appliquées une fois au tarif en base,
// partout où l'ancienne adresse ou l'ancien pied des conditions apparaissent.
const PIED_LEGAL = ['Eloflex France SAS – 40 Avenue Augustin Dumont – 92240 Malakoff – Tél. : 09 67 66 51 29 - Mail : info@eloflex.fr - www.eloflex.fr',
  'EUID : FR7501.100749134 – N° Siren - 100 749 134 – N° Siret : 10074913400027 – Immatriculation au R.C.S Nanterre – TVA intracommunautaire : FR70100749134'];
const ANCIENNE_ADR = /102,? avenue des Champs[ -][EÉ]lys[ée]es[\s,–—-]*75008\s*(Paris|PARIS)/gi;
function majMentionsLegales(d) {
  let change = false;
  const fix = o => {
    if (Array.isArray(o)) return o.map(fix);
    if (o && typeof o === 'object') { for (const k of Object.keys(o)) o[k] = fix(o[k]); return o; }
    if (typeof o === 'string') {
      const n = o.replace(/Siège social : 102 avenue des Champs[^\n]*\nN° Siren[^\n]*FR70100749134/g, PIED_LEGAL.join('\n'))
        .replace(ANCIENNE_ADR, '40 Avenue Augustin Dumont - 92240 Malakoff')
        .replace(/R\.C\.S Paris/g, 'R.C.S Nanterre');   // siège à Malakoff : greffe de Nanterre
      if (n !== o) change = true;
      return n;
    }
    return o;
  };
  fix(d);
  if (Array.isArray(d.cgv_pied) && d.cgv_pied.some(l => /Siren|Siège social|R\.C\.S Paris/i.test(l)) && d.cgv_pied.join('\n') !== PIED_LEGAL.join('\n')) { d.cgv_pied = PIED_LEGAL.slice(); change = true; }
  return change;
}

module.exports = function monterTarif(router, { db, adminOnly }) {
  router.get('/tarif', async (req, res) => {
    try {
      await assurer(db);
      const t = await db.get('SELECT id, nom, edition, data, created_at FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (!t) return res.status(404).json({ error: 'Aucun tarif chargé' });
      const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
      if (majMentionsLegales(d)) await db.run('UPDATE tarifs SET data=$1 WHERE id=$2', [JSON.stringify(d), t.id]);   // une seule fois
      // CGV mises en forme (sections, paragraphes, listes) : reprises du fichier si le tarif en base est plus ancien
      // Fiches de mesure (FDM) : accessoires compatibles par modèle, équipements de série à choisir
      if (!d.fdm) { const f = initial(); if (f && f.fdm) d.fdm = f.fdm; }
      if (!d.cgv_sections) { const f = initial(); if (f && f.cgv_sections) { d.cgv_sections = f.cgv_sections; d.cgv_pied = f.cgv_pied; } }
      { const ph = photosAcc(); (d.accessoires || []).forEach(x => { const k = ph[x.nom] ? x.nom : Object.keys(ph).find(n => String(x.nom || '').startsWith(n)); if (k) x.photo = ph[k]; }); }
      // Photos importées depuis la page Tarif (prioritaires) : accessoires par nom, fauteuils sans éclaté par code
      { const pa = d.photos_acc || {}; (d.accessoires || []).forEach(x => { if (pa[x.nom]) x.photo = pa[x.nom]; }); }
      // Mention de validité reformulée (aussi pour le tarif déjà en base)
      if (/^Tarifs non contractuels, en vigueur au (\d{2})\/(\d{2})\/(\d{4})/.test(d.validite || '')) {
        const [, j, mo, a] = /(\d{2})\/(\d{2})\/(\d{4})/.exec(d.validite);
        const mois = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'][+mo - 1];
        d.validite = `Tarifs en vigueur au ${+j === 1 ? '1er' : +j} ${mois} ${a}, communiqués à titre indicatif et susceptibles d’évoluer. Photos non contractuelles.`;
      }
      if (!d.essai_perso) { d.essai = OFFRE_PRET.lignes; d.essai_titre = OFFRE_PRET.titre; d.essai_note = OFFRE_PRET.note; }   // sauf si modifiée depuis la page
      if (modeleH() && !(d.modeles || []).some(m => m.code === 'H')) {
        const i = (d.modeles || []).findIndex(m => m.code === 'X');
        d.modeles.splice(i >= 0 ? i + 1 : d.modeles.length, 0, JSON.parse(JSON.stringify(modeleH())));
      }
      (d.modeles || []).forEach(m => { if (TAILLES_MODELE[m.code] && !m.tailles) m.tailles = TAILLES_MODELE[m.code]; });
      // Modèles d'éclatés repris dans le tarif : ceux du tarif (par référence, hors « Pre 2022 ») + modèles complémentaires
      const mods = await db.all(`SELECT id, nom, slug, ref_modele, caracteristiques, lien_web, updated_at FROM eclates_modeles WHERE nom NOT ILIKE '%pre 2022%'`).catch(() => []);
      const parRef = {};
      mods.forEach(m => { const k = refBase(m.ref_modele); if (k && !parRef[k]) parRef[k] = { id: m.id, nom: m.nom, lien_web: m.lien_web || null, v: m.updated_at ? new Date(m.updated_at).getTime() : 0 }; });
      const parNom = code => { const x = mods.find(y => new RegExp('\\b' + code + '$', 'i').test(String(y.nom).trim())); return x ? { id: x.id, nom: x.nom, lien_web: x.lien_web || null, v: x.updated_at ? new Date(x.updated_at).getTime() : 0 } : null; };
      (d.modeles || []).forEach(m => { m.eclate = parRef[refBase(m.ref)] || parRef[refBase(String(m.ref || '').replace(/-\d+$/, ''))] || parNom(m.code) || null; if (m.eclate) { m.photo = `/api/eclates/${m.eclate.id}/photo?v=${m.eclate.v || 0}`; delete m.eclate.v; } else if ((d.photos_mod || {})[m.code]) m.photo = d.photos_mod[m.code]; });   // photo fond blanc des éclatés
      // Libellé : « équipements de série » → « Nouvelle nomenclature CPAM » (aussi pour un tarif déjà en base)
      (d.modeles || []).forEach(m => (m.configs || []).forEach(c => { c.designation = String(c.designation || '').replace(/[ée]quipements de s[ée]rie/i, 'Nouvelle nomenclature CPAM'); }));
      // Références Suède (tableau « Correspondances réf. » de Commande Suède) : taille de série (45 cm, 43 cm pour le R)
      try { await require('./commandes-suede-po').assurerCorresp(db); } catch (_) {}   // table + corrections ponctuelles
      const corr = await db.all('SELECT ref_pennylane, taille, refs_suede, commentaire FROM suede_correspondances').catch(() => []);
      const cle = x => String(x || '').toUpperCase().replace(/\s+/g, ' ').trim();
      (d.modeles || []).forEach(m => (m.configs || []).forEach(c => {
        const r = cle(c.ref); if (!/-[EOWA]$/.test(r)) return;
        const lignes = corr.filter(x => cle(x.ref_pennylane) === r);
        const l = lignes.find(x => x.taille == null) || lignes.find(x => +x.taille === 45) || lignes.find(x => +x.taille === 43)
          || lignes.sort((a, b) => (+a.taille || 99) - (+b.taille || 99))[0];
        if (!l) return;
        const t = l.taille != null ? +l.taille : ((/size (\d{2}) cm/i.exec(l.commentaire || '') || [])[1] || null);
        c.ref_suede = String(l.refs_suede).replace(/\s*\+\s*/g, ' + '); c.taille_suede = t ? +t : null;
        c.tailles_suede = lignes.filter(x => x.taille != null).map(x => `${x.taille} cm : ${x.refs_suede}`).join(' · ') || null;
        // Références Suède par taille d'assise : lignes « -O / -W / -A » (taille renseignée) ou « -E 48 » (taille dans la réf.)
        const parTaille = {};
        lignes.filter(x => x.taille != null).forEach(x => { parTaille[+x.taille] = String(x.refs_suede).replace(/\s*\+\s*/g, ' + '); });
        corr.forEach(x => { const m2 = /^(.*\S)\s+(\d{2})$/.exec(cle(x.ref_pennylane)); if (m2 && m2[1] === r && x.taille == null) parTaille[+m2[2]] = String(x.refs_suede).replace(/\s*\+\s*/g, ' + '); });
        if (Object.keys(parTaille).length) c.suede_tailles = parTaille;
      }));
      (d.modeles || []).forEach(m => { if (m.eclate && m.eclate.lien_web) m.lien_web = m.eclate.lien_web; });
      // Modèles hors tarif PDF ajoutés à la demande : H2 et L2 (prix du catalogue de l'appli)
      const cat = await db.all(`SELECT ref, designation, pxht, prix_public_ttc FROM catalogue WHERE designation ILIKE '%fauteuil%'`).catch(() => []);
      for (const code of MODELES_EN_PLUS) {
        if ((d.modeles || []).some(m => m.code === code)) continue;
        const m = mods.find(x => new RegExp('\\b' + code + '$', 'i').test(String(x.nom).trim()));
        if (!m) continue;
        const base = refBase(m.ref_modele);
        const fauteuils = cat.filter(c => (base && refBase(c.ref) === base) || new RegExp('mod[eè]le\\s+' + code + '\\b', 'i').test(c.designation || ''));
        let car = m.caracteristiques; try { if (typeof car === 'string') car = JSON.parse(car); } catch (_) { car = null; }
        (d.modeles = d.modeles || []).push({ code, nom: 'Modèle ' + code, lpp: false, hors_tarif: true, classe: 'Hors tarif ' + String(t.edition || '').toLowerCase(), ref: m.ref_modele || '',
          photo: `/api/eclates/${m.id}/photo?v=${m.updated_at ? new Date(m.updated_at).getTime() : 0}`, atouts: [], equipements: [],
          caracteristiques: (car && Array.isArray(car.specs) ? car.specs : []).filter(x => Array.isArray(x) && x.length >= 2).map(x => [String(x[0]), String(x[1])]),
          configs: fauteuils.length ? fauteuils.map(c => ({ designation: c.designation, ref: c.ref, lppr: null, prix_ht: c.pxht != null ? +c.pxht : null, prix_public: c.prix_public_ttc != null ? +c.prix_public_ttc : ((d.fdm && d.fdm[code] && d.fdm[code].plv) || null) }))
            : [{ designation: 'Modèle ' + code, ref: m.ref_modele || '', lppr: null, prix_ht: null, prix_public: null }],
          eclate: { id: m.id, nom: m.nom }, lien_web: m.lien_web || null });
      }
      const inclus = new Set((d.modeles || []).map(m => m.eclate && m.eclate.id).filter(Boolean));
      const ecl = await emplacements(db, inclus);
      const refs = new Set();
      (d.modeles || []).forEach(m => (m.configs || []).forEach(c => refs.add(norm(c.ref))));
      (d.accessoires || []).forEach(a => (a.variantes || []).forEach(v => refs.add(norm(v.ref))));
      (d.pieces || []).forEach(p => refs.add(norm(p.ref)));
      const eclates = {};
      refs.forEach(r => { if (ecl[r]) eclates[r] = ecl[r]; });
      // Photos des pièces : photo propre au tarif, sinon photo de l'article du catalogue (servie par /tarif/image/:ref)
      const avecImg = new Set((await db.all(`SELECT regexp_replace(UPPER(ref),'[^A-Z0-9]','','g') AS r FROM catalogue WHERE image_data IS NOT NULL AND image_data <> ''`).catch(() => [])).map(x => x.r));
      (d.pieces || []).forEach(p => { if (!p.photo && avecImg.has(norm(p.ref))) p.img = `/api/tarif/image/${encodeURIComponent(p.ref)}`; });
      // Accessoire ajouté sans photo : photo de l'article du catalogue (1re variante qui en a une)
      (d.accessoires || []).forEach(x => { if (x.photo) return; const v = (x.variantes || []).find(v => avecImg.has(norm(v.ref))); if (v) x.photo = `/api/tarif/image/${encodeURIComponent(v.ref)}`; });
      res.json({ id: t.id, nom: t.nom, edition: t.edition, maj: t.created_at, ...d, eclates });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Modification rapide d'un prix depuis la page Tarif : toutes les lignes du tarif qui portent la référence
  // + (si demandé) l'article du catalogue de même référence (prix distributeur HT ou prix public TTC).
  // Droit requis : écriture sur les éclatés / le catalogue (contrôlé par le middleware des modules).
  router.put('/tarif/prix', async (req, res) => {
    try {
      await assurer(db);
      const b = req.body || {};
      const r = norm(b.ref), champ = b.champ === 'pub' ? 'pub' : 'ht';
      const val = b.valeur === '' || b.valeur == null ? null : Math.round(parseFloat(String(b.valeur).replace(',', '.')) * 100) / 100;
      if (!r) return res.status(400).json({ error: 'Référence manquante' });
      if (val != null && (!isFinite(val) || val < 0)) return res.status(400).json({ error: 'Prix invalide' });
      const t = await db.get('SELECT id, data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (!t) return res.status(404).json({ error: 'Aucun tarif chargé' });
      const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
      let n = 0, avant = null;
      const maj = (o, k) => { if (avant == null) avant = o[k]; o[k] = val; n++; };
      (d.modeles || []).forEach(m => (m.configs || []).forEach(c => { if (norm(c.ref) === r) maj(c, champ === 'ht' ? 'prix_ht' : (m.lpp ? 'plv' : 'prix_public')); }));
      (d.accessoires || []).forEach(a => (a.variantes || []).forEach(v => { if (norm(v.ref) === r) maj(v, champ === 'ht' ? 'prix_ht' : 'prix_public'); }));
      (d.pieces || []).forEach(p => { if (norm(p.ref) === r) maj(p, champ === 'ht' ? 'prix_ht' : 'prix_ttc'); });
      const u = res.locals.user || {};
      if (n) {
        d.modifications = (d.modifications || []).concat([{ ref: b.ref, champ, avant, apres: val, par: u.nom || u.email || null, le: new Date().toISOString() }]).slice(-500);
        await db.run('UPDATE tarifs SET data=$2 WHERE id=$1', [t.id, JSON.stringify(d)]);
      }
      let cat = 0;
      if (b.repercuter !== false) {
        const col = champ === 'ht' ? 'pxht' : 'prix_public_ttc';
        if (champ === 'ht' && val == null) { /* pxht obligatoire : on ne vide pas le prix d'un article */ }
        else {
          const rows = await db.all(`UPDATE catalogue SET ${col}=$2, updated_at=NOW() WHERE regexp_replace(UPPER(ref),'[^A-Z0-9]','','g')=$1 RETURNING id`, [r, val]);
          cat = rows.length;
        }
      }
      res.json({ ok: true, tarif: n, catalogue: cat });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Comparaison des prix du tarif actif avec les articles du catalogue (même référence)
  const prixTarif = d => {
    const out = new Map();
    const add = (ref, des, ht, ttc) => { const r = norm(ref); if (!r || out.has(r)) return; out.set(r, { ref, designation: des, ht: ht == null ? null : +ht, ttc: ttc == null ? null : +ttc }); };
    (d.modeles || []).forEach(m => (m.configs || []).forEach(c => add(c.ref, c.designation, c.prix_ht, m.lpp ? c.plv : c.prix_public)));
    (d.accessoires || []).forEach(a => (a.variantes || []).forEach(v => add(v.ref, a.nom + (v.modeles ? ' — ' + v.modeles : ''), v.prix_ht, v.prix_public)));
    (d.pieces || []).forEach(p => add(p.ref, p.designation, p.prix_ht, p.prix_ttc));
    return out;
  };
  const differe = (a, b) => a != null && (b == null || Math.abs(+a - +b) > 0.005);
  async function ecartsCatalogue() {
    const t = await db.get('SELECT data, edition FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
    if (!t) return null;
    const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
    const tp = prixTarif(d);
    const cat = await db.all(`SELECT id, ref, designation, pxht, prix_public_ttc, regexp_replace(UPPER(ref),'[^A-Z0-9]','','g') AS r FROM catalogue`);
    const parRef = {}; cat.forEach(c => { (parRef[c.r] = parRef[c.r] || []).push(c); });
    const ecarts = [], absents = [];
    tp.forEach((x, r) => {
      const cs = parRef[r];
      if (!cs) { absents.push(x); return; }
      const c = cs[0];
      const dHt = differe(x.ht, c.pxht), dTtc = differe(x.ttc, c.prix_public_ttc);
      if (dHt || dTtc) ecarts.push({ ...x, cat_designation: c.designation, cat_ht: c.pxht == null ? null : +c.pxht, cat_ttc: c.prix_public_ttc == null ? null : +c.prix_public_ttc, d_ht: dHt, d_ttc: dTtc, articles: cs.length });
    });
    return { edition: t.edition, tp, ecarts, absents };
  }
  router.get('/tarif/ecarts-catalogue', async (req, res) => {
    try {
      await assurer(db);
      const u = res.locals.user || {};
      if (u.role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      const e = await ecartsCatalogue();
      if (!e) return res.status(404).json({ error: 'Aucun tarif chargé' });
      res.json({ edition: e.edition, ecarts: e.ecarts, absents: e.absents });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });
  // Application au catalogue des prix du tarif pour les références choisies (administrateur) :
  // les valeurs sont relues dans le tarif actif, jamais prises dans la requête.
  router.post('/tarif/appliquer-catalogue', adminOnly, async (req, res) => {
    try {
      await assurer(db);
      const refs = new Set((Array.isArray((req.body || {}).refs) ? req.body.refs : []).map(norm).filter(Boolean));
      if (!refs.size) return res.status(400).json({ error: 'Aucune référence choisie' });
      const e = await ecartsCatalogue();
      if (!e) return res.status(404).json({ error: 'Aucun tarif chargé' });
      let articles = 0, refsMaj = 0;
      for (const x of e.ecarts) {
        const r = norm(x.ref); if (!refs.has(r)) continue;
        const sets = [], vals = [r];
        if (x.d_ht && x.ht != null) { vals.push(x.ht); sets.push(`pxht=$${vals.length}`); }
        if (x.d_ttc && x.ttc != null) { vals.push(x.ttc); sets.push(`prix_public_ttc=$${vals.length}`); }
        if (!sets.length) continue;
        const rows = await db.all(`UPDATE catalogue SET ${sets.join(', ')}, updated_at=NOW() WHERE regexp_replace(UPPER(ref),'[^A-Z0-9]','','g')=$1 RETURNING id`, vals);
        articles += rows.length; if (rows.length) refsMaj++;
      }
      res.json({ ok: true, references: refsMaj, articles });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // Photo d'une pièce (article du catalogue), accessible aussi depuis l'espace distributeur
  router.get('/tarif/image/:ref', async (req, res) => {
    try {
      const row = await db.get(`SELECT image_data FROM catalogue WHERE regexp_replace(UPPER(ref),'[^A-Z0-9]','','g')=$1 AND image_data IS NOT NULL AND image_data <> '' LIMIT 1`, [norm(req.params.ref)]);
      const m = row && String(row.image_data).match(/^data:([^;]+);base64,(.*)$/);
      if (!m) return res.status(404).send('Pas d’image');
      res.set('Content-Type', m[1]); res.set('Cache-Control', 'private, max-age=300');
      res.send(Buffer.from(m[2], 'base64'));
    } catch (e) { res.status(500).send('Erreur image'); }
  });
  // Ajout / remplacement de la photo d'une pièce depuis la page Tarif : enregistrée sur l'article du catalogue
  // (donc visible partout dans l'appli) ; si la référence n'est pas au catalogue, gardée dans le tarif.
  router.post('/tarif/image', async (req, res) => {
    try {
      await assurer(db);
      const u = res.locals.user || {};
      if (u.role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      const b = req.body || {}, r = norm(b.ref), data = String(b.data || '');
      if (data && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data)) return res.status(400).json({ error: 'Image invalide' });
      if (data.length > 3 * 1024 * 1024) return res.status(400).json({ error: 'Image trop lourde (3 Mo max)' });
      // Photo d'un fauteuil : photo de l'éclaté (visible partout), sinon gardée dans le tarif
      // Photo d'un accessoire : gardée dans le tarif, prioritaire sur la photo livrée avec l'appli
      if (b.cible === 'fauteuil' || b.cible === 'accessoire') {
        const t = await db.get('SELECT id, data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
        if (b.cible === 'fauteuil' && parseInt(b.eclate_id)) {
          const e = await db.get('UPDATE eclates_modeles SET photo=$1, updated_at=NOW() WHERE id=$2 RETURNING id', [data || null, parseInt(b.eclate_id)]);
          return res.json({ ok: true, eclate: e ? 1 : 0 });
        }
        if (!t) return res.status(404).json({ error: 'Aucun tarif chargé' });
        const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
        const cle = String(b.cible === 'fauteuil' ? b.code : b.nom || '').slice(0, 120);
        if (!cle) return res.status(400).json({ error: 'Article manquant' });
        const champ = b.cible === 'fauteuil' ? 'photos_mod' : 'photos_acc';
        d[champ] = d[champ] || {};
        if (data) d[champ][cle] = data; else delete d[champ][cle];
        await db.run('UPDATE tarifs SET data=$2 WHERE id=$1', [t.id, JSON.stringify(d)]);
        return res.json({ ok: true, tarif: 1 });
      }
      if (!r) return res.status(400).json({ error: 'Référence manquante' });
      const rows = await db.all(`UPDATE catalogue SET image_data=$2, updated_at=NOW() WHERE regexp_replace(UPPER(ref),'[^A-Z0-9]','','g')=$1 RETURNING id`, [r, data || null]);
      let tarif = 0;
      const t = await db.get('SELECT id, data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (t) {
        const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
        (d.pieces || []).forEach(p => { if (norm(p.ref) === r) { if (rows.length || !data) delete p.photo; else p.photo = data; tarif++; } });
        if (tarif) await db.run('UPDATE tarifs SET data=$2 WHERE id=$1', [t.id, JSON.stringify(d)]);
      }
      res.json({ ok: true, catalogue: rows.length, tarif });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Ajout / suppression d'articles dans le tarif actif (accessoires, pièces détachées) ──
  const prixOk = v => { if (v === '' || v == null) return null; const n = Math.round(parseFloat(String(v).replace(',', '.')) * 100) / 100; return isFinite(n) && n >= 0 ? n : null; };
  const txt = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  router.post('/tarif/article', async (req, res) => {
    try {
      await assurer(db);
      const u = res.locals.user || {};
      if (u.role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      const b = req.body || {};
      const t = await db.get('SELECT id, data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (!t) return res.status(404).json({ error: 'Aucun tarif chargé' });
      const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
      const ref = txt(b.ref, 40);
      if (!ref) return res.status(400).json({ error: 'Référence obligatoire' });
      const existe = r => (d.pieces || []).some(p => norm(p.ref) === norm(r)) || (d.accessoires || []).some(a => (a.variantes || []).some(v => norm(v.ref) === norm(r)));
      if (existe(ref)) return res.status(400).json({ error: `La référence ${ref} figure déjà dans le tarif` });
      const qui = u.nom || u.email || null, le = new Date().toISOString();
      if (b.type === 'piece') {
        const designation = txt(b.designation, 200), categorie = txt(b.categorie, 60);
        if (!designation || !categorie) return res.status(400).json({ error: 'Catégorie et désignation obligatoires' });
        (d.pieces = d.pieces || []).push({ categorie, designation, ref, prix_ht: prixOk(b.prix_ht), prix_ttc: prixOk(b.prix_ttc), ajoute: { par: qui, le } });
      } else if (b.type === 'accessoire') {
        const nom = txt(b.nom, 120);
        if (!nom) return res.status(400).json({ error: 'Nom de l’accessoire obligatoire' });
        const v = { modeles: txt(b.modeles, 80) || 'Tous', ref, prix_ht: prixOk(b.prix_ht), prix_public: prixOk(b.prix_public), lppr: txt(b.lppr, 40) || null, unite: txt(b.unite, 30) || null, ajoute: { par: qui, le } };
        let a = (d.accessoires || []).find(x => x.nom === nom);
        if (a) a.variantes = (a.variantes || []).concat([v]);
        else (d.accessoires = d.accessoires || []).push({ nom, photo: null, groupe: b.groupe === 'Gamme Ease' ? 'Gamme Ease' : 'Accessoires',
          description: String(b.description || '').split('\n').map(x => x.replace(/^[•\-\s]+/, '').trim()).filter(Boolean).slice(0, 8).map(x => x.slice(0, 160)), variantes: [v], ajoute: { par: qui, le } });
      } else return res.status(400).json({ error: 'Type inconnu' });
      d.modifications = (d.modifications || []).concat([{ ref, champ: 'ajout ' + b.type, avant: null, apres: null, par: qui, le }]).slice(-500);
      await db.run('UPDATE tarifs SET data=$2 WHERE id=$1', [t.id, JSON.stringify(d)]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // Recherche dans le catalogue de l'appli (ajout d'un article au tarif) : par référence ou désignation
  router.get('/tarif/recherche-catalogue', async (req, res) => {
    try {
      const u = res.locals.user || {};
      if (u.role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      const brute = String(req.query.q || '').replace(/[\u00a0\u202f\t\r\n]+/g, ' ').trim().slice(0, 60);
      if (brute.length < 2) return res.json([]);
      const compact = brute.replace(/[\s.\-_/]+/g, '');
      const mots = brute.split(/\s+/).filter(Boolean).slice(0, 5);
      const conds = mots.map((_, i) => `(designation ILIKE $${i + 2} OR ref ILIKE $${i + 2} OR COALESCE(ref_fournisseur,'') ILIKE $${i + 2})`).join(' AND ');
      const rows = await db.all(`SELECT ref, designation, pxht, prix_public_ttc, (image_data IS NOT NULL AND image_data <> '') AS has_image
        FROM catalogue WHERE (regexp_replace(COALESCE(ref,''),'[\\s.\\-_/]','','g') ILIKE $1 OR regexp_replace(COALESCE(ref_fournisseur,''),'[\\s.\\-_/]','','g') ILIKE $1 OR (${conds}))
        ORDER BY (regexp_replace(COALESCE(ref,''),'[\\s.\\-_/]','','g') ILIKE $1) DESC, COALESCE(en_sommeil,false), ref LIMIT 15`,
        [`%${compact}%`, ...mots.map(m => `%${m}%`)]);
      const t = await db.get('SELECT data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      const d = t ? (typeof t.data === 'string' ? JSON.parse(t.data) : t.data) : {};
      const dans = new Set([...(d.pieces || []).map(p => norm(p.ref)), ...(d.accessoires || []).flatMap(a => (a.variantes || []).map(v => norm(v.ref)))]);
      res.json(rows.map(r => ({ ref: r.ref, designation: r.designation, pxht: r.pxht == null ? null : +r.pxht, prix_public_ttc: r.prix_public_ttc == null ? null : +r.prix_public_ttc, has_image: !!r.has_image, au_tarif: dans.has(norm(r.ref)) })));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // Renommer un accessoire (nom + description) ou une catégorie de pièces détachées
  router.post('/tarif/renommer', async (req, res) => {
    try {
      await assurer(db);
      const u = res.locals.user || {};
      if (u.role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      const b = req.body || {}, ancien = String(b.ancien || ''), nouveau = String(b.nouveau || '').trim().slice(0, 120);
      if (!ancien || !nouveau) return res.status(400).json({ error: 'Nom obligatoire' });
      const t = await db.get('SELECT id, data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (!t) return res.status(404).json({ error: 'Aucun tarif chargé' });
      const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
      let n = 0;
      if (b.type === 'categorie') {
        (d.pieces || []).forEach(p => { if (p.categorie === ancien) { p.categorie = nouveau; n++; } });
      } else {
        const a = (d.accessoires || []).find(x => x.nom === ancien);
        if (!a) return res.status(404).json({ error: 'Accessoire introuvable' });
        if (nouveau !== ancien && (d.accessoires || []).some(x => x.nom === nouveau)) return res.status(400).json({ error: `Un accessoire « ${nouveau} » existe déjà` });
        if (nouveau !== ancien) {
          // la photo suit l'accessoire (photo importée, sinon photo livrée avec l'appli)
          d.photos_acc = d.photos_acc || {};
          const ph = photosAcc(), k = ph[ancien] ? ancien : Object.keys(ph).find(x => ancien.startsWith(x));
          if (d.photos_acc[ancien]) { d.photos_acc[nouveau] = d.photos_acc[ancien]; delete d.photos_acc[ancien]; }
          else if (k) d.photos_acc[nouveau] = ph[k];
          a.nom = nouveau;
        }
        if (Array.isArray(b.description)) a.description = b.description.map(x => String(x).replace(/^[•\-\s]+/, '').trim().slice(0, 160)).filter(Boolean).slice(0, 8);
        if (b.groupe === 'Gamme Ease' || b.groupe === 'Accessoires') a.groupe = b.groupe;
        n = 1;
      }
      if (!n) return res.status(404).json({ error: 'Rien à renommer' });
      d.modifications = (d.modifications || []).concat([{ ref: ancien, champ: 'renommage ' + (b.type || 'accessoire'), avant: ancien, apres: nouveau, par: u.nom || u.email || null, le: new Date().toISOString() }]).slice(-500);
      await db.run('UPDATE tarifs SET data=$2 WHERE id=$1', [t.id, JSON.stringify(d)]);
      res.json({ ok: true, n });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // Ordre d'affichage : accessoires (avec leur rubrique) ou pièces détachées (catégories + lignes, par référence)
  router.post('/tarif/ordre', async (req, res) => {
    try {
      await assurer(db);
      const u = res.locals.user || {};
      if (u.role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      const b = req.body || {}, ordre = Array.isArray(b.ordre) ? b.ordre.slice(0, 2000) : [];
      const t = await db.get('SELECT id, data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (!t) return res.status(404).json({ error: 'Aucun tarif chargé' });
      const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
      const trier = (liste, cle, rang) => { const pos = new Map(rang.map((k, i) => [k, i])); return liste.map((x, i) => [x, pos.has(cle(x)) ? pos.get(cle(x)) : 1e6 + i]).sort((a, b) => a[1] - b[1]).map(x => x[0]); };
      if (b.type === 'accessoires') {
        const grp = new Map(ordre.filter(o => o && o.nom).map(o => [String(o.nom), o.groupe]));
        d.accessoires = trier(d.accessoires || [], a => a.nom, ordre.map(o => String((o && o.nom) || '')));
        (d.accessoires || []).forEach(a => { const g = grp.get(a.nom); if (g === 'Gamme Ease' || g === 'Accessoires') a.groupe = g; });
      } else if (b.type === 'pieces') {
        const cat = new Map(ordre.filter(o => o && o.ref).map(o => [norm(o.ref), o.categorie]));
        d.pieces = trier(d.pieces || [], p => norm(p.ref), ordre.map(o => norm(o && o.ref)));
        (d.pieces || []).forEach(p => { const c = cat.get(norm(p.ref)); if (c) p.categorie = String(c).slice(0, 60); });
      } else return res.status(400).json({ error: 'Type inconnu' });
      await db.run('UPDATE tarifs SET data=$2 WHERE id=$1', [t.id, JSON.stringify(d)]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // Modification des conditions (informations, offre de prêt / d'essai, CGV, pied de page)
  router.post('/tarif/conditions', async (req, res) => {
    try {
      await assurer(db);
      const u = res.locals.user || {};
      if (u.role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      const b = req.body || {};
      const t = await db.get('SELECT id, data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (!t) return res.status(404).json({ error: 'Aucun tarif chargé' });
      const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
      const tx = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
      const lignes = (v, n, m) => (Array.isArray(v) ? v : []).map(x => tx(x, m)).filter(Boolean).slice(0, n);
      d.mentions = tx(b.mentions, 1500); d.validite = tx(b.validite, 600); d.contact = tx(b.contact, 400);
      d.essai_titre = tx(b.essai_titre, 200); d.essai_note = tx(b.essai_note, 400); d.essai = lignes(b.essai, 40, 1200); d.essai_perso = true;
      d.cgv_titre = tx(b.cgv_titre, 120);
      d.cgv_sections = (Array.isArray(b.cgv_sections) ? b.cgv_sections : []).slice(0, 40).map(sec => ({ titre: tx(sec && sec.titre, 160),
        p: (Array.isArray(sec && sec.p) ? sec.p : []).slice(0, 60).map(x => typeof x === 'string' ? tx(x, 3000) : { liste: lignes(x && x.liste, 40, 600) }).filter(x => typeof x === 'string' ? x : x.liste.length) }))
        .filter(sec => sec.titre || sec.p.length);
      d.cgv_pied = lignes(b.cgv_pied, 10, 400);
      d.modifications = (d.modifications || []).concat([{ ref: '', champ: 'conditions', avant: null, apres: null, par: u.nom || u.email || null, le: new Date().toISOString() }]).slice(-500);
      await db.run('UPDATE tarifs SET data=$2 WHERE id=$1', [t.id, JSON.stringify(d)]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.post('/tarif/article/supprimer', async (req, res) => {
    try {
      await assurer(db);
      const u = res.locals.user || {};
      if (u.role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      const b = req.body || {}, r = norm(b.ref);
      if (!r) return res.status(400).json({ error: 'Référence manquante' });
      const t = await db.get('SELECT id, data FROM tarifs WHERE actif ORDER BY id DESC LIMIT 1');
      if (!t) return res.status(404).json({ error: 'Aucun tarif chargé' });
      const d = typeof t.data === 'string' ? JSON.parse(t.data) : t.data;
      let n = 0;
      if (b.type === 'piece') { const avant = (d.pieces || []).length; d.pieces = (d.pieces || []).filter(p => norm(p.ref) !== r); n = avant - d.pieces.length; }
      else {
        (d.accessoires || []).forEach(a => { const avant = (a.variantes || []).length; a.variantes = (a.variantes || []).filter(v => norm(v.ref) !== r); n += avant - a.variantes.length; });
        d.accessoires = (d.accessoires || []).filter(a => (a.variantes || []).length);
      }
      if (!n) return res.status(404).json({ error: 'Référence introuvable dans le tarif' });
      d.modifications = (d.modifications || []).concat([{ ref: b.ref, champ: 'suppression ' + (b.type || ''), avant: null, apres: null, par: u.nom || u.email || null, le: new Date().toISOString() }]).slice(-500);
      await db.run('UPDATE tarifs SET data=$2 WHERE id=$1', [t.id, JSON.stringify(d)]);
      res.json({ ok: true, supprimes: n });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Empreintes des fichiers HTML exportés (contrôle d'authenticité) ──
  // À l'export, le navigateur calcule l'empreinte SHA-256 du fichier et l'enregistre ici AVANT le téléchargement.
  // « Vérifier un fichier » recalcule l'empreinte d'un fichier reçu : connue = conforme, inconnue = modifié.
  const tExports = async () => { await db.run(`CREATE TABLE IF NOT EXISTS tarif_exports (
      id SERIAL PRIMARY KEY, empreinte TEXT UNIQUE NOT NULL, code TEXT, edition TEXT, avec_eclates BOOLEAN,
      taille INTEGER, destinataire TEXT, cree_par TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`); };
  router.post('/tarif/exports', async (req, res) => {
    try {
      const u = res.locals.user || {};
      if (u.role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      await tExports();
      const b = req.body || {};
      const emp = String(b.empreinte || '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(emp)) return res.status(400).json({ error: 'Empreinte invalide' });
      const r = await db.get(`INSERT INTO tarif_exports (empreinte, code, edition, avec_eclates, taille, destinataire, cree_par)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (empreinte) DO UPDATE SET code=EXCLUDED.code RETURNING id, created_at`,
        [emp, String(b.code || '').slice(0, 30), String(b.edition || '').slice(0, 60), !!b.avec_eclates, parseInt(b.taille) || null,
         String(b.destinataire || '').slice(0, 200) || null, u.nom || u.email || null]);
      res.json({ ok: true, id: r.id, le: r.created_at });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.get('/tarif/exports', async (req, res) => {
    try {
      if ((res.locals.user || {}).role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      await tExports();
      res.json(await db.all('SELECT id, code, edition, avec_eclates, taille, destinataire, cree_par, created_at FROM tarif_exports ORDER BY id DESC LIMIT 50'));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.post('/tarif/verifier', async (req, res) => {
    try {
      if ((res.locals.user || {}).role === 'distributeur') return res.status(403).json({ error: 'Non autorisé' });
      await tExports();
      const b = req.body || {};
      const emp = String(b.empreinte || '').toLowerCase(), code = String(b.code || '').trim().toUpperCase();
      const ok = await db.get('SELECT id, code, edition, avec_eclates, destinataire, cree_par, created_at FROM tarif_exports WHERE empreinte=$1', [emp]);
      if (ok) return res.json({ statut: ok.code && code && ok.code !== code ? 'modifie' : 'conforme', export: ok });
      const orig = code ? await db.get('SELECT id, code, edition, avec_eclates, destinataire, cree_par, created_at FROM tarif_exports WHERE UPPER(code)=$1', [code]) : null;
      res.json({ statut: orig ? 'modifie' : 'inconnu', export: orig || null });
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
