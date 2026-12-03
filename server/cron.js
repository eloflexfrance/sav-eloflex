// server/cron.js — tâches automatiques (PostgreSQL)
const cron = require('node-cron');
const db   = require('./db');

async function param(cle) {
  const r = await db.get('SELECT valeur FROM parametres WHERE cle=$1', [cle]);
  return r ? r.valeur : null;
}

async function addAlerte(type, refId, message) {
  const exist = await db.get('SELECT id FROM alertes WHERE type=$1 AND reference_id=$2 AND lue=false', [type, refId]);
  if (!exist) await db.run('INSERT INTO alertes (type,reference_id,message) VALUES ($1,$2,$3)', [type, refId, message]);
}

// ── Sync VosFactures automatique ──────────────────────────────────
async function runVfSync() {
  if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT) return;
  try {
    console.log('[CRON] Sync VosFactures automatique...');
    const { syncClients, syncProducts, syncInvoices } = require('../scripts/sync-vosfactures');
    const [c, p, i] = await Promise.allSettled([syncClients(), syncProducts(), syncInvoices()]);
    console.log(`[CRON] VF sync — clients: ${c.value||c.reason?.message}, produits: ${p.value||p.reason?.message}, factures: ${i.value||i.reason?.message}`);
  } catch(e) {
    console.error('[CRON] Erreur sync VF :', e.message);
  }
}

