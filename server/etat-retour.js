// server/etat-retour.js
// ─────────────────────────────────────────────────────────────────────────────
// Retour d'un fauteuil (démo, prêt, transfert vers Eloflex) : confirmation d'état par le distributeur.
//  • « Demander la confirmation » : e-mail au distributeur (bon état général, carton d'origine + mousses,
//    accessoires) — date de la demande enregistrée ;
//  • sa réponse (mail glissé depuis Outlook .msg/.eml, PDF, photo, capture collée ou texte) est archivée
//    sur le transfert / le prêt (table documents_signes) et marque « état confirmé le … ».
// Même principe que la confirmation des commandes (Suivi commandes).
// ─────────────────────────────────────────────────────────────────────────────
const conf = require('./commande-confirmations');
const pretRetour = require('./pret-retour');   // prêt ↔ transfert de retour : confirmation partagée
const OBJ = {
  transferts: { table: 'transferts_fauteuils', objet: 'transfert_etat' },
  prets:      { table: 'prets',                objet: 'pret_etat' },
};
const esc = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fr = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v instanceof Date ? v.toISOString() : String(v || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };

let _ok = false;
async function assurer(db) {
  if (_ok) return;
  await conf.assurer(db);
  for (const o of Object.values(OBJ)) {
    await db.run(`ALTER TABLE ${o.table} ADD COLUMN IF NOT EXISTS etat_demande_at TIMESTAMPTZ`);
    await db.run(`ALTER TABLE ${o.table} ADD COLUMN IF NOT EXISTS etat_demande_a TEXT`);
    await db.run(`ALTER TABLE ${o.table} ADD COLUMN IF NOT EXISTS etat_confirme_at TIMESTAMPTZ`);
  }
  _ok = true;
}

// Texte de la demande (commun au mail dédié et au mail d'enlèvement DSV)
function paragrapheDemande() {
  return `<p><b>Merci de nous confirmer par retour de ce mail</b> que :</p>
    <ul style="margin-top:0">
      <li>le fauteuil est en <b>bon état général</b> (pas de choc, de casse ni de pièce manquante) ;</li>
      <li>il est remis dans son <b>carton d'origine avec ses mousses de protection</b> ;</li>
      <li>ses <b>accessoires</b> sont joints (chargeur, et le cas échéant batterie supplémentaire, accessoires prêtés…).</li>
    </ul>
    <p>Si un élément manque ou est abîmé, merci de nous le signaler (des photos sont les bienvenues).</p>`;
}

// Infos du distributeur et du fauteuil concernés
async function contexte(db, prefix, id) {
  if (prefix === 'transferts') {
    const t = await db.get(`SELECT tr.*, f.modele, f.serie, cd.nom AS dep_nom, cd.email AS dep_email, cd.contact AS dep_contact,
        ca.nom AS arr_nom, ca.email AS arr_email, ca.contact AS arr_contact
      FROM transferts_fauteuils tr LEFT JOIN fauteuils f ON f.id=tr.fauteuil_id
      LEFT JOIN clients cd ON cd.id=tr.client_depart_id LEFT JOIN clients ca ON ca.id=tr.client_arrivee_id WHERE tr.id=$1`, [id]);
    if (!t) return null;
    // Le distributeur qui renvoie le fauteuil = celui de départ
    return { row: t, nom: t.dep_nom, email: t.dep_email, contact: t.dep_contact,
      materiel: [t.modele, t.serie ? 'n° de série ' + t.serie : ''].filter(Boolean).join(' — '),
      date: t.date_depart ? fr(t.date_depart) + (t.creneau_enlevement ? ' (' + t.creneau_enlevement + ')' : '') : '' };
  }
  const p = await db.get(`SELECT p.*, c.nom AS c_nom, c.email AS c_email, c.contact AS c_contact FROM prets p LEFT JOIN clients c ON c.id=p.client_id WHERE p.id=$1`, [id]);
  if (!p) return null;
  let arts = p.articles; if (typeof arts === 'string') { try { arts = JSON.parse(arts); } catch (_) { arts = null; } }
  const mat = (Array.isArray(arts) && arts.length ? arts : [{ designation: p.designation, num_serie: p.num_serie }])
    .filter(a => a && (a.designation || a.num_serie)).map(a => [a.designation, a.num_serie ? 'n° de série ' + a.num_serie : ''].filter(Boolean).join(' — ')).join(' ; ');
  return { row: p, nom: p.distributeur_nom || p.c_nom, email: p.email || p.c_email, contact: p.contact || p.c_contact,
    materiel: mat, date: p.date_retour_prevue ? fr(p.date_retour_prevue) : '' };
}

