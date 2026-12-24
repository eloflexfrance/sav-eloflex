// server/commandes-tableur.js
// ─────────────────────────────────────────────────────────────────────────────
// « Test suivi commandes » : vue tableur (même principe que le fichier Excel de l'équipe).
// Lecture seule ici : les modifications passent par les routes existantes
// (POST /commandes, PUT /commandes/:id) pour garder tous les automatismes.
// ─────────────────────────────────────────────────────────────────────────────
module.exports = function monterCommandesTableur(router, { db, statutCommande, sendBrevoMail, mailCharte, signatureSav }) {
  const CHAMPS = `cmd.id, cmd.client_id, cmd.annee_onglet, cmd.groupe, cmd.distributeur_nom, cmd.modele, cmd.accessoire,
    cmd.bdc, cmd.date_commande, cmd.vf_order_id, cmd.client_final, cmd.client_final_type, cmd.cf_adresse, cmd.cf_ville,
    cmd.num_suivi, cmd.transporteur, cmd.date_livraison, cmd.num_serie, cmd.docs_fre, cmd.num_facture, cmd.num_facture_pennylane,
    cmd.invoice_se, cmd.informations, cmd.statut, cmd.num_bordereau, cmd.facture_paiement_statut, cmd.proforma, cmd.proforma_payee,
    cmd.modele_demo, cmd.type_fauteuil_demo, cmd.demo_duree_mois,
    (SELECT COUNT(*) FROM documents_signes ds WHERE ds.objet='commande' AND ds.objet_id=cmd.id)::int AS nb_confirmations, cmd.demo_rappel_date, cmd.demo_suivi_resultat, cmd.num_commande_distrib, cmd.pays, cmd.updated_at,
    c.nom AS client_nom, c.edi AS client_edi, c.tel AS client_tel, c.portable AS client_portable, c.email AS client_email,
    TRIM(CONCAT_WS(' - ', NULLIF(c.adresse,''), NULLIF(TRIM(CONCAT_WS(' ', c.cp, c.ville)),''))) AS client_adresse,
    (SELECT COUNT(*) FROM commande_notes n WHERE n.commande_id=cmd.id)::int AS notes_count, cmd.quantite,
    (SELECT json_agg(json_build_object('d', l.designation, 'r', l.reference, 'q', l.quantite) ORDER BY l.ordre, l.id)
       FROM commandes_lignes l WHERE l.commande_id=cmd.id) AS lignes_bdc`;

  const filtrePays = (res, conds, p) => {
    const userPays = (res.locals.user && res.locals.user.pays) || null;
    if (userPays) { p.push(userPays); conds.push(`(cmd.pays=$${p.length} OR cmd.pays IS NULL)`); }
  };
  // ── Articles d'une commande (une ligne par fauteuil / accessoire, avec sa quantité) ──
  // Source 1 : les lignes du bon de commande (import Pennylane / VosFactures).
  // Source 2 (commandes saisies à la main ou reprises du fichier Excel) : les cases Modèle et Accessoire,
  // découpées sur « + », « , », « - » et « ; » ; la quantité est lue dans « 2X … », « … x2 » ou « (x2) ».
  let _estFauteuil = null;
  try { _estFauteuil = require('../scripts/stock-bl-pennylane').estFauteuil; } catch (_) {}
  const FRAIS = /frais|\bport\b|livraison|exp[ée]dition|transport|shipping|\benvoi\b|colissimo|chronopost|remise|offert/i;
  const estChaise = (ref, des) => (_estFauteuil && _estFauteuil(ref, des)) || /^\s*(fauteuil|scooter)/i.test(des || '')
    || /eloflex\s+mod[eè]le|^\s*mod[eè]le\s+[a-z0-9+]{1,3}\b/i.test(des || '');
  // Un article est un fauteuil seulement si son CONTENU le dit (référence fauteuil, « Fauteuil … », « Eloflex F », « Modèle L2 », « F »…),
  // jamais à cause de sa place dans la case Modèle : beaucoup de commandes d'accessoires y portent « Batterie… », « Chargeur… ».
  const MOTS_ACCESSOIRE = /batterie|chargeur|c[âa]ble|manette|joystick|roue|pneu|chambre|bandage|accoudoir|manchette|garde[- ]?boue|support|visserie|vis\b|housse|coussin|dossier|assise|tissu|toile|sac|sacoche|repose|palette|plaque|plastique|ceinture|appui|t[êe]ti[èe]re|moteur|frein|fourche|kit|option|pi[èe]ce|adaptateur|rampe|cl[ée]|bo[îi]tier|carte|contr[ôo]leur|t[ée]lescopique|poign[ée]e/i;
  const NOM_MODELE = /^\s*(?:fauteuil\s+)?(?:eloflex\s+)?(?:mod[eè]le\s+)?(?:L2|L\+|L|R|F|P|D2|X|H2|H|C3|C|K|S1)(?=$|[\s(\-–,.])/i;
  const estFauteuilArticle = (ref, des) => {
    const d = String(des || '');
    if (_estFauteuil && _estFauteuil(ref, d)) return true;            // référence fauteuil connue / « Fauteuil … »
    if (/^\s*(fauteuil|scooter)/i.test(d) || NOM_MODELE.test(d)) return true;   // commence par « Fauteuil », « Eloflex F », « Modèle L2 », « F »…
    return /eloflex\s+mod[eè]le/i.test(d) && !MOTS_ACCESSOIRE.test(d);           // « … Eloflex modèle F » sauf « Batterie Eloflex modèle X »
  };
  const lireQte = (txt, defaut) => {
    let t = String(txt || '').replace(/\s+/g, ' ').trim(), q = null, m;
    if ((m = t.match(/^(\d{1,3})\s*[xX×*]\s*(.+)$/))) { q = +m[1]; t = m[2]; }
    else if ((m = t.match(/^(.+?)\s*\(?\s*[xX×*]\s*(\d{1,3})\s*\)?$/))) { q = +m[2]; t = m[1]; }
    else if ((m = t.match(/^(\d{1,3})\s+(.+)$/)) && +m[1] < 50 && !/^\d+\s*(cm|mm|pouces?|")/i.test(t)) { q = +m[1]; t = m[2]; }
    return { designation: t.trim(), quantite: q || defaut || 1 };
  };
  const decouper = s => String(s || '').replace(/_x000D_/g, ' ').split(/\s+\+\s*|\s*\+\s+|\+(?=\s*\d{1,3}\s*[xX×])|\s*[,;\n]\s*|\s+[-–]\s+|\s*\/\/+\s*/).map(x => x.trim()).filter(x => x && !/^-+$/.test(x));
  const articlesDe = r => {
    const L = Array.isArray(r.lignes_bdc) ? r.lignes_bdc : [];
    const out = [];
    if (L.length) {
      // Une ligne est un fauteuil si sa référence / désignation l'indique, ou si elle figure dans la case Modèle
      const nz = x => String(x || '').toLowerCase().replace(/\s*x\s*\d+\s*$/, '').replace(/\s+/g, ' ').trim();
      const mods = decouper(r.modele).map(nz);
      for (const l of L) {
        const d = String(l.d || '').trim(); if (!d) continue;
        if (FRAIS.test(d)) { out.push({ type: 'frais', designation: d, reference: l.r || '', quantite: parseInt(l.q) || 1 }); continue; }   // conservées, non affichées
        out.push({ type: estFauteuilArticle(l.r, d) ? 'fauteuil' : 'accessoire', designation: d, reference: l.r || '', quantite: parseInt(l.q) || 1 });
      }
      if (out.some(a => a.type !== 'frais')) return out;
      out.length = 0;
    }
    const mods = decouper(r.modele);
    mods.forEach((m, i) => { const a = lireQte(m, i === 0 && mods.length === 1 ? (parseInt(r.quantite) || 1) : 1);
      if (a.designation) out.push({ type: FRAIS.test(a.designation) ? 'frais' : estFauteuilArticle('', a.designation) ? 'fauteuil' : 'accessoire', designation: a.designation, quantite: a.quantite }); });
    decouper(r.accessoire).forEach(x => { const a = lireQte(x, 1); if (a.designation) out.push({ type: FRAIS.test(a.designation) ? 'frais' : 'accessoire', designation: a.designation, quantite: a.quantite }); });
    return out;
  };
  const avecStatut = r => { const o = { ...r, statut_calc: statutCommande(r), articles: articlesDe(r), a_lignes: Array.isArray(r.lignes_bdc) && r.lignes_bdc.length > 0 }; delete o.lignes_bdc; return o; };

  // Années disponibles (onglets en bas, comme les feuilles du fichier Excel)
  router.get('/commandes-tableur/annees', async (req, res) => {
    try {
      const conds = [], p = []; filtrePays(res, conds, p);
      const rows = await db.all(`SELECT COALESCE(cmd.annee_onglet, EXTRACT(YEAR FROM NULLIF(cmd.date_commande,'')::date)::int) AS annee, COUNT(*)::int AS n
        FROM commandes cmd ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} GROUP BY 1 ORDER BY 1 DESC NULLS LAST`, p);
      res.json(rows.filter(r => r.annee));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Une ligne (après modification)
  router.get('/commandes-tableur/ligne/:id', async (req, res) => {
    try {
      const r = await db.get(`SELECT ${CHAMPS} FROM commandes cmd LEFT JOIN clients c ON c.id=cmd.client_id WHERE cmd.id=$1`, [req.params.id]);
      if (!r) return res.status(404).json({ error: 'Commande introuvable' });
      res.json(avecStatut(r));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Toutes les lignes d'une année (sans pagination), ou seulement celles modifiées depuis ?depuis=ISO
  router.get('/commandes-tableur', async (req, res) => {
    try {
      const conds = [], p = [];
      filtrePays(res, conds, p);
      const annee = parseInt(req.query.annee) || new Date().getFullYear();
      p.push(annee);
      conds.push(`(cmd.annee_onglet=$${p.length} OR (cmd.annee_onglet IS NULL AND EXTRACT(YEAR FROM NULLIF(cmd.date_commande,'')::date)=$${p.length}))`);
      if (req.query.depuis) { p.push(req.query.depuis); conds.push(`cmd.updated_at > $${p.length}::timestamptz`); }
      const rows = await db.all(`SELECT ${CHAMPS} FROM commandes cmd LEFT JOIN clients c ON c.id=cmd.client_id
        WHERE ${conds.join(' AND ')} ORDER BY NULLIF(cmd.date_commande,'') ASC NULLS LAST, cmd.id ASC`, p);
      const maintenant = (await db.get('SELECT NOW() AS t')).t;
      res.json({ annee, maintenant, rows: rows.map(avecStatut) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Bon de commande Pennylane → distributeur, coordonnées, modèle / accessoires ──
  // Modèle : uniquement le(s) fauteuil(s) (neuf ou démo) ; Accessoires : les autres pièces « désignation xN » (frais exclus).
  router.get('/commandes-tableur/bdc', async (req, res) => {
    try {
      const numero = String(req.query.numero || '').trim();
      if (!numero) return res.status(400).json({ error: 'numero requis' });
      if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ configured: false });
      const { lookupDocumentPennylane } = require('../scripts/sync-pennylane');
      const { estFauteuil } = require('../scripts/stock-bl-pennylane');
      const r = await lookupDocumentPennylane(numero);
      if (!r || !r.found) return res.json({ configured: true, found: false, suggestions: (r && r.suggestions) || [] });
      const FRAIS = /frais|\bport\b|livraison|exp[ée]dition|transport|shipping|\benvoi\b|colissimo|chronopost|remise|offert/i;
      const chaise = l => estFauteuil(l.reference, l.designation) || /^\s*(fauteuil|scooter)/i.test(l.designation || '')
        || /eloflex\s+mod[eè]le|^\s*mod[eè]le\s+[a-z0-9+]{1,3}\b/i.test(l.designation || '');
      const lignes = (r.lignes || []).filter(l => (l.designation || '').trim());
      const fauteuils = lignes.filter(chaise), autres = lignes.filter(l => !chaise(l) && !FRAIS.test(l.designation || ''));
      const qte = l => ` x${parseInt(l.quantite) || 1}`;
      const modele = fauteuils.map(l => (l.designation || '').trim() + ((parseInt(l.quantite) || 1) > 1 ? qte(l) : '')).join(' + ');
      const accessoire = autres.map(l => (l.designation || '').trim() + qte(l)).join(', ');
      // Fiche distributeur de l'appli : par client Pennylane, sinon par nom
      let fiche = null;
      if (r.pl_customer_id) fiche = await db.get('SELECT id, nom FROM clients WHERE pl_customer_id=$1 ORDER BY id LIMIT 1', [String(r.pl_customer_id)]);
      if (!fiche && r.distributeur) fiche = await db.get('SELECT id, nom FROM clients WHERE LOWER(TRIM(nom))=LOWER(TRIM($1)) ORDER BY id LIMIT 1', [r.distributeur]);
      res.json({ configured: true, found: true, numero: r.numero, distributeur: r.distributeur, pl_customer_id: r.pl_customer_id,
        client: r.client || null, fiche, modele, accessoire, demo: !!(r.est_pret || r.modele_demo) && fauteuils.length > 0,
        fauteuil: fauteuils.length > 0, nb_lignes: lignes.length,
        lignes: lignes.map(l => ({ designation: String(l.designation || '').trim(), reference: l.reference || '', quantite: parseInt(l.quantite) || 1 })) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Complète la fiche distributeur avec les coordonnées Pennylane (uniquement les champs vides)
  router.post('/commandes-tableur/completer-fiche/:clientId', async (req, res) => {
    try {
      const b = req.body || {};
      const c = await db.get('SELECT id, email, tel, adresse, cp, ville, pl_customer_id FROM clients WHERE id=$1', [req.params.clientId]);
      if (!c) return res.status(404).json({ error: 'Fiche introuvable' });
      const sets = [], vals = [], faits = [];
      for (const k of ['email', 'tel', 'adresse', 'cp', 'ville', 'pl_customer_id']) {
        const v = String(b[k] || '').trim();
        if (v && !String(c[k] || '').trim()) { vals.push(v); sets.push(`${k}=$${vals.length}`); faits.push(k); }
      }
      if (sets.length) { vals.push(c.id); await db.run(`UPDATE clients SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length}`, vals); }
      res.json({ ok: true, completes: faits });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Documents à envoyer (Docs FR) : notice du modèle + documents pour le transport aérien ──
  const lireAerien = async () => { const p = await db.get("SELECT valeur FROM parametres WHERE cle='docs_transport_aerien'"); try { const l = JSON.parse((p && p.valeur) || '[]'); return Array.isArray(l) ? l : []; } catch (_) { return []; } };
  router.get('/commandes-docs', async (req, res) => {
    try {
      const modeles = await db.all(`SELECT id, nom, lien_notice FROM eclates_modeles WHERE COALESCE(lien_notice,'')<>'' ORDER BY nom`).catch(() => []);
      res.json({ modeles, aerien: await lireAerien() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.put('/commandes-docs/aerien', async (req, res) => {
    try {
      const u = res.locals.user || {};
      if (u.role !== 'admin' && (u.permissions || {}).commandes !== 'write') return res.status(403).json({ error: 'Droits insuffisants' });
      const l = (Array.isArray((req.body || {}).docs) ? req.body.docs : []).map(d => ({ nom: String(d.nom || '').trim().slice(0, 120), url: String(d.url || '').trim().slice(0, 600) }))
        .filter(d => d.nom && /^https?:\/\//i.test(d.url)).slice(0, 30);
      await db.run(`INSERT INTO parametres (cle, valeur) VALUES ('docs_transport_aerien', $1) ON CONFLICT (cle) DO UPDATE SET valeur=EXCLUDED.valeur`, [JSON.stringify(l)]);
      res.json({ ok: true, aerien: l });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.post('/commandes/:id/envoyer-docs', async (req, res) => {
    try {
      const u = res.locals.user || {};
      if (u.role !== 'admin' && (u.permissions || {}).commandes !== 'write') return res.status(403).json({ error: 'Droits insuffisants' });
      const b = req.body || {};
      const cmd = await db.get(`SELECT cmd.id, cmd.bdc, cmd.distributeur_nom, cmd.modele, c.email AS client_email FROM commandes cmd LEFT JOIN clients c ON c.id=cmd.client_id WHERE cmd.id=$1`, [req.params.id]);
      if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
      const dest = String(b.email || cmd.client_email || '').split(/[,;\s]+/).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)).slice(0, 5);
      if (!dest.length) return res.status(400).json({ error: 'Adresse e-mail du destinataire manquante' });
      const docs = (Array.isArray(b.docs) ? b.docs : []).map(d => ({ nom: String(d.nom || '').slice(0, 160), url: String(d.url || '') })).filter(d => d.nom && /^https?:\/\//i.test(d.url));
      if (!docs.length) return res.status(400).json({ error: 'Aucun document sélectionné' });
      const esc = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      const liste = docs.map(d => `<li style="margin:6px 0"><a href="${esc(d.url)}" style="color:#1F5C8C;font-weight:600">${esc(d.nom)}</a></li>`).join('');
      await sendBrevoMail({
        from: 'sav@eloflex.fr', fromName: 'Eloflex France — SAV', to: dest.join(','),
        subject: `Eloflex — Documents${b.modele_nom ? ' ' + b.modele_nom : ''}${cmd.bdc ? ' — commande ' + cmd.bdc : ''}`,
        html: mailCharte({ titre: 'Eloflex — Documents du fauteuil', signature: signatureSav(),
          corps: `<p>Bonjour,</p><p>Veuillez trouver ci-dessous les documents${b.modele_nom ? ' du <b>' + esc(b.modele_nom) + '</b>' : ''}${cmd.bdc ? ' (commande <b>' + esc(cmd.bdc) + '</b>)' : ''} : notice d'utilisation et documents nécessaires au transport aérien.</p>
            <ul style="padding-left:18px">${liste}</ul>
            <p style="font-size:13px;color:#555">Pour un voyage en avion, nous vous conseillons d'imprimer ces documents et de les présenter à la compagnie aérienne lors de la réservation et à l'enregistrement.</p>
            <p>Restant à votre disposition.<br>Bien cordialement</p>` }),
      });
      await db.run(`UPDATE commandes SET docs_fre='Oui', updated_at=NOW() WHERE id=$1`, [cmd.id]);
      try { await db.run('INSERT INTO commande_notes (commande_id, user_id, user_nom, texte) VALUES ($1,$2,$3,$4)',
        [cmd.id, u.id || null, u.nom || null, `📄 Documents envoyés à ${dest.join(', ')} : ${docs.map(d => d.nom).join(', ')}`]); } catch (_) {}
      res.json({ ok: true, envoye_a: dest });
    } catch (e) { res.status(500).json({ error: (e.response && e.response.data && e.response.data.message) || e.message }); }
  });

  // ── Rapprochement avec le fichier Excel de l'équipe (onglet d'une année) ──────────
  // LECTURE SEULE : compare chaque ligne du fichier aux commandes de l'appli (par n° de BDC)
  // et renvoie ce qu'il faudrait compléter / ce qui diffère / ce qui manque. L'application des
  // changements se fait ensuite depuis l'écran, ligne par ligne, via PUT /commandes/:id et POST /commandes.
  const COLS_XL = {
    'groupe': 'groupe', 'distributeur': 'distributeur_nom', 'modèle': 'modele', 'modele': 'modele', 'accessoire': 'accessoire',
    'bdc': 'bdc', 'date': 'date_commande', 'order': 'vf_order_id', 'client': 'client_final', 'n° suivi': 'num_suivi',
    'livraison': 'date_livraison', 'n° de série': 'num_serie', 'docs fre': 'docs_fre', 'facture': 'num_facture',
    'invoice se': 'invoice_se', 'informations': 'informations' };
  const COMPARES = ['groupe', 'modele', 'accessoire', 'date_commande', 'vf_order_id', 'client_final', 'num_suivi',
    'date_livraison', 'num_serie', 'docs_fre', 'num_facture', 'invoice_se', 'informations'];
  const isoDate = v => {
    if (v instanceof Date && !isNaN(v)) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const s = String(v || '').trim(); let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[0];
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/); if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
    return '';
  };
  const valXl = (k, v) => {
    if (v == null) return '';
    if (k === 'date_commande' || k === 'date_livraison') return isoDate(v);
    const s = String(v).replace(/_x000D_/g, '').replace(/\r/g, '').trim();
    if (/^-+$/.test(s)) return '';
    if (k === 'docs_fre') return /^(true|vrai|oui|1|x)$/i.test(s) ? 'Oui' : /^(false|faux|non|0)$/i.test(s) ? 'Non' : s;
    return s;
  };
  const normTxt = x => String(x == null ? '' : x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
  const egal = (k, a, b) => {
    if (k === 'date_commande' || k === 'date_livraison') return String(a || '').slice(0, 10) === String(b || '').slice(0, 10);
    if (['num_suivi', 'num_serie', 'num_facture', 'invoice_se', 'vf_order_id'].includes(k)) return normTxt(a).replace(/[\s\-]/g, '') === normTxt(b).replace(/[\s\-]/g, '');
    return normTxt(a) === normTxt(b);
  };
  // Jetons d'un n° de BDC saisi librement (« D3507+D3511 », « D-2026-09-60 / BC numéro BC/0541 »…)
  const jetons = s => {
    s = String(s || '').toUpperCase().replace(/D\s*-\s*(\d{4})/g, 'D-$1').replace(/D\s+(\d{4}-)/g, 'D-$1');
    return [...new Set((s.match(/[A-Z]{1,3}-\d{4}-\d{2}-\d+|BC\/\d+|[A-Z]{1,3}\d{3,}|\d{4,}/g) || []).map(t => t.replace(/^([A-Z]{1,3}-\d{4}-\d{2})-0*(\d+)$/, '$1-$2')))];
  };
  const nomCourt = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

  router.post('/commandes-tableur/rapprocher-excel', async (req, res) => {
    try {
      const b = req.body || {};
      const annee = parseInt(b.annee) || new Date().getFullYear();
      if (!b.fichier) return res.status(400).json({ error: 'Fichier manquant' });
      const XLSX = require('xlsx');
      const wb = XLSX.read(Buffer.from(String(b.fichier).replace(/^data:[^,]*,/, ''), 'base64'), { type: 'buffer', cellDates: true });
      const nomFeuille = wb.SheetNames.find(n => n.trim() === String(annee));
      if (!nomFeuille) return res.status(400).json({ error: `Onglet « ${annee} » introuvable dans le fichier (onglets : ${wb.SheetNames.join(', ')})` });
      const grille = XLSX.utils.sheet_to_json(wb.Sheets[nomFeuille], { header: 1, raw: true, defval: null });
      const entete = (grille[0] || []).map(h => String(h || '').trim().toLowerCase());
      const idx = {}; entete.forEach((h, i) => { if (COLS_XL[h] && idx[COLS_XL[h]] == null) idx[COLS_XL[h]] = i; });
      if (idx.bdc == null || idx.distributeur_nom == null) return res.status(400).json({ error: 'Colonnes « Bdc » et « Distributeur » introuvables sur la 1re ligne de l\'onglet' });
      const lignesXl = [];
      grille.slice(1).forEach((r, i) => {
        if (!r || !r.some(v => v != null && String(v).trim() !== '')) return;
        const x = { _ligne: i + 2 };
        for (const [k, col] of Object.entries(idx)) x[k] = valXl(k, r[col]);
        if (!x.distributeur_nom && !x.bdc) return;
        lignesXl.push(x);
      });

      const conds = [], p = []; filtrePays(res, conds, p); p.push(annee);
      conds.push(`(cmd.annee_onglet=$${p.length} OR (cmd.annee_onglet IS NULL AND EXTRACT(YEAR FROM NULLIF(cmd.date_commande,'')::date)=$${p.length}))`);
      const cmds = await db.all(`SELECT ${CHAMPS} FROM commandes cmd LEFT JOIN clients c ON c.id=cmd.client_id WHERE ${conds.join(' AND ')} ORDER BY cmd.id`, p);
      const parJeton = {};
      cmds.forEach(c => jetons(c.bdc).forEach(t => (parJeton[t] = parJeton[t] || []).push(c)));
      const pris = new Set();
      const choisir = (x, cands) => {
        cands = cands.filter(c => !pris.has(c.id));
        if (cands.length <= 1) return cands[0] || null;
        const nx = nomCourt(x.distributeur_nom);
        const score = c => (nomCourt(c.distributeur_nom || c.client_nom) === nx ? 4 : (nx && nomCourt(c.distributeur_nom || '').split(' ')[0] === nx.split(' ')[0] ? 2 : 0))
          + (x.num_serie && egal('num_serie', x.num_serie, c.num_serie) ? 3 : 0) + (x.date_commande && egal('date_commande', x.date_commande, c.date_commande) ? 1 : 0);
        return cands.sort((a, b2) => score(b2) - score(a))[0];
      };
      const completer = [], differents = [], absentes = []; let identiques = 0;
      for (const x of lignesXl) {
        let cmd = null;
        for (const t of jetons(x.bdc)) { if (parJeton[t]) { cmd = choisir(x, parJeton[t]); if (cmd) break; } }
        if (!cmd) { absentes.push({ ligne: x._ligne, excel: x }); continue; }
        pris.add(cmd.id);
        const aCompleter = {}, diff = {};
        for (const k of COMPARES) {
          if (idx[k] == null) continue;
          const vx = x[k];
          const vg = k === 'num_facture' ? (cmd.num_facture || cmd.num_facture_pennylane || '') : (k.startsWith('date_') ? String(cmd[k] || '').slice(0, 10) : (cmd[k] == null ? '' : String(cmd[k])));
          if (!vx || egal(k, vx, vg)) continue;
          if (!String(vg).trim()) aCompleter[k] = vx; else diff[k] = { excel: vx, appli: vg };
        }
        const base = { ligne: x._ligne, id: cmd.id, bdc: cmd.bdc, bdc_excel: x.bdc, distributeur: cmd.distributeur_nom };
        if (Object.keys(aCompleter).length) completer.push({ ...base, champs: aCompleter });
        if (Object.keys(diff).length) differents.push({ ...base, champs: diff });
        if (!Object.keys(aCompleter).length && !Object.keys(diff).length) identiques++;
      }
      // Fiche distributeur reconnue (nom identique) : la création d'une ligne absente n'est proposée que dans ce cas
      const clients = await db.all(`SELECT id, nom FROM clients`);
      const parNom = {}; clients.forEach(c => { const k = nomCourt(c.nom); if (k && !parNom[k]) parNom[k] = c; });
      absentes.forEach(a => { const f = parNom[nomCourt(a.excel.distributeur_nom)]; a.fiche = f ? { id: f.id, nom: f.nom } : null; });
      const seules = cmds.filter(c => !pris.has(c.id)).map(c => ({ id: c.id, bdc: c.bdc, distributeur: c.distributeur_nom, date_commande: c.date_commande }));
      res.json({ annee, feuille: nomFeuille, lignes_excel: lignesXl.length, commandes_appli: cmds.length,
        rapprochees: lignesXl.length - absentes.length, identiques, completer, differents, absentes, seules_appli: seules });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Devis / bons de commande Pennylane à importer (liste synchronisée dans la table devis) ──
  // Lecture seule : l'import lui-même passe par la recherche du n° dans Pennylane puis POST /commandes.
  router.get('/commandes-tableur/devis-pennylane', async (req, res) => {
    try {
      const annee = parseInt(req.query.annee) || new Date().getFullYear();
      const rows = await db.all(`SELECT id, numero, distributeur_nom, date_devis, montant, statut, doc_type, lignes FROM devis
        WHERE COALESCE(source,'')='pennylane' AND LEFT(COALESCE(date_devis,''),4)=$1 ORDER BY date_devis DESC, id DESC`, [String(annee)]);
      const cmds = await db.all(`SELECT id, bdc FROM commandes WHERE COALESCE(bdc,'')<>''`);
      const parJ = {}; cmds.forEach(c => jetons(c.bdc).forEach(t => { if (!parJ[t]) parJ[t] = c.id; }));
      const clients = await db.all(`SELECT id, nom FROM clients`);
      const fiches = new Set(clients.map(c => nomCourt(c.nom)).filter(Boolean));
      const FR = /frais|\bport\b|livraison|exp[ée]dition|transport|shipping|\benvoi\b|remise|offert/i;
      res.json(rows.map(d => {
        let L = d.lignes; if (typeof L === 'string') { try { L = JSON.parse(L); } catch (_) { L = []; } }
        const contenu = (Array.isArray(L) ? L : []).filter(l => l && l.nom && !FR.test(l.nom)).map(l => `${l.nom}${(parseInt(l.qte) || 1) > 1 ? ' ×' + l.qte : ''}`);
        const cmd = jetons(d.numero).map(t => parJ[t]).find(Boolean) || null;
        return { id: d.id, numero: d.numero, type: d.doc_type === 'bdc' ? 'BDC' : 'Devis', date: String(d.date_devis || '').slice(0, 10),
          distributeur: d.distributeur_nom, montant: d.montant != null ? Number(d.montant) : null, statut: d.statut,
          contenu, commande_id: cmd, fiche_connue: fiches.has(nomCourt(d.distributeur_nom)) };
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