// ── Vérifications quotidiennes ────────────────────────────────────
async function runDailyChecks() {
  try {
    const relanceJours = parseInt(await param('relance_jours') || '7');
    const now = new Date();

    // 1. Relances
    const enAttente = await db.all(
      `SELECT i.*,c.nom AS client_nom,f.modele FROM interventions i
       JOIN fauteuils f ON f.id=i.fauteuil_id JOIN clients c ON c.id=i.client_id
       WHERE i.statut IN ('Ouvert','En attente') AND i.relance_envoyee=false
       AND i.updated_at IS NOT NULL
       AND NOW()-i.updated_at >= ($1 || ' days')::INTERVAL`, [relanceJours]
    );
    for (const i of enAttente) {
      const j = Math.floor((now - new Date(i.updated_at)) / 86400000);
      await addAlerte('relance', i.id, `⏰ Intervention #${i.id} (${i.client_nom} — ${i.modele}) sans mise à jour depuis ${j} jours`);
      await db.run('UPDATE interventions SET relance_envoyee=true,updated_at=NOW() WHERE id=$1', [i.id]);
    }

    // 1b. Bons de prêt sans fiche distributeur liée (pas de contrat-cadre possible)
    try {
      const sansFiche = await db.all(
        `SELECT id, distributeur_nom, bdc_vf, statut FROM prets
          WHERE client_id IS NULL AND COALESCE(statut,'') NOT IN ('cloture','rachete')`);
      for (const p of sansFiche) {
        await addAlerte('pret_sans_fiche', p.id,
          `⚠️ Bon de prêt ${p.bdc_vf || '#' + p.id} (${p.distributeur_nom || 'distributeur ?'}) non relié à une fiche distributeur : le contrat-cadre ne peut pas être généré ni joint. Ouvre le bon et choisis le distributeur dans la liste.`);
      }
      // alertes devenues sans objet (bon relié depuis) → marquées comme lues
      await db.run(`UPDATE alertes SET lue=true WHERE type='pret_sans_fiche' AND lue=false
                      AND reference_id IN (SELECT id FROM prets WHERE client_id IS NOT NULL)`);
    } catch (e) { console.error('[CRON] prêts sans fiche:', e.message); }

    // 2. Expéditions sans retour depuis 14+ jours
    const expSansRetour = await db.all(
      `SELECT i.*,c.nom AS client_nom,f.modele FROM interventions i
       JOIN fauteuils f ON f.id=i.fauteuil_id JOIN clients c ON c.id=i.client_id
       WHERE i.envoi_numero IS NOT NULL AND i.envoi_numero!=''
         AND (i.retour_numero IS NULL OR i.retour_numero='')
         AND i.statut!='Fermé' AND i.envoi_date IS NOT NULL
         AND i.envoi_date ~ '^\d{4}-\d{2}-\d{2}$'
         AND NOW()-i.envoi_date::date >= INTERVAL '14 days'`
    );
    for (const i of expSansRetour) {
      const j = Math.floor((now - new Date(i.envoi_date)) / 86400000);
      await addAlerte('retour_manquant', i.id, `📦 Aucun retour pour l'intervention #${i.id} (${i.client_nom}) — envoyé il y a ${j} jours`);
    }

    // 3. Garanties expirant dans 30 jours
    const expirent = await db.all(
      `SELECT f.*,c.nom AS client_nom FROM fauteuils f JOIN clients c ON c.id=f.client_id
       WHERE f.date_achat IS NOT NULL AND f.duree_garantie_mois IS NOT NULL
         AND f.date_achat ~ '^\d{4}-\d{2}-\d{2}$'
         AND (f.date_achat::date + (f.duree_garantie_mois || ' months')::INTERVAL)
             BETWEEN NOW() AND NOW()+INTERVAL '30 days'`
    );
    for (const f of expirent) {
      const exp = new Date(f.date_achat); exp.setMonth(exp.getMonth() + f.duree_garantie_mois);
      const j = Math.ceil((exp - now) / 86400000);
      await addAlerte('garantie_expire', f.id, `🔔 Garantie ${f.modele} (${f.serie}) — ${f.client_nom} expire dans ${j} jour${j>1?'s':''}`);
    }

    // 4. Stocks
    const stockFaible = await db.all('SELECT * FROM catalogue WHERE stock<=stock_alerte AND stock>0 AND stock_actif=true AND COALESCE(en_sommeil,false)=false');
    for (const p of stockFaible)
      await addAlerte('stock_faible', p.id, `⚠️ Stock faible : ${p.designation} (${p.stock} restant${p.stock!==1?'s':''} / seuil ${p.stock_alerte})`);
    const stockZero = await db.all('SELECT * FROM catalogue WHERE stock=0 AND stock_actif=true AND ref NOT LIKE \'VF-%\'');
    for (const p of stockZero)
      await addAlerte('stock_zero', p.id, `🔴 Rupture de stock : ${p.designation} (${p.ref})`);

    // 5. Fauteuils de démonstration arrivés à échéance de rappel (J+30, dépôt-vente)
    const demosDues = await db.all(
      `SELECT cmd.id, cmd.distributeur_nom, cmd.modele, cmd.num_serie, cmd.demo_rappel_date,
              c.nom AS client_nom
       FROM commandes cmd LEFT JOIN clients c ON c.id=cmd.client_id
       WHERE cmd.demo_rappel_date IS NOT NULL AND cmd.demo_suivi_resultat IS NULL
         AND cmd.demo_rappel_date <= to_char(NOW(),'YYYY-MM-DD')`
    );
    for (const d of demosDues) {
      await addAlerte('demo_rappel', d.id,
        `🔄 Démo à suivre : ${d.client_nom || d.distributeur_nom} — ${d.modele || ''} ${d.num_serie || ''} (rappel du ${d.demo_rappel_date}). Organiser le retour, prolonger ou facturer.`);
    }
    if (demosDues.length) await envoyerEmailDemos(demosDues);

    // 6. Bons de prêt : rappels adaptés à la formule
    //    Essai court → avant l'échéance de retour (retour prévu, ou remise + 30 j)
    //    Prêt long terme → rappel périodique récurrent (bilan trimestriel, ~90 j)
    let pretsDus = [];
    try {
      await require('./pret-retour').assurer(db);   // colonne transferts_fauteuils.pret_id (retour organisé → plus de rappel)
      const essais = await db.all(
        `SELECT p.id, p.distributeur_nom, p.email, p.designation, p.num_serie, p.articles, p.date_remise,
                p.date_retour_prevue, p.formule, c.nom AS client_nom, c.email AS client_email
         FROM prets p LEFT JOIN clients c ON c.id=p.client_id
         WHERE p.rappel_envoye = FALSE AND p.date_remise IS NOT NULL
           AND COALESCE(p.formule,'essai_court') = 'essai_court'
           AND p.statut IN ('envoye','signe','en_cours','prolonge','retard')
           AND NOT EXISTS (SELECT 1 FROM transferts_fauteuils t WHERE t.pret_id=p.id AND COALESCE(t.statut,'')<>'Annulé')
           AND COALESCE(p.date_retour_prevue, p.date_remise + INTERVAL '30 days') - INTERVAL '5 days' <= NOW()`
      );
      for (const p of essais) {
        const ech = p.date_retour_prevue || '(≈ remise + 30 j)';
        await addAlerte('pret_rappel', p.id,
          `📄 Essai court à échéance : ${p.client_nom || p.distributeur_nom} — ${p.designation || ''} ${p.num_serie || ''} (remis le ${_fdate(p.date_remise)}, retour prévu ${p.date_retour_prevue ? _fdate(p.date_retour_prevue) : ech}). Organiser le retour ou prolonger.`);
        await db.run("UPDATE prets SET rappel_envoye=TRUE, dernier_rappel=NOW(), statut=CASE WHEN statut='signe' THEN 'en_cours' ELSE statut END, updated_at=NOW() WHERE id=$1", [p.id]);
      }
      const longs = await db.all(
        `SELECT p.id, p.distributeur_nom, p.email, p.designation, p.num_serie, p.articles, p.date_remise,
                p.date_retour_prevue, p.formule, c.nom AS client_nom, c.email AS client_email
         FROM prets p LEFT JOIN clients c ON c.id=p.client_id
         WHERE p.date_remise IS NOT NULL
           AND COALESCE(p.formule,'') = 'long_terme'
           AND p.statut IN ('envoye','signe','en_cours','prolonge')
           AND NOT EXISTS (SELECT 1 FROM transferts_fauteuils t WHERE t.pret_id=p.id AND COALESCE(t.statut,'')<>'Annulé')
           AND COALESCE(p.dernier_rappel, p.date_remise) + INTERVAL '90 days' <= NOW()`
      );
      for (const p of longs) {
        await addAlerte('pret_rappel', p.id,
          `📄 Prêt long terme — bilan trimestriel : ${p.client_nom || p.distributeur_nom} — ${p.designation || ''} ${p.num_serie || ''} (remis le ${_fdate(p.date_remise)}). Demander le bilan des essais (≥ 1/mois) et l'état du matériel.`);
        await db.run("UPDATE prets SET dernier_rappel=NOW(), statut=CASE WHEN statut='signe' THEN 'en_cours' ELSE statut END, updated_at=NOW() WHERE id=$1", [p.id]);
      }
      pretsDus = essais.concat(longs);
      if (pretsDus.length) await envoyerEmailPretsRappel(pretsDus);
    } catch (e) { console.error('[CRON] prêts :', e.message); }

    if (enAttente.length + expSansRetour.length + expirent.length + demosDues.length + pretsDus.length > 0)
      console.log(`[CRON] ${new Date().toISOString()} — ${enAttente.length} relance(s), ${expSansRetour.length} retour(s) manquant(s), ${expirent.length} garantie(s), ${demosDues.length} démo(s), ${pretsDus.length} prêt(s)`);

  } catch(e) { console.error('[CRON] Erreur :', e.message); }
}

