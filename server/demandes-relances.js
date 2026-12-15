// server/demandes-relances.js
// ─────────────────────────────────────────────────────────────────────────────
// Demandes d'info — relances des distributeurs
//  • Liste des contacts relançables (transmis il y a 3 mois maximum, non traités) :
//    GET /demandes-info/relances/candidats?mois=3
//  • Désactiver / réactiver la relance d'un contact : POST /demandes-info/:id/relance-off {off}
//  • Envoi groupé (un seul e-mail par distributeur, avec tous ses contacts sélectionnés) :
//    POST /demandes-info/relances/envoyer {ids:[…]}
//  • Relance AUTOMATIQUE à J+15 du premier envoi, pour les demandes transmises à partir du
//    15/12/2026 (paramètre di_relance_auto_depuis) ; désactivable (paramètre di_relance_auto = '0').
//  • Après chaque envoi groupé ou automatique : UN récapitulatif à info@eloflex.fr
//    (les e-mails aux distributeurs ne sont plus copiés à info@).
// ─────────────────────────────────────────────────────────────────────────────
const RECAP = 'info@eloflex.fr';
const JOURS_AUTO = 15;
const DEPUIS_DEFAUT = '2026-12-15';
const esc = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const frDate = v => {
  if (!v) return '';
  const s = v instanceof Date ? (isNaN(v) ? '' : v.toISOString().slice(0, 10)) : String(v).slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
};
const premierEmail = s => String(s || '').split(/[,;\s]+/).map(x => x.trim()).find(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)) || '';

