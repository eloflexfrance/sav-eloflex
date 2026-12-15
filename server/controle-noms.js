// server/controle-noms.js
// ─────────────────────────────────────────────────────────────────────────────
// Contrôle des noms : fiches Clients / Distributeurs et Demandes d'info ↔ clients Pennylane.
//  GET /admin/controle-noms        → JSON (synthèse + listes)
//  GET /admin/controle-noms.xlsx   → même rapport en Excel
// Rapprochement d'une fiche avec Pennylane, dans l'ordre : fiche liée (pl_customer_id), SIREN,
// e-mail commun, téléphone commun, adresse (CP + n° + mots de la rue), puis nom seul.
// Pour chaque rapprochement : nom identique ou non, et comparaison adresse / téléphone / e-mails.
// Lecture seule : aucune fiche n'est modifiée.
// ─────────────────────────────────────────────────────────────────────────────
const sa = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
const FORMES = /\b(SARL|SAS|SASU|EURL|SA|SNC|SCI|SELARL|SELAS|ETS|ETABLISSEMENTS?|STE|SOCIETE|GROUPE|LA|LE|LES|DE|DU|DES|ET|L|D|EI|CHEZ)\b/g;
const GENER = new Set(['MEDICAL', 'MEDICALE', 'MEDICAUX', 'PHARMACIE', 'SANTE', 'MATERIEL', 'SERVICE', 'SERVICES', 'ORTHOPEDIE', 'ORTHO', 'CONFORT',
  'DOMICILE', 'HOME', 'MAINTIEN', 'AUTONOMIE', 'MOBILITE', 'CENTRE', 'FRANCE', 'PLUS', 'DISTRIBUTION', 'HANDICAP', 'PHARMA', 'AGENCE', 'DISTRI', 'CLUB', 'DCM', 'BASTIDE']);