// Date lisible « 23/10/2026 » (les dates PostgreSQL arrivent en objets Date → éviter « Fri Oct 23 2026 00:00:00 GMT… »)
function _fdate(v) {
  if (!v) return '';
  let iso;
  if (v instanceof Date) {
    if (isNaN(v)) return '';
    // Date « pure » (minuit) : on prend le jour en heure de Paris pour ne jamais décaler d'un jour
    iso = v.toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' });
  } else iso = String(v).slice(0, 10);
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v);
}
const _escH = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Email de relance des bons de prêt (au distributeur + copie interne), même présentation que les e-mails de prêt
async function envoyerEmailPretsRappel(prets) {
  try {
    const p = {}; const rows = await db.all('SELECT cle,valeur FROM parametres'); rows.forEach(r => p[r.cle] = r.valeur);
    if (p.email_notifications !== '1') return;
    const key = process.env.BREVO_API_KEY;
    if (!key) { console.warn('[CRON] BREVO_API_KEY manquante — relance prêts non envoyée'); return; }
    const axios = require('axios');
    let signature = '';
    try { signature = require('./routes').SIGNATURE_EMAIL_HTML || ''; } catch (_) {}
    for (const pr of prets) {
      const dest = pr.email || pr.client_email;
      if (!dest) continue;
      const estLong = (pr.formule === 'long_terme');
      // Matériel prêté : articles du bon (désignation + n° de série), sinon désignation simple
      let arts = pr.articles;
      if (typeof arts === 'string') { try { arts = JSON.parse(arts); } catch (_) { arts = null; } }
      const mats = (Array.isArray(arts) ? arts : []).map(a => [a && a.designation, a && a.num_serie ? 'n° ' + a.num_serie : ''].filter(Boolean).join(' — ')).filter(Boolean);
      if (!mats.length) mats.push([pr.designation, pr.num_serie ? 'n° ' + pr.num_serie : ''].filter(Boolean).join(' — ') || 'Fauteuil Eloflex');
      const ligne = (k, v) => `<tr><td style="padding:7px 10px;border:1px solid #e5e7eb;background:#f8fafc;width:150px;color:#555;font-size:13px">${k}</td><td style="padding:7px 10px;border:1px solid #e5e7eb;font-size:14px">${v}</td></tr>`;
      const recap = `<table role="presentation" style="width:100%;border-collapse:collapse;margin:8px 0 16px">
          ${ligne('Matériel prêté', mats.map(_escH).join('<br>'))}
          ${pr.date_remise ? ligne('Remis le', `<b>${_fdate(pr.date_remise)}</b>`) : ''}
          ${!estLong && pr.date_retour_prevue ? ligne('Retour prévu le', `<b style="color:#C2410C">${_fdate(pr.date_retour_prevue)}</b>`) : ''}
          ${estLong ? ligne('Formule', 'Prêt long terme') : ''}
        </table>`;
      const corps = estLong
        ? `<p>Dans le cadre de votre <b>prêt long terme</b>, nous revenons vers vous pour le point trimestriel :</p>
           ${recap}
           <p>Pourriez-vous nous communiquer un <b>bilan des essais réalisés</b> (nombre d'essais, retours des patients) et nous confirmer <b>l'état du matériel</b> ?</p>
           <p style="font-size:13px;color:#555">Pour rappel, le prêt long terme prévoit au moins un essai par mois.</p>`
        : `<p>L'essai du matériel ci-dessous <b>arrive bientôt à échéance</b> :</p>
           ${recap}
           <p>Pourriez-vous nous indiquer où en est l'essai et la suite que vous souhaitez lui donner ?</p>
           <ul style="margin:6px 0 14px;padding-left:20px;line-height:1.7">
             <li><b>Retour</b> du fauteuil : nous organisons l'enlèvement ;</li>
             <li><b>Prolongation</b> de l'essai : merci de nous indiquer la durée souhaitée ;</li>
             <li><b>Rachat</b> du fauteuil : nous vous adressons le devis correspondant.</li>
           </ul>
           <p>Il vous suffit de répondre à cet e-mail.</p>`;
      const titre = estLong ? 'Eloflex — Suivi de votre prêt long terme' : 'Eloflex — Votre essai arrive à échéance';
      const sujetMat = [pr.designation, pr.num_serie].filter(Boolean).join(' ');
      await axios.post('https://api.brevo.com/v3/smtp/email', {
        sender: { name: 'Eloflex France', email: p.email_from || 'sav@eloflex.fr' },
        to: [{ email: dest }], cc: [{ email: p.email_cc_sav || 'sav@eloflex.fr' }],
        subject: estLong
          ? `Eloflex — Suivi de votre prêt long terme${sujetMat ? ' (' + sujetMat + ')' : ''}`
          : `Eloflex — Votre essai arrive à échéance${pr.date_retour_prevue ? ' le ' + _fdate(pr.date_retour_prevue) : ''}${sujetMat ? ' (' + sujetMat + ')' : ''}`,
        htmlContent: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#222">
          <div style="background:#1F5C8C;padding:18px 22px;border-radius:8px 8px 0 0"><h2 style="color:#fff;margin:0;font-size:17px">${titre}</h2></div>
          <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:22px;font-size:14px;line-height:1.55">
            <p>Bonjour,</p>
            ${corps}
            <p>Restant à votre disposition.<br>Bien cordialement</p>
          </div>
          <div style="margin-top:24px">${signature}</div>
        </div>`
      }, { headers: { 'api-key': key, 'Content-Type': 'application/json' }, timeout: 60000 });
    }
    console.log(`[CRON] Email relance prêts (Brevo) envoyé (${prets.length})`);
  } catch (e) { console.error('[CRON] Email prêts err:', e.message); }
}

// Email de rappel des démos à suivre (si notifications email activées)
async function envoyerEmailDemos(demos) {
  try {
    const p = {}; const rows = await db.all('SELECT cle,valeur FROM parametres'); rows.forEach(r => p[r.cle] = r.valeur);
    if (p.email_notifications !== '1') return;
    // Option Paramètres : relances e-mail des démos à rapatrier désactivables (les alertes dans l'appli restent)
    if (p.email_relance_demos === '0') { console.log('[CRON] Relances e-mail démos désactivées (Paramètres)'); return; }
    // Envoi via l'API Brevo (le SMTP est bloqué / refusé depuis Render : « 535 Authentication failed »)
    const key = process.env.BREVO_API_KEY;
    if (!key) { console.warn('[CRON] BREVO_API_KEY manquante — email démos non envoyé'); return; }
    const dest = p.email_cc_relance || p.email_cc_sav || p.email_from || 'sav@eloflex.fr';
    const lignes = demos.map(d => `<li>${d.client_nom || d.distributeur_nom} — ${d.modele || ''} ${d.num_serie || ''} (rappel du ${d.demo_rappel_date})</li>`).join('');
    const url = process.env.APP_URL || '';
    const axios = require('axios');
    await axios.post('https://api.brevo.com/v3/smtp/email', {
      sender: { name: 'Eloflex France', email: p.email_from || 'sav@eloflex.fr' },
      to: [{ email: dest }],
      subject: `🔄 ${demos.length} fauteuil(s) de démo à suivre`,
      htmlContent: `<p>${demos.length} fauteuil(s) de démonstration arrivent à échéance de rappel (J+30) :</p><ul>${lignes}</ul>
             <p>Pour chacun : <b>organiser le retour</b>, <b>prolonger</b> le rappel, ou <b>facturer</b>.</p>
             ${url ? `<p><a href="${url}">Ouvrir l'application → Alertes</a></p>` : ''}`
    }, { headers: { 'api-key': key, 'Content-Type': 'application/json' }, timeout: 60000 });
    console.log(`[CRON] Email démos envoyé (${demos.length})`);
  } catch (e) { console.error('[CRON] Email démos err:', e.message); }
}

// ── Ping anti-veille Render ───────────────────────────────────────
async function pingKeepAlive() {
  const url = process.env.APP_URL;
  if (!url) return;
  try {
    const https = require('https');
    https.get(`${url}/api/stats`, res => {
      console.log(`[PING] Keep-alive → ${res.statusCode}`);
    }).on('error', ()=>{});
  } catch(e){}
}

function startCron() {
  // Vérifications quotidiennes à 8h
  setTimeout(runDailyChecks, 5000);
  cron.schedule('0 8 * * *', runDailyChecks, { timezone: 'Europe/Paris' });

  // Sync VosFactures quotidienne à 6h
  cron.schedule('0 6 * * *', runVfSync, { timezone: 'Europe/Paris' });

  // Ping anti-veille toutes les 10 minutes
  cron.schedule('*/10 * * * *', pingKeepAlive);
  // Bons de livraison Pennylane → sortie de stock (toutes les heures, de 7h à 20h)
  cron.schedule('5 7-20 * * *', async () => {
    if (!process.env.PENNYLANE_API_KEY && !process.env.PENNYLANE_TOKEN) return;
    try { const r = await require('../scripts/stock-bl-pennylane').syncStockBLPennylane(); if (r.traites) console.log('[CRON] BL Pennylane → stock :', r.traites, 'traité(s)'); }
    catch (e) { console.error('[CRON] BL Pennylane → stock :', e.message); }
  }, { timezone: 'Europe/Paris' });

  // Devis Pennylane : accepté / refusé → sortent de « Devis en attente » (toutes les heures, de 7h à 20h)
  cron.schedule('25 7-20 * * *', async () => {
    if (!process.env.PENNYLANE_API_KEY && !process.env.PENNYLANE_TOKEN) return;
    try { const r = await require('../scripts/sync-pennylane').majStatutsDevisPennylane(); if (r.converti || r.ignore) console.log('[CRON] Devis Pennylane :', r.converti, 'accepté(s),', r.ignore, 'refusé(s)/expiré(s)'); }
    catch (e) { console.error('[CRON] Statuts devis Pennylane :', e.message); }
  }, { timezone: 'Europe/Paris' });

  // Parc de démo : rappels « date de prêt souhaitée » (toutes les heures, de 7h à 20h)
  cron.schedule('35 7-20 * * *', async () => {
    try { const r = await require('./demo-showroom').envoyerRappelsPretsSouhaites(); if (r.envoyes) console.log('[CRON] Prêts souhaités :', r.envoyes, 'rappel(s) envoyé(s)'); }
    catch (e) { console.error('[CRON] Prêts souhaités :', e.message); }
  }, { timezone: 'Europe/Paris' });

  console.log('⏰ Tâches automatiques activées (8h checks, 6h VF sync, ping /10min)');
}

module.exports = { startCron, runDailyChecks, runVfSync };