module.exports = function monter(router, { db, envoyerEmailPret, SIGNATURE_EMAIL_HTML, fmtTel }) {
  let _ok = false;
  async function assurer() {
    if (_ok) return;
    await db.run('ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS relance_off BOOLEAN DEFAULT FALSE');
    await db.run('ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS relance_auto_date DATE');
    await db.run(`INSERT INTO parametres (cle, valeur) VALUES ('di_relance_auto_depuis', $1) ON CONFLICT (cle) DO NOTHING`, [DEPUIS_DEFAUT]);
    _ok = true;
  }
  assurer().catch(e => console.error('[relances DI] migration :', e.message));

  const param = async (k, d) => { const r = await db.get('SELECT valeur FROM parametres WHERE cle=$1', [k]); return r && r.valeur != null ? r.valeur : d; };

  // Bloc contact (mêmes mentions que la relance individuelle)
  function blocContact(d) {
    const ligne = v => v ? `<div style="font-style:italic;font-weight:bold">${esc(v)}</div>` : '';
    if (d.contact_facebook)
      return `<div style="margin:8px 0 12px"><div style="font-style:italic;font-weight:bold">Contact Facebook${d.ville ? ' — secteur de ' + esc(d.ville) : ''}</div>
        <div style="font-size:13px;color:#555">Transmis le ${frDate(d.date_transmission)} — coordonnées non communiquées (RGPD) : cette personne devait vous contacter.</div></div>`;
    return `<div style="margin:8px 0 12px;padding-left:2px">
      <div style="font-size:13px;color:#555">Transmis le ${frDate(d.date_transmission)}</div>
      ${ligne(d.nom)}${ligne(fmtTel(d.telephone))}${ligne(d.email)}${ligne(d.adresse)}${ligne([d.ville, d.cp].filter(Boolean).join(' '))}${ligne(d.demande_client)}</div>`;
  }
  function mailDistributeur(items) {
    const un = items.length === 1, d0 = items[0];
    const intro = un
      ? (d0.contact_facebook
          ? `<p>Le ${frDate(d0.date_transmission)}, nous avons transmis vos coordonnées à un contact Facebook${d0.ville ? ' (secteur de ' + esc(d0.ville) + ')' : ''} intéressé par un fauteuil Eloflex. Pour des raisons RGPD, ses coordonnées ne vous ont pas été communiquées.</p><p>Cette personne a-t-elle pris contact avec vous ?</p>`
          : `<p>Nous vous avons transmis les coordonnées d'un contact potentiel le ${frDate(d0.date_transmission)} dont voici les coordonnées :</p>${blocContact(d0)}<p>L'avez-vous contacté suite à cette demande de notre part ?</p>`)
      : `<p>Nous vous avons transmis les coordonnées des ${items.length} contacts potentiels ci-dessous :</p>
         ${items.map(blocContact).join('<hr style="border:none;border-top:1px solid #eee;margin:6px 0">')}
         <p>Les avez-vous contactés suite à ces demandes de notre part ?</p>`;
    return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#222;font-size:14px;line-height:1.5">
      <p>Bonjour</p>${intro}
      <p>A défaut de réponse, nous vous contacterons sous peu par téléphone afin d'avoir un suivi</p>
      <p>Nous restons bien entendu à votre disposition si vous avez besoin d'éléments complémentaires.</p>
      <p>Bien cordialement</p>
      <div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div></div>`;
  }

  // Envoie les relances (groupées par distributeur) puis le récapitulatif à info@
  async function relancer(demandes, { auto, par }) {
    await assurer();
    const groupes = new Map();
    for (const d of demandes) {
      const k = d.client_id || ('nom:' + (d.distributeur_nom || ''));
      if (!groupes.has(k)) groupes.set(k, []);
      groupes.get(k).push(d);
    }
    const bilan = [];
    for (const items of groupes.values()) {
      const d0 = items[0];
      const dist = d0.client_nom || d0.distributeur_nom || '—';
      const to = premierEmail(d0.client_email);
      if (!to) { bilan.push({ distributeur: dist, to: '', nb: items.length, contacts: items, etat: 'Pas d’adresse e-mail sur la fiche' }); continue; }
      try {
        await envoyerEmailPret({
          to, cc: null,
          subject: items.length > 1 ? `Eloflex — Suivi de ${items.length} contacts transmis` : `Eloflex — Suivi du contact ${d0.contact_facebook ? 'Facebook' : (d0.nom || '')}`,
          html: mailDistributeur(items),
        });
        const jour = new Date().toISOString().slice(0, 10);
        for (const d of items) {
          let hist = []; try { hist = Array.isArray(d.historique) ? d.historique : JSON.parse(d.historique || '[]'); } catch (_) { hist = []; }
          hist.push({ statut: 'relance', date: jour, par: auto ? 'Relance automatique J+' + JOURS_AUTO : par });
          await db.run(`UPDATE demandes_info SET relance_envoyee=TRUE, relance_mail_date=CURRENT_DATE, statut='relance', statut_date=CURRENT_DATE,
              historique=$2::jsonb, relance_auto_date=${auto ? 'CURRENT_DATE' : 'relance_auto_date'}, updated_at=NOW() WHERE id=$1`, [d.id, JSON.stringify(hist)]);
        }
        bilan.push({ distributeur: dist, to, nb: items.length, contacts: items, etat: 'Envoyée' });
      } catch (e) { bilan.push({ distributeur: dist, to, nb: items.length, contacts: items, etat: 'Erreur : ' + e.message }); }
    }
    if (bilan.length) {
      const ok = bilan.filter(b => b.etat === 'Envoyée');
      const lignes = bilan.map(b => `<tr>
          <td style="border:1px solid #e5e7eb;padding:6px 9px;vertical-align:top"><b>${esc(b.distributeur)}</b><div style="font-size:12px;color:#666">${esc(b.to || '')}</div></td>
          <td style="border:1px solid #e5e7eb;padding:6px 9px;vertical-align:top">${b.contacts.map(d => esc(d.contact_facebook ? 'Contact Facebook' + (d.ville ? ' (' + d.ville + ')' : '') : [d.nom, d.ville].filter(Boolean).join(' — ')) + ` <span style="color:#888">(${frDate(d.date_transmission)})</span>`).join('<br>')}</td>
          <td style="border:1px solid #e5e7eb;padding:6px 9px;vertical-align:top;color:${b.etat === 'Envoyée' ? '#15803d' : '#b45309'}">${esc(b.etat)}</td></tr>`).join('');
      try {
        await envoyerEmailPret({
          to: RECAP, cc: null,
          subject: `Récapitulatif des relances demandes d'info${auto ? ' (automatiques J+' + JOURS_AUTO + ')' : ''} — ${ok.length} distributeur(s), ${ok.reduce((n, b) => n + b.nb, 0)} contact(s)`,
          html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:760px;margin:0 auto;color:#222;font-size:14px">
            <p>Bonjour,</p><p>${auto ? `Relances automatiques envoyées ce jour (${JOURS_AUTO} jours après la transmission).` : `Relances envoyées ce jour${par ? ' par ' + esc(par) : ''}.`}</p>
            <table style="width:100%;border-collapse:collapse;font-size:13px"><tr style="background:#F2F5F8">
              <th style="border:1px solid #e5e7eb;padding:6px 9px;text-align:left">Distributeur</th><th style="border:1px solid #e5e7eb;padding:6px 9px;text-align:left">Contacts relancés</th><th style="border:1px solid #e5e7eb;padding:6px 9px;text-align:left">E-mail</th></tr>${lignes}</table>
            <p style="font-size:12px;color:#666">Les e-mails aux distributeurs ne sont plus copiés à ${RECAP} : ce récapitulatif les remplace.</p></div>`,
        });
      } catch (e) { console.error('[relances DI] récapitulatif :', e.message); }
    }
    return bilan.map(b => ({ distributeur: b.distributeur, to: b.to, nb: b.nb, etat: b.etat }));
  }

  const SELECT = `SELECT di.*, c.nom AS client_nom, c.email AS client_email FROM demandes_info di LEFT JOIN clients c ON c.id = di.client_id`;
  const RELANCABLE = `di.statut = ANY('{transmise,relance}') AND NOT COALESCE(di.essai_interne, FALSE)`;

  router.get('/demandes-info/relances/candidats', async (req, res) => {
    try {
      await assurer();
      const mois = Math.min(12, Math.max(1, parseInt(req.query.mois) || 3));
      const rows = await db.all(`${SELECT} WHERE ${RELANCABLE} AND di.date_transmission >= CURRENT_DATE - ($1 || ' months')::interval
        ORDER BY COALESCE(c.nom, di.distributeur_nom), di.date_transmission`, [String(mois)]);
      res.json({
        mois, auto: (await param('di_relance_auto', '1')) !== '0', depuis: await param('di_relance_auto_depuis', DEPUIS_DEFAUT), jours: JOURS_AUTO,
        demandes: rows.map(d => ({
          id: d.id, client_id: d.client_id, distributeur: d.client_nom || d.distributeur_nom, email_distributeur: premierEmail(d.client_email),
          nom: d.nom, ville: d.ville, cp: d.cp, telephone: d.telephone, contact_facebook: !!d.contact_facebook, statut: d.statut,
          date_transmission: d.date_transmission, relance_mail_date: d.relance_mail_date, relance_off: !!d.relance_off,
        })),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/demandes-info/relances/envoyer', async (req, res) => {
    try {
      await assurer();
      const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map(x => parseInt(x)).filter(Boolean);
      if (!ids.length) return res.status(400).json({ error: 'Aucun contact sélectionné' });
      const rows = await db.all(`${SELECT} WHERE di.id = ANY($1::int[]) AND ${RELANCABLE} AND NOT COALESCE(di.relance_off, FALSE)`, [ids]);
      if (!rows.length) return res.status(400).json({ error: 'Aucun contact relançable dans la sélection' });
      const u = res.locals.user || {};
      res.json({ ok: true, bilan: await relancer(rows, { auto: false, par: u.nom || u.email || null }) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/demandes-info/:id/relance-off', async (req, res) => {
    try {
      await assurer();
      const r = await db.run('UPDATE demandes_info SET relance_off=$1, updated_at=NOW() WHERE id=$2 RETURNING id, relance_off', [!!(req.body && req.body.off), req.params.id]);
      if (!r) return res.status(404).json({ error: 'Demande introuvable' });
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Activer / désactiver la relance automatique J+15
  router.post('/demandes-info/relances/auto', async (req, res) => {
    try {
      const u = res.locals.user || {};
      if (u.role !== 'admin') return res.status(403).json({ error: 'Réservé aux administrateurs' });
      const on = !!(req.body && req.body.actif);
      await db.run(`INSERT INTO parametres (cle, valeur) VALUES ('di_relance_auto', $1) ON CONFLICT (cle) DO UPDATE SET valeur=EXCLUDED.valeur`, [on ? '1' : '0']);
      res.json({ ok: true, auto: on });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── Relance automatique : demandes transmises depuis le 15/12/2026, toujours « Transmise » 15 jours après ──
  async function relancesAuto() {
    await assurer();
    if ((await param('di_relance_auto', '1')) === '0') return { ignore: 'désactivée' };
    const depuis = await param('di_relance_auto_depuis', DEPUIS_DEFAUT);
    const rows = await db.all(`${SELECT} WHERE di.statut = 'transmise' AND NOT COALESCE(di.essai_interne, FALSE) AND NOT COALESCE(di.relance_off, FALSE)
        AND di.relance_mail_date IS NULL AND di.client_id IS NOT NULL
        AND di.date_transmission >= $1::date AND di.date_transmission <= CURRENT_DATE - ${JOURS_AUTO}`, [depuis]);
    if (!rows.length) return { nb: 0 };
    const bilan = await relancer(rows, { auto: true });
    console.log('[relances DI] automatiques :', bilan.length, 'distributeur(s)');
    return { nb: rows.length, bilan };
  }
  router.post('/demandes-info/relances/auto/lancer', async (req, res) => {
    try {
      const u = res.locals.user || {};
      if (u.role !== 'admin') return res.status(403).json({ error: 'Réservé aux administrateurs' });
      res.json(await relancesAuto());
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  if (!global.__relancesDiPlanifiees) {
    global.__relancesDiPlanifiees = true;
    try {
      require('node-cron').schedule('20 9 * * 1-5', () => relancesAuto().catch(e => console.error('[relances DI] auto :', e.message)), { timezone: 'Europe/Paris' });
    } catch (e) { console.error('[relances DI] planification :', e.message); }
  }
};