const nn = s => sa(s).replace(/[^A-Z0-9 ]/g, ' ').replace(FORMES, ' ').replace(/\s+/g, ' ').trim();
const coeur = s => nn(s).split(' ').filter(w => w && !GENER.has(w)).join(' ') || nn(s);
const compact = s => nn(s).replace(/ /g, '');
const emailsDe = (...v) => [...new Set(v.flat().filter(Boolean).join(' ').toLowerCase().split(/[\s,;]+/).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))];
const telN = v => { let d = String(v || '').replace(/\D/g, ''); if (d.startsWith('33') && d.length === 11) d = '0' + d.slice(2); return d.length >= 9 ? d.slice(-9) : ''; };
const cpN = v => { const d = String(v || '').replace(/\D/g, ''); return d.length === 4 ? '0' + d : d.slice(0, 5); };
const ABR = { AV: 'AVENUE', AVE: 'AVENUE', BD: 'BOULEVARD', BLD: 'BOULEVARD', R: 'RUE', CH: 'CHEMIN', RTE: 'ROUTE', PL: 'PLACE', IMP: 'IMPASSE', ST: 'SAINT', STE: 'SAINTE', ALL: 'ALLEE', FG: 'FAUBOURG', FBG: 'FAUBOURG' };
const STOPA = new Set(['DE', 'DU', 'DES', 'LA', 'LE', 'LES', 'L', 'D', 'ET', 'A', 'AU', 'AUX', 'BIS', 'TER', 'ZI', 'ZA', 'ZAC', 'ZONE', 'PARC', 'CEDEX', 'BP', 'CS']);
function adr(rue, cp, ville) {
  let s = sa(rue); if (cp) s = s.replace(cp, ' '); if (ville) s = s.replace(sa(ville), ' ');
  const t = s.replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).map(x => ABR[x] || x).filter(x => !STOPA.has(x));
  const numero = (t.find(x => /^\d{1,4}[A-Z]?$/.test(x)) || '').replace(/\D/g, '');
  return { numero, mots: new Set(t.filter(x => !/^\d+$/.test(x) && x.length > 2)) };
}
function memeAdresse(a, b) {
  if (!a.cp || a.cp !== b.cp || !a.adr.mots.size || !b.adr.mots.size) return false;
  const inter = [...a.adr.mots].filter(x => b.adr.mots.has(x)).length;
  return inter >= 1 && (!a.adr.numero || !b.adr.numero || a.adr.numero === b.adr.numero) && inter / Math.min(a.adr.mots.size, b.adr.mots.size) >= 0.5;
}
// Identique : mêmes lettres et chiffres (casse, accents, ponctuation et espaces ignorés)
const brut = s => sa(s).replace(/[^A-Z0-9]/g, '');
function nomsEgaux(a, b) { return brut(a) === brut(b); }
function nomsProches(a, b) {
  const xa = compact(a), xb = compact(b);
  if (xa && xb && (xa === xb || (Math.min(xa.length, xb.length) >= 6 && (xa.includes(xb) || xb.includes(xa))))) return true;
  const ca = coeur(a), cb = coeur(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  const A = new Set(ca.split(' ')), B = new Set(cb.split(' '));
  const inter = [...A].filter(x => B.has(x) && x.length > 2).length;
  return inter > 0 && inter / Math.min(A.size, B.size) >= 0.5;
}

module.exports = function monter(router, { db, adminOnly }) {
  async function rapport() {
    const { plApi, fetchAllPages } = require('../scripts/sync-pennylane');
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) throw new Error('Pennylane non configuré');
    const custs = await fetchAllPages(plApi(), '/customers', {}, 100, 300);
    const PL = custs.map(c => {
      const a = c.billing_address || c.address || c.headquarter_address || {};
      const cp = cpN(a.postal_code || a.zip_code || a.postcode);
      const rue = a.address || a.street_address || a.line1 || '';
      return {
        id: String(c.id), source_id: c.source_id ? String(c.source_id) : '', nom: (c.name || c.company_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || '').trim(),
        emails: emailsDe(c.emails || [], c.billing_email, c.email), tel: telN(c.phone || c.phone_number), cp, ville: (a.city || '').trim(), rue: String(rue).trim(),
        adr: adr(rue, cp, a.city), siren: String(c.reg_no || c.registration_number || c.siren || '').replace(/\D/g, '').slice(0, 9),
        particulier: (c.customer_type === 'individual') || (!c.name && !!(c.first_name || c.last_name)),
      };
    });
    const idx = { id: new Map(), siren: new Map(), email: new Map(), tel: new Map(), cp: new Map() };
    const add = (m, k, v) => { if (!k) return; if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
    for (const p of PL) {
      idx.id.set(p.id, p); if (p.source_id) idx.id.set(p.source_id, p);
      if (p.siren.length === 9) add(idx.siren, p.siren, p);
      p.emails.forEach(e => add(idx.email, e, p)); add(idx.tel, p.tel, p); add(idx.cp, p.cp, p);
    }
    const clients = await db.all(`SELECT id, nom, type, email, tel, portable, adresse, adresse2, cp, ville, siren, pl_customer_id FROM clients
      WHERE COALESCE(type,'') <> 'Particulier' ORDER BY nom`);
    const F = clients.map(c => {
      const cp = cpN(c.cp), rue = [c.adresse, c.adresse2].filter(Boolean).join(' ');
      return { ...c, _emails: emailsDe(c.email), _tels: [telN(c.tel), telN(c.portable)].filter(Boolean), _cp: cp, cp: cp, adr: adr(rue, cp, c.ville), _rue: rue, _siren: String(c.siren || '').replace(/\D/g, '').slice(0, 9) };
    });
    const unique = l => l && l.length ? [...new Set(l)] : [];
    const differences = [], nonTrouves = [];
    let identiques = 0;
    for (const f of F) {
      let p = null, base = '';
      if (f.pl_customer_id && idx.id.get(String(f.pl_customer_id))) { p = idx.id.get(String(f.pl_customer_id)); base = 'Fiche liée à Pennylane'; }
      const essai = (liste, lib) => {
        if (p) return;
        const l = unique(liste).filter(x => !x.particulier);
        if (!l.length) return;
        const choix = l.length === 1 ? l[0] : (l.find(x => nomsProches(x.nom, f.nom)) || null);
        if (choix) { p = choix; base = lib + (l.length > 1 ? ' (plusieurs clients Pennylane)' : ''); }
      };
      if (f._siren.length === 9) essai(idx.siren.get(f._siren), 'Même SIREN');
      essai(f._emails.flatMap(e => idx.email.get(e) || []), 'Même e-mail');
      essai(f._tels.flatMap(t => idx.tel.get(t) || []), 'Même téléphone');
      essai((idx.cp.get(f._cp) || []).filter(x => memeAdresse({ cp: f._cp, adr: f.adr }, x)), 'Même adresse');
      essai((idx.cp.get(f._cp) || []).filter(x => nomsProches(x.nom, f.nom)), 'Nom proche, même code postal');
      if (!p) { nonTrouves.push(f); continue; }
      const comp = {
        email: !f._emails.length || !p.emails.length ? '—' : (f._emails.some(e => p.emails.includes(e)) ? 'identique' : 'différent'),
        tel: !f._tels.length || !p.tel ? '—' : (f._tels.includes(p.tel) ? 'identique' : 'différent'),
        adresse: !f._rue || !p.rue ? '—' : (memeAdresse({ cp: f._cp, adr: f.adr }, p) ? 'identique' : (f._cp === p.cp ? 'différente (même CP)' : 'différente')),
      };
      if (nomsEgaux(f.nom, p.nom)) { identiques++; continue; }
      differences.push({
        client_id: f.id, nom_appli: f.nom, nom_pennylane: p.nom, pl_id: p.id, rapprochement: base, lien_pl: !!f.pl_customer_id,
        email: comp.email, tel: comp.tel, adresse: comp.adresse,
        appli_contact: [f.email, f.tel, [f._rue, f.cp, f.ville].filter(Boolean).join(' ')].filter(Boolean).join(' · '),
        pl_contact: [p.emails.join(', '), p.tel ? '0' + p.tel : '', [p.rue, p.cp, p.ville].filter(Boolean).join(' ')].filter(Boolean).join(' · '),
        niveau: nomsProches(f.nom, p.nom) ? 'Variante d’écriture' : 'Nom différent',
      });
    }
    // Demandes d'info : nom saisi ≠ fiche, ou demande sans fiche
    const di = await db.all(`SELECT di.client_id, di.distributeur_nom, c.nom AS client_nom, COUNT(*)::int AS nb, MAX(di.date_transmission) AS derniere
      FROM demandes_info di LEFT JOIN clients c ON c.id = di.client_id
      WHERE COALESCE(di.distributeur_nom,'') <> '' OR di.client_id IS NOT NULL
      GROUP BY di.client_id, di.distributeur_nom, c.nom ORDER BY COALESCE(c.nom, di.distributeur_nom)`);
    const diffPL = new Map(differences.map(d => [d.client_id, d]));
    const demandes = [];
    for (const d of di) {
      if (d.client_id) {
        const autreNom = d.distributeur_nom && !nomsEgaux(d.distributeur_nom, d.client_nom);
        const dp = diffPL.get(d.client_id);
        if (autreNom || dp) demandes.push({
          client_id: d.client_id, nom_demande: d.distributeur_nom || '', nom_fiche: d.client_nom || '', nom_pennylane: dp ? dp.nom_pennylane : '',
          nb: d.nb, derniere: d.derniere, constat: [autreNom ? 'Nom saisi dans la demande différent de la fiche' : '', dp ? 'Nom de la fiche différent de Pennylane' : ''].filter(Boolean).join(' ; '),
        });
      } else {
        const proche = F.find(f => nomsEgaux(f.nom, d.distributeur_nom)) || F.find(f => nomsProches(f.nom, d.distributeur_nom));
        demandes.push({ client_id: null, nom_demande: d.distributeur_nom, nom_fiche: proche ? proche.nom : '', nom_pennylane: '', nb: d.nb, derniere: d.derniere,
          constat: proche ? 'Demande non reliée à une fiche (fiche probable : ' + proche.nom + ')' : 'Demande non reliée à une fiche, aucune fiche trouvée' });
      }
    }
    return {
      genere_le: new Date().toISOString(),
      stats: { fiches: F.length, pennylane: PL.length, identiques, differences: differences.length,
        variantes: differences.filter(d => d.niveau !== 'Nom différent').length, non_trouves: nonTrouves.length, demandes: demandes.length },
      differences: differences.sort((a, b) => (a.niveau === b.niveau ? 0 : a.niveau === 'Nom différent' ? -1 : 1) || a.nom_appli.localeCompare(b.nom_appli)),
      non_trouves: nonTrouves.map(f => ({ client_id: f.id, nom: f.nom, email: f.email, tel: f.tel, adresse: [f._rue, f.cp, f.ville].filter(Boolean).join(' ') })),
      demandes,
    };
  }

  let _cache = null;
  async function rapportCache(forcer) {
    if (!forcer && _cache && Date.now() - _cache.t < 10 * 60 * 1000) return _cache.r;
    const r = await rapport(); _cache = { t: Date.now(), r }; return r;
  }
  router.get('/admin/controle-noms', adminOnly, async (req, res) => {
    try { res.json(await rapportCache(req.query.forcer === '1')); } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.get('/admin/controle-noms.xlsx', adminOnly, async (req, res) => {
    try {
      const r = await rapportCache(false);
      const XLSX = require('xlsx');
      const wb = XLSX.utils.book_new();
      const feuille = (rows, nom, larg) => { const ws = XLSX.utils.json_to_sheet(rows); ws['!cols'] = larg.map(w => ({ wch: w })); XLSX.utils.book_append_sheet(wb, ws, nom); };
      feuille([
        { Indicateur: 'Fiches clients / distributeurs contrôlées', Nombre: r.stats.fiches },
        { Indicateur: 'Clients Pennylane', Nombre: r.stats.pennylane },
        { Indicateur: 'Fiches au même nom que Pennylane', Nombre: r.stats.identiques },
        { Indicateur: 'Fiches au nom différent de Pennylane', Nombre: r.stats.differences },
        { Indicateur: '   dont simples variantes d’écriture', Nombre: r.stats.variantes },
        { Indicateur: 'Fiches non retrouvées dans Pennylane', Nombre: r.stats.non_trouves },
        { Indicateur: 'Demandes d’info à vérifier (nom)', Nombre: r.stats.demandes },
        { Indicateur: 'Rapport généré le', Nombre: new Date(r.genere_le).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }) },
      ], 'Synthèse', [45, 22]);
      feuille(r.differences.map(d => ({ 'N° fiche': d.client_id, 'Nom dans l’appli': d.nom_appli, 'Nom Pennylane': d.nom_pennylane, 'Écart': d.niveau,
        'Rapproché par': d.rapprochement, 'E-mail': d.email, 'Téléphone': d.tel, 'Adresse': d.adresse, 'Coordonnées appli': d.appli_contact, 'Coordonnées Pennylane': d.pl_contact, 'ID Pennylane': d.pl_id })),
        'Noms différents', [9, 34, 34, 18, 26, 11, 11, 18, 50, 50, 12]);
      feuille(r.non_trouves.map(f => ({ 'N° fiche': f.client_id, 'Nom': f.nom, 'E-mail': f.email || '', 'Téléphone': f.tel || '', 'Adresse': f.adresse })),
        'Absentes de Pennylane', [9, 38, 34, 16, 50]);
      feuille(r.demandes.map(d => ({ 'N° fiche': d.client_id || '', 'Nom dans la demande': d.nom_demande, 'Nom de la fiche': d.nom_fiche, 'Nom Pennylane': d.nom_pennylane,
        'Nb demandes': d.nb, 'Dernière demande': d.derniere ? String(d.derniere instanceof Date ? d.derniere.toISOString() : d.derniere).slice(0, 10) : '', 'Constat': d.constat })),
        'Demandes d’info', [9, 34, 34, 34, 11, 14, 60]);
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="Controle_noms_Pennylane_${new Date().toISOString().slice(0, 10)}.xlsx"`);
      res.send(buf);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
module.exports.outils = { nn, coeur, nomsEgaux, nomsProches, telN, emailsDe };