// Recopie l'état sur le prêt / le transfert lié
async function synchro(db, prefix, id) {
  try {
    const grp = await pretRetour.groupe(db, prefix, id);
    const tr = grp.find(g => g.prefix === 'transferts');
    if (tr && grp.length > 1) await pretRetour.syncEtat(db, tr.id);
  } catch (_) {}
}

module.exports = function monter(router, { db, sendBrevoMail, signature }) {
  for (const [prefix, o] of Object.entries(OBJ)) {
    // Liste des réponses + état de la demande
    router.get(`/${prefix}/:id/etat`, async (req, res) => {
      try {
        await assurer(db);
        const r = await db.get(`SELECT etat_demande_at, etat_demande_a, etat_confirme_at FROM ${o.table} WHERE id=$1`, [req.params.id]);
        if (!r) return res.status(404).json({ error: 'Introuvable' });
        // Prêt et transfert de retour liés : mêmes réponses affichées des deux côtés
        const grp = await pretRetour.groupe(db, prefix, req.params.id);
        let docs = [];
        for (const g of grp) {
          docs = docs.concat(await db.all(`SELECT d.id, d.nom, d.mime, d.taille, d.apercu, d.created_at, u.nom AS ajoute_par_nom, $3::text AS prefix, d.objet_id
            FROM documents_signes d LEFT JOIN users u ON u.id=d.ajoute_par WHERE d.objet=$1 AND d.objet_id=$2`, [OBJ[g.prefix].objet, g.id, g.prefix]));
        }
        docs.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        const lie = grp[1] || null;
        res.json({ ...r, docs, lie });
      } catch (e) { res.status(500).json({ error: e.message }); }
    });
    // Ajout de la réponse du distributeur : { fichier:{ nom, data (data-URL) } } ou { texte }
    router.post(`/${prefix}/:id/etat`, async (req, res) => {
      try {
        await assurer(db);
        const row = await db.get(`SELECT id FROM ${o.table} WHERE id=$1`, [req.params.id]);
        if (!row) return res.status(404).json({ error: 'Introuvable' });
        const b = req.body || {}, uid = (req.session && req.session.user && req.session.user.id) || null;
        let nom, mime, data, apercu = {};
        if (b.fichier && b.fichier.data) {
          nom = String(b.fichier.nom || 'reponse').slice(0, 200);
          const m = /^data:([^;,]*)(;base64)?,/.exec(String(b.fichier.data));
          if (!m) return res.status(400).json({ error: 'Fichier illisible' });
          if (String(b.fichier.data).length > 22000000) return res.status(400).json({ error: 'Fichier trop lourd (15 Mo max)' });
          const buf = Buffer.from(String(b.fichier.data).slice(m[0].length), 'base64');
          const ext = (nom.match(/\.([a-z0-9]+)$/i) || [])[1] || '';
          if (/^msg$/i.test(ext) || buf.slice(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) {
            mime = 'application/vnd.ms-outlook'; if (!/\.msg$/i.test(nom)) nom += '.msg';
            try { apercu = conf.lireMsg(buf); } catch (e) { apercu = { erreur: 'Mail Outlook non lu : ' + e.message }; }
          } else if (/^eml$/i.test(ext) || m[1] === 'message/rfc822') {
            mime = 'message/rfc822';
            try { apercu = conf.lireEml(buf); } catch (e) { apercu = { erreur: 'Mail non lu : ' + e.message }; }
          } else if (/^(application\/pdf|image\/(jpeg|png|webp|gif))$/.test(m[1])) mime = m[1];
          else if (/^text\//.test(m[1]) || /^txt$/i.test(ext)) { mime = 'text/plain'; apercu = { texte: conf.decoder(buf, 'utf-8').trim() }; }
          else return res.status(400).json({ error: 'Format non pris en charge : mail Outlook (.msg), .eml, PDF, image ou texte' });
          data = `data:${mime};base64,` + buf.toString('base64');
        } else if (String(b.texte || '').trim()) {
          const t = String(b.texte).trim();
          nom = 'réponse du distributeur (texte collé).txt'; mime = 'text/plain'; apercu = { texte: t };
          data = 'data:text/plain;base64,' + Buffer.from(t, 'utf8').toString('base64');
        } else return res.status(400).json({ error: 'Rien à enregistrer' });
        if (apercu.texte && apercu.texte.length > 4000) apercu.texte = apercu.texte.slice(0, 4000) + '…';
        const doc = await db.run(`INSERT INTO documents_signes (objet, objet_id, nom, mime, taille, data, ajoute_par, apercu)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, nom, mime, taille, apercu, created_at`,
          [o.objet, row.id, nom, mime, Math.round(data.length * 0.75), data, uid, JSON.stringify(apercu)]);
        const quand = apercu.date ? new Date(apercu.date) : new Date();
        const maj = await db.run(`UPDATE ${o.table} SET etat_confirme_at=COALESCE(etat_confirme_at,$2) WHERE id=$1 RETURNING etat_confirme_at`, [row.id, quand]);
        await synchro(db, prefix, row.id);
        res.json({ ok: true, doc, etat_confirme_at: maj && maj.etat_confirme_at });
      } catch (e) { res.status(500).json({ error: e.message }); }
    });
    router.delete(`/${prefix}/:id/etat/:docId`, async (req, res) => {
      try {
        await assurer(db);
        const grp = await pretRetour.groupe(db, prefix, req.params.id);
        let reste = 0;
        for (const g of grp) {
          await db.run(`DELETE FROM documents_signes WHERE id=$1 AND objet=$2 AND objet_id=$3`, [req.params.docId, OBJ[g.prefix].objet, g.id]);
          reste += (await db.get(`SELECT COUNT(*)::int AS n FROM documents_signes WHERE objet=$1 AND objet_id=$2`, [OBJ[g.prefix].objet, g.id])).n;
        }
        if (!reste) for (const g of grp) await db.run(`UPDATE ${OBJ[g.prefix].table} SET etat_confirme_at=NULL WHERE id=$1`, [g.id]);
        res.json({ ok: true });
      } catch (e) { res.status(500).json({ error: e.message }); }
    });
    // Demande de confirmation d'état au distributeur (aperçu modifiable puis envoi)
    router.post(`/${prefix}/:id/etat/demande`, async (req, res) => {
      try {
        await assurer(db);
        const b = req.body || {};
        const c = await contexte(db, prefix, req.params.id);
        if (!c) return res.status(404).json({ error: 'Introuvable' });
        const subject = `Eloflex — Retour du fauteuil${c.materiel ? ' ' + c.materiel.split(' ; ')[0] : ''} : merci de confirmer son état`;
        const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#222;font-size:14px;line-height:1.55">
          <p>Bonjour${c.contact ? ' ' + esc(c.contact) : ''},</p>
          <p>Dans le cadre du retour du fauteuil Eloflex ci-dessous${c.date ? ', prévu le <b>' + esc(c.date) + '</b>' : ''} :</p>
          <p style="background:#F5F8FC;border-left:4px solid #2B7DC7;padding:10px 14px;font-weight:bold;color:#1F3A5F">${esc(c.materiel || 'fauteuil de démonstration')}</p>
          ${paragrapheDemande()}
          <p>Nous vous remercions par avance.</p><p>Bien cordialement,</p><div style="margin-top:22px">${signature || ''}</div></div>`;
        const dest = String(b.email || c.email || '').trim();
        if (b.apercu) return res.json({ ok: true, to: dest, distributeur: c.nom || '', subject, html });
        if (!/@/.test(dest)) return res.status(400).json({ error: 'Adresse e-mail du distributeur manquante : saisissez-la.' });
        await sendBrevoMail({ from: 'sav@eloflex.fr', fromName: 'Eloflex France — SAV', to: dest, cc: 'sav@eloflex.fr',
          subject: String(b.subject || subject).slice(0, 250), html: (typeof b.html === 'string' && b.html.trim()) ? b.html.slice(0, 400000) : html });
        await db.run(`UPDATE ${o.table} SET etat_demande_at=NOW(), etat_demande_a=$2 WHERE id=$1`, [req.params.id, dest]);
        await synchro(db, prefix, req.params.id);
        res.json({ ok: true, to: dest });
      } catch (e) { res.status(500).json({ error: e.response && e.response.data ? JSON.stringify(e.response.data).slice(0, 300) : e.message }); }
    });
  }
};
module.exports.assurer = assurer;
module.exports.paragrapheDemande = paragrapheDemande;
