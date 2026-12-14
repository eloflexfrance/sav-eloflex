// scripts/init-db.js
require('dotenv').config();
const { pool } = require('../server/db');

async function initDB() {
  console.log('⏳ Connexion à PostgreSQL...');
  console.log('   DATABASE_URL définie :', !!process.env.DATABASE_URL);

  const client = await pool.connect();
  try {
    console.log('✅ Connecté à PostgreSQL');
    // Déploiement sans coupure : l'ancienne instance tourne encore. Une transaction restée ouverte de son côté
    // bloquerait les ALTER TABLE ci-dessous (et toute l'appli derrière). On la repère, on la coupe, et on borne l'attente.
    try {
      const bloq = await client.query(`SELECT pid, state, wait_event_type, EXTRACT(EPOCH FROM NOW() - COALESCE(xact_start, query_start))::int AS duree_s, LEFT(query, 140) AS requete
        FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND (state LIKE 'idle in transaction%' OR (state = 'active' AND NOW() - query_start > INTERVAL '30 seconds'))`);
      for (const b of bloq.rows) console.warn(`⚠️  Session PostgreSQL ${b.pid} (${b.state}, ${b.duree_s}s) : ${String(b.requete || '').replace(/\s+/g, ' ')}`);
      const tues = await client.query(`SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%' AND NOW() - state_change > INTERVAL '30 seconds'`);
      if (tues.rows.length) console.warn(`⚠️  ${tues.rows.length} transaction(s) restée(s) ouverte(s) fermée(s)`);
    } catch (e) { console.warn('⚠️  Contrôle des verrous :', e.message); }
    await client.query(`SET lock_timeout = '20s'`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS clients (
        id SERIAL PRIMARY KEY,
        nom TEXT NOT NULL, contact TEXT, email TEXT, tel TEXT, ville TEXT,
        type TEXT DEFAULT 'Distributeur',
        token_portail TEXT UNIQUE, vf_id BIGINT UNIQUE, vf_ignore BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS fauteuils (
        id SERIAL PRIMARY KEY,
        client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        modele TEXT NOT NULL, serie TEXT NOT NULL UNIQUE, annee INTEGER,
        couleur TEXT, duree_garantie_mois INTEGER DEFAULT 24,
        date_achat TEXT, num_facture TEXT, vf_facture_id BIGINT, notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS interventions (
        id SERIAL PRIMARY KEY,
        fauteuil_id INTEGER NOT NULL REFERENCES fauteuils(id) ON DELETE CASCADE,
        client_id INTEGER NOT NULL REFERENCES clients(id),
        date TEXT NOT NULL, type TEXT NOT NULL,
        garantie BOOLEAN NOT NULL DEFAULT FALSE,
        garantie_auto BOOLEAN DEFAULT FALSE,
        statut TEXT NOT NULL DEFAULT 'Ouvert',
        description TEXT, notes TEXT, technicien TEXT,
        envoi_transporteur TEXT, envoi_numero TEXT, envoi_date TEXT,
        retour_transporteur TEXT, retour_numero TEXT, retour_date TEXT, num_sav TEXT,
        num_bordereau_vf TEXT,
        relance_envoyee BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS intervention_produits (
        id SERIAL PRIMARY KEY,
        intervention_id INTEGER NOT NULL REFERENCES interventions(id) ON DELETE CASCADE,
        ref TEXT, designation TEXT NOT NULL,
        qte INTEGER NOT NULL DEFAULT 1, pxht NUMERIC NOT NULL DEFAULT 0,
        vf_product_id BIGINT
      );
      CREATE TABLE IF NOT EXISTS intervention_photos (
        id SERIAL PRIMARY KEY,
        intervention_id INTEGER NOT NULL REFERENCES interventions(id) ON DELETE CASCADE,
        filename TEXT NOT NULL, filename_thumb TEXT,
        legende TEXT, taille INTEGER, mime TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS intervention_commentaires (
        id SERIAL PRIMARY KEY,
        intervention_id INTEGER NOT NULL REFERENCES interventions(id) ON DELETE CASCADE,
        auteur TEXT NOT NULL, texte TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS intervention_historique (
        id SERIAL PRIMARY KEY,
        intervention_id INTEGER NOT NULL REFERENCES interventions(id) ON DELETE CASCADE,
        auteur TEXT NOT NULL, champ TEXT NOT NULL,
        ancienne_valeur TEXT, nouvelle_valeur TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS catalogue (
        id SERIAL PRIMARY KEY,
        ref TEXT NOT NULL UNIQUE, designation TEXT NOT NULL,
        fournisseur TEXT, ref_fournisseur TEXT,
        pxht NUMERIC NOT NULL DEFAULT 0,
        stock INTEGER DEFAULT 0, stock_alerte INTEGER DEFAULT 2, stock_actif BOOLEAN DEFAULT TRUE,
        vf_product_id BIGINT UNIQUE,
        created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS sync_log (
        id SERIAL PRIMARY KEY, type TEXT NOT NULL,
        status TEXT NOT NULL, message TEXT, records INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS alertes (
        id SERIAL PRIMARY KEY, type TEXT NOT NULL,
        reference_id INTEGER, message TEXT NOT NULL,
        lue BOOLEAN DEFAULT FALSE, created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS parametres (
        cle TEXT PRIMARY KEY, valeur TEXT
      );
    `);
    // Migration BIGINT (idempotente)
    try {
      await client.query(`ALTER TABLE catalogue ALTER COLUMN vf_product_id TYPE BIGINT`);
      await client.query(`ALTER TABLE clients ALTER COLUMN vf_id TYPE BIGINT`);
      await client.query(`ALTER TABLE fauteuils ALTER COLUMN vf_facture_id TYPE BIGINT`);
      await client.query(`ALTER TABLE intervention_produits ALTER COLUMN vf_product_id TYPE BIGINT`);
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS stock_actif BOOLEAN DEFAULT TRUE`);
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS pl_product_id BIGINT`);       // produit Pennylane rapproché
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS taux_tva NUMERIC`);           // taux de TVA (%)
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS prix_ttc_public NUMERIC`);    // prix TTC public
      // Tarifs façon VosFactures. pxht = prix de vente DISTRIBUTEUR HT (valeur historique issue de VosFactures),
      // prix_achat_suede = prix d'achat Eloflex AB (TVA 0 %), tva_distributeur = 5,5 % ou 20 % (défaut 5,5 %),
      // prix_public_ttc = prix de vente public conseillé TTC (saisi à la main ; TVA 20 % calculée dessus).
      // prix_ttc_public reste l'ancien champ rempli par Pennylane (= TTC distributeur), conservé tel quel.
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS prix_achat_suede NUMERIC`);
      // Stock SAV : stock propre à l'atelier, saisi à la main, JAMAIS synchronisé avec VosFactures
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS stock_sav INTEGER DEFAULT 0`);
      // Pièces « en sommeil » : retirées du catalogue (masquées par défaut), réaffichables à la demande
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS en_sommeil BOOLEAN DEFAULT FALSE`);
      // Fauteuils roulants / scooters : stock non suivi (ni VosFactures, ni Pennylane) → 0 et hors alertes
      await client.query(`UPDATE catalogue SET stock=0, stock_actif=false
         WHERE (designation ~* '^\\s*(fauteuils?|scooters?)\\M'
            OR ref ~ '^(7350006080067|7350006080531|7350006080616|7350006080623|7350006080685|7350006080852|7350006084737|7350006085994|7350006086007|7350006088162|7350006082009)(-|$)')
           AND (stock <> 0 OR stock_actif IS DISTINCT FROM false)`);
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS prix_public_ttc NUMERIC`);
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS tva_distributeur NUMERIC`);
      await client.query(`UPDATE catalogue SET tva_distributeur = CASE WHEN taux_tva = 20 THEN 20 ELSE 5.5 END WHERE tva_distributeur IS NULL`);
      await client.query(`ALTER TABLE catalogue ALTER COLUMN tva_distributeur SET DEFAULT 5.5`);
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS poids NUMERIC`);              // poids (kg)
      await client.query(`ALTER TABLE catalogue ADD COLUMN IF NOT EXISTS image_data TEXT`);            // vignette produit (data URL base64)
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS vf_ignore BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS edi BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE interventions ADD COLUMN IF NOT EXISTS num_bordereau_vf TEXT`);
      await client.query(`ALTER TABLE interventions ADD COLUMN IF NOT EXISTS archive BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE interventions ADD COLUMN IF NOT EXISTS num_sav TEXT`);
      await client.query(`ALTER TABLE interventions ADD COLUMN IF NOT EXISTS num_facture TEXT`);
      // Nettoyer les date_achat mal formées (pas au format YYYY-MM-DD)
      await client.query(`UPDATE fauteuils SET date_achat = NULL WHERE date_achat IS NOT NULL AND date_achat !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`);
      // Nettoyer les dates aberrantes (avant 2010 = numéro BDC mal interprété)
      await client.query(`UPDATE fauteuils SET date_achat = NULL WHERE date_achat IS NOT NULL AND date_achat ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND EXTRACT(YEAR FROM date_achat::date) < 2010`);
      // Nettoyer les envoi_date mal formées
      await client.query(`UPDATE interventions SET envoi_date = NULL WHERE envoi_date IS NOT NULL AND envoi_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`);
    } catch(e) { /* déjà en BIGINT */ }

    // Table retours pièces vers Suède
    await client.query(`CREATE TABLE IF NOT EXISTS retours_suede (
      id SERIAL PRIMARY KEY,
      num_retour TEXT,
      date_envoi TEXT,
      description TEXT,
      statut TEXT DEFAULT 'En attente',
      montant NUMERIC DEFAULT 0,
      notes TEXT,
      interventions_ids INTEGER[],
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`);

    // Table transferts de fauteuils (modèles d'exposition) entre distributeurs
    await client.query(`CREATE TABLE IF NOT EXISTS transferts_fauteuils (
      id SERIAL PRIMARY KEY,
      fauteuil_id INTEGER REFERENCES fauteuils(id) ON DELETE SET NULL,
      client_depart_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      client_arrivee_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      date_depart TEXT,
      date_arrivee TEXT,
      transporteur TEXT,
      num_suivi TEXT,
      statut TEXT DEFAULT 'En préparation',
      notes TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    // Réservation transporteur (DSV) : documents (bon de transport, étiquette) + mail au distributeur
    await client.query(`ALTER TABLE transferts_fauteuils ADD COLUMN IF NOT EXISTS reference_transport TEXT`);
    await client.query(`ALTER TABLE transferts_fauteuils ADD COLUMN IF NOT EXISTS date_livraison_estimee TEXT`);
    await client.query(`ALTER TABLE transferts_fauteuils ADD COLUMN IF NOT EXISTS creneau_enlevement TEXT`);
    await client.query(`ALTER TABLE transferts_fauteuils ADD COLUMN IF NOT EXISTS mail_envoye_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE transferts_fauteuils ADD COLUMN IF NOT EXISTS mail_envoye_a TEXT`);
    await client.query(`ALTER TABLE transferts_fauteuils ADD COLUMN IF NOT EXISTS pret_id INTEGER`);   // prêt ramené par ce transfert (retour)
    await client.query(`CREATE INDEX IF NOT EXISTS idx_transferts_pret ON transferts_fauteuils(pret_id)`);
    await client.query(`CREATE TABLE IF NOT EXISTS transferts_documents (
      id SERIAL PRIMARY KEY,
      transfert_id INTEGER REFERENCES transferts_fauteuils(id) ON DELETE CASCADE,
      nom TEXT, type TEXT, data BYTEA,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_trdoc_tr ON transferts_documents(transfert_id)`);
    // Retour d'un fauteuil : confirmation d'état demandée / reçue du distributeur
    for (const t of ['transferts_fauteuils']) {
      await client.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS etat_demande_at TIMESTAMPTZ`);
      await client.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS etat_demande_a TEXT`);
      await client.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS etat_confirme_at TIMESTAMPTZ`);
    }

    // Table des bons de prêt (offres de prêt / essai de fauteuils aux distributeurs)
    await client.query(`CREATE TABLE IF NOT EXISTS prets (
      id SERIAL PRIMARY KEY,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      distributeur_nom TEXT,
      contact TEXT,
      email TEXT,
      tel TEXT,
      adresse TEXT,
      formule TEXT DEFAULT 'essai_court',
      designation TEXT,
      num_serie TEXT,
      valeur_ht NUMERIC,
      bdc_vf TEXT,
      bdc_vf_id TEXT,
      articles JSONB,
      livraison_autre BOOLEAN DEFAULT FALSE,
      livraison_client_id INTEGER,
      livraison_nom TEXT,
      livraison_adresse TEXT,
      date_remise DATE,
      date_retour_prevue DATE,
      prorogation_date DATE,
      observations TEXT,
      statut TEXT DEFAULT 'brouillon',
      token_signature TEXT UNIQUE,
      signataire_nom TEXT,
      signature_data TEXT,
      signed_at TIMESTAMPTZ,
      sign_ip TEXT,
      sign_ua TEXT,
      pdf_data TEXT,
      rappel_envoye BOOLEAN DEFAULT FALSE,
      cree_par INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_prets_client ON prets(client_id)`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS etat_demande_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS etat_demande_a TEXT`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS etat_confirme_at TIMESTAMPTZ`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_prets_statut ON prets(statut)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_prets_token ON prets(token_signature)`);
    // Colonnes ajoutées après coup (numéro BDC VosFactures + lignes articles)
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS bdc_vf TEXT`);
    // Offre d'essai Pennylane (références ESSAI-…) : conditions particulières + durée de l'essai en jours
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS conditions_essai TEXT`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS duree_essai INTEGER`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS duree_mois INTEGER`);                 // prêt long terme : 3 ou 6 mois
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS transporteur TEXT`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS num_suivi TEXT`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS date_livraison_estimee DATE`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS date_livraison_effective DATE`);   // = début réel du prêt
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS suivi_envoye_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS livraison_confirmee_at TIMESTAMPTZ`);
    // Historique des envois / relances du lien de signature
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS envois JSONB DEFAULT '[]'::jsonb`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS nb_relances INTEGER DEFAULT 0`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS derniere_relance TIMESTAMPTZ`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS bdc_vf_id TEXT`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS articles JSONB`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS livraison_autre BOOLEAN DEFAULT FALSE`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS livraison_client_id INTEGER`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS livraison_nom TEXT`);
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS livraison_adresse TEXT`);
    // Rappel adapté à la formule : dernier rappel émis (Long Terme = trimestriel récurrent)
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS dernier_rappel TIMESTAMPTZ`);
    // Lien vers la commande créée automatiquement dans le Suivi (prêt + contrat-cadre signés)
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS commande_id INTEGER`);
    // Date de départ (expédition) du fauteuil de prêt : base du retour prévisionnel de l'essai court
    await client.query(`ALTER TABLE prets ADD COLUMN IF NOT EXISTS date_depart DATE`);
    // Garde-fou : neutralise d'éventuelles dates au format "Wed Aug 19" (bug corrigé) qui cassent le Suivi
    try { await client.query(`UPDATE commandes SET date_commande=NULL WHERE date_commande ~ '^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) '`); } catch(e) {}

    // Table du contrat-cadre de prêt (commodat) — signé une fois par distributeur
    await client.query(`CREATE TABLE IF NOT EXISTS documents_signes (
      id SERIAL PRIMARY KEY,
      objet TEXT NOT NULL,            -- 'pret' ou 'contrat'
      objet_id INTEGER NOT NULL,
      nom TEXT, mime TEXT, taille INTEGER,
      data TEXT NOT NULL,             -- data-URL base64
      ajoute_par INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_docsign_objet ON documents_signes(objet, objet_id)`);
    await client.query(`CREATE TABLE IF NOT EXISTS contrats_cadre (
      id SERIAL PRIMARY KEY,
      client_id INTEGER UNIQUE REFERENCES clients(id) ON DELETE CASCADE,
      distributeur_nom TEXT,
      lieu TEXT,
      representant_eloflex TEXT,
      representant_distrib TEXT,
      siret_distrib TEXT,
      siege_distrib TEXT,
      statut TEXT DEFAULT 'brouillon',
      token_signature TEXT UNIQUE,
      signataire_nom TEXT,
      signature_data TEXT,
      signed_at TIMESTAMPTZ,
      sign_ip TEXT,
      sign_ua TEXT,
      pdf_data TEXT,
      cree_par INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_cc_client ON contrats_cadre(client_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_cc_token ON contrats_cadre(token_signature)`);

    // Table des demandes d'informations transmises aux distributeurs (leads / prospects)
    await client.query(`CREATE TABLE IF NOT EXISTS demandes_info (
      id SERIAL PRIMARY KEY,
      client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE,
      distributeur_nom TEXT,
      nom TEXT,
      ville TEXT,
      cp TEXT,
      telephone TEXT,
      email TEXT,
      annotation TEXT,
      statut TEXT DEFAULT 'transmise',
      date_transmission DATE DEFAULT CURRENT_DATE,
      date_retour DATE,
      relance_envoyee BOOLEAN DEFAULT FALSE,
      cree_par INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_di_client ON demandes_info(client_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_di_statut ON demandes_info(statut)`);
    // Historique des changements de statut (dates) : [{statut, date, par}]
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS historique JSONB DEFAULT '[]'::jsonb`);
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS statut_date DATE`);
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS demande_client TEXT`);
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS relance_mail_date DATE`);
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS relance_tel_date DATE`);
    // 2e distributeur facultatif (Privilèges / Avantage Eloflex) proposé au patient en complément du plus proche
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS client2_id INTEGER REFERENCES clients(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS distributeur2_nom TEXT`);
    // Essai interne (mails envoyés à info@eloflex.fr au lieu des vrais destinataires) + demandes jumelles (2 distributeurs)
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS essai_interne BOOLEAN DEFAULT FALSE`);
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS lien_id INTEGER`);
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS contact_facebook BOOLEAN DEFAULT FALSE`);   // contact Facebook : distributeurs prévenus sans coordonnées (RGPD)
    await client.query(`CREATE INDEX IF NOT EXISTS idx_di_lien ON demandes_info(lien_id)`);
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS role_lien TEXT`);
    // 2e distributeur « libre » (en plus du distributeur le plus proche et du Privilèges / Avantage)
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS client3_id INTEGER`);
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS distributeur3_nom TEXT`);
    // Demande reliée : 'premium' (Privilèges / Avantage) ou 'autre' (2e distributeur libre)
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS lien_type TEXT`);
    // Adresse postale du patient (facultative)
    await client.query(`ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS adresse TEXT`);

    // Table commandes (suivi distributeurs, import historique Excel + VosFactures)
    await client.query(`CREATE TABLE IF NOT EXISTS commandes (
      id SERIAL PRIMARY KEY,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      fauteuil_id INTEGER REFERENCES fauteuils(id) ON DELETE SET NULL,
      annee_onglet INTEGER,
      groupe TEXT,
      distributeur_nom TEXT NOT NULL,
      modele TEXT,
      quantite INTEGER DEFAULT 1,
      accessoire TEXT,
      bdc TEXT,
      date_commande TEXT,
      vf_order_id TEXT,
      client_final TEXT,
      num_suivi TEXT,
      transporteur TEXT,
      date_livraison TEXT,
      num_serie TEXT,
      num_facture TEXT,
      vf_invoice_id BIGINT,
      invoice_se TEXT,
      informations TEXT,
      statut TEXT DEFAULT 'Auto',
      num_bordereau TEXT,
      reliquat BOOLEAN DEFAULT FALSE,
      reliquat_description TEXT,
      modele_demo BOOLEAN DEFAULT FALSE,
      preuve_livraison_filename TEXT,
      preuve_livraison_url TEXT,
      preuve_livraison_mime TEXT,
      preuve_livraison_taille INTEGER,
      preuve_livraison_storage TEXT,
      preuve_livraison_uploaded_at TIMESTAMPTZ,
      import_key TEXT UNIQUE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_commandes_client ON commandes(client_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_commandes_distrib ON commandes(distributeur_nom)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_commandes_bdc ON commandes(bdc)`);
    // Index pour accélérer les comptages par client de la liste /clients (nb_fauteuils, nb_interventions)
    await client.query(`CREATE INDEX IF NOT EXISTS idx_fauteuils_client ON fauteuils(client_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_interventions_client ON interventions(client_id)`);
    // Index simple sur date_commande (utilisable pour les filtres par date ET par année) :
    // un index sur EXTRACT(YEAR FROM date_commande::date) est refusé (expression non IMMUTABLE).
    await client.query(`CREATE INDEX IF NOT EXISTS idx_commandes_date ON commandes(date_commande)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_commandes_serie ON commandes(num_serie)`);
    try {
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS vf_commande_id BIGINT UNIQUE`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS quantite INTEGER DEFAULT 1`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS transporteur TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS num_bordereau TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat_description TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS modele_demo BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS num_retour TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS num_commande_distrib TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS preuve_livraison_data TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS commande_type TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS type_fauteuil_neuf BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS type_fauteuil_demo BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS type_pieces BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat_suivi TEXT`);          // n° de suivi du reliquat
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat_transporteur TEXT`);   // transporteur du reliquat
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat_bl TEXT`);             // bon de livraison du reliquat
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat_date TEXT`);           // date d'expédition/livraison du reliquat
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat_bl_filename TEXT`);    // fichier BL du reliquat
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat_bl_mime TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat_bl_data TEXT`);        // base64 (survit aux redémarrages Render)
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS reliquat_bl_uploaded_at TIMESTAMPTZ`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS confirmation_mode TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS num_avoir TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS vf_avoir_id BIGINT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS num_facture_pennylane TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS pays TEXT DEFAULT 'France'`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS demo_origine_nom TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS demo_localisation_actuelle TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS tracking_statut TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS tracking_events JSONB DEFAULT '[]'`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS tracking_derniere_verif TIMESTAMPTZ`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS tracking_transporter TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS facture_paiement_statut TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS facture_date_echeance TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS facture_vf_id BIGINT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS proforma BOOLEAN DEFAULT FALSE`);       // commande sur proforma (paiement d'avance)
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS num_proforma TEXT`);                    // n° du document proforma
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS proforma_date TEXT`);                   // date de la proforma
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS proforma_payee BOOLEAN DEFAULT FALSE`); // proforma réglée → feu vert expédition + statut Payé
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS bdc_source TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS bdc_doc_id TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS client_final_type TEXT`);
      // Liaison intervention (SAV) <-> commande (Suivi commandes)
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS intervention_id INTEGER REFERENCES interventions(id) ON DELETE SET NULL`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS origine TEXT`); // 'sav' = commande issue d'un SAV facturé (exclue des stats de ventes)
      // Suivi des fauteuils de démonstration : rappel à J+30 (dépôt-vente)
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS demo_rappel_date TEXT`);      // prochaine date de rappel (NULL = pas de suivi actif)
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS demo_suivi_resultat TEXT`);   // NULL=en cours, 'retour', 'facture', 'avoir'
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS demo_showroom BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS demo_duree_mois INTEGER`);   // durée de la démo : 1, 3 ou 6 mois (NULL = 1 mois)   // démo présente au showroom de Paris
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS demo_reservation TEXT`);      // distributeur en attente de cette unité à son retour (NULL = pas de réservation)
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS demo_retour_date TEXT`);      // date réelle de retour à Éloflex France (saisie à la clôture 'retour')
      await client.query(`ALTER TABLE interventions ADD COLUMN IF NOT EXISTS commande_id INTEGER REFERENCES commandes(id) ON DELETE SET NULL`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS lat NUMERIC(10,7)`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS lng NUMERIC(10,7)`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS geocoded_at TIMESTAMPTZ`);
      await client.query(`CREATE TABLE IF NOT EXISTS distributeurs_carte (
        id SERIAL PRIMARY KEY,
        reseau TEXT NOT NULL,
        nom TEXT NOT NULL,
        description TEXT,
        adresse TEXT, cp TEXT, ville TEXT, tel TEXT, email TEXT,
        lat NUMERIC(10,7) NOT NULL,
        lng NUMERIC(10,7) NOT NULL,
        note_interne TEXT,
        client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_dc_reseau ON distributeurs_carte(reseau)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_dc_nom ON distributeurs_carte(nom)`);
      // Zone de chalandise / départements couverts (saisi depuis le popup de la carte)
      await client.query(`ALTER TABLE distributeurs_carte ADD COLUMN IF NOT EXISTS zone_chalandise TEXT`);
      await client.query(`ALTER TABLE distributeurs_carte ADD COLUMN IF NOT EXISTS rayon_km NUMERIC(6,1)`);
      await client.query(`ALTER TABLE distributeurs_carte ADD COLUMN IF NOT EXISTS portable TEXT`);
      // Affichage d'un client sur la carte distributeurs
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS sur_carte BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS reseau_carte TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS portable TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS public_site BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS priorite TEXT`);
      // Options commerciales du distributeur (cumulables) — affichées sur la carte
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS privileges BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS avantages BOOLEAN DEFAULT FALSE`);
      // Annotation libre (information spécifique) sur la fiche distributeur
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS annotation TEXT`);
      // Journal d'activité (logs) : qui a ajouté / modifié / supprimé quoi
      await client.query(`CREATE TABLE IF NOT EXISTS activity_logs (
        id SERIAL PRIMARY KEY,
        user_id INTEGER,
        user_nom TEXT,
        action TEXT,
        module TEXT,
        methode TEXT,
        chemin TEXT,
        cible_id TEXT,
        resume TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at DESC)`);
      // Adresse postale complète des clients / distributeurs
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS adresse TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS adresse2 TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS cp TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS pays TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS siren TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS siret TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS tva TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS entite_facturation_id INTEGER`);
      // Contrôle des fiches : lien client Pennylane, vérification d'adresse, alerte « absent de la carte »
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS pl_customer_id TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS adresse_verif TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS adresse_verif_msg TEXT`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS adresse_verif_at TIMESTAMPTZ`);
      await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS carte_controle_at TIMESTAMPTZ`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_dc_client ON distributeurs_carte(client_id)`);
      await client.query(`ALTER TABLE distributeurs_carte ADD COLUMN IF NOT EXISTS pays TEXT`);
      await client.query(`UPDATE distributeurs_carte SET pays='France' WHERE pays IS NULL`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS cf_nom TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS cf_prenom TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS cf_adresse TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS cf_cp TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS cf_ville TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS cf_tel TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS cf_email TEXT`);
      await client.query(`CREATE TABLE IF NOT EXISTS clients_finaux (
        id SERIAL PRIMARY KEY,
        type TEXT NOT NULL,
        nom TEXT, prenom TEXT, adresse TEXT, cp TEXT, ville TEXT, tel TEXT, email TEXT,
        nb_commandes INTEGER DEFAULT 1,
        derniere_commande TIMESTAMPTZ DEFAULT NOW(),
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_cf_nom ON clients_finaux(nom)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_cf_ville ON clients_finaux(ville)`);
      await client.query(`CREATE TABLE IF NOT EXISTS commande_notes (
        id SERIAL PRIMARY KEY,
        commande_id INTEGER REFERENCES commandes(id) ON DELETE CASCADE,
        user_id INTEGER,
        user_nom TEXT,
        texte TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_notes_commande ON commande_notes(commande_id)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_notes_created ON commande_notes(created_at DESC)`);
      // Historique des e-mails de demande / confirmation de SIREN
      await client.query(`CREATE TABLE IF NOT EXISTS siren_demandes (
        id SERIAL PRIMARY KEY,
        pl_customer_id TEXT,
        client_id INTEGER,
        nom TEXT,
        email TEXT,
        type TEXT,
        siren TEXT,
        envoye_par TEXT,
        envoye_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_siren_dem_pl ON siren_demandes(pl_customer_id)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_siren_dem_cl ON siren_demandes(client_id)`);

      // ── Éclatés interactifs (schémas de pièces détachées) ─────────
      await client.query(`CREATE TABLE IF NOT EXISTS eclates_modeles (
        id SERIAL PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        nom TEXT NOT NULL,
        ref_modele TEXT,
        fichier TEXT,
        date_doc TEXT,
        largeur NUMERIC DEFAULT 842,
        hauteur NUMERIC DEFAULT 596,
        ordre INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`CREATE TABLE IF NOT EXISTS eclates_pages (
        id SERIAL PRIMARY KEY,
        modele_id INTEGER NOT NULL REFERENCES eclates_modeles(id) ON DELETE CASCADE,
        page INTEGER NOT NULL,
        svg TEXT NOT NULL,
        UNIQUE (modele_id, page)
      )`);
      await client.query(`ALTER TABLE eclates_modeles ADD COLUMN IF NOT EXISTS photo TEXT`);
      await client.query(`ALTER TABLE eclates_modeles ADD COLUMN IF NOT EXISTS lien_web TEXT`);
      // Liens par défaut vers les pages modèles du site eloflex.fr (uniquement si jamais renseignés ; '' = aucun lien)
      for (const [slug, code] of [['Eloflex_C3','c3'],['Eloflex_D2','d2'],['Eloflex_D2_Pre_2022','d2'],['Eloflex_F','f'],['Eloflex_F_Pre_2022','f'],
          ['Eloflex_H','h'],['Eloflex_H2','h2'],['Eloflex_K','k'],['Eloflex_L','l'],['Eloflex_L_Pre_2022','l'],['Eloflex_P','p'],['Eloflex_P_Pre_2022','p'],
          ['Eloflex_R','r'],['Eloflex_S1','s1'],['Eloflex_X','x']]) {
        await client.query(`UPDATE eclates_modeles SET lien_web=$1 WHERE slug=$2 AND lien_web IS NULL`, ['https://eloflex.fr/produits/eloflex-' + code + '/', slug]);
      }
      // Notices d'utilisation et fiches techniques (page Ressources du site eloflex.fr) — uniquement si jamais renseignées
      await client.query(`ALTER TABLE eclates_modeles ADD COLUMN IF NOT EXISTS lien_notice TEXT`);
      await client.query(`ALTER TABLE eclates_modeles ADD COLUMN IF NOT EXISTS lien_fiche TEXT`);
      {
        const S = 'https://eloflex.fr/media/';
        const NOTICES = { c: 'nzdhohb1/notice-c.pdf', c3: 'xbnjcnmi/eloflexusermanual_c3_fr_2026.pdf', d2: '3c4prrxj/eloflexusermanual_d2_fr_2026.pdf',
          f: '0sijlr1w/eloflexusermanual_f_fr_2026.pdf', h: '0ivgu04r/eloflexusermanual_h_fr_2026.pdf', h2: 'whkajl0o/eloflex_instruction-manual_h2_fr-low.pdf',
          k: 'rrqndwdi/eloflexusermanual_k_fr_2026.pdf', l: 'hw1pb1lf/eloflexusermanual_l_fr_2026.pdf', p: 'tl5hafus/eloflexusermanual_p_fr_2026.pdf',
          r: '1r4hsphr/eloflexusermanual_r_fr_2026.pdf', z: 'putmfn43/eloflexusermanual_z_en_2023.pdf', s1: 'tctc0ult/usermanual_s1_all-fr.pdf', x: '3bvbz2zv/eloflexusermanual_x_fr_2026.pdf' };
        const FICHES = { c3: 'jqsmwuks/fdm_eloflex_c3_092029.pdf', d2: '1vrh3vjk/fdm_eloflex_d2_092029.pdf', f: 'uewldc3t/fdm_eloflex_f_092029.pdf',
          h: 'a3rloajo/fdm_eloflex_h_mai2026.pdf', k: '1zbdf2ng/fdm_eloflex_k_092029.pdf', l: '45oi1k2t/fdm_eloflex_l_092029.pdf',
          p: 'x5ahvw2a/fdm_eloflex_p_092029.pdf', r: 'szndkklv/fdm_eloflex_r_092029.pdf', x: '0ysik25z/fdm_eloflex_x_092029.pdf' };
        const SLUGS = [['Eloflex_C','c'],['Eloflex_C3','c3'],['Eloflex_D2','d2'],['Eloflex_D2_Pre_2022','d2'],['Eloflex_F','f'],['Eloflex_F_Pre_2022','f'],
          ['Eloflex_H','h'],['Eloflex_H2','h2'],['Eloflex_K','k'],['Eloflex_L','l'],['Eloflex_L_Pre_2022','l'],['Eloflex_P','p'],['Eloflex_P_Pre_2022','p'],
          ['Eloflex_R','r'],['Eloflex_S1','s1'],['Eloflex_X','x'],['Eloflex_Z','z']];
        for (const [slug, code] of SLUGS) {
          if (NOTICES[code]) await client.query(`UPDATE eclates_modeles SET lien_notice=$1 WHERE slug=$2 AND lien_notice IS NULL`, [S + NOTICES[code], slug]);
          if (FICHES[code]) await client.query(`UPDATE eclates_modeles SET lien_fiche=$1 WHERE slug=$2 AND lien_fiche IS NULL`, [S + FICHES[code], slug]);
        }
      }
      // Liens du site suédois eloflex.se (comptes en anglais / suédois) : page modèle, spécifications techniques, manuel SE
      await client.query(`ALTER TABLE eclates_modeles ADD COLUMN IF NOT EXISTS lien_web_se TEXT`);
      await client.query(`ALTER TABLE eclates_modeles ADD COLUMN IF NOT EXISTS lien_fiche_se TEXT`);
      await client.query(`ALTER TABLE eclates_modeles ADD COLUMN IF NOT EXISTS lien_notice_se TEXT`);
      {
        const SE = 'https://eloflex.se/';
        const PAGES = ['c3', 'd2', 'f', 'h', 'h2', 'k', 'l', 'p', 'r', 's1'];   // pages modèles existantes sur eloflex.se
        const MAN = { c: 'slghehc4/eloflexusermanual_c_se_2023.pdf', c3: 'q2hnn1ys/eloflexusermanual_c3-se.pdf', d2: 'c5tdba2u/eloflexusermanual_d2_se_2023.pdf',
          f: 'q3dbz0uo/eloflexusermanual_f_se_2023.pdf', h: 'y3zpar5t/eloflexusermanual_h_se_2023.pdf', h2: 'kjyemxlo/eloflex_instruction-manual_h2_se-low.pdf',
          k: 'ts3d5w23/eloflexusermanual_k_se_2023.pdf', l: '4eadoxcn/eloflexusermanual_l_se_2023.pdf', p: 'emado3vk/eloflexusermanual_p_se_2023.pdf',
          r: 'ozqjacgo/eloflexusermanual_r_se_2024.pdf', s1: 'xilco0oe/usermanual_s1_all-se.pdf', x: 'y3kbjznj/eloflexusermanual_x_se_2023.pdf',
          z: 'm2bbddsv/eloflexusermanual_z_se_2023.pdf' };
        const SLUGS = [['Eloflex_C','c'],['Eloflex_C3','c3'],['Eloflex_D2','d2'],['Eloflex_D2_Pre_2022','d2'],['Eloflex_F','f'],['Eloflex_F_Pre_2022','f'],
          ['Eloflex_H','h'],['Eloflex_H2','h2'],['Eloflex_K','k'],['Eloflex_L','l'],['Eloflex_L_Pre_2022','l'],['Eloflex_P','p'],['Eloflex_P_Pre_2022','p'],
          ['Eloflex_R','r'],['Eloflex_S1','s1'],['Eloflex_X','x'],['Eloflex_Z','z']];
        for (const [slug, code] of SLUGS) {
          if (PAGES.includes(code)) {
            await client.query(`UPDATE eclates_modeles SET lien_web_se=$1 WHERE slug=$2 AND lien_web_se IS NULL`, [SE + 'produkter/eloflex-' + code + '/', slug]);
            await client.query(`UPDATE eclates_modeles SET lien_fiche_se=$1 WHERE slug=$2 AND lien_fiche_se IS NULL`, [SE + 'produkter/eloflex-' + code + '/#tab1Panel1', slug]);
          }
          if (MAN[code]) await client.query(`UPDATE eclates_modeles SET lien_notice_se=$1 WHERE slug=$2 AND lien_notice_se IS NULL`, [SE + 'media/' + MAN[code], slug]);
        }
      }
      // Caractéristiques techniques d'un modèle (fiche affichée sur la carte, ex. modèle sans éclaté publié)
      await client.query(`ALTER TABLE eclates_modeles ADD COLUMN IF NOT EXISTS caracteristiques JSONB`);
      // Eloflex L2 : nouveau modèle (fiche + photo depuis eloflex.se), en attendant son éclaté
      {
        const L2 = {
          source: 'https://eloflex.se/produkter/eloflex-l2/',
          titre: 'Eloflex L2',
          description: "L'Eloflex L2 est un fauteuil roulant électrique pliant, fiable et économique. Avec un poids d'un peu moins de 20 kg et un châssis robuste en aluminium, il se plie pour se ranger facilement dans de petits espaces. Son format compact est particulièrement adapté à l'intérieur : il passe facilement les portes étroites et les espaces restreints. Ses roues arrière gonflables, ses accoudoirs et son dossier réglables le rendent confortable et simple à utiliser. Très compact une fois plié, il tient même dans les petites voitures et se prête aux voyages.",
          points: ['Pliable en quelques secondes', 'Léger : 19,8 kg', 'Compact et maniable', 'Autonomie : 30 km', 'Se transporte dans votre voiture',
            'Poids maximal utilisateur : 120 kg', 'Accepté en avion, bus et train'],
          fonctions: [
            ['Construction pliable', 'Se plie en quelques secondes ; format compact et poids réduit, facile à emporter en voiture ou en avion.'],
            ['Repose-pieds flexible', 'Réglable en hauteur et en profondeur, escamotable pour faciliter l’installation et la sortie du fauteuil.'],
            ['Dossier inclinable', 'Inclinaison réglable d’un simple geste pour varier la position assise.'],
            ['Batterie supplémentaire', '3ᵉ logement de batterie : en option, +50 % d’autonomie, jusqu’à 45 km par charge.'],
            ['Verrou de transport', 'Verrou pratique pour une manipulation plus sûre et plus simple.'],
          ],
          specs: [
            ['Poids', '19,8 kg sans batteries'], ['Poids total', '23,4 kg avec batteries'], ['Vitesse', '6 km/h'], ['Autonomie', '30 km'],
            ['Durée d’utilisation', '5 heures par charge'], ['Moteurs', '2 × moteur brushless haute performance'], ['Puissance', '2 × 200 W'],
            ['Batteries', '2 × lithium-ion 10 Ah / 24 V (240 Wh)'], ['Poids d’une batterie', '1,8 kg'], ['Temps de charge', '3 heures'],
            ['Rayon de braquage', '82,5 cm'], ['Pente maximale', '9°'], ['Roues', '8″ avant (pleines) / 10″ arrière (gonflables)'],
            ['Hauteur d’assise', '53 cm'], ['Largeur d’assise', '43 cm'], ['Profondeur d’assise', '44 à 47 cm'], ['Poids maximal utilisateur', '120 kg'],
            ['Joystick', 'côté droit ou gauche'], ['Coussin', 'amovible, housse déhoussable'], ['Dossier', 'hauteur et inclinaison réglables, 8° à 30°'],
            ['Dimensions', '97,3 cm (H) × 59,2 cm (l) × 95,5 cm (P)'], ['Dimensions plié', '74 cm (H) × 59,2 cm (l) × 32 cm (P)'],
          ],
        };
        await client.query(`INSERT INTO eclates_modeles (slug, nom, ordre, lien_web_se, lien_fiche_se, caracteristiques)
          VALUES ('Eloflex_L2', 'Eloflex L2', 0, $1, $2, $3) ON CONFLICT (slug) DO NOTHING`,
          ['https://eloflex.se/produkter/eloflex-l2/', 'https://eloflex.se/produkter/eloflex-l2/#tab1Panel1', JSON.stringify(L2)]);
        await client.query(`UPDATE eclates_modeles SET caracteristiques=$1 WHERE slug='Eloflex_L2' AND caracteristiques IS NULL`, [JSON.stringify(L2)]);
        // Photo du modèle récupérée sur eloflex.se (une seule fois, si aucune photo n'est encore enregistrée)
        try {
          const ph = await client.query(`SELECT id FROM eclates_modeles WHERE slug='Eloflex_L2' AND photo IS NULL`);
          if (ph.rows.length) {
            const axios = require('axios'), sharp = require('sharp');
            const { data } = await axios.get('https://eloflex.se/media/vzubwwhb/l2_halvprofil_hoeger.jpg?width=900', { responseType: 'arraybuffer', timeout: 15000, headers: { 'User-Agent': 'Mozilla/5.0 (EloflexSAV; sav@eloflex.fr)' } });
            const jpg = await sharp(Buffer.from(data)).flatten({ background: '#ffffff' }).resize(600, 600, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
            await client.query(`UPDATE eclates_modeles SET photo=$1 WHERE id=$2`, ['data:image/jpeg;base64,' + jpg.toString('base64'), ph.rows[0].id]);
          }
        } catch (e) { console.warn('⚠️  Photo Eloflex L2 (eloflex.se) :', e.message); }
      }
      // Caractéristiques des autres modèles (reprises des fiches produits eloflex.fr) : seulement si encore vides
      try {
        const CARAC = require('./eclates-caracteristiques.json');
        for (const [slug, k] of Object.entries(CARAC)) {
          await client.query(`UPDATE eclates_modeles SET caracteristiques=$1 WHERE slug=$2 AND caracteristiques IS NULL`, [JSON.stringify(k), slug]);
        }
      } catch (e) { console.warn('⚠️  Caractéristiques éclatés :', e.message); }
      await client.query(`CREATE TABLE IF NOT EXISTS eclates_vues (
        id SERIAL PRIMARY KEY,
        modele_id INTEGER NOT NULL REFERENCES eclates_modeles(id) ON DELETE CASCADE,
        code TEXT,
        page INTEGER NOT NULL,
        ordre INTEGER DEFAULT 0,
        nom_en TEXT,
        nom_fr TEXT,
        assembly_ref TEXT,
        clip JSONB,
        reperes JSONB DEFAULT '[]'::jsonb,
        ocr BOOLEAN DEFAULT FALSE,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`CREATE TABLE IF NOT EXISTS eclates_lignes (
        id SERIAL PRIMARY KEY,
        vue_id INTEGER NOT NULL REFERENCES eclates_vues(id) ON DELETE CASCADE,
        ordre INTEGER DEFAULT 0,
        pos TEXT,
        ref TEXT,
        desc_en TEXT,
        desc_fr TEXT,
        desc_fr_auto TEXT,
        qty TEXT,
        note TEXT,
        cable BOOLEAN DEFAULT FALSE,
        modifie_par TEXT,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_ecl_vues_modele ON eclates_vues(modele_id)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_ecl_lignes_vue ON eclates_lignes(vue_id)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_ecl_lignes_ref ON eclates_lignes(ref)`);
      // Ligne de renvoi vers une autre vue (étiquettes « Page N » des vues d'ensemble)
      await client.query(`ALTER TABLE eclates_lignes ADD COLUMN IF NOT EXISTS vue_cible TEXT`);

      // ── Fil d'équipe (discussions / annonces internes) ─────────────
      await client.query(`CREATE TABLE IF NOT EXISTS discussion_messages (
        id SERIAL PRIMARY KEY,
        parent_id INTEGER,
        user_id INTEGER,
        user_nom TEXT,
        contenu TEXT NOT NULL,
        pinned BOOLEAN DEFAULT FALSE,
        archived BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`ALTER TABLE discussion_messages ADD COLUMN IF NOT EXISTS parent_id INTEGER`);
      await client.query(`CREATE TABLE IF NOT EXISTS discussion_reactions (
        id SERIAL PRIMARY KEY,
        message_id INTEGER REFERENCES discussion_messages(id) ON DELETE CASCADE,
        user_id INTEGER,
        user_nom TEXT,
        emoji TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(message_id, user_id, emoji)
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_disc_msg_created ON discussion_messages(created_at DESC)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_disc_react_msg ON discussion_reactions(message_id)`);

      // ── Devis VosFactures ──────────────────────────────────────────
      await client.query(`CREATE TABLE IF NOT EXISTS devis (
        id SERIAL PRIMARY KEY,
        vf_id BIGINT UNIQUE,
        numero TEXT,
        distributeur_nom TEXT,
        client_email TEXT,
        date_devis TEXT,
        date_expiration TEXT,
        montant NUMERIC(12,2),
        devise TEXT DEFAULT 'EUR',
        statut TEXT DEFAULT 'ouvert',
        vf_statut TEXT,
        lignes JSONB DEFAULT '[]',
        notes TEXT,
        nb_relances INTEGER DEFAULT 0,
        derniere_relance TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      await client.query(`CREATE TABLE IF NOT EXISTS devis_relances (
        id SERIAL PRIMARY KEY,
        devis_id INTEGER REFERENCES devis(id) ON DELETE CASCADE,
        date_envoi TIMESTAMPTZ DEFAULT NOW(),
        email_dest TEXT,
        statut TEXT DEFAULT 'envoyé',
        notes TEXT
      )`);
      // Signature en ligne des devis / bons de commande (même mécanique que les bons de prêt)
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS doc_type TEXT DEFAULT 'devis'`);   // 'devis' | 'bdc'
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS token_signature TEXT`);
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS signataire_nom TEXT`);
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS signature_data TEXT`);
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS pdf_data TEXT`);
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS sign_ip TEXT`);
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS sign_ua TEXT`);
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ`);
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS signature_email TEXT`);   // e-mail où le lien a été envoyé
      await client.query(`CREATE INDEX IF NOT EXISTS idx_devis_token ON devis(token_signature)`);
      // Source du document (VosFactures ou Pennylane) — même table, mêmes fonctions
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'vosfactures'`);
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS pennylane_id BIGINT`);
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS doc_url TEXT`);   // lien PDF public du document (Pennylane) pour l'affichage à l'identique
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS pdf_sha256 TEXT`);  // empreinte du PDF signé (intégrité)
      await client.query(`ALTER TABLE devis ADD COLUMN IF NOT EXISTS pdf_seal TEXT`);    // cachet électronique Éloflex (RSA-SHA256 de l'empreinte)
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_devis_plid ON devis(pennylane_id) WHERE pennylane_id IS NOT NULL`);
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS pays TEXT`);
      // pays NULL sur users = admin global (voit tous les pays)
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS ref_suede TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS date_envoi_suede TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS confirmation_recue BOOLEAN DEFAULT FALSE`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS date_confirmation TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS transporteur_retour TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS date_retour TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS preuve_livraison_filename TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS preuve_livraison_url TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS preuve_livraison_mime TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS preuve_livraison_taille INTEGER`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS date_depart TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS preuve_livraison_storage TEXT`);
      await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS preuve_livraison_uploaded_at TIMESTAMPTZ`);
    } catch(e) { /* déjà présentes */ }

    // ── Utilisateurs et sessions ─────────────────────────────────
    await client.query(`CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      nom TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','operateur','consultation','utilisateur')),
      permissions JSONB NOT NULL DEFAULT '{}',
      actif BOOLEAN DEFAULT TRUE,
      last_login TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    try {
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '{}'`);
      await client.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check`);
      await client.query(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','operateur','consultation','utilisateur'))`);
      await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS langue TEXT NOT NULL DEFAULT 'fr'`);
    } catch(e) { /* migration silencieuse */ }

    // ── Commande Suède : réappro pièces auprès d'Eloflex AB ──
    await client.query(`CREATE TABLE IF NOT EXISTS commandes_suede (
      id SERIAL PRIMARY KEY,
      numero_bc TEXT NOT NULL,
      vf_id INTEGER,
      fournisseur TEXT DEFAULT 'Eloflex AB',
      date_commande DATE,
      transporteur TEXT,
      num_suivi TEXT,
      date_livraison DATE,
      statut TEXT DEFAULT 'En cours',
      stock_integre BOOLEAN DEFAULT FALSE,
      integre_le TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )`);
    await client.query(`CREATE TABLE IF NOT EXISTS commandes_suede_lignes (
      id SERIAL PRIMARY KEY,
      commande_id INTEGER REFERENCES commandes_suede(id) ON DELETE CASCADE,
      catalogue_id INTEGER REFERENCES catalogue(id),
      reference TEXT,
      designation TEXT,
      quantite_commandee INTEGER DEFAULT 1,
      quantite_recue INTEGER,
      reliquat INTEGER DEFAULT 0,
      ordre INTEGER DEFAULT 0
    )`);

    // Réparation d'anciennes versions de ces tables (une reconstruction antérieure
    // utilisait d'autres noms de colonnes). On aligne sur la convention actuelle :
    // commande_id, reference, integre_le, ordre.
    try {
      const colsLignes = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name='commandes_suede_lignes'`
      );
      const nomsLignes = colsLignes.rows.map(r => r.column_name);
      // Colonne de liaison : doit s'appeler commande_id
      if (!nomsLignes.includes('commande_id')) {
        if (nomsLignes.includes('commande_suede_id')) {
          await client.query(`ALTER TABLE commandes_suede_lignes RENAME COLUMN commande_suede_id TO commande_id`);
        } else {
          await client.query(`ALTER TABLE commandes_suede_lignes ADD COLUMN commande_id INTEGER REFERENCES commandes_suede(id) ON DELETE CASCADE`);
        }
      }
      // Ancienne colonne "ref" → "reference"
      if (!nomsLignes.includes('reference')) {
        if (nomsLignes.includes('ref')) {
          await client.query(`ALTER TABLE commandes_suede_lignes RENAME COLUMN ref TO reference`);
        } else {
          await client.query(`ALTER TABLE commandes_suede_lignes ADD COLUMN reference TEXT`);
        }
      }
      for (const [col, ddl] of [
        ['catalogue_id', 'INTEGER REFERENCES catalogue(id)'],
        ['designation', 'TEXT'],
        ['quantite_commandee', 'INTEGER DEFAULT 1'],
        ['quantite_recue', 'INTEGER'],
        ['reliquat', 'INTEGER DEFAULT 0'],
        ['ordre', 'INTEGER DEFAULT 0']
      ]) {
        if (!nomsLignes.includes(col)) {
          await client.query(`ALTER TABLE commandes_suede_lignes ADD COLUMN IF NOT EXISTS ${col} ${ddl}`);
        }
      }
      // Index sur la bonne colonne
      await client.query(`CREATE INDEX IF NOT EXISTS idx_cs_lignes ON commandes_suede_lignes(commande_id)`);

      // commandes_suede : colonnes attendues par le code actuel
      const colsCmd = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name='commandes_suede'`
      );
      const nomsCmd = colsCmd.rows.map(r => r.column_name);
      // Ancienne colonne "stock_integre_at" → "integre_le"
      if (!nomsCmd.includes('integre_le') && nomsCmd.includes('stock_integre_at')) {
        await client.query(`ALTER TABLE commandes_suede RENAME COLUMN stock_integre_at TO integre_le`);
      }
      for (const [col, ddl] of [
        ['numero_bc', 'TEXT'],
        ['vf_id', 'INTEGER'],
        ['fournisseur', "TEXT DEFAULT 'Eloflex AB'"],
        ['date_commande', 'DATE'],
        ['transporteur', 'TEXT'],
        ['num_suivi', 'TEXT'],
        ['date_livraison', 'DATE'],
        ['statut', "TEXT DEFAULT 'En cours'"],
        ['stock_integre', 'BOOLEAN DEFAULT FALSE'],
        ['integre_le', 'TIMESTAMP'],
        ['emplacement_reception', 'TEXT'],
        ['created_at', 'TIMESTAMP DEFAULT NOW()'],
        ['updated_at', 'TIMESTAMP DEFAULT NOW()']
      ]) {
        await client.query(`ALTER TABLE commandes_suede ADD COLUMN IF NOT EXISTS ${col} ${ddl}`);
      }
    } catch(e) { console.error('[MIGRATION SUEDE]', e.message); }

    // Table de sessions PostgreSQL (connect-pg-simple)
    await client.query(`CREATE TABLE IF NOT EXISTS "user_sessions" (
      "sid" varchar NOT NULL COLLATE "default",
      "sess" json NOT NULL,
      "expire" timestamp(6) NOT NULL,
      CONSTRAINT "session_pkey" PRIMARY KEY ("sid") NOT DEFERRABLE INITIALLY IMMEDIATE
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "user_sessions" ("expire")`);

    // Table des lignes de commande (désignation, référence, quantité — comme intervention_produits)
    await client.query(`CREATE TABLE IF NOT EXISTS commandes_lignes (
      id SERIAL PRIMARY KEY,
      commande_id INTEGER NOT NULL REFERENCES commandes(id) ON DELETE CASCADE,
      designation TEXT NOT NULL,
      reference TEXT,
      quantite INTEGER NOT NULL DEFAULT 1,
      ordre INTEGER DEFAULT 0
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_commandes_lignes_cmd ON commandes_lignes(commande_id)`);

    await client.query(`CREATE TABLE IF NOT EXISTS commandes_retour_lignes (
      id SERIAL PRIMARY KEY,
      commande_id INTEGER NOT NULL REFERENCES commandes(id) ON DELETE CASCADE,
      designation TEXT NOT NULL,
      reference TEXT,
      quantite INTEGER NOT NULL DEFAULT 1,
      ordre INTEGER DEFAULT 0
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_retour_lignes_cmd ON commandes_retour_lignes(commande_id)`);
    // Vue tableur : colonne « Docs FRE » du fichier Excel (Oui / Non / Partielle)
    await client.query(`ALTER TABLE commandes ADD COLUMN IF NOT EXISTS docs_fre TEXT`);

    // ── Retours démo : compte rendu de réception d'un fauteuil de démonstration ──
    await client.query(`CREATE TABLE IF NOT EXISTS retours_demo (
      id SERIAL PRIMARY KEY,
      commande_id INTEGER REFERENCES commandes(id) ON DELETE SET NULL,
      pret_id INTEGER REFERENCES prets(id) ON DELETE SET NULL,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      distributeur_nom TEXT,
      distributeur_email TEXT,
      modele TEXT,
      num_serie TEXT,
      date_reception DATE DEFAULT CURRENT_DATE,
      transporteur TEXT DEFAULT 'DSV',
      num_suivi TEXT,
      receptionnaire TEXT,
      carton_origine BOOLEAN,
      mousses_presentes BOOLEAN,
      etat_general TEXT,
      nettoyage TEXT DEFAULT 'propre',
      commentaire TEXT,
      pieces JSONB DEFAULT '[]'::jsonb,
      fact_forfait_retour BOOLEAN DEFAULT TRUE,
      fact_forfait_carton BOOLEAN DEFAULT FALSE,
      montant_forfait_retour NUMERIC DEFAULT 0,
      montant_forfait_carton NUMERIC DEFAULT 0,
      montant_nettoyage NUMERIC DEFAULT 0,
      total_pieces_facturees NUMERIC DEFAULT 0,
      total_pieces_offertes NUMERIC DEFAULT 0,
      total_facture NUMERIC DEFAULT 0,
      statut TEXT DEFAULT 'brouillon',
      envois JSONB DEFAULT '[]'::jsonb,
      pl_invoice_id TEXT,
      pl_invoice_num TEXT,
      cree_par INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_retours_demo_serie ON retours_demo(num_serie)`);
    await client.query(`ALTER TABLE retours_demo ADD COLUMN IF NOT EXISTS pl_quote_id TEXT`);
    await client.query(`ALTER TABLE retours_demo ADD COLUMN IF NOT EXISTS pl_quote_num TEXT`);
    await client.query(`ALTER TABLE retours_demo ADD COLUMN IF NOT EXISTS transfert_id INTEGER`);
    await client.query(`ALTER TABLE retours_demo ADD COLUMN IF NOT EXISTS factures JSONB DEFAULT '[]'::jsonb`);
    await client.query(`CREATE TABLE IF NOT EXISTS retours_demo_photos (
      id SERIAL PRIMARY KEY,
      retour_id INTEGER NOT NULL REFERENCES retours_demo(id) ON DELETE CASCADE,
      etape TEXT NOT NULL DEFAULT 'ensemble',
      filename TEXT NOT NULL,
      filename_thumb TEXT,
      legende TEXT,
      taille INTEGER,
      mime TEXT,
      ordre INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_retours_demo_photos ON retours_demo_photos(retour_id)`);

    console.log("✅ Tables créées");

    // Paramètres par défaut
    for (const [cle, valeur] of [
      ['relance_jours','7'], ['stock_alerte_defaut','2'],
      ['mode_sombre','0'], ['nom_societe','Éloflex France'], ['portail_actif','1'],
      ['sync_vf_auto','1'],
      ['app_url',''],
      ['stock_gestion_active','1'],
      ['email_notifications','0'],
      ['email_smtp_host',''],
      ['email_smtp_port','587'],
      ['email_smtp_user',''],
      ['email_smtp_pass',''],
      ['email_from',''],
      // Retours démo : forfaits HT et destinataires par défaut du compte rendu
      ['espace_distributeurs_actif','1'],
      ['espace_prix_visibles','0'],   // prix distributeur affichés dans l'espace distributeur (0 = masqués)
      ['espace_lien_auto','1'],      // adresse déjà dans une fiche : lien envoyé automatiquement (sav@ prévenu) ; 0 = validation par l'équipe
      // Ordre d'affichage des éclatés (noms sans « Eloflex », séparés par des virgules ; les autres suivent)
      ['eclates_ordre','L2, R, H2, L, F, D2, P, X, K, H, F Pre 2022, D2 Pre 2022, P Pre 2022, S1, C'],
      ['retour_demo_forfait_retour','50'],
      ['retour_demo_forfait_carton','90'],
      ['retour_demo_nettoyage_base','0'],
      ['retour_demo_nettoyage_complet','0'],
      ['retour_demo_emails','frederic@eloflex.fr, info@eloflex.fr, sav@eloflex.fr']
    ]) {
      await client.query(
        'INSERT INTO parametres (cle,valeur) VALUES ($1,$2) ON CONFLICT (cle) DO NOTHING',
        [cle, valeur]
      );
    }

    // Données de démo uniquement si vide
    const { rows } = await client.query('SELECT COUNT(*)::int AS n FROM clients');
    if (rows[0].n === 0) {
      console.log('⏳ Insertion des données de démo...');
      const c1 = await client.query(
        "INSERT INTO clients (nom,contact,email,tel,ville,type,token_portail) VALUES ($1,$2,$3,$4,$5,$6,md5(random()::text)) RETURNING id",
        ['Orthopédic Sud','Marie Dupont','marie@orthosud.fr','04 91 23 45 67','Marseille','Distributeur']
      );
      const c2 = await client.query(
        "INSERT INTO clients (nom,contact,email,tel,ville,type,token_portail) VALUES ($1,$2,$3,$4,$5,$6,md5(random()::text)) RETURNING id",
        ['MobilAide Nord','Pierre Lambert','pierre@mobilaide.fr','03 20 98 76 54','Lille','Distributeur']
      );
      const c3 = await client.query(
        "INSERT INTO clients (nom,contact,email,tel,ville,type,token_portail) VALUES ($1,$2,$3,$4,$5,$6,md5(random()::text)) RETURNING id",
        ['HandiConfort','Sophie Martin','sophie@handi.fr','05 56 12 34 56','Bordeaux','Distributeur']
      );
      const id1 = c1.rows[0].id, id2 = c2.rows[0].id, id3 = c3.rows[0].id;
      await client.query("INSERT INTO fauteuils (client_id,modele,serie,annee,couleur,date_achat,num_facture,duree_garantie_mois) VALUES ($1,'Eloflex L','EL-2021-0042',2021,'Anthracite','2021-04-15','VF-2021-0089',24)",[id1]);
      await client.query("INSERT INTO fauteuils (client_id,modele,serie,annee,couleur,date_achat,num_facture,duree_garantie_mois) VALUES ($1,'Eloflex M+','EM-2023-0118',2023,'Noir','2023-09-02','VF-2023-0312',24)",[id1]);
      await client.query("INSERT INTO fauteuils (client_id,modele,serie,annee,couleur,date_achat,num_facture,duree_garantie_mois) VALUES ($1,'Eloflex L','EL-2022-0087',2022,'Gris','2022-06-20','VF-2022-0201',24)",[id2]);
      await client.query("INSERT INTO fauteuils (client_id,modele,serie,annee,couleur,date_achat,num_facture,duree_garantie_mois) VALUES ($1,'Eloflex S','ES-2024-0005',2024,'Bleu','2024-01-10','VF-2024-0014',24)",[id3]);
      for (const [ref,des,fou,reffou,px,stock,alerte] of [
        ['MOT-L-001','Moteur électrique gauche 24V','Eloflex AB','ELO-M24-G',245,3,2],
        ['MOT-D-001','Moteur électrique droit 24V','Eloflex AB','ELO-M24-D',245,3,2],
        ['BAT-25AH-01','Batterie Li-Ion 25Ah','Eloflex AB','ELO-BAT25',380,2,2],
        ['CHG-240V-01','Chargeur 24V 8A','Eloflex AB','ELO-CHG8A',67,5,3],
        ['KIT-REV-001','Kit révision complet','Eloflex AB','ELO-KIT-REV',89,10,3],
        ['VIS-M5-010','Kit visserie M5','Local','VIS-M5-10PK',8.5,20,5],
        ['JOY-V2-001','Joystick de remplacement V2','Eloflex AB','ELO-JOY-V2',130,4,2],
        ['ROU-FRN-01','Roue avant gauche+droite','Eloflex AB','ELO-ROA-KIT',55,8,3],
      ])
        await client.query(
          'INSERT INTO catalogue (ref,designation,fournisseur,ref_fournisseur,pxht,stock,stock_alerte) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',
          [ref,des,fou,reffou,px,stock,alerte]
        );
      console.log('✅ Données de démo insérées');
    } else {
      console.log('ℹ️  Base déjà peuplée, données de démo ignorées');
    }

  } finally {
    try { await client.query('RESET lock_timeout'); } catch (_) {}
    client.release();
  }
}

// Exécution directe via npm run init-db
if (require.main === module) {
  initDB()
    .then(() => { console.log('✅ Init terminée'); process.exit(0); })
    .catch(e => { console.error('❌ Erreur init-db :', e.message); console.error(e.stack); process.exit(1); });
}

module.exports = { initDB };