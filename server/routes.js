// server/routes.js v2 — PostgreSQL
const express  = require('express');
const crypto   = require('crypto');
const XLSX     = require('xlsx');
const bcrypt   = require('bcryptjs');
const db       = require('./db');
const { upload, uploadExcel, uploadPreuveLivraison, makeThumb, deleteFiles, savePreuveLivraison, deletePreuveLivraisonFile, savePhoto, getPhotoUrl } = require('./uploads');
const router   = express.Router();

// ── Auth : routes publiques (login/logout/me) ──────────────────────
router.post('/auth/login', async (req, res) => {
  try {
    const { email, mot_de_passe } = req.body;
    // Langue choisie sur la page de connexion (FR / EN / SV) : s'applique à la session ; SV = appli en anglais + éclatés en suédois
    const lgChoisie = ['fr', 'en', 'sv'].includes(req.body.langue) ? req.body.langue : null;
    if (!email || !mot_de_passe) return res.status(400).json({ error: 'Email et mot de passe requis' });
    const user = await db.get(
      'SELECT * FROM users WHERE LOWER(email)=$1 AND actif=TRUE', [email.toLowerCase().trim()]
    );
    if (!user) return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
    const ok = await bcrypt.compare(mot_de_passe, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
    await db.run('UPDATE users SET last_login=NOW() WHERE id=$1', [user.id]);
    // Nouvel identifiant de session à chaque connexion (un identifiant obtenu avant la connexion ne sert plus à rien)
    req.session.regenerate(errR => {
      if (errR) return res.status(500).json({ error: 'Erreur session' });
      req.session.user = {
        id: user.id, nom: user.nom, email: user.email, role: user.role,
        permissions: user.permissions || {}, langue: lgChoisie ? (lgChoisie === 'fr' ? 'fr' : 'en') : (user.langue || 'fr'),
        pays: user.pays || null, _verif: Date.now()
      };
      if (lgChoisie) req.session.user.langue_eclates = lgChoisie;
      req.session.save(err => {
        if (err) return res.status(500).json({ error: 'Erreur session' });
        res.json({ ok: true, user: req.session.user });
      });
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/auth/logout', (req, res) => {
  req.session.destroy(() => { res.clearCookie('sav.sid'); res.json({ ok: true }); });
});

router.get('/auth/me', (req, res) => {
  if (!req.session?.user) return res.status(401).json({ error: 'Non authentifié' });
  res.json(req.session.user);
});

router.get('/auth/setup-status', async (req, res) => {
  try {
    const r = await db.get('SELECT COUNT(*)::int AS n FROM users');
    res.json({ setup_needed: (r?.n || 0) === 0 });
  } catch (e) { res.json({ setup_needed: true }); }
});

router.post('/auth/setup', async (req, res) => {
  try {
    const count = await db.get('SELECT COUNT(*)::int AS n FROM users');
    if ((count?.n || 0) > 0) return res.status(403).json({ error: 'Un compte administrateur existe déjà.' });
    const { nom, email, mot_de_passe } = req.body;
    if (!nom || !email || !mot_de_passe) return res.status(400).json({ error: 'Tous les champs sont requis.' });
    if (mot_de_passe.length < 8) return res.status(400).json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' });
    const hash = await bcrypt.hash(mot_de_passe, 12);
    const user = await db.run(
      "INSERT INTO users (nom, email, password_hash, role, permissions) VALUES ($1,$2,$3,'admin','{}') RETURNING id, nom, email, role",
      [nom.trim(), email.toLowerCase().trim(), hash]
    );
    req.session.user = { id: user.id, nom: user.nom, email: user.email, role: 'admin', permissions: {}, langue: 'fr' };
    req.session.save(() => res.json({ ok: true, message: `Compte admin créé pour ${user.nom}. Bienvenue !` }));
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'Cet email est déjà utilisé.' });
    res.status(500).json({ error: e.message });
  }
});

// ── Middleware d'authentification ──────────────────────────────────
// Routes publiques protégées par jeton (signature en ligne côté client/distributeur,
// qui n'est PAS connecté) : elles gèrent elles-mêmes leur token_signature.
const PUBLIC_TOKEN_PREFIXES = ['/devis-public/', '/pret-public/', '/contrat-public/', '/espace/lien'];
router.use((req, res, next) => {
  if (PUBLIC_TOKEN_PREFIXES.some(p => req.path.startsWith(p))) return next();
  if (!req.session?.user) return res.status(401).json({ error: 'Non authentifié', redirect: '/login' });
  res.locals.user = req.session.user;
  // Session « distributeur » (espace distributeurs) : uniquement les éclatés et le bon de commande
  if (req.session.user.role === 'distributeur') {
    const esp = require('./espace-distributeurs');
    if (!esp.routeAutoriseeDistributeur(req.method, req.path)) return res.status(403).json({ error: 'Accès réservé à l’équipe Eloflex' });
    // Accès permanent résilié → session fermée immédiatement
    return esp.accesToujoursActif(db, req.session.user.acces_id).then(ok => {
      if (ok) return next();
      req.session.destroy(() => res.status(401).json({ error: 'Accès résilié', redirect: '/espace?erreur=resilie' }));
    }).catch(() => next());
  }
  // Compte de l'équipe : revérifié en base au plus toutes les 60 s. Compte désactivé ou supprimé → déconnecté ;
  // rôle et droits modifiés par un administrateur → appliqués tout de suite (sans attendre la fin de la session de 7 jours).
  const su = req.session.user;
  if (su.id && Date.now() - (su._verif || 0) > 60 * 1000) {
    return db.get('SELECT actif, role, permissions FROM users WHERE id=$1', [su.id]).then(row => {
      if (!row || !row.actif) return req.session.destroy(() => res.status(401).json({ error: 'Compte désactivé', redirect: '/login' }));
      su.role = row.role; su.permissions = row.permissions || {}; su._verif = Date.now();
      next();
    }).catch(() => next());
  }
  next();
});
// Ferme toutes les sessions ouvertes d'un compte (désactivation, suppression, nouveau mot de passe)
async function _fermerSessionsUtilisateur(userId, sauf) {
  try {
    await db.run(`DELETE FROM user_sessions WHERE (sess->'user'->>'id') = $1 AND sid <> $2`, [String(userId), sauf || '']);
  } catch (e) { console.error('[sessions] fermeture :', e.message); }
}

// ── Garde anti-aspiration : volume de lectures / balayage de fiches → suspension + alerte e-mail aux admins ──
const _secu = require('./securite-acces');
router.use(_secu.garde({ db, alerter: _secu.fabriquerAlerte({ db, sendBrevoMail: (o) => sendBrevoMail(o) }) }));

// ── Formatage universel des numéros de téléphone → « 09 67 66 51 29 » ──────
// Appliqué à l'enregistrement pour que toutes les bases stockent le même format.
function fmtTel(v) {
  if (v == null) return v;
  const raw = String(v).trim(); if (!raw) return raw;
  let d = raw.replace(/[^\d+]/g, ''); let plus = false;
  if (/^\+33/.test(d)) d = '0' + d.slice(3);
  else if (/^0033/.test(d)) d = '0' + d.slice(4);
  else if (d[0] === '+') { plus = true; d = d.slice(1); }
  d = d.replace(/\D/g, ''); if (!d) return raw;
  const pairs = d.match(/\d{1,2}/g) || [];
  return (plus ? '+' : '') + pairs.join(' ');
}

// ── Helpers de permission ──────────────────────────────────────────
// Détermine le module depuis le chemin de la route
function moduleFromPath(p) {
  if (p.startsWith('/carte'))                       return 'carte';
  if (p.startsWith('/clients'))                     return 'clients';
  if (p.startsWith('/fauteuils')||p.startsWith('/interventions')) return 'interventions';
  if (p.startsWith('/demandes-info'))               return 'demandes';
  if (p.startsWith('/prets'))                       return 'prets';
  if (p.startsWith('/expeditions'))                 return 'expeditions';
  if (p.startsWith('/commandes'))                   return 'commandes';
  if (p.startsWith('/produits')||p.startsWith('/catalogue')) return 'catalogue';
  if (p.startsWith('/eclates'))                     return 'eclates';
  if (p.startsWith('/tarif'))                       return 'eclates';   // Tarif distributeurs : mêmes droits que les éclatés
  if (p.startsWith('/inventaires'))                 return 'catalogue';
  if (p.startsWith('/rapports')||p.startsWith('/export')) return 'rapports';
  if (p.startsWith('/alertes'))                     return 'alertes';
  if (p.startsWith('/demo-retours'))                return 'retours-demo';
  if (p.startsWith('/retours'))                     return 'retours_suede';
  if (p.startsWith('/transferts'))                  return 'transferts';
  if (p.startsWith('/parametres'))                  return 'parametres';
  // Routes qui n'étaient rattachées à aucun module (lisibles par tout compte connecté) :
  // désormais soumises aux droits du module concerné.
  if (p.startsWith('/devis'))                       return 'devis';
  if (p.startsWith('/contrats-cadre'))              return 'prets';
  if (p.startsWith('/documents-signes/fichier'))    return null;         // contrôlé dans la route, selon le document (prêt ou commande)
  if (p.startsWith('/documents-signes'))            return 'prets';
  if (p.startsWith('/demos'))                       return 'parc-demo';
  if (p.startsWith('/discussions'))                 return 'discussions';
  if (p.startsWith('/notes'))                       return 'commandes';
  if (p.startsWith('/stats') || p.startsWith('/logs')) return 'dashboard';
  if (p.startsWith('/pennylane') || p.startsWith('/vosfactures') || p.startsWith('/paiement-vf') || p.startsWith('/tracking')) return 'commandes';
  if (p.startsWith('/stock'))                       return 'catalogue';
  if (p.startsWith('/doublons-vf') || p.startsWith('/espace/demandes')) return 'clients';
  return null;
}
// Droit effectif d'un compte sur un module : 'write' | 'read' | 'none'.
// « Masqué » (hidden) = aucun accès, y compris par l'API. Modules sans réglage : module parent.
const _PERM_PARENT = { carte: 'clients', eclates: 'catalogue', devis: 'commandes', dashboard: 'commandes', 'parc-demo': 'commandes',
  discussions: 'commandes', 'commande-suede': 'commandes', inventaire: 'catalogue' };
function permModule(user, module) {
  if (!user) return 'none';
  if (user.role === 'admin') return 'write';
  const perms = user.permissions || {};
  let p = perms[module];
  if (p === undefined && module === 'retours-demo') p = perms['retours_demo'] !== undefined ? perms['retours_demo'] : perms['commandes'];
  if (p === undefined && _PERM_PARENT[module]) p = perms[_PERM_PARENT[module]];
  return p === 'write' || p === 'read' ? p : 'none';
}

// Middleware de protection en écriture par module (s'applique aux non-admins)
router.use((req, res, next) => {
  if (PUBLIC_TOKEN_PREFIXES.some(p => req.path.startsWith(p))) return next(); // routes publiques par jeton
  const user = res.locals.user;
  if (!user || user.role === 'admin') return next(); // Admin : accès total

  const module = moduleFromPath(req.path);
  if (!module) return next(); // Route système (auth, VF sync...) : déjà protégée
  // 'hidden' (« Masqué » dans l'écran des droits) = 'none' : plus de lecture possible par l'API
  const perm = permModule(user, module);
  // Envoi des éclatés par e-mail : la lecture suffit (rien n'est modifié)
  if (req.method === 'POST' && req.path === '/eclates/envoyer-mail' && perm === 'read') return next();
  // Ajout d'un fauteuil / d'une pièce à un bon de commande Suède depuis les éclatés : la route vérifie elle-même la liste des personnes autorisées
  if (req.method === 'POST' && req.path === '/eclates-bc-suede/ajouter' && perm === 'read') return next();
  // Méthodes en écriture : exiger 'write'
  if (['POST','PUT','DELETE','PATCH'].includes(req.method) && perm !== 'write') {
    return res.status(403).json({ error: `Accès en écriture refusé sur le module "${module}".` });
  }
  // Lecture : exiger au moins 'read' ou 'write'
  if (req.method === 'GET' && perm === 'none') {
    return res.status(403).json({ error: `Accès refusé sur le module "${module}".` });
  }
  next();
});

// ── Journal d'activité : enregistre chaque écriture réussie (POST/PUT/PATCH/DELETE) ──
// Placé APRÈS le contrôle de permissions : on ne journalise que les actions autorisées.
const LOG_SKIP = ['/login', '/logout', '/me', '/setup', '/session', '/logs'];
router.use((req, res, next) => {
  const method = req.method;
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return next();
  const chemin = req.path;
  if (LOG_SKIP.some(s => chemin === s || chemin.startsWith(s + '/'))) return next();
  res.on('finish', () => {
    try {
      if (res.statusCode >= 400) return; // n'enregistre que les opérations réussies
      const user = res.locals.user || {};
      let module = moduleFromPath(chemin);
      if (!module) { const seg = chemin.split('/').filter(Boolean)[0]; module = seg || 'autre'; }
      const action = method === 'POST' ? 'Ajout' : method === 'DELETE' ? 'Suppression' : 'Modification';
      const m = chemin.match(/\/(\d+)(?:\/|$)/);
      const cible = m ? m[1] : null;
      db.run(
        `INSERT INTO activity_logs (user_id, user_nom, action, module, methode, chemin, cible_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [user.id || null, user.nom || user.email || '—', action, module, method, chemin, cible]
      ).catch(() => {});
    } catch (_) {}
  });
  next();
});

function requireRole(...roles) {
  return (req, res, next) => {
    const userRole = res.locals.user?.role;
    if (!res.locals.user) return res.status(403).json({ error: 'Non authentifié' });
    if (roles.length && !roles.includes(userRole)) return res.status(403).json({ error: 'Accès refusé pour ce rôle' });
    next();
  };
}
const requireAuth = requireRole();
const adminOnly = requireRole('admin');
// Admin, opérateur, OU utilisateur ayant le droit « écriture » sur le module concerné
// (les comptes « utilisateur » à droits complets n'étaient pas reconnus : relances devis, signature, e-mails… refusés).
const _MODULE_ECRITURE = [
  ['/devis', 'devis', 'commandes'], ['/pennylane', 'commandes'], ['/commandes-suede', 'commande-suede', 'commandes'],
  ['/demo-retours', 'retours-demo', 'commandes'], ['/commandes', 'commandes'], ['/notes', 'commandes', 'discussions'], ['/catalogue', 'catalogue'], ['/stock', 'catalogue'],
];
function _droitEcriture(user, chemin) {
  const perms = (user && user.permissions) || {};
  const e = _MODULE_ECRITURE.find(x => chemin.startsWith(x[0]));
  const mods = e ? e.slice(1) : [moduleFromPath(chemin)].filter(Boolean);
  for (const m of mods) {
    const v = perms[m] !== undefined ? perms[m] : perms[m.replace(/-/g, '_')];
    if (v !== undefined) return v === 'write';
  }
  return false;
}
const adminOrOp = (req, res, next) => {
  const user = res.locals.user;
  if (!user) return res.status(403).json({ error: 'Non authentifié' });
  if (user.role === 'admin' || user.role === 'operateur') return next();
  if (_droitEcriture(user, req.path)) return next();
  return res.status(403).json({ error: 'Accès refusé : droit « écriture » requis sur ce module' });
};

// Écriture sur la carte : admin, ou permission 'carte'=write (repli 'clients').
// Permet aux utilisateurs "droits complets" d'utiliser les outils carte sous /admin.
const carteWrite = (req, res, next) => {
  const user = res.locals.user;
  if (!user) return res.status(403).json({ error: 'Non authentifié' });
  if (user.role === 'admin') return next();
  const perms = user.permissions || {};
  let perm = perms['carte'];
  if (perm === undefined) perm = perms['clients'];
  if (perm === 'write') return next();
  return res.status(403).json({ error: 'Accès en écriture refusé sur le module "carte".' });
};

// ── Journal d'activité (logs) — lecture accessible à tout utilisateur connecté ──
router.get('/logs', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 200, 500);
    const conds = [], p = []; let i = 0;
    if (req.query.module) { conds.push(`module=$${++i}`); p.push(req.query.module); }
    if (req.query.action) { conds.push(`action=$${++i}`); p.push(req.query.action); }
    if (req.query.user)   { conds.push(`user_nom ILIKE $${++i}`); p.push('%' + req.query.user + '%'); }
    if (req.query.q)      { conds.push(`(user_nom ILIKE $${++i} OR module ILIKE $${i} OR chemin ILIKE $${i})`); p.push('%' + req.query.q + '%'); }
    // Compte sans accès au suivi commandes (ex. « éclatés uniquement ») : uniquement ses propres actions
    const u = res.locals.user || {}, pm = u.permissions || {};
    if (u.role !== 'admin' && u.role !== 'operateur' && !['read', 'write'].includes(pm.commandes) && !['read', 'write'].includes(pm.dashboard)) { conds.push(`user_id=$${++i}`); p.push(u.id || 0); }
    const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
    const rows = await db.all(`SELECT * FROM activity_logs ${where} ORDER BY created_at DESC LIMIT ${limit}`, p);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Gestion des utilisateurs (admin only) ─────────────────────────
router.get('/users', adminOnly, async (req, res) => {
  try {
    const rows = await db.all('SELECT id, nom, email, role, permissions, langue, actif, last_login FROM users ORDER BY id');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/users', adminOnly, async (req, res) => {
  try {
    const { nom, email, mot_de_passe, admin: isAdmin, permissions = {}, langue = 'fr', pays = null } = req.body;
    if (!nom || !email || !mot_de_passe) return res.status(400).json({ error: 'Nom, email et mot de passe sont requis.' });
    if (mot_de_passe.length < 8) return res.status(400).json({ error: 'Mot de passe : minimum 8 caractères.' });
    const role = isAdmin ? 'admin' : 'utilisateur';
    const hash = await bcrypt.hash(mot_de_passe, 12);
    const user = await db.run(
      'INSERT INTO users (nom, email, password_hash, role, permissions, langue, pays) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, nom, email, role, permissions, langue, actif, pays',
      [nom.trim(), email.toLowerCase().trim(), hash, role, JSON.stringify(permissions), langue || 'fr', pays || null]
    );
    res.status(201).json(user);
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'Cet email est déjà utilisé.' });
    res.status(500).json({ error: e.message });
  }
});

router.put('/users/:id', adminOnly, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const { nom, email, admin: isAdmin, permissions, actif, langue, pays } = req.body;
    if (id === res.locals.user.id && isAdmin === false) {
      return res.status(400).json({ error: 'Vous ne pouvez pas retirer votre propre accès admin.' });
    }
    const sets = [], p = [];
    let idx = 0;
    if (nom !== undefined)   { sets.push(`nom=$${++idx}`);         p.push(nom.trim()); }
    if (email !== undefined) { sets.push(`email=$${++idx}`);       p.push(email.toLowerCase().trim()); }
    if (isAdmin !== undefined){ sets.push(`role=$${++idx}`);       p.push(isAdmin ? 'admin' : 'utilisateur'); }
    if (permissions !== undefined){ sets.push(`permissions=$${++idx}`); p.push(JSON.stringify(permissions)); }
    if (langue !== undefined)     { sets.push(`langue=$${++idx}`);      p.push(langue); }
    if (actif !== undefined)      { sets.push(`actif=$${++idx}`);       p.push(Boolean(actif)); }
    if (pays !== undefined)       { sets.push(`pays=$${++idx}`);        p.push(pays || null); }
    if (!sets.length) return res.status(400).json({ error: 'Aucune modification.' });
    p.push(id);
    const user = await db.run(`UPDATE users SET ${sets.join(',')} WHERE id=$${++idx} RETURNING id, nom, email, role, permissions, langue, actif, pays`, p);
    if (!user) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    if (actif !== undefined && !actif) await _fermerSessionsUtilisateur(id, req.sessionID);
    res.json(user);
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'Cet email est déjà utilisé.' });
    res.status(500).json({ error: e.message });
  }
});

router.post('/users/:id/reset-password', adminOnly, async (req, res) => {
  try {
    const { mot_de_passe } = req.body;
    if (!mot_de_passe || mot_de_passe.length < 8) return res.status(400).json({ error: 'Mot de passe : minimum 8 caractères.' });
    const hash = await bcrypt.hash(mot_de_passe, 12);
    const user = await db.run('UPDATE users SET password_hash=$1 WHERE id=$2 RETURNING nom, email', [hash, req.params.id]);
    if (!user) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    await _fermerSessionsUtilisateur(req.params.id, req.sessionID);   // ses autres sessions sont fermées
    res.json({ ok: true, message: `Mot de passe mis à jour pour ${user.nom}.` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/users/:id', adminOnly, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (id === res.locals.user.id) return res.status(400).json({ error: 'Vous ne pouvez pas supprimer votre propre compte.' });
    await db.run('DELETE FROM users WHERE id=$1', [id]);
    await _fermerSessionsUtilisateur(id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Helpers ────────────────────────────────────────────────────────
async function param(cle) {
  const r = await db.get('SELECT valeur FROM parametres WHERE cle=$1', [cle]);
  return r ? r.valeur : null;
}

function garantieActive(dateAchat, dureeMois) {
  if (!dateAchat || !dureeMois) return null;
  const exp = new Date(dateAchat);
  exp.setMonth(exp.getMonth() + dureeMois);
  return new Date() <= exp;
}

async function logHistorique(id, auteur, champ, anc, nouv) {
  if (String(anc) === String(nouv)) return;
  await db.run(
    'INSERT INTO intervention_historique (intervention_id,auteur,champ,ancienne_valeur,nouvelle_valeur) VALUES ($1,$2,$3,$4,$5)',
    [id, auteur || 'Système', champ, String(anc ?? ''), String(nouv ?? '')]
  );
}

async function addAlerte(type, refId, message) {
  await db.run('INSERT INTO alertes (type,reference_id,message) VALUES ($1,$2,$3)', [type, refId, message]);
}

// Renumérotation des placeholders $1,$2... selon offset
function renum(sql, offset = 0) {
  let i = offset;
  return sql.replace(/\?/g, () => `$${++i}`);
}

async function getInterventions(f = {}) {
  let sql = `SELECT i.*, f.modele, f.serie, f.num_facture, f.date_achat, f.duree_garantie_mois, c.nom AS client_nom,
    (SELECT COUNT(*) FROM intervention_photos p WHERE p.intervention_id=i.id)::int AS nb_photos,
    (SELECT COUNT(*) FROM intervention_commentaires cm WHERE cm.intervention_id=i.id)::int AS nb_commentaires
    FROM interventions i
    JOIN fauteuils f ON f.id=i.fauteuil_id
    JOIN clients c ON c.id=i.client_id`;
  const conds = [], p = [];
  let idx = 0;
  if (f.fauteuil_id) { conds.push(`i.fauteuil_id=$${++idx}`); p.push(f.fauteuil_id); }
  if (f.client_id)   { conds.push(`i.client_id=$${++idx}`);   p.push(f.client_id); }
  if (f.statut)      { conds.push(`i.statut=$${++idx}`);       p.push(f.statut); }
  if (f.technicien)  { conds.push(`i.technicien=$${++idx}`);   p.push(f.technicien); }
  if (f.date_from)   { conds.push(`i.date>=$${++idx}`);        p.push(f.date_from); }
  if (f.date_to)     { conds.push(`i.date<=$${++idx}`);        p.push(f.date_to); }
  if (f.garantie !== undefined) { conds.push(`i.garantie=$${++idx}`); p.push(f.garantie); }
  // Archivage = état à part : on ne montre les archivées que sur demande, et on les
  // exclut de la liste principale (exclure_archive). Les fiches fauteuil/client gardent tout.
  if (f.archive === '1' || f.archive === true) conds.push('i.archive = TRUE');
  else if (f.exclure_archive) conds.push('i.archive IS NOT TRUE');
  if (f.q) {
    const q = `%${f.q}%`;
    conds.push(`(i.description ILIKE $${++idx} OR f.modele ILIKE $${++idx} OR f.serie ILIKE $${++idx} OR c.nom ILIKE $${++idx} OR i.envoi_numero ILIKE $${++idx} OR i.retour_numero ILIKE $${++idx})`);
    p.push(q, q, q, q, q, q);
  }
  if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
  sql += ' ORDER BY i.created_at DESC, i.id DESC';
  const rows = await db.all(sql, p);
  for (const row of rows) {
    row.produits = await db.all('SELECT * FROM intervention_produits WHERE intervention_id=$1', [row.id]);
  }
  return rows;
}

// ── CLIENTS ───────────────────────────────────────────────────────
// ── Migration ponctuelle : colonne entite_facturation_id sur clients ──
// À ouvrir UNE FOIS dans le navigateur (connecté en admin) après déploiement :
//   https://TON-APP.onrender.com/api/admin/migrer-entite-facturation
// Sans risque de la relancer plusieurs fois (IF NOT EXISTS) — tu peux laisser
// cette route en place, ou la retirer une fois la migration confirmée faite.
router.get('/admin/migrer-entite-facturation', adminOnly, async (req, res) => {
  try {
    await db.run('ALTER TABLE clients ADD COLUMN IF NOT EXISTS entite_facturation_id INTEGER REFERENCES clients(id)');
    res.send('<h2>✅ Migration effectuée</h2><p>La colonne entite_facturation_id existe désormais sur la table clients.</p>');
  } catch (e) {
    res.status(500).send(`<h2>❌ Erreur</h2><pre>${e.message}</pre>`);
  }
});

// ── Réparation : les points importés du KML n'ont jamais coché "sur_carte" sur la
//    fiche. Après rattachement des points aux fiches (client_id), on se retrouve avec
//    des fiches "sur la carte" mais case décochée → sauvegarder la fiche SUPPRIMERAIT
//    le point (syncClientCarte le retire quand sur_carte est faux). Cette route coche
//    sur_carte ET recopie les coordonnées du point sur la fiche (si absentes) pour
//    tous les clients ayant un point lié → cohérent et sûr. Idempotente.
router.get('/admin/sync-sur-carte', adminOnly, async (req, res) => {
  try {
    const c = await db.get(
      `SELECT COUNT(DISTINCT c.id)::int AS n
         FROM clients c JOIN distributeurs_carte dc ON dc.client_id = c.id
        WHERE c.sur_carte = FALSE`
    );
    await db.run(
      `UPDATE clients c
          SET sur_carte = TRUE,
              lat = COALESCE(c.lat, dc.lat),
              lng = COALESCE(c.lng, dc.lng),
              geocoded_at = COALESCE(c.geocoded_at, NOW()),
              updated_at = NOW()
         FROM distributeurs_carte dc
        WHERE dc.client_id = c.id AND c.sur_carte = FALSE`
    );
    res.json({ ok: true, fiches_corrigees: c ? c.n : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/clients', async (req, res) => {
  try {
    const q = `%${req.query.q || ''}%`;
    // Comptages via jointures groupées (bien plus rapide que 2 sous-requêtes corrélées par ligne)
    const rows = await db.all(
      `SELECT c.*,
        COALESCE(nf.n, 0) AS nb_fauteuils,
        COALESCE(ni.n, 0) AS nb_interventions,
        COALESCE(nc.n_fauteuils, 0) AS nb_fauteuils_vendus,
        nc.derniere_commande,
        COALESCE(nd.n, 0) AS nb_demandes_info
       FROM clients c
       LEFT JOIN (SELECT client_id, COUNT(*)::int AS n FROM fauteuils GROUP BY client_id) nf ON nf.client_id = c.id
       LEFT JOIN (SELECT client_id, COUNT(*)::int AS n FROM interventions GROUP BY client_id) ni ON ni.client_id = c.id
       LEFT JOIN (
         SELECT client_id,
                MAX(date_commande) AS derniere_commande,
                COUNT(*) FILTER (WHERE commande_type='fauteuil' OR type_fauteuil_neuf=TRUE OR type_fauteuil_demo=TRUE OR modele ILIKE '%eloflex%')::int AS n_fauteuils
         FROM commandes GROUP BY client_id
       ) nc ON nc.client_id = c.id
       LEFT JOIN (SELECT client_id, COUNT(*)::int AS n FROM demandes_info WHERE NOT COALESCE(essai_interne,FALSE) GROUP BY client_id) nd ON nd.client_id = c.id
       WHERE c.nom ILIKE $1 OR c.contact ILIKE $1 OR c.ville ILIKE $1
          OR c.adresse ILIKE $1 OR c.cp ILIKE $1 OR c.email ILIKE $1
       ORDER BY c.nom`,
      [q]
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Liste les distributeurs dont l'adresse (rue) est absente, avec suggestion VosFactures.
// IMPORTANT : doit être déclarée AVANT /clients/:id sinon Express la capture comme un id.
// Renvoie le réseau (reseau_carte) d'un distributeur à partir de son nom, pour
// pré-remplir le "Groupe" d'une commande. Rapprochement exact puis par memeEntite.
// IMPORTANT : déclarée AVANT /clients/:id sinon Express la capture comme un id.
router.get('/clients/reseau-par-nom', requireAuth, async (req, res) => {
  try {
    const nom = (req.query.nom || '').trim();
    if (!nom) return res.json({ reseau: null });
    // 1) correspondance exacte (insensible à la casse)
    let cl = await db.get(
      `SELECT id, nom, reseau_carte FROM clients WHERE LOWER(nom)=LOWER($1) AND reseau_carte IS NOT NULL LIMIT 1`,
      [nom]
    );
    // 2) sinon rapprochement souple sur les distributeurs qui ont un réseau
    if (!cl) {
      const candidats = await db.all(
        `SELECT id, nom, reseau_carte FROM clients WHERE type <> 'Particulier' AND reseau_carte IS NOT NULL`
      );
      cl = candidats.find(c => memeEntite(nom, c.nom)) || null;
    }
    res.json({ reseau: cl ? cl.reseau_carte : null, nom: cl ? cl.nom : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/clients/adresses-incompletes', requireAuth, async (req, res) => {
  try {
    const locaux = await db.all(`
      SELECT id, nom, vf_id, adresse, adresse2, cp, ville, pays
      FROM clients
      WHERE type <> 'Particulier'
        AND (adresse IS NULL OR TRIM(adresse) = '')
      ORDER BY nom
    `);
    let contactsVF = [];
    if (process.env.VOSFACTURES_API_TOKEN && process.env.VOSFACTURES_ACCOUNT) {
      try { contactsVF = await _fetchTousContactsVF(); } catch (_) { contactsVF = []; }
    }
    const parVfId = {};
    for (const c of contactsVF) parVfId[c.id] = c;
    const parNom = {};
    for (const c of contactsVF) {
      const k = _normaliserNomVF(c.name);
      if (k && !parNom[k]) parNom[k] = c;
    }
    const lignes = locaux.map(cl => {
      let vf = (cl.vf_id && parVfId[cl.vf_id]) ? parVfId[cl.vf_id] : (parNom[_normaliserNomVF(cl.nom)] || null);
      return {
        id: cl.id, nom: cl.nom,
        ville: cl.ville || '', cp: cl.cp || '', pays: cl.pays || 'France',
        vf_street: vf ? (vf.street || '') : '',
        vf_post_code: vf ? (vf.post_code || '') : '',
        vf_city: vf ? (vf.city || '') : '',
        suggestion_dispo: !!(vf && vf.street)
      };
    });
    res.json({
      configured: contactsVF.length > 0,
      total: lignes.length,
      avec_suggestion: lignes.filter(l => l.suggestion_dispo).length,
      lignes
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Export Excel de TOUS les distributeurs de l'appli avec leur statut carte
// (pour comparer une liste externe : présent dans l'appli ? sur la carte ?).
// ⚠ Défini AVANT /clients/:id sinon capturé comme un id.
router.get('/clients/export-distributeurs.xlsx', requireAuth, async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT c.id, c.nom, c.type, c.reseau_carte, c.ville, c.cp, c.adresse, c.tel, c.email,
              c.sur_carte, c.lat, c.lng, c.priorite, c.vf_id,
              COALESCE(nf.n,0) AS nb_fauteuils
         FROM clients c
         LEFT JOIN (SELECT client_id, COUNT(*)::int AS n FROM fauteuils GROUP BY client_id) nf ON nf.client_id=c.id
        ORDER BY c.nom`
    );
    const data = rows.map(c => ({
      'ID': c.id,
      'Nom': c.nom || '',
      'Type': c.type || '',
      'Réseau': c.reseau_carte || '',
      'Ville': c.ville || '',
      'Code postal': c.cp || '',
      'Adresse': c.adresse || '',
      'Téléphone': c.tel || '',
      'Email': c.email || '',
      'Sur la carte': c.sur_carte === true ? 'Oui' : 'Non',
      'Géolocalisé': (c.lat != null && c.lng != null) ? 'Oui' : 'Non',
      'Latitude': c.lat != null ? Number(c.lat) : '',
      'Longitude': c.lng != null ? Number(c.lng) : '',
      'Priorité': c.priorite || '',
      'Nb fauteuils': c.nb_fauteuils || 0,
      'vf_id': c.vf_id || '',
    }));
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(data.length ? data : [{ 'Nom': '' }]);
    ws['!cols'] = [{wch:8},{wch:34},{wch:12},{wch:18},{wch:20},{wch:10},{wch:36},{wch:16},{wch:28},{wch:12},{wch:11},{wch:11},{wch:11},{wch:9},{wch:11},{wch:10}];
    XLSX.utils.book_append_sheet(wb, ws, 'Distributeurs app');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="Distributeurs_app_statut_carte.xlsx"');
    res.send(buf);
  } catch(e) { console.error('[EXPORT DISTRIB]', e.message); res.status(500).json({ error: e.message }); }
});

router.get('/clients/:id', async (req, res) => {
  try {
    const cid = parseInt(req.params.id);
    if (!Number.isInteger(cid)) return res.status(404).json({ error: 'Client non rattaché (aucune fiche pour cette commande)' });
    const cl = await db.get('SELECT * FROM clients WHERE id=$1', [cid]);
    if (!cl) return res.status(404).json({ error: 'Introuvable' });
    if (cl.entite_facturation_id) {
      const ef = await db.get('SELECT id, nom FROM clients WHERE id=$1', [cl.entite_facturation_id]);
      cl.entite_facturation_nom = ef ? ef.nom : null;
    }
    const fauts = await db.all(
      `SELECT f.*,
        (SELECT COUNT(*)::int FROM interventions i WHERE i.fauteuil_id=f.id) AS nb_interventions,
        (SELECT COUNT(*)::int FROM interventions i WHERE i.fauteuil_id=f.id AND i.garantie=true) AS nb_garantie
       FROM fauteuils f WHERE f.client_id=$1 ORDER BY f.annee DESC`,
      [cl.id]
    );
    // Ordre d'achat : le plus récent en premier. date_achat est du texte (AAAA-MM-JJ ou JJ/MM/AAAA selon l'origine) ;
    // à défaut on prend l'année, puis la date de création de la fiche.
    const _cleAchat = f => {
      const d = String(f.date_achat || '').trim();
      let m = d.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
      m = d.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      if (f.annee) return `${f.annee}-00-00`;
      return '';
    };
    fauts.sort((a, b) => _cleAchat(b).localeCompare(_cleAchat(a))
      || String(b.created_at ? new Date(b.created_at).toISOString() : '').localeCompare(String(a.created_at ? new Date(a.created_at).toISOString() : ''))
      || (b.id - a.id));
    cl.fauteuils = fauts.map(f => ({ ...f, garantie_active: garantieActive(f.date_achat, f.duree_garantie_mois) }));
    cl.stats = await db.get(
      `SELECT COUNT(*)::int AS total,
        SUM(CASE WHEN garantie THEN 1 ELSE 0 END)::int AS garantie,
        SUM(CASE WHEN NOT garantie THEN 1 ELSE 0 END)::int AS hors_garantie,
        SUM(CASE WHEN statut='Ouvert' THEN 1 ELSE 0 END)::int AS ouvert
       FROM interventions WHERE client_id=$1`,
      [cl.id]
    );
    res.json(cl);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// SIREN / SIRET / TVA intracommunautaire : mis à jour seulement s'ils sont fournis (sans toucher au reste de la fiche)
// Options Privilèges / Avantage : mises à jour SEULEMENT si le champ est envoyé (booléen),
// pour que les PUT partiels (ex. ajout à la carte) n'effacent jamais ces cases.
async function _majOptionsClient(id, b) {
  const pv = (b && typeof b.privileges === 'boolean') ? b.privileges : null;
  const av = (b && typeof b.avantages === 'boolean') ? b.avantages : null;
  if (pv === null && av === null) return null;
  return db.run('UPDATE clients SET privileges=COALESCE($1,privileges), avantages=COALESCE($2,avantages) WHERE id=$3 RETURNING privileges, avantages', [pv, av, id]);
}

async function _majIdentifiantsClient(id, b) {
  if (!id || !b) return;
  const sets = [], vals = [];
  for (const k of ['siren', 'siret', 'tva']) {
    if (Object.prototype.hasOwnProperty.call(b, k)) {
      const v = b[k] == null ? null : String(b[k]).replace(/\s+/g, '').toUpperCase() || null;
      vals.push(v); sets.push(`${k}=$${vals.length}`);
    }
  }
  if (!sets.length) return;
  vals.push(id);
  await db.run(`UPDATE clients SET ${sets.join(', ')} WHERE id=$${vals.length}`, vals);
}
// ── Vérification / autocomplétion d'adresse (Base Adresse Nationale) ──
router.get('/adresse/verifier', requireAuth, async (req, res) => {
  try { res.json(await require('../scripts/controle-fiches').verifierAdresse(req.query || {})); }
  catch (e) { res.json({ statut: 'non_verifiee', message: e.message }); }
});
router.get('/adresse/suggestions', requireAuth, async (req, res) => {
  try { res.json(await require('../scripts/controle-fiches').suggestionsAdresse(req.query.q)); }
  catch (e) { res.json([]); }
});

router.post('/clients', async (req, res) => {
  try {
    const { nom, contact, email, tel, portable, ville, type, edi, sur_carte, reseau_carte,
            adresse, adresse2, cp, pays, entite_facturation_id, public_site, priorite, annotation } = req.body;
    if (!nom) return res.status(400).json({ error: 'Nom requis' });
    const token = crypto.randomBytes(20).toString('hex');
    const cl = await db.run(
      `INSERT INTO clients (nom,contact,email,tel,portable,ville,type,token_portail,edi,sur_carte,reseau_carte,
                            adresse,adresse2,cp,pays,entite_facturation_id,public_site,priorite,annotation)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
      [nom, contact||null, email||null, fmtTel(tel)||null, fmtTel(portable)||null, ville||null, type||'Distributeur', token,
       !!edi, !!sur_carte, reseau_carte||null,
       adresse||null, adresse2||null, cp||null, pays||null, entite_facturation_id||null, !!public_site, priorite||null, annotation||null]
    );
    let carte = null;
    const opts = await _majOptionsClient(cl.id, req.body);
    if (opts) Object.assign(cl, opts);
    if (sur_carte) carte = await syncClientCarte(cl.id);
    await _majIdentifiantsClient(cl.id, req.body);
    // Vérification de l'adresse (fiche créée quand même ; e-mail de contrôle si anomalie)
    let adresse_verif = null;
    try { adresse_verif = await require('../scripts/controle-fiches').apresSaisieFiche(cl.id, { creee: true }); } catch (_) {}
    res.status(201).json({ ...cl, carte, adresse_verif });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/clients/:id', async (req, res) => {
  try {
    const { nom, contact, email, tel, portable, ville, type, edi, sur_carte, reseau_carte,
            adresse, adresse2, cp, pays, entite_facturation_id, public_site, priorite, annotation } = req.body;
    const avant = await db.get('SELECT ville, adresse, cp, lat, lng, sur_carte FROM clients WHERE id=$1', [req.params.id]);
    const cl = await db.run(
      `UPDATE clients SET nom=$1,contact=$2,email=$3,tel=$4,portable=$5,ville=$6,type=$7,
       edi=$8,sur_carte=$9,reseau_carte=$10,
       adresse=$11,adresse2=$12,cp=$13,pays=$14,entite_facturation_id=$15,public_site=$16,priorite=$17,
       annotation=COALESCE($18,annotation),updated_at=NOW() WHERE id=$19 RETURNING *`,
      [nom, contact, email, fmtTel(tel), fmtTel(portable)||null, ville, type, !!edi, !!sur_carte, reseau_carte||null,
       adresse||null, adresse2||null, cp||null, pays||null,
       (entite_facturation_id && parseInt(entite_facturation_id) !== parseInt(req.params.id)) ? entite_facturation_id : null,
       !!public_site, priorite||null,
       (annotation===undefined?null:annotation),
       req.params.id]
    );
    // Adresse modifiée : les anciennes coordonnées ne valent plus rien
    if (avant && (avant.ville !== ville || avant.adresse !== (adresse||null) || avant.cp !== (cp||null))) {
      await db.run('UPDATE clients SET lat=NULL, lng=NULL WHERE id=$1', [req.params.id]);
    }
    const opts = await _majOptionsClient(req.params.id, req.body);
    if (opts && cl) Object.assign(cl, opts);
    await _majIdentifiantsClient(req.params.id, req.body);
    // Fiche jamais cochée « sur la carte » mais reliée à un point (créé sur la carte) : on la coche au lieu de supprimer le point
    if (!sur_carte && avant && !avant.sur_carte) {
      const lie = await db.get('SELECT id FROM distributeurs_carte WHERE client_id=$1 LIMIT 1', [req.params.id]);
      if (lie) { await db.run('UPDATE clients SET sur_carte=TRUE WHERE id=$1', [req.params.id]); if (cl) cl.sur_carte = true; }
    }
    const carte = await syncClientCarte(req.params.id);
    // Adresse modifiée → nouvelle vérification (e-mail de contrôle si anomalie)
    let adresse_verif = null;
    const adrChangee = avant && (avant.ville !== ville || (avant.adresse || null) !== (adresse || null) || (avant.cp || null) !== (cp || null));
    if (adrChangee || (cl && !cl.adresse_verif)) {
      try { adresse_verif = await require('../scripts/controle-fiches').apresSaisieFiche(req.params.id, { creee: false, silencieux: !adrChangee }); } catch (_) {}
    }
    res.json({ ...cl, carte, adresse_verif });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Enregistre uniquement l'annotation (information spécifique) d'une fiche ──
router.put('/clients/:id/annotation', async (req, res) => {
  try {
    const annotation = (req.body && typeof req.body.annotation === 'string') ? req.body.annotation : '';
    const row = await db.run('UPDATE clients SET annotation=$1, updated_at=NOW() WHERE id=$2 RETURNING id, annotation',
      [annotation.trim() || null, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Fiche introuvable' });
    res.json({ ok: true, annotation: row.annotation });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Poser / réparer le lien VosFactures (vf_id) d'une fiche ──────────
// Utilisé pour le rattrapage des liens manquants issus de la comparaison VF↔app.
router.post('/admin/client-set-vfid', adminOnly, async (req, res) => {
  try {
    const cid = parseInt(req.body.client_id);
    if (!Number.isInteger(cid)) return res.status(400).json({ error: 'client_id invalide' });
    const brut = req.body.vf_id;
    const vid = (brut === null || brut === '' || brut === undefined) ? null : parseInt(brut);
    if (vid !== null && !Number.isInteger(vid)) return res.status(400).json({ error: 'vf_id invalide' });
    const row = await db.run('UPDATE clients SET vf_id=$1, updated_at=NOW() WHERE id=$2 RETURNING id, nom, vf_id', [vid, cid]);
    if (!row) return res.status(404).json({ error: 'Fiche introuvable' });
    res.json({ ok: true, client: row });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Change UNIQUEMENT le Type d'une fiche (ex. passage rapide en "Particulier"
// depuis la carte), sans toucher aux autres champs. ─────────────────────────
router.post('/clients/:id/type', async (req, res) => {
  try {
    const type = (req.body && req.body.type) ? String(req.body.type).trim() : '';
    if (!type) return res.status(400).json({ error: 'type requis' });
    const row = await db.run('UPDATE clients SET type=$1, updated_at=NOW() WHERE id=$2 RETURNING id, nom, type', [type, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Fiche introuvable' });
    res.json({ ok: true, client: row });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/clients/:id/regenerer-token', async (req, res) => {
  try {
    const token = crypto.randomBytes(20).toString('hex');
    await db.run('UPDATE clients SET token_portail=$1 WHERE id=$2', [token, req.params.id]);
    res.json({ token });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/clients/:id', async (req, res) => {
  try {
    // Sécurité : ne pas effacer (en cascade) un contrat-cadre signé ni des bons de prêt
    const cc = await db.get("SELECT statut FROM contrats_cadre WHERE client_id=$1", [req.params.id]);
    const np = await db.get('SELECT COUNT(*)::int AS n FROM prets WHERE client_id=$1 OR livraison_client_id=$1', [req.params.id]);
    if ((cc && cc.statut === 'signe') || (np && np.n > 0)) {
      return res.status(409).json({ error: 'Ce distributeur a ' + (cc && cc.statut === 'signe' ? 'un contrat-cadre signé' : '') + (cc && cc.statut === 'signe' && np.n ? ' et ' : '') + (np.n ? np.n + ' bon(s) de prêt' : '') + ' : utilise plutôt « Fusionner » vers la bonne fiche pour ne rien perdre.' });
    }
    await db.run('DELETE FROM clients WHERE id=$1', [req.params.id]); res.json({ ok: true });
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── FAUTEUILS ─────────────────────────────────────────────────────
router.get('/fauteuils', async (req, res) => {
  try {
    const cid = req.query.client_id;
    let sql = 'SELECT f.*, c.nom AS client_nom FROM fauteuils f JOIN clients c ON c.id=f.client_id';
    const p = [];
    if (cid) { sql += ' WHERE f.client_id=$1'; p.push(cid); }
    sql += ' ORDER BY f.annee DESC, f.modele';
    const rows = await db.all(sql, p);
    res.json(rows.map(f => ({ ...f, garantie_active: garantieActive(f.date_achat, f.duree_garantie_mois) })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Recherche d'un fauteuil par n° de série (tolérante aux espaces/tirets). Si aucune fiche
// fauteuil n'existe mais qu'une commande porte ce n° de série, on la propose et, avec
// ?creer=1, on crée la fiche fauteuil depuis cette commande (distributeur, modèle, facture).
router.get('/fauteuils/par-serie', requireAuth, async (req, res) => {
  try {
    const brut = String(req.query.serie || '').trim();
    const norm = brut.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (norm.length < 5) return res.json({ ok: true, fauteuil: null, commande: null });
    const NS = "regexp_replace(UPPER(COALESCE(%s,'')),'[^A-Z0-9]','','g')";
    let f = await db.get(`SELECT f.*, c.nom AS client_nom FROM fauteuils f JOIN clients c ON c.id=f.client_id
                           WHERE ${NS.replace('%s','f.serie')} = $1 LIMIT 1`, [norm]);
    if (f) return res.json({ ok: true, fauteuil: f, source: 'fauteuils' });
    // Le champ num_serie d'une commande peut contenir plusieurs n° → recherche par inclusion
    const cmd = await db.get(`SELECT cmd.id, cmd.bdc, cmd.num_facture, cmd.modele, cmd.num_serie, cmd.client_id,
                                     cmd.distributeur_nom, cmd.date_commande, c.nom AS client_nom
                                FROM commandes cmd LEFT JOIN clients c ON c.id=cmd.client_id
                               WHERE ${NS.replace('%s','cmd.num_serie')} LIKE '%' || $1 || '%'
                               ORDER BY (cmd.client_id IS NOT NULL) DESC, cmd.date_commande DESC NULLS LAST, cmd.id DESC
                               LIMIT 1`, [norm]);
    if (!cmd) return res.json({ ok: true, fauteuil: null, commande: null });
    if (req.query.creer !== '1') return res.json({ ok: true, fauteuil: null, commande: cmd });
    if (!cmd.client_id) return res.status(400).json({ error: "La commande trouvée n'est rattachée à aucune fiche distributeur" });
    // Série au format saisi (majuscules, sans espaces superflus)
    const serie = brut.toUpperCase().replace(/\s+/g, '');
    await db.run(`INSERT INTO fauteuils (client_id, modele, serie, date_achat, num_facture, notes)
                  VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (serie) DO NOTHING`,
      [cmd.client_id, cmd.modele || 'Eloflex', serie, cmd.date_commande || null, cmd.num_facture || null,
       'Fiche créée depuis la commande ' + (cmd.bdc || ('#' + cmd.id)) + ' (organisation d\'un transfert).']);
    f = await db.get(`SELECT f.*, c.nom AS client_nom FROM fauteuils f JOIN clients c ON c.id=f.client_id
                       WHERE ${NS.replace('%s','f.serie')} = $1 LIMIT 1`, [norm]);
    res.json({ ok: true, fauteuil: f, source: 'cree_depuis_commande', commande: cmd });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/fauteuils/:id', async (req, res) => {
  try {
    const f = await db.get('SELECT f.*,c.nom AS client_nom FROM fauteuils f JOIN clients c ON c.id=f.client_id WHERE f.id=$1', [req.params.id]);
    if (!f) return res.status(404).json({ error: 'Introuvable' });
    f.garantie_active = garantieActive(f.date_achat, f.duree_garantie_mois);
    f.interventions = await getInterventions({ fauteuil_id: req.params.id });
    res.json(f);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/fauteuils', async (req, res) => {
  try {
    const { client_id, modele, serie, annee, couleur, date_achat, num_facture, duree_garantie_mois, notes } = req.body;
    if (!client_id || !modele || !serie) return res.status(400).json({ error: 'client_id, modele et serie requis' });
    const f = await db.run(
      'INSERT INTO fauteuils (client_id,modele,serie,annee,couleur,date_achat,num_facture,duree_garantie_mois,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',
      [client_id, modele, serie, annee||null, couleur||null, date_achat||null, num_facture||null, duree_garantie_mois||24, notes||null]
    );
    res.status(201).json(f);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/fauteuils/:id', async (req, res) => {
  try {
    const { client_id, modele, serie, annee, couleur, date_achat, num_facture, duree_garantie_mois, notes } = req.body;
    // Permet de changer le distributeur (client_id) uniquement s'il est fourni ;
    // COALESCE garde la valeur existante si client_id est absent/null.
    const f = await db.run(
      `UPDATE fauteuils SET client_id=COALESCE($1, client_id),
         modele=$2,serie=$3,annee=$4,couleur=$5,date_achat=$6,num_facture=$7,
         duree_garantie_mois=$8,notes=$9,updated_at=NOW() WHERE id=$10 RETURNING *`,
      [client_id || null, modele, serie, annee, couleur, date_achat, num_facture, duree_garantie_mois||24, notes, req.params.id]
    );
    res.json(f);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/fauteuils/:id', async (req, res) => {
  try { await db.run('DELETE FROM fauteuils WHERE id=$1', [req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── INTERVENTIONS ─────────────────────────────────────────────────
router.get('/interventions', async (req, res) => {
  try {
    const q = req.query;
    res.json(await getInterventions({
      fauteuil_id: q.fauteuil_id, client_id: q.client_id, statut: q.statut,
      q: q.q, technicien: q.technicien, date_from: q.date_from, date_to: q.date_to,
      garantie: q.garantie !== undefined ? q.garantie === '1' : undefined,
      archive: q.archive, exclure_archive: !q.archive   // liste principale : masque les archivées
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/interventions/:id', async (req, res) => {
  try {
    const i = await db.get(
      `SELECT i.*,f.modele,f.serie,f.num_facture,f.date_achat,f.duree_garantie_mois,c.nom AS client_nom
       FROM interventions i JOIN fauteuils f ON f.id=i.fauteuil_id JOIN clients c ON c.id=i.client_id
       WHERE i.id=$1`,
      [req.params.id]
    );
    if (!i) return res.status(404).json({ error: 'Introuvable' });
    i.garantie_active = garantieActive(i.date_achat, i.duree_garantie_mois);
    i.produits      = await db.all('SELECT * FROM intervention_produits WHERE intervention_id=$1', [i.id]);
    i.commentaires  = await db.all('SELECT * FROM intervention_commentaires WHERE intervention_id=$1 ORDER BY created_at', [i.id]);
    i.historique    = await db.all('SELECT * FROM intervention_historique WHERE intervention_id=$1 ORDER BY created_at DESC', [i.id]);
    res.json(i);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Bascule SAV → commande : crée une commande LIÉE (catégorie "SAV facturé"),
//    idempotente (si déjà liée, renvoie la commande existante). Sert au cas
//    "BL VosFactures d'un SAV hors garantie transformé en facture".
router.post('/interventions/:id/basculer-commande', async (req, res) => {
  try {
    const i = await db.get(
      `SELECT i.*, f.modele, f.serie, c.nom AS client_nom
         FROM interventions i JOIN fauteuils f ON f.id=i.fauteuil_id JOIN clients c ON c.id=i.client_id
        WHERE i.id=$1`, [req.params.id]);
    if (!i) return res.status(404).json({ error: 'Intervention introuvable' });
    if (i.commande_id) {
      const ex = await db.get('SELECT id FROM commandes WHERE id=$1', [i.commande_id]);
      if (ex) return res.json({ ok: true, commande_id: i.commande_id, existant: true });
    }
    const annee = i.date ? parseInt(String(i.date).slice(0, 4)) : new Date().getFullYear();
    const infos = 'SAV ' + (i.num_sav || ('#' + i.id)) + (i.description ? (' — ' + i.description) : '');
    // Suivi + date : on reprend l'expédition (Envoi) du SAV, sinon le Retour
    const suivi = i.envoi_numero || i.retour_numero || null;
    const transp = i.envoi_transporteur || i.retour_transporteur || null;
    const dateLivr = i.envoi_date || i.retour_date || null;
    const row = await db.run(
      `INSERT INTO commandes (client_id, fauteuil_id, annee_onglet, groupe, distributeur_nom, modele,
        bdc, date_commande, num_serie, num_facture, informations, statut, origine, intervention_id,
        num_suivi, transporteur, date_livraison)
       VALUES ($1,$2,$3,'SAV',$4,$5,$6,$7,$8,$9,$10,'Auto','sav',$11,$12,$13,$14) RETURNING id`,
      [i.client_id, i.fauteuil_id, annee, i.client_nom, i.modele || null,
       i.num_bordereau_vf || null, i.date || null, i.serie || null, i.num_facture || null, infos, i.id,
       suivi, transp, dateLivr]);
    await db.run('UPDATE interventions SET commande_id=$1, updated_at=NOW() WHERE id=$2', [row.id, i.id]);
    // Recopier les pièces du SAV comme lignes de la commande (contenu du bordereau)
    const prods = await db.all('SELECT ref, designation, qte FROM intervention_produits WHERE intervention_id=$1 ORDER BY id', [i.id]);
    let nbLignes = 0;
    for (let k = 0; k < prods.length; k++) {
      const pr = prods[k];
      if (!pr.designation) continue;
      await db.run(
        'INSERT INTO commandes_lignes (commande_id, designation, reference, quantite, ordre) VALUES ($1,$2,$3,$4,$5)',
        [row.id, pr.designation, pr.ref || null, parseInt(pr.qte) || 1, k]
      );
      nbLignes++;
    }
    res.json({ ok: true, commande_id: row.id, cree: true, lignes: nbLignes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Bascule commande → SAV : crée une intervention LIÉE (idempotente).
router.post('/commandes/:id/basculer-intervention', async (req, res) => {
  try {
    const cmd = await db.get('SELECT * FROM commandes WHERE id=$1', [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    if (cmd.intervention_id) {
      const ex = await db.get('SELECT id FROM interventions WHERE id=$1', [cmd.intervention_id]);
      if (ex) return res.json({ ok: true, intervention_id: cmd.intervention_id, existant: true });
    }
    if (!cmd.client_id) return res.status(400).json({ error: "Commande non rattachée à une fiche client — impossible de créer un SAV." });
    let fid = cmd.fauteuil_id;
    if (!fid && cmd.num_serie) {
      const f = await db.get('SELECT id FROM fauteuils WHERE serie=$1', [cmd.num_serie]);
      if (f) fid = f.id;
    }
    if (!fid) return res.status(400).json({ error: "Aucun fauteuil (ni n° de série connu) sur cette commande — nécessaire pour créer un SAV." });
    const desc = 'Créé depuis la commande ' + (cmd.bdc || ('#' + cmd.id));
    const r = await db.run(
      `INSERT INTO interventions (fauteuil_id, client_id, date, type, garantie, statut, description, num_facture, commande_id)
       VALUES ($1,$2,$3,'Réparation',FALSE,'Ouvert',$4,$5,$6) RETURNING id`,
      [fid, cmd.client_id, cmd.date_commande || new Date().toISOString().slice(0, 10), desc, cmd.num_facture || null, cmd.id]);
    await db.run('UPDATE commandes SET intervention_id=$1, updated_at=NOW() WHERE id=$2', [r.id, cmd.id]);
    res.json({ ok: true, intervention_id: r.id, cree: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/interventions', async (req, res) => {
  try {
    const { fauteuil_id, client_id, date, type, garantie, statut, description, notes, technicien,
      envoi_transporteur, envoi_numero, envoi_date, retour_transporteur, retour_numero, retour_date, num_bordereau_vf, num_sav,
      mettre_a_jour_proprietaire,
      produits = [] } = req.body;
    if (!fauteuil_id || !date) return res.status(400).json({ error: 'fauteuil_id et date requis' });
    const faut = await db.get('SELECT client_id,date_achat,duree_garantie_mois FROM fauteuils WHERE id=$1', [fauteuil_id]);
    const cid  = client_id || faut?.client_id;
    const gaAuto = garantieActive(faut?.date_achat, faut?.duree_garantie_mois);

    const pgClient = await db.pool.connect();
    let id;
    try {
      await pgClient.query('BEGIN');

      // Mettre à jour le propriétaire du fauteuil si demandé ET si le client a changé
      if (mettre_a_jour_proprietaire && client_id && faut && client_id !== faut.client_id) {
        await pgClient.query(
          'UPDATE fauteuils SET client_id=$1, updated_at=NOW() WHERE id=$2',
          [client_id, fauteuil_id]
        );
      }

      const r = await pgClient.query(
        `INSERT INTO interventions (fauteuil_id,client_id,date,type,garantie,garantie_auto,statut,description,notes,technicien,
          envoi_transporteur,envoi_numero,envoi_date,retour_transporteur,retour_numero,retour_date,num_bordereau_vf,num_sav)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
        [fauteuil_id, cid, date, type||'Réparation', !!garantie, !!gaAuto,
         statut||'Ouvert', description||null, notes||null, technicien||null,
         envoi_transporteur||null, envoi_numero||null, envoi_date||null,
         retour_transporteur||null, retour_numero||null, retour_date||null, num_bordereau_vf||null, num_sav||null]
      );
      id = r.rows[0].id;
      for (const p of produits) {
        await pgClient.query(
          'INSERT INTO intervention_produits (intervention_id,ref,designation,qte,pxht) VALUES ($1,$2,$3,$4,$5)',
          [id, p.ref||null, p.designation, p.qte||1, p.pxht||0]
        );
        if (p.ref) {
          await pgClient.query('UPDATE catalogue SET stock=GREATEST(0,stock-$1),updated_at=NOW() WHERE ref=$2', [p.qte||1, p.ref]);
          const piece = (await pgClient.query('SELECT * FROM catalogue WHERE ref=$1', [p.ref])).rows[0];
          if (piece && piece.stock_actif !== false && piece.stock <= piece.stock_alerte)
            await pgClient.query('INSERT INTO alertes (type,reference_id,message) VALUES ($1,$2,$3)',
              ['stock_faible', piece.id, `Stock faible : ${piece.designation} (${piece.stock} restant${piece.stock!==1?'s':''})`]);
        }
      }
      await pgClient.query(
        'INSERT INTO intervention_historique (intervention_id,auteur,champ,ancienne_valeur,nouvelle_valeur) VALUES ($1,$2,$3,$4,$5)',
        [id, technicien||'Système', 'création', '', `Créée — ${type} — ${statut}`]
      );
      await pgClient.query('COMMIT');
    } catch (e) { await pgClient.query('ROLLBACK'); throw e; }
    finally { pgClient.release(); }

    res.status(201).json(await db.get('SELECT * FROM interventions WHERE id=$1', [id]));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/interventions/:id', async (req, res) => {
  try {
    const old = await db.get('SELECT * FROM interventions WHERE id=$1', [req.params.id]);
    if (!old) return res.status(404).json({ error: 'Introuvable' });
    const { type, garantie, statut, description, notes, technicien,
      envoi_transporteur, envoi_numero, envoi_date, retour_transporteur, retour_numero, retour_date, num_bordereau_vf, num_sav, num_facture, produits } = req.body;

    const pgClient = await db.pool.connect();
    try {
      await pgClient.query('BEGIN');
      await pgClient.query(
        `UPDATE interventions SET type=COALESCE($1,type),garantie=COALESCE($2,garantie),statut=COALESCE($3,statut),description=COALESCE($4,description),notes=COALESCE($5,notes),technicien=COALESCE($6,technicien),
          envoi_transporteur=$7,envoi_numero=$8,envoi_date=$9,retour_transporteur=$10,retour_numero=$11,retour_date=$12,
          num_bordereau_vf=$13,num_sav=$14,num_facture=COALESCE($15,num_facture),updated_at=NOW() WHERE id=$16`,
        [type, !!garantie, statut, description, notes, technicien,
         envoi_transporteur||null, envoi_numero||null, envoi_date||null,
         retour_transporteur||null, retour_numero||null, retour_date||null, num_bordereau_vf||null, num_sav||null, num_facture!==undefined?num_facture:undefined, req.params.id]
      );
      for (const [champ, anc, nouv] of [
        ['statut', old.statut, statut],
        ['garantie', old.garantie?'Oui':'Non', garantie?'Oui':'Non'],
        ['technicien', old.technicien, technicien],
        ['envoi_numero', old.envoi_numero, envoi_numero],
        ['retour_numero', old.retour_numero, retour_numero],
      ]) {
        if (String(anc) !== String(nouv))
          await pgClient.query('INSERT INTO intervention_historique (intervention_id,auteur,champ,ancienne_valeur,nouvelle_valeur) VALUES ($1,$2,$3,$4,$5)',
            [req.params.id, technicien||'Système', champ, String(anc??''), String(nouv??'')]);
      }
      if (Array.isArray(produits)) {
        await pgClient.query('DELETE FROM intervention_produits WHERE intervention_id=$1', [req.params.id]);
        for (const p of produits)
          await pgClient.query('INSERT INTO intervention_produits (intervention_id,ref,designation,qte,pxht) VALUES ($1,$2,$3,$4,$5)',
            [req.params.id, p.ref||null, p.designation, p.qte||1, p.pxht||0]);
      }
      if (statut === 'Fermé' && old.statut !== 'Fermé')
        await pgClient.query('INSERT INTO alertes (type,reference_id,message) VALUES ($1,$2,$3)',
          ['intervention_fermee', parseInt(req.params.id), `Intervention #${req.params.id} clôturée`]);
      await pgClient.query('COMMIT');
    } catch (e) { await pgClient.query('ROLLBACK'); throw e; }
    finally { pgClient.release(); }

    res.json(await db.get('SELECT * FROM interventions WHERE id=$1', [req.params.id]));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/interventions/:id', async (req, res) => {
  try { await db.run('DELETE FROM interventions WHERE id=$1', [req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── COMMENTAIRES ──────────────────────────────────────────────────
router.get('/interventions/:id/commentaires', async (req, res) => {
  try { res.json(await db.all('SELECT * FROM intervention_commentaires WHERE intervention_id=$1 ORDER BY created_at', [req.params.id])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/interventions/:id/commentaires', async (req, res) => {
  try {
    const { auteur, texte } = req.body;
    if (!texte) return res.status(400).json({ error: 'Texte requis' });
    const r = await db.run('INSERT INTO intervention_commentaires (intervention_id,auteur,texte) VALUES ($1,$2,$3) RETURNING *',
      [req.params.id, auteur||'Équipe SAV', texte]);
    res.status(201).json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.delete('/interventions/:id/commentaires/:cid', async (req, res) => {
  try { await db.run('DELETE FROM intervention_commentaires WHERE id=$1 AND intervention_id=$2', [req.params.cid, req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── HISTORIQUE ────────────────────────────────────────────────────
router.get('/interventions/:id/historique', async (req, res) => {
  try { res.json(await db.all('SELECT * FROM intervention_historique WHERE intervention_id=$1 ORDER BY created_at DESC', [req.params.id])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── PHOTOS ────────────────────────────────────────────────────────
router.get('/interventions/:id/photos', async (req, res) => {
  try {
    const rows = await db.all('SELECT * FROM intervention_photos WHERE intervention_id=$1 ORDER BY created_at', [req.params.id]);
    // On calcule les URLs selon le stockage actif (Cloudinary ou local) pour un affichage agnostique.
    res.json(rows.map(p => ({ ...p, url: getPhotoUrl(p.filename, false), url_thumb: getPhotoUrl(p.filename_thumb || p.filename, true) })));
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/interventions/:id/photos', upload.array('photos', 20), async (req, res) => {
  try {
    const interId = parseInt(req.params.id);
    if (!await db.get('SELECT id FROM interventions WHERE id=$1', [interId])) return res.status(404).json({ error: 'Introuvable' });
    if (!req.files?.length) return res.status(400).json({ error: 'Aucun fichier' });
    const results = [];
    for (const file of req.files) {
      // savePhoto gère les deux stockages (Cloudinary en mémoire OU disque local) et
      // renvoie les bons identifiants — indispensable car en mode Cloudinary file.filename n'existe pas.
      const saved = await savePhoto(file, interId);
      const r = await db.run('INSERT INTO intervention_photos (intervention_id,filename,filename_thumb,legende,taille,mime) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [interId, saved.filename, saved.filename_thumb || saved.filename, req.body.legende||null, saved.taille, saved.mime]);
      results.push({ ...r, url: getPhotoUrl(saved.filename, false), url_thumb: getPhotoUrl(saved.filename_thumb || saved.filename, true) });
    }
    await logHistorique(interId, 'Système', 'photos', '', `${req.files.length} photo(s) ajoutée(s)`);
    res.status(201).json(results);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Archiver / désarchiver une intervention (état à part, distinct du statut de workflow).
router.post('/interventions/:id/archive', async (req, res) => {
  try {
    const archive = !!req.body.archive;
    const r = await db.run('UPDATE interventions SET archive=$1, updated_at=NOW() WHERE id=$2 RETURNING id', [archive, req.params.id]);
    if (!r) return res.status(404).json({ error: 'Introuvable' });
    try { await logHistorique(req.params.id, 'Système', 'archive', '', archive ? 'Intervention archivée' : 'Intervention désarchivée'); } catch (_) {}
    res.json({ ok: true, archive });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.patch('/interventions/:id/photos/:pid', async (req, res) => {
  try {
    const r = await db.run('UPDATE intervention_photos SET legende=$1 WHERE id=$2 AND intervention_id=$3 RETURNING *',
      [req.body.legende||null, req.params.pid, req.params.id]);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.delete('/interventions/:id/photos/:pid', async (req, res) => {
  try {
    const p = await db.get('SELECT * FROM intervention_photos WHERE id=$1 AND intervention_id=$2', [req.params.pid, req.params.id]);
    if (!p) return res.status(404).json({ error: 'Introuvable' });
    deleteFiles(p.filename, p.filename_thumb);
    await db.run('DELETE FROM intervention_photos WHERE id=$1', [req.params.pid]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── EXPÉDITIONS ───────────────────────────────────────────────────
router.get('/expeditions', async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT i.*,f.modele,f.serie,c.nom AS client_nom FROM interventions i
       JOIN fauteuils f ON f.id=i.fauteuil_id JOIN clients c ON c.id=i.client_id
       WHERE i.envoi_numero IS NOT NULL AND i.envoi_numero!=''
         AND (i.retour_numero IS NULL OR i.retour_numero='')
         AND i.statut!='Fermé' ORDER BY i.envoi_date ASC`
    );
    res.json(rows.map(r => ({ ...r,
      jours_attente: r.envoi_date ? Math.floor((Date.now()-new Date(r.envoi_date))/86400000) : null
    })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── ÉCLATÉS INTERACTIFS ───────────────────────────────────────────
// Schémas de pièces détachées (un « modèle » = un PDF d'éclaté). Les SVG des pages sont stockés
// en base (eclates_pages) ; les vues portent les repères (bulles) et les lignes de nomenclature.
// La désignation française vient en priorité du catalogue pièces (rapprochement par référence),
// sauf si une désignation manuelle (desc_fr) a été saisie.
const _ECL_NORM = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const _ECL_CAT_JOIN = `LEFT JOIN LATERAL (
    SELECT c.id, c.designation, c.stock, c.stock_alerte, c.pxht, c.prix_public_ttc, c.stock_actif, c.tva_distributeur
    FROM catalogue c
    WHERE regexp_replace(UPPER(c.ref),'[^A-Z0-9]','','g') = regexp_replace(UPPER(COALESCE(l.ref,'')),'[^A-Z0-9]','','g')
      AND COALESCE(l.ref,'') <> ''
    ORDER BY c.id LIMIT 1) cat ON TRUE`;

// Ordre d'affichage des modèles (Paramètres → « eclates_ordre ») : les modèles cités d'abord, dans l'ordre, puis les autres
const _eclCle = n => String(n || '').replace(/^\s*eloflex\s*/i, '').replace(/\s+/g, ' ').trim().toUpperCase();
async function _eclTrier(rows) {
  let ordre = 'L2, R, H2, L, F, D2, P, X, K, H, F Pre 2022, D2 Pre 2022, P Pre 2022, S1, C';
  try { const p = await db.get("SELECT valeur FROM parametres WHERE cle='eclates_ordre'"); if (p && p.valeur != null) ordre = p.valeur; } catch (_) {}
  const pos = {}; String(ordre).split(/[,;\n]+/).map(_eclCle).filter(Boolean).forEach((k, i) => { if (pos[k] === undefined) pos[k] = i; });
  return rows.sort((a, b) => {
    const pa = pos[_eclCle(a.nom)], pb = pos[_eclCle(b.nom)];
    if (pa !== undefined || pb !== undefined) return (pa === undefined ? 1e6 : pa) - (pb === undefined ? 1e6 : pb);
    return (a.ordre || 0) - (b.ordre || 0) || String(a.nom).localeCompare(String(b.nom), 'fr');
  });
}
router.get('/eclates', async (req, res) => {
  try {
    res.json(await _eclTrier(await db.all(`SELECT m.id, m.slug, m.nom, m.ordre, m.ref_modele, m.fichier, m.date_doc, m.updated_at, m.lien_web, m.lien_notice, m.lien_fiche, m.lien_web_se, m.lien_notice_se, m.lien_fiche_se, (m.photo IS NOT NULL) AS photo_perso,
        m.caracteristiques,
        (SELECT COUNT(*) FROM eclates_vues v WHERE v.modele_id = m.id)::int AS nb_vues,
        (SELECT COUNT(*) FROM eclates_lignes l JOIN eclates_vues v ON v.id = l.vue_id WHERE v.modele_id = m.id)::int AS nb_lignes
      FROM eclates_modeles m`)));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Où apparaît une référence ? (liens depuis le catalogue)
router.get('/eclates/par-ref/:ref', async (req, res) => {
  try {
    const r = _ECL_NORM(req.params.ref);
    if (!r) return res.json([]);
    res.json(await db.all(`SELECT m.id AS modele_id, m.nom AS modele, v.id AS vue_id, v.code, v.nom_fr, v.nom_en, l.pos
      FROM eclates_lignes l JOIN eclates_vues v ON v.id = l.vue_id JOIN eclates_modeles m ON m.id = v.modele_id
      WHERE regexp_replace(UPPER(COALESCE(l.ref,'')),'[^A-Z0-9]','','g') = $1
      ORDER BY m.nom, v.ordre`, [r]));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/eclates/:id', async (req, res) => {
  try {
    const m = await db.get('SELECT id, slug, nom, ref_modele, fichier, date_doc, largeur, hauteur, updated_at, lien_web, lien_notice, lien_fiche, lien_web_se, lien_notice_se, lien_fiche_se FROM eclates_modeles WHERE id=$1', [req.params.id]);
    if (!m) return res.status(404).json({ error: 'Éclaté introuvable' });
    const vues = await db.all(`SELECT v.id, v.code, v.page, v.ordre, v.nom_en, v.nom_fr, v.assembly_ref, v.clip, v.reperes, v.ocr,
        (SELECT c.designation FROM catalogue c WHERE COALESCE(v.assembly_ref,'') <> ''
           AND regexp_replace(UPPER(c.ref),'[^A-Z0-9]','','g') = regexp_replace(UPPER(v.assembly_ref),'[^A-Z0-9]','','g') LIMIT 1) AS assembly_designation
      FROM eclates_vues v WHERE v.modele_id=$1 ORDER BY v.ordre, v.id`, [m.id]);
    if (!global._eclVueCibleOk) { try { await db.run('ALTER TABLE eclates_lignes ADD COLUMN IF NOT EXISTS vue_cible TEXT'); global._eclVueCibleOk = true; } catch (_) {} }
    const lignes = await db.all(`SELECT l.id, l.vue_id, l.ordre, l.pos, l.ref, l.desc_en, l.desc_fr, l.desc_fr_auto, l.qty, l.note, l.cable, l.vue_cible,
        l.modifie_par, l.updated_at, cat.id AS cat_id, cat.designation AS cat_designation, cat.stock AS cat_stock,
        cat.stock_alerte AS cat_stock_alerte, cat.pxht AS cat_prix_distrib, cat.prix_public_ttc AS cat_prix_public,
        cat.tva_distributeur AS cat_tva
      FROM eclates_lignes l JOIN eclates_vues v ON v.id = l.vue_id ${_ECL_CAT_JOIN}
      WHERE v.modele_id=$1 ORDER BY l.vue_id, l.cable, l.ordre, l.id`, [m.id]);
    const pages = (await db.all('SELECT page FROM eclates_pages WHERE modele_id=$1 ORDER BY page', [m.id])).map(p => p.page);
    // Compte sans accès au catalogue (ex. accès « éclatés uniquement ») : ni stock ni prix
    const u = res.locals.user || {};
    if (u.role === 'distributeur') {
      // Distributeur connecté : ni stock, ni prix public, ni fiche article interne ; prix distributeur HT
      // affichés seulement si Paramètres → « Prix visibles dans l'espace distributeur » est activé
      let prixOk = false;
      try { const pv = await db.get("SELECT valeur FROM parametres WHERE cle='espace_prix_visibles'"); prixOk = !!(pv && pv.valeur === '1'); } catch (_) {}
      lignes.forEach(l => { l.cat_stock = null; l.cat_stock_alerte = null; l.cat_prix_public = null; l.cat_fiche_masquee = true; if (!prixOk) l.cat_prix_distrib = null; });
    } else if (u.role !== 'admin' && u.role !== 'operateur' && !(u.permissions && ['read', 'write'].includes(u.permissions.catalogue))) {
      lignes.forEach(l => { l.cat_stock = null; l.cat_stock_alerte = null; l.cat_prix_distrib = null; l.cat_prix_public = null; l.cat_masque = true; });
    }
    res.json({ ...m, pages, vues, lignes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// SVG d'une page (mis en cache par le navigateur : le contenu ne change qu'à la réimportation)
// Photo du modèle : photo enregistrée dans l'appli, sinon photo par défaut livrée avec l'appli (public/img/eclates/<slug>.jpg)
// Envoi par e-mail des éclatés (PDF générés dans le navigateur), copie au SAV
router.post('/eclates/envoyer-mail', requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const to = String(b.email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(400).json({ error: 'Adresse e-mail invalide' });
    const pdfs = (Array.isArray(b.pdfs) ? b.pdfs : []).filter(p => p && p.data && p.nom);
    if (!pdfs.length) return res.status(400).json({ error: 'Aucun PDF à envoyer' });
    const date = new Date().toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
    const partie = parseInt(b.partie) || 1, parties = parseInt(b.parties) || 1;
    const escH = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const mods = (Array.isArray(b.modeles) ? b.modeles : []).map(escH).filter(Boolean);
    const quoi = (b.tous === false && mods.length)
      ? (mods.length > 1 ? `les fiches « éclatées » de nos modèles ${mods.join(', ')}` : `la fiche « éclatée » de notre modèle ${mods[0]}`)
      : "l'ensemble de nos fiches « éclatées » de nos différents modèles Eloflex";
    const SIG_SAV = SIGNATURE_EMAIL_HTML.replace('Service Commercial', 'Service Après-Vente')
      .replace(/info@eloflex\.fr/g, 'sav@eloflex.fr').replace('06&nbsp;87&nbsp;04&nbsp;69&nbsp;19', '07&nbsp;54&nbsp;37&nbsp;47&nbsp;40');
    await sendBrevoMail({
      from: 'sav@eloflex.fr', fromName: 'Eloflex France — SAV', to, cc: to.toLowerCase() === 'sav@eloflex.fr' ? null : 'sav@eloflex.fr',
      subject: `Eloflex — ${b.tous === false && mods.length === 1 ? 'Fiche éclatée ' + mods[0].replace(/&amp;/g, '&') : 'Fiches éclatées de nos modèles'}${parties > 1 ? ` (${partie}/${parties})` : ''}`,
      attachments: pdfs.map(p => ({ name: String(p.nom).replace(/[^\w.\-]+/g, '_'), content: String(p.data) })),
      html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.6">
        <p>Bonjour,</p>
        <p>Suite à votre demande le ${date}, veuillez trouver ci-joint ${quoi}.${parties > 1 ? `<br><i>(Envoi ${partie}/${parties} — les fiches sont réparties sur ${parties} e-mails en raison de leur taille.)</i>` : ''}</p>
        <p>Restant à votre disposition.<br>Bien cordialement</p>
        <div style="margin-top:20px">${SIG_SAV}</div></div>`
    });
    res.json({ ok: true, to, nb: pdfs.length });
  } catch (e) {
    const msg = e.response && e.response.data ? JSON.stringify(e.response.data).slice(0, 300) : e.message;
    res.status(500).json({ error: msg });
  }
});

router.get('/eclates/:id/photo', async (req, res) => {
  try {
    const m = await db.get('SELECT slug, photo FROM eclates_modeles WHERE id=$1', [req.params.id]);
    if (!m) return res.status(404).send('Modèle introuvable');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    const mt = m.photo && /^data:(image\/[a-z+]+);base64,(.+)$/s.exec(m.photo);
    if (mt) { res.setHeader('Content-Type', mt[1]); return res.send(Buffer.from(mt[2], 'base64')); }
    const path = require('path'), fs = require('fs');
    const f = path.join(__dirname, '..', 'public', 'img', 'eclates', String(m.slug).replace(/[^\w-]/g, '') + '.jpg');
    if (fs.existsSync(f)) return res.sendFile(f);
    res.status(404).send('Pas de photo');
  } catch (e) { res.status(500).send(e.message); }
});
router.put('/eclates/:id/lien', async (req, res) => {
  try {
    // Liens : page du site, notice d'utilisation, fiche technique ('' = aucun lien). Seuls les champs envoyés changent.
    const b = req.body || {}, sets = [], vals = [];
    for (const k of ['lien_web', 'lien_notice', 'lien_fiche', 'lien_web_se', 'lien_notice_se', 'lien_fiche_se']) {
      if (b[k] === undefined) continue;
      let u = String(b[k] || '').trim();
      if (u && !/^https?:\/\//i.test(u)) u = 'https://' + u;
      vals.push(u); sets.push(`${k}=$${vals.length}`);
    }
    if (!sets.length) return res.status(400).json({ error: 'Aucun lien fourni' });
    vals.push(req.params.id);
    const r = await db.run(`UPDATE eclates_modeles SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length} RETURNING id, lien_web, lien_notice, lien_fiche, lien_web_se, lien_notice_se, lien_fiche_se`, vals);
    if (!r) return res.status(404).json({ error: 'Modèle introuvable' });
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.put('/eclates/:id/photo', async (req, res) => {
  try {
    const ph = req.body && req.body.photo;
    if (ph && !/^data:image\/(jpeg|png|webp);base64,/.test(ph)) return res.status(400).json({ error: 'Image JPG, PNG ou WEBP attendue' });
    if (ph && ph.length > 1500000) return res.status(400).json({ error: 'Image trop lourde' });
    const r = await db.run('UPDATE eclates_modeles SET photo=$1, updated_at=NOW() WHERE id=$2 RETURNING id, updated_at', [ph || null, req.params.id]);
    if (!r) return res.status(404).json({ error: 'Modèle introuvable' });
    res.json({ ok: true, updated_at: r.updated_at });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/eclates/:id/pages/:page', async (req, res) => {
  try {
    const p = await db.get('SELECT svg FROM eclates_pages WHERE modele_id=$1 AND page=$2', [req.params.id, req.params.page]);
    if (!p) return res.status(404).send('Page introuvable');
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(p.svg);
  } catch (e) { res.status(500).send(e.message); }
});

// Import d'un éclaté (fichier .json préparé à partir du PDF). Remplace l'existant si remplacer=true.
router.post('/eclates/import', adminOnly, async (req, res) => {
  try {
    const r = await require('./eclates-import').importerEclate(db.pool, req.body || {});
    res.json({ ok: true, ...r });
  } catch (e) {
    if (e.code === 'existe') return res.status(409).json({ error: 'existe', message: e.message });
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.delete('/eclates/:id', adminOnly, async (req, res) => {
  try { await db.run('DELETE FROM eclates_modeles WHERE id=$1', [req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Vue : nom FR/EN, sous-ensemble, repères (bulles renumérotées / ajoutées / supprimées)
router.put('/eclates/vues/:id', async (req, res) => {
  try {
    const b = req.body || {};
    const sets = [], vals = [];
    for (const k of ['nom_en', 'nom_fr', 'assembly_ref']) {
      if (Object.prototype.hasOwnProperty.call(b, k)) { vals.push(b[k] === '' ? null : b[k]); sets.push(`${k}=$${vals.length}`); }
    }
    if (Array.isArray(b.reperes)) { vals.push(JSON.stringify(b.reperes)); sets.push(`reperes=$${vals.length}`); }
    if (!sets.length) return res.json({ ok: true });
    vals.push(req.params.id);
    await db.run(`UPDATE eclates_vues SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length}`, vals);
    await db.run('UPDATE eclates_modeles SET updated_at=NOW() WHERE id=(SELECT modele_id FROM eclates_vues WHERE id=$1)', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/eclates/vues/:id/lignes', async (req, res) => {
  try {
    const b = req.body || {};
    const u = res.locals.user || {};
    const o = await db.get('SELECT COALESCE(MAX(ordre),0)+1 AS o FROM eclates_lignes WHERE vue_id=$1', [req.params.id]);
    const r = await db.get(`INSERT INTO eclates_lignes (vue_id, ordre, pos, ref, desc_en, desc_fr, qty, cable, modifie_par)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [req.params.id, o.o, b.pos || null, b.ref || null, b.desc_en || null, b.desc_fr || null, b.qty || null, !!b.cable, u.nom || null]);
    res.status(201).json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/eclates/lignes/:id', async (req, res) => {
  try {
    const b = req.body || {};
    const u = res.locals.user || {};
    const sets = [], vals = [];
    for (const k of ['pos', 'ref', 'desc_en', 'desc_fr', 'qty', 'note']) {
      if (Object.prototype.hasOwnProperty.call(b, k)) { vals.push(b[k] === '' ? null : b[k]); sets.push(`${k}=$${vals.length}`); }
    }
    if (!sets.length) return res.json({ ok: true });
    vals.push(u.nom || null); sets.push(`modifie_par=$${vals.length}`);
    vals.push(req.params.id);
    await db.run(`UPDATE eclates_lignes SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length}`, vals);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/eclates/lignes/:id', async (req, res) => {
  try { await db.run('DELETE FROM eclates_lignes WHERE id=$1', [req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── CATALOGUE ─────────────────────────────────────────────────────
router.get('/catalogue', async (req, res) => {
  try {
    // Recherche tolérante aux copier-coller (Excel, PDF) : espaces insécables / invisibles, tabulations
    // et retours à la ligne retirés ; la référence fournisseur (EAN 7350…) est aussi cherchée, et une
    // référence est retrouvée même saisie sans ses espaces, points ou tirets.
    const brute = String(req.query.q || '').replace(/[\u00a0\u2007\u202f\u200b-\u200d\u2060\ufeff\t\r\n]+/g, ' ').trim();
    const q = `%${brute}%`;
    const compact = brute.replace(/[\s.\-_/]+/g, '');
    const qc = compact ? `%${compact}%` : '%';
    try { await require('./inventaires').ensureTables(db); } catch (_) {}
    // On exclut image_data (volumineux) de la liste ; un drapeau has_image suffit pour l'affichage.
    let sql = `SELECT id, ref, designation, fournisseur, ref_fournisseur, pxht, stock, COALESCE(stock_sav,0) AS stock_sav,
                 COALESCE((SELECT quantite FROM catalogue_emplacements e WHERE e.catalogue_id=catalogue.id AND e.emplacement='paris'),0) AS stock_paris, COALESCE(en_sommeil,false) AS en_sommeil, stock_alerte, stock_actif,
                 vf_product_id, pl_product_id, taux_tva, prix_ttc_public, poids, prix_achat_suede, prix_public_ttc, tva_distributeur,
                 (image_data IS NOT NULL) AS has_image, created_at, updated_at
               FROM catalogue WHERE (ref ILIKE $1 OR designation ILIKE $1 OR fournisseur ILIKE $1 OR ref_fournisseur ILIKE $1
                 OR regexp_replace(COALESCE(ref,''), '[\\s.\\-_/]', '', 'g') ILIKE $2
                 OR regexp_replace(COALESCE(ref_fournisseur,''), '[\\s.\\-_/]', '', 'g') ILIKE $2)`;
    if (req.query.alerte === '1') sql += ' AND stock<=stock_alerte AND stock_actif IS NOT FALSE';
    if (req.query.sav === '1') sql += ' AND COALESCE(stock_sav,0) <> 0';
    if (req.query.sommeil === 'seul') sql += ' AND en_sommeil = true';
    else if (req.query.sommeil !== '1') sql += ' AND COALESCE(en_sommeil,false) = false';
    sql += ' ORDER BY ref';
    res.json(await db.all(sql, [q, qc]));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
const _num = v => (v === '' || v == null) ? null : v;
// Prix d'achat Suède, prix public conseillé TTC et TVA distributeur (5,5 % ou 20 %) : mis à jour seulement s'ils sont fournis.
async function _majTarifsDistributeur(id, b) {
  const sets = [], vals = [];
  for (const k of ['prix_achat_suede', 'prix_public_ttc']) {
    if (Object.prototype.hasOwnProperty.call(b, k)) { vals.push(_num(b[k])); sets.push(`${k}=$${vals.length}`); }
  }
  if (Object.prototype.hasOwnProperty.call(b, 'en_sommeil')) {
    vals.push(!!b.en_sommeil); sets.push(`en_sommeil=$${vals.length}`);
  }
  if (Object.prototype.hasOwnProperty.call(b, 'stock_sav')) {
    vals.push(Math.max(0, parseInt(b.stock_sav) || 0)); sets.push(`stock_sav=$${vals.length}`);
  }
  if (Object.prototype.hasOwnProperty.call(b, 'tva_distributeur')) {
    const t = parseFloat(b.tva_distributeur);
    vals.push(t === 20 ? 20 : 5.5); sets.push(`tva_distributeur=$${vals.length}`);
  }
  if (!sets.length || !id) return;
  vals.push(id);
  await db.run(`UPDATE catalogue SET ${sets.join(', ')} WHERE id=$${vals.length}`, vals);
}
// Référence déjà portée par une autre pièce : message explicite (au lieu de l'erreur brute PostgreSQL)
async function _msgRefDoublon(e, ref, id) {
  if (!e || e.code !== '23505' || !/catalogue_ref_key/.test(e.constraint || e.message || '')) return null;
  const autre = await db.get('SELECT id, designation, COALESCE(en_sommeil,false) AS en_sommeil, stock FROM catalogue WHERE ref=$1 AND id<>$2', [ref, parseInt(id) || 0]).catch(() => null);
  return `La référence ${ref} est déjà utilisée par une autre pièce` + (autre ? ` : « ${autre.designation} »${autre.en_sommeil ? ' (pièce en sommeil — cochez « Afficher aussi les pièces en sommeil » pour la retrouver)' : ''}, stock ${autre.stock}` : '') +
    `. Changez d'abord la référence de cette autre pièce (ou fusionnez les deux), puis réessayez.`;
}
router.post('/catalogue', async (req, res) => {
  try {
    const { ref, designation, fournisseur, ref_fournisseur, pxht, stock, stock_alerte, stock_actif, vf_product_id, taux_tva, prix_ttc_public, poids, image_data } = req.body;
    if (!ref || !designation) return res.status(400).json({ error: 'ref et designation requis' });
    const r = await db.run(
      `INSERT INTO catalogue (ref,designation,fournisseur,ref_fournisseur,pxht,stock,stock_alerte,stock_actif,vf_product_id,taux_tva,prix_ttc_public,poids,image_data)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [ref, designation, fournisseur||null, ref_fournisseur||null, pxht||0, stock||0, stock_alerte||2, stock_actif!==false, vf_product_id||null,
       _num(taux_tva), _num(prix_ttc_public), _num(poids), image_data||null]
    );
    await _majTarifsDistributeur(r.id, req.body);
    res.status(201).json(r);
  } catch (e) { const m = await _msgRefDoublon(e, (req.body || {}).ref, 0); res.status(m ? 409 : 500).json({ error: m || e.message }); }
});
router.put('/catalogue/:id', async (req, res) => {
  try {
    const b = req.body;
    const { ref, designation, fournisseur, ref_fournisseur, pxht, stock, stock_alerte, stock_actif, taux_tva, prix_ttc_public, poids } = b;
    await db.run(
      `UPDATE catalogue SET ref=$1,designation=$2,fournisseur=$3,ref_fournisseur=$4,pxht=$5,stock=$6,stock_alerte=$7,stock_actif=$8,
        taux_tva=$9, prix_ttc_public=$10, poids=$11, updated_at=NOW() WHERE id=$12`,
      [ref, designation, fournisseur, ref_fournisseur, pxht, stock, stock_alerte||2, stock_actif!==false,
       _num(taux_tva), _num(prix_ttc_public), _num(poids), req.params.id]
    );
    await _majTarifsDistributeur(req.params.id, b);
    // Image : mise à jour seulement si le champ est fourni ('' ou null = suppression).
    if (Object.prototype.hasOwnProperty.call(b, 'image_data')) {
      await db.run('UPDATE catalogue SET image_data=$1 WHERE id=$2', [b.image_data || null, req.params.id]);
    }
    res.json(await db.get('SELECT id, ref FROM catalogue WHERE id=$1', [req.params.id]));
  } catch (e) { const m = await _msgRefDoublon(e, (req.body || {}).ref, req.params.id); res.status(m ? 409 : 500).json({ error: m || e.message }); }
});
// Fusion de deux fiches d'une même pièce : la fiche obsolète (source) est absorbée par celle-ci (cible).
// La source n'est pas supprimée (elle reste liée à son produit VosFactures, sinon la synchro la recréerait) :
// elle passe en sommeil avec la référence « …-ANCIEN ». La cible peut reprendre sa référence.
router.post('/catalogue/:id/fusionner', adminOnly, async (req, res) => {
  const b = req.body || {};
  const pg = await db.pool.connect();
  try {
    try { await require('./inventaires').ensureTables(db); } catch (_) {}
    await pg.query('BEGIN');
    const t = (await pg.query('SELECT * FROM catalogue WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
    const s = (await pg.query('SELECT * FROM catalogue WHERE id=$1 FOR UPDATE', [parseInt(b.source_id)])).rows[0];
    if (!t || !s) { await pg.query('ROLLBACK'); return res.status(404).json({ error: 'Pièce introuvable' }); }
    if (t.id === s.id) { await pg.query('ROLLBACK'); return res.status(400).json({ error: 'Choisissez une autre pièce' }); }
    // 1) La source libère sa référence
    let refAncien = `${s.ref}-ANCIEN`, k = 2;
    while ((await pg.query('SELECT 1 FROM catalogue WHERE ref=$1', [refAncien])).rows.length) refAncien = `${s.ref}-ANCIEN${k++}`;
    const designAncien = /obsolète/i.test(s.designation || '') ? s.designation : `${s.designation} (obsolète → ${b.reprendre_ref ? s.ref : t.ref})`;
    await pg.query(`UPDATE catalogue SET ref=$1, designation=$2, en_sommeil=TRUE, pl_product_id=NULL, stock_sav=0, updated_at=NOW() WHERE id=$3`,
      [refAncien, designAncien.slice(0, 250), s.id]);
    // 2) La cible récupère la référence, le lien Pennylane, le stock SAV et ce qui lui manque
    await pg.query(`UPDATE catalogue SET
        ref = CASE WHEN $2::boolean THEN $3 ELSE ref END,
        pl_product_id = COALESCE(pl_product_id, $4),
        stock_sav = COALESCE(stock_sav,0) + $5,
        prix_achat_suede = COALESCE(prix_achat_suede, $6), prix_public_ttc = COALESCE(prix_public_ttc, $7), poids = COALESCE(poids, $8),
        ref_fournisseur = COALESCE(NULLIF(ref_fournisseur,''), $9),
        image_data = COALESCE(image_data, $10), en_sommeil = FALSE, updated_at = NOW()
      WHERE id=$1`,
      [t.id, !!b.reprendre_ref, s.ref, s.pl_product_id || null, s.stock_sav || 0, s.prix_achat_suede, s.prix_public_ttc, s.poids, s.ref_fournisseur || null, s.image_data || null]);
    // 3) Rattachements : commandes Suède, zones de rangement, quantités à Paris
    await pg.query('UPDATE commandes_suede_lignes SET catalogue_id=$1 WHERE catalogue_id=$2', [t.id, s.id]).catch(() => {});
    await pg.query(`INSERT INTO catalogue_zones (catalogue_id, emplacement, zone) SELECT $1, emplacement, zone FROM catalogue_zones WHERE catalogue_id=$2
      ON CONFLICT (catalogue_id, emplacement) DO NOTHING`, [t.id, s.id]);
    await pg.query('DELETE FROM catalogue_zones WHERE catalogue_id=$1', [s.id]);
    await pg.query(`INSERT INTO catalogue_emplacements (catalogue_id, emplacement, quantite) SELECT $1, emplacement, quantite FROM catalogue_emplacements WHERE catalogue_id=$2
      ON CONFLICT (catalogue_id, emplacement) DO UPDATE SET quantite = catalogue_emplacements.quantite + EXCLUDED.quantite, updated_at=NOW()`, [t.id, s.id]);
    await pg.query('DELETE FROM catalogue_emplacements WHERE catalogue_id=$1', [s.id]);
    // Inventaires en cours : la feuille de comptage affiche les nouvelles références
    await pg.query(`UPDATE inventaires_lignes l SET ref=c.ref, designation=c.designation FROM catalogue c, inventaires i
      WHERE c.id=l.catalogue_id AND i.id=l.inventaire_id AND i.statut='en_cours' AND l.catalogue_id = ANY($1::int[])`, [[t.id, s.id]]).catch(() => {});
    await pg.query('COMMIT');
    const fin = await db.get('SELECT id, ref, designation FROM catalogue WHERE id=$1', [t.id]);
    try { await addAlerte('catalogue', t.id, `🔗 Pièce « ${s.designation} » (${s.ref}) fusionnée dans « ${fin.designation} » (${fin.ref}) ; ancienne fiche en sommeil sous ${refAncien}.`); } catch (_) {}
    res.json({ ok: true, cible: fin, ancienne_ref: refAncien, stock_vf_ancien: s.stock || 0, vf_ancien: s.vf_product_id || null, pl_deplace: !!(s.pl_product_id && !t.pl_product_id) });
  } catch (e) {
    try { await pg.query('ROLLBACK'); } catch (_) {}
    res.status(500).json({ error: e.message });
  } finally { pg.release(); }
});
// Mise en sommeil / réveil d'une pièce (retirée du catalogue sans être supprimée)
router.post('/catalogue/:id/sommeil', async (req, res) => {
  try {
    const r = await db.run('UPDATE catalogue SET en_sommeil=$1, updated_at=NOW() WHERE id=$2 RETURNING id, en_sommeil', [!!(req.body && req.body.en_sommeil), req.params.id]);
    if (!r) return res.status(404).json({ error: 'Article introuvable' });
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Stock SAV : ajustement rapide (+1 / -1) ou valeur exacte — jamais touché par la synchro VosFactures
router.post('/catalogue/:id/stock-sav', async (req, res) => {
  try {
    const b = req.body || {};
    const r = (b.valeur != null && b.valeur !== '')
      ? await db.run('UPDATE catalogue SET stock_sav=GREATEST(0,$1::int), updated_at=NOW() WHERE id=$2 RETURNING id, stock_sav', [parseInt(b.valeur) || 0, req.params.id])
      : await db.run('UPDATE catalogue SET stock_sav=GREATEST(0,COALESCE(stock_sav,0)+$1::int), updated_at=NOW() WHERE id=$2 RETURNING id, stock_sav', [parseInt(b.delta) || 0, req.params.id]);
    if (!r) return res.status(404).json({ error: 'Article introuvable' });
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Sert la vignette d'un article (data URL stockée → octets image).
router.get('/catalogue/:id/image', async (req, res) => {
  try {
    const row = await db.get('SELECT image_data FROM catalogue WHERE id=$1', [req.params.id]);
    if (!row || !row.image_data) return res.status(404).send('Pas d\'image');
    const m = String(row.image_data).match(/^data:([^;]+);base64,(.*)$/);
    if (!m) return res.status(415).send('Format image inattendu');
    res.set('Content-Type', m[1]);
    res.set('Cache-Control', 'private, max-age=60');
    res.send(Buffer.from(m[2], 'base64'));
  } catch (e) { res.status(500).send('Erreur image'); }
});
// Synchro produits Pennylane : rapproche le catalogue par référence, remonte TVA et prix TTC.
router.post('/catalogue/sync-pennylane', adminOrOp, async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ ok: false, reason: 'Pennylane non configuré' });
    const r = await require('../scripts/sync-pennylane').syncProduitsPennylane();
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.delete('/catalogue/:id', async (req, res) => {
  try { await db.run('DELETE FROM catalogue WHERE id=$1', [req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── COMMANDES SUÈDE (réapprovisionnement stock pièces détachées) ───

// Migration ponctuelle — à ouvrir UNE FOIS dans le navigateur (admin) après déploiement :
//   https://sav-eloflex.onrender.com/api/admin/migrer-commande-suede
router.get('/admin/migrer-commande-suede', adminOnly, async (req, res) => {
  try {
    await db.run(`CREATE TABLE IF NOT EXISTS commandes_suede (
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
    await db.run(`CREATE TABLE IF NOT EXISTS commandes_suede_lignes (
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
    res.send('<h2>✅ Migration effectuée</h2><p>Tables commandes_suede et commandes_suede_lignes créées.</p>');
  } catch (e) {
    res.status(500).send(`<h2>❌ Erreur</h2><pre>${e.message}</pre>`);
  }
});

// Recherche un document de stock VosFactures par numéro et renvoie son contenu (aperçu, sans écriture en base)
router.get('/vosfactures/stock-lookup', async (req, res) => {
  try {
    const numero = (req.query.numero || '').trim();
    if (!numero) return res.status(400).json({ error: 'Paramètre numero requis' });
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT) {
      return res.json({ configured: false });
    }
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    const normalise = s => String(s || '').toLowerCase().replace(/[\s\-\/\.]+/g, '');
    const numNorm = normalise(numero);
    let doc = null;
    let source = null; // 'warehouse' ou 'invoice'
    const debug = []; // journal des tentatives, retourné si rien n'est trouvé

    // 1. Documents d'entrepôt (PZ = réception externe fournisseur = notre cas d'usage), sans le paramètre "order" fautif
    for (const kind of ['pz', 'pw', 'mm', 'wz', 'rw', 'bt']) {
      if (doc) break;
      for (let page = 1; page <= 5; page++) {
        try {
          const { data } = await vfApi.get('/warehouse_documents.json', { params: { kind, per_page: 100, page } });
          if (!Array.isArray(data) || !data.length) break;
          if (page === 1) debug.push(`warehouse kind=${kind} page1 → ${data.length} doc(s), ex: ${data.slice(0, 3).map(d => d.number).join(', ')}`);
          doc = data.find(d => normalise(d.number) === numNorm) || data.find(d => normalise(d.number).includes(numNorm)) || null;
          if (doc) { source = 'warehouse'; break; }
          if (data.length < 100) break;
        } catch (e) { debug.push(`warehouse kind=${kind} page${page} → ERREUR ${e.response?.status || ''} ${e.message}`); break; }
      }
    }

    // 1bis. Toujours pas trouvé : peut-être un autre entrepôt que celui par défaut — on les liste et on les interroge chacun
    if (!doc) {
      try {
        const { data: entrepots } = await vfApi.get('/warehouses.json');
        if (Array.isArray(entrepots) && entrepots.length) {
          debug.push(`entrepôts trouvés : ${entrepots.map(w => `${w.name}(#${w.id})`).join(', ')}`);
          for (const w of entrepots) {
            if (doc) break;
            try {
              const { data } = await vfApi.get('/warehouse_documents.json', { params: { warehouse_id: w.id, per_page: 100, page: 1 } });
              if (Array.isArray(data) && data.length) {
                debug.push(`warehouse_id=${w.id} (${w.name}) → ${data.length} doc(s), ex: ${data.slice(0, 5).map(d => `${d.number}[${d.kind}]`).join(', ')}`);
                doc = data.find(d => normalise(d.number) === numNorm) || data.find(d => normalise(d.number).includes(numNorm)) || null;
                if (doc) source = 'warehouse';
              } else {
                debug.push(`warehouse_id=${w.id} (${w.name}) → aucun document`);
              }
            } catch (e) { debug.push(`warehouse_id=${w.id} → ERREUR ${e.response?.status || ''} ${e.message}`); }
          }
        } else {
          debug.push('GET /warehouses.json → aucun entrepôt distinct (compte à entrepôt unique)');
        }
      } catch (e) { debug.push(`GET /warehouses.json → ERREUR ${e.response?.status || ''} ${e.message}`); }
    }

    // 2. Repli : recherche large sur les factures classiques
    if (!doc) {
      try {
        const { data } = await vfApi.get('/invoices.json', { params: { search_text: numero, per_page: 25 } });
        debug.push(`search_text=${numero} → ${Array.isArray(data) ? data.length : -1} résultat(s)`);
        if (Array.isArray(data) && data.length) {
          doc = data.find(d => normalise(d.number) === numNorm) || data.find(d => normalise(d.number).includes(numNorm)) || null;
          if (doc) source = 'invoice';
        }
      } catch (e) { debug.push(`search_text=${numero} → ERREUR ${e.response?.status || ''} ${e.message}`); }
    }
    if (!doc) {
      for (let page = 1; page <= 10 && !doc; page++) {
        try {
          const { data } = await vfApi.get('/invoices.json', { params: { per_page: 100, page, order: 'issue_date.desc' } });
          if (!Array.isArray(data) || !data.length) break;
          doc = data.find(d => normalise(d.number) === numNorm) || data.find(d => normalise(d.number).includes(numNorm)) || null;
          if (doc) source = 'invoice';
          if (data.length < 100) break;
        } catch (e) { debug.push(`invoices page${page} → ERREUR ${e.response?.status || ''} ${e.message}`); break; }
      }
    }

    if (!doc) return res.json({ configured: true, found: false, debug });

    // Rapprochement avec le catalogue local : priorité au vf_product_id, sinon à la désignation
    const catalogue = await db.all('SELECT id, ref, designation, vf_product_id FROM catalogue');
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    function rapprocher(productId, texte) {
      let cat = null;
      if (productId) cat = catalogue.find(c => String(c.vf_product_id) === String(productId));
      if (!cat) {
        const pn = norm(texte);
        cat = catalogue.find(c => norm(c.ref) === pn)
           || catalogue.find(c => pn.length > 3 && (norm(c.designation).includes(pn) || pn.includes(norm(c.ref))));
      }
      return cat;
    }
    // Produit VosFactures non relié au catalogue (doublon, ancienne fiche…) : on lit son code (EAN) chez VF
    const _codesVF = {};
    async function rapprocherParCodeVF(productId) {
      if (!productId) return null;
      if (!(productId in _codesVF)) {
        try { const { data } = await vfApi.get(`/products/${productId}.json`); _codesVF[productId] = data && data.code ? String(data.code) : ''; }
        catch (_) { _codesVF[productId] = ''; }
      }
      let code = norm(_codesVF[productId]); if (!code) return null;
      if (/^350006\d{7}$/.test(code)) code = '7' + code;
      return catalogue.find(c => norm(c.ref) === code) || null;
    }

    let lignes, dateDoc, fournisseur;
    if (source === 'warehouse') {
      const { data: detail } = await vfApi.get(`/warehouse_documents/${doc.id}.json`);
      const actions = detail.warehouse_actions || [];
      lignes = [];
      for (const a of actions) {
        const cat = rapprocher(a.product_id, a.product_name || a.name) || await rapprocherParCodeVF(a.product_id);
        lignes.push({
          reference: cat ? cat.ref : '',
          designation: a.product_name || a.name || '',
          quantite: parseInt(a.quantity) || 1,
          catalogue_id: cat ? cat.id : null,
          catalogue_ref: cat ? cat.ref : null,
          catalogue_designation: cat ? cat.designation : null
        });
      }
      dateDoc = detail.issue_date;
      fournisseur = detail.client_name || 'Eloflex AB';
    } else {
      const { data: detail } = await vfApi.get(`/invoices/${doc.id}.json`);
      const positions = detail.positions || detail.invoice_items || [];
      lignes = [];
      for (const p of positions) {
        const cat = rapprocher(p.product_id, p.code || p.name) || await rapprocherParCodeVF(p.product_id);
        lignes.push({
          reference: p.code || (cat ? cat.ref : ''),
          designation: p.name || '',
          quantite: parseInt(p.quantity) || 1,
          catalogue_id: cat ? cat.id : null,
          catalogue_ref: cat ? cat.ref : null,
          catalogue_designation: cat ? cat.designation : null
        });
      }
      dateDoc = detail.issue_date || detail.sell_date;
      fournisseur = detail.seller_name || 'Eloflex AB';
    }

    res.json({
      configured: true, found: true, vf_id: doc.id, numero: doc.number, source,
      date: dateDoc, fournisseur, lignes
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Import direct d'un document entrepôt VosFactures par son ID (collé depuis l'URL)
// Même format de sortie que stock-lookup, pour rester cohérent côté front.
router.get('/vosfactures/stock-doc/:id', async (req, res) => {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT) {
      return res.json({ configured: false });
    }
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    // On tente d'abord le document d'entrepôt (cas de l'URL warehouse_documents/xxxx),
    // puis la facture classique si le premier échoue.
    let detail = null, source = null;
    const estEntrepot = req.query.warehouse === '1';
    const essais = estEntrepot
      ? [['warehouse', `/warehouse_documents/${req.params.id}.json`], ['invoice', `/invoices/${req.params.id}.json`]]
      : [['invoice', `/invoices/${req.params.id}.json`], ['warehouse', `/warehouse_documents/${req.params.id}.json`]];
    for (const [src, url] of essais) {
      try {
        const { data } = await vfApi.get(url);
        if (data && data.id) { detail = data; source = src; break; }
      } catch (_) { /* on tente l'autre ressource */ }
    }
    if (!detail) return res.json({ configured: true, found: false });

    // Rapprochement catalogue — même logique que stock-lookup
    const catalogue = await db.all('SELECT id, ref, designation, vf_product_id FROM catalogue');
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    function rapprocher(productId, texte) {
      let cat = null;
      if (productId) cat = catalogue.find(c => String(c.vf_product_id) === String(productId));
      if (!cat) {
        const pn = norm(texte);
        cat = catalogue.find(c => norm(c.ref) === pn)
           || catalogue.find(c => pn.length > 3 && (norm(c.designation).includes(pn) || pn.includes(norm(c.ref))));
      }
      return cat;
    }
    // Produit VosFactures non relié au catalogue (doublon, ancienne fiche…) : on lit son code (EAN) chez VF
    const _codesVF = {};
    async function rapprocherParCodeVF(productId) {
      if (!productId) return null;
      if (!(productId in _codesVF)) {
        try { const { data } = await vfApi.get(`/products/${productId}.json`); _codesVF[productId] = data && data.code ? String(data.code) : ''; }
        catch (_) { _codesVF[productId] = ''; }
      }
      let code = norm(_codesVF[productId]); if (!code) return null;
      if (/^350006\d{7}$/.test(code)) code = '7' + code;
      return catalogue.find(c => norm(c.ref) === code) || null;
    }

    let lignes, dateDoc, fournisseur;
    if (source === 'warehouse') {
      const actions = detail.warehouse_actions || [];
      lignes = [];
      for (const a of actions) {
        const cat = rapprocher(a.product_id, a.product_name || a.name) || await rapprocherParCodeVF(a.product_id);
        lignes.push({
          reference: cat ? cat.ref : '',
          designation: a.product_name || a.name || '',
          quantite: parseInt(a.quantity) || 1,
          catalogue_id: cat ? cat.id : null,
          catalogue_ref: cat ? cat.ref : null,
          catalogue_designation: cat ? cat.designation : null
        });
      }
      dateDoc = detail.issue_date;
      fournisseur = detail.client_name || 'Eloflex AB';
    } else {
      const positions = detail.positions || detail.invoice_items || [];
      lignes = [];
      for (const p of positions) {
        const cat = rapprocher(p.product_id, p.code || p.name) || await rapprocherParCodeVF(p.product_id);
        lignes.push({
          reference: p.code || (cat ? cat.ref : ''),
          designation: p.name || '',
          quantite: parseInt(p.quantity) || 1,
          catalogue_id: cat ? cat.id : null,
          catalogue_ref: cat ? cat.ref : null,
          catalogue_designation: cat ? cat.designation : null
        });
      }
      dateDoc = detail.issue_date || detail.sell_date;
      fournisseur = detail.seller_name || 'Eloflex AB';
    }

    res.json({
      configured: true, found: true, vf_id: detail.id, numero: detail.number,
      date: dateDoc, fournisseur, lignes
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Formate les colonnes DATE (pg les renvoie comme objets Date) en 'YYYY-MM-DD'
function _fmtDateSuede(v) {
  if (!v) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  try { return new Date(v).toISOString().slice(0, 10); } catch (_) { return null; }
}

router.get('/commandes-suede', async (req, res) => {
  try {
    const list = await db.all(`
      SELECT cs.*,
        (SELECT COUNT(*)::int FROM commandes_suede_lignes l WHERE l.commande_id=cs.id) AS nb_lignes,
        (SELECT COALESCE(SUM(reliquat),0)::int FROM commandes_suede_lignes l WHERE l.commande_id=cs.id) AS total_reliquat
      FROM commandes_suede cs ORDER BY cs.created_at DESC`);
    list.forEach(cs => {
      cs.date_commande  = _fmtDateSuede(cs.date_commande);
      cs.date_livraison = _fmtDateSuede(cs.date_livraison);
    });
    res.json(list);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/commandes-suede/:id', async (req, res) => {
  try {
    const cs = await db.get('SELECT * FROM commandes_suede WHERE id=$1', [req.params.id]);
    if (!cs) return res.status(404).json({ error: 'Introuvable' });
    cs.date_commande  = _fmtDateSuede(cs.date_commande);
    cs.date_livraison = _fmtDateSuede(cs.date_livraison);
    cs.lignes = await db.all(`
      SELECT l.*, c.ref AS catalogue_ref_actuelle, c.designation AS catalogue_designation_actuelle, c.stock AS catalogue_stock_actuel
      FROM commandes_suede_lignes l LEFT JOIN catalogue c ON c.id=l.catalogue_id
      WHERE l.commande_id=$1 ORDER BY l.ordre, l.id`, [req.params.id]);
    res.json(cs);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/commandes-suede', adminOrOp, async (req, res) => {
  const { numero_bc, vf_id, fournisseur, date_commande, transporteur, num_suivi, date_livraison, lignes } = req.body;
  if (!numero_bc) return res.status(400).json({ error: 'Numéro de bon de commande requis' });
  const pgClient = await db.pool.connect();
  try {
    await pgClient.query('BEGIN');
    const { rows: [cs] } = await pgClient.query(
      `INSERT INTO commandes_suede (numero_bc, vf_id, fournisseur, date_commande, transporteur, num_suivi, date_livraison, statut)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [numero_bc, vf_id || null, fournisseur || 'Eloflex AB', date_commande || null, transporteur || null, num_suivi || null,
       date_livraison || null, date_livraison ? 'Livrée' : (num_suivi ? 'En transit' : 'En cours')]
    );
    let ordre = 0;
    for (const l of (lignes || [])) {
      await pgClient.query(
        `INSERT INTO commandes_suede_lignes (commande_id, catalogue_id, reference, designation, quantite_commandee, ordre)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [cs.id, l.catalogue_id || null, l.reference || null, l.designation || null, parseInt(l.quantite) || 1, ordre++]
      );
    }
    await pgClient.query('COMMIT');
    res.status(201).json({ ok: true, id: cs.id });
  } catch (e) {
    await pgClient.query('ROLLBACK');
    res.status(500).json({ error: e.message });
  } finally { pgClient.release(); }
});

router.put('/commandes-suede/:id', adminOrOp, async (req, res) => {
  try {
    const { numero_bc, fournisseur, date_commande, transporteur, num_suivi, date_livraison } = req.body;
    const existant = await db.get('SELECT stock_integre, statut FROM commandes_suede WHERE id=$1', [req.params.id]);
    if (!existant) return res.status(404).json({ error: 'Introuvable' });
    let statut = existant.statut;
    if (!existant.stock_integre) {
      statut = date_livraison ? 'Livrée' : (num_suivi ? 'En transit' : 'En cours');
    }
    const cs = await db.run(
      `UPDATE commandes_suede SET numero_bc=$1, fournisseur=$2, date_commande=$3, transporteur=$4, num_suivi=$5, date_livraison=$6, statut=$7, updated_at=NOW()
       WHERE id=$8 RETURNING *`,
      [numero_bc, fournisseur || null, date_commande || null, transporteur || null, num_suivi || null, date_livraison || null, statut, req.params.id]
    );
    res.json(cs);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/commandes-suede/:id/lignes', adminOrOp, async (req, res) => {
  const lignes = Array.isArray(req.body) ? req.body : (req.body.lignes || []);
  const pgClient = await db.pool.connect();
  try {
    await pgClient.query('BEGIN');
    for (const l of lignes) {
      if (!l.id) continue;
      await pgClient.query(
        'UPDATE commandes_suede_lignes SET catalogue_id=$1, reference=$2, designation=$3, quantite_commandee=$4 WHERE id=$5 AND commande_id=$6',
        [l.catalogue_id || null, l.reference || null, l.designation || null, parseInt(l.quantite_commandee) || 1, l.id, req.params.id]
      );
    }
    await pgClient.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await pgClient.query('ROLLBACK');
    res.status(500).json({ error: e.message });
  } finally { pgClient.release(); }
});

router.post('/commandes-suede/:id/integrer-stock', adminOrOp, async (req, res) => {
  const receptions = Array.isArray(req.body.lignes) ? req.body.lignes : [];
  // Emplacement de destination (Lagord par défaut ; Paris = suivi dans catalogue_emplacements, le total reste le stock VF)
  const versParis = req.body.emplacement === 'paris';
  if (versParis) await require('./inventaires').ensureTables(db);
  const pgClient = await db.pool.connect();
  try {
    await pgClient.query('BEGIN');
    const { rows: [cs] } = await pgClient.query('SELECT * FROM commandes_suede WHERE id=$1 FOR UPDATE', [req.params.id]);
    if (!cs) { await pgClient.query('ROLLBACK'); return res.status(404).json({ error: 'Introuvable' }); }
    if (cs.stock_integre) { await pgClient.query('ROLLBACK'); return res.status(409).json({ error: 'Cette commande a déjà été intégrée au stock.' }); }
    if (cs.etape === 'annulee') { await pgClient.query('ROLLBACK'); return res.status(409).json({ error: 'Commande annulée : réception impossible.' }); }
    if (!cs.date_livraison) { await pgClient.query('ROLLBACK'); return res.status(400).json({ error: "Renseigne d'abord la date de livraison." }); }

    const { rows: lignesDb } = await pgClient.query('SELECT * FROM commandes_suede_lignes WHERE commande_id=$1', [req.params.id]);
    let piecesMaj = 0, totalReliquat = 0;
    for (const ligne of lignesDb) {
      const saisie = receptions.find(r => r.id === ligne.id);
      const qteRecue = saisie ? Math.max(0, parseInt(saisie.quantite_recue) || 0) : ligne.quantite_commandee;
      const reliquat = Math.max(0, ligne.quantite_commandee - qteRecue);
      // Corrections éventuelles de la ligne au moment de la réception
      // (référence, désignation, rattachement catalogue). Absentes → valeurs d'origine.
      const ref = saisie && saisie.reference !== undefined ? (saisie.reference || null) : ligne.reference;
      const designation = saisie && saisie.designation ? saisie.designation : ligne.designation;
      const catalogueId = saisie && saisie.catalogue_id !== undefined ? (saisie.catalogue_id || null) : ligne.catalogue_id;
      await pgClient.query(
        'UPDATE commandes_suede_lignes SET reference=$1, designation=$2, catalogue_id=$3, quantite_recue=$4, reliquat=$5 WHERE id=$6',
        [ref, designation, catalogueId, qteRecue, reliquat, ligne.id]
      );
      if (catalogueId && qteRecue > 0) {
        await pgClient.query('UPDATE catalogue SET stock = stock + $1 WHERE id=$2', [qteRecue, catalogueId]);
        if (versParis) await pgClient.query(`INSERT INTO catalogue_emplacements (catalogue_id, emplacement, quantite) VALUES ($1,'paris',$2)
          ON CONFLICT (catalogue_id, emplacement) DO UPDATE SET quantite=catalogue_emplacements.quantite+EXCLUDED.quantite, updated_at=NOW()`, [catalogueId, qteRecue]);
        piecesMaj++;
      }
      totalReliquat += reliquat;
    }
    await pgClient.query(
      `UPDATE commandes_suede SET stock_integre=TRUE, statut=$1, integre_le=NOW(), emplacement_reception=$3, updated_at=NOW() WHERE id=$2`,
      [totalReliquat > 0 ? 'Intégrée (reliquat)' : 'Intégrée', req.params.id, versParis ? 'paris' : 'lagord']
    );
    await pgClient.query('COMMIT');
    res.json({ ok: true, pieces_maj: piecesMaj, total_reliquat: totalReliquat });
  } catch (e) {
    await pgClient.query('ROLLBACK');
    res.status(500).json({ error: e.message });
  } finally { pgClient.release(); }
});

// Annuler une réception intégrée par erreur (administrateur) : retire du stock les quantités reçues,
// remet la commande « en attente » (date de livraison effacée) — les lignes et leur rattachement sont conservés.
router.post('/commandes-suede/:id/annuler-integration', adminOnly, async (req, res) => {
  const pgClient = await db.pool.connect();
  try {
    await pgClient.query('BEGIN');
    const { rows: [cs] } = await pgClient.query('SELECT * FROM commandes_suede WHERE id=$1 FOR UPDATE', [req.params.id]);
    if (!cs) { await pgClient.query('ROLLBACK'); return res.status(404).json({ error: 'Introuvable' }); }
    if (!cs.stock_integre) { await pgClient.query('ROLLBACK'); return res.status(409).json({ error: "Cette commande n'est pas intégrée au stock." }); }
    const empl = ['paris', 'lagord'].includes(req.body && req.body.emplacement) ? req.body.emplacement : (cs.emplacement_reception || 'lagord');
    if (empl === 'paris') await require('./inventaires').ensureTables(db);
    const { rows: lignes } = await pgClient.query('SELECT * FROM commandes_suede_lignes WHERE commande_id=$1', [cs.id]);
    const retraits = [];
    for (const l of lignes) {
      const q = parseInt(l.quantite_recue) || 0;
      if (l.catalogue_id && q > 0) {
        const { rows: [c] } = await pgClient.query('UPDATE catalogue SET stock=GREATEST(0, stock-$1), updated_at=NOW() WHERE id=$2 RETURNING ref, stock', [q, l.catalogue_id]);
        if (empl === 'paris') await pgClient.query(`UPDATE catalogue_emplacements SET quantite=GREATEST(0, quantite-$1), updated_at=NOW() WHERE catalogue_id=$2 AND emplacement='paris'`, [q, l.catalogue_id]);
        if (c) retraits.push(`${c.ref} −${q}`);
      }
    }
    await pgClient.query('UPDATE commandes_suede_lignes SET quantite_recue=NULL, reliquat=0 WHERE commande_id=$1', [cs.id]);
    const statut = cs.num_suivi ? 'En transit' : 'En cours';
    await pgClient.query(`UPDATE commandes_suede SET stock_integre=FALSE, integre_le=NULL, emplacement_reception=NULL, date_livraison=NULL, statut=$2, updated_at=NOW() WHERE id=$1`, [cs.id, statut]);
    const u = (req.session && req.session.user) || {};
    await pgClient.query(`INSERT INTO activity_logs (user_id, user_nom, action, module, methode, chemin, cible_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [u.id || null, u.nom || u.email || '—', `Annulation réception ${cs.numero_bc} (${empl}) : ${retraits.join(', ')}`.slice(0, 500), 'commandes', 'POST', req.originalUrl.slice(0, 300), cs.id]).catch(() => {});
    await pgClient.query('COMMIT');
    res.json({ ok: true, emplacement: empl, pieces: retraits.length, retraits });
  } catch (e) {
    await pgClient.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: e.message });
  } finally { pgClient.release(); }
});

router.delete('/commandes-suede/:id', adminOnly, async (req, res) => {
  try {
    const cs = await db.get('SELECT stock_integre FROM commandes_suede WHERE id=$1', [req.params.id]);
    if (cs && cs.stock_integre) return res.status(409).json({ error: 'Impossible de supprimer : le stock a déjà été intégré pour cette commande.' });
    await db.run('DELETE FROM commandes_suede WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── ALERTES ───────────────────────────────────────────────────────
router.get('/alertes', async (req, res) => {
  try { res.json(await db.all('SELECT * FROM alertes WHERE lue=false ORDER BY created_at DESC LIMIT 50')); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.patch('/alertes/:id/lue', async (req, res) => {
  try { await db.run('UPDATE alertes SET lue=true WHERE id=$1', [req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.patch('/alertes/lire-toutes', async (req, res) => {
  try { await db.run('UPDATE alertes SET lue=true'); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── STATS ─────────────────────────────────────────────────────────
// ── Tableau de bord : chiffres « à traiter » (prêts, commandes Suède, ruptures de stock), selon les droits ──
router.get('/dashboard/resume', async (req, res) => {
  try {
    const u = res.locals.user, out = {};
    if (permModule(u, 'prets') !== 'none') {
      out.prets = await db.get(`SELECT
          COUNT(*) FILTER (WHERE statut IN ('en_cours','retard','prolonge','retour_en_cours'))::int AS en_cours,
          COUNT(*) FILTER (WHERE statut IN ('en_cours','retard','prolonge') AND date_retour_prevue IS NOT NULL AND date_retour_prevue::date < CURRENT_DATE)::int AS retour_depasse,
          COUNT(*) FILTER (WHERE statut IN ('brouillon','envoye'))::int AS a_signer
        FROM prets`).catch(() => null);
    }
    if (permModule(u, 'commandes') !== 'none') {
      try {
        await require('./commandes-suede-po').assurer(db);
        out.suede = await db.get(`SELECT
            COUNT(*) FILTER (WHERE etape='brouillon')::int AS a_valider,
            COUNT(*) FILTER (WHERE etape='validee')::int AS a_envoyer,
            COUNT(*) FILTER (WHERE NOT COALESCE(stock_integre,FALSE) AND (etape IN ('envoyee','expediee') OR etape IS NULL))::int AS en_attente
          FROM commandes_suede WHERE COALESCE(etape,'') <> 'annulee'`);
        out.suede.liste = (await db.all(`SELECT id, numero_bc, etape, livraison_nom, transporteur, num_suivi, date_livraison, stock_integre, statut,
            (SELECT COUNT(*)::int FROM commandes_suede_lignes l WHERE l.commande_id=cs.id) AS nb_lignes
          FROM commandes_suede cs WHERE NOT COALESCE(stock_integre,FALSE) AND COALESCE(etape,'') <> 'annulee'
          ORDER BY created_at DESC LIMIT 6`)).map(r => ({ ...r, date_livraison: r.date_livraison ? new Date(r.date_livraison).toISOString().slice(0, 10) : null }));
      } catch (e) { out.suede = null; }
    }
    if (permModule(u, 'catalogue') !== 'none') {
      // Ruptures utiles : pièces actives à zéro (ou sous le seuil) qui ont été commandées par un distributeur ces 6 derniers mois
      out.stock = await db.get(`WITH vendues AS (
            SELECT DISTINCT upper(regexp_replace(l.reference, '[^A-Za-z0-9]', '', 'g')) AS r
            FROM commandes_lignes l JOIN commandes c ON c.id = l.commande_id
            WHERE COALESCE(l.reference,'') <> '' AND c.date_commande ~ '^\\d{4}-\\d{2}-\\d{2}' AND substr(c.date_commande,1,10)::date >= CURRENT_DATE - INTERVAL '6 months')
          SELECT COUNT(*) FILTER (WHERE cat.stock <= 0)::int AS rupture,
                 COUNT(*) FILTER (WHERE cat.stock > 0 AND cat.stock <= cat.stock_alerte)::int AS faible
          FROM catalogue cat JOIN vendues v ON v.r = upper(regexp_replace(cat.ref, '[^A-Za-z0-9]', '', 'g'))
          WHERE cat.stock_actif IS NOT FALSE AND NOT COALESCE(cat.en_sommeil,FALSE)`).catch(e => ({ erreur: e.message }));
    }
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/stats', async (req, res) => {
  try {
    const stats = await db.get(`
      SELECT
        (SELECT COUNT(*)::int FROM clients) AS nb_clients,
        (SELECT COUNT(*)::int FROM fauteuils) AS nb_fauteuils,
        (SELECT COUNT(*)::int FROM interventions) AS nb_interventions,
        (SELECT COUNT(*)::int FROM interventions WHERE statut='Ouvert') AS ouvert,
        (SELECT COUNT(*)::int FROM interventions WHERE statut='En attente') AS attente,
        (SELECT COUNT(*)::int FROM interventions WHERE statut='Fermé') AS ferme,
        (SELECT COUNT(*)::int FROM interventions WHERE garantie=true) AS garantie,
        (SELECT COUNT(*)::int FROM interventions WHERE garantie=false) AS hors_garantie,
        (SELECT COUNT(*)::int FROM alertes WHERE lue=false) AS alertes_non_lues,
        (SELECT COUNT(*)::int FROM catalogue WHERE stock<=stock_alerte AND stock_actif=true AND COALESCE(en_sommeil,false)=false) AS pieces_alerte,
        (SELECT COUNT(*)::int FROM interventions WHERE envoi_numero IS NOT NULL AND envoi_numero!='' AND (retour_numero IS NULL OR retour_numero='') AND statut!='Fermé') AS expeditions_cours
    `);
    const recentes = await db.all(
      `SELECT i.*,f.modele,f.serie,c.nom AS client_nom FROM interventions i
       JOIN fauteuils f ON f.id=i.fauteuil_id JOIN clients c ON c.id=i.client_id
       ORDER BY i.updated_at DESC LIMIT 8`
    );
    const par_mois = await db.all(
      `SELECT to_char(mois_serie,'YYYY-MM') AS mois,
        COALESCE(COUNT(i.id),0)::int AS total,
        COALESCE(SUM(CASE WHEN i.garantie THEN 1 ELSE 0 END),0)::int AS garantie,
        COALESCE(SUM(CASE WHEN i.garantie=false THEN 1 ELSE 0 END),0)::int AS hors_garantie
       FROM generate_series(
         date_trunc('month', NOW() - INTERVAL '11 months'),
         date_trunc('month', NOW()),
         INTERVAL '1 month'
       ) AS mois_serie
       LEFT JOIN interventions i
         ON to_char(i.date::date,'YYYY-MM') = to_char(mois_serie,'YYYY-MM')
       GROUP BY mois_serie ORDER BY mois_serie`
    );
    const pieces_top = await db.all(
      `SELECT ip.ref,ip.designation,SUM(ip.qte)::int AS total_utilise
       FROM intervention_produits ip JOIN interventions i ON i.id=ip.intervention_id
       WHERE i.date::date >= NOW()-INTERVAL '6 months'
       GROUP BY ip.ref,ip.designation ORDER BY total_utilise DESC LIMIT 5`
    );
    const par_technicien = await db.all(
      'SELECT technicien,COUNT(*)::int AS total FROM interventions WHERE technicien IS NOT NULL GROUP BY technicien ORDER BY total DESC'
    );
    res.json({ stats, recentes, par_mois, pieces_top, par_technicien });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── EXPORT EXCEL ──────────────────────────────────────────────────
router.get('/export/excel', adminOnly, async (req, res) => {
  try {
    const { type = 'interventions', date_from, date_to, client_id } = req.query;
    const wb = XLSX.utils.book_new();
    if (type === 'interventions' || type === 'complet') {
      const inters = await getInterventions({ date_from, date_to, client_id });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(inters.map(i => ({
        'N°': i.id, 'Date': i.date, 'Client': i.client_nom, 'Modèle': i.modele,
        'N° série': i.serie, 'Facture VF': i.num_facture||'', 'Type': i.type,
        'Garantie': i.garantie?'Oui':'Non', 'Statut': i.statut, 'Technicien': i.technicien||'',
        'Description': i.description||'',
        'Pièces': i.produits.map(p=>`${p.designation} x${p.qte}`).join(' | '),
        'Total HT €': i.produits.reduce((s,p)=>s+parseFloat(p.pxht)*p.qte,0).toFixed(2),
        'Envoi': i.envoi_transporteur||'', 'N° envoi': i.envoi_numero||'', 'Date envoi': i.envoi_date||'',
        'Retour': i.retour_transporteur||'', 'N° retour': i.retour_numero||'', 'Date retour': i.retour_date||''
      }))), 'Interventions');
    }
    if (type === 'catalogue' || type === 'complet') {
      const cat = await db.all('SELECT * FROM catalogue ORDER BY ref');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cat.map(p => ({
        'Référence': p.ref, 'Désignation': p.designation, 'Fournisseur': p.fournisseur||'',
        'Réf fournisseur': p.ref_fournisseur||'',
        "Prix d'achat Suède HT": p.prix_achat_suede != null ? parseFloat(p.prix_achat_suede) : '', 'TVA Suède (%)': 0,
        'Prix distributeur HT': parseFloat(p.pxht||0),
        'TVA distributeur (%)': parseFloat(p.tva_distributeur ?? 5.5),
        'TVA distributeur (€)': Math.round((Math.round(parseFloat(p.pxht||0) * (1 + parseFloat(p.tva_distributeur ?? 5.5) / 100) * 100) / 100 - parseFloat(p.pxht||0)) * 100) / 100,
        'Prix distributeur TTC': Math.round(parseFloat(p.pxht||0) * (1 + parseFloat(p.tva_distributeur ?? 5.5) / 100) * 100) / 100,
        'Prix public conseillé TTC': p.prix_public_ttc != null ? parseFloat(p.prix_public_ttc) : '',
        'Prix public HT': p.prix_public_ttc != null ? Math.round(parseFloat(p.prix_public_ttc) / 1.2 * 100) / 100 : '',
        'TVA 20 % (public)': p.prix_public_ttc != null ? Math.round((parseFloat(p.prix_public_ttc) - parseFloat(p.prix_public_ttc) / 1.2) * 100) / 100 : '',
        'Stock principal (VosFactures)': p.stock, 'Stock SAV': p.stock_sav || 0, 'Seuil alerte': p.stock_alerte, 'En sommeil': p.en_sommeil ? 'oui' : ''
      }))), 'Catalogue');
    }
    if (type === 'expeditions' || type === 'complet') {
      const exp = await db.all(`SELECT i.*,f.modele,f.serie,c.nom AS client_nom FROM interventions i JOIN fauteuils f ON f.id=i.fauteuil_id JOIN clients c ON c.id=i.client_id WHERE i.envoi_numero IS NOT NULL AND i.envoi_numero!='' ORDER BY i.envoi_date DESC`);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(exp.map(i => ({
        'N° inter': i.id, 'Client': i.client_nom, 'Modèle': i.modele, 'Série': i.serie,
        'Transporteur envoi': i.envoi_transporteur||'', 'N° suivi envoi': i.envoi_numero||'', 'Date envoi': i.envoi_date||'',
        'Transporteur retour': i.retour_transporteur||'', 'N° suivi retour': i.retour_numero||'', 'Date retour': i.retour_date||'',
        'Statut': i.statut
      }))), 'Expéditions');
    }
    if (type === 'clients' || type === 'complet') {
      const cls = await db.all('SELECT * FROM clients ORDER BY nom');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cls.map(c => ({
        'Nom': c.nom, 'Contact': c.contact||'', 'Email': c.email||'', 'Téléphone': c.tel||'', 'Ville': c.ville||'', 'Type': c.type
      }))), 'Clients');
    }
    if (type === 'commandes' || type === 'complet') {
      const cmds = await db.all(`SELECT cmd.*, c.nom AS client_nom FROM commandes cmd LEFT JOIN clients c ON c.id=cmd.client_id ORDER BY cmd.date_commande DESC`);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cmds.map(cm => ({
        'Année': cm.annee_onglet, 'Groupe': cm.groupe || '', 'Distributeur': cm.distributeur_nom,
        'Modèle': cm.modele || '', 'Quantité': cm.quantite || 1, 'Accessoire': cm.accessoire || '', 'Bdc': cm.bdc || '',
        'Date commande': cm.date_commande || '', 'Client final': cm.client_final || '',
        'N° suivi': cm.num_suivi || '', 'Date départ': cm.date_depart || '', 'Date livraison': cm.date_livraison || '',
        'N° série': cm.num_serie || '', 'Facture': cm.num_facture || '', 'Informations': cm.informations || ''
      }))), 'Commandes');
    }
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Disposition', `attachment; filename="sav_eloflex_${new Date().toISOString().slice(0,10)}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buf);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── PARAMÈTRES ────────────────────────────────────────────────────

// Statut Cloudinary
router.get('/parametres/cloudinary-status', (req, res) => {
  const configured = !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
  res.json({ configured, cloud_name: process.env.CLOUDINARY_CLOUD_NAME || null });
});

router.get('/parametres', adminOnly, async (req, res) => {
  try {
    const rows = await db.all('SELECT * FROM parametres');
    const obj = {};
    rows.forEach(r => { if (r.cle !== 'smtp_pass') obj[r.cle] = r.valeur; });
    res.json(obj);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.put('/parametres', adminOnly, async (req, res) => {
  try {
    const pgClient = await db.pool.connect();
    try {
      await pgClient.query('BEGIN');
      for (const [k, v] of Object.entries(req.body)) {
        const val = (v === null || v === undefined) ? '' : String(v);
        await pgClient.query('INSERT INTO parametres (cle,valeur) VALUES ($1,$2) ON CONFLICT (cle) DO UPDATE SET valeur=EXCLUDED.valeur', [k, val]);
      }
      await pgClient.query('COMMIT');
      // Log email relance fields for debug
      const relUser = req.body.email_smtp_user_relance;
      const relFrom = req.body.email_from_relance;
      if(relUser || relFrom) console.log('[PARAMS] Relance saved - user:', relUser||'vide', 'from:', relFrom||'vide');
    } catch (e) { await pgClient.query('ROLLBACK'); throw e; }
    finally { pgClient.release(); }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── PORTAIL CLIENT ────────────────────────────────────────────────
router.get('/portail/:token', async (req, res) => {
  try {
    if (await param('portail_actif') !== '1') return res.status(403).json({ error: 'Portail désactivé' });
    const cl = await db.get('SELECT * FROM clients WHERE token_portail=$1', [req.params.token]);
    if (!cl) return res.status(404).json({ error: 'Lien invalide' });
    const fauts = await db.all('SELECT * FROM fauteuils WHERE client_id=$1', [cl.id]);
    const inters = (await getInterventions({ client_id: cl.id })).map(i => ({
      id: i.id, date: i.date, type: i.type, statut: i.statut, garantie: i.garantie,
      description: i.description, modele: i.modele, serie: i.serie,
      envoi_transporteur: i.envoi_transporteur, envoi_numero: i.envoi_numero, envoi_date: i.envoi_date,
      retour_transporteur: i.retour_transporteur, retour_numero: i.retour_numero, retour_date: i.retour_date,
    }));
    res.json({ client: { nom: cl.nom, ville: cl.ville }, fauteuils: fauts, interventions: inters });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── VOSFACTURES ───────────────────────────────────────────────────

// Sync historique complet VosFactures — tourne en arrière-plan
let SYNC_HISTORIQUE_STATUS = { running: false, progress: '', started_at: null, done: false, results: null, error: null };

router.post('/vosfactures/sync-historique', adminOnly, async (req, res) => {
  const token = process.env.VOSFACTURES_API_TOKEN, account = process.env.VOSFACTURES_ACCOUNT;
  if (!token || !account) return res.status(503).json({ error: 'VosFactures non configuré' });
  if (SYNC_HISTORIQUE_STATUS.running) return res.json({ ok: true, already_running: true, status: SYNC_HISTORIQUE_STATUS });

  // Répondre immédiatement — la sync tourne en arrière-plan
  SYNC_HISTORIQUE_STATUS = { running: true, progress: 'Démarrage…', started_at: new Date().toISOString(), done: false, results: null, error: null };
  res.json({ ok: true, background: true, status: SYNC_HISTORIQUE_STATUS });

  // Lancer en arrière-plan
  (async () => {
    try {
      const { syncClients, syncProducts, syncInvoicesHistorique, syncCommandesHistorique } = require('../scripts/sync-vosfactures');
      const results = {};
      SYNC_HISTORIQUE_STATUS.progress = 'Sync clients…';
      try { results.clients  = await syncClients();  } catch(e) { results.clients  = `Erreur: ${e.message}`; }
      SYNC_HISTORIQUE_STATUS.progress = 'Sync produits…';
      try { results.products = await syncProducts(); } catch(e) { results.products = `Erreur: ${e.message}`; }
      SYNC_HISTORIQUE_STATUS.progress = 'Analyse des factures (peut prendre 10-20 min)…';
      try { results.invoices = await syncInvoicesHistorique(); } catch(e) { results.invoices = `Erreur: ${e.message}`; }
      SYNC_HISTORIQUE_STATUS.progress = 'Analyse des bons de commande…';
      try { results.commandes = await syncCommandesHistorique(); } catch(e) { results.commandes = `Erreur: ${e.message}`; }
      SYNC_HISTORIQUE_STATUS = { running: false, done: true, progress: 'Terminé', results, started_at: SYNC_HISTORIQUE_STATUS.started_at, finished_at: new Date().toISOString(), error: null };
      console.log('[SYNC HISTORIQUE] Terminée :', JSON.stringify(results));
    } catch(e) {
      SYNC_HISTORIQUE_STATUS = { running: false, done: true, progress: 'Erreur', results: null, error: e.message, started_at: SYNC_HISTORIQUE_STATUS.started_at };
      console.error('[SYNC HISTORIQUE] Erreur :', e.message);
    }
  })();
});

// Statut de la sync historique
router.get('/vosfactures/sync-historique/status', (req, res) => {
  res.json(SYNC_HISTORIQUE_STATUS);
});

// Factures VosFactures liées à un fauteuil (via l'API VF en live)
router.get('/fauteuils/:id/factures-vf', async (req, res) => {
  try {
    const f = await db.get('SELECT serie, num_facture, vf_facture_id FROM fauteuils WHERE id=$1', [req.params.id]);
    if (!f) return res.status(404).json({ error: 'Fauteuil introuvable' });
    if (!process.env.VOSFACTURES_API_TOKEN) return res.json({ factures: [], configured: false });

    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params:  { api_token: process.env.VOSFACTURES_API_TOKEN }
    });

    const SERIE_RE = new RegExp(
      '\\b(' + (f.serie || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')\\b', 'i'
    );

    const factures = [];

    // Stratégie 1 : si on a un numéro de facture direct, le récupérer
    if (f.num_facture) {
      try {
        const { data } = await vfApi.get('/invoices.json', {
          params: { number: f.num_facture, per_page: 5 }
        });
        if (Array.isArray(data)) {
          data.forEach(inv => {
            if (!factures.find(x => x.id === inv.id)) {
              factures.push({
                id: inv.id,
                numero: inv.number,
                date: inv.issue_date || inv.sell_date,
                client_nom: inv.buyer_name,
                montant_ttc: inv.price_gross,
                statut: inv.payment_status,
                url: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr/invoices/${inv.id}`,
                source: 'numero_direct'
              });
            }
          });
        }
      } catch(e) { console.warn('Facture par numéro :', e.message); }
    }

    // Stratégie 2 : recherche par numéro de série dans les descriptions
    if (f.serie && factures.length === 0) {
      try {
        // Chercher dans les descriptions de lignes (search_in=positions)
        const { data } = await vfApi.get('/invoices.json', {
          params: { search: f.serie, search_in: 'positions', per_page: 50 }
        });
        if (Array.isArray(data)) {
          for (const inv of data) {
            // Vérifier que la série est vraiment dans ce document (pas juste un faux positif)
            let confirmed = false;
            try {
              const { data: detail } = await vfApi.get(`/invoices/${inv.id}.json`);
              const positions = detail.positions || detail.invoice_items || [];
              const texte = [
                detail.description || '',
                ...positions.map(p => `${p.name || ''} ${p.description || ''}`)
              ].join(' ');
              confirmed = SERIE_RE.test(texte);
            } catch(e) { confirmed = true; } // En cas d'erreur, inclure quand même

            if (confirmed && !factures.find(x => x.id === inv.id)) {
              factures.push({
                id: inv.id,
                numero: inv.number,
                date: inv.issue_date || inv.sell_date,
                client_nom: inv.buyer_name,
                montant_ttc: inv.price_gross,
                statut: inv.payment_status,
                url: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr/invoices/${inv.id}`,
                source: 'recherche_serie'
              });
            }
          }
        }
      } catch(e) { console.warn('Recherche série dans factures :', e.message); }
    }

    // Trier par date décroissante
    factures.sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    res.json({ factures, serie: f.serie, num_facture: f.num_facture, configured: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/vosfactures/sync', adminOnly, async (req, res) => {
  const token = process.env.VOSFACTURES_API_TOKEN, account = process.env.VOSFACTURES_ACCOUNT;
  if (!token || !account) return res.status(503).json({ error: 'VosFactures non configuré' });
  try {
    const { syncClients, syncProducts, syncInvoices, syncCommandesVF } = require('../scripts/sync-vosfactures');
    const results = {};
    try { results.clients  = await syncClients();  } catch(e) { results.clients  = `Erreur: ${e.message}`; }
    try { results.products = await syncProducts(); } catch(e) { results.products = `Erreur: ${e.message}`; }
    try { results.invoices = await syncInvoices(); } catch(e) { results.invoices = `Erreur: ${e.message}`; }
    try { results.commandes = await syncCommandesVF(); } catch(e) { results.commandes = `Erreur: ${e.message}`; }
    res.json({ ok: true, results, synced_at: new Date().toISOString() });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Sync rapide des seuls bons de commande (depuis l'écran Suivi commandes)
router.post('/vosfactures/sync-commandes', async (req, res) => {
  const token = process.env.VOSFACTURES_API_TOKEN, account = process.env.VOSFACTURES_ACCOUNT;
  if (!token || !account) return res.status(503).json({ error: 'VosFactures non configuré' });
  try {
    const { syncCommandesVF } = require('../scripts/sync-vosfactures');
    const message = await syncCommandesVF(req.query.historique === '1');
    res.json({ ok: true, message, synced_at: new Date().toISOString() });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.get('/vosfactures/logs', async (req, res) => {
  try { res.json(await db.all('SELECT * FROM sync_log ORDER BY created_at DESC LIMIT 50')); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.get('/vosfactures/status', async (req, res) => {
  try {
    const configured = !!(process.env.VOSFACTURES_API_TOKEN && process.env.VOSFACTURES_ACCOUNT);
    const lastSync = await db.get("SELECT * FROM sync_log WHERE status='ok' ORDER BY created_at DESC LIMIT 1");
    res.json({ configured, account: process.env.VOSFACTURES_ACCOUNT||null, last_sync: lastSync||null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── DOUBLONS VOSFACTURES ────────────────────────────────────────────

function _normaliserNomVF(nom) {
  return (nom || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}
function _adresseCompleteVF(cl) { return !!(cl.street && cl.post_code && cl.city); }
function _scoreCompletudeVF(cl) {
  let s = 0;
  if (cl.street) s++; if (cl.post_code) s++; if (cl.city) s++;
  if (cl.email) s++; if (cl.phone) s++; if (cl.tax_no) s++;
  return s;
}
async function _fetchTousContactsVF() {
  const axios = require('axios');
  const vfApi = axios.create({
    baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
    headers: { 'Accept': 'application/json' },
    params: { api_token: process.env.VOSFACTURES_API_TOKEN }
  });
  let page = 1, tous = [];
  while (true) {
    const { data } = await vfApi.get('/clients.json', { params: { per_page: 100, page } });
    if (!Array.isArray(data) || data.length === 0) break;
    tous = tous.concat(data);
    if (data.length < 100) break;
    page++;
  }
  return tous;
}

// Détecte les groupes de contacts en doublon (même nom) + adresses incomplètes
router.get('/doublons-vf/detecter', requireAuth, async (req, res) => {
  if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT) {
    return res.status(503).json({ error: 'VosFactures non configuré' });
  }
  try {
    const contacts = await _fetchTousContactsVF();

    const groupes = {};
    for (const c of contacts) {
      const cle = _normaliserNomVF(c.name);
      if (!cle) continue;
      (groupes[cle] = groupes[cle] || []).push(c);
    }

    const doublons = Object.values(groupes)
      .filter(g => g.length > 1)
      .map(g => {
        const trie = [...g].sort((a, b) => _scoreCompletudeVF(b) - _scoreCompletudeVF(a));
        return {
          nom: trie[0].name,
          principal_suggere: trie[0].id,
          contacts: trie.map(c => ({
            id: c.id, name: c.name, street: c.street, post_code: c.post_code,
            city: c.city, email: c.email, phone: c.phone, tax_no: c.tax_no,
            complet: _adresseCompleteVF(c)
          }))
        };
      })
      .sort((a, b) => b.contacts.length - a.contacts.length);

    const adressesIncompletes = contacts
      .filter(c => !_adresseCompleteVF(c))
      .map(c => ({
        id: c.id, name: c.name,
        street: c.street || '', post_code: c.post_code || '', city: c.city || '',
        email: c.email || '', phone: c.phone || ''
      }));

    res.json({
      total_contacts: contacts.length,
      nb_groupes_doublons: doublons.length,
      doublons,
      nb_adresses_incompletes: adressesIncompletes.length,
      adresses_incompletes: adressesIncompletes
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Fusionne un groupe de doublons dans VosFactures + réattribue les commandes locales
router.post('/doublons-vf/fusionner', adminOnly, async (req, res) => {
  const { principal_id, merge_ids } = req.body;
  if (!principal_id || !Array.isArray(merge_ids) || merge_ids.length === 0) {
    return res.status(400).json({ error: 'principal_id et merge_ids (tableau) requis' });
  }
  try {
    const axios = require('axios');
    const { data: vfData } = await axios.post(
      `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr/clients/${principal_id}/merge.json`,
      { api_token: process.env.VOSFACTURES_API_TOKEN, merge_ids }
    );

    // Réattribution locale : les fiches "clients" locales sont liées à VosFactures
    // via la colonne vf_id ; les commandes pointent vers clients.id (pas vf_id).
    let reattribution = { commandes_reattribuees: 0 };
    try {
      const principalLocal = await db.get('SELECT id FROM clients WHERE vf_id=$1', [principal_id]);
      const dupLocaux = await db.all('SELECT id FROM clients WHERE vf_id = ANY($1::int[])', [merge_ids]);
      if (principalLocal && dupLocaux.length) {
        const idsLocaux = dupLocaux.map(r => r.id);
        const r = await db.run(
          'UPDATE commandes SET client_id=$1 WHERE client_id = ANY($2::int[])',
          [principalLocal.id, idsLocaux]
        );
        reattribution.commandes_reattribuees = r?.rowCount || 0;
      }
      reattribution.note = 'Pense à relancer une Sync VosFactures pour nettoyer les fiches locales en double.';
    } catch (dbErr) {
      console.warn('Réattribution locale doublons VF ignorée :', dbErr.message);
      reattribution.erreur = dbErr.message;
    }

    res.json({ ok: true, principal_id, fusionnes: merge_ids, vosfactures: vfData, reattribution });
  } catch (e) {
    res.status(500).json({ error: e.response?.data || e.message });
  }
});

// Complète/corrige l'adresse d'un contact VosFactures
router.put('/doublons-vf/adresse/:id', adminOnly, async (req, res) => {
  const { street, post_code, city, country } = req.body;
  try {
    const axios = require('axios');
    const { data } = await axios.put(
      `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr/clients/${req.params.id}.json`,
      { api_token: process.env.VOSFACTURES_API_TOKEN, client: { street, post_code, city, country: country || 'FR' } }
    );
    res.json({ ok: true, client: data });
  } catch (e) {
    res.status(500).json({ error: e.response?.data || e.message });
  }
});

// ── COMPLÉTER LES ADRESSES DES DISTRIBUTEURS ──────────────────────
// Enregistre en masse les adresses complétées (tableau [{id, adresse, cp, ville}])
// Réutilise la logique de mise à jour + resync carte de chaque client.
router.post('/clients/adresses-completer', adminOnly, async (req, res) => {
  const lignes = Array.isArray(req.body.lignes) ? req.body.lignes : [];
  let maj = 0;
  const echecs = [];
  for (const l of lignes) {
    if (!l || !l.id) continue;
    try {
      // On ne touche qu'aux champs d'adresse fournis ; les autres restent inchangés
      const cl = await db.get('SELECT * FROM clients WHERE id=$1', [l.id]);
      if (!cl) { echecs.push({ id: l.id, raison: 'introuvable' }); continue; }
      const nouvAdresse = (l.adresse !== undefined && l.adresse !== null && String(l.adresse).trim() !== '') ? String(l.adresse).trim() : cl.adresse;
      const nouvCp      = (l.cp      !== undefined && String(l.cp).trim()      !== '') ? String(l.cp).trim()      : cl.cp;
      const nouvVille   = (l.ville   !== undefined && String(l.ville).trim()   !== '') ? String(l.ville).trim()   : cl.ville;
      // Si l'adresse change, on invalide les coordonnées (comme le PUT normal)
      const adresseChange = (nouvAdresse !== cl.adresse) || (nouvCp !== cl.cp) || (nouvVille !== cl.ville);
      await db.run(
        'UPDATE clients SET adresse=$1, cp=$2, ville=$3, updated_at=NOW() WHERE id=$4',
        [nouvAdresse || null, nouvCp || null, nouvVille || null, l.id]
      );
      if (adresseChange) {
        await db.run('UPDATE clients SET lat=NULL, lng=NULL WHERE id=$1', [l.id]);
        // Resync du point carte si ce client y figure (regéocodage avec la nouvelle adresse)
        if (cl.sur_carte) { try { await syncClientCarte(l.id); } catch (_) {} }
      }
      maj++;
    } catch (e) { echecs.push({ id: l.id, raison: e.message }); }
  }
  res.json({ ok: true, maj, echecs });
});





// Rattache à la fiche cible TOUT ce qui référence la fiche source (avant sa suppression),
// pour ne rien perdre : bons de prêt, contrat-cadre, devis, demandes, etc.
// Le contrat-cadre est unique par distributeur : on garde le plus avancé (signé > envoyé > brouillon).
async function _reattacherClient(pg, cibleId, sourceId) {
  const bilan = {};
  const rang = st => ({ signe: 3, envoye: 2, brouillon: 1 }[st] || 0);
  try {
    await pg.query('SAVEPOINT cc_fusion');
    const cs = (await pg.query('SELECT id, statut FROM contrats_cadre WHERE client_id=$1', [sourceId])).rows[0];
    if (cs) {
      const ct = (await pg.query('SELECT id, statut FROM contrats_cadre WHERE client_id=$1', [cibleId])).rows[0];
      if (ct && rang(cs.statut) > rang(ct.statut)) await pg.query('DELETE FROM contrats_cadre WHERE id=$1', [ct.id]);
      if (!ct || rang(cs.statut) > rang(ct.statut)) {
        await pg.query('UPDATE contrats_cadre SET client_id=$1, updated_at=NOW() WHERE id=$2', [cibleId, cs.id]);
        bilan.contrat_cadre = 'transféré';
      } else bilan.contrat_cadre = 'conservé celui de la fiche cible';
    }
    await pg.query('RELEASE SAVEPOINT cc_fusion');
  } catch (e) { await pg.query('ROLLBACK TO SAVEPOINT cc_fusion'); bilan.contrat_cadre_erreur = e.message; }
  // Toutes les clés étrangères vers clients(id)
  const fks = (await pg.query(`SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
     WHERE c.contype = 'f' AND c.confrelid = 'clients'::regclass`)).rows;
  const cols = fks.map(f => [f.tbl, f.col]).concat([['prets', 'livraison_client_id'], ['clients', 'entite_facturation_id']]);
  const vus = new Set();
  for (const [tbl, col] of cols) {
    const k = tbl + '.' + col; if (vus.has(k) || tbl === 'contrats_cadre') continue; vus.add(k);
    if (!/^[\w."]+$/.test(tbl) || !/^\w+$/.test(col)) continue;
    try {
      await pg.query('SAVEPOINT fk_fusion');
      const r = await pg.query(`UPDATE ${tbl} SET ${col}=$1 WHERE ${col}=$2`, [cibleId, sourceId]);
      await pg.query('RELEASE SAVEPOINT fk_fusion');
      if (r.rowCount) bilan[k] = r.rowCount;
    } catch (e) { await pg.query('ROLLBACK TO SAVEPOINT fk_fusion'); bilan[k + '_erreur'] = e.message; }
  }
  return bilan;
}

// ── FUSION DE CLIENTS ─────────────────────────────────────────────
// Fusionner client_source dans client_cible (rattacher fauteuils + interventions)
router.post('/clients/:id/fusionner', async (req, res) => {
  const { client_source_id, vf_ignore_source } = req.body;
  const clientCibleId  = parseInt(req.params.id);
  const clientSourceId = parseInt(client_source_id);
  if (!clientSourceId || clientSourceId === clientCibleId)
    return res.status(400).json({ error: 'IDs invalides' });

  const pgClient = await db.pool.connect();
  try {
    await pgClient.query('BEGIN');

    // Rattacher tous les fauteuils du client source vers le client cible
    const { rowCount: fauteuils } = await pgClient.query(
      'UPDATE fauteuils SET client_id=$1, updated_at=NOW() WHERE client_id=$2',
      [clientCibleId, clientSourceId]
    );

    // Rattacher toutes les interventions du client source vers le client cible
    const { rowCount: interventions } = await pgClient.query(
      'UPDATE interventions SET client_id=$1, updated_at=NOW() WHERE client_id=$2',
      [clientCibleId, clientSourceId]
    );

    // Rattacher toutes les commandes du client source vers le client cible
    const { rowCount: commandes } = await pgClient.query(
      'UPDATE commandes SET client_id=$1, updated_at=NOW() WHERE client_id=$2',
      [clientCibleId, clientSourceId]
    );

    // Rattacher le(s) point(s) de la carte distributeurs, s'il y en a
    const { rowCount: pointsCarte } = await pgClient.query(
      'UPDATE distributeurs_carte SET client_id=$1, updated_at=NOW() WHERE client_id=$2',
      [clientCibleId, clientSourceId]
    );

    // Si d'autres fiches pointaient le doublon comme "entité de facturation", les rebrancher sur la cible
    await pgClient.query(
      'UPDATE clients SET entite_facturation_id=$1 WHERE entite_facturation_id=$2',
      [clientCibleId, clientSourceId]
    );

    // Marquer le client source comme ignoré par la sync VF (si demandé)
    if (vf_ignore_source) {
      await pgClient.query(
        'UPDATE clients SET vf_ignore=TRUE, updated_at=NOW() WHERE id=$1',
        [clientSourceId]
      );
    }

    // Contrat-cadre, bons de prêt, devis… : tout ce qui pointe encore vers le doublon est rattaché à la cible
    const rattaches = await _reattacherClient(pgClient, clientCibleId, clientSourceId);

    // Supprimer le client source (maintenant vide)
    await pgClient.query('DELETE FROM clients WHERE id=$1', [clientSourceId]);

    await pgClient.query('COMMIT');
    res.json({ ok: true, fauteuils_transferes: fauteuils, interventions_transferees: interventions,
      commandes_transferees: commandes, points_carte_transferes: pointsCarte, autres_rattachements: rattaches });
  } catch(e) {
    await pgClient.query('ROLLBACK');
    res.status(500).json({ error: e.message });
  } finally { pgClient.release(); }
});

// Marquer un client comme ignoré par la sync VF (sans le supprimer)
router.post('/clients/:id/vf-ignore', async (req, res) => {
  try {
    const { ignore } = req.body;
    await db.run(
      'UPDATE clients SET vf_ignore=$1, updated_at=NOW() WHERE id=$2',
      [!!ignore, req.params.id]
    );
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── RECHERCHE RAPIDE (dashboard) ──────────────────────────────────
router.get('/recherche', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q || q.length < 2) return res.json({ fauteuils: [], clients: [], commandes: [] });

    // Vérifier d'abord si la saisie correspond exactement à un numéro de série
    const exactSerie = await db.get(`
      SELECT DISTINCT f.*, c.nom AS client_nom, c.id AS client_id,
        (SELECT COUNT(*)::int FROM interventions i WHERE i.fauteuil_id=f.id) AS nb_interventions,
        (SELECT cmd.id FROM commandes cmd WHERE cmd.num_serie=f.serie LIMIT 1) AS commande_id
      FROM fauteuils f JOIN clients c ON c.id=f.client_id
      WHERE LOWER(f.serie) = LOWER($1)
         OR regexp_replace(UPPER(f.serie),'[^A-Z0-9]','','g') = regexp_replace(UPPER($1),'[^A-Z0-9]','','g')
      LIMIT 1
    `, [q]);

    const fauteuils = exactSerie
      ? [exactSerie]  // Correspondance exacte : on n'affiche que celle-là
      : await db.all(`
          SELECT DISTINCT f.*, c.nom AS client_nom, c.id AS client_id,
            (SELECT COUNT(*)::int FROM interventions i WHERE i.fauteuil_id=f.id) AS nb_interventions,
            (SELECT cmd.id FROM commandes cmd WHERE cmd.num_serie=f.serie LIMIT 1) AS commande_id
          FROM fauteuils f JOIN clients c ON c.id=f.client_id
          LEFT JOIN interventions iv ON iv.fauteuil_id=f.id
          WHERE f.modele ILIKE $1 OR c.nom ILIKE $1 OR iv.num_sav ILIKE $1
             OR f.serie ILIKE $1
             OR ($2 <> '' AND regexp_replace(UPPER(f.serie),'[^A-Z0-9]','','g') LIKE '%' || $2 || '%')
          ORDER BY f.updated_at DESC LIMIT 50
        `, [`%${q}%`, q.toUpperCase().replace(/[^A-Z0-9]/g, '').length >= 5 ? q.toUpperCase().replace(/[^A-Z0-9]/g, '') : '']);

    const clients = await db.all(`
      SELECT c.*, COUNT(f.id)::int AS nb_fauteuils
      FROM clients c LEFT JOIN fauteuils f ON f.client_id=c.id
      WHERE c.nom ILIKE $1
      GROUP BY c.id ORDER BY c.nom LIMIT 10
    `, [`%${q}%`]);

    const commandes = await db.all(`
      SELECT cmd.id, cmd.bdc, cmd.num_facture, cmd.num_serie, cmd.modele,
             cmd.distributeur_nom, cmd.date_commande, cmd.statut, cmd.modele_demo,
             cmd.num_suivi, cmd.date_livraison, cmd.reliquat
      FROM commandes cmd
      WHERE cmd.bdc ILIKE $1 OR cmd.num_facture ILIKE $1
         OR cmd.num_serie ILIKE $1 OR cmd.distributeur_nom ILIKE $1
         OR cmd.num_bordereau ILIKE $1
      ORDER BY cmd.date_commande DESC LIMIT 50
    `, [`%${q}%`]);

    const u = res.locals.user;
    res.json({ fauteuils: permModule(u, 'clients') !== 'none' || permModule(u, 'interventions') !== 'none' ? fauteuils : [],
      clients: permModule(u, 'clients') !== 'none' ? clients : [], commandes: permModule(u, 'commandes') !== 'none' ? commandes : [] });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Import historique commandes depuis fichier Excel comptabilité (sans shell Render) ──
router.post('/import/commandes-excel', adminOnly, uploadExcel.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Fichier requis' });
  try {
    const XLSX   = require('xlsx');
    const crypto = require('crypto');

    function normDate(raw) {
      if (!raw) return null;
      if (raw instanceof Date) { if (isNaN(raw.getTime())) return null; return raw.toISOString().substring(0,10); }
      const s = String(raw).trim(); if (!s||s==='-') return null;
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.substring(0,10);
      const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (m) return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;
      const d = new Date(s);
      if (!isNaN(d.getTime()) && d.getFullYear()>2009 && d.getFullYear()<2030) return d.toISOString().substring(0,10);
      return null;
    }
    const clean = v => { if (v==null) return null; const s=String(v).replace(/\xa0/g,' ').replace(/_x000D_/g,' ').trim(); return (!s||s==='-')?null:s; };
    const nomClean = raw => raw?String(raw).replace(/\s*\(essai\)|\s*\(P\)|\s*\(demo\)/gi,'').replace(/\xa0/g,' ').trim():null;
    function getColMap(header) {
      const h = header.map(v=>v?String(v).toLowerCase().trim():'');
      const find = (...keys) => { for (const k of keys) { const i=h.findIndex(v=>v.includes(k)); if (i>=0) return i; } return -1; };
      return { groupe:find('groupe'), distrib:find('distributeur'), email:find('email','mail'), tel:find('téléphone','telephone'),
        modele:find('modèle','modele'), accessoire:find('accessoire'), bdc:find('bdc'), date:find('date'),
        order:find('order'), client:find('client'), suivi:find('n° suivi','suivi'), livraison:find('livraison'),
        serie:find('n° de série','série','serie'), facture:find('facture'), invoicese:find('invoice se'), info:find('information') };
    }
    const importKey = (annee,bdc,distrib,serie,date) =>
      crypto.createHash('md5').update(`${annee}|${bdc||''}|${distrib||''}|${serie||''}|${date||''}`).digest('hex');

    const wb = XLSX.read(req.file.buffer, { type:'buffer', cellDates:true });
    const YEAR_SHEETS = wb.SheetNames.filter(s=>/^\d{4}$/.test(s)).sort();
    if (!YEAR_SHEETS.length) return res.status(400).json({ error: 'Aucun onglet année (2019, 2020, ...) trouvé dans le fichier.' });

    const stats = { lignes:0, inserees:0, maj:0, ignorees:0, clients_crees:0, erreurs:0, par_annee:{}, premiere_erreur:null };

    // Pré-charger les clients existants
    const existingClients = await db.all('SELECT id, LOWER(TRIM(nom)) AS nom_norm FROM clients');
    const clientCache = new Map();
    for (const r of existingClients) clientCache.set(r.nom_norm, r.id);

    for (const year of YEAR_SHEETS) {
      const ws = wb.Sheets[year];
      const rows = XLSX.utils.sheet_to_json(ws, { header:1, defval:null, raw:false, dateNF:'yyyy-mm-dd' });
      if (!rows.length) continue;
      const colMap = getColMap(rows[0]);
      let yearCount = 0;

      for (let i=1; i<rows.length; i++) {
        const row = rows[i]; if (!row||!row.some(v=>v)) continue;
        stats.lignes++;
        const get = idx => idx>=0?clean(row[idx]):null;
        const distribRaw = get(colMap.distrib);
        if (!distribRaw) { stats.ignorees++; continue; }
        const distribNom = nomClean(distribRaw);
        if (!distribNom) { stats.ignorees++; continue; }
        const nomNorm    = distribNom.toLowerCase();
        const groupe=get(colMap.groupe), modele=get(colMap.modele), accessoire=get(colMap.accessoire);
        const bdc=get(colMap.bdc), dateCmd=normDate(get(colMap.date)), vfOrderId=get(colMap.order);
        const clientFinal=get(colMap.client), numSuivi=get(colMap.suivi), dateLivr=normDate(get(colMap.livraison));
        const numSerie=get(colMap.serie), numFacture=get(colMap.facture), invoiceSe=get(colMap.invoicese), info=get(colMap.info);

        // Retrouver ou créer le client
        let clientId = clientCache.get(nomNorm);
        if (!clientId) {
          try {
            const r = await db.run(
              `INSERT INTO clients (nom,email,tel,type,token_portail) VALUES ($1,$2,$3,'Distributeur',md5(random()::text)) RETURNING id`,
              [distribNom, get(colMap.email), get(colMap.tel)]
            );
            clientId = r.id; clientCache.set(nomNorm, clientId); stats.clients_crees++;
          } catch(e) {
            // Si conflict sur nom, récupérer l'existant
            try { const ex = await db.get('SELECT id FROM clients WHERE LOWER(TRIM(nom))=$1',[nomNorm]); if (ex) { clientId=ex.id; clientCache.set(nomNorm,clientId); } } catch(_){}
            if (!clientId) { stats.erreurs++; if (!stats.premiere_erreur) stats.premiere_erreur=`Client "${distribNom}": ${e.message}`; continue; }
          }
        }

        // Chercher le fauteuil lié par série
        let fauteuilId = null;
        if (numSerie) {
          try { const f = await db.get('SELECT id FROM fauteuils WHERE serie=$1',[numSerie]); if (f) fauteuilId=f.id; } catch(_){}
        }

        const key = importKey(year,bdc,distribNom,numSerie,dateCmd);
        try {
          const r = await db.run(
            `INSERT INTO commandes (client_id,fauteuil_id,annee_onglet,groupe,distributeur_nom,modele,accessoire,
              bdc,date_commande,vf_order_id,client_final,num_suivi,date_livraison,num_serie,num_facture,invoice_se,informations,import_key)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
             ON CONFLICT (import_key) DO UPDATE SET
               num_suivi=EXCLUDED.num_suivi, date_livraison=EXCLUDED.date_livraison,
               num_facture=EXCLUDED.num_facture, informations=EXCLUDED.informations,
               fauteuil_id=COALESCE(commandes.fauteuil_id,EXCLUDED.fauteuil_id), updated_at=NOW()
             RETURNING id, (xmax=0) AS inserted`,
            [clientId,fauteuilId,parseInt(year),groupe,distribNom,modele,accessoire,
             bdc,dateCmd,vfOrderId,clientFinal,numSuivi,dateLivr,numSerie,numFacture,invoiceSe,info,key]
          );
          if (r && r.inserted) { stats.inserees++; yearCount++; } else { stats.maj++; }
        } catch(e) {
          stats.erreurs++;
          if (!stats.premiere_erreur) stats.premiere_erreur = `Ligne ${i+1} (${distribNom} / ${year}): ${e.message}`;
        }
      }
      stats.par_annee[year] = yearCount;
    }
    res.json({ ok:true, annees:YEAR_SHEETS, stats });
  } catch(e) {
    res.status(500).json({ error: e.message, stack: e.stack?.split('\n').slice(0,3).join(' | ') });
  }
});

// ── IMPORT EXCEL (upload depuis l'interface) ───────────────────────
router.post('/import/excel', uploadExcel.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Fichier requis' });
  try {
    const XLSX = require('xlsx');
    // Lire depuis le buffer mémoire (memoryStorage)
    const wb = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: true });
    const YEAR_SHEETS = wb.SheetNames.filter(s => /^\d{4}$/.test(s)).sort();

    let stats = { clients: 0, fauteuils: 0, doublons: 0, ignores: 0, erreurs: 0 };
    const SERIE_RE = /\b(EL\d{6,}|A\d{2}L?\d{10,}|DE\d{2,}L?\d{10,}|T\d{10,}|A\d{12,}|\d{9,12}[A-Z]?)\b/gi;

    function normaliserModele(raw) {
      if (!raw) return null;
      const s = String(raw).replace(/\xa0/g,'').trim();
      if (!s || s==='-') return null;
      const MAP = {'L+':'Eloflex L+','L':'Eloflex L','F':'Eloflex F','D2':'Eloflex D2','X':'Eloflex X','P':'Eloflex P','H':'Eloflex H','C':'Eloflex C','C3':'Eloflex C3','K':'Eloflex K','R':'Eloflex R','S1':'Eloflex S1','M+':'Eloflex M+','W':'Eloflex W'};
      for (const [k,v] of Object.entries(MAP)) { if (s.toUpperCase().startsWith(k.toUpperCase())) return v; }
      return `Eloflex ${s.split(/[\s\-\/\(]/)[0]}`.substring(0,40);
    }

    function extraireSeries(raw) {
      if (!raw || String(raw).trim()==='-') return [];
      const s = String(raw).replace(/_x000D_/g,' ').replace(/\r?\n/g,' ').trim();
      if (!s||s==='-') return [];
      const found=[]; let m; const re = new RegExp(SERIE_RE.source, 'gi');
      while((m=re.exec(s))!==null){const sr=m[1].trim().replace(/[_\s]+$/,'');if(sr.length>=6&&!found.includes(sr))found.push(sr);}
      if(!found.length&&s.length>=6&&s!=='-'&&!/^\d{4,5}$/.test(s)){
        s.split(/\s+[-–]\s+|\s{2,}|,/).map(p=>p.trim()).filter(p=>p.length>=6&&p!=='-').forEach(p=>{if(!found.includes(p))found.push(p.substring(0,30));});
      }
      return found;
    }

    function getColMap(header) {
      const h = header.map(v=>v?String(v).toLowerCase().trim():'');
      const find=(...keys)=>{for(const k of keys){const i=h.findIndex(v=>v.includes(k));if(i>=0)return i;}return -1;};
      return {
        distrib:  find('distributeur'),
        email:    find('email','mail'),
        tel:      find('téléphone','telephone'),
        modele:   find('modèle','modele'),
        date_bdc: find('date'),         // Date du bon de commande
        livraison:find('livraison'),    // Date de livraison
        serie:    find('série','serie'),
        facture:  find('facture')
      };
    }

    // Convertir une date Excel (objet Date ou string ISO) en YYYY-MM-DD
    // Rejeter les dates antérieures à 2010 (numéros de BDC interprétés comme dates)
    function toISODate(val) {
      if (!val) return null;
      if (val instanceof Date) {
        const iso = val.toISOString().substring(0, 10);
        const year = parseInt(iso.substring(0, 4));
        // Rejeter les dates aberrantes (< 2010 ou > aujourd'hui + 2 ans)
        if (year < 2010 || year > new Date().getFullYear() + 2) return null;
        return iso;
      }
      const s = String(val).trim();
      // Format ISO déjà correct
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        const year = parseInt(s.substring(0, 4));
        if (year < 2010 || year > new Date().getFullYear() + 2) return null;
        return s.substring(0, 10);
      }
      // Format DD-Mon ou DD-Mon-YY → ignorer (pas d'année fiable)
      return null;
    }

    const pgClient = await db.pool.connect();
    try {
      for (const year of YEAR_SHEETS) {
        const ws = wb.Sheets[year];
        const rows = XLSX.utils.sheet_to_json(ws, {header:1, defval:null, raw:true});
        if(!rows.length) continue;
        const colMap = getColMap(rows[0]);

        for (let i=1;i<rows.length;i++) {
          const row=rows[i];
          if(!row||!row.some(v=>v)) continue;
          const get=(idx)=>{
            if(idx<0||row[idx]===null||row[idx]===undefined) return null;
            if(row[idx] instanceof Date) return row[idx].toISOString().substring(0,10);
            return String(row[idx]).replace(/\xa0/g,'').trim()||null;
          };
          const distribNom=get(colMap.distrib); const serieRaw=get(colMap.serie);
          const modeleRaw=get(colMap.modele);
          const factureNum=get(colMap.facture); const email=get(colMap.email); const tel=get(colMap.tel);
          if(!distribNom||distribNom==='-'){stats.ignores++;continue;}
          const series=extraireSeries(serieRaw);
          if(!series.length){stats.ignores++;continue;}
          const modele=normaliserModele(modeleRaw);

          // Client
          let clientId;
          try {
            const nomClean=distribNom.replace(/\s*\(essai\)|\s*\(P\)|\s*\(demo\)/gi,'').trim();
            const ex=await pgClient.query('SELECT id FROM clients WHERE LOWER(TRIM(nom))=LOWER($1)',[nomClean]);
            if(ex.rows.length){
              clientId=ex.rows[0].id;
              if(email||tel) await pgClient.query('UPDATE clients SET email=COALESCE(NULLIF(email,\'\'),$1),tel=COALESCE(NULLIF(tel,\'\'),$2),updated_at=NOW() WHERE id=$3',[email,tel,clientId]);
            } else {
              const r=await pgClient.query('INSERT INTO clients (nom,email,tel,type,token_portail) VALUES ($1,$2,$3,$4,md5(random()::text)) RETURNING id',[nomClean,email||null,tel||null,'Distributeur']);
              clientId=r.rows[0].id; stats.clients++;
            }
          } catch(e){
            if(stats.erreurs < 3) console.error('[IMPORT EXCEL] Erreur client:', e.message);
            stats.erreurs++;continue;
          }

          // Fauteuils
          for(const serie of series){
            try {
              const sc=serie.replace(/[_\s]+$/,'').replace(/_x000D_.*$/,'').trim();
              if(sc.length<4) continue;
              // Date d'achat = date BDC (date de commande) en priorité, sinon livraison
              const dateBdc      = get(colMap.date_bdc);
              const dateLivraison= get(colMap.livraison);
              const dateSource   = dateBdc || dateLivraison;
              let dateAchat = toISODate(dateSource);
              // Si pas de date valide, construire une date approximative depuis l'année de l'onglet
              let annee = parseInt(year);
              if (dateAchat) {
                annee = parseInt(dateAchat.substring(0, 4));
              }
              const ex=await pgClient.query('SELECT id FROM fauteuils WHERE serie=$1',[sc]);
              if(ex.rows.length){
                await pgClient.query('UPDATE fauteuils SET client_id=COALESCE(client_id,$1),modele=COALESCE(NULLIF(modele,\'\'),$2),annee=COALESCE(annee,$3),date_achat=COALESCE(date_achat,$4),num_facture=COALESCE(NULLIF(num_facture,\'\'),$5),updated_at=NOW() WHERE serie=$6',[clientId,modele,annee,dateAchat,factureNum,sc]);
                stats.doublons++;
              } else {
                await pgClient.query('INSERT INTO fauteuils (client_id,modele,serie,annee,date_achat,num_facture,duree_garantie_mois) VALUES ($1,$2,$3,$4,$5,$6,24)',[clientId,modele||'Eloflex',sc,annee,dateAchat,factureNum]);
                stats.fauteuils++;
              }
            } catch(e){
              if(!e.message.includes('unique')){
                if(stats.erreurs < 5) console.error('[IMPORT EXCEL] Erreur fauteuil:', e.message);
                stats.erreurs++;
              } else { stats.doublons++; }
            }
          }
        }
      }
    } finally { pgClient.release(); }

    console.log('[IMPORT EXCEL] Résultat:', JSON.stringify(stats));
    res.json({ ok:true, stats, sheets: YEAR_SHEETS });
  } catch(e) { res.status(500).json({ error: e.message }); }
});



// ── RETOURS PIÈCES VERS SUÈDE ─────────────────────────────────────
router.get('/retours-suede', async (req, res) => {
  try {
    const list = await db.all('SELECT * FROM retours_suede ORDER BY created_at DESC');
    res.json(list);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/retours-suede', async (req, res) => {
  try {
    const { num_retour, date_envoi, description, statut, montant, notes, interventions_ids } = req.body;
    const r = await db.run(
      `INSERT INTO retours_suede (num_retour,date_envoi,description,statut,montant,notes,interventions_ids)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [num_retour||null, date_envoi||null, description||null, statut||'En attente',
       parseFloat(montant)||0, notes||null, interventions_ids||null]
    );
    res.status(201).json(r);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/retours-suede/:id', async (req, res) => {
  try {
    const { num_retour, date_envoi, description, statut, montant, notes, interventions_ids } = req.body;
    const r = await db.run(
      `UPDATE retours_suede SET num_retour=$1,date_envoi=$2,description=$3,statut=$4,
       montant=$5,notes=$6,interventions_ids=$7,updated_at=NOW() WHERE id=$8 RETURNING *`,
      [num_retour||null, date_envoi||null, description||null, statut||'En attente',
       parseFloat(montant)||0, notes||null, interventions_ids||null, req.params.id]
    );
    res.json(r);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.delete('/retours-suede/:id', async (req, res) => {
  try {
    await db.run('DELETE FROM retours_suede WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── TRANSFERTS FAUTEUILS (modèles d'exposition) ───────────────────
router.get('/transferts', async (req, res) => {
  try {
    await require('./pret-retour').assurer(db);
    const list = await db.all(`
      SELECT tr.*, f.modele, f.serie,
        cd.nom AS client_depart_nom, ca.nom AS client_arrivee_nom,
        (SELECT COUNT(*)::int FROM transferts_documents d WHERE d.transfert_id=tr.id) AS nb_documents,
        pr.statut AS pret_statut, pr.date_retour_prevue AS pret_date_retour_prevue
      FROM transferts_fauteuils tr
      LEFT JOIN fauteuils f ON f.id=tr.fauteuil_id
      LEFT JOIN clients cd ON cd.id=tr.client_depart_id
      LEFT JOIN clients ca ON ca.id=tr.client_arrivee_id
      LEFT JOIN prets pr ON pr.id=tr.pret_id
      ORDER BY tr.created_at DESC
    `);
    res.json(list);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.get('/transferts/:id', async (req, res) => {
  try {
    const t = await db.get(`
      SELECT tr.*, f.modele, f.serie,
        cd.nom AS client_depart_nom, ca.nom AS client_arrivee_nom
      FROM transferts_fauteuils tr
      LEFT JOIN fauteuils f ON f.id=tr.fauteuil_id
      LEFT JOIN clients cd ON cd.id=tr.client_depart_id
      LEFT JOIN clients ca ON ca.id=tr.client_arrivee_id
      WHERE tr.id=$1
    `, [req.params.id]);
    if (!t) return res.status(404).json({ error: 'Transfert introuvable' });
    try {
      const pr = require('./pret-retour');
      const rd = await pr.retourDemo(db, t.id, t.pret_id);
      t.retour_demo_id = rd ? rd.id : null;
      if (t.pret_id) { const p = await db.get('SELECT statut FROM prets WHERE id=$1', [t.pret_id]); t.pret_statut = p ? p.statut : null; }
    } catch (_) {}
    res.json(t);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/transferts', async (req, res) => {
  try {
    const { fauteuil_id, client_depart_id, client_arrivee_id, date_depart, date_arrivee,
      transporteur, num_suivi, statut, notes } = req.body;
    if (!fauteuil_id || !client_depart_id || !client_arrivee_id)
      return res.status(400).json({ error: 'Fauteuil, distributeur départ et distributeur arrivée requis' });

    const r = await db.run(
      `INSERT INTO transferts_fauteuils
        (fauteuil_id,client_depart_id,client_arrivee_id,date_depart,date_arrivee,transporteur,num_suivi,statut,notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [fauteuil_id, client_depart_id, client_arrivee_id, date_depart||null, date_arrivee||null,
       transporteur||null, num_suivi||null, statut||'En préparation', notes||null]
    );

    // Si le transfert est déjà marqué "Arrivé", mettre à jour le propriétaire du fauteuil
    if (statut === 'Arrivé') {
      await db.run('UPDATE fauteuils SET client_id=$1, updated_at=NOW() WHERE id=$2',
        [client_arrivee_id, fauteuil_id]);
    }

    await _majTransfertTransport(r, req.body);
    await require('./pret-retour').apresEnregistrement(db, r, req.body, null);
    await require('./liens-fauteuil').apresTransfert(db, r, null);   // commande démo : suivi retour, localisation, démo revenue
    res.status(201).json(r);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/transferts/:id', async (req, res) => {
  try {
    const { fauteuil_id, client_depart_id, client_arrivee_id, date_depart, date_arrivee,
      transporteur, num_suivi, statut, notes } = req.body;

    const before = await db.get('SELECT statut, fauteuil_id, client_arrivee_id, pret_id, commande_id FROM transferts_fauteuils WHERE id=$1', [req.params.id]);

    const r = await db.run(
      `UPDATE transferts_fauteuils SET
        fauteuil_id=$1,client_depart_id=$2,client_arrivee_id=$3,date_depart=$4,date_arrivee=$5,
        transporteur=$6,num_suivi=$7,statut=$8,notes=$9,updated_at=NOW()
       WHERE id=$10 RETURNING *`,
      [fauteuil_id, client_depart_id, client_arrivee_id, date_depart||null, date_arrivee||null,
       transporteur||null, num_suivi||null, statut||'En préparation', notes||null, req.params.id]
    );

    await _majTransfertTransport(r, req.body);
    await require('./pret-retour').apresEnregistrement(db, r, req.body, before);
    await require('./liens-fauteuil').apresTransfert(db, r, before);
    // Si le statut passe à "Arrivé" (transition), rattacher le fauteuil au nouveau distributeur
    if (statut === 'Arrivé' && before?.statut !== 'Arrivé') {
      await db.run('UPDATE fauteuils SET client_id=$1, updated_at=NOW() WHERE id=$2',
        [client_arrivee_id, fauteuil_id]);
    }

    res.json(r);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Champs de la réservation transporteur (référence DSV, créneau d'enlèvement, livraison estimée)
async function _majTransfertTransport(r, b) {
  if (!r || !b) return;
  const champs = ['reference_transport', 'date_livraison_estimee', 'creneau_enlevement'].filter(k => Object.prototype.hasOwnProperty.call(b, k));
  if (!champs.length) return;
  const sets = champs.map((k, i) => `${k}=$${i + 2}`).join(', ');
  const r2 = await db.run(`UPDATE transferts_fauteuils SET ${sets} WHERE id=$1 RETURNING ${champs.join(', ')}`, [r.id, ...champs.map(k => (b[k] == null || b[k] === '') ? null : String(b[k]).slice(0, 200))]);
  if (r2) Object.assign(r, r2);
}

// ── Documents du transporteur (bon de transport, étiquette) ──
router.get('/transferts/:id/documents', async (req, res) => {
  try { res.json(await db.all('SELECT id, nom, type, octet_length(data)::int AS taille, created_at FROM transferts_documents WHERE transfert_id=$1 ORDER BY id', [req.params.id])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.get('/transferts/:id/documents/:docId', async (req, res) => {
  try {
    const d = await db.get('SELECT nom, type, data FROM transferts_documents WHERE id=$1 AND transfert_id=$2', [req.params.docId, req.params.id]);
    if (!d) return res.status(404).json({ error: 'Document introuvable' });
    res.setHeader('Content-Type', d.type || 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(d.nom || 'document.pdf')}"`);
    res.send(d.data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/transferts/:id/documents', async (req, res) => {
  try {
    const t = await db.get('SELECT id FROM transferts_fauteuils WHERE id=$1', [req.params.id]);
    if (!t) return res.status(404).json({ error: 'Transfert introuvable' });
    const fichiers = Array.isArray((req.body || {}).fichiers) ? req.body.fichiers : [];
    const ajoutes = [];
    for (const f of fichiers.slice(0, 6)) {
      const buf = Buffer.from(String(f.base64 || '').replace(/^data:[^,]+,/, ''), 'base64');
      if (!buf.length || buf.length > 8 * 1024 * 1024) continue;
      const r = await db.run('INSERT INTO transferts_documents (transfert_id, nom, type, data) VALUES ($1,$2,$3,$4) RETURNING id, nom',
        [t.id, String(f.nom || 'document.pdf').slice(0, 150), f.type || 'application/pdf', buf]);
      ajoutes.push(r);
    }
    res.json({ ok: true, ajoutes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.delete('/transferts/:id/documents/:docId', async (req, res) => {
  try { await db.run('DELETE FROM transferts_documents WHERE id=$1 AND transfert_id=$2', [req.params.docId, req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Mail au distributeur : enlèvement / expédition DSV, avec bon de transport + étiquette en pièces jointes ──
function _lienSuiviSrv(transporteur, n) {
  const t = String(transporteur || '').toLowerCase(), q = encodeURIComponent(String(n || '').trim());
  if (!q) return '';
  if (t.includes('dsv')) return `https://www.dsv.com/mydsv/tracking-public/?refNumber=${q}&language_region=fr-FR_FR`;
  if (t.includes('ups')) return `https://www.ups.com/track?loc=fr_FR&tracknum=${q}`;
  if (t.includes('chrono')) return `https://www.chronopost.fr/tracking-no-cms/suivi-page?listeNumerosLT=${q}`;
  if (t.includes('poste') || t.includes('colissimo')) return `https://www.laposte.fr/outils/suivre-vos-envois?code=${q}`;
  return `https://t.17track.net/fr#nums=${q}`;
}
router.post('/transferts/:id/mail', async (req, res) => {
  try {
    const b = req.body || {};
    const t = await db.get(`SELECT tr.*, f.modele, f.serie, cd.nom AS dep_nom, cd.email AS dep_email, cd.contact AS dep_contact,
        cd.adresse AS dep_adresse, cd.cp AS dep_cp, cd.ville AS dep_ville, ca.nom AS arr_nom, ca.email AS arr_email, ca.contact AS arr_contact,
        ca.adresse AS arr_adresse, ca.cp AS arr_cp, ca.ville AS arr_ville
      FROM transferts_fauteuils tr LEFT JOIN fauteuils f ON f.id=tr.fauteuil_id
      LEFT JOIN clients cd ON cd.id=tr.client_depart_id LEFT JOIN clients ca ON ca.id=tr.client_arrivee_id WHERE tr.id=$1`, [req.params.id]);
    if (!t) return res.status(404).json({ error: 'Transfert introuvable' });
    const eloflex = n => /eloflex/i.test(String(n || ''));
    // Retour vers Eloflex : le mail va au distributeur chez qui le fauteuil est enlevé ; sinon au distributeur qui le reçoit
    const retour = eloflex(t.arr_nom) && !eloflex(t.dep_nom);
    const distrib = retour ? { nom: t.dep_nom, email: t.dep_email, contact: t.dep_contact } : { nom: t.arr_nom, email: t.arr_email, contact: t.arr_contact };
    const dest = String(b.email || distrib.email || '').trim();
    const docs = await db.all('SELECT id, nom, type, data FROM transferts_documents WHERE transfert_id=$1 ORDER BY id', [t.id]);
    const fr = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v || ''); };
    const lien = _lienSuiviSrv(t.transporteur, t.num_suivi);
    const ligne = (k, v) => v ? `<tr><td style="padding:6px 12px;color:#666;font-size:13px;width:170px;vertical-align:top">${k}</td><td style="padding:6px 12px;font-size:14px;color:#1F3A5F;font-weight:bold">${v}</td></tr>` : '';
    const esc2 = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const fauteuil = [t.modele, t.serie ? 'n° de série ' + t.serie : ''].filter(Boolean).join(' — ');
    const recap = `<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="width:100%;max-width:580px;border-collapse:collapse;margin:12px 0 16px;background:#F5F8FC;border-left:4px solid #2B7DC7">
      ${ligne('Fauteuil', esc2(fauteuil))}
      ${ligne('Transporteur', esc2(t.transporteur || ''))}
      ${ligne(retour ? 'Enlèvement prévu le' : 'Départ prévu le', esc2(fr(t.date_depart) + (t.creneau_enlevement ? ' (' + t.creneau_enlevement + ')' : '')))}
      ${ligne(retour ? 'Adresse d’enlèvement' : 'Livraison à', esc2([t[retour ? 'dep_adresse' : 'arr_adresse'], [t[retour ? 'dep_cp' : 'arr_cp'], t[retour ? 'dep_ville' : 'arr_ville']].filter(Boolean).join(' ')].filter(Boolean).join(', ')))}
      ${ligne('Livraison estimée', esc2(t.date_livraison_estimee || ''))}
      ${ligne('Réservation', esc2(t.reference_transport || ''))}
      ${ligne('N° de suivi', t.num_suivi ? (lien ? `<a href="${lien}" style="color:#2B7DC7">${esc2(t.num_suivi)}</a>` : esc2(t.num_suivi)) : '')}
    </table>`;
    // Pièces jointes : pour un enlèvement, on précise le rôle de chaque PDF DSV
    const rolePj = n => !retour ? '' : /etiquette|étiquette|booking|barcode|label/i.test(n) ? ' — à imprimer et à coller sur le colis' : /bon de transport|summary/i.test(n) ? ' — à remettre au chauffeur' : '';
    const pj = docs.length ? `<p>Vous trouverez en pièces jointes :</p><ul style="margin-top:0">${docs.map(d => '<li><b>' + esc2(d.nom) + '</b>' + rolePj(d.nom) + '</li>').join('')}</ul>` : '';
    const corps = retour
      ? `<p>Bonjour${distrib.contact ? ' ' + esc2(distrib.contact) : ''},</p>
         <p>Nous avons organisé avec <b>${esc2(t.transporteur || 'notre transporteur')}</b> l'enlèvement du fauteuil Eloflex ci-dessous dans vos locaux :</p>
         ${recap}${pj}
         <p><b>Merci de :</b></p>
         <ol style="margin-top:0"><li>emballer le fauteuil (carton d'origine si possible) ;</li><li>imprimer l'<b>étiquette</b> et la coller bien visiblement sur le colis ;</li><li>remettre le <b>bon de transport</b> au chauffeur lors de l'enlèvement.</li></ol>
         <p>Le chauffeur passe dans le créneau indiqué. En cas d'empêchement, merci de nous prévenir rapidement en répondant à ce mail.</p>
         ${require('./etat-retour').paragrapheDemande()}`
      : `<p>Bonjour${distrib.contact ? ' ' + esc2(distrib.contact) : ''},</p>
         <p>Le fauteuil Eloflex ci-dessous vous est expédié par <b>${esc2(t.transporteur || 'notre transporteur')}</b> :</p>
         ${recap}${pj}
         ${lien ? `<p>Vous pouvez suivre la livraison en cliquant sur le n° de suivi.</p>` : ''}`;
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#222;font-size:14px;line-height:1.55">${corps}
      <p>Nous restons à votre disposition pour toute question.</p><p>Bien cordialement,</p><div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div></div>`;
    const subject = retour ? `Eloflex — Enlèvement ${t.transporteur || ''} du fauteuil ${t.serie || ''} le ${fr(t.date_depart)}`.replace(/\s+/g, ' ')
                           : `Eloflex — Expédition ${t.transporteur || ''} du fauteuil ${t.serie || ''}`.replace(/\s+/g, ' ');
    if (b.apercu) return res.json({ ok: true, to: dest, distributeur: distrib.nom || '', retour, subject, html, pieces: docs.map(d => d.nom) });
    if (!/@/.test(dest)) return res.status(400).json({ error: "Adresse e-mail du distributeur manquante : saisissez-la." });
    await sendBrevoMail({ from: 'sav@eloflex.fr', fromName: 'Eloflex France — SAV', to: dest, cc: 'sav@eloflex.fr',
      subject: String(b.subject || subject).slice(0, 250), html: (typeof b.html === 'string' && b.html.trim()) ? b.html.slice(0, 400000) : html,
      attachments: docs.map(d => ({ name: d.nom, content: Buffer.from(d.data).toString('base64') })) });
    const st = (t.statut === 'En préparation' && !retour) ? t.statut : t.statut;
    if (retour) { try { await require('./etat-retour').assurer(db); await db.run('UPDATE transferts_fauteuils SET etat_demande_at=NOW(), etat_demande_a=$2 WHERE id=$1', [t.id, dest]); await require('./pret-retour').syncEtat(db, t.id); } catch (_) {} }
    await db.run(`UPDATE transferts_fauteuils SET mail_envoye_at=NOW(), mail_envoye_a=$2, updated_at=NOW(),
      notes=TRIM(BOTH E'\n' FROM COALESCE(notes,'') || E'\n' || $3) WHERE id=$1`,
      [t.id, dest, `Mail ${retour ? 'd’enlèvement' : 'd’expédition'} envoyé à ${dest} le ${new Date().toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' })}${docs.length ? ' (' + docs.length + ' pièce(s) jointe(s))' : ''}`]);
    res.json({ ok: true, to: dest, statut: st });
  } catch (e) { res.status(500).json({ error: e.response && e.response.data ? JSON.stringify(e.response.data).slice(0, 300) : e.message }); }
});

router.delete('/transferts/:id', async (req, res) => {
  try {
    await db.run('DELETE FROM transferts_fauteuils WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── ENVOI EMAIL NOTIFICATION ──────────────────────────────────────
router.post('/email/notification-intervention', async (req, res) => {
  try {
    const { intervention_id } = req.body;
    const params = {};
    const rows = await db.all('SELECT cle, valeur FROM parametres');
    rows.forEach(r => params[r.cle] = r.valeur);
    if (params.email_notifications !== '1') return res.json({ ok: false, reason: 'Notifications désactivées' });
    if (!process.env.BREVO_API_KEY) return res.json({ ok: false, reason: 'Clé API Brevo manquante (BREVO_API_KEY)' });

    const i = await db.get(`
      SELECT iv.*, c.nom AS client_nom, c.email AS client_email, f.modele, f.serie
      FROM interventions iv
      JOIN clients c ON c.id=iv.client_id
      JOIN fauteuils f ON f.id=iv.fauteuil_id
      WHERE iv.id=$1`, [intervention_id]);
    if (!i || !i.client_email) return res.json({ ok: false, reason: "Pas d'email client" });

    // Envoi via l'API Brevo (le SMTP est refusé depuis Render)
    await sendBrevoMail({
      from: params.email_from || 'sav@eloflex.fr', fromName: 'Eloflex France',
      to: i.client_email,
      subject: `[Eloflex] ${i.num_sav||'Intervention #'+i.id} — ${i.statut}`,
      html: `<div style="font-family:sans-serif;max-width:520px">
        <h2 style="color:#1a3a5c">Eloflex — Mise à jour</h2>
        <p>Bonjour,</p>
        <p>Votre dossier SAV <strong>${i.num_sav||'#'+i.id}</strong> concernant le fauteuil 
        <strong>${i.modele} (${i.serie})</strong> a été mis à jour.</p>
        <table style="border-collapse:collapse;width:100%;font-size:13px">
          <tr><td style="padding:6px 10px;background:#f5f5f4;font-weight:600">Statut</td><td style="padding:6px 10px">${i.statut}</td></tr>
          <tr><td style="padding:6px 10px;background:#f5f5f4;font-weight:600">Type</td><td style="padding:6px 10px">${i.type}</td></tr>
          <tr><td style="padding:6px 10px;background:#f5f5f4;font-weight:600">Description</td><td style="padding:6px 10px">${i.description||'—'}</td></tr>
        </table>
        <p style="margin-top:16px;font-size:12px;color:#666">Eloflex France — Service Après-Vente</p>
      </div>`
    });
    res.json({ ok: true, to: i.client_email });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── COMMANDES ─────────────────────────────────────────────────────
function isRealTracking(s) {
  if (!s) return false;
  const clean = s.trim().replace(/\s+/g, '');
  return clean.length >= 8 && /\d/.test(clean) && /^[A-Z0-9\-]+$/i.test(clean);
}

function statutCommande(cmd) {
  // Un avoir (annulation) est un choix manuel explicite : il prime sur tout, y compris le paiement.
  if (cmd.statut === 'Avoir') return 'Avoir';
  // Paiement VF prime sur tout (même sur statut manuel Facturé)
  const fp = cmd.facture_paiement_statut;
  if (fp === 'paye' || fp === 'payé' || fp === 'paid') return 'Payé';
  if (fp === 'impaye' || fp === 'impayé') return 'Impayé';
  // Statut manuel (sauf Auto)
  if (cmd.statut && cmd.statut !== 'Auto') return cmd.statut;
  // Priorité descendante : facture > livraison > expédition > préparation
  // Une facture VosFactures OU Pennylane suffit à passer en « Facturé ».
  if (cmd.num_facture || cmd.num_facture_pennylane) return 'Facturé';
  if (cmd.date_livraison) return 'Livré';
  if (isRealTracking(cmd.num_suivi)) return 'Expédié';
  // Bordereau de livraison renseigné → En préparation ; sinon la commande est « À préparer »
  if (cmd.num_bordereau && String(cmd.num_bordereau).trim()) return 'En préparation';
  return 'À préparer';
}

router.get('/commandes', async (req, res) => {
  try {
    await require('./commandes-suede-po').assurer(db).catch(() => {});
    const { distributeur, client_id, statut, annee, groupe, q, date_from, date_to, page = 1, per_page = 100 } = req.query;
    const slim = req.query.slim === '1';
    const fields = slim
      ? `cmd.id, cmd.client_id, cmd.origine, cmd.intervention_id, cmd.bdc, cmd.distributeur_nom, cmd.modele, cmd.quantite, cmd.date_commande,
         cmd.statut, cmd.num_suivi, cmd.num_bordereau, cmd.transporteur, cmd.date_livraison, cmd.num_serie,
         cmd.num_facture, cmd.num_facture_pennylane, cmd.num_commande_distrib, cmd.pays, cmd.client_final, cmd.client_final_type,
         cmd.facture_paiement_statut, cmd.facture_date_echeance, cmd.num_retour,
         cmd.reliquat, cmd.reliquat_suivi, cmd.reliquat_transporteur, cmd.demo_origine_nom, cmd.modele_demo, cmd.confirmation_mode,
         (SELECT json_agg(json_build_object('d', l.designation, 'q', l.quantite) ORDER BY l.ordre, l.id) FROM commandes_lignes l WHERE l.commande_id=cmd.id) AS lignes_resume,
         (SELECT json_agg(json_build_object('id', cs.id, 'n', cs.numero_bc, 'e', cs.etape) ORDER BY cs.id) FROM commandes_suede cs
           WHERE cs.devis_pennylane IS NOT NULL AND NULLIF(cmd.bdc,'') IS NOT NULL
             AND upper(regexp_replace(cs.devis_pennylane, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(cmd.bdc, '[^A-Za-z0-9]', '', 'g'))) AS po_suede,
         (SELECT COUNT(*) FROM documents_signes ds WHERE ds.objet='commande' AND ds.objet_id=cmd.id)::int AS nb_confirmations, cmd.demo_duree_mois, cmd.demo_rappel_date, cmd.demo_suivi_resultat, cmd.annee_onglet, cmd.groupe,
         cmd.proforma, cmd.num_proforma, cmd.proforma_payee, cmd.informations,
         cmd.commande_type, cmd.type_fauteuil_neuf, cmd.type_fauteuil_demo, cmd.type_pieces,
         (cmd.informations ILIKE '%avoir%') AS est_avoir,
         (SELECT COUNT(*) FROM commande_notes n WHERE n.commande_id=cmd.id)::int AS notes_count,
         (SELECT n.texte FROM commande_notes n WHERE n.commande_id=cmd.id ORDER BY n.created_at DESC LIMIT 1) AS derniere_note,
         c.nom AS client_nom, c.ville AS client_ville, c.edi AS client_edi`
      : `cmd.*, c.nom AS client_nom, c.ville AS client_ville,
         (SELECT json_agg(json_build_object('d', l.designation, 'q', l.quantite) ORDER BY l.ordre, l.id) FROM commandes_lignes l WHERE l.commande_id=cmd.id) AS lignes_resume,
         (SELECT json_agg(json_build_object('id', cs.id, 'n', cs.numero_bc, 'e', cs.etape) ORDER BY cs.id) FROM commandes_suede cs
           WHERE cs.devis_pennylane IS NOT NULL AND NULLIF(cmd.bdc,'') IS NOT NULL
             AND upper(regexp_replace(cs.devis_pennylane, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(cmd.bdc, '[^A-Za-z0-9]', '', 'g'))) AS po_suede,
         (SELECT COUNT(*) FROM documents_signes ds WHERE ds.objet='commande' AND ds.objet_id=cmd.id)::int AS nb_confirmations,
         c.edi AS client_edi, cmd.facture_paiement_statut, cmd.facture_date_echeance`;
    const FROM = `FROM commandes cmd LEFT JOIN clients c ON c.id = cmd.client_id`;
    const conds = [], p = [];
    let idx = 0;
    // Filtre pays : utilisateur avec pays défini → voit uniquement ses commandes
    // Admin global peut filtrer dynamiquement via le paramètre ?pays=
    const userPays = res.locals.user?.pays || req.query.pays || null;
    if (userPays) { conds.push(`(cmd.pays=$${++idx} OR cmd.pays IS NULL)`); p.push(userPays); }
    if (client_id)   { conds.push(`cmd.client_id=$${++idx}`); p.push(client_id); }
    if (distributeur){ conds.push(`cmd.distributeur_nom ILIKE $${++idx}`); p.push(`%${distributeur}%`); }
    if (annee)       { conds.push(`(cmd.annee_onglet=$${++idx} OR (cmd.annee_onglet IS NULL AND EXTRACT(YEAR FROM cmd.date_commande::date)=$${idx}))`); p.push(parseInt(annee)); }
    if (groupe)      { conds.push(`cmd.groupe=$${++idx}`); p.push(groupe); }
    if (date_from)   { conds.push(`cmd.date_commande>=$${++idx}`); p.push(date_from); }
    if (date_to)     { conds.push(`cmd.date_commande<=$${++idx}`); p.push(date_to); }
    if (statut && statut !== 'Tous') {
      // Filtre sur statut calculé (miroir de statut_calc JS)
      const statutExpr = `CASE
        WHEN cmd.statut = 'Avoir' THEN 'Avoir'
        WHEN cmd.facture_paiement_statut IN ('paye','payé','paid') THEN 'Payé'
        WHEN cmd.facture_paiement_statut IN ('impaye','impayé') THEN 'Impayé'
        WHEN cmd.statut IS NOT NULL AND cmd.statut != 'Auto' THEN cmd.statut
        WHEN (cmd.num_facture IS NOT NULL AND cmd.num_facture != '') OR (cmd.num_facture_pennylane IS NOT NULL AND cmd.num_facture_pennylane != '') THEN 'Facturé'
        WHEN cmd.date_livraison IS NOT NULL THEN 'Livré'
        WHEN cmd.num_suivi IS NOT NULL AND LENGTH(TRIM(cmd.num_suivi)) >= 8 THEN 'Expédié'
        WHEN cmd.num_bordereau IS NOT NULL AND TRIM(cmd.num_bordereau) != '' THEN 'En préparation'
        ELSE 'À préparer'
      END`;
      conds.push(`(${statutExpr}) = $${++idx}`);
      p.push(statut);
    }
    if (q) {
      const qq = `%${q}%`;
      conds.push(`(cmd.distributeur_nom ILIKE $${++idx} OR cmd.bdc ILIKE $${idx} OR cmd.num_serie ILIKE $${idx} OR cmd.num_suivi ILIKE $${idx} OR cmd.client_final ILIKE $${idx} OR cmd.num_facture ILIKE $${idx} OR cmd.modele ILIKE $${idx} OR cmd.accessoire ILIKE $${idx})`);
      p.push(qq);
    }
    const mois = req.query.mois ? parseInt(req.query.mois) : null;
    if (mois) { conds.push(`EXTRACT(MONTH FROM cmd.date_commande::date)=$${++idx}`); p.push(mois); }
    // Filtre type d'affichage : fauteuils vs accessoires
    const FAUTEUIL_EXPR = `(cmd.commande_type='fauteuil' OR cmd.type_fauteuil_neuf=TRUE OR cmd.type_fauteuil_demo=TRUE OR cmd.modele ILIKE '%eloflex%')`;
    if (req.query.type === 'fauteuil') {
      conds.push(FAUTEUIL_EXPR);
    } else if (req.query.type === 'accessoire') {
      conds.push(`(NOT ${FAUTEUIL_EXPR})`);
    }
    const WHERE = conds.length ? ' WHERE ' + conds.join(' AND ') : '';
    // Pagination côté base : n° annuel et tri calculés sur l'ensemble filtré, puis les champs « lourds »
    // (lignes, PO Suède, notes…) uniquement pour la page demandée (le tableau de bord n'en affiche que 8).
    const pp = Math.min(parseInt(per_page) || 100, 500);
    const pg = Math.max(parseInt(page) || 1, 1);
    const nP = p.length;
    const sql = `WITH page AS (
        SELECT cmd.id,
          CASE WHEN cmd.origine='showroom' THEN NULL ELSE ROW_NUMBER() OVER (
            PARTITION BY EXTRACT(YEAR FROM cmd.date_commande::date), (cmd.origine IS NOT DISTINCT FROM 'showroom')
            ORDER BY cmd.date_commande ASC NULLS LAST, cmd.id ASC) END AS num_annuel,
          COUNT(*) OVER () AS _total,
          cmd.date_commande AS _d
        ${FROM}${WHERE}
        ORDER BY cmd.date_commande DESC NULLS LAST, cmd.id DESC
        LIMIT $${nP + 1} OFFSET $${nP + 2})
      SELECT ${fields}, page.num_annuel, page._total
      FROM page JOIN commandes cmd ON cmd.id = page.id LEFT JOIN clients c ON c.id = cmd.client_id
      ORDER BY page._d DESC NULLS LAST, cmd.id DESC`;
    let rows = await db.all(sql, [...p, pp, (pg - 1) * pp]);
    let total = rows.length ? parseInt(rows[0]._total) || 0 : null;
    if (total == null) total = parseInt((await db.get(`SELECT COUNT(*)::int AS n ${FROM}${WHERE}`, p)).n) || 0;
    rows = rows.map(({ _total, ...r }) => ({ ...r, statut_calc: statutCommande(r) }));
    res.json({ total, page: pg, per_page: pp, rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/commandes/stats', async (req, res) => {
  try {
    const annee = req.query.annee ? parseInt(req.query.annee) : null;
    const userPays = res.locals.user?.pays || req.query.pays || null;
    const paysFilter = userPays ? `AND (pays = '${userPays.replace(/'/g,"''")}' OR pays IS NULL)` : '';
    // Les commandes issues d'un SAV facturé (origine='sav') sont INCLUSES dans les compteurs
    // de ventes et dans la numérotation annuelle (choix de Brice, 30/07).
    // Les entrées showroom (origine='showroom', fauteuils reçus sans BC) en sont EXCLUES.
    const anneeFilter = annee
      ? `(annee_onglet=$1 OR (annee_onglet IS NULL AND EXTRACT(YEAR FROM date_commande::date)=$1)) AND origine IS DISTINCT FROM 'showroom' ${paysFilter}`
      : `origine IS DISTINCT FROM 'showroom' ${paysFilter}`;
    const params = annee ? [annee] : [];

    // Calcul SQL du statut (miroir de la fonction JS statutCommande + isRealTracking)
    const statutExpr = `
      CASE
        WHEN facture_paiement_statut IN ('paye','payé','paid') THEN 'Payé'
        WHEN facture_paiement_statut IN ('impaye','impayé') THEN 'Impayé'
        WHEN statut IS NOT NULL AND statut != 'Auto' THEN statut
        WHEN (num_facture IS NOT NULL AND num_facture != '') OR (num_facture_pennylane IS NOT NULL AND num_facture_pennylane != '') THEN 'Facturé'
        WHEN date_livraison IS NOT NULL THEN 'Livré'
        WHEN num_suivi IS NOT NULL
          AND LENGTH(REGEXP_REPLACE(num_suivi, '\\s+', '', 'g')) >= 8
          AND REGEXP_REPLACE(num_suivi, '\\s+', '', 'g') ~ '^[A-Z0-9\\-]+$'
          AND REGEXP_REPLACE(num_suivi, '\\s+', '', 'g') ~ '[0-9]'
          THEN 'Expédié'
        WHEN num_bordereau IS NOT NULL AND TRIM(num_bordereau) != '' THEN 'En préparation'
        ELSE 'À préparer'
      END`;

    // Compteurs filtrés par année
    const counts = await db.get(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN (${statutExpr}) = 'À préparer'              THEN 1 ELSE 0 END) AS a_preparer,
        SUM(CASE WHEN (${statutExpr}) = 'En préparation'          THEN 1 ELSE 0 END) AS en_preparation,
        SUM(CASE WHEN (${statutExpr}) = 'En attente confirmation' THEN 1 ELSE 0 END) AS en_attente,
        SUM(CASE WHEN (${statutExpr}) = 'Expédié'                 THEN 1 ELSE 0 END) AS expedie,
        SUM(CASE WHEN (${statutExpr}) = 'Livré'          THEN 1 ELSE 0 END) AS livre,
        SUM(CASE WHEN (${statutExpr}) = 'Payé'           THEN 1 ELSE 0 END) AS paye,
        SUM(CASE WHEN (${statutExpr}) = 'Impayé'         THEN 1 ELSE 0 END) AS impaye,
        SUM(CASE WHEN (${statutExpr}) = 'Problème'       THEN 1 ELSE 0 END) AS probleme,
        SUM(CASE WHEN (${statutExpr}) = 'Facturé'        THEN 1 ELSE 0 END) AS facture,
        SUM(CASE WHEN modele_demo = TRUE                 THEN 1 ELSE 0 END) AS demo,
        SUM(CASE WHEN modele ILIKE '%eloflex%' AND num_serie IS NOT NULL THEN 1 ELSE 0 END) AS fauteuils_serie
      FROM commandes WHERE ${anneeFilter}
    `, params);

    // Répartition par année (toujours sans filtre pour le menu déroulant)
    const anneeRows = await db.all(`
      SELECT COALESCE(annee_onglet::text, EXTRACT(YEAR FROM date_commande::date)::text) AS annee,
             COUNT(*)::int AS n
      FROM commandes
      WHERE annee_onglet IS NOT NULL OR date_commande IS NOT NULL
      GROUP BY 1 ORDER BY 1 DESC
    `);
    const parAnnee = {};
    anneeRows.forEach(r => { if (r.annee) parAnnee[r.annee] = r.n; });

    res.json({
      total:          parseInt(counts.total)          || 0,
      a_preparer:     parseInt(counts.a_preparer)     || 0,
      en_preparation: parseInt(counts.en_preparation) || 0,
      en_attente:     parseInt(counts.en_attente)     || 0,
      expedie:        parseInt(counts.expedie)        || 0,
      livre:          parseInt(counts.livre)          || 0,
      probleme:       parseInt(counts.probleme)       || 0,
      facture:        parseInt(counts.facture)        || 0,
      impaye:         parseInt(counts.impaye)          || 0,
      paye:           parseInt(counts.paye)            || 0,
      demo:           parseInt(counts.demo)            || 0,
      fauteuils_serie:parseInt(counts.fauteuils_serie)|| 0,
      par_annee: parAnnee,
      annee_filtre: annee
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/commandes/supprimer-doublons', adminOnly, async (req, res) => {
  try {
    // Trouver tous les groupes de doublons (même bdc + même distributeur)
    const groupes = await db.all(`
      SELECT cmd.bdc, cmd.distributeur_nom,
        array_agg(cmd.id ORDER BY cmd.created_at) AS ids
      FROM commandes cmd
      WHERE cmd.bdc IS NOT NULL AND TRIM(cmd.bdc) != ''
      GROUP BY cmd.bdc, cmd.distributeur_nom
      HAVING COUNT(*) > 1
    `);

    let supprimes = 0;
    for (const g of groupes) {
      const ids = Array.isArray(g.ids) ? g.ids : JSON.parse(g.ids);
      // Charger chaque commande pour scorer
      const rows = await db.all(
        `SELECT id, vf_commande_id, num_suivi, num_serie, date_livraison, num_facture,
                informations, statut, modele_demo, import_key
         FROM commandes WHERE id = ANY($1::int[])`, [ids]
      );

      // Score : retenir la plus complète
      const scored = rows.map(r => ({
        id: r.id,
        score:
          (r.vf_commande_id ? 10 : 0) +
          (r.num_suivi && /\d/.test(r.num_suivi) ? 4 : 0) +
          (r.num_serie ? 3 : 0) +
          (r.date_livraison ? 2 : 0) +
          (r.num_facture ? 2 : 0) +
          (r.informations ? 1 : 0) +
          (r.modele_demo ? 1 : 0) +
          (r.import_key ? 1 : 0)
      })).sort((a, b) => b.score - a.score || b.id - a.id);

      const garder = scored[0].id;
      const aSupprimer = scored.slice(1).map(s => s.id);
      for (const sid of aSupprimer) {
        await db.run('DELETE FROM commandes WHERE id=$1', [sid]);
        supprimes++;
      }
    }
    res.json({ ok: true, supprimes, groupes: groupes.length });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Vérification immédiate à la saisie d'un BDC : commandes déjà enregistrées avec ce numéro
// (même numéro sans tenir compte des espaces / tirets, variantes Pennylane -1/-2 comprises, ou même document Pennylane / VosFactures)
router.get('/commandes/bdc-existant', async (req, res) => {
  try {
    const bdc = String(req.query.bdc || '').trim();
    const docId = String(req.query.doc_id || '').trim();
    const sauf = parseInt(req.query.sauf) || 0;
    const n = bdc.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (n.length < 3 && !docId) return res.json({ commandes: [] });
    const rows = await db.all(`
      SELECT cmd.id, cmd.bdc, cmd.distributeur_nom, c.nom AS client_nom, cmd.date_commande, cmd.statut, cmd.modele, cmd.num_serie, cmd.quantite, cmd.created_at
      FROM commandes cmd LEFT JOIN clients c ON c.id = cmd.client_id
      WHERE cmd.id <> $3 AND (
        ($1 <> '' AND regexp_replace(upper(COALESCE(cmd.bdc,'')), '[^A-Z0-9]', '', 'g') = $1)
        OR ($4 <> '' AND upper(COALESCE(cmd.bdc,'')) LIKE $4 || '-%')
        OR ($5 <> '' AND upper($5) LIKE upper(COALESCE(NULLIF(cmd.bdc,''),'~')) || '-%')
        OR ($2 <> '' AND (cmd.bdc_doc_id = $2 OR cmd.vf_commande_id::text = $2)))
      ORDER BY cmd.created_at DESC LIMIT 10`,
      [n.length >= 3 ? n : '', docId, sauf, bdc.length >= 3 ? bdc.toUpperCase() : '', bdc.length >= 3 ? bdc : '']);
    res.json({ commandes: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/commandes/doublons', async (req, res) => {
  try {
    const rows = await db.all(`
      SELECT cmd.bdc, cmd.distributeur_nom,
        COUNT(*)::int AS nb,
        array_agg(cmd.id ORDER BY cmd.created_at) AS ids,
        array_agg(cmd.date_commande ORDER BY cmd.created_at) AS dates,
        array_agg(cmd.modele ORDER BY cmd.created_at) AS modeles,
        array_agg(COALESCE(cmd.vf_commande_id::text,'–') ORDER BY cmd.created_at) AS sources
      FROM commandes cmd
      WHERE cmd.bdc IS NOT NULL AND TRIM(cmd.bdc) != ''
      GROUP BY cmd.bdc, cmd.distributeur_nom
      HAVING COUNT(*) > 1
      ORDER BY COUNT(*) DESC, cmd.bdc
    `);
    res.json(rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════
// ── PENNYLANE (intégration parallèle à VosFactures) ───────────────
// ══════════════════════════════════════════════════════════════════

router.get('/pennylane/status', async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ configured: false });
    const { checkStatus } = require('../scripts/sync-pennylane');
    const info = await checkStatus();
    res.json({ configured: true, account: info.account });
  } catch(e) { res.json({ configured: false, error: e.message }); }
});

// ── Bons de livraison Pennylane → sortie de stock (VosFactures + appli), fauteuils exclus ──
router.post('/stock/sync-bl-pennylane', adminOrOp, async (req, res) => {
  try {
    const { syncStockBLPennylane } = require('../scripts/stock-bl-pennylane');
    const b = req.body || {};
    res.json(await syncStockBLPennylane({ simulation: !!b.simulation, depuis: b.depuis || null }));
  } catch (e) { res.status(500).json({ error: e.response ? JSON.stringify(e.response.data).slice(0, 300) : e.message }); }
});
router.get('/stock/bl-pennylane', async (req, res) => {
  try {
    await require('../scripts/stock-bl-pennylane').ensureTable();
    const p = await db.get("SELECT valeur FROM parametres WHERE cle='pl_bl_stock_depuis'");
    res.json({ depuis: p ? p.valeur : null,
      bl: await db.all('SELECT id, pl_doc_id, numero, date_doc, client, statut, lignes, vf_doc_id, message, created_at FROM pl_bl_stock ORDER BY created_at DESC LIMIT 200') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.put('/stock/bl-pennylane/depuis', adminOnly, async (req, res) => {
  try {
    const d = String((req.body && req.body.depuis) || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return res.status(400).json({ error: 'Date AAAA-MM-JJ attendue' });
    await db.run(`INSERT INTO parametres (cle, valeur) VALUES ('pl_bl_stock_depuis',$1) ON CONFLICT (cle) DO UPDATE SET valeur=EXCLUDED.valeur`, [d]);
    res.json({ ok: true, depuis: d });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/pennylane/sync-commandes', adminOnly, async (req, res) => {
  try {
    const { syncCommandesPennylane } = require('../scripts/sync-pennylane');
    const message = await syncCommandesPennylane(req.query.historique === '1');
    res.json({ ok: true, message });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Diagnostic : contenu brut renvoyé par Pennylane (quotes / commercial_documents / customer_invoices)
router.get('/pennylane/debug-devis', adminOnly, async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ ok: false, reason: 'Pennylane non configuré' });
    const { debugDevisPennylane } = require('../scripts/sync-pennylane');
    res.json({ ok: true, ...(await debugDevisPennylane()) });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Synchro des devis + bons de commande Pennylane vers la section « Devis en attente »
router.post('/pennylane/sync-devis', adminOnly, async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ ok: false, reason: 'Pennylane non configuré' });
    const { syncDevisPennylane, majStatutsDevisPennylane } = require('../scripts/sync-pennylane');
    const r = await syncDevisPennylane(req.query.historique === '1');
    // + statut à jour des devis encore « en attente » (y compris ceux de plus de 120 jours)
    try { const m = await majStatutsDevisPennylane(); r.acceptes = m.converti; r.refuses = m.ignore; } catch (_) {}
    res.json(r);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Statut Pennylane des devis en attente (accepté → converti, refusé/expiré → ignoré)
router.post('/devis/maj-statuts-pennylane', adminOrOp, async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ ok: false, reason: 'Pennylane non configuré' });
    const r = await require('../scripts/sync-pennylane').majStatutsDevisPennylane();
    res.json({ ok: true, ...r });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/pennylane/bdc-lookup', async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ configured: false });
    const numero = (req.query.numero || '').trim();
    if (!numero) return res.status(400).json({ error: 'numero requis' });
    const { lookupDocumentPennylane } = require('../scripts/sync-pennylane');
    const result = await lookupDocumentPennylane(numero);
    res.json(result);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/pennylane/generer-facture/:cmdId', adminOrOp, async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ ok: false, reason: 'Pennylane non configuré' });
    const cmd = await db.get(`SELECT cmd.*, c.nom AS client_nom FROM commandes cmd
      JOIN clients c ON c.id=cmd.client_id WHERE cmd.id=$1`, [req.params.cmdId]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    const lignes = await db.all('SELECT * FROM commandes_lignes WHERE commande_id=$1 ORDER BY ordre', [req.params.cmdId]);
    const { genererFacturePennylane } = require('../scripts/sync-pennylane');
    const inv = await genererFacturePennylane(cmd, lignes);
    const numero = inv.invoice_number || String(inv.id);
    await db.run('UPDATE commandes SET num_facture=$1, updated_at=NOW() WHERE id=$2', [numero, req.params.cmdId]);
    const url = `https://app.pennylane.com/companies/${process.env.PENNYLANE_COMPANY_ID || '22996810'}/clients/customer_invoices?invoice_id=${inv.id}`;
    res.json({ ok: true, invoice_id: inv.id, numero, url });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Fin Pennylane ──────────────────────────────────────────────

// ══════════════════════════════════════════════════════════════════
// ── DEVIS VosFactures ────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════

router.get('/devis', async (req, res) => {
  try {
    const statut = req.query.statut || 'ouvert';
    const rows = await db.all(
      `SELECT d.*, COUNT(dr.id)::int AS nb_relances_hist
       FROM devis d LEFT JOIN devis_relances dr ON dr.devis_id=d.id
       WHERE d.statut=$1 GROUP BY d.id ORDER BY d.date_devis DESC`,
      [statut]
    );
    res.json(rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/devis/sync-vf', adminOnly, async (req, res) => {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT)
      return res.json({ ok: false, reason: 'VosFactures non configuré' });
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    const dateMin = new Date(); dateMin.setDate(dateMin.getDate() - 90);
    const dateStr = dateMin.toISOString().slice(0, 10);
    let total = 0, created = 0, updated = 0;
    const montantOf = (inv2) => {
      const vals = [inv2.price_gross, inv2.price_net, inv2.total_price_gross, inv2.total_price_net, inv2.total];
      for (const v of vals) { const n = parseFloat(v); if (n > 0) return n; }
      const pos = inv2.positions || [];
      if (pos.length) {
        const s = pos.reduce((acc, p) => {
          const pv = [p.total_price_gross, p.price_gross, p.total_price_net, p.price_net];
          for (const v of pv) { const n = parseFloat(v); if (n > 0) return acc + n; }
          return acc;
        }, 0);
        if (s > 0) return s;
      }
      return 0;
    };
    const upsertDoc = async (inv2, docType, statutFinal, statutVF) => {
      const lignes = (inv2.positions || []).map(p => ({ nom: p.name, qte: p.quantity, prix: p.price_net, total: p.total_price_gross }));
      await db.run(
        `INSERT INTO devis (vf_id, numero, distributeur_nom, client_email, date_devis, date_expiration,
           montant, devise, statut, vf_statut, lignes, doc_type, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
         ON CONFLICT (vf_id) DO UPDATE SET
           statut=CASE WHEN devis.statut='ignoré' THEN 'ignoré'
                       WHEN $9='converti' THEN 'converti'
                       ELSE devis.statut END,
           vf_statut=$10, distributeur_nom=$3, client_email=$4,
           montant=$7, lignes=$11, doc_type=$12, updated_at=NOW()`,
        [inv2.id, inv2.number, inv2.buyer_name, inv2.buyer_email||null,
         (inv2.issue_date||'').slice(0,10), (inv2.payment_to||'').slice(0,10),
         montantOf(inv2), inv2.currency||'EUR', statutFinal, statutVF, JSON.stringify(lignes), docType]);
    };
    // Import des devis (estimate) ET des bons de commande (client_order) — tous deux signables.
    const fetchKind = async (kind, docType) => {
      let page = 1;
      while (true) {
        let data;
        try {
          ({ data } = await vfApi.get('/invoices.json', { params: { kind, page, per_page: 50, date_from: dateStr, order: 'issue_date.desc' } }));
        } catch (e) { break; }  // kind non supporté ou erreur VF → on ignore ce type
        if (!Array.isArray(data) || !data.length) break;
        for (const inv of data) {
          let detail = inv;
          try { const { data: det } = await vfApi.get(`/invoices/${inv.id}.json`); if (det && det.id) detail = det; } catch(_) {}
          const inv2 = { ...inv, ...detail };
          const statutVF = inv2.status || inv2.payment_status || '';
          let statutFinal;
          if (docType === 'devis') {
            const estConverti = statutVF === 'accepted' || statutVF === 'paid';
            const deja = await db.get('SELECT id FROM commandes WHERE vf_commande_id=$1', [inv2.id]);
            statutFinal = (estConverti || !!deja) ? 'converti' : 'ouvert';
            if (estConverti || !!deja) updated++; else created++;
          } else {
            statutFinal = 'ouvert';   // BDC : à faire signer (accusé de réception)
            created++;
          }
          await upsertDoc(inv2, docType, statutFinal, statutVF);
          total++;
        }
        if (data.length < 50) break;
        page++;
      }
    };
    await fetchKind('estimate', 'devis');
    await fetchKind('client_order', 'bdc');
    res.json({ ok: true, total, created, updated });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/devis/:id/statut', adminOrOp, async (req, res) => {
  try {
    const { statut, notes } = req.body;
    await db.run('UPDATE devis SET statut=$1, notes=COALESCE($2,notes), updated_at=NOW() WHERE id=$3',
      [statut, notes||null, req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Réinitialiser la signature d'un devis/BDC (le remet « en attente » sur le même document).
// Retire aussi la commande créée automatiquement lors de la signature, pour repartir propre.
router.post('/devis/:id/reset-signature', adminOrOp, async (req, res) => {
  try {
    const d = await db.get('SELECT id, numero, distributeur_nom FROM devis WHERE id=$1', [req.params.id]);
    if (!d) return res.status(404).json({ error: 'Document introuvable' });
    // Supprime la commande auto-générée à la signature (identifiée par n° + distributeur + note auto)
    let cmdRemoved = 0;
    if (d.numero) {
      const del = await db.run(
        `DELETE FROM commandes
          WHERE lower(coalesce(bdc,''))=lower($1)
            AND lower(coalesce(distributeur_nom,''))=lower(coalesce($2,''))
            AND informations ILIKE '%signé en ligne%'
          RETURNING id`, [d.numero, d.distributeur_nom || '']);
      cmdRemoved = del ? 1 : 0;
    }
    await db.run(
      `UPDATE devis SET signed_at=NULL, signataire_nom=NULL, signature_data=NULL, pdf_data=NULL,
        sign_ip=NULL, sign_ua=NULL, token_signature=NULL, signature_email=NULL,
        pdf_sha256=NULL, pdf_seal=NULL, statut='ouvert', updated_at=NOW()
       WHERE id=$1`, [req.params.id]);
    res.json({ ok: true, commande_supprimee: cmdRemoved });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Admin : télécharger le PDF signé archivé
router.get('/devis/:id/signed.pdf', adminOrOp, async (req, res) => {
  try {
    const d = await db.get('SELECT pdf_data, numero FROM devis WHERE id=$1', [req.params.id]);
    if (!d || !d.pdf_data) return res.status(404).send('PDF signé indisponible');
    const b64 = String(d.pdf_data).replace(/^data:application\/pdf;base64,/, '');
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `inline; filename="${(d.numero||'document').replace(/[^\w-]+/g,'_')}_signe.pdf"`);
    res.send(Buffer.from(b64, 'base64'));
  } catch (e) { res.status(500).send('Erreur PDF'); }
});

// Admin : télécharger le certificat de preuve d'intégrité
router.get('/devis/:id/certificat.pdf', adminOrOp, async (req, res) => {
  try {
    const d = await db.get('SELECT * FROM devis WHERE id=$1', [req.params.id]);
    if (!d || !d.signed_at) return res.status(404).send('Certificat indisponible (document non signé)');
    const buf = await _construireCertificatPreuve(d);
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `inline; filename="Certificat_preuve_${(d.numero||'document').replace(/[^\w-]+/g,'_')}.pdf"`);
    res.send(buf);
  } catch (e) { res.status(500).send('Erreur certificat'); }
});

// Admin : DIAGNOSTIC de récupération du PDF d'un document (pour comprendre les échecs Pennylane)
// Accessible par id numérique (/devis/12/diag-pdf) ou par jeton (/devis/TOKEN/diag-pdf).
router.get('/devis/:id/diag-pdf', adminOrOp, async (req, res) => {
  const out = { };
  try {
    const axios = require('axios');
    const key = req.params.id;
    const byToken = !/^\d+$/.test(key);
    const d = await db.get(
      `SELECT id, numero, source, doc_url, pennylane_id, vf_id FROM devis WHERE ${byToken ? 'token_signature' : 'id'}=$1`,
      [key]);
    if (!d) return res.status(404).json({ error: 'introuvable' });
    out.devis = { id: d.id, numero: d.numero, source: d.source, pennylane_id: d.pennylane_id, vf_id: d.vf_id, doc_url: d.doc_url };
    // 1) Tentative de récupération directe de doc_url
    if (d.doc_url) {
      try {
        const r = await axios.get(d.doc_url, { responseType: 'arraybuffer', timeout: 20000, maxRedirects: 5,
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EloflexSAV/1.0)', 'Accept': 'application/pdf,*/*' },
          validateStatus: () => true });
        const buf = Buffer.from(r.data);
        out.fetch_doc_url = {
          status: r.status, content_type: r.headers['content-type'] || null, length: buf.length,
          is_pdf: buf.slice(0,5).toString('latin1') === '%PDF-',
          final_url: (r.request && r.request.res && r.request.res.responseUrl) || null,
          apercu: buf.slice(0, 180).toString('latin1').replace(/[^\x20-\x7e]/g, '.')
        };
      } catch (e) { out.fetch_doc_url = { error: e.message }; }
    }
    // 2) Interrogation live de l'API Pennylane pour trouver les vrais champs d'URL de fichier
    if (d.pennylane_id && (process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) {
      let api; try { api = require('../scripts/sync-pennylane').plApi(); } catch (_) {}
      for (const ep of ['/quotes/', '/commercial_documents/', '/customer_invoices/']) {
        try {
          const { data } = await api.get(ep + d.pennylane_id, { validateStatus: () => true });
          const obj = (data && (data.quote || data.commercial_document || data.customer_invoice || data.invoice || data)) || {};
          const urlFields = {};
          for (const k of Object.keys(obj)) {
            if (/url|file|pdf/i.test(k)) urlFields[k] = obj[k];
          }
          out['api' + ep.replace(/\//g, '')] = { ok: true, url_fields: urlFields };
          // Test réel : on télécharge le lien frais et on vérifie que c'est bien un PDF.
          const freshUrl = urlFields.public_file_url || urlFields.file_url || urlFields.pdf_url;
          if (freshUrl) {
            try {
              const fr = await axios.get(freshUrl, { responseType: 'arraybuffer', timeout: 20000, maxRedirects: 5,
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EloflexSAV/1.0)', 'Accept': 'application/pdf,*/*' }, validateStatus: () => true });
              const fb = Buffer.from(fr.data);
              out.fetch_fresh_url = { status: fr.status, content_type: fr.headers['content-type'] || null, length: fb.length,
                is_pdf: fb.slice(0,5).toString('latin1') === '%PDF-' };
            } catch (e2) { out.fetch_fresh_url = { error: e2.message }; }
          }
          break;
        } catch (e) { out['api' + ep.replace(/\//g, '')] = { error: (e.response && e.response.status) ? 'HTTP ' + e.response.status : e.message }; }
      }
    }
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message, out }); }
});

// Supprimer un devis/BDC de la liste (il peut revenir à la prochaine synchro s'il vient de VF/Pennylane)
router.delete('/devis/:id', adminOrOp, async (req, res) => {
  try {
    await db.run('DELETE FROM devis_relances WHERE devis_id=$1', [req.params.id]).catch(()=>{});
    await db.run('DELETE FROM devis WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Ajouter manuellement un devis / bon de commande par son numéro (import auto depuis
// VosFactures ou Pennylane s'il existe, sinon saisie manuelle). Sans doublon.
router.post('/devis/ajouter', adminOrOp, async (req, res) => {
  try {
    const b = req.body || {};
    const numero = String(b.numero || '').trim();
    if (!numero) return res.status(400).json({ error: 'Numéro requis' });
    const docType = (b.doc_type === 'bdc') ? 'bdc' : 'devis';
    const wantSource = b.source || 'auto';
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/gi, '');
    const nn = norm(numero);

    // Déjà présent (par numéro normalisé) ?
    const exist = await db.get(
      `SELECT id FROM devis WHERE lower(regexp_replace(coalesce(numero,''),'[^A-Za-z0-9]','','g')) = $1 LIMIT 1`, [nn]);
    if (exist) return res.json({ ok: true, added: false, exists: true, id: exist.id });

    let found = null;

    if (!found && (wantSource === 'auto' || wantSource === 'vosfactures') && process.env.VOSFACTURES_API_TOKEN && process.env.VOSFACTURES_ACCOUNT) {
      try {
        const axios = require('axios');
        const vfApi = axios.create({ baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`, headers: { 'Accept': 'application/json' }, params: { api_token: process.env.VOSFACTURES_API_TOKEN } });
        const variantes = new Set([numero, numero.replace(/[\s\/]+/g, '')]);
        const mPref = numero.match(/^([A-Za-z]+)[\s\/]*(\d.*)$/); if (mPref) variantes.add(mPref[1] + '/' + mPref[2].replace(/[\s\/]+/g, ''));
        const cand = [];
        for (const v of variantes) { try { const { data } = await vfApi.get('/invoices.json', { params: { number: v, period: 'all', per_page: 20 } }); if (Array.isArray(data)) cand.push(...data); } catch(_) {} }
        const inv = cand.find(d => norm(d.number) === nn) || (nn.length >= 4 ? cand.find(d => norm(d.number).includes(nn)) : null);
        if (inv) {
          let det = inv; try { const { data } = await vfApi.get(`/invoices/${inv.id}.json`); if (data && data.id) det = { ...inv, ...data }; } catch(_) {}
          const lignes = (det.positions || []).map(p => ({ nom: p.name, qte: p.quantity, prix: p.price_net, total: p.total_price_gross }));
          const montant = [det.price_gross, det.price_net, det.total_price_gross, det.total_price_net, det.total].map(parseFloat).find(n => n > 0) || 0;
          found = { source: 'vosfactures', vf_id: det.id, numero: det.number || numero, distributeur: det.buyer_name || '', email: det.buyer_email || null, date: (det.issue_date || '').slice(0, 10) || null, montant, devise: det.currency || 'EUR', lignes };
        }
      } catch(_) {}
    }

    if (!found && (wantSource === 'auto' || wantSource === 'pennylane') && (process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) {
      try {
        const { lookupDocumentPennylane } = require('../scripts/sync-pennylane');
        const r = await lookupDocumentPennylane(numero);
        if (r && r.found) {
          const lignes = (r.lignes || []).map(l => ({ nom: l.designation || l.nom || '', qte: l.quantite || l.qte || 1, prix: l.prix, total: (l.prix != null ? l.prix * (l.quantite || 1) : null) }));
          found = { source: 'pennylane', pennylane_id: r.vf_id, numero: r.numero || numero, distributeur: r.distributeur || '', email: null, date: r.date_commande || null, montant: r.total_ht || 0, devise: 'EUR', lignes, doc_url: r.url_doc || null };
        }
      } catch(_) {}
    }

    if (found) {
      // Éviter le doublon par identifiant externe
      const dupe = await db.get('SELECT id FROM devis WHERE (vf_id=$1 AND $1 IS NOT NULL) OR (pennylane_id=$2 AND $2 IS NOT NULL) LIMIT 1', [found.vf_id || null, found.pennylane_id || null]);
      if (dupe) return res.json({ ok: true, added: false, exists: true, id: dupe.id });
      if (!found.distributeur && b.distributeur_nom) found.distributeur = String(b.distributeur_nom).trim();
      if (!found.email && b.client_email) found.email = String(b.client_email).trim();
      if ((!found.montant || found.montant === 0) && b.montant) found.montant = parseFloat(b.montant) || 0;
    } else {
      found = { source: 'manuel', numero, distributeur: (b.distributeur_nom || '').trim(), email: (b.client_email || '').trim() || null, date: (b.date_devis || '').slice(0, 10) || new Date().toISOString().slice(0, 10), montant: parseFloat(b.montant) || 0, devise: b.devise || 'EUR', lignes: [] };
    }

    const ins = await db.get(
      `INSERT INTO devis (source, vf_id, pennylane_id, numero, distributeur_nom, client_email, date_devis, montant, devise, statut, lignes, doc_type, doc_url, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ouvert',$10,$11,$12,NOW()) RETURNING id`,
      [found.source, found.vf_id || null, found.pennylane_id || null, found.numero, found.distributeur || null, found.email || null, found.date || null, found.montant || 0, found.devise || 'EUR', JSON.stringify(found.lignes || []), docType, found.doc_url || null]);
    res.json({ ok: true, added: true, id: ins.id, source: found.source });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Signature en ligne d'un devis / bon de commande (même mécanique que les bons de prêt) ──
function _docMots(doc_type){
  return doc_type === 'bdc'
    ? { doc:'bon de commande', Doc:'Bon de commande', accord:'accusé de réception signé', Accord:'Accusé de réception signé' }
    : { doc:'devis', Doc:'Devis', accord:'bon pour accord', Accord:'Bon pour accord' };
}
// Envoyer au client le lien de signature en ligne
router.post('/devis/:id/envoyer-signature', adminOrOp, async (req, res) => {
  try {
    const d = await db.get('SELECT * FROM devis WHERE id=$1', [req.params.id]);
    if (!d) return res.status(404).json({ error: 'Document introuvable' });
    const dest = (req.body && req.body.email) || d.client_email;
    if (!dest) return res.status(400).json({ error: 'Aucune adresse e-mail pour ce client' });
    let token = d.token_signature;
    if (!token) {
      token = require('crypto').randomBytes(24).toString('hex');
      await db.run('UPDATE devis SET token_signature=$1 WHERE id=$2', [token, d.id]);
    }
    await db.run('UPDATE devis SET signature_email=$1, updated_at=NOW() WHERE id=$2', [dest, d.id]);
    const base = process.env.APP_URL || (req.protocol + '://' + req.get('host'));
    const lien = `${base}/devis-sign/${token}`;
    const m = _docMots(d.doc_type);
    await sendBrevoMail({
      from: 'sav@eloflex.fr', fromName: 'Eloflex France', to: dest,
      subject: `${m.Doc} Eloflex ${d.numero || ''} — à signer en ligne`,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#222">
        <div style="background:#1F5C8C;padding:18px 22px;border-radius:8px 8px 0 0"><h2 style="color:#fff;margin:0;font-size:17px">Eloflex — ${m.Doc} à signer</h2></div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:22px">
          <p>Bonjour,</p>
          <p>Vous trouverez votre ${m.doc} <b>${d.numero || ''}</b>${d.montant?` d'un montant de <b>${Number(d.montant).toFixed(2)} € ${d.devise||'EUR'}</b>`:''}. Merci de le relire et de le <b>signer en ligne</b> (${m.accord}) :</p>
          <p style="text-align:center;margin:22px 0"><a href="${lien}" style="background:#1F5C8C;color:#fff;text-decoration:none;padding:11px 22px;border-radius:6px;font-weight:600">Ouvrir et signer le ${m.doc}</a></p>
          <p style="font-size:12px;color:#666">Si le bouton ne fonctionne pas, copiez ce lien :<br>${lien}</p>
        </div>
        <div style="margin-top:24px">${SIGNATURE_EMAIL_HTML}</div>
      </div>`
    });
    res.json({ ok: true, to: dest, token });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Public (sans auth) : consultation du document à signer
router.get('/devis-public/:token', async (req, res) => {
  try {
    const d = await db.get('SELECT * FROM devis WHERE token_signature=$1', [req.params.token]);
    if (!d) return res.status(404).json({ error: 'Lien invalide ou expiré' });
    let lignes = d.lignes;
    if (typeof lignes === 'string') { try { lignes = JSON.parse(lignes); } catch(_) { lignes = []; } }
    res.json({
      id: d.id, doc_type: d.doc_type || 'devis', numero: d.numero,
      distributeur_nom: d.distributeur_nom, client_email: d.client_email,
      date_devis: d.date_devis, date_expiration: d.date_expiration,
      montant: d.montant, devise: d.devise || 'EUR', lignes: lignes || [],
      source: d.source || 'vosfactures',
      // A-t-on le PDF original ? (Pennylane = lien public ; VosFactures = proxy jetonné)
      pdf: (d.doc_url || d.pennylane_id) ? 'url' : ((d.source||'vosfactures')!=='pennylane' && d.vf_id ? 'proxy' : null),
      signataire_nom: d.signataire_nom, signed_at: d.signed_at
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Public (sans auth) : PDF original du document (redirige vers Pennylane, ou proxie le PDF VosFactures)
router.get('/devis-public/:token/pdf', async (req, res) => {
  try {
    const d = await db.get('SELECT id, numero, source, doc_url, vf_id, pennylane_id FROM devis WHERE token_signature=$1', [req.params.token]);
    if (!d) return res.status(404).send('Lien invalide');
    // On relaie TOUJOURS les octets depuis notre domaine : Pennylane (et d'autres) refusent
    // l'affichage de leur URL publique dans un cadre (X-Frame-Options), d'où le blocage de l'aperçu.
    const buf = await _fetchDevisOriginalPdf(d);
    if (!buf) return res.status(404).send('PDF indisponible');
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', 'inline');
    return res.send(buf);
  } catch (e) { console.error('[DEVIS] aperçu PDF:', e.message); res.status(500).send('Erreur PDF'); }
});

// Un buffer est-il un vrai PDF ? (commence par %PDF-)
function _estPdf(buf) {
  return buf && buf.length > 4 && buf.slice(0, 5).toString('latin1') === '%PDF-';
}
// Télécharge une URL et renvoie un Buffer PDF valide, ou null.
async function _getPdfUrl(url, ua) {
  if (!url) return null;
  const axios = require('axios');
  try {
    const r = await axios.get(url, {
      responseType: 'arraybuffer', timeout: 20000, maxRedirects: 5,
      headers: { 'User-Agent': ua, 'Accept': 'application/pdf,*/*' },
      validateStatus: s => s >= 200 && s < 400
    });
    const buf = Buffer.from(r.data);
    const ct = String(r.headers['content-type'] || '');
    if (_estPdf(buf) || ct.includes('pdf')) return buf;
  } catch (e) {
    console.warn('[DEVIS] échec fetch URL PDF:', (e.response && e.response.status) ? 'HTTP ' + e.response.status : e.message);
  }
  return null;
}
// Interroge l'API Pennylane en direct pour l'URL de fichier ACTUELLE du document.
// (Le lien public stocké contient un encrypted_id qui se périme : il faut le rafraîchir.)
async function _pennylaneFreshFileUrl(pennylaneId) {
  if (!pennylaneId || !(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return null;
  let api; try { api = require('../scripts/sync-pennylane').plApi(); } catch (_) { return null; }
  for (const ep of ['/quotes/', '/commercial_documents/', '/customer_invoices/']) {
    try {
      const { data } = await api.get(ep + pennylaneId, { validateStatus: () => true });
      const obj = (data && (data.quote || data.commercial_document || data.customer_invoice || data.invoice || data)) || {};
      const url = obj.public_file_url || obj.file_url || obj.pdf_url || null;
      if (url) return url;
    } catch (_) {}
  }
  return null;
}
// Récupère le PDF ORIGINAL du document (Pennylane API→lien frais, ou VosFactures via jeton).
// Renvoie un Buffer PDF valide, ou null (jamais du HTML déguisé en PDF).
async function _fetchDevisOriginalPdf(d) {
  const UA = 'Mozilla/5.0 (compatible; EloflexSAV/1.0)';
  // 1) Pennylane : on récupère TOUJOURS le lien public à jour depuis l'API (le lien stocké se périme).
  if (d.pennylane_id) {
    const freshUrl = await _pennylaneFreshFileUrl(d.pennylane_id);
    if (freshUrl) {
      const buf = await _getPdfUrl(freshUrl, UA);
      if (buf) {
        // On rafraîchit le lien stocké pour les prochains accès / affichages.
        if (freshUrl !== d.doc_url) {
          try { await db.run('UPDATE devis SET doc_url=$1 WHERE id=$2', [freshUrl, d.id]); d.doc_url = freshUrl; } catch (_) {}
        }
        return buf;
      }
    }
  }
  // 2) Repli : lien stocké tel quel (VosFactures avec doc_url, ou Pennylane si l'API a échoué).
  if (d.doc_url) {
    const buf = await _getPdfUrl(d.doc_url, UA);
    if (buf) return buf;
    console.warn('[DEVIS] doc_url stocké inexploitable pour', d.numero);
  }
  if (d.vf_id && process.env.VOSFACTURES_API_TOKEN && process.env.VOSFACTURES_ACCOUNT) {
    try {
      const r = await axios.get(`https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr/invoices/${d.vf_id}.pdf`,
        { params: { api_token: process.env.VOSFACTURES_API_TOKEN }, responseType: 'arraybuffer', timeout: 20000,
          headers: { 'User-Agent': UA } });
      const buf = Buffer.from(r.data);
      if (_estPdf(buf)) return buf;
    } catch (e) {
      console.warn('[DEVIS] échec fetch VosFactures PDF pour', d.numero, ':', e.message);
    }
  }
  return null;
}
// Reprend le PDF original À L'IDENTIQUE et lui ajoute une page « Signature électronique »
// (signataire, date, mention, signature manuscrite, IP). Renvoie une base64, ou null si échec.
async function _construireDevisSignePdf(d, sigDataUrl, ip) {
  try {
    const orig = await _fetchDevisOriginalPdf(d);
    if (!orig) return null;
    const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
    const pdf = await PDFDocument.load(orig);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const m = _docMots(d.doc_type);
    const page = pdf.addPage([595.28, 841.89]);
    const blue = rgb(0.122, 0.361, 0.549), grey = rgb(0.42, 0.45, 0.5), dark = rgb(0.13, 0.13, 0.13);
    let y = 780;
    page.drawText('Signature electronique', { x: 50, y, size: 18, font: bold, color: blue }); y -= 8;
    page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 1, color: blue }); y -= 28;
    page.drawText(`${m.Doc} ${d.numero || ''}`.trim(), { x: 50, y, size: 12, font: bold, color: dark }); y -= 18;
    if (d.distributeur_nom) { page.drawText(`Client : ${d.distributeur_nom}`, { x: 50, y, size: 11, font, color: dark }); y -= 26; } else { y -= 8; }
    const dateStr = new Date().toLocaleDateString('fr-FR');
    page.drawText(`Signe par : ${String(d.signataire_nom || '')}`, { x: 50, y, size: 13, font: bold, color: dark }); y -= 20;
    page.drawText(`Le : ${dateStr}`, { x: 50, y, size: 12, font, color: dark }); y -= 20;
    page.drawText(`Mention : « Lu et approuve, ${m.accord} »`, { x: 50, y, size: 11, font, color: dark }); y -= 30;
    page.drawText('Signature :', { x: 50, y, size: 11, font: bold, color: dark }); y -= 6;
    try {
      const b64 = String(sigDataUrl || '').replace(/^data:image\/png;base64,/, '');
      if (b64) { const png = await pdf.embedPng(Buffer.from(b64, 'base64')); page.drawImage(png, { x: 50, y: y - 90, width: 200, height: 90 }); }
    } catch (_) {}
    y -= 110;
    page.drawText(`Signature electronique horodatee — ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC${ip ? ' — IP ' + ip : ''}`,
      { x: 50, y, size: 9, font, color: grey }); y -= 12;
    page.drawText('Valeur probante : art. 1366 et suivants du Code civil.', { x: 50, y, size: 9, font, color: grey });
    const out = await pdf.save();
    return Buffer.from(out).toString('base64');
  } catch (e) { console.error('[DEVIS] stamp PDF:', e.message); return null; }
}

// Ajoute un devis/BDC signé au Suivi commandes (sans doublon). Renvoie l'id de commande.
async function _ajouterCommandeDepuisDevis(d) {
  const numero = (d.numero || '').trim();
  const distrib = (d.distributeur_nom || '').trim();
  if (!numero && !distrib) return null;
  // Déjà présent ? (même BDC + distributeur — compatible avec la dédup de la synchro)
  const ex = await db.get(
    `SELECT id FROM commandes WHERE lower(coalesce(bdc,''))=lower($1) AND lower(coalesce(distributeur_nom,''))=lower($2) LIMIT 1`,
    [numero, distrib]);
  if (ex) return ex.id;
  // Client : rattacher à une fiche existante, sinon en créer une
  let clientId = null;
  if (distrib) {
    const cr = await db.get('SELECT id FROM clients WHERE lower(trim(nom))=lower(trim($1)) LIMIT 1', [distrib]);
    if (cr) clientId = cr.id;
    else {
      const ins = await db.get(
        `INSERT INTO clients (nom, email, type, token_portail) VALUES ($1,$2,'Distributeur',md5(random()::text)) RETURNING id`,
        [distrib, d.client_email || null]);
      clientId = ins.id;
    }
  }
  let lignes = d.lignes; if (typeof lignes === 'string') { try { lignes = JSON.parse(lignes); } catch(_) { lignes = []; } }
  const fauteuil = (lignes || []).find(l => /eloflex/i.test(l.nom || l.designation || '')) || (lignes || [])[0] || null;
  const modele = fauteuil ? (fauteuil.nom || fauteuil.designation || '') : '';
  const qte = fauteuil ? (parseInt(fauteuil.qte || fauteuil.quantite) || 1) : 1;
  const today = new Date().toISOString().slice(0, 10);
  const annee = parseInt(today.slice(0, 4));
  const m = _docMots(d.doc_type);
  const row = await db.get(
    `INSERT INTO commandes (client_id, annee_onglet, distributeur_nom, modele, quantite, bdc, date_commande, statut, informations, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW()) RETURNING id`,
    [clientId, annee, distrib || null, modele, qte, numero, today, 'Auto',
     `${m.Doc} signé en ligne le ${today} par ${d.signataire_nom || ''} (${d.source || 'devis'}).`]);
  return row.id;
}

// ── Cachet électronique Éloflex : clé RSA serveur persistée dans `parametres` ──
let _sealKeysCache = null;
async function _getSealKeys() {
  if (_sealKeysCache) return _sealKeysCache;
  const crypto = require('crypto');
  const rows = await db.all("SELECT cle, valeur FROM parametres WHERE cle IN ('seal_priv','seal_pub')");
  let priv = (rows.find(r => r.cle === 'seal_priv') || {}).valeur;
  let pub  = (rows.find(r => r.cle === 'seal_pub') || {}).valeur;
  if (!priv || !pub) {
    const kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    priv = kp.privateKey; pub = kp.publicKey;
    await db.run("INSERT INTO parametres (cle,valeur) VALUES ('seal_priv',$1) ON CONFLICT (cle) DO UPDATE SET valeur=$1", [priv]);
    await db.run("INSERT INTO parametres (cle,valeur) VALUES ('seal_pub',$1) ON CONFLICT (cle) DO UPDATE SET valeur=$1", [pub]);
  }
  _sealKeysCache = { priv, pub };
  return _sealKeysCache;
}
function _pubFingerprint(pub) {
  return require('crypto').createHash('sha256').update(pub || '').digest('hex').slice(0, 32).replace(/(.{4})/g, '$1 ').trim();
}
// Empreinte SHA-256 + cachet RSA-SHA256 d'un PDF (base64) → { hashHex, seal, pubFp }
async function _scellerPdf(pdfB64) {
  try {
    const crypto = require('crypto');
    const buf = Buffer.from(String(pdfB64).replace(/^data:application\/pdf;base64,/, ''), 'base64');
    const hashHex = crypto.createHash('sha256').update(buf).digest('hex');
    const { priv, pub } = await _getSealKeys();
    const seal = crypto.createSign('RSA-SHA256').update(hashHex).sign(priv, 'base64');
    return { hashHex, seal, pubFp: _pubFingerprint(pub) };
  } catch (e) { console.error('[DEVIS] scellement:', e.message); return null; }
}
// Certificat de preuve d'intégrité (PDF autonome, joint au dossier)
async function _construireCertificatPreuve(d) {
  const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const monoF = await pdf.embedFont(StandardFonts.Courier);
  const m = _docMots(d.doc_type);
  const blue = rgb(0.122, 0.361, 0.549), grey = rgb(0.4, 0.43, 0.48), dark = rgb(0.13, 0.13, 0.13);
  let y = 800;
  const L = (t, f, s, c, dy) => { page.drawText(String(t == null ? '' : t), { x: 50, y, size: s || 11, font: f || font, color: c || dark }); y -= (dy || 16); };
  L("Certificat de preuve d'integrite", bold, 18, blue, 6);
  page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 1, color: blue }); y -= 26;
  L(`${m.Doc} : ${d.numero || ''}`, bold, 12, dark, 16);
  L(`Client : ${d.distributeur_nom || '-'}`, font, 11, dark, 14);
  L(`Source : ${d.source || '-'}`, font, 11, dark, 24);
  L('Signature', bold, 12, blue, 16);
  L(`Signataire : ${d.signataire_nom || '-'}`, font, 11, dark, 14);
  L(`Date : ${d.signed_at ? new Date(d.signed_at).toLocaleString('fr-FR') : '-'}  (${d.signed_at ? new Date(d.signed_at).toISOString() : ''} UTC)`, font, 10, dark, 14);
  L(`Adresse IP : ${d.sign_ip || '-'}`, font, 10, dark, 14);
  L(`Navigateur : ${String(d.sign_ua || '-').slice(0, 88)}`, font, 9, grey, 14);
  L(`Lien envoye a : ${d.signature_email || '-'}`, font, 10, dark, 24);
  L('Integrite du document signe', bold, 12, blue, 16);
  L('Empreinte SHA-256 du PDF signe archive :', font, 10, dark, 13);
  L(d.pdf_sha256 || '-', monoF, 9, dark, 20);
  L('Cachet electronique Eloflex (RSA-SHA256, base64) :', font, 10, dark, 13);
  const seal = String(d.pdf_seal || '-'); for (let i = 0; i < seal.length && i < 344; i += 84) L(seal.slice(i, i + 84), monoF, 7, grey, 9);
  y -= 6;
  try { const keys = await _getSealKeys(); L(`Empreinte cle publique du cachet : ${_pubFingerprint(keys.pub)}`, font, 9, grey, 22); } catch (_) { y -= 22; }
  const notes = [
    "Verification : recalculer l'empreinte SHA-256 du PDF signe archive et la comparer a",
    "celle ci-dessus. Toute modification du document change l'empreinte. Le cachet atteste",
    "l'endossement par Eloflex France et se verifie avec sa cle publique.",
    "Signature electronique simple - art. 1366 et 1367 du Code civil."
  ];
  for (const n of notes) L(n, font, 9, grey, 12);
  return Buffer.from(await pdf.save());
}

// Public (sans auth) : PDF SIGNÉ archivé (original + page signature)
router.get('/devis-public/:token/signed.pdf', async (req, res) => {
  try {
    const d = await db.get('SELECT pdf_data, numero FROM devis WHERE token_signature=$1', [req.params.token]);
    if (!d || !d.pdf_data) return res.status(404).send('PDF signé indisponible');
    const b64 = String(d.pdf_data).replace(/^data:application\/pdf;base64,/, '');
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `inline; filename="${(d.numero||'document').replace(/[^\w-]+/g,'_')}_signe.pdf"`);
    res.send(Buffer.from(b64, 'base64'));
  } catch (e) { res.status(500).send('Erreur PDF'); }
});

// Public (sans auth) : certificat de preuve d'intégrité (généré à la volée)
router.get('/devis-public/:token/certificat.pdf', async (req, res) => {
  try {
    const d = await db.get('SELECT * FROM devis WHERE token_signature=$1', [req.params.token]);
    if (!d || !d.signed_at) return res.status(404).send('Certificat indisponible (document non signé)');
    const buf = await _construireCertificatPreuve(d);
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `inline; filename="Certificat_preuve_${(d.numero||'document').replace(/[^\w-]+/g,'_')}.pdf"`);
    res.send(buf);
  } catch (e) { res.status(500).send('Erreur certificat'); }
});

// Public (sans auth) : signature
router.post('/devis-public/:token/signer', async (req, res) => {
  try {
    const d = await db.get('SELECT * FROM devis WHERE token_signature=$1', [req.params.token]);
    if (!d) return res.status(404).json({ error: 'Lien invalide ou expiré' });
    if (d.signed_at) return res.status(409).json({ error: 'Ce document a déjà été signé.' });
    const b = req.body || {};
    if (!b.signataire_nom || !b.signature_data) return res.status(400).json({ error: 'Nom et signature requis' });
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
    const ua = (req.headers['user-agent'] || '').toString().slice(0, 250);
    // On enregistre d'abord le signataire, puis on construit le PDF signé À PARTIR DE L'ORIGINAL.
    d.signataire_nom = String(b.signataire_nom).slice(0, 120);
    let pdfSigne = await _construireDevisSignePdf(d, b.signature_data, ip);
    if (!pdfSigne && b.pdf_data) pdfSigne = String(b.pdf_data).replace(/^data:application\/pdf;base64,/, '');  // repli
    const pdfB64 = pdfSigne ? String(pdfSigne).replace(/^data:application\/pdf;base64,/, '') : null;
    // Scellement : empreinte SHA-256 + cachet RSA du PDF signé archivé (preuve d'intégrité)
    const sealInfo = pdfB64 ? await _scellerPdf(pdfB64) : null;
    // On complète l'objet `d` pour le certificat de preuve (valeurs qui viennent d'être posées)
    d.sign_ip = ip; d.sign_ua = ua; d.signed_at = new Date().toISOString();
    d.pdf_sha256 = sealInfo ? sealInfo.hashHex : null;
    d.pdf_seal   = sealInfo ? sealInfo.seal   : null;
    await db.run(
      `UPDATE devis SET signataire_nom=$1, signature_data=$2, pdf_data=$3, sign_ip=$4, sign_ua=$5,
        signed_at=NOW(), statut='converti', pdf_sha256=$6, pdf_seal=$7, updated_at=NOW() WHERE id=$8`,
      [d.signataire_nom, b.signature_data, pdfSigne || null, ip, ua, d.pdf_sha256, d.pdf_seal, d.id]);
    const m = _docMots(d.doc_type);

    // 1) Ajout dans le Suivi commandes (si pas déjà présent)
    let cmdId = null;
    try { cmdId = await _ajouterCommandeDepuisDevis(d); } catch (e) { console.error('[DEVIS] ajout commande:', e.message); }

    // 1bis) Mise à jour Pennylane : un devis Pennylane signé passe en « accepted » (best-effort).
    if (d.source === 'pennylane' && d.pennylane_id && (d.doc_type || 'devis') !== 'bdc'
        && (process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) {
      try {
        await require('../scripts/sync-pennylane').setQuoteStatusPennylane(d.pennylane_id, 'accepted');
        console.log('[DEVIS] Pennylane devis', d.numero, '→ accepted');
      } catch (e) { console.error('[DEVIS] MAJ statut Pennylane:', e.message); }
    }

    // 2) E-mail de confirmation — Éloflex est TOUJOURS notifié (info@eloflex.fr),
    //    le client reçoit sa copie si son e-mail est valide.
    let mailOk = false;
    try {
      const clientMail = (/.+@.+\..+/.test(d.client_email || '')) ? d.client_email : null;
      const numSafe = (d.numero||'document').replace(/[^\w-]+/g,'_');
      const attachments = pdfB64
        ? [{ name: `${m.Doc}_${numSafe}_signe.pdf`, content: pdfB64 }]
        : [];
      // Certificat de preuve d'intégrité joint (si le scellement a réussi)
      if (sealInfo) {
        try {
          const certBuf = await _construireCertificatPreuve(d);
          attachments.push({ name: `Certificat_preuve_${numSafe}.pdf`, content: certBuf.toString('base64') });
        } catch (ce) { console.error('[DEVIS] certificat preuve:', ce.message); }
      }
      await sendBrevoMail({
        from: 'sav@eloflex.fr', fromName: 'Eloflex France',
        to: clientMail || 'info@eloflex.fr',
        cc: clientMail ? 'info@eloflex.fr' : undefined,
        subject: `✍️ ${m.Doc} ${d.numero||''} — signé par ${b.signataire_nom}`,
        html: _mailCharte({
          titre: `Eloflex — ${m.Doc} ${_escMail(d.numero || '')} signé`,
          corps: `<p>Bonjour,</p>
            <p>Nous vous remercions : le ${m.doc} <b>${_escMail(d.numero || '')}</b> a bien été signé en ligne (${m.accord}).</p>
            ${_mailRecap([
              [m.Doc, `<b>${_escMail(d.numero || '')}</b>`],
              ['Client', _escMail(d.distributeur_nom || '')],
              ['Signé par', `<b>${_escMail(b.signataire_nom)}</b>`],
              ['Date de signature', `<b>${_dateFr(new Date())}</b> à ${_heureFr(new Date())}`],
            ])}
            ${pdfB64
              ? '<div style="border:1px dashed #cbd5e1;border-radius:8px;padding:12px 16px;margin:14px 0;background:#f8fafc;font-size:13px;color:#334">📎 Le document signé (original + page de signature) est joint en PDF' + (sealInfo ? ', accompagné d’un <b>certificat de preuve d’intégrité</b> (empreinte SHA-256 et cachet électronique Eloflex)' : '') + '.</div>'
              : '<p style="color:#b45309;font-size:13px">Le PDF signé n’a pas pu être généré automatiquement : nous vous le transmettrons séparément.</p>'}
            <p>Nous revenons vers vous très prochainement pour la suite de votre commande.</p>
            <p>Restant à votre disposition.<br>Bien cordialement</p>`,
        }),
        attachments
      });
      mailOk = true;
    } catch (mailErr) { console.error('[DEVIS] e-mail signature:', mailErr.message); }
    try { await addAlerte('devis_signe', d.id, `✍️ ${m.Doc} ${d.numero||''} signé en ligne par ${b.signataire_nom} — ${d.distributeur_nom || ''}.${cmdId?' Ajouté au Suivi commandes.':''}`); } catch(_){}
    res.json({ ok: true, commande_id: cmdId || null, mail: mailOk });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/devis/:id/relances', async (req, res) => {
  try {
    const rows = await db.all('SELECT * FROM devis_relances WHERE devis_id=$1 ORDER BY date_envoi DESC', [req.params.id]);
    res.json(rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/devis/:id/relance', adminOrOp, async (req, res) => {
  try {
    const params = {}; const prows = await db.all('SELECT cle, valeur FROM parametres');
    prows.forEach(p => params[p.cle] = p.valeur);
    if (!process.env.BREVO_API_KEY && !params.brevo_api_key) return res.json({ ok: false, reason: 'Clé API Brevo manquante (BREVO_API_KEY)' });
    const devis = await db.get('SELECT * FROM devis WHERE id=$1', [req.params.id]);
    if (!devis) return res.status(404).json({ error: 'Devis introuvable' });
    const email = req.body.email || devis.client_email;
    if (!email) return res.json({ ok: false, reason: 'Pas d\'email pour ce distributeur' });
    // lignes est JSONB → déjà un objet JS, pas besoin de JSON.parse
    const lignes = Array.isArray(devis.lignes) ? devis.lignes
                 : (typeof devis.lignes === 'string' ? JSON.parse(devis.lignes || '[]') : []);
    const jours = Math.round((Date.now() - new Date(devis.date_devis).getTime()) / 86400000);
    // Vérifier que tous les paramètres SMTP sont présents
    // Utiliser le compte relance dédié si configuré, sinon fallback sur le compte SAV
    // API Brevo HTTP (SMTP bloqué par Render)
    const axios = require('axios');
    const brevoKey = process.env.BREVO_API_KEY || params.brevo_api_key;
    const fromAddr = params.email_from_relance || params.email_from || 'info@eloflex.fr';
    console.log('[EMAIL RELANCE] Brevo API → to:', email, 'from:', fromAddr);
    if (!brevoKey) {
      return res.json({ ok: false, reason: 'Clé API Brevo manquante — ajoutez BREVO_API_KEY dans Render' });
    }
    // PDF original du devis (Pennylane ou VosFactures) en pièce jointe
    let pdfAttachment = null;
    try {
      const buf = await _fetchDevisOriginalPdf(devis);
      if (buf) pdfAttachment = { name: `Devis-${devis.numero || devis.id}.pdf`.replace(/[^\w.\-]+/g, '_'), content: buf.toString('base64') };
    } catch (pdfErr) { console.warn('[PDF] Impossible de récupérer le PDF:', pdfErr.message); }

    // Bouton « Signer » → page de signature en ligne de l'appli (même lien que l'envoi pour signature)
    let token = devis.token_signature;
    if (!token) {
      token = require('crypto').randomBytes(24).toString('hex');
      await db.run('UPDATE devis SET token_signature=$1 WHERE id=$2', [token, devis.id]);
    }
    const base = (process.env.APP_URL || params.app_url || (req.protocol + '://' + req.get('host'))).replace(/\/$/, '');
    const vfUrl = `${base}/devis-sign/${token}`;

    await axios.post('https://api.brevo.com/v3/smtp/email', {
      sender: { name: 'Eloflex France', email: fromAddr },
      to: [{ email }],
      cc: [{ email: params.email_cc_relance || 'info@eloflex.fr' }],
      subject: `[Eloflex] Relance devis ${devis.numero}`,
      ...(pdfAttachment ? { attachment: [pdfAttachment] } : {}),
      htmlContent: `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#EEF2F7;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#EEF2F7;padding:32px 0;">
<tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.10);">

  <!-- HEADER -->
  <tr><td style="background:#1F3A5F;padding:28px 36px;">
    <img src="https://sensode.com/eloflex/wp-content/uploads/logo-signature.png" alt="Eloflex" width="160" style="display:block;border:0;margin-bottom:16px;">
    <div style="color:#ffffff;font-size:22px;font-weight:bold;">Relance devis</div>
    <div style="color:#A8C4E0;font-size:13px;margin-top:4px;">Devis n° ${devis.numero} — ${new Date(devis.date_devis).toLocaleDateString('fr-FR')}</div>
  </td></tr>

  <!-- BODY -->
  <tr><td style="background:#ffffff;padding:32px 36px;">
    <p style="margin:0 0 14px;font-size:15px;color:#222222;">Bonjour,</p>
    <p style="margin:0 0 14px;font-size:15px;color:#222222;line-height:1.6;">Nous revenons vers vous concernant notre devis <strong style="color:#1F3A5F;">${devis.numero}</strong> établi le <strong>${new Date(devis.date_devis).toLocaleDateString('fr-FR')}</strong> (il y a ${jours} jour${jours>1?'s':''}).</p>
    <p style="margin:0 0 8px;font-size:15px;color:#222222;">Ce devis n'a pas été validé ou signé.</p>
    <p style="margin:0 0 24px;font-size:15px;color:#222222;">L'avez-vous bien reçu, est-il toujours d'actualité ?</p>

    <!-- TABLEAU -->
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin-bottom:24px;border-radius:6px;overflow:hidden;">
      <tr style="background:#1F3A5F;"><td colspan="2" style="padding:10px 16px;font-size:11px;font-weight:bold;color:#fff;text-transform:uppercase;letter-spacing:0.5px;">Récapitulatif du devis</td></tr>
      <tr style="background:#F5F8FC;"><td style="padding:10px 16px;font-size:13px;font-weight:bold;color:#555;border-bottom:1px solid #E3EAF3;width:150px;">N° Devis</td><td style="padding:10px 16px;font-size:13px;color:#1F3A5F;font-weight:bold;border-bottom:1px solid #E3EAF3;">${devis.numero}</td></tr>
      <tr><td style="padding:10px 16px;font-size:13px;font-weight:bold;color:#555;border-bottom:1px solid #E3EAF3;">Date</td><td style="padding:10px 16px;font-size:13px;color:#333;border-bottom:1px solid #E3EAF3;">${new Date(devis.date_devis).toLocaleDateString('fr-FR')}</td></tr>
      ${devis.date_expiration?`<tr style="background:#F5F8FC;"><td style="padding:10px 16px;font-size:13px;font-weight:bold;color:#555;border-bottom:1px solid #E3EAF3;">Validité</td><td style="padding:10px 16px;font-size:13px;color:#333;border-bottom:1px solid #E3EAF3;">${new Date(devis.date_expiration).toLocaleDateString('fr-FR')}</td></tr>`:''}
      <tr style="background:#F5F8FC;"><td style="padding:10px 16px;font-size:13px;font-weight:bold;color:#555;border-bottom:1px solid #E3EAF3;">Articles</td><td style="padding:10px 16px;font-size:13px;color:#333;border-bottom:1px solid #E3EAF3;line-height:1.7;">${(Array.isArray(lignes)?lignes:[]).map(l=>`${l.nom||''} <strong style="color:#2B7DC7;">x${l.qte||1}</strong>`).join('<br>') || '—'}</td></tr>
      <tr style="background:#1F3A5F;"><td style="padding:12px 16px;font-size:13px;font-weight:bold;color:#A8C4E0;">Montant HT</td><td style="padding:12px 16px;font-size:17px;font-weight:bold;color:#ffffff;">${parseFloat(devis.montant||0).toLocaleString('fr-FR',{style:'currency',currency:devis.devise||'EUR'})}</td></tr>
    </table>

    <p style="margin:0 0 20px;font-size:14px;color:#333;line-height:1.6;">Vous trouverez ci-joint le devis. Vous pouvez également le consulter et le <strong>signer directement en ligne</strong> :</p>

    <!-- BOUTON -->
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:28px;">
      <tr><td align="center">
        <a href="${vfUrl}" style="display:inline-block;background:#2B7DC7;color:#ffffff;text-decoration:none;padding:14px 36px;border-radius:6px;font-size:15px;font-weight:bold;">✍️ Signer le document</a>
      </td></tr>
      <tr><td align="center" style="padding-top:8px;font-size:11px;color:#888;">Si le bouton ne fonctionne pas : <a href="${vfUrl}" style="color:#2B7DC7;">${vfUrl}</a></td></tr>
    </table>

    <p style="margin:0 0 28px;font-size:14px;color:#555;line-height:1.6;">N'hésitez pas à nous contacter pour toute question au <strong style="color:#1F3A5F;">09 67 66 51 29</strong> ou par mail à <a href="mailto:info@eloflex.fr" style="color:#2B7DC7;text-decoration:none;">info@eloflex.fr</a></p>

    <!-- SEPARATEUR -->
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:20px;"><tr><td style="border-top:2px solid #E3EAF3;font-size:0;">&nbsp;</td></tr></table>

    <!-- SIGNATURE -->
    <table cellpadding="0" cellspacing="0" border="0" width="100%">
      <tr>
        <td valign="middle" width="160" style="padding-right:20px;border-right:2px solid #E3EAF3;">
          <img src="https://sensode.com/eloflex/wp-content/uploads/logo-signature.png" alt="Eloflex" width="145" style="display:block;border:0;">
        </td>
        <td valign="middle" style="padding-left:20px;">
          <div style="font-size:18px;font-weight:bold;color:#1F3A5F;margin-bottom:5px;text-transform:uppercase;letter-spacing:0.3px;">ELOFLEX FRANCE</div>
          <div style="font-size:13px;color:#444444;line-height:22px;"><a href="mailto:info@eloflex.fr" style="color:#2B7DC7;text-decoration:none;">info@eloflex.fr</a> &nbsp;·&nbsp; <a href="https://eloflex.fr" style="color:#2B7DC7;text-decoration:none;">eloflex.fr</a></div>
          <div style="font-size:13px;color:#444444;">Tél. : <strong style="color:#2B7DC7;">09 67 66 51 29</strong> <span style="color:#888;font-size:12px;">(service commercial)</span></div>
          <div style="font-size:13px;color:#444444;">Mob. : <strong style="color:#2B7DC7;">07 54 37 47 40</strong> <span style="color:#888;font-size:12px;">(service technique)</span></div>
        </td>
      </tr>
    </table>
  </td></tr>

  <!-- BLOC LPP -->
  <tr><td style="background:#FFF8DC;border-top:4px solid #F2C200;padding:18px 36px;">
    <div style="font-size:13px;font-weight:bold;color:#1F5FA6;margin-bottom:3px;">INFORMATION IMPORTANTE – NOUVEAUX CODES LPP</div>
    <div style="font-size:12px;color:#666666;margin-bottom:12px;">Nos codes LPP fabricant ont été mis à jour.</div>
    <table width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td style="padding:7px 0;border-top:1px solid #EAD98A;font-size:12px;color:#222;line-height:16px;"><strong>Modèles L · F · D2 · P · R</strong><br><span style="font-size:11px;color:#777;">4545512 – VPH, achat neuf, FRE-B, classe B</span></td><td align="right" style="padding:7px 0 7px 10px;border-top:1px solid #EAD98A;white-space:nowrap;"><span style="font-size:10px;color:#777;display:block;">Nouveau LPPR</span><strong style="font-size:15px;color:#1F5FA6;">9570265</strong></td></tr>
      <tr><td style="padding:7px 0;border-top:1px solid #EAD98A;font-size:12px;color:#222;line-height:16px;"><strong>Coussins EASE ONE · EASE WEDGE</strong><br><span style="font-size:11px;color:#777;">4947601 – VPH, adjonction, PAP forfait B</span></td><td align="right" style="padding:7px 0 7px 10px;border-top:1px solid #EAD98A;white-space:nowrap;"><span style="font-size:10px;color:#777;display:block;">Nouveau LPPR</span><strong style="font-size:15px;color:#1F5FA6;">9903695</strong></td></tr>
      <tr><td style="padding:7px 0;border-top:1px solid #EAD98A;font-size:12px;color:#222;line-height:16px;"><strong>Commande tierce personne KIT A</strong><br><span style="font-size:11px;color:#777;">4965183 – VPH, adjonction, boîtier personnalisé</span></td><td align="right" style="padding:7px 0 7px 10px;border-top:1px solid #EAD98A;white-space:nowrap;"><span style="font-size:10px;color:#777;display:block;">Nouveau LPPR</span><strong style="font-size:15px;color:#1F5FA6;">9948893</strong></td></tr>
    </table>
  </td></tr>

  <!-- FOOTER -->
  <tr><td style="background:#1F3A5F;padding:14px 36px;text-align:center;">
    <div style="font-size:12px;color:#A8C4E0;">© Eloflex France &nbsp;·&nbsp; <a href="https://eloflex.fr" style="color:#A8C4E0;text-decoration:none;">eloflex.fr</a> &nbsp;·&nbsp; 09 67 66 51 29</div>
  </td></tr>

</table>
</td></tr>
</table>
</body></html>`
    }, { headers: { 'api-key': brevoKey, 'Content-Type': 'application/json' }, timeout: 15000 });
        console.log(`[EMAIL OK] Relance devis ${devis.numero} envoyée à ${email}`);
    // Enregistrer EN BASE avant de répondre
    await db.run(
      'INSERT INTO devis_relances (devis_id, email_dest, notes) VALUES ($1,$2,$3)',
      [devis.id, email, req.body.notes||null]
    );
    await db.run(
      'UPDATE devis SET nb_relances=nb_relances+1, derniere_relance=NOW(), updated_at=NOW() WHERE id=$1',
      [devis.id]
    );
    res.json({ ok: true, to: email });
  } catch(e) {
    console.error('[EMAIL ERR] Relance devis:', e?.message || String(e));
    if (!res.headersSent) res.status(500).json({ error: e?.message || String(e) });
  }
});


// ── DEBUG DEVIS (temporaire) ─────────────────────────────────────
router.get('/devis/debug-vf', adminOnly, async (req, res) => {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN) return res.json({ error: 'Non configuré' });
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    // Récupérer 1 devis en liste
    const { data: list } = await vfApi.get('/invoices.json', {
      params: { kind: 'estimate', per_page: 1, page: 1 }
    });
    if (!Array.isArray(list) || !list.length) return res.json({ empty: true });
    const first = list[0];
    // Récupérer le détail complet du même devis
    const { data: detail } = await vfApi.get(`/invoices/${first.id}.json`);
    res.json({
      list_fields: Object.keys(first),
      list_amounts: {
        total_price_gross: first.total_price_gross,
        total_price_net:   first.total_price_net,
        price_gross:       first.price_gross,
        price_net:         first.price_net,
        total:             first.total,
      },
      detail_fields: Object.keys(detail),
      detail_amounts: {
        total_price_gross: detail.total_price_gross,
        total_price_net:   detail.total_price_net,
        price_gross:       detail.price_gross,
        price_net:         detail.price_net,
        total:             detail.total,
      },
      list_sample: first,
    });
  } catch(e) { res.status(500).json({ error: e.message }); }
});
// ── Fin Devis ──────────────────────────────────────────────────────

// ══════════════════════════════════════════════════════════════════
// ── SUIVI TRANSPORTEURS (Colissimo + Chronopost) ─────────────────
// ══════════════════════════════════════════════════════════════════

// ── Détection automatique du transporteur ────────────────────────
function detecterTransporteur(numero) {
  if (!numero) return null;
  const n = numero.trim().replace(/\s+/g,'').toUpperCase();
  // Colissimo / La Poste
  if (/^(6[A-Z]|7[A-BD-HJ-NP-Z]|8F|4L|9L|CA|CB|CC|CY|EC|EE|EM|EN|EP|EQ|EV|EX|FA|FB|FI|FL|FX|LA|LB|LD|LO|LP|LT|LV|LX|LY|MH|MM|MT|MW|MY|PR|PW|PX|RA|RB|RE|RH|RM|RV|RW|RX|SD|SE|TH|TO|TP|TV|TW|TX|TY|UA|UB|UC|UE|UF|UG|UH|UI|UJ|UL|UM|UN|UO|UP|UQ|UR|US|UT|UU|UV|UW|UX|UY|UZ|VA|VB|VC|VD|VE|VF|VH|VI|VJ|VK|VL|VM|VN|VO|VP|VQ|VR|VS|VT|VU|VV|VW|VX|VY|VZ|XD|XF|YA|YB|YC|YD|YE|YF|YG|YH|YI|YJ|YK|YL|YM|YN|YO|YP|YQ|YR|YS|YT|YU|YV|YW|YX|YY|YZ)/i.test(n)) return 'colissimo';
  // Chronopost (8L, XC, XX, etc.)
  if (/^(8L|XC|XX|XD|XE|AR|AF|GR|LA|LB|LC|LD|LE|LF|LG|LH|LI|LJ|LK|LL|LM|LN|LO|LP|LQ|LR|LS|LT|LU|LV|LW|LX|LY|LZ)/i.test(n)) return 'chronopost';
  // Colissimo simple (13 chiffres commençant par 6 ou 9)
  if (/^[69]\d{12}$/.test(n)) return 'colissimo';
  // Chronopost (13 caractères commençant par 8)
  if (/^8\d{12}$/.test(n)) return 'chronopost';
  return null;
}

// ── Mapping statuts Colissimo → notre statut ─────────────────────
const COLISSIMO_LIVRES  = ['LIVCFM','LIVGAR','REMIEX','CFDOMA','CFBTE','LIVSIGNE','LIVDOMICILE'];
const COLISSIMO_PROBLEMES = ['COLFCR','COLPRE','COLRFI','COLRPT','NLIVEX1','NLIVEX2','NLIVEX3'];

function mapStatutColissimo(events) {
  if (!events || !events.length) return null;
  const last = events[0];
  const code = (last.code || last.type || '').toUpperCase();
  if (COLISSIMO_LIVRES.some(c => code.includes(c))) return 'Livré';
  if (COLISSIMO_PROBLEMES.some(c => code.includes(c))) return 'Problème';
  return 'Expédié';
}

// ── Mapping statuts Chronopost → notre statut ────────────────────
function mapStatutChronopost(events) {
  if (!events || !events.length) return null;
  const last = events[0];
  const code = (last.code || last.deliveryCode || last.type || '').toUpperCase();
  const label = (last.label || last.eventLabel || '').toLowerCase();
  if (code === 'D' || label.includes('livré') || label.includes('remis')) return 'Livré';
  if (code === 'I' || label.includes('incident') || label.includes('refus') || label.includes('retour')) return 'Problème';
  return 'Expédié';
}

// ── Appel API Colissimo ───────────────────────────────────────────
async function fetchColissimo(numero) {
  const key = process.env.LAPOSTE_API_KEY;
  if (!key) return null;
  const axios = require('axios');
  const { data } = await axios.get(
    `https://api.laposte.fr/suivi/v2/idships/${encodeURIComponent(numero)}?lang=fr_FR`,
    { headers: { 'X-Okapi-Key': key, 'Accept': 'application/json' }, timeout: 8000 }
  );
  const events = (data.shipment?.event || []).map(e => ({
    date:  e.date,
    label: e.label,
    code:  e.code,
    lieu:  e.location || '',
  }));
  return { events, statut: mapStatutColissimo(events), transporteur: 'Colissimo' };
}

// ── Chronopost : lien direct + 17track en fallback ───────────────
async function fetchChronopost(numero) {
  // Option 1 : API 17track (agrégateur multi-transporteurs, clé gratuite optionnelle)
  const key17 = process.env.TRACK17_API_KEY;
  if (key17) {
    try {
      const axios = require('axios');
      const { data } = await axios.post(
        'https://api.17track.net/track/v2.2/gettrackinfo',
        JSON.stringify([{ number: numero }]),
        { headers: { '17token': key17, 'Content-Type': 'application/json' }, timeout: 8000 }
      );
      const info = data?.data?.accepted?.[0]?.track;
      if (info) {
        const events = (info.tracking?.providers?.[0]?.events || []).map(e => ({
          date:  e.time_utc || e.time,
          label: e.description || e.description_translation || '',
          code:  e.code || '',
          lieu:  e.location || '',
        }));
        const lastStatus = info.latest_status?.status;
        const statut = lastStatus === 'Delivered' ? 'Livré' :
                       lastStatus === 'Exception'  ? 'Problème' : 'Expédié';
        return { events, statut, transporteur: 'Chronopost' };
      }
    } catch(_) {}
  }
  // Option 2 : lien direct vers suivi Chronopost (pas d'API requise)
  return {
    found: false,
    lien: `https://www.chronopost.fr/tracking-no-cms/suivi-page?listeNumerosLT=${encodeURIComponent(numero)}`,
    transporteur: 'Chronopost',
    message: 'Cliquer pour suivre sur chronopost.fr'
  };
}

// ── 17track : agrégateur universel (Chronopost, Colissimo, DPD...) ─
async function fetch17track(numeros) {
  const key = process.env.TRACK17_API_KEY;
  if (!key) return null;
  const axios = require('axios');
  const payload = Array.isArray(numeros) ? numeros.map(n => ({ number: n })) : [{ number: numeros }];
  const { data } = await axios.post(
    'https://api.17track.net/track/v2.2/gettrackinfo',
    JSON.stringify(payload),
    { headers: { '17token': key, 'Content-Type': 'application/json' }, timeout: 10000 }
  );
  const results = {};
  for (const item of (data?.data?.accepted || [])) {
    const track  = item.track || {};
    const events = (track.tracking?.providers?.[0]?.events || []).map(e => ({
      date:  (e.time_utc || e.time || '').slice(0, 16).replace('T', ' '),
      label: e.description_translation || e.description || '',
      code:  String(e.code || ''),
      lieu:  e.location || '',
    }));
    const tag   = track.latest_status?.status || '';
    const statut = tag === 'Delivered' ? 'Livré'
                 : tag === 'Exception' || tag === 'Undelivered' ? 'Problème'
                 : events.length ? 'Expédié' : null;
    const carrier = track.carrier_code
      ? (track.carrier_code.toString().includes('chronopost') ? 'Chronopost' : 
         track.carrier_code.toString().includes('laposte') || track.carrier_code.toString().includes('colissimo') ? 'Colissimo' :
         track.carrier_name || track.carrier_code)
      : null;
    results[item.number] = { found: true, events, statut, transporteur: carrier || detecterTransporteur(item.number) || '?' };
  }
  return results;
}

// ── Fonction centrale de suivi ────────────────────────────────────
async function fetchTracking(numero) {
  if (!numero || numero.length < 8) return null;
  const transporteur = detecterTransporteur(numero);
  try {
    // 1. Priorité : 17track (supporte tous les transporteurs)
    if (process.env.TRACK17_API_KEY) {
      const results = await fetch17track(numero);
      if (results?.[numero]) return results[numero];
    }
    // 2. Fallback : API La Poste directe (Colissimo)
    if (transporteur === 'colissimo') return await fetchColissimo(numero);
    // 3. Fallback Chronopost : lien direct
    if (transporteur === 'chronopost') return await fetchChronopost(numero);
  } catch(e) {
    console.error('[TRACKING] Erreur', numero, e.message);
  }
  // 4. Dernier recours : lien direct transporteur
  const liens = {
    chronopost: `https://www.chronopost.fr/tracking-no-cms/suivi-page?listeNumerosLT=${encodeURIComponent(numero)}`,
    colissimo:  `https://www.laposte.fr/outils/suivre-vos-envois?code=${encodeURIComponent(numero)}`,
  };
  return {
    found: false,
    lien: liens[transporteur] || `https://www.17track.net/fr/track#nums=${encodeURIComponent(numero)}`,
    transporteur: transporteur || 'Inconnu',
    message: 'Cliquer pour suivre en ligne'
  };
}

// ── Route : suivi en temps réel d'un numéro ──────────────────────
router.get('/tracking/:numero', async (req, res) => {
  try {
    const result = await fetchTracking(req.params.numero);
    if (!result) return res.json({ found: false, transporteur: detecterTransporteur(req.params.numero) });
    res.json({ found: true, ...result });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Route : sync batch de toutes les commandes "Expédié" ─────────
router.post('/tracking/sync', adminOnly, async (req, res) => {
  try {
    const commandes = await db.all(`
      SELECT id, num_suivi, statut, transporteur
      FROM commandes
      WHERE num_suivi IS NOT NULL
        AND LENGTH(TRIM(num_suivi)) >= 8
        AND (statut IS NULL OR statut NOT IN ('Livré','Facturé','Annulé'))
        AND (tracking_derniere_verif IS NULL
             OR tracking_derniere_verif < NOW() - INTERVAL '2 hours')
      ORDER BY date_commande DESC
      LIMIT 100
    `);

    let updated = 0, errors = 0;
    // Utiliser 17track en bulk (jusqu'à 40 colis par appel = économise les quotas)
    const use17track = !!process.env.TRACK17_API_KEY;
    const CHUNK = 40;
    for (let i = 0; i < commandes.length; i += CHUNK) {
      const chunk = commandes.slice(i, i + CHUNK);
      let results17 = {};
      if (use17track) {
        try {
          results17 = await fetch17track(chunk.map(c => c.num_suivi)) || {};
        } catch(_) {}
      }
      for (const cmd of chunk) {
        try {
          const result = results17[cmd.num_suivi] || (!use17track ? await fetchTracking(cmd.num_suivi) : null);
          if (!result || !result.found) continue;
          const { events, statut, transporteur } = result;
          const nouveauStatut = (statut === 'Livré' || statut === 'Problème') ? statut : null;
          await db.run(`
            UPDATE commandes SET
              tracking_statut=$1,
              tracking_events=$2,
              tracking_derniere_verif=NOW(),
              tracking_transporter=$3
              ${nouveauStatut ? `,statut='${nouveauStatut}'` : ''}
              ${nouveauStatut === 'Livré' && !cmd.date_livraison ? `,date_livraison=CURRENT_DATE::text` : ''}
            WHERE id=$4
          `, [statut, JSON.stringify((events||[]).slice(0,10)), transporteur, cmd.id]);
          if (nouveauStatut) updated++;
        } catch(e) { errors++; }
      }
      if (i + CHUNK < commandes.length) await new Promise(r => setTimeout(r, 500));
    }
    res.json({ ok: true, checked: commandes.length, updated, errors });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Helper Brevo pour emails SAV ─────────────────────────────────
async function sendBrevoMail({ from, fromName, to, cc, bcc, subject, html, attachments }) {
  const axios = require('axios');
  const key = process.env.BREVO_API_KEY;
  if (!key) throw new Error('BREVO_API_KEY manquante');
  await axios.post('https://api.brevo.com/v3/smtp/email', {
    sender: { name: fromName||'Eloflex France', email: from||'sav@eloflex.fr' },
    to: String(to).split(/[,;\s]+/).filter(Boolean).map(email => ({ email })),
    ...(cc ? { cc: String(cc).split(/[,;\s]+/).filter(Boolean).map(email => ({ email })) } : {}),
    ...(bcc ? (() => {
      const deja = new Set([to, cc].filter(Boolean).join(',').split(/[,;\s]+/).filter(Boolean).map(e => e.toLowerCase()));
      const l = [...new Set(String(bcc).split(/[,;\s]+/).filter(Boolean).map(e => e.toLowerCase()))].filter(e => !deja.has(e));
      return l.length ? { bcc: l.map(email => ({ email })) } : {};
    })() : {}),
    ...(attachments && attachments.length ? { attachment: attachments } : {}),
    subject, htmlContent: html
  }, { headers: { 'api-key': key, 'Content-Type': 'application/json' }, timeout: 60000 });
}

// ── Fin Tracking ──────────────────────────────────────────────────


// ── Alertes : non expédié 7j après saisie + non facturé 7j après expédition ──
router.get('/commandes/alertes-blocage', async (req, res) => {
  try {
    const jours = parseInt(req.query.jours)||7;
    const userPays = res.locals.user?.pays || req.query.pays || null;
    const paysFilter = userPays ? `AND (cmd.pays = '${userPays.replace(/'/g,"''")}' OR cmd.pays IS NULL)` : '';

    // Alerte 1 : non expédiée N jours après la date de commande
    const nonExpedies = await db.all(`
      SELECT cmd.id, cmd.distributeur_nom, cmd.bdc, cmd.modele, cmd.date_commande,
             cmd.num_suivi, cmd.statut, 'non_expedie' AS type_alerte,
             ROUND(DATE_PART('day', NOW() - cmd.date_commande::timestamp))::int AS jours_attente
      FROM commandes cmd
      WHERE cmd.date_commande IS NOT NULL
        AND (cmd.statut IS NULL OR cmd.statut IN ('Auto','À préparer','En préparation','En attente confirmation'))
        AND cmd.date_livraison IS NULL
        AND (cmd.num_suivi IS NULL OR LENGTH(TRIM(cmd.num_suivi)) < 8)
        AND cmd.statut NOT IN ('Annulé','Problème')
        AND DATE_PART('day', NOW() - cmd.date_commande::timestamp) >= $1
        ${paysFilter}
      ORDER BY jours_attente DESC LIMIT 30
    `, [jours]);

    // Alerte 2 : non facturée N jours après expédition/livraison
    const nonFacturees = await db.all(`
      SELECT cmd.id, cmd.distributeur_nom, cmd.bdc, cmd.modele, cmd.date_livraison,
             cmd.num_suivi, cmd.statut, 'non_facturee' AS type_alerte,
             ROUND(DATE_PART('day', NOW() - COALESCE(cmd.date_livraison, cmd.date_commande)::timestamp))::int AS jours_attente
      FROM commandes cmd
      WHERE (cmd.num_facture IS NULL OR cmd.num_facture = '')
        AND (cmd.statut IN ('Livré','Expédié') OR (cmd.statut IN ('Auto') AND cmd.date_livraison IS NOT NULL))
        AND cmd.statut NOT IN ('Annulé','Facturé','Problème')
        AND COALESCE(cmd.date_livraison, cmd.date_commande) IS NOT NULL
        AND DATE_PART('day', NOW() - COALESCE(cmd.date_livraison, cmd.date_commande)::timestamp) >= $1
        ${paysFilter}
      ORDER BY jours_attente DESC LIMIT 30
    `, [jours]);

    res.json({ non_expedies: nonExpedies, non_facturees: nonFacturees });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.get('/commandes/:id', async (req, res) => {
  try {
    await require('./commandes-suede-po').assurer(db).catch(() => {});
    const row = await db.get(
      `SELECT cmd.*, c.nom AS client_nom, c.ville AS client_ville, c.email AS client_email, c.tel AS client_tel,
              c.entite_facturation_id AS client_entite_id, ef.nom AS facturation_nom,
              (SELECT json_agg(json_build_object('id', cs.id, 'n', cs.numero_bc, 'e', cs.etape) ORDER BY cs.id) FROM commandes_suede cs
           WHERE cs.devis_pennylane IS NOT NULL AND NULLIF(cmd.bdc,'') IS NOT NULL
             AND upper(regexp_replace(cs.devis_pennylane, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(cmd.bdc, '[^A-Za-z0-9]', '', 'g'))) AS po_suede
       FROM commandes cmd
       LEFT JOIN clients c ON c.id = cmd.client_id
       LEFT JOIN clients ef ON ef.id = c.entite_facturation_id
       WHERE cmd.id=$1`, [req.params.id]
    );
    if (!row) return res.status(404).json({ error: 'Commande introuvable' });
    const lignes = await db.all(
      'SELECT * FROM commandes_lignes WHERE commande_id=$1 ORDER BY ordre, id', [req.params.id]
    );
    const retour_lignes = await db.all(
      'SELECT * FROM commandes_retour_lignes WHERE commande_id=$1 ORDER BY ordre, id', [req.params.id]
    );
    res.json({ ...row, statut_calc: statutCommande(row), lignes, retour_lignes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Lignes d'une commande (désignation / référence / quantité)
router.get('/commandes/:id/lignes', async (req, res) => {
  try {
    const lignes = await db.all('SELECT * FROM commandes_lignes WHERE commande_id=$1 ORDER BY ordre, id', [req.params.id]);
    res.json(lignes);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/commandes/:id/lignes', async (req, res) => {
  // Remplace toutes les lignes d'une commande (envoi du tableau complet)
  try {
    const lignes = req.body; // [{designation, reference, quantite, ordre}]
    if (!Array.isArray(lignes)) return res.status(400).json({ error: 'Tableau de lignes attendu' });
    await db.run('DELETE FROM commandes_lignes WHERE commande_id=$1', [req.params.id]);
    for (let i = 0; i < lignes.length; i++) {
      const l = lignes[i];
      if (!l.designation?.trim()) continue;
      await db.run(
        'INSERT INTO commandes_lignes (commande_id, designation, reference, quantite, ordre) VALUES ($1,$2,$3,$4,$5)',
        [req.params.id, l.designation.trim(), l.reference?.trim() || null, parseInt(l.quantite) || 1, i]
      );
    }
    const result = await db.all('SELECT * FROM commandes_lignes WHERE commande_id=$1 ORDER BY ordre, id', [req.params.id]);
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/commandes/:id/retour-lignes', async (req, res) => {
  try {
    const lignes = req.body;
    if (!Array.isArray(lignes)) return res.status(400).json({ error: 'Tableau attendu' });
    await db.run('DELETE FROM commandes_retour_lignes WHERE commande_id=$1', [req.params.id]);
    for (let i = 0; i < lignes.length; i++) {
      const l = lignes[i];
      if (!l.designation?.trim()) continue;
      await db.run(
        'INSERT INTO commandes_retour_lignes (commande_id, designation, reference, quantite, ordre) VALUES ($1,$2,$3,$4,$5)',
        [req.params.id, l.designation.trim(), l.reference?.trim() || null, parseInt(l.quantite) || 1, i]
      );
    }
    const result = await db.all('SELECT * FROM commandes_retour_lignes WHERE commande_id=$1 ORDER BY ordre, id', [req.params.id]);
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Propriété fauteuil : bascule vers le magasin d'une commande de VENTE réelle ──
// Règle (validée) : le propriétaire d'un fauteuil = le magasin de sa DERNIÈRE vente
// facturée. On ignore les dépôts-vente/démos (sans facture) et les transferts SAV.
const EST_VENTE_SQL = "(facture_vf_id IS NOT NULL OR num_facture ~ '^[A-Za-z]?[0-9]{3,}')";
const SERIE_NORM_CMD = "UPPER(REGEXP_REPLACE(num_serie,'[^A-Za-z0-9]','','g'))";
const DATE_TRI = "(CASE WHEN date_commande ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN LEFT(date_commande,10)::date ELSE NULL END)";
async function majFauteuilVente(row) {
  try {
    if (!row || !row.num_serie || !row.client_id) return;
    if (row.origine === 'sav') return;
    const nf = String(row.num_facture || '').trim();
    if (!row.facture_vf_id && !/^[A-Za-z]?[0-9]{3,}/.test(nf)) return; // pas une vente
    const sn = String(row.num_serie).toUpperCase().replace(/[^A-Za-z0-9]/g, '');
    if (sn.length < 4) return;
    // ne bascule que si cette commande est la vente la plus récente pour cette série
    const last = await db.get(
      `SELECT id FROM commandes
       WHERE ${SERIE_NORM_CMD}=$1 AND (origine IS DISTINCT FROM 'sav') AND ${EST_VENTE_SQL}
       ORDER BY ${DATE_TRI} DESC NULLS LAST, id DESC LIMIT 1`, [sn]);
    if (last && parseInt(last.id) === parseInt(row.id)) {
      await db.run(
        `UPDATE fauteuils SET client_id=$1, updated_at=NOW()
         WHERE UPPER(REGEXP_REPLACE(serie,'[^A-Za-z0-9]','','g'))=$2`, [row.client_id, sn]);
    }
  } catch (_) { /* best-effort, ne bloque jamais la commande */ }
}

// ── Démo : durée de prêt 1 / 3 / 6 mois (défaut 1 mois) → date de rappel de retour ──
// Point de départ : date de livraison, sinon date de commande, sinon aujourd'hui.
// 1 mois = 30 jours (comme l'essai court des prêts) ; 3 et 6 mois = mois calendaires.
const DUREES_DEMO = [1, 3, 6];
const _dureeDemo = row => DUREES_DEMO.includes(parseInt(row && row.demo_duree_mois)) ? parseInt(row.demo_duree_mois) : 1;
function calculRappelDemo(row) {
  const iso = s => (/^[0-9]{4}-[0-9]{2}-[0-9]{2}/.test(String(s || '')) ? String(s).slice(0, 10) : null);
  const base = iso(row.date_livraison) || iso(row.date_commande) || new Date().toISOString().slice(0, 10);
  const d = new Date(base + 'T00:00:00Z');
  const mois = _dureeDemo(row);
  if (mois === 1) d.setUTCDate(d.getUTCDate() + 30);
  else { const j = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + mois);
    const fin = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); d.setUTCDate(Math.min(j, fin)); }
  return d.toISOString().slice(0, 10);
}
// avant = la ligne avant modification (PUT) : si la durée change, ou si la date de départ change alors que
// le rappel n'avait pas été prolongé à la main, l'échéance est recalculée.
async function majRappelDemo(row, avant) {
  try {
    if (!row) return;
    const estDemo = row.modele_demo === true || row.type_fauteuil_demo === true;
    if (!estDemo || row.demo_suivi_resultat) return;   // pas une démo, ou déjà clôturée
    let recalcul = !row.demo_rappel_date;
    if (!recalcul && avant) {
      const dureeChangee = _dureeDemo(avant) !== _dureeDemo(row);
      const departChange = String(avant.date_livraison || '') !== String(row.date_livraison || '') || String(avant.date_commande || '') !== String(row.date_commande || '');
      const rappelAuto = String(avant.demo_rappel_date || '') === calculRappelDemo(avant);   // pas de prolongation manuelle
      recalcul = dureeChangee || (departChange && rappelAuto);
    }
    if (!recalcul) return;
    const rappel = calculRappelDemo(row);
    await db.run('UPDATE commandes SET demo_rappel_date=$1 WHERE id=$2 AND demo_suivi_resultat IS NULL', [rappel, row.id]);
    row.demo_rappel_date = rappel;
  } catch (_) { /* best-effort */ }
}

// ── Origine démo : sur une revente (vente d'un fauteuil qui a été en démo ailleurs),
//    renseigne automatiquement le magasin d'où venait la démo, via le n° de série.
//    Ne remplit que si le champ est vide (respecte une saisie manuelle).
async function majOrigineDemo(row) {
  try {
    if (!row || !row.num_serie || !row.client_id) return;
    if (row.origine === 'sav') return;
    if (row.demo_origine_nom) return;                 // déjà renseigné → on n'écrase pas
    // La commande courante doit être une vente (la revente du fauteuil de démo)
    const nf = String(row.num_facture || '').trim();
    if (!row.facture_vf_id && !/^[A-Za-z]?[0-9]{3,}/.test(nf)) return;
    const sn = String(row.num_serie).toUpperCase().replace(/[^A-Za-z0-9]/g, '');
    if (sn.length < 4) return;
    // Cherche une commande DÉMO, même série, dans un AUTRE magasin
    const demo = await db.get(
      `SELECT distributeur_nom FROM commandes
       WHERE ${SERIE_NORM_CMD}=$1 AND modele_demo=true
         AND client_id IS DISTINCT FROM $2
         AND (origine IS DISTINCT FROM 'sav')
       ORDER BY ${DATE_TRI} DESC NULLS LAST, id DESC LIMIT 1`, [sn, row.client_id]);
    if (demo && demo.distributeur_nom) {
      await db.run(
        `UPDATE commandes SET demo_origine_nom=$1
         WHERE id=$2 AND (demo_origine_nom IS NULL OR demo_origine_nom='')`,
        [demo.distributeur_nom, row.id]);
    }
  } catch (_) { /* best-effort, ne bloque jamais la commande */ }
}

router.post('/commandes', async (req, res) => {
  try {
    const d = req.body;
    if (!d.distributeur_nom) return res.status(400).json({ error: 'distributeur_nom requis' });
    let clientId = d.client_id || null;
    let ficheCreee = false;
    const plCust = d.pl_customer_id ? String(d.pl_customer_id) : null;
    if (!clientId && plCust) {
      // Fiche déjà reliée à ce client Pennylane
      const parPl = await db.get('SELECT id FROM clients WHERE pl_customer_id=$1 ORDER BY id LIMIT 1', [plCust]);
      if (parPl) clientId = parPl.id;
    }
    if (!clientId) {
      const existing = await db.get('SELECT id FROM clients WHERE LOWER(TRIM(nom))=LOWER(TRIM($1))', [d.distributeur_nom]);
      if (existing) clientId = existing.id;
      else {
        // Rapprochement souple (e-mail, nom sans accents, « BASTIDE DOUAI » ⊂ « BASTIDE … Agence de DOUAI »)
        try { clientId = await _trouverClientPret(d); } catch (_) {}
      }
      if (!clientId) {
        const c = await db.run(
          `INSERT INTO clients (nom, email, tel, type, token_portail, pl_customer_id) VALUES ($1,$2,$3,'Distributeur',md5(random()::text),$4) RETURNING id`,
          [d.distributeur_nom.trim(), d.email || null, d.tel || null, plCust]
        );
        clientId = c.id; ficheCreee = true;
      }
    }
    const row = await db.run(
      `INSERT INTO commandes (client_id, fauteuil_id, annee_onglet, groupe, distributeur_nom, modele, quantite, accessoire,
        bdc, date_commande, vf_order_id, client_final, client_final_type, cf_nom, cf_prenom, cf_adresse, cf_cp, cf_ville, cf_tel, cf_email, num_suivi, transporteur, date_livraison, num_serie, num_facture,
        invoice_se, informations, statut, num_bordereau, reliquat, reliquat_description, modele_demo,
        num_retour, transporteur_retour, date_retour, num_commande_distrib,
        commande_type, ref_suede, date_envoi_suede, confirmation_recue, date_confirmation,
        facture_vf_id, bdc_source, bdc_doc_id, reliquat_suivi, reliquat_transporteur, reliquat_bl, reliquat_date,
        proforma, num_proforma, proforma_date, proforma_payee, facture_paiement_statut,
        type_fauteuil_neuf, type_fauteuil_demo, type_pieces, confirmation_mode)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48,$49,$50,$51,$52,$53,$54,$55,$56,$57) RETURNING *`,
      [clientId, d.fauteuil_id || null, d.annee_onglet || new Date().getFullYear(), d.groupe || null,
       d.distributeur_nom, d.modele || null, parseInt(d.quantite) || 1, d.accessoire || null, d.bdc || null, d.date_commande || null,
       d.vf_order_id || null, d.client_final || null, d.client_final_type || null, d.cf_nom||null, d.cf_prenom||null, d.cf_adresse||null, d.cf_cp||null, d.cf_ville||null, d.cf_tel||null, d.cf_email||null, d.num_suivi || null, d.transporteur || null, d.date_livraison || null,
       d.num_serie || null, d.num_facture || null, d.invoice_se || null, d.informations || null, d.statut || 'Auto',
       d.num_bordereau || null, d.reliquat ? true : false, d.reliquat_description || null, d.modele_demo ? true : false,
       d.num_retour || null, d.transporteur_retour || null, d.date_retour || null, d.num_commande_distrib || null,
       d.commande_type || null, d.ref_suede || null, d.date_envoi_suede || null,
       d.confirmation_recue ? true : false, d.date_confirmation || null,
       d.facture_vf_id || null, d.bdc_source || null, d.bdc_doc_id || null,
       d.reliquat_suivi || null, d.reliquat_transporteur || null, d.reliquat_bl || null, d.reliquat_date || null,
       d.proforma ? true : false, d.num_proforma || null, d.proforma_date || null, d.proforma_payee ? true : false,
       d.proforma_payee ? 'paye' : null,
       d.type_fauteuil_neuf ? true : false, d.type_fauteuil_demo ? true : false, d.type_pieces ? true : false, d.confirmation_mode || null]
    );
    if (d.date_depart) { const r2 = await db.run('UPDATE commandes SET date_depart=$1 WHERE id=$2 RETURNING *', [d.date_depart, row.id]); if (r2) Object.assign(row, r2); }
    if (DUREES_DEMO.includes(parseInt(d.demo_duree_mois))) { const r3 = await db.run('UPDATE commandes SET demo_duree_mois=$1 WHERE id=$2 RETURNING *', [parseInt(d.demo_duree_mois), row.id]); if (r3) Object.assign(row, r3); }
    await majFauteuilVente(row);
    await majRappelDemo(row);
    await majOrigineDemo(row);
    // Contrôle de la fiche distributeur (Pennylane, adresse, carte) + e-mail — en arrière-plan
    require('../scripts/controle-fiches').apresCommande({ clientId, creee: ficheCreee, plCustomerId: plCust, commande: row })
      .catch(e => console.error('[CONTROLE FICHES]', e.message));
    res.status(201).json({ ...row, fiche_creee: ficheCreee });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/commandes/:id', async (req, res) => {
  try {
    const d = req.body;
    const champs = ['client_id', 'fauteuil_id', 'annee_onglet', 'groupe', 'distributeur_nom', 'modele', 'quantite', 'accessoire',
      'bdc', 'date_commande', 'vf_order_id', 'client_final', 'num_suivi', 'transporteur', 'date_depart', 'date_livraison', 'num_serie',
      'client_final_type', 'cf_nom', 'cf_prenom', 'cf_adresse', 'cf_cp', 'cf_ville', 'cf_tel', 'cf_email',
      'demo_origine_nom', 'demo_localisation_actuelle',
      'num_facture', 'invoice_se', 'informations', 'statut', 'num_bordereau', 'reliquat', 'reliquat_description',
      'reliquat_suivi', 'reliquat_transporteur', 'reliquat_bl', 'reliquat_date', 'modele_demo',
      'num_retour', 'transporteur_retour', 'date_retour', 'num_commande_distrib',
      'commande_type', 'type_fauteuil_neuf', 'type_fauteuil_demo', 'type_pieces', 'confirmation_mode',
      'ref_suede', 'date_envoi_suede', 'confirmation_recue', 'date_confirmation',
      'num_avoir', 'vf_avoir_id', 'num_facture_pennylane', 'facture_vf_id', 'bdc_source', 'bdc_doc_id', 'pays',
      'proforma', 'num_proforma', 'proforma_date', 'proforma_payee', 'docs_fre', 'demo_duree_mois'];
    if (d.demo_duree_mois !== undefined && d.demo_duree_mois !== null && d.demo_duree_mois !== '' && !DUREES_DEMO.includes(parseInt(d.demo_duree_mois)))
      return res.status(400).json({ error: 'Durée de démo : 1, 3 ou 6 mois' });
    const avant = await db.get('SELECT * FROM commandes WHERE id=$1', [req.params.id]);
    const sets = [], p = [];
    let idx = 0;
    for (const champ of champs) {
      if (d[champ] !== undefined) { sets.push(`${champ}=$${++idx}`); p.push(d[champ] === '' ? null : d[champ]); }
    }
    // Proforma réglée → feu vert expédition + passage du statut de paiement à « Payé ».
    if (d.proforma_payee === true) { sets.push(`facture_paiement_statut=$${++idx}`); p.push('paye'); }
    if (!sets.length) return res.status(400).json({ error: 'Aucun champ à mettre à jour' });
    sets.push(`updated_at=NOW()`);
    p.push(req.params.id);
    const row = await db.run(`UPDATE commandes SET ${sets.join(', ')} WHERE id=$${++idx} RETURNING *`, p);
    if (!row) return res.status(404).json({ error: 'Commande introuvable' });
    // Démo retirée (case décochée) : plus de rappel de retour en attente
    if (avant && (avant.modele_demo || avant.type_fauteuil_demo) && !row.modele_demo && !row.type_fauteuil_demo && !row.demo_suivi_resultat && row.demo_rappel_date) {
      await db.run('UPDATE commandes SET demo_rappel_date=NULL WHERE id=$1', [row.id]); row.demo_rappel_date = null;
    }
    await majFauteuilVente(row);
    await majRappelDemo(row, avant);
    await majOrigineDemo(row);
    await require('./liens-fauteuil').apresCommande(db, row.id, avant);   // n° de série, suivi aller / retour → prêt, transfert, retour démo
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Correction des modèles de fauteuils mal déduits des factures (ex. H2 lu « L ») ──
// Compare le modèle du fauteuil avec celui de la commande portant le même n° de série. ?dry=1 = aperçu.
router.post('/admin/fauteuils/corriger-modeles', adminOnly, async (req, res) => {
  try {
    const { devinerModele } = require('../scripts/sync-vosfactures');
    const dry = req.query.dry === '1';
    // Normalisation calculée UNE fois par table (jointure par hachage), au lieu d'une sous-requête par fauteuil
    const rows = await db.all(`
      WITH cm AS (
        SELECT DISTINCT ON (sn) sn, modele FROM (
          SELECT regexp_replace(UPPER(num_serie),'[^A-Z0-9]','','g') AS sn, modele, date_commande, id
            FROM commandes WHERE COALESCE(num_serie,'') <> '' AND COALESCE(modele,'') <> ''
              -- seulement les lignes « fauteuil » (pas une pièce comme « Batterie modèles L/F/P/D2/C3… »)
              AND (modele ~* '\\m(fauteuil|scooter)' OR modele ~* '^\\s*(eloflex\\s+)?(mod[eè]le\\s+)?[A-Z][0-9]?\\+?\\s*$')) t
        ORDER BY sn, date_commande DESC NULLS LAST, id DESC)
      SELECT f.id, f.serie, f.modele, c.nom AS client_nom, cm.modele AS modele_commande
        FROM fauteuils f
        JOIN cm ON cm.sn = regexp_replace(UPPER(f.serie),'[^A-Z0-9]','','g')
        LEFT JOIN clients c ON c.id = f.client_id`);
    const corrections = [];
    for (const r of rows) {
      if (!r.modele_commande) continue;
      const attendu = devinerModele(r.modele_commande, '');
      if (attendu === 'Eloflex' || attendu === r.modele) continue;
      if (/L\+/.test(r.modele || '') && attendu === 'Eloflex L') continue;   // L+ reste L+
      corrections.push({ id: r.id, serie: r.serie, client: r.client_nom, avant: r.modele, apres: attendu, commande: r.modele_commande });
      if (!dry) await db.run('UPDATE fauteuils SET modele=$1, updated_at=NOW() WHERE id=$2', [attendu, r.id]);
    }
    res.json({ ok: true, dry, nb: corrections.length, corrections });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Backfill "Origine démo" : remplit demo_origine_nom sur les reventes déjà en base ──
// Pour chaque vente (série connue) dont le fauteuil a été en démo dans un autre magasin,
// renseigne le magasin d'origine. N'écrase jamais une valeur existante. ?dry=1 = aperçu.
router.post('/admin/backfill-origine-demo', adminOnly, async (req, res) => {
  try {
    const dry = req.query.dry === '1';
    // Ventes candidates : série présente, pas SAV, pas encore d'origine démo
    const ventes = await db.all(
      `SELECT id, client_id, distributeur_nom, ${SERIE_NORM_CMD} AS sn
       FROM commandes
       WHERE num_serie IS NOT NULL AND ${SERIE_NORM_CMD} <> ''
         AND (origine IS DISTINCT FROM 'sav') AND ${EST_VENTE_SQL}
         AND (demo_origine_nom IS NULL OR demo_origine_nom='')`);
    const maj = [];
    for (const v of ventes) {
      if (!v.sn || v.sn.length < 4) continue;
      const demo = await db.get(
        `SELECT distributeur_nom FROM commandes
         WHERE ${SERIE_NORM_CMD}=$1 AND modele_demo=true
           AND client_id IS DISTINCT FROM $2 AND (origine IS DISTINCT FROM 'sav')
         ORDER BY ${DATE_TRI} DESC NULLS LAST, id DESC LIMIT 1`, [v.sn, v.client_id]);
      if (demo && demo.distributeur_nom && demo.distributeur_nom !== v.distributeur_nom) {
        maj.push({ cmd_id: v.id, magasin: v.distributeur_nom, origine: demo.distributeur_nom });
        if (!dry) await db.run('UPDATE commandes SET demo_origine_nom=$1 WHERE id=$2 AND (demo_origine_nom IS NULL OR demo_origine_nom=\'\')', [demo.distributeur_nom, v.id]);
      }
    }
    res.json({ ok: true, dry, total_candidats: ventes.length, renseignes: maj.length, details: maj.slice(0, 200) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Recalcul en masse : propriétaire de chaque fauteuil = magasin de sa dernière vente facturée ──
// Corrige d'un coup les fauteuils désynchronisés (réaffectations, reventes de démo).
// ?dry=1 pour un aperçu sans écrire.
router.post('/admin/fauteuils-resync', adminOnly, async (req, res) => {
  try {
    const dry = req.query.dry === '1';
    const rows = await db.all(
      `SELECT DISTINCT ON (sn) sn, client_id, id AS cmd_id, num_facture, date_commande
       FROM (
         SELECT ${SERIE_NORM_CMD} AS sn, client_id, id, num_facture, date_commande
         FROM commandes
         WHERE num_serie IS NOT NULL AND num_serie <> '' AND client_id IS NOT NULL
           AND (origine IS DISTINCT FROM 'sav') AND ${EST_VENTE_SQL}
       ) s
       ORDER BY sn, ${DATE_TRI} DESC NULLS LAST, id DESC`);
    const cible = {};
    for (const r of rows) cible[r.sn] = { client_id: r.client_id, cmd_id: r.cmd_id, facture: r.num_facture };
    const fauteuils = await db.all(
      `SELECT id, serie, client_id, UPPER(REGEXP_REPLACE(serie,'[^A-Za-z0-9]','','g')) AS sn
       FROM fauteuils WHERE serie IS NOT NULL AND serie <> ''`);
    const changes = []; let nomatch = 0;
    for (const f of fauteuils) {
      const t = cible[f.sn];
      if (!t) { nomatch++; continue; }
      if (parseInt(t.client_id) !== parseInt(f.client_id)) {
        changes.push({ fauteuil_id: f.id, serie: f.serie, from: f.client_id, to: t.client_id, via_cmd: t.cmd_id, facture: t.facture });
      }
    }
    if (!dry) {
      for (const c of changes) {
        await db.run('UPDATE fauteuils SET client_id=$1, updated_at=NOW() WHERE id=$2', [c.to, c.fauteuil_id]);
      }
    }
    res.json({ ok: true, dry, total_fauteuils: fauteuils.length, series_avec_vente: Object.keys(cible).length,
      a_corriger: changes.length, sans_vente_correspondante: nomatch, changements: changes.slice(0, 1000) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Rattrapage : créer les fiches fauteuils manquantes depuis les commandes ──
// Toute commande portant un n° de série sans fiche fauteuil → création de la fiche,
// rattachée au distributeur de la commande la plus pertinente pour cette série
// (vente facturée la plus récente, sinon commande la plus récente hors SAV).
// ?dry=1 = aperçu sans rien écrire.
function _extraireSeries(txt) {
  const up = String(txt || '').toUpperCase();
  const re = /\b(EL\d{6,}|[A-Z]{1,3}\d{2}L?\d{8,}|A\d{12,})\b/g;
  const out = new Set(); let m;
  while ((m = re.exec(up))) out.add(m[1]);
  if (!out.size) {
    const compact = up.replace(/[^A-Z0-9]/g, '');
    if (/^(EL\d{6,}|[A-Z]{1,3}\d{2}L?\d{8,}|A\d{12,})$/.test(compact)) out.add(compact);
  }
  return [...out];
}
router.post('/admin/fauteuils-depuis-commandes', adminOnly, async (req, res) => {
  try {
    const dry = req.query.dry === '1';
    const cmds = await db.all(
      `SELECT cmd.id, cmd.num_serie, cmd.client_id, cmd.modele, cmd.bdc, cmd.num_facture, cmd.facture_vf_id,
              cmd.date_commande, cmd.date_livraison, cmd.origine, cmd.modele_demo, c.nom AS client_nom
         FROM commandes cmd LEFT JOIN clients c ON c.id = cmd.client_id
        WHERE cmd.num_serie IS NOT NULL AND cmd.num_serie <> ''`);
    const existants = new Set((await db.all(
      `SELECT UPPER(REGEXP_REPLACE(serie,'[^A-Za-z0-9]','','g')) AS sn FROM fauteuils WHERE serie IS NOT NULL`)).map(r => r.sn));
    const estVente = c => !!c.facture_vf_id || /^[A-Za-z]?[0-9]{3,}/.test(String(c.num_facture || '').trim());
    const dt = c => String(c.date_livraison || c.date_commande || '').slice(0, 10);
    // meilleure commande par série
    const parSerie = {};
    for (const c of cmds) {
      for (const sn of _extraireSeries(c.num_serie)) {
        if (existants.has(sn)) continue;
        const cur = parSerie[sn];
        const score = x => [x.client_id ? 1 : 0, x.origine === 'sav' ? 0 : 1, estVente(x) ? 1 : 0, dt(x), x.id];
        if (!cur) { parSerie[sn] = c; continue; }
        const a = score(c), b = score(cur);
        for (let i = 0; i < a.length; i++) { if (a[i] > b[i]) { parSerie[sn] = c; break; } if (a[i] < b[i]) break; }
      }
    }
    const aCreer = [], sansClient = [];
    for (const [sn, c] of Object.entries(parSerie)) {
      const item = { serie: sn, cmd_id: c.id, bdc: c.bdc, client_id: c.client_id, client_nom: c.client_nom,
                     modele: c.modele || 'Eloflex', date: dt(c) || null, facture: c.num_facture || null,
                     demo: !!c.modele_demo, vente: estVente(c) };
      (c.client_id ? aCreer : sansClient).push(item);
    }
    aCreer.sort((x, y) => String(x.client_nom || '').localeCompare(String(y.client_nom || ''), 'fr'));
    let crees = 0;
    if (!dry) {
      for (const it of aCreer) {
        const r = await db.run(
          `INSERT INTO fauteuils (client_id, modele, serie, date_achat, num_facture, notes)
           VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (serie) DO NOTHING RETURNING id`,
          [it.client_id, it.modele, it.serie, it.date, it.vente ? it.facture : null,
           'Fiche créée automatiquement depuis la commande ' + (it.bdc || ('#' + it.cmd_id)) + '.']);
        if (r && r.id) crees++;
      }
    }
    res.json({ ok: true, dry, commandes_avec_serie: cmds.length, fiches_existantes: existants.size,
      a_creer: aCreer.length, crees, sans_client: sansClient.length,
      liste: aCreer.slice(0, 2000), liste_sans_client: sansClient.slice(0, 500) });
  } catch (e) { console.error('[FAUTEUILS DEPUIS CMD]', e.message); res.status(500).json({ error: e.message }); }
});

// ── Suivi des fauteuils de démonstration (rappels J+30) ──────────────
// ── Parc démo : liste complète des fauteuils déclarés en démo (modele_demo),
// avec leurs infos de suivi. Non plafonné, toutes années confondues. ─────────
router.get('/demos/parc', async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT cmd.id, cmd.modele, cmd.num_serie, cmd.bdc, cmd.statut,
              cmd.distributeur_nom, cmd.client_id,
              c.nom AS client_nom, c.ville AS client_ville,
              cmd.date_commande, cmd.date_livraison,
              cmd.demo_origine_nom, cmd.demo_localisation_actuelle, cmd.demo_reservation, cmd.demo_retour_date, cmd.updated_at,
              COALESCE(cmd.demo_showroom, FALSE) AS demo_showroom, cmd.demo_duree_mois,
              cmd.demo_rappel_date, cmd.demo_suivi_resultat,
              cmd.num_facture, cmd.facture_paiement_statut,
              cmd.num_avoir,
              (((cmd.num_avoir IS NOT NULL AND cmd.num_avoir <> '')) OR (cmd.informations ILIKE '%avoir%')) AS a_avoir,
              (cmd.demo_rappel_date IS NOT NULL AND cmd.demo_rappel_date <= to_char(NOW(),'YYYY-MM-DD')) AS rappel_echu
       FROM commandes cmd LEFT JOIN clients c ON c.id = cmd.client_id
       WHERE cmd.modele_demo = TRUE
       ORDER BY (cmd.demo_suivi_resultat IS NOT NULL),
                cmd.demo_rappel_date ASC NULLS LAST,
                cmd.date_commande DESC NULLS LAST, cmd.id DESC`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/demos/suivi', async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT cmd.id, cmd.distributeur_nom, cmd.client_id, cmd.modele, cmd.num_serie, cmd.bdc,
              cmd.date_livraison, cmd.date_commande, cmd.demo_rappel_date,
              c.nom AS client_nom, c.ville AS client_ville,
              (cmd.demo_rappel_date <= to_char(NOW(),'YYYY-MM-DD')) AS du
       FROM commandes cmd LEFT JOIN clients c ON c.id=cmd.client_id
       WHERE cmd.demo_rappel_date IS NOT NULL AND cmd.demo_suivi_resultat IS NULL
       ORDER BY cmd.demo_rappel_date ASC, cmd.id ASC`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Prolonger le rappel d'une démo (choisir la prochaine date)
router.post('/commandes/:id/demo-prolonger', async (req, res) => {
  try {
    const date = String(req.body.date || '').slice(0, 10);
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) return res.status(400).json({ error: 'Date invalide (AAAA-MM-JJ)' });
    const row = await db.run('UPDATE commandes SET demo_rappel_date=$1, demo_suivi_resultat=NULL, updated_at=NOW() WHERE id=$2 RETURNING id, demo_rappel_date', [date, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Commande introuvable' });
    res.json({ ok: true, ...row });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Clôturer le suivi démo : 'retour' (organisé) ou 'facture' (vendu/facturé)
router.post('/commandes/:id/demo-cloturer', async (req, res) => {
  try {
    const r = String(req.body.resultat || '').toLowerCase();
    if (!['retour', 'facture', 'avoir'].includes(r)) return res.status(400).json({ error: "resultat doit être 'retour', 'facture' ou 'avoir'" });
    // Date réelle de retour (facultative) — utilisée pour le planning ; validée AAAA-MM-JJ.
    const rawDate = (req.body.date != null ? String(req.body.date).slice(0, 10) : '');
    const retourDate = (r === 'retour' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(rawDate)) ? rawDate : null;
    const avantCmd = await db.get('SELECT * FROM commandes WHERE id=$1', [req.params.id]);
    let row;
    if (r === 'avoir') {
      // Clôture par avoir : on aligne aussi le statut de commande sur « Avoir » (les deux vues restent cohérentes).
      row = await db.run("UPDATE commandes SET demo_rappel_date=NULL, demo_suivi_resultat='avoir', statut='Avoir', updated_at=NOW() WHERE id=$1 RETURNING id, demo_suivi_resultat", [req.params.id]);
    } else if (r === 'retour') {
      row = await db.run('UPDATE commandes SET demo_rappel_date=NULL, demo_suivi_resultat=$1, demo_retour_date=$2, updated_at=NOW() WHERE id=$3 RETURNING id, demo_suivi_resultat, demo_retour_date', [r, retourDate, req.params.id]);
    } else {
      row = await db.run('UPDATE commandes SET demo_rappel_date=NULL, demo_suivi_resultat=$1, updated_at=NOW() WHERE id=$2 RETURNING id, demo_suivi_resultat', [r, req.params.id]);
    }
    if (!row) return res.status(404).json({ error: 'Commande introuvable' });
    await require('./liens-fauteuil').apresCommande(db, row.id, avantCmd);   // démo revenue / facturée → prêt
    res.json({ ok: true, ...row });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Réserver l'unité de démo pour un distributeur en attente (à son retour), ou effacer la réservation (valeur vide).
router.post('/commandes/:id/demo-reserver', async (req, res) => {
  try {
    const resa = (req.body.reservation != null ? String(req.body.reservation).trim() : '') || null;
    const row = await db.run('UPDATE commandes SET demo_reservation=$1, updated_at=NOW() WHERE id=$2 RETURNING id, demo_reservation', [resa, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Commande introuvable' });
    res.json({ ok: true, ...row });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/commandes/:id', async (req, res) => {
  try {
    await db.run('DELETE FROM commandes WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Suggestions de factures VosFactures pour rattacher manuellement n° de série / facture
// (pas de lien fiable automatique bon de commande -> facture côté VosFactures : confirmation humaine requise)
router.get('/commandes/:id/factures-vf-suggestions', async (req, res) => {
  try {
    const cmd = await db.get(
      `SELECT cmd.*, c.vf_id FROM commandes cmd LEFT JOIN clients c ON c.id = cmd.client_id WHERE cmd.id=$1`,
      [req.params.id]
    );
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT) {
      return res.json({ factures: [], configured: false });
    }
    if (!cmd.vf_id) {
      // Pas de lien VF direct — recherche par numéro de facture ou nom distributeur
      if (!req.query.num_facture && !cmd.distributeur_nom) {
        return res.json({ factures: [], configured: true, reason: 'Aucun lien VosFactures disponible' });
      }
    }

    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params:  { api_token: process.env.VOSFACTURES_API_TOKEN }
    });

    // Si on a un num_facture saisi, chercher directement
    let data;
    if (req.query.num_facture) {
      const r = await vfApi.get('/invoices.json', {
        params: { number: req.query.num_facture, kind: 'vat', per_page: 5 }
      });
      data = r.data;
    } else if (cmd.vf_id) {
      const r = await vfApi.get('/invoices.json', {
        params: { client_id: cmd.vf_id, kind: 'vat', per_page: 15, order: 'issue_date.desc' }
      });
      data = r.data;
    } else {
      // Pas de vf_id → recherche par nom distributeur
      const r = await vfApi.get('/invoices.json', {
        params: { buyer_name: cmd.distributeur_nom, kind: 'vat', per_page: 15, order: 'issue_date.desc' }
      });
      data = r.data;
    }

    const SERIE_RE = /\b(EL\d{6,}|A\d{2}L?\d{10,}|DE\d{2,}L?\d{10,}|T\d{2}\d{8,}|A\d{12,})\b/gi;
    const factures = (Array.isArray(data) ? data : []).slice(0, 10).map(inv => ({
      id: inv.id, numero: inv.number, date: inv.issue_date || inv.sell_date,
      montant_ttc: inv.price_gross,
      url: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr/invoices/${inv.id}`
    }));

    // Tente d'extraire un n° de série pour chaque facture candidate (détail)
    for (const f of factures) {
      try {
        const { data: detail } = await vfApi.get(`/invoices/${f.id}.json`);
        const positions = detail.positions || detail.invoice_items || [];
        const texte = [detail.description || '', ...positions.map(p => [p.name || '', p.description || ''].join(' '))].join(' ');
        const m = texte.match(SERIE_RE);
        f.num_serie = m ? m[0].trim() : null;
      } catch (e) { f.num_serie = null; }
    }

    res.json({ factures, configured: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Suggestions de factures Pennylane à rattacher (complément de VosFactures) ──
router.get('/commandes/:id/factures-pennylane-suggestions', async (req, res) => {
  try {
    const cmd = await db.get(`SELECT * FROM commandes WHERE id=$1`, [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    const numFact = req.query.num_facture || cmd.num_facture_pennylane || '';
    const { suggestFacturesPennylane } = require('../scripts/sync-pennylane');
    const r = await suggestFacturesPennylane(cmd.distributeur_nom || '', numFact);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Helper partagé : recherche robuste d'un document VosFactures par numéro ──────
// Contourne les DEUX pièges confirmés de l'index /invoices.json :
//  1) filtre par PÉRIODE par défaut → un doc ancien (2021) n'est jamais renvoyé sans period=all ;
//  2) filtre `number` EXACT sur le slash (insensible à la casse) → anciens docs "D/0151"
//     vs récents "D0931" : on interroge donc plusieurs variantes de format.
// Retourne le document résumé (pas le détail) le mieux correspondant, ou null.
// prefKind (optionnel) privilégie un type parmi les correspondances (ex. 'vat' pour une facture).
async function vfLookupParNumero(vfApi, numero, prefKind) {
  const normalise = s => String(s||'').toLowerCase().replace(/[\s\-\/\.]+/g,'');
  const numNorm = normalise(numero);
  const brut = String(numero||'').trim();
  if (!brut) return null;
  const variantes = new Set([brut, brut.replace(/[\s\/]+/g,'')]);
  const mPref = brut.match(/^([A-Za-z]+)[\s\/]*(\d.*)$/);
  if (mPref) variantes.add(mPref[1] + '/' + mPref[2].replace(/[\s\/]+/g,''));
  const candidats = [];
  for (const v of variantes) {
    try { const { data } = await vfApi.get('/invoices.json', { params: { number: v, period: 'all', per_page: 20 } }); if (Array.isArray(data)) candidats.push(...data); } catch(_) {}
  }
  if (!candidats.some(d => normalise(d.number) === numNorm)) {
    try { const { data } = await vfApi.get('/invoices.json', { params: { search_text: brut, period: 'all', per_page: 50 } }); if (Array.isArray(data)) candidats.push(...data); } catch(_) {}
  }
  const exacts = candidats.filter(d => normalise(d.number) === numNorm);
  const pool = exacts.length
    ? exacts
    : (numNorm.length >= 4 ? candidats.filter(d => normalise(d.number).includes(numNorm)) : []);
  if (!pool.length) return null;
  if (prefKind) { const pk = pool.find(d => d.kind === prefKind); if (pk) return pk; }
  return pool[0];
}

// Recherche directe d'une facture VosFactures par son numéro exact (saisi côté commande)
// — beaucoup plus fiable que les suggestions, puisque le n° de facture correspond 1:1
// au document VosFactures (confirmé par l'utilisateur).
router.get('/vosfactures/facture-lookup', async (req, res) => {
  try {
    const numero = (req.query.numero || '').trim();
    if (!numero) return res.status(400).json({ error: 'Paramètre numero requis' });
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT) {
      return res.json({ configured: false });
    }

    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params:  { api_token: process.env.VOSFACTURES_API_TOKEN }
    });

    // Recherche robuste (period=all + variantes de slash), en privilégiant une facture (vat).
    const inv = await vfLookupParNumero(vfApi, numero, 'vat');
    if (!inv) return res.json({ configured: true, found: false });

    const { data: detail } = await vfApi.get(`/invoices/${inv.id}.json`);
    const positions = detail.positions || detail.invoice_items || [];
    const texte = [detail.description || '', ...positions.map(p => [p.name || '', p.description || ''].join(' '))].join(' ');
    const SERIE_RE = /\b(EL\d{6,}|A\d{2}L?\d{10,}|DE\d{2,}L?\d{10,}|T\d{2}\d{8,}|A\d{12,})\b/gi;
    const m = texte.match(SERIE_RE);

    res.json({
      configured: true, found: true,
      numero: inv.number, date: inv.issue_date || inv.sell_date,
      num_serie: m ? m[0].trim() : null,
      buyer_name: inv.buyer_name,
      montant_ttc: inv.price_gross
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Preuve de livraison (PDF généralement, parfois photo du bon signé)
router.post('/commandes/:id/preuve-livraison', uploadPreuveLivraison.single('fichier'), async (req, res) => {
  try {
    const cmd = await db.get('SELECT * FROM commandes WHERE id=$1', [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    if (!req.file) return res.status(400).json({ error: 'Aucun fichier reçu' });

    // Si une preuve existait déjà, on la remplace (supprime l'ancienne)
    if (cmd.preuve_livraison_filename) {
      deletePreuveLivraisonFile(cmd.preuve_livraison_filename, cmd.preuve_livraison_storage);
    }

    const saved = await savePreuveLivraison(req.file, req.params.id);
    // Toujours stocker en base64 dans la DB (survit aux redémarrages Render)
    const base64data = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
    const row = await db.run(
      `UPDATE commandes SET preuve_livraison_filename=$1, preuve_livraison_url=$2, preuve_livraison_mime=$3,
        preuve_livraison_taille=$4, preuve_livraison_storage=$5, preuve_livraison_uploaded_at=NOW(),
        preuve_livraison_data=$6, updated_at=NOW()
       WHERE id=$7 RETURNING *`,
      [saved.filename, saved.url, saved.mime, saved.taille, saved.storage, base64data, req.params.id]
    );
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Bon de livraison du reliquat (PDF ou photo) — stocké en base64 (Render-safe).
router.post('/commandes/:id/reliquat-bl', uploadPreuveLivraison.single('fichier'), async (req, res) => {
  try {
    const cmd = await db.get('SELECT id FROM commandes WHERE id=$1', [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    if (!req.file) return res.status(400).json({ error: 'Aucun fichier reçu' });
    const base64data = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
    const row = await db.run(
      `UPDATE commandes SET reliquat_bl_filename=$1, reliquat_bl_mime=$2, reliquat_bl_data=$3,
        reliquat_bl_uploaded_at=NOW(), updated_at=NOW() WHERE id=$4 RETURNING id, reliquat_bl_filename, reliquat_bl_mime, reliquat_bl_data`,
      [req.file.originalname || 'BL', req.file.mimetype, base64data, req.params.id]
    );
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.delete('/commandes/:id/reliquat-bl', async (req, res) => {
  try {
    const row = await db.run(
      `UPDATE commandes SET reliquat_bl_filename=NULL, reliquat_bl_mime=NULL, reliquat_bl_data=NULL,
        reliquat_bl_uploaded_at=NULL, updated_at=NOW() WHERE id=$1 RETURNING id`, [req.params.id]);
    if (!row) return res.status(404).json({ error: 'Commande introuvable' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.delete('/commandes/:id/preuve-livraison', async (req, res) => {
  try {
    const cmd = await db.get('SELECT * FROM commandes WHERE id=$1', [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    if (cmd.preuve_livraison_filename) {
      deletePreuveLivraisonFile(cmd.preuve_livraison_filename, cmd.preuve_livraison_storage);
    }
    const row = await db.run(
      `UPDATE commandes SET preuve_livraison_filename=NULL, preuve_livraison_url=NULL, preuve_livraison_mime=NULL,
        preuve_livraison_taille=NULL, preuve_livraison_storage=NULL, preuve_livraison_uploaded_at=NULL, updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [req.params.id]
    );
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Lookup d'un bon de commande VosFactures par numéro (client_order ou stock)
// Retourne le détail complet : distributeur, modèle, accessoires catégorisés avec quantités,
// date, numéro, n° de série — prêt à pré-remplir la fiche commande.
router.get('/vosfactures/bdc-lookup', async (req, res) => {
  try {
    const numero = (req.query.numero || '').trim();
    if (!numero) return res.status(400).json({ error: 'Paramètre numero requis' });
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT) {
      return res.json({ configured: false });
    }
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params:  { api_token: process.env.VOSFACTURES_API_TOKEN }
    });

    // Normalisation souple (ignore espaces, tirets, points, slashes)
    const normalise = s => String(s||'').toLowerCase().replace(/[\s\-\/\.]+/g,'');
    const numNorm = normalise(numero);
    const debug = req.query.debug === '1';
    let inv = null;
    const candidats = [];
    const pousser = (data) => { if (Array.isArray(data)) for (const d of data) candidats.push(d); };

    // IMPORTANT : deux pièges VosFactures confirmés empiriquement :
    //  1) l'index /invoices.json filtre par PÉRIODE par défaut (documents récents) → un
    //     document ancien (ex. 2021) n'est jamais renvoyé sans period=all.
    //  2) le filtre `number` est EXACT sur le slash (mais insensible à la casse) : les
    //     anciens BDC sont stockés "D/0151" alors que les récents sont "D0931". On teste
    //     donc les variantes de format (tel quel / sans slash / slash après le préfixe).
    const variantes = new Set();
    const brut = numero.trim();
    variantes.add(brut);
    variantes.add(brut.replace(/[\s\/]+/g, ''));               // sans slash : D0151
    const mPref = brut.match(/^([A-Za-z]+)[\s\/]*(\d.*)$/);     // slash après préfixe : D/0151
    if (mPref) variantes.add(mPref[1] + '/' + mPref[2].replace(/[\s\/]+/g, ''));
    for (const v of variantes) {
      try { const { data } = await vfApi.get('/invoices.json', { params: { number: v, period: 'all', per_page: 20 } }); pousser(data); } catch(_) {}
    }
    // Filet de sécurité : recherche texte large seulement si aucune variante n'a matché
    // exactement (la correspondance stricte plus bas évite les faux positifs).
    if (!candidats.some(d => normalise(d.number) === numNorm)) {
      try { const { data } = await vfApi.get('/invoices.json', { params: { search_text: brut, period: 'all', per_page: 50 } }); pousser(data); } catch(_) {}
    }

    // Correspondance STRICTE sur le numéro normalisé (évite les faux positifs type "0151").
    inv = candidats.find(d => normalise(d.number) === numNorm)
       || (numNorm.length >= 4 ? candidats.find(d => normalise(d.number).includes(numNorm)) : null)
       || null;

    if (debug) {
      let docParId = null;
      if (req.query.vfid) {
        try { const { data } = await vfApi.get(`/invoices/${req.query.vfid}.json`); docParId = { number: data.number, kind: data.kind, id: data.id, issue_date: data.issue_date }; }
        catch (e) { docParId = { erreur: e.response?.status || e.message }; }
      }
      return res.json({ configured: true, found: !!inv, numNorm, doc_par_id: docParId, nb_candidats: candidats.length, candidats: candidats.slice(0, 60).map(d => ({ number: d.number, kind: d.kind, id: d.id, date: d.issue_date })) });
    }
    if (!inv) return res.json({ configured: true, found: false });

    const { data: detail } = await vfApi.get(`/invoices/${inv.id}.json`);
    const positions = detail.positions || detail.invoice_items || [];

    // Règles d'exclusion : retirer les frais génériques, mais garder les deux exceptions explicites
    const GARDER_EXPLICITES = [
      /frais\s*d['']?envoi\s*et\s*retour\s*-\s*tests?\s*recharges?\s*2?\s*batteries?/i,
      /frais\s*d['']?envois?\s*-\s*transfert\s*transporteurs?/i,
    ];
    function estExclue(nom) {
      if (GARDER_EXPLICITES.some(re => re.test(nom))) return false;
      if (/frais\s*d['']?envoi/i.test(nom)) return true;
      if (/frais\s*d['']?exp[eé]dition/i.test(nom)) return true;
      return false;
    }

    const CATEGORIES_ACCESSOIRES = [
      { label: 'Frais & services',          re: /\bfrais|transport|\bport\b|\btest|retour\b|main[\s-]?d['']?œuvre|forfait/i },
      { label: 'Chargeurs',                 re: /\bchargeur/i },
      { label: 'Moteurs',                   re: /\bmoteur/i },
      { label: 'Supports',                  re: /\bsupport/i },
      { label: 'Roues & freins',            re: /\broue|pneu|frein/i },
      { label: 'Commande & électronique',   re: /\bmanette|joystick|boitier|bo[iî]tier|câble|carte\s*électronique|écran|module/i },
      { label: 'Confort & assise',          re: /\bcoussin|housse|dossier|accoudoir|assise|repose[-\s]?jambe|repose[-\s]?pied|repose[-\s]?t[êe]te/i },
      { label: 'Batteries',                 re: /\bbatterie/i },
    ];
    function categoriser(nom) {
      for (const c of CATEGORIES_ACCESSOIRES) if (c.re.test(nom)) return c.label;
      return 'Autres pièces';
    }

    const ligneFauteuil = positions.find(p => /eloflex/i.test(p.name || ''))
      || positions.find(p => !estExclue(p.name || '') && parseFloat(p.total_price_gross || p.price_net || p.price || 0) > 0)
      || null;

    const modele   = ligneFauteuil?.name?.trim() || null;
    const quantite = ligneFauteuil ? (parseInt(ligneFauteuil.quantity) || 1) : null;

    // Lignes structurées : chaque position = {designation, reference, quantite}
    const lignes = [];
    // Ligne fauteuil en premier si trouvée
    const prixLigne = (p) => parseFloat(p.total_price_net != null ? p.total_price_net : ((parseFloat(p.price_net || p.price || 0)) * (parseInt(p.quantity) || 1))) || 0;
    if (ligneFauteuil) {
      lignes.push({
        designation: ligneFauteuil.name?.trim() || '',
        reference: ligneFauteuil.product_code || ligneFauteuil.code || null,
        quantite: parseInt(ligneFauteuil.quantity) || 1,
        prix: prixLigne(ligneFauteuil),
      });
    }
    for (const p of positions) {
      if (p === ligneFauteuil) continue;
      const nom = (p.name || '').trim();
      if (!nom || estExclue(nom)) continue;
      lignes.push({
        designation: nom,
        designation_en: (p.supplier_code || '').trim() || nom, // Réf. fournisseur pour mode EN
        reference: p.product_code || p.code || null,
        quantite: parseInt(p.quantity) || 1,
        prix: prixLigne(p),
      });
    }
    const total_ht = parseFloat(detail.price_net != null ? detail.price_net : lignes.reduce((s, l) => s + (l.prix || 0), 0)) || 0;

    const texteComplet = [detail.description || '', ...positions.map(p => [p.name || '', p.description || ''].join(' '))].join(' ');
    const SERIE_RE = /\b(EL\d{6,}|A\d{2}L?\d{10,}|DE\d{2,}L?\d{10,}|T\d{2}\d{8,}|A\d{12,})\b/gi;
    const mSerie = texteComplet.match(SERIE_RE);

    // Détection automatique modèle de démo / prêt d'essai
    const modeleDemo = /offre\s*d['']?essai|pret\s*(long\s*terme|court)|pr[êe]t\s*(long|court|d['']?essai)|d[ée]mo(?:nstration)?|essai\s*\d+\s*jours/i.test(texteComplet);

    res.json({
      configured: true, found: true,
      vf_id:         inv.id,
      numero:        detail.number || inv.number,  // numéro exact tel que dans VosFactures
      date_commande: (detail.issue_date || detail.sell_date || '').slice(0, 10) || null,
      distributeur:  detail.buyer_name || inv.buyer_name || null,
      modele, quantite, lignes, total_ht,
      num_serie: mSerie ? mSerie[0].trim() : null,
      kind: detail.kind || inv.kind,
      modele_demo: modeleDemo,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Email demande de confirmation BDC au distributeur ──────────────
router.post('/commandes/:id/email-confirmation', adminOrOp, async (req, res) => {
  try {
    const params = {}; const prows = await db.all('SELECT cle, valeur FROM parametres');
    prows.forEach(r => params[r.cle] = r.valeur);
    const cmd = await db.get(`SELECT cmd.*, c.nom AS client_nom, c.email AS client_email
      FROM commandes cmd JOIN clients c ON c.id=cmd.client_id WHERE cmd.id=$1`, [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    if (!cmd.client_email) return res.json({ ok: false, reason: `Pas d'email pour ${cmd.distributeur_nom}` });

    // Token de confirmation (déterministe, pas de stockage)
    const crypto = require('crypto');
    const token = crypto.createHash('sha256').update(`${cmd.id}-eloflex-confirm-2026`).digest('hex').slice(0, 20);
    const baseUrl = process.env.APP_URL || 'https://sav-eloflex.onrender.com';
    const confirmUrl = `${baseUrl}/api/confirmer-commande/${cmd.id}/${token}`;

    // Type de commande
    const types = [cmd.type_fauteuil_neuf && '🆕 Fauteuil Neuf', cmd.type_fauteuil_demo && '🔄 Fauteuil Démo', cmd.type_pieces && '📦 Pièces détachées'].filter(Boolean).join(', ');

    await sendBrevoMail({
      from: params.email_from || 'sav@eloflex.fr', to: cmd.client_email,
      cc: params.email_cc_sav || 'sav@eloflex.fr',
      subject: `[Eloflex] Confirmation de commande ${cmd.bdc || '#' + cmd.id}`,
      html: `<div style="font-family:sans-serif;max-width:580px;color:#222;margin:0 auto">
        <div style="background:#1a3a5c;padding:20px 24px;border-radius:8px 8px 0 0">
          <h2 style="color:#fff;margin:0;font-size:18px;font-weight:600">Eloflex France — Confirmation de commande</h2>
        </div>
        <div style="background:#fff;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:24px">
          <p style="margin:0 0 12px">Bonjour,</p>
          <p style="margin:0 0 16px">Nous avons bien reçu votre commande du <strong>${cmd.date_commande ? new Date(cmd.date_commande).toLocaleDateString('fr-FR') : '—'}</strong>.</p>
          <table style="border-collapse:collapse;width:100%;font-size:13px;margin:0 0 20px;border:1px solid #e5e7eb;border-radius:6px;overflow:hidden">
            <tr style="background:#f8f9fa"><td style="padding:9px 14px;font-weight:600;color:#555;width:170px;border-bottom:1px solid #e5e7eb">Référence Eloflex</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb"><strong>${cmd.bdc || '—'}</strong></td></tr>
            ${cmd.num_commande_distrib ? `<tr><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">Votre référence</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb"><strong>${cmd.num_commande_distrib}</strong></td></tr>` : ''}
            ${types ? `<tr style="background:#f8f9fa"><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">Type</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb">${types}</td></tr>` : ''}
            ${cmd.modele ? `<tr><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">Article(s)</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb">${cmd.modele}</td></tr>` : ''}
            ${cmd.groupe ? `<tr style="background:#f8f9fa"><td style="padding:9px 14px;font-weight:600;color:#555">Groupe</td><td style="padding:9px 14px">${cmd.groupe}</td></tr>` : ''}
          </table>
          <p style="margin:0 0 20px">Pourriez-vous <strong>confirmer votre bon de commande</strong> afin que nous puissions procéder à la préparation ?</p>
          <div style="text-align:center;margin:24px 0">
            <a href="${confirmUrl}" style="display:inline-block;background:#1a3a5c;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:15px;font-weight:600">✓ Confirmer ma commande</a>
          </div>
          <p style="margin:0 0 4px;font-size:12px;color:#888">Ou confirmez par retour de mail à : <a href="mailto:${params.email_smtp_user}" style="color:#1a3a5c">${params.email_smtp_user}</a></p>
          <p style="margin:20px 0 0;font-size:12px;color:#aaa;border-top:1px solid #f0f0f0;padding-top:16px">Eloflex France — Service commercial<br>Cet email a été envoyé automatiquement depuis le système de gestion SAV.</p>
        </div>
      </div>`
    });
    await db.run(`UPDATE commandes SET statut='En attente confirmation', updated_at=NOW() WHERE id=$1`, [req.params.id]);
    res.json({ ok: true, to: cmd.client_email });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Lien de confirmation BDC par clic (depuis email distributeur) ──
router.get('/confirmer-commande/:id/:token', async (req, res) => {
  try {
    const crypto = require('crypto');
    const expected = crypto.createHash('sha256').update(`${req.params.id}-eloflex-confirm-2026`).digest('hex').slice(0, 20);
    if (req.params.token !== expected) return res.status(403).send('<h2>Lien invalide ou expiré.</h2>');
    const cmd = await db.get('SELECT id, bdc, distributeur_nom, confirmation_recue FROM commandes WHERE id=$1', [req.params.id]);
    if (!cmd) return res.status(404).send('<h2>Commande introuvable.</h2>');
    if (!cmd.confirmation_recue) {
      await db.run(`UPDATE commandes SET confirmation_recue=TRUE, confirmation_mode='mail', date_confirmation=$1, statut=CASE WHEN statut IN ('En attente confirmation','En préparation') THEN 'Auto' ELSE statut END, updated_at=NOW() WHERE id=$2`,
        [new Date().toISOString().slice(0,10), req.params.id]);
    }
    res.send(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Commande confirmée</title>
      <style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f5f7fa}
      .card{background:#fff;border-radius:12px;padding:40px 48px;text-align:center;max-width:480px;box-shadow:0 4px 24px rgba(0,0,0,.1)}
      h1{color:#1a3a5c;font-size:22px;margin:0 0 12px}.check{font-size:48px;margin-bottom:16px}p{color:#555;line-height:1.6}</style>
      </head><body><div class="card">
        <div class="check">✅</div>
        <h1>Commande confirmée !</h1>
        <p>Merci <strong>${cmd.distributeur_nom}</strong>, votre bon de commande <strong>${cmd.bdc || '#'+cmd.id}</strong> a bien été confirmé.</p>
        <p style="font-size:13px;color:#888;margin-top:20px">Équipe Eloflex France — nous allons procéder à la préparation.</p>
      </div></body></html>`);
  } catch(e) { res.status(500).send(`<h2>Erreur : ${e.message}</h2>`); }
});

// ── Génération d'une facture dans VosFactures ──────────────────────
router.post('/commandes/:id/generer-facture', adminOrOp, async (req, res) => {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT)
      return res.json({ ok: false, reason: 'VosFactures non configuré' });
    const cmd = await db.get(`
      SELECT cmd.*, c.nom AS client_nom, c.vf_id AS client_vf_id,
             cf.id AS facturation_local_id, cf.nom AS facturation_nom, cf.vf_id AS facturation_vf_id
      FROM commandes cmd
      JOIN clients c ON c.id = cmd.client_id
      LEFT JOIN clients cf ON cf.id = c.entite_facturation_id
      WHERE cmd.id=$1`, [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    const lignes = await db.all('SELECT * FROM commandes_lignes WHERE commande_id=$1 ORDER BY ordre, id', [req.params.id]);
    const axios = require('axios');
    const vfApi = axios.create({ baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' }, params: { api_token: process.env.VOSFACTURES_API_TOKEN } });

    // Si une entité de facturation est définie sur la fiche du distributeur,
    // c'est elle qui doit être facturée (acheteur légal) — pas le distributeur.
    const facturerEntite = !!cmd.facturation_local_id;
    const buyerVfId = facturerEntite ? cmd.facturation_vf_id : cmd.client_vf_id;
    const buyerName = facturerEntite ? cmd.facturation_nom : cmd.client_nom;

    let buyer = null;
    if (!buyerVfId) {
      // Pas de vf_id connu localement : on retombe sur la recherche par nom (comportement d'origine)
      const { data: buyers } = await vfApi.get('/clients.json', { params: { name: buyerName, per_page: 5 } });
      buyer = Array.isArray(buyers) ? buyers.find(b => b.name?.toLowerCase().includes(buyerName.toLowerCase().slice(0, 8))) : null;
    }

    const positions = (lignes.length ? lignes : [{ designation: cmd.modele || 'Commande', quantite: cmd.quantite || 1, reference: cmd.bdc }])
      .map(l => ({ name: l.designation, quantity: String(l.quantite || 1), price_net: '0.00', tax: '20' }));
    const today = new Date().toISOString().slice(0, 10);

    const descriptionParts = [];
    if (cmd.bdc) descriptionParts.push(`Commande ${cmd.bdc}${cmd.num_commande_distrib ? ' / ' + cmd.num_commande_distrib : ''}`);
    if (facturerEntite) descriptionParts.push(`Distributeur (livraison) : ${cmd.distributeur_nom}`);

    const payload = {
      invoice: {
        kind: 'vat', sell_date: cmd.date_livraison || today, issue_date: today,
        ...(buyerVfId ? { client_id: buyerVfId } : (buyer?.id ? { client_id: buyer.id } : { buyer_name: buyerName })),
        positions,
        ...(descriptionParts.length ? { description: descriptionParts.join(' — ') } : {})
      }
    };
    let invData;
    try {
      const { data } = await vfApi.post('/invoices.json', payload);
      invData = data;
    } catch(vfErr) {
      const vfMsg = vfErr.response?.data
        ? (typeof vfErr.response.data === 'string' ? vfErr.response.data : JSON.stringify(vfErr.response.data))
        : vfErr.message;
      return res.status(422).json({ error: `VosFactures : ${vfMsg}` });
    }
    if (!invData?.id) return res.json({ ok: false, reason: 'VosFactures n\'a pas retourné d\'identifiant' });
    await db.run('UPDATE commandes SET vf_invoice_id=$1, num_facture=$2, statut=\'Facturé\', updated_at=NOW() WHERE id=$3',
      [invData.id, invData.number || String(invData.id), req.params.id]);
    res.json({ ok: true, invoice_id: invData.id, numero: invData.number, facture_a: buyerName,
      url: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr/invoices/${invData.id}` });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Création d'un BL (bordereau de livraison) dans VosFactures ─────
router.post('/commandes/:id/creer-bl', adminOrOp, async (req, res) => {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT)
      return res.json({ ok: false, reason: 'VosFactures non configuré' });
    const cmd = await db.get(`SELECT cmd.*, c.nom AS client_nom FROM commandes cmd
      JOIN clients c ON c.id=cmd.client_id WHERE cmd.id=$1`, [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    const lignes = await db.all('SELECT * FROM commandes_lignes WHERE commande_id=$1 ORDER BY ordre, id', [req.params.id]);
    const axios = require('axios');
    const vfApi = axios.create({ baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN } });

    // Chercher le client dans VF
    const { data: buyers } = await vfApi.get('/clients.json', { params: { name: cmd.distributeur_nom, per_page: 5 } });
    const buyer = Array.isArray(buyers) && buyers.length ? buyers[0] : null;

    const positions = (lignes.length ? lignes : [{ designation: cmd.modele || 'Article', quantite: cmd.quantite || 1 }])
      .map(l => ({
        name: l.designation,
        quantity: String(parseInt(l.quantite) || 1),
        price_net: '0.00',
        price_gross: '0.00',
        total_price_net: '0.00',
        total_price_gross: '0.00',
        tax: 'disabled'
      }));

    const today = new Date().toISOString().slice(0, 10);
    const payload = {
      invoice: {
        kind: 'other',
        issue_date: today,
        sell_date: today,
        name: `Bon de livraison`,
        buyer_name: cmd.distributeur_nom,
        positions,
        description: `BDC : ${cmd.bdc || '#' + cmd.id}${cmd.num_commande_distrib ? ' / ' + cmd.num_commande_distrib : ''}`
      }
    };

    let blData;
    try {
      const { data } = await vfApi.post('/invoices.json', payload);
      blData = data;
    } catch(vfErr) {
      // Extraire le message d'erreur VosFactures pour le renvoyer clairement
      const vfMsg = vfErr.response?.data
        ? (typeof vfErr.response.data === 'string' ? vfErr.response.data : JSON.stringify(vfErr.response.data))
        : vfErr.message;
      return res.status(422).json({ error: `VosFactures : ${vfMsg}` });
    }

    if (!blData?.id) return res.json({ ok: false, reason: 'VosFactures n\'a pas retourné d\'identifiant' });
    await db.run('UPDATE commandes SET num_bordereau=$1, updated_at=NOW() WHERE id=$2',
      [blData.number || String(blData.id), req.params.id]);
    res.json({ ok: true, bl_id: blData.id, numero: blData.number, url: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr/invoices/${blData.id}` });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Migration ponctuelle : commandes antérieures à juin 2026 → Facturé ──
router.post('/commandes/migration-facture-historique', adminOnly, async (req, res) => {
  try {
    const result = await db.run(`
      UPDATE commandes
      SET statut = 'Facturé', updated_at = NOW()
      WHERE statut NOT IN ('Annulé', 'Facturé')
        AND (
          (date_commande IS NOT NULL AND date_commande::date < '2026-06-01')
          OR (date_commande IS NULL AND annee_onglet IS NOT NULL AND annee_onglet < 2026)
        )
    `);
    const count = await db.get(`
      SELECT COUNT(*)::int AS n FROM commandes
      WHERE statut = 'Facturé'
        AND updated_at > NOW() - INTERVAL '10 seconds'
    `);
    res.json({ ok: true, mises_a_jour: count?.n || 0 });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Email confirmation expédition ──────────────────────────────────
router.post('/commandes/:id/email-expedition', adminOrOp, async (req, res) => {
  try {
    const params = {};
    const prows = await db.all('SELECT cle, valeur FROM parametres');
    prows.forEach(r => params[r.cle] = r.valeur);
    if (params.email_notifications !== '1') return res.json({ ok: false, reason: 'Notifications email désactivées dans Paramètres' });
    if (!process.env.BREVO_API_KEY) return res.json({ ok: false, reason: 'Clé API Brevo manquante (BREVO_API_KEY)' });
    const cmd = await db.get(`SELECT cmd.*, c.nom AS client_nom, c.email AS client_email
      FROM commandes cmd JOIN clients c ON c.id=cmd.client_id WHERE cmd.id=$1`, [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    if (!cmd.client_email) return res.json({ ok: false, reason: `Pas d'adresse email pour ${cmd.distributeur_nom}` });
    if (!cmd.num_suivi) return res.json({ ok: false, reason: 'Numéro de suivi manquant' });

    const liens = { 'Chronopost':`https://www.chronopost.fr/tracking-no-cms/suivi-page?listeNumerosLT=${cmd.num_suivi}`,
      'Colissimo':`https://www.laposte.fr/outils/suivre-vos-envois?code=${cmd.num_suivi}`,
      'DB Schenker':`https://www.dbschenker.com/track/${cmd.num_suivi}`, 'UPS':`https://www.ups.com/track?tracknum=${cmd.num_suivi}` };
    const lienSuivi = liens[cmd.transporteur]||'';
    const articlesList = cmd.modele||(cmd.accessoire||'').split('\n').slice(0,3).join(', ');
    const types = [cmd.type_fauteuil_neuf && '🆕 Fauteuil Neuf', cmd.type_fauteuil_demo && '🔄 Fauteuil Démo', cmd.type_pieces && '📦 Pièces détachées'].filter(Boolean).join(', ');

    // Envoi via l'API Brevo (le SMTP est refusé depuis Render)
    await sendBrevoMail({
      from: params.email_from || 'sav@eloflex.fr', fromName: 'Eloflex France', to: cmd.client_email,
      subject: `[Eloflex] Expédition de votre commande ${cmd.bdc||'#'+cmd.id}`,
      cc: 'sav@eloflex.fr',
      html: `<div style="font-family:sans-serif;max-width:580px;color:#222;margin:0 auto">
        <div style="background:#1a3a5c;padding:20px 24px;border-radius:8px 8px 0 0">
          <h2 style="color:#fff;margin:0;font-size:18px;font-weight:600">Eloflex France — Votre commande est en route !</h2>
        </div>
        <div style="background:#fff;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:24px">
          <table style="border-collapse:collapse;width:100%;font-size:13px;margin:0 0 20px;border:1px solid #e5e7eb;border-radius:6px;overflow:hidden">
            <tr style="background:#f8f9fa"><td style="padding:9px 14px;font-weight:600;color:#555;width:170px;border-bottom:1px solid #e5e7eb">Distributeur</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb">${cmd.distributeur_nom}</td></tr>
            ${cmd.groupe ? `<tr><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">Groupe</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb">${cmd.groupe}</td></tr>` : ''}
            <tr style="background:#f8f9fa"><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">Référence Eloflex</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb"><strong>${cmd.bdc||'—'}</strong></td></tr>
            ${cmd.num_commande_distrib ? `<tr><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">Votre référence</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb">${cmd.num_commande_distrib}</td></tr>` : ''}
            ${types ? `<tr style="background:#f8f9fa"><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">Type</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb">${types}</td></tr>` : ''}
            ${articlesList ? `<tr><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">Article(s)</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb">${articlesList}</td></tr>` : ''}
            ${cmd.num_serie ? `<tr style="background:#f8f9fa"><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">N° série</td><td style="padding:9px 14px;font-family:monospace;border-bottom:1px solid #e5e7eb"><strong>${cmd.num_serie}</strong></td></tr>` : ''}
            <tr${cmd.num_serie?'':' style="background:#f8f9fa"'}><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">Transporteur</td><td style="padding:9px 14px;border-bottom:1px solid #e5e7eb">${cmd.transporteur||'—'}</td></tr>
            <tr style="background:#f8f9fa"><td style="padding:9px 14px;font-weight:600;color:#555;border-bottom:1px solid #e5e7eb">N° suivi</td><td style="padding:9px 14px;font-family:monospace;border-bottom:1px solid #e5e7eb"><strong>${cmd.num_suivi}</strong></td></tr>
            ${cmd.num_bordereau ? `<tr><td style="padding:9px 14px;font-weight:600;color:#555">N° bordereau</td><td style="padding:9px 14px;font-family:monospace">${cmd.num_bordereau}</td></tr>` : ''}
          </table>
          ${lienSuivi ? `<div style="text-align:center;margin:24px 0"><a href="${lienSuivi}" style="display:inline-block;background:#1a3a5c;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:15px;font-weight:600">Suivre mon colis →</a></div>` : ''}
          ${cmd.client_final ? `<p style="margin:0 0 16px;font-size:13px;color:#555;background:#f8f9fa;padding:10px 14px;border-radius:6px;border-left:3px solid #1a3a5c"><strong>Client final :</strong> ${cmd.client_final}</p>` : ''}
          <p style="margin:20px 0 0;font-size:12px;color:#aaa;border-top:1px solid #f0f0f0;padding-top:16px">Eloflex France — Service commercial<br>Pour toute question, répondez à cet email.</p>
        </div>
      </div>`
    });
    res.json({ ok:true, to:cmd.client_email });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Migration N° suivi : déplace les valeurs texte vers informations/num_retour ──
router.post('/commandes/fix-suivi', adminOnly, async (req, res) => {
  try {
    const rows = await db.all(`SELECT id, num_suivi, num_retour, informations FROM commandes
      WHERE num_suivi IS NOT NULL
        AND (LENGTH(REGEXP_REPLACE(num_suivi,'\\s+','','g')) < 8
             OR NOT (REGEXP_REPLACE(num_suivi,'\\s+','','g') ~ '[0-9]'))`);
    let migres = 0;
    for (const r of rows) {
      const note = r.num_suivi.trim();
      const isRetour = /retour|suède|suede|sweden/i.test(note);
      if (isRetour && !r.num_retour) {
        await db.run('UPDATE commandes SET num_suivi=NULL, num_retour=$1 WHERE id=$2', [note, r.id]);
      } else {
        const info = r.informations ? `${r.informations}\n[suivi] ${note}` : `[suivi] ${note}`;
        await db.run('UPDATE commandes SET num_suivi=NULL, informations=$1 WHERE id=$2', [info, r.id]);
      }
      migres++;
    }
    res.json({ ok:true, migres, detail:`${migres} valeur(s) migrée(s)` });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Sync paiement via URL navigateur (pas besoin d'UI) ──────────
router.get('/paiement-vf/sync', adminOnly, async (req, res) => {
  const numFacture = req.query.num;
  const vfIdDirect = req.query.vfid;
  if (!numFacture && !vfIdDirect) return res.json({ error: 'Paramètre ?num=NUMERO ou ?vfid=ID requis' });
  try {
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    let vfId = vfIdDirect ? parseInt(vfIdDirect) : null;
    let matchedNumber = numFacture;
    // Si pas d'ID direct, chercher par numéro
    if (!vfId && numFacture) {
      const norm = s => String(s||'').toLowerCase().replace(/[\s\-\/\.]+/g,'');
      const n = norm(numFacture);
      for (const kind of ['vat','receipt','proforma']) {
        try {
          const { data } = await vfApi.get('/invoices.json', { params: { number: numFacture, kind, per_page: 10 } });
          if (Array.isArray(data) && data.length) {
            const inv = data.find(d => norm(d.number) === n || norm(d.number).endsWith(n) || String(d.id) === numFacture);
            if (inv) { vfId = inv.id; matchedNumber = inv.number; break; }
          }
        } catch(_) {}
      }
      // Fallback search_text
      if (!vfId) {
        const { data } = await vfApi.get('/invoices.json', { params: { search_text: numFacture, per_page: 20 } });
        if (Array.isArray(data)) {
          const norm = s => String(s||'').toLowerCase().replace(/[\s\-\/\.]+/g,'');
          const n = norm(numFacture);
          const inv = data.find(d => norm(d.number) === n || norm(d.number).endsWith(n));
          if (inv) { vfId = inv.id; matchedNumber = inv.number; }
        }
      }
    }
    if (!vfId) return res.json({ ok: false, reason: `Facture "${numFacture}" introuvable`, tip: 'Essayez avec ?vfid=534309345' });
    // Récupérer le détail
    const { data: detail } = await vfApi.get(`/invoices/${vfId}.json`);
    const raw = {
      number: detail.number, payment_status: detail.payment_status,
      status: detail.status, paid_date: detail.paid_date,
      payment_to: detail.payment_to, paid_sum: detail.paid_sum, paid: detail.paid
    };
    const isPaid = detail.payment_status === 'paid' || !!detail.paid_date || detail.paid === true || detail.paid_sum >= detail.price_gross_total;
    const today = new Date().toISOString().slice(0,10);
    const paymentTo = (detail.payment_to||'').slice(0,10);
    const isOverdue = paymentTo && paymentTo < today && !isPaid;
    const statut = isPaid ? 'paye' : isOverdue ? 'impaye' : 'en_attente';
    // Mettre à jour toutes les commandes avec ce numéro de facture
    const updated = await db.run(
      'UPDATE commandes SET facture_paiement_statut=$1, facture_date_echeance=$2, facture_vf_id=$3 WHERE num_facture=$4 OR num_facture=$5',
      [statut, paymentTo||null, vfId, numFacture, matchedNumber]
    );
    res.json({ ok: true, vfId, matchedNumber, statut, isPaid, raw });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Sync paiements GLOBALE via URL navigateur ────────────────────
router.get('/paiement-vf/sync-all', adminOnly, async (req, res) => {
  try {
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    const norm = s => String(s||'').toLowerCase().replace(/[\s\-\/\.]+/g,'');
    const commandes = await db.all(`
      SELECT id, num_facture, facture_vf_id
      FROM commandes
      WHERE num_facture IS NOT NULL AND num_facture != ''
      ORDER BY id DESC LIMIT 300
    `);
    let updated = 0, skipped = 0, errors = 0;
    const results = [];
    for (const cmd of commandes) {
      try {
        let vfId = cmd.facture_vf_id;
        if (!vfId) {
          const n = norm(cmd.num_facture);
          for (const kind of ['vat','receipt','proforma']) {
            try {
              const { data } = await vfApi.get('/invoices.json', { params: { number: cmd.num_facture, kind, per_page: 10 } });
              if (Array.isArray(data) && data.length) {
                const inv = data.find(d => norm(d.number) === n || norm(d.number).endsWith(n));
                if (inv) { vfId = inv.id; break; }
              }
            } catch(_) {}
          }
        }
        if (!vfId) { skipped++; continue; }
        const { data: detail } = await vfApi.get(`/invoices/${vfId}.json`);
        const isPaid = detail.payment_status === 'paid' || !!detail.paid_date || detail.paid === true;
        const today = new Date().toISOString().slice(0,10);
        const paymentTo = (detail.payment_to||'').slice(0,10);
        const isOverdue = paymentTo && paymentTo < today && !isPaid;
        const statut = isPaid ? 'paye' : isOverdue ? 'impaye' : 'en_attente';
        await db.run('UPDATE commandes SET facture_paiement_statut=$1, facture_date_echeance=$2, facture_vf_id=$3 WHERE id=$4',
          [statut, paymentTo||null, vfId, cmd.id]);
        results.push({ num: cmd.num_facture, statut });
        updated++;
        await new Promise(r => setTimeout(r, 150));
      } catch(e) { errors++; }
    }
    res.json({ ok: true, total: commandes.length, updated, skipped, errors, results });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── Sync paiements automatique (appelée par cron 6h) ─────────────
async function syncPaiementsAuto() {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN) return;
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    const norm = s => String(s||'').toLowerCase().replace(/[\s\-\/\.]+/g,'');
    const commandes = await db.all(`
      SELECT id, num_facture, facture_vf_id, facture_paiement_statut
      FROM commandes
      WHERE num_facture IS NOT NULL AND num_facture != ''
        AND (facture_paiement_statut IS NULL OR facture_paiement_statut NOT IN ('paye','payé','paid'))
      ORDER BY id DESC LIMIT 150
    `);
    let updated = 0;
    for (const cmd of commandes) {
      try {
        let vfId = cmd.facture_vf_id;
        if (!vfId) {
          const n = norm(cmd.num_facture);
          for (const kind of ['vat','receipt']) {
            try {
              const { data } = await vfApi.get('/invoices.json', { params: { number: cmd.num_facture, kind, per_page: 5 } });
              if (Array.isArray(data)) {
                const inv = data.find(d => norm(d.number) === n || norm(d.number).endsWith(n));
                if (inv) { vfId = inv.id; break; }
              }
            } catch(_) {}
          }
        }
        if (!vfId) continue;
        const { data: detail } = await vfApi.get(`/invoices/${vfId}.json`);
        const isPaid = detail.payment_status === 'paid' || !!detail.paid_date;
        const today = new Date().toISOString().slice(0,10);
        const paymentTo = (detail.payment_to||'').slice(0,10);
        const isOverdue = paymentTo && paymentTo < today && !isPaid;
        const statut = isPaid ? 'paye' : isOverdue ? 'impaye' : 'en_attente';
        await db.run('UPDATE commandes SET facture_paiement_statut=$1, facture_date_echeance=$2, facture_vf_id=$3 WHERE id=$4',
          [statut, paymentTo||null, vfId, cmd.id]);
        if (statut !== cmd.facture_paiement_statut) updated++;
        await new Promise(r => setTimeout(r, 200));
      } catch(_) {}
    }
    console.log(`[CRON PAIEMENTS] ${commandes.length} vérifiées, ${updated} mises à jour`);
  } catch(e) { console.error('[CRON PAIEMENTS ERR]', e.message); }
}

module.exports = router;

// ══════════════════════════════════════════════════════════════════
// ── NOTES INTERNES ───────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════

// GET notes d'une commande
router.get('/commandes/:id/notes', adminOrOp, async (req, res) => {
  try {
    const notes = await db.all(
      'SELECT * FROM commande_notes WHERE commande_id=$1 ORDER BY created_at ASC',
      [req.params.id]
    );
    res.json(notes);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// POST ajouter une note
router.post('/commandes/:id/notes', adminOrOp, async (req, res) => {
  try {
    const { texte } = req.body;
    if (!texte || !texte.trim()) return res.status(400).json({ error: 'Texte vide' });
    const user = res.locals.user;
    const note = await db.get(
      'INSERT INTO commande_notes (commande_id, user_id, user_nom, texte) VALUES ($1,$2,$3,$4) RETURNING *',
      [req.params.id, user.id, user.nom || user.email, texte.trim()]
    );
    res.json(note);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// DELETE une note (auteur ou admin)
router.delete('/commandes/:id/notes/:noteId', adminOrOp, async (req, res) => {
  try {
    const user = res.locals.user;
    const note = await db.get('SELECT * FROM commande_notes WHERE id=$1', [req.params.noteId]);
    if (!note) return res.status(404).json({ error: 'Note introuvable' });
    if (note.user_id !== user.id && user.role !== 'admin')
      return res.status(403).json({ error: 'Non autorisé' });
    await db.run('DELETE FROM commande_notes WHERE id=$1', [req.params.noteId]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// GET fil de discussions global (toutes commandes, récentes)
router.get('/notes/recent', adminOrOp, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit)||50;
    const notes = await db.all(`
      SELECT n.*, c.bdc, c.distributeur_nom, c.num_serie, c.statut,
             c.date_commande
      FROM commande_notes n
      LEFT JOIN commandes c ON c.id = n.commande_id
      ORDER BY n.created_at DESC
      LIMIT $1
    `, [limit]);
    res.json(notes);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Fil d'équipe (discussions / annonces internes) ─────────────────
async function _discOwnerOrAdmin(id, me) {
  const m = await db.get('SELECT user_id FROM discussion_messages WHERE id=$1', [id]);
  if (!m) return { err: 404 };
  if (m.user_id !== me.id && me.role !== 'admin') return { err: 403 };
  return { ok: true };
}

router.get('/discussions/fil', requireAuth, async (req, res) => {
  try {
    const archived = req.query.archived === '1';
    const me = req.session.user || {};
    const msgs = await db.all(
      'SELECT * FROM discussion_messages WHERE parent_id IS NULL AND archived=$1 ORDER BY pinned DESC, created_at DESC', [archived]
    );
    const replies = await db.all('SELECT * FROM discussion_messages WHERE parent_id IS NOT NULL ORDER BY created_at ASC');
    const reacts = await db.all('SELECT * FROM discussion_reactions');
    const byMsg = {};
    reacts.forEach(r => { (byMsg[r.message_id] = byMsg[r.message_id] || []).push(r); });
    const repByParent = {};
    replies.forEach(r => { (repByParent[r.parent_id] = repByParent[r.parent_id] || []).push({ ...r, can_edit: (r.user_id === me.id || me.role === 'admin') }); });
    const out = msgs.map(m => {
      const grouped = {};
      (byMsg[m.id] || []).forEach(r => { (grouped[r.emoji] = grouped[r.emoji] || []).push(r); });
      const reactions = Object.keys(grouped).map(emoji => ({
        emoji, count: grouped[emoji].length,
        users: grouped[emoji].map(x => x.user_nom),
        mine: grouped[emoji].some(x => x.user_id === me.id)
      }));
      return { ...m, reactions, replies: repByParent[m.id] || [], can_edit: (m.user_id === me.id || me.role === 'admin') };
    });
    res.json(out);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/discussions/fil', requireAuth, async (req, res) => {
  try {
    const me = req.session.user || {};
    const contenu = (req.body.contenu || '').trim();
    if (!contenu) return res.status(400).json({ error: 'Message vide' });
    let parentId = req.body.parent_id ? parseInt(req.body.parent_id) : null;
    if (parentId) {
      const parent = await db.get('SELECT id, parent_id FROM discussion_messages WHERE id=$1', [parentId]);
      if (!parent) return res.status(400).json({ error: 'Message parent introuvable' });
      if (parent.parent_id) parentId = parent.parent_id; // une seule profondeur : on rattache au message racine
    }
    const row = await db.get(
      'INSERT INTO discussion_messages (parent_id, user_id, user_nom, contenu) VALUES ($1,$2,$3,$4) RETURNING *',
      [parentId, me.id || null, me.nom || 'Utilisateur', contenu]
    );
    res.json({ ok: true, message: row });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/discussions/fil/:id', requireAuth, async (req, res) => {
  try {
    const me = req.session.user || {};
    const chk = await _discOwnerOrAdmin(req.params.id, me);
    if (chk.err) return res.status(chk.err).json({ error: chk.err === 404 ? 'Introuvable' : 'Non autorisé' });
    const contenu = (req.body.contenu || '').trim();
    if (!contenu) return res.status(400).json({ error: 'Message vide' });
    const row = await db.get('UPDATE discussion_messages SET contenu=$1, updated_at=NOW() WHERE id=$2 RETURNING *', [contenu, req.params.id]);
    res.json({ ok: true, message: row });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.delete('/discussions/fil/:id', requireAuth, async (req, res) => {
  try {
    const me = req.session.user || {};
    const chk = await _discOwnerOrAdmin(req.params.id, me);
    if (chk.err) return res.status(chk.err).json({ error: chk.err === 404 ? 'Introuvable' : 'Non autorisé' });
    // Supprime le message et ses éventuelles réponses
    await db.run('DELETE FROM discussion_messages WHERE id=$1 OR parent_id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/discussions/fil/:id/archive', requireAuth, async (req, res) => {
  try {
    const me = req.session.user || {};
    const chk = await _discOwnerOrAdmin(req.params.id, me);
    if (chk.err) return res.status(chk.err).json({ error: chk.err === 404 ? 'Introuvable' : 'Non autorisé' });
    await db.run('UPDATE discussion_messages SET archived=$1, updated_at=NOW() WHERE id=$2', [!!req.body.archived, req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/discussions/fil/:id/pin', requireAuth, async (req, res) => {
  try {
    const me = req.session.user || {};
    const chk = await _discOwnerOrAdmin(req.params.id, me);
    if (chk.err) return res.status(chk.err).json({ error: chk.err === 404 ? 'Introuvable' : 'Non autorisé' });
    await db.run('UPDATE discussion_messages SET pinned=$1, updated_at=NOW() WHERE id=$2', [!!req.body.pinned, req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Toggle réaction (tout utilisateur authentifié)
router.post('/discussions/fil/:id/reaction', requireAuth, async (req, res) => {
  try {
    const me = req.session.user || {};
    const emoji = (req.body.emoji || '').trim();
    if (!emoji) return res.status(400).json({ error: 'emoji requis' });
    const ex = await db.get('SELECT id FROM discussion_reactions WHERE message_id=$1 AND user_id=$2 AND emoji=$3', [req.params.id, me.id, emoji]);
    if (ex) await db.run('DELETE FROM discussion_reactions WHERE id=$1', [ex.id]);
    else await db.run('INSERT INTO discussion_reactions (message_id, user_id, user_nom, emoji) VALUES ($1,$2,$3,$4)', [req.params.id, me.id || null, me.nom || 'Utilisateur', emoji]);
    res.json({ ok: true, active: !ex });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// GET nombre de notes par commande (pour badges)
router.get('/notes/counts', adminOrOp, async (req, res) => {
  try {
    const rows = await db.all(
      'SELECT commande_id, COUNT(*) AS nb FROM commande_notes GROUP BY commande_id'
    );
    const map = {};
    rows.forEach(r => map[r.commande_id] = parseInt(r.nb));
    res.json(map);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Fin Notes ─────────────────────────────────────────────────────
module.exports.syncPaiementsAuto = syncPaiementsAuto;

// ── Sync paiement commande individuelle ──────────────────────────
router.post('/commandes/:id/sync-paiement', adminOrOp, async (req, res) => {
  try {
    const cmd = await db.get('SELECT id, num_facture, num_facture_pennylane, facture_vf_id FROM commandes WHERE id=$1', [req.params.id]);
    if (!cmd) return res.status(404).json({ error: 'Commande introuvable' });
    // Sans facture VosFactures mais avec une facture Pennylane → on interroge Pennylane.
    if (!cmd.num_facture && cmd.num_facture_pennylane) {
      if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ ok: false, reason: 'Pennylane non configuré' });
      const r = await require('../scripts/sync-pennylane').getPaiementFacturePennylane(cmd.num_facture_pennylane);
      if (!r.found) return res.json({ ok: false, reason: 'Facture "' + cmd.num_facture_pennylane + '" introuvable dans Pennylane' });
      await db.run('UPDATE commandes SET facture_paiement_statut=$1, facture_date_echeance=$2 WHERE id=$3', [r.statut, r.deadline || null, cmd.id]);
      console.log('[PAIEMENT PL]', cmd.num_facture_pennylane, JSON.stringify(r.raw), '->', r.statut);
      return res.json({ ok: true, source: 'pennylane', statut: r.statut, raw: r.raw });
    }
    if (!cmd.num_facture) return res.json({ ok: false, reason: 'Pas de numéro de facture' });
    if (!process.env.VOSFACTURES_API_TOKEN) return res.json({ ok: false, reason: 'VosFactures non configuré' });
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    let vfId = cmd.facture_vf_id;
    if (!vfId) {
      const norm = s => String(s||'').toLowerCase().replace(/[\s\-\/\.]+/g,'');
      const n = norm(cmd.num_facture);
      for (const kind of ['vat','receipt','proforma']) {
        try {
          const { data } = await vfApi.get('/invoices.json', { params: { number: cmd.num_facture, kind, per_page: 10 } });
          if (Array.isArray(data) && data.length) {
            const inv = data.find(d => norm(d.number) === n || norm(d.number).endsWith(n));
            if (inv) { vfId = inv.id; break; }
          }
        } catch(_) {}
      }
      if (!vfId) {
        try {
          const { data } = await vfApi.get('/invoices.json', { params: { search_text: cmd.num_facture, per_page: 20 } });
          if (Array.isArray(data)) {
            const norm = s => String(s||'').toLowerCase().replace(/[\s\-\/\.]+/g,'');
            const n = norm(cmd.num_facture);
            const inv = data.find(d => norm(d.number) === n || norm(d.number).endsWith(n));
            if (inv) vfId = inv.id;
          }
        } catch(_) {}
      }
    }
    if (!vfId) return res.json({ ok: false, reason: 'Facture "'+cmd.num_facture+'" introuvable dans VosFactures' });
    const { data: detail } = await vfApi.get('/invoices/'+vfId+'.json');
    const raw = { payment_status: detail.payment_status, status: detail.status, paid_date: detail.paid_date, payment_to: detail.payment_to, paid_sum: detail.paid_sum };
    const isPaid = detail.payment_status === 'paid' || !!detail.paid_date || detail.paid === true;
    const today = new Date().toISOString().slice(0,10);
    const paymentTo = (detail.payment_to||'').slice(0,10);
    const isOverdue = paymentTo && paymentTo < today && !isPaid;
    const statut = isPaid ? 'paye' : isOverdue ? 'impaye' : 'en_attente';
    await db.run('UPDATE commandes SET facture_paiement_statut=$1, facture_date_echeance=$2, facture_vf_id=$3 WHERE id=$4', [statut, paymentTo||null, vfId, cmd.id]);
    console.log('[PAIEMENT]', cmd.num_facture, 'vfId:', vfId, JSON.stringify(raw), '->', statut);
    res.json({ ok: true, vfId, statut, raw });
  } catch(e) { console.error('[PAIEMENT ERR]', e.message); res.status(500).json({ error: e.message }); }
});

// ── Balayage global des paiements Pennylane ──────────────────────
// Pour toutes les commandes facturées via Pennylane (num_facture_pennylane renseigné,
// pas de facture VosFactures) dont le paiement n'est pas encore confirmé « payé » :
// interroge Pennylane et met à jour facture_paiement_statut + date d'échéance.
router.post('/commandes/sync-paiements-pennylane', adminOrOp, async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) {
      return res.json({ ok: false, reason: 'Pennylane non configuré' });
    }
    const { getPaiementFacturePennylane } = require('../scripts/sync-pennylane');
    const lot = await db.all(`SELECT id, num_facture_pennylane FROM commandes
      WHERE num_facture_pennylane IS NOT NULL AND num_facture_pennylane <> ''
        AND (num_facture IS NULL OR num_facture = '')
        AND (facture_paiement_statut IS NULL OR facture_paiement_statut NOT IN ('paye','payé','paid'))
      ORDER BY id DESC`);
    let paye = 0, impaye = 0, attente = 0, introuvable = 0, erreurs = 0;
    for (const c of lot) {
      try {
        const r = await getPaiementFacturePennylane(c.num_facture_pennylane);
        if (!r.found) { introuvable++; continue; }
        await db.run('UPDATE commandes SET facture_paiement_statut=$1, facture_date_echeance=$2 WHERE id=$3', [r.statut, r.deadline || null, c.id]);
        if (r.statut === 'paye') paye++; else if (r.statut === 'impaye') impaye++; else attente++;
      } catch (e) { erreurs++; console.error('[PAIEMENT PL BATCH]', c.num_facture_pennylane, e.message); }
    }
    res.json({ ok: true, total: lot.length, paye, impaye, attente, introuvable, erreurs });
  } catch(e) { console.error('[PAIEMENT PL BATCH ERR]', e.message); res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════
// ── CLIENTS PENNYLANE SANS SIREN : recherche annuaire + export Excel
// ══════════════════════════════════════════════════════════════════
const PL_COMPANY_ID_SRV = process.env.PENNYLANE_COMPANY_ID || '22996810';

// Extrait un SIREN (9 chiffres) d'un objet customer Pennylane, quel que soit le nom du champ.
function _sirenDeCustomer(c) {
  const champs = [c.reg_no, c.registration_number, c.siren, c.siret, c.company_registration_number,
    c.legal_registration_number, c.registration_no, c.company_number];
  for (const v of champs) {
    const digits = String(v == null ? '' : v).replace(/\D/g, '');
    if (digits.length >= 9) return digits.slice(0, 9);
  }
  return '';
}
function _custNom(c) {
  return (c.name || c.company_name || c.reference
    || [c.first_name, c.last_name].filter(Boolean).join(' ')).trim();
}
function _custAdrObj(c) { return c.billing_address || c.address || c.headquarter_address || c || {}; }
function _custCP(c) { const a = _custAdrObj(c); return String(a.postal_code || a.zip_code || a.postcode || c.postal_code || '').trim(); }
function _custVille(c) { const a = _custAdrObj(c); return String(a.city || a.town || c.city || '').trim(); }
function _custAdresseLigne(c) {
  const a = _custAdrObj(c);
  const rue = a.address || a.street_address || a.line1 || [a.street_number, a.street].filter(Boolean).join(' ') || '';
  return [rue, [_custCP(c), _custVille(c)].filter(Boolean).join(' '), a.country || ''].filter(Boolean).join(', ').trim();
}
function _custTel(c) { return String(c.phone || c.phone_number || c.tel || (_custAdrObj(c).phone) || '').trim(); }
function _custMail(c) { return String(c.billing_email || c.email || c.emails && c.emails[0] || '').trim(); }
function _custTva(c) { return String(c.vat_number || c.intracom_vat || c.tva || '').trim(); }

// N° TVA intracommunautaire FR calculé depuis le SIREN : FR + clé(2) + SIREN.
function _tvaFrDeSiren(siren) {
  if (!/^\d{9}$/.test(siren)) return '';
  const cle = (12 + 3 * (parseInt(siren, 10) % 97)) % 97;
  return 'FR' + String(cle).padStart(2, '0') + siren;
}
function _normNom(s) {
  return String(s || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(SARL|SASU|SAS|EURL|SCI|EIRL|SA)\b/g, ' ') // formes juridiques seulement
    .replace(/[^A-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function _scoreNoms(a, b) {
  const ta = new Set(_normNom(a).split(' ').filter(Boolean));
  const tb = new Set(_normNom(b).split(' ').filter(Boolean));
  if (!ta.size || !tb.size) return 0;
  let inter = 0; ta.forEach(t => { if (tb.has(t)) inter++; });
  return Math.round((100 * inter) / Math.max(ta.size, tb.size));
}
// Recherche annuaire officiel (gratuit, sans clé) : renvoie les candidats entreprises.
async function _rechercheEntrepriseGouv(nom, cp) {
  const q = _normNom(nom); if (!q) return [];
  const params = { q, per_page: 5, page: 1 };
  if (/^\d{5}$/.test(cp)) params.code_postal = cp;
  const { data } = await axios.get('https://recherche-entreprises.api.gouv.fr/search', { params, timeout: 15000 });
  return (data.results || []).map(r => {
    const siege = r.siege || {};
    return {
      siren: String(r.siren || '').replace(/\D/g, ''),
      nom: r.nom_complet || r.nom_raison_sociale || '',
      cp: String(siege.code_postal || '').trim(),
      ville: siege.libelle_commune || '',
      naf: siege.activite_principale || r.activite_principale || '',
      etat: r.etat_administratif || siege.etat_administratif || '',
    };
  }).filter(x => /^\d{9}$/.test(x.siren));
}
// Meilleur candidat : score = ressemblance du nom (+30 si CP identique).
function _meilleurSiren(nom, cp, candidats) {
  let best = null, bestScore = -1;
  for (const cand of candidats) {
    let sc = _scoreNoms(nom, cand.nom);
    if (cp && cand.cp && cp === cand.cp) sc += 30;
    if (sc > bestScore) { bestScore = sc; best = cand; }
  }
  return best ? { ...best, score: Math.min(100, bestScore) } : null;
}

// Cache serveur du dernier scan (outil admin mono-utilisateur).
let _plSirenScan = { at: 0, sans: [], nbAvec: 0, nbTotal: 0 };

// Scan batché : GET /admin/pennylane-siren?offset=&limit=
// offset=0 → (re)charge tous les customers Pennylane et isole ceux sans SIREN ;
// chaque appel enrichit un LOT via l'annuaire officiel. Boucler jusqu'à done=true.
router.get('/admin/pennylane-siren', adminOnly, async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) {
      return res.json({ ok: false, reason: 'Pennylane non configuré' });
    }
    const { plApi, fetchAllPages } = require('../scripts/sync-pennylane');
    const offset = Math.max(0, parseInt(req.query.offset) || 0);
    const limit = Math.min(40, Math.max(1, parseInt(req.query.limit) || 20));
    let echantillon = null;

    if (offset === 0) {
      const api = plApi();
      const custs = await fetchAllPages(api, '/customers', {}, 100, 300);
      echantillon = custs.length ? Object.keys(custs[0]) : [];
      const sans = [];
      let nbAvec = 0;
      for (const c of custs) {
        if (_sirenDeCustomer(c)) { nbAvec++; continue; }
        const nom = _custNom(c);
        if (!nom) continue;
        sans.push({
          id: c.id, nom, adresse: _custAdresseLigne(c), cp: _custCP(c), ville: _custVille(c),
          tel: _custTel(c), mail: _custMail(c), tva: _custTva(c),
          siren_propose: '', tva_calc: '', cand_nom: '', cand_ville: '', score: null, enrichi: false,
        });
      }
      _plSirenScan = { at: Date.now(), sans, nbAvec, nbTotal: custs.length };
    }

    const scan = _plSirenScan;
    const lot = scan.sans.slice(offset, offset + limit);
    for (const row of lot) {
      if (row.enrichi) continue;
      try {
        const cands = await _rechercheEntrepriseGouv(row.nom, row.cp);
        const best = _meilleurSiren(row.nom, row.cp, cands);
        if (best && best.score >= 50) {
          row.siren_propose = best.siren;
          row.tva_calc = _tvaFrDeSiren(best.siren);
          row.cand_nom = best.nom; row.cand_ville = best.ville; row.score = best.score;
        } else if (best) {
          row.cand_nom = best.nom; row.cand_ville = best.ville; row.score = best.score;
        }
      } catch (e) { row.err = e.message; }
      row.enrichi = true;
      await new Promise(r => setTimeout(r, 150)); // respect du rate-limit annuaire
    }
    const traite = Math.min(offset + limit, scan.sans.length);
    res.json({
      ok: true, total: scan.sans.length, nb_avec_siren: scan.nbAvec, nb_total: scan.nbTotal,
      traite, next_offset: traite, done: traite >= scan.sans.length,
      items: lot, echantillon,
    });
  } catch (e) { console.error('[PL SIREN]', e.message); res.status(500).json({ error: e.message }); }
});

// Type de client Pennylane : Particulier / Entreprise (détection tolérante).
function _typeCustomer(c) {
  const t = String(c.customer_type || c.type || c.kind || c.category || '').toLowerCase();
  if (/indiv|particulier|person|private|individual/.test(t)) return 'Particulier';
  if (/compan|corp|business|entreprise|soci[ée]t|pro|legal|organization/.test(t)) return 'Entreprise';
  if (c.company_name) return 'Entreprise';
  if ((c.first_name || c.last_name) && !c.name) return 'Particulier';
  return c.name ? 'Entreprise' : '';
}

// Export Excel de l'ÉTAT ACTUEL de tous les clients Pennylane (pour comparaison hors ligne).
// Colonnes : ID source, ID Pennylane, Nom, Type, SIREN Pennylane, N° TVA Pennylane, Adresse, CP, Ville + champ type brut.
// Contrôle des noms : fiches + demandes d'info ↔ Pennylane (adresse, téléphone, e-mails)
require('./controle-noms')(router, { db, adminOnly });
require('./tarif-distributeurs')(router, { db, adminOnly });

router.get('/admin/pennylane-customers-export.xlsx', adminOnly, async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) {
      return res.status(400).json({ error: 'Pennylane non configuré' });
    }
    const { plApi, fetchAllPages } = require('../scripts/sync-pennylane');
    const XLSX = require('xlsx');
    const api = plApi();
    const custs = await fetchAllPages(api, '/customers', {}, 100, 300);
    const rows = custs.map(c => ({
      'ID source': c.source_id || '',
      'ID Pennylane': c.id != null ? c.id : '',
      'Nom': _custNom(c),
      'Type': _typeCustomer(c),
      'SIREN Pennylane': _sirenDeCustomer(c),
      'N° TVA Pennylane': _custTva(c),
      'Adresse': _custAdresseLigne(c),
      'Code postal': _custCP(c),
      'Ville': _custVille(c),
      'type_brut': String(c.customer_type || c.type || c.kind || ''),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 38 }, { wch: 12 }, { wch: 34 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 40 }, { wch: 10 }, { wch: 20 }, { wch: 16 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Clients Pennylane');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="Pennylane_clients_actuels.xlsx"');
    res.send(buf);
  } catch (e) { console.error('[PL CUSTOMERS EXPORT]', e.message); res.status(500).json({ error: e.message }); }
});

// Export Excel du dernier scan : GET /admin/pennylane-siren/export.xlsx
router.get('/admin/pennylane-siren/export.xlsx', adminOnly, async (req, res) => {
  try {
    const XLSX = require('xlsx');
    const rows = (_plSirenScan.sans || []).map(r => {
      const siren = r.siren_propose || '';
      const lienAnnuaire = siren
        ? `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`
        : `https://annuaire-entreprises.data.gouv.fr/rechercher?terme=${encodeURIComponent(r.nom + (r.cp ? ' ' + r.cp : ''))}`;
      return {
        'Nom': r.nom || '',
        'Adresse': r.adresse || '',
        'Téléphone': r.tel || '',
        'Mail': r.mail || '',
        'Numéro SIREN': siren,
        'Numéro TVA': r.tva || r.tva_calc || '',
        'Correspondance annuaire': r.cand_nom ? `${r.cand_nom}${r.cand_ville ? ' (' + r.cand_ville + ')' : ''} — score ${r.score}%` : '',
        'Lien Pennylane': `https://app.pennylane.com/companies/${PL_COMPANY_ID_SRV}/clients/${r.id}`,
        'Lien annuaire gouvernement': lienAnnuaire,
      };
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 34 }, { wch: 40 }, { wch: 16 }, { wch: 28 }, { wch: 14 }, { wch: 16 }, { wch: 36 }, { wch: 46 }, { wch: 52 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Clients sans SIREN');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="Clients_Pennylane_sans_SIREN.xlsx"');
    res.send(buf);
  } catch (e) { console.error('[PL SIREN XLSX]', e.message); res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════
// ── DEMANDES DE SIREN PAR E-MAIL (confirmation si présent, relance si absent)
// ══════════════════════════════════════════════════════════════════
let _plCustCache = { at: 0, list: [] };
async function _plCustomersCache(force) {
  if (!force && _plCustCache.list.length && Date.now() - _plCustCache.at < 10 * 60 * 1000) return _plCustCache.list;
  const { plApi, fetchAllPages } = require('../scripts/sync-pennylane');
  const list = await fetchAllPages(plApi(), '/customers', {}, 100, 300);
  _plCustCache = { at: Date.now(), list };
  return list;
}
const SIREN_TPL_DEFAUT = {
  confirm_objet: 'Confirmation de votre numéro SIREN — Eloflex France',
  confirm_corps: "Bonjour,\n\nDans le cadre de la mise à jour de nos fichiers clients et de la généralisation de la facturation électronique, nous vérifions les informations de votre société {nom}.\n\nNous avons enregistré le numéro SIREN suivant : {siren}\n\nPouvez-vous nous confirmer qu'il est correct, ou nous indiquer le bon numéro en répondant simplement à ce message ?\n\nMerci d'avance et bonne journée,\nL'équipe Eloflex France",
  relance_objet: 'Votre numéro SIREN — Eloflex France',
  relance_corps: "Bonjour,\n\nDans le cadre de la mise à jour de nos fichiers clients et de la généralisation de la facturation électronique, nous avons besoin du numéro SIREN de votre société {nom}, qui n'apparaît pas encore dans nos fichiers.\n\nPouvez-vous nous le communiquer en répondant simplement à ce message (SIREN à 9 chiffres, ou SIRET à 14 chiffres) ?\n\nMerci d'avance et bonne journée,\nL'équipe Eloflex France",
};
async function _paramsSiren() {
  const p = {}; (await db.all('SELECT cle,valeur FROM parametres')).forEach(r => p[r.cle] = r.valeur);
  return p;
}
function _sirenModeles(p) {
  return {
    confirm_objet: p.siren_confirm_objet || SIREN_TPL_DEFAUT.confirm_objet,
    confirm_corps: p.siren_confirm_corps || SIREN_TPL_DEFAUT.confirm_corps,
    relance_objet: p.siren_relance_objet || SIREN_TPL_DEFAUT.relance_objet,
    relance_corps: p.siren_relance_corps || SIREN_TPL_DEFAUT.relance_corps,
  };
}
function _sirenMailContenu(p, type, nom, siren) {
  const m = _sirenModeles(p);
  const k = type === 'confirm' ? 'confirm' : 'relance';
  const fill = s => String(s)
    .replace(/\{nom\}/g, nom || '')
    .replace(/\{siren\}/g, siren || '')
    .replace(/\{tva\}/g, _tvaFrDeSiren(siren || ''));
  const escH = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.55">'
    + escH(fill(m[k + '_corps'])).replace(/\n/g, '<br>') + '</div>';
  return { subject: fill(m[k + '_objet']), html };
}
const _emailOk = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim());
async function _envoyerDemandeSiren(p, { type, nom, email, siren, pl_id, client_id, user }) {
  const c = _sirenMailContenu(p, type, nom, siren);
  await sendBrevoMail({
    from: p.email_from || 'sav@eloflex.fr', fromName: 'Eloflex France',
    to: String(email).trim(), bcc: p.email_cc_sav || 'sav@eloflex.fr',
    subject: c.subject, html: c.html,
  });
  await db.run(`INSERT INTO siren_demandes (pl_customer_id, client_id, nom, email, type, siren, envoye_par)
                VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [pl_id != null ? String(pl_id) : null, client_id || null, nom || null, String(email).trim(), type, siren || null, user || null]);
}
function _itemSirenDepuisCustomer(c, lm) {
  const siren = _sirenDeCustomer(c);
  const l = lm ? lm[String(c.id)] : null;
  return {
    pl_id: c.id, nom: _custNom(c), email: _custMail(c), ville: _custVille(c),
    siren, type: siren ? 'confirm' : 'relance',
    dernier_envoi: l ? l.dernier : null, nb_envois: l ? l.n : 0,
  };
}

// Modèles d'e-mail effectifs (défauts si non personnalisés)
router.get('/admin/siren-demandes/modeles', adminOnly, async (req, res) => {
  try { res.json({ ok: true, modeles: _sirenModeles(await _paramsSiren()), defauts: SIREN_TPL_DEFAUT }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Liste préparée : entreprises Pennylane, classées confirmation / relance, avec historique d'envoi
router.get('/admin/siren-demandes/preview', adminOnly, async (req, res) => {
  try {
    if (!(process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN)) return res.json({ ok: false, reason: 'Pennylane non configuré' });
    const list = await _plCustomersCache(req.query.refresh === '1');
    const last = await db.all(`SELECT pl_customer_id, MAX(envoye_at) AS dernier, COUNT(*)::int AS n
                                 FROM siren_demandes WHERE pl_customer_id IS NOT NULL GROUP BY pl_customer_id`);
    const lm = {}; last.forEach(r => lm[r.pl_customer_id] = r);
    const entreprises = list.filter(c => _typeCustomer(c) !== 'Particulier');
    const items = entreprises.map(c => _itemSirenDepuisCustomer(c, lm)).filter(x => x.nom)
      .sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
    res.json({ ok: true, items, nb_particuliers: list.length - entreprises.length });
  } catch (e) { console.error('[SIREN DEM PREVIEW]', e.message); res.status(500).json({ error: e.message }); }
});

// Envoi (lot ≤ 25) : body { pl_ids:[...] } — type et SIREN re-déduits de Pennylane (source de vérité)
router.post('/admin/siren-demandes/envoyer', adminOnly, async (req, res) => {
  try {
    const ids = (req.body.pl_ids || []).map(String).slice(0, 25);
    if (!ids.length) return res.status(400).json({ error: 'Aucun client sélectionné' });
    const list = await _plCustomersCache(false);
    const byId = {}; list.forEach(c => byId[String(c.id)] = c);
    const p = await _paramsSiren();
    const user = (res.locals.user || {}).nom || null;
    const resultats = [];
    for (const id of ids) {
      const c = byId[id];
      if (!c) { resultats.push({ pl_id: id, ok: false, erreur: 'introuvable dans Pennylane' }); continue; }
      const it = _itemSirenDepuisCustomer(c, null);
      if (_typeCustomer(c) === 'Particulier') { resultats.push({ pl_id: id, nom: it.nom, ok: false, erreur: 'particulier' }); continue; }
      if (!_emailOk(it.email)) { resultats.push({ pl_id: id, nom: it.nom, ok: false, erreur: 'pas d\'e-mail' }); continue; }
      try {
        await _envoyerDemandeSiren(p, { ...it, user });
        resultats.push({ pl_id: id, nom: it.nom, type: it.type, ok: true });
      } catch (e) { resultats.push({ pl_id: id, nom: it.nom, ok: false, erreur: e.message }); }
    }
    res.json({ ok: true, envoyes: resultats.filter(r => r.ok).length, resultats });
  } catch (e) { console.error('[SIREN DEM ENVOI]', e.message); res.status(500).json({ error: e.message }); }
});

// Demande individuelle depuis la fiche distributeur de l'appli.
// Rapproche la fiche du client Pennylane par nom (source du SIREN). ?dry=1 = aperçu sans envoi.
const clientsWrite = (req, res, next) => {
  const user = res.locals.user;
  if (!user) return res.status(403).json({ error: 'Non authentifié' });
  if (user.role === 'admin' || user.role === 'operateur') return next();
  if ((user.permissions || {})['clients'] === 'write') return next();
  return res.status(403).json({ error: 'Accès en écriture refusé sur le module "clients".' });
};
// Complète le SIRET / SIREN d'une fiche sans toucher au reste (utilisé par l'assistant contrat-cadre)
router.put('/clients/:id/siret', async (req, res) => {
  try {
    const v = String((req.body && req.body.siret) || '').replace(/\s+/g, '');
    if (!/^\d{9}(\d{5})?$/.test(v)) return res.status(400).json({ error: 'SIREN (9 chiffres) ou SIRET (14 chiffres) attendu' });
    const siren = v.slice(0, 9), siret = v.length === 14 ? v : null;
    const cle = (12 + 3 * (Number(siren) % 97)) % 97;
    const tva = 'FR' + String(cle).padStart(2, '0') + siren;
    await db.run(`UPDATE clients SET siren=$1, siret=COALESCE($2, siret), tva=COALESCE(NULLIF(tva,''), $3) WHERE id=$4`, [siren, siret, tva, req.params.id]);
    res.json({ ok: true, siren, siret });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/clients/:id/siren-demande', clientsWrite, async (req, res) => {
  try {
    const cid = parseInt(req.params.id);
    if (!Number.isInteger(cid)) return res.status(404).json({ error: 'Client introuvable' });
    const cl = await db.get('SELECT id, nom, email, type FROM clients WHERE id=$1', [cid]);
    if (!cl) return res.status(404).json({ error: 'Client introuvable' });
    if (cl.type === 'Particulier') return res.status(400).json({ error: 'Client particulier : pas de SIREN à demander' });
    let pc = null;
    if (process.env.PENNYLANE_API_KEY || process.env.PENNYLANE_TOKEN) {
      try {
        const list = await _plCustomersCache(false);
        const n = _normNom(cl.nom);
        const cands = list.filter(c => _normNom(_custNom(c)) === n);
        pc = cands[0] || null;
      } catch (_) {}
    }
    const siren = pc ? _sirenDeCustomer(pc) : '';
    const type = siren ? 'confirm' : 'relance';
    const email = _emailOk(cl.email) ? String(cl.email).trim() : (pc && _emailOk(_custMail(pc)) ? _custMail(pc) : '');
    const hist = await db.all(`SELECT type, envoye_at, envoye_par FROM siren_demandes
                                WHERE client_id=$1 ${pc ? 'OR pl_customer_id=$2' : ''} ORDER BY envoye_at DESC LIMIT 5`,
      pc ? [cid, String(pc.id)] : [cid]);
    const apercu = { nom: cl.nom, email, siren, type, pennylane_trouve: !!pc, historique: hist };
    if (req.query.dry === '1') return res.json({ ok: true, ...apercu });
    if (!email) return res.status(400).json({ error: "Aucune adresse e-mail (ni sur la fiche, ni dans Pennylane)" });
    const p = await _paramsSiren();
    await _envoyerDemandeSiren(p, { type, nom: cl.nom, email, siren, pl_id: pc ? pc.id : null, client_id: cid, user: (res.locals.user || {}).nom || null });
    res.json({ ok: true, envoye: true, ...apercu });
  } catch (e) { console.error('[SIREN DEM CLIENT]', e.message); res.status(500).json({ error: e.message }); }
});

// ── Rattrapage global VosFactures ────────────────────────────────
// Pour TOUTES les commandes ayant un n° BDC ou un n° de facture : retrouve le document
// VosFactures (recherche robuste period=all + variantes de slash), enregistre le LIEN,
// le STATUT DE PAIEMENT, complète les INFOS MANQUANTES (série/modèle/date), et liste les
// INTROUVABLES. Traite un LOT (offset/limit) pour rester sous le timeout Render → à appeler
// en boucle (offset += traite) jusqu'à done=true.
// Écritures SÛRES : liens + paiement toujours rafraîchis ; num_serie/modele/date_commande
// seulement s'ils sont vides ; correspondance EXACTE sur le numéro normalisé (jamais approximatif).
router.get('/admin/vf-rattrapage', adminOnly, async (req, res) => {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT) {
      return res.json({ configured: false });
    }
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    const normalise = s => String(s||'').toLowerCase().replace(/[\s\-\/\.]+/g,'');
    const SERIE_RE = /\b(EL\d{6,}|A\d{2}L?\d{10,}|DE\d{2,}L?\d{10,}|T\d{2}\d{8,}|A\d{12,})\b/i;

    const offset = Math.max(0, parseInt(req.query.offset) || 0);
    const limit  = Math.min(120, Math.max(1, parseInt(req.query.limit) || 50));

    const totalRow = await db.get(`SELECT COUNT(*)::int AS n FROM commandes
      WHERE (bdc IS NOT NULL AND bdc <> '') OR (num_facture IS NOT NULL AND num_facture <> '')`);
    const total = totalRow ? totalRow.n : 0;

    const lot = await db.all(`SELECT id, bdc, num_facture, vf_order_id, facture_vf_id,
        num_serie, modele, date_commande, distributeur_nom
      FROM commandes
      WHERE (bdc IS NOT NULL AND bdc <> '') OR (num_facture IS NOT NULL AND num_facture <> '')
      ORDER BY id ASC LIMIT $1 OFFSET $2`, [limit, offset]);

    let liens = 0, paiements = 0, infos = 0;
    const introuvables = [];

    const detailCache = {};
    async function getDetail(id) {
      if (detailCache[id] !== undefined) return detailCache[id];
      try { const { data } = await vfApi.get(`/invoices/${id}.json`); detailCache[id] = data; }
      catch(_) { detailCache[id] = null; }
      return detailCache[id];
    }

    for (const cmd of lot) {
      const maj = {};
      // ── Facture ──
      if (cmd.num_facture && cmd.num_facture.trim()) {
        let fid = cmd.facture_vf_id;
        if (!fid) {
          const inv = await vfLookupParNumero(vfApi, cmd.num_facture, 'vat');
          if (inv && normalise(inv.number) === normalise(cmd.num_facture)) {
            fid = inv.id; maj.facture_vf_id = fid; maj.vf_invoice_id = fid; liens++;
          } else {
            introuvables.push({ id: cmd.id, type: 'facture', numero: cmd.num_facture, distributeur: cmd.distributeur_nom });
          }
        }
        if (fid) {
          const d = await getDetail(fid);
          if (d) {
            const isPaid = d.payment_status === 'paid' || !!d.paid_date || d.paid === true;
            const today = new Date().toISOString().slice(0,10);
            const paymentTo = (d.payment_to||'').slice(0,10);
            const isOverdue = paymentTo && paymentTo < today && !isPaid;
            maj.facture_paiement_statut = isPaid ? 'paye' : isOverdue ? 'impaye' : 'en_attente';
            maj.facture_date_echeance = paymentTo || null;
            paiements++;
            const positions = d.positions || d.invoice_items || [];
            if (!cmd.num_serie) {
              const txt = [d.description||'', ...positions.map(p=>[p.name||'',p.description||''].join(' '))].join(' ');
              const m = txt.match(SERIE_RE); if (m) maj.num_serie = m[0].trim();
            }
            if (!cmd.date_commande && (d.issue_date || d.sell_date)) maj.date_commande = (d.issue_date||d.sell_date).slice(0,10);
          }
        }
      }
      // ── BDC ──
      if (cmd.bdc && cmd.bdc.trim() && !cmd.vf_order_id) {
        const inv = await vfLookupParNumero(vfApi, cmd.bdc);
        if (inv && normalise(inv.number) === normalise(cmd.bdc)) {
          maj.vf_order_id = String(inv.id); liens++;
          const besoinSerie  = !cmd.num_serie && !maj.num_serie;
          const besoinModele = !cmd.modele && !maj.modele;
          const besoinDate   = !cmd.date_commande && !maj.date_commande;
          if (besoinSerie || besoinModele || besoinDate) {
            const d = await getDetail(inv.id);
            if (d) {
              const positions = d.positions || d.invoice_items || [];
              if (besoinModele) { const lf = positions.find(p=>/eloflex/i.test(p.name||'')); if (lf && lf.name) maj.modele = lf.name.trim(); }
              if (besoinSerie)  { const txt=[d.description||'',...positions.map(p=>[p.name||'',p.description||''].join(' '))].join(' '); const m=txt.match(SERIE_RE); if(m) maj.num_serie=m[0].trim(); }
              if (besoinDate && (d.issue_date||d.sell_date)) maj.date_commande=(d.issue_date||d.sell_date).slice(0,10);
            }
          }
        } else {
          introuvables.push({ id: cmd.id, type: 'bdc', numero: cmd.bdc, distributeur: cmd.distributeur_nom });
        }
      }
      // ── Écriture ──
      const cols = Object.keys(maj);
      if (cols.length) {
        if (maj.num_serie || maj.modele || maj.date_commande) infos++;
        const sets = cols.map((c,i)=>`${c}=$${i+1}`).join(', ');
        await db.run(`UPDATE commandes SET ${sets}, updated_at=NOW() WHERE id=$${cols.length+1}`,
          [...cols.map(c=>maj[c]), cmd.id]);
      }
      await new Promise(r=>setTimeout(r,100));
    }

    const next = offset + lot.length;
    res.json({ configured:true, ok:true, total, offset, traite:lot.length, next_offset: next,
      done: next >= total || lot.length === 0, liens, paiements, infos, introuvables });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ── CLIENTS FINAUX (autocomplete + historique) ────────────────────
router.get('/clients-finaux/suggest', requireAuth, async (req, res) => {
  try {
    const q = (req.query.q||'').trim();
    const type = req.query.type || '';
    if (q.length < 2) return res.json([]);
    const pattern = '%' + q + '%';
    const rows = await db.all(`
      SELECT id, type, nom, prenom, adresse, cp, ville, tel, email, nb_commandes
      FROM clients_finaux
      WHERE (nom ILIKE $1 OR prenom ILIKE $1 OR ville ILIKE $1 OR email ILIKE $1)
        ${type ? "AND type = '" + type.replace(/'/g,"''") + "'" : ''}
      ORDER BY nb_commandes DESC, derniere_commande DESC
      LIMIT 8
    `, [pattern]);
    res.json(rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Upsert client final dans l'historique
async function upsertClientFinal(data) {
  if (!data || !data.nom) return;
  try {
    const existing = await db.get(
      'SELECT id, nb_commandes FROM clients_finaux WHERE type=$1 AND nom=$2 AND (cp=$3 OR cp IS NULL)',
      [data.type||'', data.nom, data.cp||null]
    );
    if (existing) {
      await db.run('UPDATE clients_finaux SET nb_commandes=nb_commandes+1, derniere_commande=NOW(), prenom=$1, adresse=$2, cp=$3, ville=$4, tel=$5, email=$6 WHERE id=$7',
        [data.prenom||null, data.adresse||null, data.cp||null, data.ville||null, data.tel||null, data.email||null, existing.id]);
    } else {
      await db.run('INSERT INTO clients_finaux (type,nom,prenom,adresse,cp,ville,tel,email) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [data.type||'', data.nom||null, data.prenom||null, data.adresse||null, data.cp||null, data.ville||null, data.tel||null, data.email||null]);
    }
  } catch(e) { console.error('[CF UPSERT]', e.message); }
}


// ── Rapport mensuel (1er du mois) ────────────────────────────────
async function envoyerRapportMensuel() {
  try {
    const now = new Date();
    if (now.getDate() !== 1) return; // seulement le 1er du mois
    const moisPrec = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const moisPrecFin = new Date(now.getFullYear(), now.getMonth(), 0);
    const debut = moisPrec.toISOString().slice(0,10);
    const fin = moisPrecFin.toISOString().slice(0,10);
    const moisLabel = moisPrec.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

    const stats = await db.get(`
      SELECT COUNT(*) AS total,
        SUM(CASE WHEN statut='Livré' OR statut='Facturé' THEN 1 ELSE 0 END) AS livrees,
        SUM(CASE WHEN facture_paiement_statut IN ('impaye','impayé') THEN 1 ELSE 0 END) AS impayes,
        SUM(CASE WHEN statut='En préparation' OR statut='Auto' THEN 1 ELSE 0 END) AS en_cours
      FROM commandes WHERE date_commande >= $1 AND date_commande <= $2
    `, [debut, fin]);

    const impayesDetails = await db.all(`
      SELECT distributeur_nom, num_facture, facture_date_echeance
      FROM commandes
      WHERE facture_paiement_statut IN ('impaye','impayé')
      ORDER BY facture_date_echeance ASC LIMIT 20
    `);

    const devisOuverts = await db.get('SELECT COUNT(*) AS nb FROM devis WHERE statut=$1', ['ouvert']);

    const brevoKey = process.env.BREVO_API_KEY;
    if (!brevoKey) return;
    const axios = require('axios');
    await axios.post('https://api.brevo.com/v3/smtp/email', {
      sender: { name: 'Eloflex SAV', email: 'sav@eloflex.fr' },
      to: [{ email: 'info@eloflex.fr' }],
      subject: `[Eloflex] Rapport mensuel — ${moisLabel}`,
      htmlContent: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <div style="background:#1F3A5F;padding:20px 24px;border-radius:8px 8px 0 0">
          <h2 style="color:#fff;margin:0">Rapport mensuel Eloflex SAV</h2>
          <div style="color:#A8C4E0;font-size:13px">${moisLabel}</div>
        </div>
        <div style="background:#fff;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:24px">
          <h3 style="color:#1F3A5F;margin-top:0">Commandes du mois</h3>
          <table style="width:100%;border-collapse:collapse;font-size:14px">
            <tr style="background:#f8f9fa"><td style="padding:8px 12px;border:1px solid #e5e7eb">Total commandes</td><td style="padding:8px 12px;border:1px solid #e5e7eb;font-weight:bold">${stats.total}</td></tr>
            <tr><td style="padding:8px 12px;border:1px solid #e5e7eb">Livrées / Facturées</td><td style="padding:8px 12px;border:1px solid #e5e7eb">${stats.livrees}</td></tr>
            <tr style="background:#f8f9fa"><td style="padding:8px 12px;border:1px solid #e5e7eb">En cours</td><td style="padding:8px 12px;border:1px solid #e5e7eb">${stats.en_cours}</td></tr>
            <tr style="color:#dc2626"><td style="padding:8px 12px;border:1px solid #e5e7eb">⚠️ Impayées</td><td style="padding:8px 12px;border:1px solid #e5e7eb;font-weight:bold">${stats.impayes}</td></tr>
            <tr style="background:#f8f9fa"><td style="padding:8px 12px;border:1px solid #e5e7eb">Devis en attente</td><td style="padding:8px 12px;border:1px solid #e5e7eb">${devisOuverts.nb}</td></tr>
          </table>
          ${impayesDetails.length ? `
          <h3 style="color:#dc2626;margin-top:20px">Factures impayées</h3>
          <table style="width:100%;border-collapse:collapse;font-size:13px">
            <tr style="background:#fef2f2"><th style="padding:6px 10px;border:1px solid #fecaca;text-align:left">Distributeur</th><th style="padding:6px 10px;border:1px solid #fecaca">N° Facture</th><th style="padding:6px 10px;border:1px solid #fecaca">Échéance</th></tr>
            ${impayesDetails.map(i => `<tr><td style="padding:6px 10px;border:1px solid #e5e7eb">${i.distributeur_nom||'—'}</td><td style="padding:6px 10px;border:1px solid #e5e7eb;font-family:monospace">${i.num_facture||'—'}</td><td style="padding:6px 10px;border:1px solid #e5e7eb;color:#dc2626">${i.facture_date_echeance||'—'}</td></tr>`).join('')}
          </table>` : ''}
          <p style="margin-top:20px;font-size:12px;color:#aaa">Rapport automatique généré le ${new Date().toLocaleDateString('fr-FR')} — Eloflex SAV</p>
        </div>
      </div>`
    }, { headers: { 'api-key': brevoKey, 'Content-Type': 'application/json' }, timeout: 15000 });
    console.log('[RAPPORT MENSUEL] Envoyé pour', moisLabel);
  } catch(e) { console.error('[RAPPORT MENSUEL ERR]', e.message); }
}

// ── Alerte impayés automatique ────────────────────────────────────
async function alerterImpayes() {
  try {
    const brevoKey = process.env.BREVO_API_KEY;
    if (!brevoKey) return;
    const today = new Date().toISOString().slice(0,10);
    // Factures passées en impayé aujourd'hui (date_echeance = hier)
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0,10);
    const nouvellesImpayes = await db.all(`
      SELECT distributeur_nom, num_facture, facture_date_echeance, bdc, id
      FROM commandes
      WHERE facture_paiement_statut = 'impaye'
        AND facture_date_echeance = $1
      ORDER BY distributeur_nom
    `, [yesterday]);
    if (!nouvellesImpayes.length) return;
    const axios = require('axios');
    await axios.post('https://api.brevo.com/v3/smtp/email', {
      sender: { name: 'Eloflex SAV', email: 'sav@eloflex.fr' },
      to: [{ email: 'info@eloflex.fr' }],
      subject: `[Eloflex] ⚠️ ${nouvellesImpayes.length} facture(s) impayée(s) — échéance dépassée`,
      htmlContent: `<div style="font-family:Arial,sans-serif;max-width:580px">
        <div style="background:#dc2626;padding:16px 20px;border-radius:8px 8px 0 0">
          <h2 style="color:#fff;margin:0">⚠️ Factures impayées — échéance dépassée</h2>
          <div style="color:#fecaca;font-size:13px">${nouvellesImpayes.length} facture(s) dont l'échéance était le ${yesterday}</div>
        </div>
        <div style="background:#fff;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:20px">
          <table style="width:100%;border-collapse:collapse;font-size:13px">
            <tr style="background:#fef2f2"><th style="padding:8px;border:1px solid #fecaca;text-align:left">Distributeur</th><th style="padding:8px;border:1px solid #fecaca">BDC</th><th style="padding:8px;border:1px solid #fecaca">Facture</th><th style="padding:8px;border:1px solid #fecaca">Échéance</th></tr>
            ${nouvellesImpayes.map(i => `<tr><td style="padding:8px;border:1px solid #e5e7eb">${i.distributeur_nom||'—'}</td><td style="padding:8px;border:1px solid #e5e7eb;font-family:monospace">${i.bdc||'—'}</td><td style="padding:8px;border:1px solid #e5e7eb;font-family:monospace">${i.num_facture||'—'}</td><td style="padding:8px;border:1px solid #e5e7eb;color:#dc2626;font-weight:bold">${i.facture_date_echeance}</td></tr>`).join('')}
          </table>
          <p style="margin-top:16px;font-size:12px;color:#aaa">Alerte automatique Eloflex SAV — <a href="https://sav-eloflex.onrender.com" style="color:#2e7cf6">Accéder à l'application</a></p>
        </div>
      </div>`
    }, { headers: { 'api-key': brevoKey, 'Content-Type': 'application/json' }, timeout: 15000 });
    console.log('[ALERTE IMPAYES]', nouvellesImpayes.length, 'factures');
  } catch(e) { console.error('[ALERTE IMPAYES ERR]', e.message); }
}


// ── Tarifs depuis VosFactures : prix d'achat Suède, prix distributeur HT, TVA distributeur ──
// Pour chaque produit VF (rapproché par vf_product_id, sinon par code = référence) :
//   purchase_price_net → prix_achat_suede · price_net → pxht · tax (5,5 / 20) → tva_distributeur · price_gross → prix_ttc_public
function _vfTaux(t) {
  const n = parseFloat(String(t ?? '').replace(',', '.'));
  return (n === 20 || n === 5.5) ? n : null;
}
// Inventaire : fixe le stock compté de plusieurs articles (le stock est géré dans l'appli, plus par VosFactures)
router.post('/catalogue/inventaire', adminOnly, async (req, res) => {
  try {
    const lignes = Array.isArray(req.body && req.body.lignes) ? req.body.lignes : [];
    const libelle = String((req.body && req.body.libelle) || 'Inventaire').slice(0, 120);
    let maj = 0; const absents = [];
    for (const l of lignes) {
      const q = parseInt(l.stock); if (!(q >= 0)) continue;
      const r = l.id ? await db.run('UPDATE catalogue SET stock=$1, updated_at=NOW() WHERE id=$2 RETURNING id', [q, l.id])
                     : await db.run('UPDATE catalogue SET stock=$1, updated_at=NOW() WHERE ref=$2 RETURNING id', [q, l.ref]);
      if (r) maj++; else absents.push(l.ref || l.id);
    }
    try { await addAlerte('inventaire', null, `📦 ${libelle} : stock mis à jour pour ${maj} article(s).`); } catch (_) {}
    res.json({ ok: true, maj, absents });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/catalogue/sync-tarifs-vf', adminOnly, async (req, res) => {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN) return res.json({ ok: false, reason: 'VosFactures non configuré' });
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    let produits = [], page = 1;
    while (page < 60) {
      const { data } = await vfApi.get('/products.json', { params: { per_page: 100, page } });
      if (!Array.isArray(data) || !data.length) break;
      produits = produits.concat(data);
      if (data.length < 100) break;
      page++;
      await new Promise(r => setTimeout(r, 300));
    }
    const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const parId = new Map(), parCode = new Map();
    for (const p of produits) { if (p.deleted) continue; parId.set(String(p.id), p); if (p.code && !parCode.has(norm(p.code))) parCode.set(norm(p.code), p); }
    const cat = await db.all('SELECT id, ref, vf_product_id FROM catalogue');
    let maj = 0, achat = 0, sansCorrespondance = 0; const erreurs = [];
    for (const c of cat) {
      const p = (c.vf_product_id && parId.get(String(c.vf_product_id))) || parCode.get(norm(c.ref));
      if (!p) { sansCorrespondance++; continue; }
      const pa = p.purchase_price_net != null && p.purchase_price_net !== '' ? parseFloat(p.purchase_price_net) : null;
      const pv = p.price_net != null && p.price_net !== '' ? parseFloat(p.price_net) : null;
      const tx = _vfTaux(p.tax);
      const ttc = p.price_gross != null && p.price_gross !== '' ? parseFloat(p.price_gross) : null;
      try {
        await db.run(`UPDATE catalogue SET
            prix_achat_suede = COALESCE($1, prix_achat_suede),
            pxht = COALESCE($2, pxht),
            tva_distributeur = COALESCE($3, tva_distributeur),
            taux_tva = COALESCE($3, taux_tva),
            prix_ttc_public = COALESCE($4, prix_ttc_public),
            updated_at = NOW()
          WHERE id = $5`, [pa && pa > 0 ? pa : null, pv, tx, ttc, c.id]);
        maj++; if (pa && pa > 0) achat++;
      } catch (e) { erreurs.push(`${c.ref} : ${e.message}`); }
    }
    res.json({ ok: true, produits_vf: produits.length, articles_mis_a_jour: maj, avec_prix_achat: achat, sans_correspondance: sansCorrespondance, erreurs: erreurs.slice(0, 20) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Import IDs produits VosFactures en masse ─────────────────────
router.post('/catalogue/import-vf-ids', adminOnly, async (req, res) => {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN) return res.json({ ok: false, reason: 'VF non configuré' });
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      headers: { 'Accept': 'application/json' },
      params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    // Récupérer tous les produits VF
    let allProducts = [], page = 1;
    while (true) {
      const { data } = await vfApi.get('/products.json', { params: { per_page: 100, page } });
      if (!Array.isArray(data) || !data.length) break;
      allProducts = allProducts.concat(data);
      if (data.length < 100) break;
      page++;
      await new Promise(r => setTimeout(r, 300));
    }
    // Récupérer catalogue local
    const catalogue = await db.all('SELECT id, ref, designation FROM catalogue WHERE vf_product_id IS NULL');
    const norm = s => String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'');
    let matched = 0;
    for (const art of catalogue) {
      const artRef = norm(art.ref);
      const artDes = norm(art.designation);
      const match = allProducts.find(p =>
        norm(p.code) === artRef ||
        norm(p.name) === artDes ||
        (artRef.length > 3 && norm(p.code).includes(artRef)) ||
        (artDes.length > 5 && norm(p.name).includes(artDes))
      );
      if (match) {
        await db.run('UPDATE catalogue SET vf_product_id=$1 WHERE id=$2', [match.id, art.id]);
        matched++;
      }
    }
    res.json({ ok: true, vf_products: allProducts.length, catalogue: catalogue.length, matched });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ══════════════════════════════════════════════════════════════════
// ── CARTE DISTRIBUTEURS ──────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════

// Géocodage À L'ADRESSE (France) : Base Adresse Nationale via la Géoplateforme IGN
// (data.geopf.fr, remplaçante d'api-adresse.data.gouv.fr, conservée en secours).
// Renvoie null si l'adresse n'est pas reconnue au numéro ou à la rue : on ne veut
// SURTOUT PAS d'un « centre de commune » déguisé en adresse précise (deux distributeurs
// d'une même ville se retrouvaient au même point, loin de leur vraie adresse).
async function geocoderAdresseFr(adresse, cp, ville) {
  const axios = require('axios');
  const rue = String(adresse || '').split(/\s+[—–]\s+|\n/)[0].replace(/\b(bp|cs)\s*\d+\b.*$/i, '').trim();
  const c = String(cp || '').trim(), v = String(ville || '').trim();
  if (!rue || !/[a-z]/i.test(rue) || (!c && !v)) return null;
  const q = [rue, c, v].filter(Boolean).join(' ');
  const params = { q, limit: 1 };
  if (/^\d{5}$/.test(c)) params.postcode = c;
  for (const url of ['https://data.geopf.fr/geocodage/search', 'https://api-adresse.data.gouv.fr/search/']) {
    try {
      const { data } = await axios.get(url, { params, timeout: 7000 });
      const f = data && data.features && data.features[0];
      if (!f) return null; // service OK mais adresse inconnue : inutile d'insister
      const pr = f.properties || {};
      if (!['housenumber', 'street'].includes(pr.type) || (pr.score || 0) < 0.5) return null;
      if (/^\d{5}$/.test(c) && pr.postcode && pr.postcode.slice(0, 2) !== c.slice(0, 2)) return null; // autre département
      return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], display: pr.label || q,
               precision: pr.type === 'housenumber' ? 'numero' : 'rue', score: pr.score };
    } catch (_) { /* service indisponible : on tente le suivant */ }
  }
  return null;
}

// Géocodage d'un client : adresse précise d'abord (BAN), sinon centre de commune
async function geocoderClient(client) {
  try {
    const axios = require('axios');
    const cp = String(client.cp || '').trim();
    const ville = String(client.ville || '').trim();
    if (client.adresse && (!client.pays || client.pays === 'France')) {
      const precis = await geocoderAdresseFr(client.adresse, cp, ville);
      if (precis) return { lat: precis.lat, lng: precis.lng };
    }
    // 1) API du gouvernement (geo.api.gouv.fr) : fiable, sans limite de débit, centre de commune.
    //    Par code postal d'abord (robuste même si la ville est mal orthographiée), puis par nom.
    if (/^\d{5}$/.test(cp)) {
      try {
        const { data } = await axios.get('https://geo.api.gouv.fr/communes', { params: { codePostal: cp, fields: 'centre', format: 'json' }, timeout: 6000 });
        if (data && data.length && data[0].centre && data[0].centre.coordinates) return { lat: data[0].centre.coordinates[1], lng: data[0].centre.coordinates[0] };
      } catch (_) {}
    }
    if (ville) {
      try {
        const { data } = await axios.get('https://geo.api.gouv.fr/communes', { params: { nom: ville, fields: 'centre', boost: 'population', limit: 1 }, timeout: 6000 });
        if (data && data.length && data[0].centre && data[0].centre.coordinates) return { lat: data[0].centre.coordinates[1], lng: data[0].centre.coordinates[0] };
      } catch (_) {}
    }
    // 2) Repli Nominatim (adresse précise, ou pays étranger) — dernier recours.
    const headers = { 'User-Agent': 'EloflexSAV/1.0 (info@eloflex.fr)' };
    const tentatives = [];
    if (client.adresse && ville) tentatives.push([client.adresse, cp, ville].filter(Boolean).join(', ') + ', France');
    if (ville) tentatives.push(ville + ', France');
    for (const q of tentatives) {
      try {
        const { data } = await axios.get('https://nominatim.openstreetmap.org/search', {
          params: { q, format: 'json', limit: 1, countrycodes: 'fr' }, headers, timeout: 5000
        });
        if (data && data.length) return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
      } catch (_) {}
      await new Promise(r => setTimeout(r, 300));
    }
    return null;
  } catch(_) { return null; }
}

// Route: géocoder tous les clients sans coordonnées
router.post('/carte/geocoder', requireAuth, async (req, res) => {
  try {
    const clients = await db.all(
      'SELECT id, nom, adresse, cp, ville FROM clients WHERE lat IS NULL AND ville IS NOT NULL ORDER BY id LIMIT 50'
    );
    let done = 0, errors = 0;
    for (const cl of clients) {
      const coords = await geocoderClient(cl);
      if (coords) {
        await db.run('UPDATE clients SET lat=$1, lng=$2, geocoded_at=NOW() WHERE id=$3', [coords.lat, coords.lng, cl.id]);
        done++;
      } else errors++;
      await new Promise(r => setTimeout(r, 1100)); // Nominatim rate limit: 1 req/sec
    }
    const remaining = await db.get('SELECT COUNT(*) AS nb FROM clients WHERE lat IS NULL AND ville IS NOT NULL');
    res.json({ ok: true, done, errors, remaining: parseInt(remaining.nb) });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Route: données carte (clients géocodés + stats commandes)
router.get('/carte/distributeurs', requireAuth, async (req, res) => {
  try {
    const annee = req.query.annee ? parseInt(req.query.annee) : new Date().getFullYear();
    const rows = await db.all(`
      SELECT
        c.id, c.nom, c.ville, c.cp, c.lat, c.lng, c.type, c.tel, c.email,
        COUNT(cmd.id) AS nb_commandes,
        SUM(CASE WHEN cmd.statut IS NULL OR cmd.statut='Auto' OR cmd.statut='En préparation' THEN 1 ELSE 0 END) AS en_cours,
        SUM(CASE WHEN cmd.facture_paiement_statut IN ('impaye','impayé') THEN 1 ELSE 0 END) AS impayes,
        MAX(cmd.date_commande) AS derniere_commande
      FROM clients c
      LEFT JOIN commandes cmd ON cmd.client_id = c.id
        AND EXTRACT(YEAR FROM cmd.date_commande::date) = $1
      WHERE c.lat IS NOT NULL AND c.type != 'patient'
      GROUP BY c.id, c.nom, c.ville, c.cp, c.lat, c.lng, c.type, c.tel, c.email
      ORDER BY nb_commandes DESC
    `, [annee]);
    res.json(rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Route: données pour KML export (pour importer depuis Google My Maps)
router.get('/carte/kml', requireAuth, async (req, res) => {
  try {
    const rows = await db.all('SELECT nom, ville, cp, lat, lng, type FROM clients WHERE lat IS NOT NULL ORDER BY nom');
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document><name>Distributeurs Eloflex</name>
  ${rows.map(r => `<Placemark><name>${r.nom}</name><description>${r.ville} ${r.cp||''}</description>
    <Point><coordinates>${r.lng},${r.lat},0</coordinates></Point></Placemark>`).join('\n  ')}
  </Document></kml>`;
    res.setHeader('Content-Type', 'application/vnd.google-earth.kml+xml');
    res.setHeader('Content-Disposition', 'attachment; filename="distributeurs-eloflex.kml"');
    res.send(kml);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Fin Carte ─────────────────────────────────────────────────────

// ══════════════════════════════════════════════════════════════════
// ── CARTE DISTRIBUTEURS (KML import) ─────────────────────────────
// ══════════════════════════════════════════════════════════════════

// Parse KML content et extraire les placemarks
function parseKmlContent(kmlText, reseau) {
  const placemarks = [];
  // Extraction basique par regex (pas de lib XML nécessaire)
  const pmRegex = /<Placemark>([\s\S]*?)<\/Placemark>/g;
  let match;
  while ((match = pmRegex.exec(kmlText)) !== null) {
    const pm = match[1];
    const nameM = pm.match(/<name>([\s\S]*?)<\/name>/);
    const descM = pm.match(/<description>([\s\S]*?)<\/description>/);
    const coordM = pm.match(/<coordinates>([\s\S]*?)<\/coordinates>/);
    if (!coordM) continue;
    const name = nameM ? nameM[1].replace(/<!\[CDATA\[|\]\]>/g,'').trim() : '';
    let desc = descM ? descM[1].replace(/<!\[CDATA\[|\]\]>/g,'').trim() : '';
    // Ignorer les polygones (territoires), ne garder que les Points
    if (pm.includes('<Polygon>') || pm.includes('<LineString>')) continue;
    const coordText = coordM[1].trim();
    const coordPairs = coordText.split(/\s+/).map(c => {
      const [lng, lat] = c.split(',').map(Number);
      return { lat, lng };
    }).filter(p => !isNaN(p.lat) && !isNaN(p.lng));
    if (!coordPairs.length) continue;
    let lat, lng;
    if (coordPairs.length === 1) {
      lat = coordPairs[0].lat; lng = coordPairs[0].lng;
    } else {
      // Centroïde du polygone
      lat = coordPairs.reduce((s,p)=>s+p.lat,0)/coordPairs.length;
      lng = coordPairs.reduce((s,p)=>s+p.lng,0)/coordPairs.length;
    }
    // Parser l'adresse depuis la description (format: NOM<br>adresse<br>CP VILLE<br>tel<br>email)
    const parts = desc.replace(/<br\s*\/?>/gi, '\n').split('\n').map(s=>s.trim()).filter(Boolean);
    let adresse = '', cp = '', ville = '', tel = '', email = '';
    for (const p of parts) {
      const cpVille = p.match(/\b(\d{5})\s+([A-ZÀ-Ÿ][A-Za-zÀ-ÿ\s\-]+)/);
      const emailM = p.match(/[\w.\-]+@[\w.\-]+\.\w+/);
      const telM = p.match(/(?:0|\+33)[\s.]?[1-9](?:[\s.]?\d{2}){4}/);
      if (cpVille && !cp) { cp = cpVille[1]; ville = cpVille[2].trim(); }
      else if (emailM && !email) email = emailM[0];
      else if (telM && !tel) tel = telM[0].trim();
      else if (!adresse && p !== name && !cpVille && !emailM && !telM) adresse = p;
    }
    placemarks.push({ reseau, nom: name, description: desc, adresse, cp, ville, tel, email, lat, lng });
  }
  return placemarks;
}

// Route: import KML (remplace tous les points d'un réseau)
router.post('/carte/import-kml', requireAuth, async (req, res) => {
  try {
    const { reseau, kml } = req.body;
    if (!reseau || !kml) return res.status(400).json({ error: 'reseau et kml requis' });
    const points = parseKmlContent(kml, reseau);
    if (!points.length) return res.json({ ok: false, reason: 'Aucun point trouvé dans le KML' });
    // Supprimer les anciens points de ce réseau
    await db.run('DELETE FROM distributeurs_carte WHERE reseau=$1', [reseau]);
    // Insérer les nouveaux
    let inserted = 0;
    for (const p of points) {
      await db.run(
        `INSERT INTO distributeurs_carte (reseau, nom, description, adresse, cp, ville, tel, email, lat, lng, pays)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [p.reseau, p.nom, p.description, p.adresse||null, p.cp||null, p.ville||null, p.tel||null, p.email||null, p.lat, p.lng, 'France']
      );
      inserted++;
    }
    res.json({ ok: true, reseau, inserted });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Route: données carte (points + correspondance commandes)
// Normalisation robuste : accents convertis (é->e), ponctuation -> espaces
function normNom(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
const MOTS_VIDES = new Set(['sarl','sas','sasu','eurl','sa','snc','sarlu','ets','etablissement',
  'etablissements','ste','societe','scop','sci','scm','selarl','et','de','du','des','la','le','les']);
function motsNom(s) {
  return normNom(s).split(' ').filter(w => w.length > 1 && !MOTS_VIDES.has(w));
}
// Mémoïsation : chaque nom n'est normalisé/tokenisé qu'UNE fois par process.
// Le rapprochement carte compare les mêmes noms des centaines de milliers de fois
// (points × commandes × clients priorisés) ; sans cache, GET /carte/points prenait ~6 s.
(function(){
  const _nc = new Map(), _mc = new Map();
  const _rawNorm = normNom, _rawMots = motsNom;
  normNom = function(s){ const k = String(s||''); let v = _nc.get(k); if (v === undefined){ v = _rawNorm(k); if (_nc.size < 50000) _nc.set(k, v); } return v; };
  motsNom = function(s){ const k = String(s||''); let v = _mc.get(k); if (v === undefined){ v = _rawMots(k); if (_mc.size < 50000) _mc.set(k, v); } return v; };
})();
// Mots d'un nom normalisé, initiales séparées regroupées (« A A Z MEDICAL » → aaz, medical) — mis en cache :
// memeEntite est appelé des centaines de milliers de fois par GET /carte/points
const _cacheMotsEntite = new Map();
function _motsEntite(n) {
  let v = _cacheMotsEntite.get(n);
  if (v === undefined) {
    v = n.replace(/\b([a-z0-9])(?: ([a-z0-9])\b)+/g, m => m.replace(/ /g, '')).split(' ').filter(w => w.length > 1 && !MOTS_VIDES.has(w));
    if (_cacheMotsEntite.size < 50000) _cacheMotsEntite.set(n, v);
  }
  return v;
}
// true si les deux noms désignent vraisemblablement la même entité
function memeEntite(a, b) {
  const na = normNom(a), nb = normNom(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ta = _motsEntite(na), tb = _motsEntite(nb);
  if (!ta.length || !tb.length) return false;
  const [petit, grand] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (!petit.every(w => grand.includes(w))) return false;
  // Mêmes mots exactement (ex. « MEDICAL SERVICE » / « MEDICAL SERVICE SARL ») : même entité
  if (ta.length === tb.length) return true;
  // Sinon, il faut au moins un mot DISTINCTIF en commun (pas seulement « medical », « materiel »…) :
  // « A A Z MEDICAL » ne doit pas être rapproché de « A2S MATERIEL MEDICAL ».
  return petit.some(w => w.length >= 2 && !/^\d+$/.test(w) && !MOTS_GENERIQUES.has(w) && !['au','aux','en','sur','sous','st','ste','lez','les'].includes(w));
}

// Route: données carte (points + rattachement aux commandes)
// Points en double (même fiche, même réseau, même position) — ex. MORYN MEDICAL affiché deux fois :
// on garde le plus ancien, sauf si le doublon porte une note ou une zone différente. Une fois par démarrage.
let _carteDoublonsOk = false;
router.get('/carte/points', requireAuth, async (req, res) => {
  try {
    if (!_carteDoublonsOk) {
      _carteDoublonsOk = true;
      await db.run(`DELETE FROM distributeurs_carte a USING distributeurs_carte b
        WHERE a.client_id IS NOT NULL AND a.client_id = b.client_id AND a.id > b.id
          AND a.reseau IS NOT DISTINCT FROM b.reseau AND a.lat IS NOT DISTINCT FROM b.lat AND a.lng IS NOT DISTINCT FROM b.lng
          AND (COALESCE(a.note_interne,'') = '' OR a.note_interne IS NOT DISTINCT FROM b.note_interne)
          AND (COALESCE(a.zone_chalandise,'') = '' OR a.zone_chalandise IS NOT DISTINCT FROM b.zone_chalandise)`).catch(() => {});
    }
    const annee = req.query.annee ? parseInt(req.query.annee) : new Date().getFullYear();
    const points = await db.all('SELECT * FROM distributeurs_carte ORDER BY reseau, nom');
    // Priorité (T1/T2/T3) par client, pour l'afficher/filtrer sur la carte
    // On récupère aussi le nom pour pouvoir rattacher la priorité par NOM quand
    // le point n'a pas de client_id (la plupart des points importés du KML).
    const prioRows = await db.all(`SELECT id, nom, priorite FROM clients WHERE priorite IS NOT NULL`);
    const prioParClient = {};
    for (const r of prioRows) prioParClient[r.id] = r.priorite;
    // Priorité d'un point : d'abord par client_id, sinon par nom (exact puis rapprochement)
        // Règle « binaire » (demande F. Giulj, déc. 2026) : un point est soit relié à sa fiche
    // client (client_id), soit inconnu. Plus aucun rapprochement par nom ressemblant :
    // « BASTIDE … LIMOGES » récupérait les commandes de toutes les agences Bastide.
    const prioritePour = (p) => {
      if (p.client_id) return prioParClient[p.client_id] || null;
      return null;
    };
    // Options Privilèges / Avantage : par client_id, sinon par nom (comme la priorité)
    const optRows = await db.all(`SELECT id, nom, privileges, avantages FROM clients WHERE privileges IS TRUE OR avantages IS TRUE`);
    const optParClient = {};
    for (const r of optRows) optParClient[r.id] = r;
        const optionsPour = (p) => {
      let r = p.client_id ? optParClient[p.client_id] : null;

      return { privileges: !!(r && r.privileges), avantages: !!(r && r.avantages) };
    };
    const stats = await db.all(`
      SELECT distributeur_nom, client_id,
        COUNT(*) AS nb_commandes,
        SUM(CASE WHEN facture_paiement_statut IN ('impaye','impayé') THEN 1 ELSE 0 END) AS impayes,
        SUM(CASE WHEN statut IS NULL OR statut='Auto' OR statut='En préparation' THEN 1 ELSE 0 END) AS en_cours
      FROM commandes
      WHERE EXTRACT(YEAR FROM date_commande::date) = $1
      GROUP BY distributeur_nom, client_id
    `, [annee]);

    // Année de la DERNIÈRE commande par distributeur (toutes années confondues),
    // pour filtrer l'affichage des points sur la carte selon leur activité récente.
    const dernieres = await db.all(`
      SELECT distributeur_nom, client_id,
        MAX(EXTRACT(YEAR FROM date_commande::date))::int AS derniere_annee
      FROM commandes
      WHERE date_commande IS NOT NULL
      GROUP BY distributeur_nom, client_id
    `);

    // Demandes "absence de retour" par distributeur (pour signaler les distributeurs peu réactifs sur la carte)
    const absRows = await db.all(`
      SELECT client_id, COALESCE(distributeur_nom,'') AS distributeur_nom, COUNT(*)::int AS n
      FROM demandes_info WHERE statut='absence_retour' AND NOT COALESCE(essai_interne,FALSE)
      GROUP BY client_id, COALESCE(distributeur_nom,'')`);
    const absRetourPour = (p) => {
      let cand = [];
      if (p.client_id) cand = absRows.filter(a => a.client_id === p.client_id);
      return cand.reduce((s, a) => s + (a.n || 0), 0);
    };

    const cumul = (liste) => liste.reduce((a, s) => ({
      nb_commandes: a.nb_commandes + (parseInt(s.nb_commandes) || 0),
      impayes:      a.impayes      + (parseInt(s.impayes) || 0),
      en_cours:     a.en_cours     + (parseInt(s.en_cours) || 0)
    }), { nb_commandes: 0, impayes: 0, en_cours: 0 });

    // Dernière année d'un point : max sur les lignes rapprochées (par client_id sinon par nom)
    const derniereAnneePour = (p, trouves) => {
      let cand = [];
      if (p.client_id) cand = dernieres.filter(d => d.client_id === p.client_id);
      const annees = cand.map(d => d.derniere_annee).filter(Boolean);
      return annees.length ? Math.max(...annees) : null;
    };

    const enriched = points.map(p => {
      let trouves = [];
      let lien = 'aucun';
      // Lien uniquement via la fiche client (client_id) : client connu ou non, rien entre les deux
      if (p.client_id) {
        trouves = stats.filter(s => s.client_id === p.client_id);
        lien = 'client';
      }
      return {
        ...p,
        ...cumul(trouves),
        lien_type: lien,
        derniere_annee: derniereAnneePour(p, trouves),
        priorite: prioritePour(p),
        ...optionsPour(p),
        abs_retour: absRetourPour(p),
        noms_rattaches: [...new Set(trouves.map(t => t.distributeur_nom).filter(Boolean))]
      };
    });
    res.json(enriched);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Clé MapTiler éventuelle (fond de carte "pro"). Vide = on utilise le fond sans clé (Esri).
// Paramètre « carte_fond » : 'maptiler' (défaut si une clé existe, bascule auto sur Esri en cas de blocage) ou 'esri'
router.get('/carte/tiles-key', requireAuth, async (req, res) => {
  const cle = process.env.MAPTILER_KEY || process.env.MAPTILER_API_KEY || '';
  let fond = 'maptiler';
  try { const r = await db.get(`SELECT valeur FROM parametres WHERE cle='carte_fond'`); if (r && r.valeur === 'esri') fond = 'esri'; } catch (_) {}
  res.json({ key: fond === 'esri' ? '' : cle, fond: cle ? fond : 'esri', maptiler_configure: !!cle });
});

// Export Excel de la base complète des distributeurs de la carte (table distributeurs_carte).
router.get('/carte/export.xlsx', requireAuth, async (req, res) => {
  try {
    const rows = await db.all('SELECT * FROM distributeurs_carte ORDER BY reseau, nom');
    const data = rows.map(p => ({
      'Réseau': p.reseau || '',
      'Nom': p.nom || '',
      'Description': p.description || '',
      'Adresse': p.adresse || '',
      'CP': p.cp || '',
      'Ville': p.ville || '',
      'Pays': p.pays || '',
      'Téléphone': p.tel || '',
      'Portable': p.portable || '',
      'Email': p.email || '',
      'Latitude': p.lat != null ? Number(p.lat) : '',
      'Longitude': p.lng != null ? Number(p.lng) : '',
      'Zone de chalandise': p.zone_chalandise || '',
      'Rayon (km)': p.rayon_km != null ? Number(p.rayon_km) : '',
      'Note interne': p.note_interne || ''
    }));
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(data);
    ws['!cols'] = [{wch:22},{wch:34},{wch:30},{wch:34},{wch:8},{wch:20},{wch:12},{wch:16},{wch:16},{wch:28},{wch:12},{wch:12},{wch:26},{wch:10},{wch:44}];
    XLSX.utils.book_append_sheet(wb, ws, 'Distributeurs carte');

    // 2ᵉ feuille : « Autres distributeurs (hors carte) » = distributeurs géolocalisés mais pas
    // encore épinglés sur la carte (même source que la couche « Autres distributeurs »).
    const hors = await db.all(
      `SELECT id, nom, ville, cp, adresse, tel, email, lat, lng, priorite, reseau_carte
         FROM clients
        WHERE (sur_carte IS NOT TRUE) AND (type IS DISTINCT FROM 'Particulier')
          AND lat IS NOT NULL AND lng IS NOT NULL
        ORDER BY nom`
    );
    const horsData = hors.map(c => ({
      'Nom': c.nom || '',
      'Réseau': c.reseau_carte || '',
      'Adresse': c.adresse || '',
      'CP': c.cp || '',
      'Ville': c.ville || '',
      'Téléphone': c.tel || '',
      'Email': c.email || '',
      'Priorité': c.priorite || '',
      'Latitude': c.lat != null ? Number(c.lat) : '',
      'Longitude': c.lng != null ? Number(c.lng) : ''
    }));
    const wsH = XLSX.utils.json_to_sheet(horsData.length ? horsData : [{ 'Nom': '', 'Réseau': '', 'Adresse': '', 'CP': '', 'Ville': '', 'Téléphone': '', 'Email': '', 'Priorité': '', 'Latitude': '', 'Longitude': '' }]);
    wsH['!cols'] = [{wch:34},{wch:20},{wch:34},{wch:8},{wch:20},{wch:16},{wch:28},{wch:10},{wch:12},{wch:12}];
    XLSX.utils.book_append_sheet(wb, wsH, 'Autres distrib. (hors carte)');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Disposition', `attachment; filename="distributeurs_carte_${new Date().toISOString().slice(0,10)}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buf);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Route: sauvegarder note interne d'un point
router.put('/carte/points/:id/note', requireAuth, async (req, res) => {
  try {
    const { note } = req.body;
    await db.run('UPDATE distributeurs_carte SET note_interne=$1, updated_at=NOW() WHERE id=$2', [note||null, req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Route: sauvegarder la zone de chalandise (départements) + rayon de couverture d'un point
router.put('/carte/points/:id/zone', requireAuth, async (req, res) => {
  try {
    const { zone, rayon_km } = req.body;
    const rayon = (rayon_km === '' || rayon_km === null || rayon_km === undefined) ? null : parseFloat(rayon_km);
    await db.run('UPDATE distributeurs_carte SET zone_chalandise=$1, rayon_km=$2, updated_at=NOW() WHERE id=$3',
      [zone || null, (Number.isFinite(rayon) && rayon > 0) ? rayon : null, req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Route: modifier la priorité d'un point depuis la carte → écrit sur la fiche client
// Options Privilèges / Avantage depuis la fenêtre « Modifier le distributeur » de la carte :
// écrites sur la fiche client rattachée (même résolution que la priorité) → visibles dans la fiche complète.
router.put('/carte/points/:id/options', requireAuth, async (req, res) => {
  try {
    const pt = await db.get('SELECT id, client_id, nom FROM distributeurs_carte WHERE id=$1', [req.params.id]);
    if (!pt) return res.status(404).json({ error: 'Point introuvable' });
    let clientId = pt.client_id;
    if (!clientId) {
      const c = await db.get('SELECT id FROM clients WHERE LOWER(TRIM(nom))=LOWER(TRIM($1))', [pt.nom]);
      if (c) clientId = c.id;
    }
    if (!clientId) return res.status(400).json({ error: 'Point non relié à une fiche client — Privilèges / Avantage non enregistrables. Choisissez le « Client rattaché ».' });
    const r = await _majOptionsClient(clientId, { privileges: !!req.body.privileges, avantages: !!req.body.avantages });
    res.json({ ok: true, client_id: clientId, ...(r || {}) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/carte/points/:id/priorite', requireAuth, async (req, res) => {
  try {
    const prio = req.body.priorite || null;
    if (prio && !['T1', 'T2', 'T3'].includes(prio)) return res.status(400).json({ error: 'Priorité invalide' });
    const pt = await db.get('SELECT id, client_id, nom FROM distributeurs_carte WHERE id=$1', [req.params.id]);
    if (!pt) return res.status(404).json({ error: 'Point introuvable' });
    let clientId = pt.client_id;
    if (!clientId) {
      const c = await db.get('SELECT id FROM clients WHERE LOWER(TRIM(nom))=LOWER(TRIM($1))', [pt.nom]);
      if (c) clientId = c.id;
    }
    if (!clientId) return res.status(400).json({ error: 'Point non relié à une fiche client — priorité non enregistrable. Reliez-le d\'abord via « Rattacher ».' });
    await db.run('UPDATE clients SET priorite=$1, updated_at=NOW() WHERE id=$2', [prio, clientId]);
    res.json({ ok: true, client_id: clientId, priorite: prio });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Route: distributeurs présents dans Clients/distributeurs mais PAS sur la carte
// (hors Particulier), qui possèdent des coordonnées. Sert au filtre "hors carte".
router.get('/carte/hors-carte', requireAuth, async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT id, nom, ville, cp, adresse, tel, email, lat, lng, priorite, reseau_carte, COALESCE(privileges,FALSE) AS privileges, COALESCE(avantages,FALSE) AS avantages
         FROM clients
        WHERE (sur_carte IS NOT TRUE) AND (type IS DISTINCT FROM 'Particulier')
          AND lat IS NOT NULL AND lng IS NOT NULL`
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin: copie l'adresse réelle (fiche client) sur les points de carte reliés à un client.
// Corrige les points dont l'adresse affichée = le nom. ?dry=1 pour aperçu.
router.post('/admin/carte-sync-adresses', adminOnly, async (req, res) => {
  try {
    const dry = req.query.dry === '1';
    const pts = await db.all(
      `SELECT dc.id, dc.nom, dc.adresse AS adr_actuelle, c.adresse AS adr_client, c.cp AS cp_client, c.ville AS ville_client
         FROM distributeurs_carte dc JOIN clients c ON c.id = dc.client_id
        WHERE c.adresse IS NOT NULL AND TRIM(c.adresse) <> ''
          AND LOWER(TRIM(COALESCE(dc.adresse,''))) IS DISTINCT FROM LOWER(TRIM(c.adresse))`
    );
    const maj = [];
    for (const p of pts) {
      // ne corriger que si l'adresse actuelle est vide ou = au nom, ou différente de la vraie
      const bogus = !p.adr_actuelle || p.adr_actuelle.trim().toLowerCase() === String(p.nom || '').trim().toLowerCase();
      const differente = String(p.adr_actuelle || '').trim().toLowerCase() !== String(p.adr_client || '').trim().toLowerCase();
      if (bogus || differente) {
        maj.push({ id: p.id, nom: p.nom, avant: p.adr_actuelle, apres: p.adr_client });
        if (!dry) await db.run('UPDATE distributeurs_carte SET adresse=$1, cp=COALESCE($2,cp), ville=COALESCE($3,ville), updated_at=NOW() WHERE id=$4',
          [p.adr_client, p.cp_client || null, p.ville_client || null, p.id]);
      }
    }
    res.json({ ok: true, dry, corrigees: maj.length, details: maj.slice(0, 200) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin: géocode par lot les distributeurs hors carte (hors Particulier) sans coordonnées.
// ?limit=N (défaut 40). À lancer plusieurs fois pour tout couvrir.
// ── Recaler les points de la carte sur leur adresse exacte ────────────────
// Avant déc. 2026, les adresses françaises étaient placées au centre de la commune
// (même point pour deux distributeurs d'une ville). GET = aperçu, POST = application.
async function ecartsAdressesCarte(seuilM) {
  const pts = await db.all(`SELECT id, nom, adresse, cp, ville, lat, lng, client_id FROM distributeurs_carte
                            WHERE COALESCE(pays,'France')='France' AND adresse IS NOT NULL AND adresse<>'' AND (cp IS NOT NULL OR ville IS NOT NULL)
                            ORDER BY nom`);
  const rad = x => x * Math.PI / 180;
  const dist = (a, b, c, d) => { const R = 6371000, dl = rad(c - a), dg = rad(d - b);
    const h = Math.sin(dl/2)**2 + Math.cos(rad(a))*Math.cos(rad(c))*Math.sin(dg/2)**2; return 2*R*Math.asin(Math.sqrt(h)); };
  const out = []; let introuvables = 0;
  for (let i = 0; i < pts.length; i += 5) {
    const lot = pts.slice(i, i + 5);
    const res = await Promise.all(lot.map(p => geocoderAdresseFr(p.adresse, p.cp, p.ville).catch(() => null)));
    lot.forEach((p, k) => {
      const g = res[k];
      if (!g) { introuvables++; return; }
      const d = (p.lat == null || p.lng == null) ? null : Math.round(dist(+p.lat, +p.lng, g.lat, g.lng));
      if (d == null || d >= seuilM) out.push({ id: p.id, nom: p.nom, adresse: p.adresse, cp: p.cp, ville: p.ville, client_id: p.client_id,
        lat: p.lat == null ? null : +p.lat, lng: p.lng == null ? null : +p.lng, nouveau_lat: g.lat, nouveau_lng: g.lng, ecart_m: d, trouve: g.display, precision: g.precision });
    });
    await new Promise(r => setTimeout(r, 120)); // reste bien sous la limite de la Géoplateforme
  }
  return { analyses: pts.length, introuvables, ecarts: out.sort((a, b) => (b.ecart_m ?? 1e9) - (a.ecart_m ?? 1e9)) };
}
router.get('/admin/carte/ecarts-adresses', carteWrite, async (req, res) => {
  try { res.json(await ecartsAdressesCarte(Math.max(50, parseInt(req.query.seuil) || 300))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/admin/carte/recaler-adresses', carteWrite, async (req, res) => {
  try {
    const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map(n => parseInt(n)).filter(Boolean);
    if (!ids.length) return res.status(400).json({ error: 'Aucun point sélectionné' });
    let maj = 0; const echecs = [];
    for (const id of ids) {
      const p = await db.get('SELECT id, adresse, cp, ville, client_id FROM distributeurs_carte WHERE id=$1', [id]);
      if (!p) continue;
      const g = await geocoderAdresseFr(p.adresse, p.cp, p.ville);
      if (!g) { echecs.push(id); continue; }
      await db.run('UPDATE distributeurs_carte SET lat=$1, lng=$2, updated_at=NOW() WHERE id=$3', [g.lat, g.lng, id]);
      // La fiche client et ses autres points suivent (même adresse)
      if (p.client_id) {
        await db.run('UPDATE clients SET lat=$1, lng=$2, geocoded_at=NOW() WHERE id=$3', [g.lat, g.lng, p.client_id]);
        await db.run('UPDATE distributeurs_carte SET lat=$1, lng=$2, updated_at=NOW() WHERE client_id=$3 AND id<>$4', [g.lat, g.lng, p.client_id, id]);
      }
      maj++;
      await new Promise(r => setTimeout(r, 60));
    }
    res.json({ ok: true, recales: maj, echecs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/admin/geocoder-hors-carte', carteWrite, async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 40, 100);
    // geocoded_at IS NULL = pas encore tenté (les échecs sont marqués pour ne pas les re-tenter en boucle)
    const rows = await db.all(
      `SELECT id, nom, adresse, cp, ville, pays FROM clients
        WHERE (sur_carte IS NOT TRUE) AND (type IS DISTINCT FROM 'Particulier')
          AND lat IS NULL AND geocoded_at IS NULL
          AND (COALESCE(ville,'')<>'' OR COALESCE(cp,'')<>'')
        ORDER BY id LIMIT $1`, [limit]);
    let ok = 0, ko = 0;
    for (const c of rows) {
      try {
        const geo = await geocoderClient(c);
        if (geo && geo.lat && geo.lng) {
          await db.run('UPDATE clients SET lat=$1, lng=$2, geocoded_at=NOW() WHERE id=$3', [geo.lat, geo.lng, c.id]);
          ok++;
        } else {
          await db.run('UPDATE clients SET geocoded_at=NOW() WHERE id=$1', [c.id]); // marque "tenté, échoué"
          ko++;
        }
      } catch (_) { ko++; }
      await new Promise(r => setTimeout(r, 1100)); // respect du débit Nominatim (~1/s)
    }
    const reste = await db.get(
      `SELECT COUNT(*)::int AS n FROM clients
        WHERE (sur_carte IS NOT TRUE) AND (type IS DISTINCT FROM 'Particulier')
          AND lat IS NULL AND geocoded_at IS NULL
          AND (COALESCE(ville,'')<>'' OR COALESCE(cp,'')<>'')`);
    res.json({ ok: true, geocodes: ok, echecs: ko, restants: reste ? reste.n : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin: réarme le géocodage (geocoded_at=NULL) des distributeurs hors carte encore sans
// coordonnées mais qui ont au moins une ville/CP — pour re-tenter avec le repli commune.
router.post('/admin/reset-geocodage-hors-carte', adminOnly, async (req, res) => {
  try {
    const r = await db.run(
      `UPDATE clients SET geocoded_at=NULL
        WHERE (sur_carte IS NOT TRUE) AND (type IS DISTINCT FROM 'Particulier')
          AND lat IS NULL AND geocoded_at IS NOT NULL
          AND (COALESCE(ville,'')<>'' OR COALESCE(cp,'')<>'')`);
    const n = await db.get(
      `SELECT COUNT(*)::int AS n FROM clients
        WHERE (sur_carte IS NOT TRUE) AND (type IS DISTINCT FROM 'Particulier')
          AND lat IS NULL AND geocoded_at IS NULL
          AND (COALESCE(ville,'')<>'' OR COALESCE(cp,'')<>'')`);
    res.json({ ok: true, a_regeocoder: n ? n.n : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Admin: enrichit l'adresse des distributeurs hors carte depuis VosFactures (via vf_id),
// quand l'adresse app est vide ou sans numéro de rue. Réarme le géocodage (geocoded_at=NULL).
// ?limit=N (défaut 40). À lancer avant le géocodage pour améliorer le taux de réussite.
router.post('/admin/enrichir-adresses-vf', carteWrite, async (req, res) => {
  try {
    if (!process.env.VOSFACTURES_API_TOKEN || !process.env.VOSFACTURES_ACCOUNT) return res.json({ ok: false, reason: 'VosFactures non configuré' });
    const axios = require('axios');
    const vfApi = axios.create({
      baseURL: `https://${process.env.VOSFACTURES_ACCOUNT}.vosfactures.fr`,
      timeout: 8000, params: { api_token: process.env.VOSFACTURES_API_TOKEN }
    });
    const limit = Math.min(parseInt(req.query.limit) || 40, 100);
    // hors carte, non particulier, vf_id présent, adresse vide ou sans chiffre (donc pas une vraie rue), pas encore enrichie
    const rows = await db.all(
      `SELECT id, nom, vf_id, adresse, cp, ville FROM clients
        WHERE (sur_carte IS NOT TRUE) AND (type IS DISTINCT FROM 'Particulier')
          AND vf_id IS NOT NULL AND lat IS NULL AND geocoded_at IS NULL
          AND (adresse IS NULL OR TRIM(adresse)='' OR adresse !~ '[0-9]')
        ORDER BY id LIMIT $1`, [limit]);
    let maj = 0, sansRue = 0, err = 0;
    for (const c of rows) {
      try {
        const { data } = await vfApi.get('/clients/' + c.vf_id + '.json');
        const street = String((data && data.street) || '').replace(/\r?\n/g, ' ').trim();
        if (street && /[0-9]/.test(street)) {
          await db.run(
            `UPDATE clients SET adresse=$1, cp=COALESCE(NULLIF($2,''),cp), ville=COALESCE(NULLIF($3,''),ville), geocoded_at=NULL WHERE id=$4`,
            [street, String((data.post_code || '')).trim(), String((data.city || '')).trim(), c.id]);
          maj++;
        } else {
          // pas d'adresse rue exploitable côté VF : on marque comme tenté pour ne pas boucler
          await db.run('UPDATE clients SET geocoded_at=COALESCE(geocoded_at, NOW()) WHERE id=$1', [c.id]);
          sansRue++;
        }
      } catch (_) { err++; }
      await new Promise(r => setTimeout(r, 130));
    }
    res.json({ ok: true, enrichis: maj, sans_rue_vf: sansRue, erreurs: err, traites: rows.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Bascule une liste de clients en "Particulier" (allège la liste des distributeurs hors carte)
router.post('/admin/passer-particulier', adminOnly, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(function(x){ return parseInt(x); }).filter(function(x){ return Number.isInteger(x); }) : [];
    if (!ids.length) return res.status(400).json({ error: 'Aucun id fourni' });
    const r = await db.run(
      `UPDATE clients SET type='Particulier', sur_carte=false, updated_at=NOW() WHERE id = ANY($1::int[])`, [ids]);
    res.json({ ok: true, demandes: ids.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Corrige la ville d'un client (contrôle ville ↔ code postal depuis la carte)
router.put('/clients/:id/ville', requireAuth, async (req, res) => {
  try {
    const ville = String(req.body.ville || '').trim();
    if (!ville) return res.status(400).json({ error: 'Ville requise' });
    await db.run('UPDATE clients SET ville=$1, updated_at=NOW() WHERE id=$2', [ville, req.params.id]);
    res.json({ ok: true, ville });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Route: liste des clients pour rattachement manuel
router.get('/carte/clients-liste', requireAuth, async (req, res) => {
  try {
    const rows = await db.all(
      "SELECT id, nom, ville, sur_carte FROM clients WHERE type <> 'Particulier' ORDER BY nom"
    );
    res.json(rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Route debug: lister tous les noms de distributeurs des commandes
router.get('/carte/debug-noms', requireAuth, async (req, res) => {
  try {
    const q = (req.query.q || '').toLowerCase();
    const commandes = await db.all("SELECT DISTINCT distributeur_nom FROM commandes WHERE distributeur_nom IS NOT NULL ORDER BY distributeur_nom");
    const carte = await db.all("SELECT DISTINCT nom, reseau FROM distributeurs_carte ORDER BY nom");
    const cmdNoms = commandes.map(c => c.distributeur_nom).filter(n => !q || n.toLowerCase().includes(q));
    const carteNoms = carte.filter(c => !q || c.nom.toLowerCase().includes(q));
    res.json({ commandes: cmdNoms, carte: carteNoms });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Route: compteurs par réseau
router.get('/carte/reseaux', requireAuth, async (req, res) => {
  try {
    const rows = await db.all('SELECT reseau, COUNT(*) AS nb FROM distributeurs_carte GROUP BY reseau');
    res.json(rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Fin Carte ─────────────────────────────────────────────────────

// ── Fiche distributeur créée à partir d'un point de la carte (lien par identifiant, plus de rapprochement par nom) ──
async function _creerFicheDepuisPoint(pt) {
  const token = crypto.randomBytes(20).toString('hex');
  const cl = await db.run(
    `INSERT INTO clients (nom, email, tel, portable, adresse, cp, ville, pays, type, token_portail, sur_carte, reseau_carte, lat, lng, geocoded_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Distributeur',$9,TRUE,$10,$11,$12,NOW()) RETURNING id`,
    [pt.nom, pt.email || null, fmtTel(pt.tel) || null, fmtTel(pt.portable) || null, pt.adresse || null, pt.cp || null, pt.ville || null,
     pt.pays || 'France', token, pt.reseau || 'base', pt.lat, pt.lng]);
  await db.run('UPDATE distributeurs_carte SET client_id=$1, updated_at=NOW() WHERE id=$2', [cl.id, pt.id]);
  return cl.id;
}
// Point relié à une fiche : la fiche récupère les coordonnées du point qui lui manquent (e-mail, téléphones, adresse, position)
async function _completerFicheDepuisPoint(clientId, pt) {
  if (!clientId || !pt) return;
  await db.run(`UPDATE clients SET sur_carte=TRUE, reseau_carte=COALESCE(NULLIF(reseau_carte,''),$2) WHERE id=$1`, [clientId, pt.reseau || null]);
  await db.run(`UPDATE clients SET email=COALESCE(NULLIF(email,''),$2), tel=COALESCE(NULLIF(tel,''),$3), portable=COALESCE(NULLIF(portable,''),$4),
      adresse=COALESCE(NULLIF(adresse,''),$5), cp=COALESCE(NULLIF(cp,''),$6), ville=COALESCE(NULLIF(ville,''),$7), lat=COALESCE(lat,$8), lng=COALESCE(lng,$9)
    WHERE id=$1`, [clientId, pt.email || null, fmtTel(pt.tel) || null, fmtTel(pt.portable) || null, pt.adresse || null, pt.cp || null, pt.ville || null, pt.lat, pt.lng]);
}
// Modification d'un point relié : chaque champ CHANGÉ sur la carte est recopié sur la fiche (nom, adresse,
// téléphones, e-mail, position, réseau) ; les autres points de la même fiche suivent. Renvoie la liste des champs recopiés.
async function _ficheDepuisPointModifie(clientId, avant, pt) {
  if (!clientId || !pt) return [];
  // Point qui vient d'être relié à cette fiche : on ne fait que compléter ses champs vides (pas d'écrasement)
  if (!avant || avant.client_id !== pt.client_id) return [];
  const chg = k => String((avant && avant[k]) == null ? '' : avant[k]).trim() !== String(pt[k] == null ? '' : pt[k]).trim();
  const sets = [], vals = [], faits = [];
  const maj = (col, v, lib) => { sets.push(`${col}=$${vals.length + 1}`); vals.push(v); if (lib && !faits.includes(lib)) faits.push(lib); };
  if (chg('nom') && String(pt.nom || '').trim()) maj('nom', String(pt.nom).trim(), 'nom');
  if (chg('adresse')) { const [a1, ...a2] = String(pt.adresse || '').split(' — '); maj('adresse', a1.trim() || null, 'adresse'); maj('adresse2', a2.join(' — ').trim() || null); }
  if (chg('cp')) maj('cp', pt.cp || null, 'code postal');
  if (chg('ville')) maj('ville', pt.ville || null, 'ville');
  if (chg('tel')) maj('tel', fmtTel(pt.tel) || null, 'téléphone');
  if (chg('portable')) maj('portable', fmtTel(pt.portable) || null, 'portable');
  if (chg('email')) maj('email', pt.email || null, 'e-mail');
  if (chg('pays') && pt.pays) maj('pays', pt.pays);
  if (chg('reseau') && pt.reseau) maj('reseau_carte', pt.reseau, 'réseau');
  if ((chg('lat') || chg('lng')) && pt.lat != null && pt.lng != null) { maj('lat', pt.lat); maj('lng', pt.lng); sets.push('geocoded_at=NOW()'); }
  if (!vals.length) return [];
  vals.push(clientId);
  await db.run(`UPDATE clients SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length}`, vals);
  // Autres points de la même fiche (doublons de réseau) : mêmes coordonnées
  await db.run(`UPDATE distributeurs_carte SET nom=$1, adresse=$2, cp=$3, ville=$4, tel=$5, portable=$6, email=$7, lat=COALESCE($8,lat), lng=COALESCE($9,lng), updated_at=NOW()
      WHERE client_id=$10 AND id<>$11`, [pt.nom, pt.adresse || null, pt.cp || null, pt.ville || null, pt.tel || null, pt.portable || null, pt.email || null, pt.lat, pt.lng, clientId, pt.id]);
  return faits;
}

// Bouton « Créer la fiche » d'un point existant sans fiche
router.post('/carte/points/:id/creer-fiche', requireAuth, async (req, res) => {
  try {
    const pt = await db.get('SELECT * FROM distributeurs_carte WHERE id=$1', [req.params.id]);
    if (!pt) return res.status(404).json({ error: 'Point introuvable' });
    if (pt.client_id) return res.json({ ok: true, client_id: pt.client_id, deja: true });
    const c = await _diTrouverClient(pt.nom);
    if (c) { await db.run('UPDATE distributeurs_carte SET client_id=$1, updated_at=NOW() WHERE id=$2', [c.id, pt.id]); await _completerFicheDepuisPoint(c.id, pt); return res.json({ ok: true, client_id: c.id, relie: true }); }
    res.json({ ok: true, client_id: await _creerFicheDepuisPoint(pt), cree: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── CRUD point carte (ajout/modif/suppression manuelle) ──────────
router.post('/carte/points', requireAuth, async (req, res) => {
  try {
    const { reseau, nom, adresse, cp, ville, tel, portable, email, lat, lng, pays } = req.body;
    let { client_id } = req.body;
    if (!reseau || !nom || lat == null || lng == null)
      return res.status(400).json({ error: 'reseau, nom, lat, lng requis' });
    // Fiche distributeur au même nom (même département) : le point y est relié automatiquement
    if (!client_id) { try { const c = await _diTrouverClient(nom); if (c) { const f = await db.get('SELECT cp FROM clients WHERE id=$1', [c.id]); if (!cp || !f.cp || String(f.cp).slice(0, 2) === String(cp).slice(0, 2)) client_id = c.id; } } catch (_) {} }
    const row = await db.get(
      `INSERT INTO distributeurs_carte (reseau, nom, adresse, cp, ville, tel, portable, email, lat, lng, client_id, pays)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [reseau, nom, adresse||null, cp||null, ville||null, tel||null, portable||null, email||null,
       parseFloat(lat), parseFloat(lng), client_id || null, pays || 'France']
    );
    // Pas de fiche au même nom : on la crée (option cochée par défaut), reliée au point par son identifiant
    if (row && !row.client_id && req.body.creer_fiche) { row.client_id = await _creerFicheDepuisPoint(row); row.fiche_creee = true; }
    else if (row && row.client_id) await _completerFicheDepuisPoint(row.client_id, row);
    res.json({ ok: true, point: row });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/carte/points/:id', requireAuth, async (req, res) => {
  try {
    const { reseau, nom, adresse, cp, ville, tel, portable, email, lat, lng, client_id, pays } = req.body;
    const avantPt = await db.get('SELECT * FROM distributeurs_carte WHERE id=$1', [req.params.id]);
    const row = await db.get(
      `UPDATE distributeurs_carte SET
        reseau=COALESCE($1,reseau), nom=COALESCE($2,nom), adresse=$3, cp=$4, ville=$5,
        tel=$6, email=$7, lat=COALESCE($8,lat), lng=COALESCE($9,lng),
        client_id=$10, pays=COALESCE($11,pays), portable=$13, updated_at=NOW()
       WHERE id=$12 RETURNING *`,
      [reseau||null, nom||null, adresse||null, cp||null, ville||null, tel||null, email||null,
       lat!=null?parseFloat(lat):null, lng!=null?parseFloat(lng):null,
       client_id ? parseInt(client_id) : null, pays||null, req.params.id, portable||null]
    );
    if (!row) return res.status(404).json({ error: 'Point introuvable' });
    if (!row.client_id && req.body.creer_fiche) { row.client_id = await _creerFicheDepuisPoint(row); row.fiche_creee = true; }
    else if (row.client_id) {
      row.fiche_maj = await _ficheDepuisPointModifie(row.client_id, avantPt, row);
      await _completerFicheDepuisPoint(row.client_id, row);
    }
    res.json({ ok: true, point: row });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.delete('/carte/points/:id', requireAuth, async (req, res) => {
  try {
    await db.run('DELETE FROM distributeurs_carte WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Géocodage d'une adresse (pour trouver lat/lng lors de l'ajout manuel)
router.get('/carte/geocode-adresse', requireAuth, async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json({ found: false });
    const pays = (req.query.pays || '').trim() || null;
    const trouve = await geocoderLibre(q, pays);
    if (trouve) res.json({ found: true, ...trouve });
    else res.json({ found: false });
  } catch(e) { res.status(500).json({ error: e.message }); }
});



// ── Géocodage multi-pays ──────────────────────────────────────────
const PAYS_ISO = {
  'France':'fr', 'Sweden':'se', 'UK':'gb', 'Germany':'de', 'Spain':'es', 'Italy':'it',
  'Belgium':'be', 'Switzerland':'ch', 'Netherlands':'nl', 'Luxembourg':'lu',
  'Portugal':'pt', 'Denmark':'dk', 'Norway':'no', 'Finland':'fi', 'Austria':'at', 'Ireland':'ie'
};

// Géocodage France via l'API du gouvernement (geo.api.gouv.fr) : fiable, sans
// limite de débit — contrairement à Nominatim qui bloque l'IP du serveur en usage
// intensif (d'où certains codes postaux "qui ne marchent pas" sur la carte).
async function geocoderGouvFr(requete) {
  const axios = require('axios');
  const s = String(requete || '');
  const cpM = s.match(/\b(\d{5})\b/);
  // 0) Adresse complète (numéro + rue) : position exacte via la Base Adresse Nationale
  if (cpM) {
    const avant = s.slice(0, s.indexOf(cpM[1])).replace(/[\s,]+$/, '').trim();
    const apres = s.slice(s.indexOf(cpM[1]) + 5).replace(/^[\s,]+/, '').split(',')[0].replace(/\bfrance\b/ig, '').trim();
    if (avant) { const p = await geocoderAdresseFr(avant, cpM[1], apres); if (p) return p; }
  } else if (s.split(',').length >= 2) {
    const parts = s.split(',').map(x => x.trim()).filter(Boolean);
    const p = await geocoderAdresseFr(parts[0], '', parts.slice(1).join(' ').replace(/\bfrance\b/ig, ''));
    if (p) return p;
  }
  // 1) Par code postal : le plus robuste (marche même si la ville est mal orthographiée).
  if (cpM) {
    try {
      const { data } = await axios.get('https://geo.api.gouv.fr/communes', { params: { codePostal: cpM[1], fields: 'centre', format: 'json' }, timeout: 6000 });
      if (data && data.length && data[0].centre && data[0].centre.coordinates)
        return { lat: data[0].centre.coordinates[1], lng: data[0].centre.coordinates[0], display: data[0].nom || '' };
    } catch (_) {}
  }
  // 2) Par nom de commune : on isole le segment ville (après le CP, sinon dernier segment).
  let ville = '';
  if (cpM) ville = s.slice(s.indexOf(cpM[1]) + 5).replace(/^[\s,]+/, '').split(',')[0].trim();
  else { const parts = s.split(','); ville = (parts[parts.length - 1] || '').trim(); }
  ville = ville.replace(/\bfrance\b/ig, '').replace(/\d/g, '').trim();
  if (ville) {
    try {
      const { data } = await axios.get('https://geo.api.gouv.fr/communes', { params: { nom: ville, fields: 'centre', boost: 'population', limit: 1 }, timeout: 6000 });
      if (data && data.length && data[0].centre && data[0].centre.coordinates)
        return { lat: data[0].centre.coordinates[1], lng: data[0].centre.coordinates[0], display: data[0].nom || '' };
    } catch (_) {}
  }
  return null;
}

// Interroge Nominatim en ciblant le pays, puis sans restriction si rien n'est trouvé
async function geocoderLibre(requete, pays) {
  const axios = require('axios');
  // France : on privilégie l'API du gouvernement (fiable, sans limite) avant Nominatim.
  if (!pays || pays === 'France') {
    const gouv = await geocoderGouvFr(requete);
    if (gouv) return gouv;
  }
  const iso = PAYS_ISO[pays] || null;
  // Pays explicite : on cible ce pays, puis on élargit.
  // Pays non précisé : on privilégie la France, puis le monde entier.
  const essais = pays
    ? [ { q: requete + ', ' + pays, iso: iso },
        { q: requete + ', ' + pays, iso: null },
        { q: requete, iso: null } ]
    : [ { q: requete + ', France', iso: 'fr' },
        { q: requete, iso: null } ];
  for (const essai of essais) {
    try {
      const params = { q: essai.q, format: 'json', limit: 1 };
      if (essai.iso) params.countrycodes = essai.iso;
      const { data } = await axios.get('https://nominatim.openstreetmap.org/search', {
        params,
        headers: { 'User-Agent': 'EloflexSAV/1.0 (info@eloflex.fr)' },
        timeout: 8000
      });
      if (data && data.length) {
        return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon), display: data[0].display_name };
      }
    } catch(e) { /* on passe à l'essai suivant */ }
    await new Promise(r => setTimeout(r, 1100)); // limite Nominatim : 1 requête/seconde
  }
  return null;
}

// ── Synchronisation client -> point sur la carte ─────────────────
// Crée, met à jour ou retire le point carte d'un client selon son flag sur_carte.
async function syncClientCarte(clientId) {
  const cl = await db.get('SELECT * FROM clients WHERE id=$1', [clientId]);
  if (!cl) return { ok: false, reason: 'client introuvable' };

  let existant = await db.get('SELECT * FROM distributeurs_carte WHERE client_id=$1', [clientId]);
  // Point déjà créé à la main sur la carte, au même nom et non relié : on le relie à la fiche (pas de doublon)
  if (!existant && cl.sur_carte) {
    const orphelins = (await db.all('SELECT * FROM distributeurs_carte WHERE client_id IS NULL AND nom ILIKE $1', ['%' + String(cl.nom || '').trim().slice(0, 60).replace(/[%_]/g, '') + '%']))
      .filter(p => normNom(p.nom) === normNom(cl.nom) && (!cl.cp || !p.cp || String(p.cp).slice(0, 2) === String(cl.cp).slice(0, 2)));
    if (orphelins.length) {
      existant = orphelins[0];
      await db.run('UPDATE distributeurs_carte SET client_id=$1, updated_at=NOW() WHERE id=$2', [clientId, existant.id]);
      // La fiche récupère les coordonnées saisies sur le point (e-mail, téléphone, position) si elle ne les a pas
      await db.run(`UPDATE clients SET email=COALESCE(NULLIF(email,''),$2), tel=COALESCE(NULLIF(tel,''),$3), portable=COALESCE(NULLIF(portable,''),$4),
        lat=COALESCE(lat,$5), lng=COALESCE(lng,$6) WHERE id=$1`, [clientId, existant.email || null, existant.tel || null, existant.portable || null, existant.lat, existant.lng]);
      Object.assign(cl, await db.get('SELECT * FROM clients WHERE id=$1', [clientId]));
    }
  }

  // Décoché : on retire le point créé depuis la fiche client
  if (!cl.sur_carte) {
    if (existant) await db.run('DELETE FROM distributeurs_carte WHERE id=$1', [existant.id]);
    return { ok: true, action: existant ? 'retire' : 'rien' };
  }

  const reseau = cl.reseau_carte || (existant && existant.reseau) || 'base';

  // Coordonnées : celles du client, sinon géocodage
  let lat = cl.lat, lng = cl.lng;
  let precision = 'existante';
  if (lat == null || lng == null) {
    if (!cl.ville && !cl.cp) return { ok: false, reason: 'ville ou code postal manquant — impossible de localiser ce client' };
    // On tente d'abord l'adresse complète (précise au numéro), puis on retombe sur CP + ville
    const tentatives = [];
    if (cl.adresse) tentatives.push({ q: [cl.adresse, cl.cp, cl.ville].filter(Boolean).join(', '), p: 'adresse' });
    if (cl.cp || cl.ville) tentatives.push({ q: [cl.cp, cl.ville].filter(Boolean).join(' '), p: 'ville' });
    for (const tent of tentatives) {
      const trouve = await geocoderLibre(tent.q, cl.pays);
      if (trouve) { lat = trouve.lat; lng = trouve.lng; precision = tent.p; break; }
    }
    if (lat == null || lng == null) {
      return { ok: false, reason: 'adresse introuvable' + (cl.pays && cl.pays !== 'France' ? ' en ' + cl.pays : '') + ' — positionnez le point manuellement depuis la carte' };
    }
    await db.run('UPDATE clients SET lat=$1, lng=$2, geocoded_at=NOW() WHERE id=$3', [lat, lng, clientId]);
  }

  const adrCarte = [cl.adresse, cl.adresse2].filter(Boolean).join(' — ') || null;

  if (existant) {
    await db.run(
      `UPDATE distributeurs_carte SET reseau=$1, nom=$2, adresse=$3, cp=$4, ville=$5,
       tel=$6, email=$7, lat=$8, lng=$9, pays=$10, portable=$12, updated_at=NOW() WHERE id=$11`,
      [reseau, cl.nom, adrCarte, cl.cp||null, cl.ville||null, cl.tel||null, cl.email||null,
       lat, lng, cl.pays||'France', existant.id, cl.portable||null]
    );
    // Autres points reliés à la même fiche : mêmes nom et coordonnées (leur réseau est conservé)
    await db.run(`UPDATE distributeurs_carte SET nom=$1, adresse=$2, cp=$3, ville=$4, tel=$5, email=$6, portable=$7, lat=$8, lng=$9, pays=$10, updated_at=NOW()
        WHERE client_id=$11 AND id<>$12`, [cl.nom, adrCarte, cl.cp||null, cl.ville||null, cl.tel||null, cl.email||null, cl.portable||null, lat, lng, cl.pays||'France', clientId, existant.id]);
    return { ok: true, action: 'maj', lat, lng, precision };
  }
  await db.run(
    `INSERT INTO distributeurs_carte (reseau, nom, adresse, cp, ville, tel, email, lat, lng, pays, client_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [reseau, cl.nom, adrCarte, cl.cp||null, cl.ville||null, cl.tel||null, cl.email||null,
     lat, lng, cl.pays||'France', clientId]
  );
  return { ok: true, action: 'cree', lat, lng, precision };
}

// Resynchronise tous les clients marqués « sur la carte »
router.post('/carte/sync-clients', requireAuth, async (req, res) => {
  try {
    const clients = await db.all('SELECT id FROM clients WHERE sur_carte = TRUE');
    let ok = 0; const echecs = [];
    for (const c of clients) {
      const r = await syncClientCarte(c.id);
      if (r.ok) ok++; else echecs.push({ id: c.id, raison: r.reason });
      await new Promise(r => setTimeout(r, 1100)); // limite Nominatim
    }
    res.json({ ok: true, synchronises: ok, echecs });
  } catch(e) { res.status(500).json({ error: e.message }); }
});


// ══════════════════════════════════════════════════════════════════
// ── SAUVEGARDE DE LA BASE ────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════

// Toutes les tables métier. Les empreintes de mots de passe sont exclues :
// recréer quelques comptes est trivial, diffuser leurs empreintes ne l'est pas.
const TABLES_SAUVEGARDE = [
  'clients', 'commandes', 'commandes_lignes', 'commandes_retour_lignes',
  'fauteuils', 'interventions', 'intervention_produits', 'intervention_photos',
  'intervention_commentaires', 'intervention_historique',
  'catalogue', 'commande_notes', 'clients_finaux', 'distributeurs_carte',
  'devis', 'devis_relances', 'transferts_fauteuils', 'retours_suede',
  'alertes', 'parametres'
];

async function construireSauvegarde() {
  const donnees = {}, resume = {};
  for (const table of TABLES_SAUVEGARDE) {
    try {
      const lignes = await db.all(`SELECT * FROM ${table}`);
      donnees[table] = lignes; resume[table] = lignes.length;
    } catch (e) {
      donnees[table] = []; resume[table] = `erreur : ${e.message}`;
    }
  }
  try {
    const users = await db.all('SELECT id, email, nom, role, pays, permissions, created_at FROM users');
    donnees.users = users; resume.users = users.length;
  } catch (_) { donnees.users = []; resume.users = 'erreur'; }

  return {
    meta: {
      application: 'sav-eloflex',
      genere_le: new Date().toISOString(),
      mots_de_passe_exclus: true,
      resume
    },
    donnees
  };
}

router.get('/sauvegarde/export', adminOnly, async (req, res) => {
  try {
    const sauvegarde = await construireSauvegarde();
    const nom = `sauvegarde-sav-eloflex-${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${nom}"`);
    res.send(JSON.stringify(sauvegarde, null, 2));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Restauration depuis un fichier de sauvegarde JSON (produit par /sauvegarde/export).
// Vide puis réinsère chaque table dans l'ordre parents→enfants, en transaction.
// Ordre des tables important pour respecter les clés étrangères.
const ORDRE_RESTAURATION = [
  'parametres', 'clients', 'clients_finaux', 'catalogue', 'distributeurs_carte',
  'fauteuils', 'commandes', 'commandes_lignes', 'commandes_retour_lignes',
  'commande_notes', 'interventions', 'intervention_produits', 'intervention_photos',
  'intervention_commentaires', 'intervention_historique',
  'devis', 'devis_relances', 'transferts_fauteuils', 'retours_suede', 'alertes'
];
router.post('/sauvegarde/restaurer', adminOnly, async (req, res) => {
  const sauvegarde = req.body;
  if (!sauvegarde || !sauvegarde.donnees) {
    return res.status(400).json({ error: 'Fichier de sauvegarde invalide (clé "donnees" absente)' });
  }
  const donnees = sauvegarde.donnees;
  const pgClient = await db.pool.connect();
  const rapport = {};
  try {
    await pgClient.query('BEGIN');
    // 1) Vider les tables dans l'ordre inverse (enfants→parents) pour ne pas violer les FK
    for (const table of [...ORDRE_RESTAURATION].reverse()) {
      try { await pgClient.query(`DELETE FROM ${table}`); } catch (_) {}
    }
    // 2) Réinsérer dans l'ordre parents→enfants
    for (const table of ORDRE_RESTAURATION) {
      const lignes = Array.isArray(donnees[table]) ? donnees[table] : [];
      if (!lignes.length) { rapport[table] = 0; continue; }
      let n = 0;
      for (const ligne of lignes) {
        const cols = Object.keys(ligne);
        if (!cols.length) continue;
        const placeholders = cols.map((_, i) => `$${i + 1}`).join(',');
        const valeurs = cols.map(c => {
          const v = ligne[c];
          // Réencoder les objets/tableaux (colonnes JSON) en chaîne JSON
          if (v !== null && typeof v === 'object') return JSON.stringify(v);
          return v;
        });
        try {
          await pgClient.query(
            `INSERT INTO ${table} (${cols.map(c => `"${c}"`).join(',')}) VALUES (${placeholders})`,
            valeurs
          );
          n++;
        } catch (e) { /* ligne ignorée si incompatible, on continue */ }
      }
      rapport[table] = n;
      // 3) Réajuster la séquence d'auto-increment sur id si présente
      if (cols_ont_id(lignes[0])) {
        try {
          await pgClient.query(
            `SELECT setval(pg_get_serial_sequence('${table}','id'), COALESCE((SELECT MAX(id) FROM ${table}),1), true)`
          );
        } catch (_) {}
      }
    }
    await pgClient.query('COMMIT');
    res.json({ ok: true, rapport });
  } catch (e) {
    await pgClient.query('ROLLBACK');
    res.status(500).json({ error: e.message, rapport });
  } finally {
    pgClient.release();
  }
});
function cols_ont_id(ligne) { return ligne && Object.prototype.hasOwnProperty.call(ligne, 'id'); }

router.get('/sauvegarde/resume', adminOnly, async (req, res) => {
  try {
    const tables = {}; let total = 0;
    for (const table of [...TABLES_SAUVEGARDE, 'users']) {
      try {
        const r = await db.get(`SELECT COUNT(*)::int AS nb FROM ${table}`);
        tables[table] = r.nb; total += r.nb;
      } catch (_) { tables[table] = null; }
    }
    const dernier = await db.get(
      "SELECT created_at FROM sync_log WHERE type='sauvegarde' AND status='ok' ORDER BY created_at DESC LIMIT 1"
    );
    res.json({ ok: true, tables, total_lignes: total, derniere_sauvegarde: dernier ? dernier.created_at : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

async function envoyerSauvegardeHebdo(forcer) {
  try {
    if (!forcer && new Date().getDay() !== 1) return { ignore: 'pas un lundi' };
    if (!process.env.BREVO_API_KEY) return { ignore: 'BREVO_API_KEY absente' };

    const sauvegarde = await construireSauvegarde();
    const zlib = require('zlib');
    const compresse = zlib.gzipSync(Buffer.from(JSON.stringify(sauvegarde), 'utf8'), { level: 9 });
    const base64 = compresse.toString('base64');
    const date = new Date().toISOString().slice(0, 10);
    const poids = (compresse.length / 1024 / 1024).toFixed(2);
    const tropLourd = base64.length > 6 * 1024 * 1024;

    const lignes = Object.entries(sauvegarde.meta.resume)
      .filter(([, v]) => typeof v === 'number' && v > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([t, n]) => `<tr><td style="padding:3px 10px;border:1px solid #e5e7eb">${t}</td>` +
                       `<td style="padding:3px 10px;border:1px solid #e5e7eb;text-align:right">${n}</td></tr>`).join('');

    await sendBrevoMail({
      from: 'sav@eloflex.fr', fromName: 'Eloflex SAV', to: 'info@eloflex.fr',
      subject: `[Eloflex] Sauvegarde de la base — ${date}`,
      html: `<div style="font-family:Arial,sans-serif;max-width:560px">
        <div style="background:#1F3A5F;padding:18px 22px;border-radius:8px 8px 0 0">
          <h2 style="color:#fff;margin:0;font-size:17px">Sauvegarde hebdomadaire</h2>
          <div style="color:#A8C4E0;font-size:13px">${date}</div>
        </div>
        <div style="background:#fff;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:20px">
          ${tropLourd
            ? `<p style="color:#b45309"><strong>Sauvegarde trop volumineuse pour être jointe (${poids} Mo compressés).</strong><br>
                 Téléchargez-la depuis l'application : Paramètres → Sauvegarde.</p>`
            : `<p style="font-size:14px;margin-top:0">Sauvegarde complète en pièce jointe
                 (<strong>${poids} Mo</strong> compressés). Conservez-la hors de l'application.</p>`}
          <table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:12px">
            <tr style="background:#f8f9fa"><th style="padding:5px 10px;border:1px solid #e5e7eb;text-align:left">Table</th>
            <th style="padding:5px 10px;border:1px solid #e5e7eb;text-align:right">Lignes</th></tr>${lignes}
          </table>
          <p style="font-size:11px;color:#999;margin-top:16px">Les empreintes de mots de passe ne sont pas incluses.</p>
        </div></div>`,
      attachments: tropLourd ? [] : [{ content: base64, name: `sauvegarde-sav-eloflex-${date}.json.gz` }]
    });
    return { ok: true, poids_mo: poids, joint: !tropLourd };
  } catch (e) {
    console.error('[SAUVEGARDE ERR]', e.message);
    return { ok: false, erreur: e.message };
  }
}

router.post('/sauvegarde/envoyer', adminOnly, async (req, res) => {
  res.json(await envoyerSauvegardeHebdo(true));
});

// ══════════════════════════════════════════════════════════════════
// ── TÂCHES PLANIFIÉES ────────────────────────────────────────────
// Le service redémarre souvent : on journalise chaque exécution pour
// qu'une tâche ne parte pas deux fois le même jour.
// ══════════════════════════════════════════════════════════════════

async function dejaFaitAujourdhui(tache) {
  try {
    const r = await db.get(
      "SELECT 1 AS ok FROM sync_log WHERE type=$1 AND status='ok' AND created_at::date = CURRENT_DATE LIMIT 1",
      [tache]
    );
    return !!r;
  } catch (_) { return false; }
}

async function journaliser(tache, statut, message) {
  try {
    await db.run('INSERT INTO sync_log (type, status, message) VALUES ($1,$2,$3)',
      [tache, statut, String(message || '').slice(0, 500)]);
  } catch (_) { /* la journalisation ne doit jamais bloquer */ }
}

async function executerTachesQuotidiennes(forcer) {
  const bilan = {};
  const taches = [
    ['alerte-impayes',   alerterImpayes],
    ['rapport-mensuel',  envoyerRapportMensuel],
    ['sauvegarde',       envoyerSauvegardeHebdo]
  ];
  for (const [nom, fn] of taches) {
    if (!forcer && await dejaFaitAujourdhui(nom)) { bilan[nom] = 'déjà exécutée aujourd\u2019hui'; continue; }
    try {
      const r = await fn();
      bilan[nom] = (r && r.ignore) ? r.ignore : 'exécutée';
      await journaliser(nom, 'ok', bilan[nom]);
    } catch (e) {
      bilan[nom] = 'erreur : ' + e.message;
      await journaliser(nom, 'erreur', e.message);
    }
  }
  return bilan;
}

router.post('/taches/quotidiennes', adminOnly, async (req, res) => {
  res.json({ ok: true, bilan: await executerTachesQuotidiennes(req.query.forcer === '1') });
});

// Déclenchement automatique : au démarrage puis toutes les six heures.
// Le garde-fou par journal évite les doublons lors des redémarrages.
if (!global.__tachesEloflexDemarrees) {
  global.__tachesEloflexDemarrees = true;
  setTimeout(() => executerTachesQuotidiennes().catch(() => {}), 3 * 60 * 1000);
  setInterval(() => executerTachesQuotidiennes().catch(() => {}), 6 * 60 * 60 * 1000);
}

// ── Fin Sauvegarde et tâches ──────────────────────────────────────


// ── Rattachement en masse des points de carte aux clients ─────────

// Termes de métier trop répandus pour prouver à eux seuls une identité :
// « Pharmacie Durand » et « Pharmacie Martin » sont deux maisons différentes.
const MOTS_GENERIQUES = new Set([
  'pharmacie', 'medical', 'medicale', 'medicaux', 'medic', 'sante', 'orthopedie', 'orthopedique',
  'ortho', 'materiel', 'materiels', 'service', 'services', 'confort', 'domicile', 'assistance',
  'sud', 'nord', 'est', 'ouest', 'centre', 'grand', 'petit', 'nouveau', 'nouvelle',
  'france', 'europe', 'group', 'groupe', 'distribution', 'distrib', 'diffusion', 'equipement',
  'equipements', 'mobilite', 'autonomie', 'handicap', 'pharma', 'clinic', 'clinique', 'sarl'
]);

// Score de ressemblance entre deux noms : 100 identique, 0 sans rapport
function scoreRessemblance(a, b) {
  const na = normNom(a), nb = normNom(b);
  if (!na || !nb) return 0;
  if (na === nb) return 100;
  const ta = motsNom(a), tb = motsNom(b);
  if (!ta.length || !tb.length) return 0;
  const communs = ta.filter(m => tb.includes(m));
  if (!communs.length) return 0;
  // Il faut au moins un mot distinctif en commun, pas seulement un terme de métier
  const solide = communs.some(m => m.length >= 4 && !MOTS_GENERIQUES.has(m));
  if (!solide) return 0;
  // Proportion de mots partagés, pondérée par le plus court des deux noms
  const base = Math.min(ta.length, tb.length);
  let score = Math.round((communs.length / base) * 90);
  if (na.includes(nb) || nb.includes(na)) score = Math.max(score, 85);
  return Math.min(score, 99);
}

// Liste les points non rattachés, avec les clients les plus ressemblants
router.get('/carte/rattachements', requireAuth, async (req, res) => {
  try {
    const points = await db.all(
      'SELECT id, nom, reseau, ville, cp, client_id FROM distributeurs_carte ORDER BY nom'
    );
    const clients = await db.all(
      "SELECT id, nom, ville, cp FROM clients WHERE type <> 'Particulier' ORDER BY nom"
    );
    const annee = new Date().getFullYear();
    const ventes = await db.all(`
      SELECT client_id, distributeur_nom, COUNT(*)::int AS nb
      FROM commandes
      WHERE EXTRACT(YEAR FROM date_commande::date) = $1
      GROUP BY client_id, distributeur_nom
    `, [annee]);

    const ventesParClient = {};
    ventes.forEach(v => {
      if (v.client_id) ventesParClient[v.client_id] = (ventesParClient[v.client_id] || 0) + v.nb;
    });

    const dejaPris = new Set(points.filter(p => p.client_id).map(p => p.client_id));

    const resultat = points.map(p => {
      if (p.client_id) {
        const cl = clients.find(c => c.id === p.client_id);
        return { ...p, etat: 'lie', client_nom: cl ? cl.nom : '(client supprimé)', suggestions: [] };
      }
      const suggestions = clients
        .map(c => ({
          id: c.id, nom: c.nom, ville: c.ville, cp: c.cp,
          score: scoreRessemblance(p.nom, c.nom),
          commandes: ventesParClient[c.id] || 0,
          deja_lie: dejaPris.has(c.id)
        }))
        .filter(c => c.score >= 40)
        .sort((a, b) => b.score - a.score || b.commandes - a.commandes)
        .slice(0, 4);
      return { ...p, etat: suggestions.length ? 'suggestion' : 'aucune', suggestions };
    });

    res.json({
      ok: true,
      total: points.length,
      lies: resultat.filter(p => p.etat === 'lie').length,
      avec_suggestion: resultat.filter(p => p.etat === 'suggestion').length,
      sans_suggestion: resultat.filter(p => p.etat === 'aucune').length,
      points: resultat
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Applique plusieurs rattachements d'un coup
router.post('/carte/rattachements', requireAuth, async (req, res) => {
  try {
    const liens = Array.isArray(req.body.liens) ? req.body.liens : [];
    let appliques = 0;
    for (const l of liens) {
      if (!l || !l.point_id) continue;
      await db.run('UPDATE distributeurs_carte SET client_id=$1, updated_at=NOW() WHERE id=$2',
        [l.client_id || null, l.point_id]);
      if (l.client_id) { const pt = await db.get('SELECT * FROM distributeurs_carte WHERE id=$1', [l.point_id]); await _completerFicheDepuisPoint(l.client_id, pt); }
      appliques++;
    }
    res.json({ ok: true, appliques });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════
// BONS DE PRÊT (offres de prêt / essai de fauteuils aux distributeurs)
// ══════════════════════════════════════════════════════════════════
// 'retour_en_cours' : transfert de retour organisé ; 'cloture' = « Retourné » à l'écran (fauteuil arrivé)
const PRET_STATUTS = ['brouillon','envoye','signe','en_cours','retard','prolonge','retour_en_cours','cloture','rachete'];

// Mise en page commune des e-mails Éloflex (bandeau bleu, cadre, tableau récapitulatif, signature)
function _escMail(x) { return String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function _mailRecap(lignes) {
  const l = (lignes || []).filter(x => x && x[1] != null && String(x[1]).trim() !== '');
  if (!l.length) return '';
  return `<table role="presentation" style="width:100%;border-collapse:collapse;margin:8px 0 16px">${l.map(([k, v]) =>
    `<tr><td style="padding:7px 10px;border:1px solid #e5e7eb;background:#f8fafc;width:160px;color:#555;font-size:13px;vertical-align:top">${k}</td><td style="padding:7px 10px;border:1px solid #e5e7eb;font-size:14px">${v}</td></tr>`).join('')}</table>`;
}
function _mailCharte({ titre, corps, signature }) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#222">
    <div style="background:#1F5C8C;padding:18px 22px;border-radius:8px 8px 0 0"><h2 style="color:#fff;margin:0;font-size:17px">${titre}</h2></div>
    <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:22px;font-size:14px;line-height:1.55">
      ${corps}
    </div>
    <div style="margin-top:24px">${signature === undefined ? SIGNATURE_EMAIL_HTML : signature}</div>
  </div>`;
}
const _dateFr = d => (d instanceof Date ? d : new Date(d || Date.now())).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
const _heureFr = d => (d instanceof Date ? d : new Date(d || Date.now())).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });

// Signature e-mail Éloflex (Service Commercial) — ajoutée aux e-mails de demande de signature
const SIGNATURE_EMAIL_HTML = `
<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:collapse; font-family:Arial, Helvetica, sans-serif;">
  <tr><td style="padding-bottom:16px;">
    <table cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:collapse;"><tr>
      <td valign="middle" style="padding-right:20px; border-right:2px solid #E1E6EB;">
        <img src="https://sensode.com/eloflex/wp-content/uploads/logo-signature.png" alt="Éloflex" width="185" style="display:block; border:0; outline:none;">
      </td>
      <td valign="middle" style="padding-left:20px; color:#333333;">
        <div style="font-size:17px; font-weight:bold; color:#1F3A5F; margin-bottom:2px;">Service Commercial</div>
        <div style="font-size:14px; font-weight:bold; color:#2B7DC7; line-height:19px; margin-bottom:8px;">Eloflex France</div>
        <div style="font-size:14px; color:#333333; line-height:22px;">
          <a href="mailto:info@eloflex.fr" style="color:#2B7DC7; text-decoration:none;">info@eloflex.fr</a>
          &nbsp;&nbsp;&#183;&nbsp;&nbsp;
          <a href="https://eloflex.fr" style="color:#2B7DC7; text-decoration:none;">eloflex.fr</a>
        </div>
        <div style="font-size:14px; color:#333333; line-height:22px;">Tél. : <span style="color:#2B7DC7;">09&nbsp;67&nbsp;66&nbsp;51&nbsp;29</span></div>
        <div style="font-size:14px; color:#333333; line-height:22px;">Mob : <span style="color:#2B7DC7;">06&nbsp;87&nbsp;04&nbsp;69&nbsp;19</span></div>
      </td>
    </tr></table>
  </td></tr>
  <tr><td>
    <table cellpadding="0" cellspacing="0" border="0" role="presentation" width="580" bgcolor="#FFF4C2" style="width:580px; border-collapse:collapse; border-left:4px solid #F2C200;"><tr><td style="padding:16px 22px;">
      <div style="font-size:15px; font-weight:bold; color:#1F5FA6; letter-spacing:0.3px; margin-bottom:3px;">INFORMATION IMPORTANTE &ndash; NOUVEAUX CODES LPP</div>
      <div style="font-size:13px; color:#555555; margin-bottom:14px;">Nos codes LPP fabricant ont &eacute;t&eacute; mis &agrave; jour.</div>
      <table cellpadding="0" cellspacing="0" border="0" role="presentation" width="100%" style="width:100%; border-collapse:collapse;">
        <tr>
          <td valign="top" style="padding:9px 0; border-top:1px solid #EAD98A; font-size:13px; color:#222222; line-height:17px;"><strong style="color:#111111;">Mod&egrave;les L &#183; F &#183; D2 &#183; P &#183; R</strong><br><span style="font-size:11px; color:#777777;">4545512 &ndash; VPH, achat neuf, FRE-B, modulaire &agrave; propulsion par moteur &eacute;lectrique &ndash; classe B</span></td>
          <td valign="top" align="right" style="padding:9px 0 9px 18px; border-top:1px solid #EAD98A; white-space:nowrap;"><span style="font-size:10px; color:#777777; text-transform:uppercase; letter-spacing:0.3px;">Nouveau LPPR</span><br><strong style="font-size:16px; color:#1F5FA6;">9570265</strong></td>
        </tr>
        <tr>
          <td valign="top" style="padding:9px 0; border-top:1px solid #EAD98A; font-size:13px; color:#222222; line-height:17px;"><strong style="color:#111111;">Coussins EASE ONE &#183; EASE WEDGE</strong><br><span style="font-size:11px; color:#777777;">4947601 &ndash; VPH, adjonction, PAP forfait B adjonctions membre inf&eacute;rieur</span></td>
          <td valign="top" align="right" style="padding:9px 0 9px 18px; border-top:1px solid #EAD98A; white-space:nowrap;"><span style="font-size:10px; color:#777777; text-transform:uppercase; letter-spacing:0.3px;">Nouveau LPPR</span><br><strong style="font-size:16px; color:#1F5FA6;">9903695</strong></td>
        </tr>
        <tr>
          <td valign="top" style="padding:9px 0; border-top:1px solid #EAD98A; font-size:13px; color:#222222; line-height:17px;"><strong style="color:#111111;">Commande tierce personne KIT A</strong><br><span style="font-size:11px; color:#777777;">4965183 &ndash; VPH, adjonction, bo&icirc;tier de commande personnalis&eacute; pour FRE, FREP et FREV</span></td>
          <td valign="top" align="right" style="padding:9px 0 9px 18px; border-top:1px solid #EAD98A; white-space:nowrap;"><span style="font-size:10px; color:#777777; text-transform:uppercase; letter-spacing:0.3px;">Nouveau LPPR</span><br><strong style="font-size:16px; color:#1F5FA6;">9948893</strong></td>
        </tr>
      </table>
    </td></tr></table>
  </td></tr>
</table>`;

// Envoi d'e-mail lié à un prêt — via l'API Brevo (le SMTP est bloqué par Render)
// Copie cachée systématique des e-mails d'offre de prêt / contrat-cadre (envoi, relance, signature)
const BCC_PRETS = 'frederic@eloflex.fr, info@eloflex.fr';
async function envoyerEmailPret({ to, cc, bcc, subject, html, attachments }) {
  const p = {}; const rows = await db.all('SELECT cle,valeur FROM parametres'); rows.forEach(r => p[r.cle] = r.valeur);
  const att = (attachments || []).map(a => ({
    name: a.filename || a.name || 'document.pdf',
    content: (a.content || '').replace(/^data:.*?;base64,/, '')
  }));
  await sendBrevoMail({
    from: p.email_from || 'sav@eloflex.fr', fromName: 'Eloflex France',
    to, cc: cc !== undefined ? cc : (p.email_cc_sav || 'sav@eloflex.fr'), bcc,
    subject, html, attachments: att
  });
}

// ── Automatisation : prêt + contrat-cadre signés → commande démo au Suivi ──
// Crée la commande "démo" liée au prêt (une seule fois), et la relie au BDC Pennylane.
async function creerCommandeDepuisPret(p) {
  if (!p || p.commande_id) return;
  let arts = p.articles;
  if (typeof arts === 'string') { try { arts = JSON.parse(arts); } catch(_) { arts = null; } }
  const a0 = (Array.isArray(arts) && arts[0]) ? arts[0] : null;
  // Référence d'essai Pennylane « ESSAI-F-45CM » → modèle « Eloflex F »
  const mEssai = a0 && String(a0.reference || '').trim().toUpperCase().match(/^ESSAI-([A-Z0-9+]+?)(?:-\d{2}\s*CM)?$/);
  const modele  = (mEssai && !/^\d+$/.test(mEssai[1]) ? 'Eloflex ' + mEssai[1] : '') || p.designation || (a0 && a0.designation) || '';
  const numSerie = p.num_serie || (a0 && a0.num_serie) || null;
  // Formatage robuste en 'YYYY-MM-DD' (date_remise peut être un objet Date renvoyé par pg)
  const _iso = (v) => {
    if (!v) return null;
    if (v instanceof Date) return isNaN(v) ? null : v.toISOString().slice(0,10);
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0,10);
    const d = new Date(s); return isNaN(d) ? null : d.toISOString().slice(0,10);
  };
  const dateCmd = _iso(p.date_remise) || new Date().toISOString().slice(0,10);
  const annee = parseInt(dateCmd.slice(0,4)) || new Date().getFullYear();
  const vfId = p.bdc_vf_id || null;
  // Anti-doublon si une commande porte déjà ce doc Pennylane
  if (vfId) {
    const ex = await db.get('SELECT id FROM commandes WHERE vf_commande_id=$1', [vfId]);
    if (ex) { await db.run('UPDATE prets SET commande_id=$1 WHERE id=$2', [ex.id, p.id]); return ex.id; }
  }
  const row = await db.run(
    `INSERT INTO commandes (client_id, annee_onglet, distributeur_nom, modele, quantite,
        bdc, date_commande, num_serie, modele_demo, statut, informations, vf_commande_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9,$10,$11) RETURNING id`,
    [p.client_id || null, annee, p.distributeur_nom || null, modele, 1,
     p.bdc_vf || null, dateCmd, numSerie, 'Auto',
     'Créée automatiquement depuis le bon de prêt signé (contrat-cadre + prêt signés).', vfId]);
  await db.run('UPDATE prets SET commande_id=$1, updated_at=NOW() WHERE id=$2', [row.id, p.id]);
  try { await addAlerte('pret_commande', p.id,
    `📦 Commande démo ajoutée au suivi : ${p.distributeur_nom || ''} — ${modele || ''} ${numSerie || ''} (prêt + contrat-cadre signés).`); } catch(_){}
  return row.id;
}

// Appelé quand un bon de prêt vient d'être signé : ajoute au Suivi si le contrat-cadre est signé
async function apresPretSigne(pretId) {
  try {
    const p = await db.get('SELECT * FROM prets WHERE id=$1', [pretId]);
    if (!p || p.commande_id || !p.client_id) return;
    const cc = await db.get('SELECT statut FROM contrats_cadre WHERE client_id=$1', [p.client_id]);
    if (cc && cc.statut === 'signe') await creerCommandeDepuisPret(p);
  } catch (e) { console.error('[PRET] apresPretSigne:', e.message); }
}

// Appelé quand un contrat-cadre vient d'être signé : ajoute au Suivi les prêts déjà signés du distributeur
async function apresContratSigne(clientId) {
  try {
    if (!clientId) return;
    const prets = await db.all(
      "SELECT * FROM prets WHERE client_id=$1 AND statut='signe' AND commande_id IS NULL", [clientId]);
    for (const p of prets) await creerCommandeDepuisPret(p);
  } catch (e) { console.error('[CONTRAT] apresContratSigne:', e.message); }
}

// ── Contrat-cadre joint au bon de prêt (une seule signature) ──
// Garantit l'existence du contrat-cadre du distributeur (pré-rempli depuis la fiche client et le bon).
// Renvoie le contrat s'il reste à signer, null s'il est déjà signé (ou pas de distributeur).
async function _contratPourPret(p, userId) {
  if (!p || !p.client_id) return null;
  const cl = await db.get('SELECT * FROM clients WHERE id=$1', [p.client_id]);
  if (!cl || cl.type === 'Particulier') return null;
  let cc = await db.get('SELECT * FROM contrats_cadre WHERE client_id=$1', [p.client_id]);
  if (cc && cc.statut === 'signe') return null;
  // siège : uniquement si l'adresse (rue) est connue — sinon le distributeur le complète à la signature
  const siege = cl.adresse ? [cl.adresse, cl.cp, cl.ville].filter(Boolean).join(' ') : null;
  let repEloflex = null;
  const uid = userId || p.cree_par;
  if (uid) { try { const u = await db.get('SELECT nom FROM users WHERE id=$1', [uid]); repEloflex = u && u.nom || null; } catch(_){} }
  if (!cc) {
    const token = crypto.randomBytes(20).toString('hex');
    cc = await db.run(
      `INSERT INTO contrats_cadre (client_id, distributeur_nom, lieu, representant_eloflex,
        representant_distrib, siret_distrib, siege_distrib, statut, token_signature, cree_par)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'brouillon',$8,$9)
       ON CONFLICT (client_id) DO NOTHING RETURNING *`,
      [p.client_id, cl.nom || p.distributeur_nom || null, cl.ville || null, repEloflex,
       p.contact || cl.contact || null, cl.siret || cl.siren || null, siege, token, uid || null]);
    if (!cc) cc = await db.get('SELECT * FROM contrats_cadre WHERE client_id=$1', [p.client_id]);
    try { await addAlerte('contrat_cree', cc.id, `📄 Contrat-cadre créé automatiquement pour ${cl.nom || ''} (nouveau bon de prêt) — il sera joint au bon de prêt pour une signature unique.`); } catch(_){}
  } else {
    // on complète seulement les champs vides
    cc = await db.run(
      `UPDATE contrats_cadre SET distributeur_nom=COALESCE(NULLIF(distributeur_nom,''),$1), lieu=COALESCE(NULLIF(lieu,''),$2),
         representant_eloflex=COALESCE(NULLIF(representant_eloflex,''),$3), representant_distrib=COALESCE(NULLIF(representant_distrib,''),$4),
         siret_distrib=COALESCE(NULLIF(siret_distrib,''),$5), siege_distrib=COALESCE(NULLIF(siege_distrib,''),$6),
         token_signature=COALESCE(token_signature,$7), updated_at=NOW()
       WHERE id=$8 RETURNING *`,
      [cl.nom || null, cl.ville || null, repEloflex, p.contact || cl.contact || null,
       cl.siret || cl.siren || null, siege, crypto.randomBytes(20).toString('hex'), cc.id]);
  }
  return cc;
}
function _contratManquants(cc) {
  const m = [];
  const vide = v => !String(v || '').trim();
  if (vide(cc.siret_distrib)) m.push('siret_distrib');
  if (vide(cc.representant_distrib)) m.push('representant_distrib');
  if (vide(cc.siege_distrib)) m.push('siege_distrib');
  return m;
}
function _contratPublic(cc) {
  return {
    id: cc.id, distributeur_nom: cc.distributeur_nom, lieu: cc.lieu,
    representant_eloflex: cc.representant_eloflex, representant_distrib: cc.representant_distrib,
    siret_distrib: cc.siret_distrib, siege_distrib: cc.siege_distrib,
    statut: cc.statut, eloflex_date: cc.created_at || null, manquants: _contratManquants(cc)
  };
}

// Liste des prêts (avec nom distributeur à jour)
router.get('/prets', requireAuth, async (req, res) => {
  try {
    await require('./pret-retour').assurer(db);
    // + transfert de retour lié (le plus récent) : retour en cours / retourné
    const rows = await db.all(
      `SELECT p.*, c.nom AS client_nom_actuel, c.email AS client_email_actuel, u.nom AS signataire_eloflex,
              (SELECT COUNT(*)::int FROM documents_signes d WHERE d.objet='pret' AND d.objet_id=p.id) AS nb_docs,
              rt.id AS retour_transfert_id, rt.statut AS retour_statut, rt.date_depart AS retour_date_depart,
              rt.date_arrivee AS retour_date_arrivee, rt.transporteur AS retour_transporteur, rt.num_suivi AS retour_num_suivi,
              rt.reference_transport AS retour_reference, rt.creneau_enlevement AS retour_creneau,
              rt.date_livraison_estimee AS retour_livraison_estimee, rta.nom AS retour_arrivee_nom,
              rdl.id AS retour_demo_id, to_char(rdl.date_reception,'YYYY-MM-DD') AS retour_demo_date, rdl.statut AS retour_demo_statut
       FROM prets p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN users u ON u.id = p.cree_par
       LEFT JOIN LATERAL (SELECT * FROM transferts_fauteuils t WHERE t.pret_id = p.id AND COALESCE(t.statut,'') <> 'Annulé'
                          ORDER BY t.id DESC LIMIT 1) rt ON TRUE
       LEFT JOIN clients rta ON rta.id = rt.client_arrivee_id
       LEFT JOIN LATERAL (SELECT rd.id, rd.date_reception, rd.statut FROM retours_demo rd WHERE rd.pret_id = p.id OR (rt.id IS NOT NULL AND rd.transfert_id = rt.id)
                          ORDER BY rd.id DESC LIMIT 1) rdl ON TRUE
       ORDER BY p.created_at DESC`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/prets/:id', requireAuth, async (req, res) => {
  try {
    const p = await db.get(
      `SELECT p.*, c.nom AS client_nom_actuel, c.email AS client_email_actuel, u.nom AS signataire_eloflex
       FROM prets p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN users u ON u.id = p.cree_par WHERE p.id=$1`, [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Prêt introuvable' });
    try {
      const pr = require('./pret-retour');
      const t = await db.get(`SELECT id, statut FROM transferts_fauteuils WHERE pret_id=$1 AND COALESCE(statut,'') <> 'Annulé' ORDER BY id DESC LIMIT 1`, [p.id]);
      p.retour_transfert_id = t ? t.id : null; p.retour_statut = t ? t.statut : null;
      const rd = await pr.retourDemo(db, t ? t.id : null, p.id);
      p.retour_demo_id = rd ? rd.id : null;
    } catch (_) {}
    res.json(p);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Retrouve la fiche distributeur d'un bon de prêt saisi sans fiche liée (nom Pennylane différent…) :
// 1) e-mail identique, 2) nom identique (sans accents / ponctuation), 3) nom contenu l'un dans l'autre, unique.
async function _trouverClientPret(d) {
  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const cls = await db.all("SELECT id, nom, email FROM clients WHERE COALESCE(type,'Distributeur') <> 'Particulier'");
  const em = String(d.email || '').trim().toLowerCase();
  if (em) {
    const parEmail = cls.filter(c => String(c.email || '').toLowerCase().split(/[,;\s]+/).includes(em));
    if (parEmail.length === 1) return parEmail[0].id;
  }
  const n = norm(d.distributeur_nom); if (!n) return null;
  const exact = cls.filter(c => norm(c.nom) === n);
  if (exact.length === 1) return exact[0].id;
  const mots = n.split(' ').filter(w => w.length > 2);
  const proches = cls.filter(c => { const cn = norm(c.nom); if (!cn) return false;
    const cm = cn.split(' ').filter(w => w.length > 2);
    return cm.length && cm.every(w => mots.includes(w)); });
  return proches.length === 1 ? proches[0].id : null;
}

// Alerte immédiate si un bon de prêt n'est relié à aucune fiche ; retirée dès qu'il l'est
async function _alerteSansFiche(p) {
  if (!p) return;
  try {
    if (p.client_id) {
      await db.run(`UPDATE alertes SET lue=true WHERE type='pret_sans_fiche' AND reference_id=$1 AND lue=false`, [p.id]);
    } else if (!['cloture', 'rachete'].includes(p.statut)) {
      const ex = await db.get(`SELECT id FROM alertes WHERE type='pret_sans_fiche' AND reference_id=$1 AND lue=false`, [p.id]);
      if (!ex) await addAlerte('pret_sans_fiche', p.id,
        `⚠️ Bon de prêt ${p.bdc_vf || '#' + p.id} (${p.distributeur_nom || 'distributeur ?'}) non relié à une fiche distributeur : le contrat-cadre ne peut pas être généré ni joint. Ouvre le bon et choisis le distributeur dans la liste.`);
    }
  } catch (_) {}
}

// Offre d'essai : conditions particulières (description Pennylane de la référence ESSAI-…) + durée (ESSAI-15 → 15 j, 30 j max)
async function _majEssaiPret(row, d) {
  if (!row || !d) return;
  if (d.date_depart !== undefined) {
    const dd = /^\d{4}-\d{2}-\d{2}$/.test(String(d.date_depart || '').slice(0, 10)) ? String(d.date_depart).slice(0, 10) : null;
    const r1 = await db.run('UPDATE prets SET date_depart=$1 WHERE id=$2 RETURNING date_depart', [dd, row.id]);
    if (r1) Object.assign(row, r1);
  }
  if (d.duree_mois !== undefined) {
    const m = [3, 6].includes(parseInt(d.duree_mois, 10)) ? parseInt(d.duree_mois, 10) : null;
    const r2 = await db.run('UPDATE prets SET duree_mois=$1 WHERE id=$2 RETURNING duree_mois', [m, row.id]);
    if (r2) Object.assign(row, r2);
  }
  if (d.conditions_essai === undefined && d.duree_essai === undefined) return;
  let duree = d.duree_essai === '' || d.duree_essai == null ? null : parseInt(d.duree_essai, 10);
  if (duree != null && (isNaN(duree) || duree < 1)) duree = null;
  if (duree != null) duree = Math.min(30, duree);
  const r = await db.run('UPDATE prets SET conditions_essai=$1, duree_essai=$2 WHERE id=$3 RETURNING conditions_essai, duree_essai',
    [String(d.conditions_essai || '').trim() || null, duree, row.id]);
  if (r) Object.assign(row, r);
}

router.post('/prets', requireAuth, async (req, res) => {
  try {
    const d = req.body || {};
    if (!d.client_id) { try { d.client_id = await _trouverClientPret(d); } catch (_) {} }
    const token = crypto.randomBytes(20).toString('hex');
    const row = await db.run(
      `INSERT INTO prets (client_id, distributeur_nom, contact, email, tel, adresse, formule,
        designation, num_serie, valeur_ht, bdc_vf, bdc_vf_id, articles,
        livraison_autre, livraison_client_id, livraison_nom, livraison_adresse,
        date_remise, date_retour_prevue, prorogation_date, observations, statut, token_signature, cree_par)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING *`,
      [d.client_id || null, d.distributeur_nom || null, d.contact || null, d.email || null, fmtTel(d.tel) || null,
       d.adresse || null, d.formule || 'essai_court', d.designation || null, d.num_serie || null,
       d.valeur_ht || null, d.bdc_vf || null, d.bdc_vf_id || null, d.articles ? JSON.stringify(d.articles) : null,
       !!d.livraison_autre, d.livraison_client_id || null, d.livraison_nom || null, d.livraison_adresse || null,
       d.date_remise || null, d.date_retour_prevue || null, d.prorogation_date || null,
       d.observations || null, d.statut || 'brouillon', token,
       (req.session.user && req.session.user.id) || null]);
    await _majEssaiPret(row, d);
    // Contrat-cadre généré automatiquement s'il n'est pas encore signé (il sera joint au bon de prêt)
    try {
      const cc = await _contratPourPret(row, (req.session.user && req.session.user.id) || null);
      if (cc) row.contrat_cadre = { id: cc.id, statut: cc.statut, manquants: _contratManquants(cc) };
    } catch (e) { console.error('[PRET] contrat auto:', e.message); }
    await _alerteSansFiche(row);
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Réparation : relier un bon de prêt à sa fiche distributeur (lien perdu lors d'une fusion / nom non reconnu).
// restaurer_contrat_signe : recrée le contrat-cadre signé à partir de la signature unique du bon (cas « 2 documents, 1 signature »).
router.post('/prets/:id/lier-client', adminOnly, async (req, res) => {
  try {
    const cid = parseInt(req.body && req.body.client_id);
    const p = await db.get('SELECT * FROM prets WHERE id=$1', [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Prêt introuvable' });
    const cl = cid && await db.get('SELECT * FROM clients WHERE id=$1', [cid]);
    if (!cl) return res.status(400).json({ error: 'Fiche distributeur introuvable' });
    await db.run('UPDATE prets SET client_id=$1, updated_at=NOW() WHERE id=$2', [cid, p.id]);
    let contrat = await db.get('SELECT id, statut FROM contrats_cadre WHERE client_id=$1', [cid]);
    if (req.body.restaurer_contrat_signe && p.signed_at && p.signature_data && !(contrat && contrat.statut === 'signe')) {
      const token = crypto.randomBytes(20).toString('hex');
      if (contrat) await db.run('DELETE FROM contrats_cadre WHERE id=$1', [contrat.id]);
      let rep = null; if (p.cree_par) { try { rep = (await db.get('SELECT nom FROM users WHERE id=$1', [p.cree_par]) || {}).nom || null; } catch (_) {} }
      contrat = await db.run(
        `INSERT INTO contrats_cadre (client_id, distributeur_nom, lieu, representant_eloflex, representant_distrib, siret_distrib, siege_distrib,
           statut, token_signature, signataire_nom, signature_data, signed_at, sign_ip, sign_ua, cree_par, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'signe',$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id, statut`,
        [cid, cl.nom, cl.ville || null, rep, p.signataire_nom, cl.siret || cl.siren || null,
         cl.adresse ? [cl.adresse, cl.cp, cl.ville].filter(Boolean).join(' ') : null,
         token, p.signataire_nom, p.signature_data, p.signed_at, p.sign_ip, p.sign_ua, p.cree_par, p.created_at]);
      try { await addAlerte('contrat_signe', contrat.id, `🔧 Contrat-cadre de ${cl.nom} restauré (signé le ${new Date(p.signed_at).toLocaleDateString('fr-FR')} avec le bon de prêt).`); } catch (_) {}
    } else if (!contrat || contrat.statut !== 'signe') {
      const cc = await _contratPourPret(Object.assign({}, p, { client_id: cid }), (req.session.user && req.session.user.id) || null);
      contrat = cc ? { id: cc.id, statut: cc.statut } : contrat;
    }
    await _alerteSansFiche({ id: p.id, client_id: cid });
    res.json({ ok: true, pret: p.id, client: cl.nom, contrat });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Documents signés reçus hors interface (PDF scanné / photo renvoyés par e-mail) ──
const DOC_OBJETS = { pret: 'prets', contrat: 'contrats_cadre' };
router.get('/documents-signes/fichier/:docId', requireAuth, async (req, res) => {
  try {
    const d = await db.get('SELECT nom, mime, data, objet FROM documents_signes WHERE id=$1', [req.params.docId]);
    if (!d) return res.status(404).send('Document introuvable');
    const modDoc = ['commande', 'commande_suede'].includes(d.objet) ? 'commandes' : d.objet === 'transfert_etat' ? 'transferts' : 'prets';
    if (permModule(res.locals.user, modDoc) === 'none') return res.status(403).send('Accès refusé');
    const b64 = String(d.data).replace(/^data:[^;]+;base64,/, '');
    res.setHeader('Content-Type', d.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${String(d.nom || 'document').replace(/[^\w.\- ]+/g, '_')}"`);
    res.send(Buffer.from(b64, 'base64'));
  } catch (e) { res.status(500).send(e.message); }
});
router.delete('/documents-signes/fichier/:docId', requireAuth, async (req, res) => {
  try {
    const d = await db.get('SELECT objet FROM documents_signes WHERE id=$1', [req.params.docId]);
    if (d && permModule(res.locals.user, ['commande', 'commande_suede'].includes(d.objet) ? 'commandes' : 'prets') !== 'write') return res.status(403).json({ error: 'Accès refusé' });
    await db.run('DELETE FROM documents_signes WHERE id=$1', [req.params.docId]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.get('/documents-signes/:objet/:id', requireAuth, async (req, res) => {
  try {
    if (!DOC_OBJETS[req.params.objet]) return res.status(400).json({ error: 'Objet invalide' });
    res.json(await db.all(`SELECT d.id, d.nom, d.mime, d.taille, d.created_at, u.nom AS ajoute_par_nom
      FROM documents_signes d LEFT JOIN users u ON u.id=d.ajoute_par WHERE d.objet=$1 AND d.objet_id=$2 ORDER BY d.created_at`,
      [req.params.objet, req.params.id]));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Ajoute un document signé à un bon de prêt / contrat-cadre ; option : marquer signé (date) au passage.
// Pour un bon de prêt, `contrat` = { meme_fichier:true } ou { data, nom } : le contrat-cadre du distributeur est aussi marqué signé.
router.post('/documents-signes/:objet/:id', requireAuth, async (req, res) => {
  try {
    const objet = req.params.objet, id = parseInt(req.params.id), b = req.body || {};
    if (!DOC_OBJETS[objet]) return res.status(400).json({ error: 'Objet invalide' });
    const uid = (req.session.user && req.session.user.id) || null;
    const ok = f => f && /^data:(application\/pdf|image\/(jpeg|png|webp));base64,/.test(f.data || '');
    const mimeDe = f => /^data:([^;]+);/.exec(f.data)[1];
    const ajouter = async (obj, oid, f) => {
      if (String(f.data).length > 22000000) throw new Error('Fichier trop lourd (15 Mo max)');
      return db.run(`INSERT INTO documents_signes (objet, objet_id, nom, mime, taille, data, ajoute_par) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [obj, oid, String(f.nom || 'document').slice(0, 200), mimeDe(f), Math.round(String(f.data).length * 0.75), f.data, uid]);
    };
    const signer = async (table, oid, date) => {
      await db.run(`UPDATE ${table} SET statut='signe', signed_at = COALESCE(signed_at, COALESCE($1::date::timestamptz, NOW())),
          signataire_nom = COALESCE(NULLIF(signataire_nom,''), 'Signé par e-mail'), updated_at=NOW() WHERE id=$2`, [date || null, oid]);
    };
    const obj = await db.get(`SELECT * FROM ${DOC_OBJETS[objet]} WHERE id=$1`, [id]);
    if (!obj) return res.status(404).json({ error: 'Document introuvable' });
    if (b.fichier && !ok(b.fichier)) return res.status(400).json({ error: 'Fichier PDF, JPG, PNG ou WEBP attendu' });
    const out = {};
    if (b.fichier) out.doc = (await ajouter(objet, id, b.fichier)).id;
    const date = b.date ? String(b.date).slice(0, 10) : null;
    if (b.marquer_signe) await signer(DOC_OBJETS[objet], id, date);
    if (objet === 'pret' && b.contrat && obj.client_id) {
      const cc = await _contratPourPret(obj, uid) || await db.get('SELECT * FROM contrats_cadre WHERE client_id=$1', [obj.client_id]);
      if (cc) {
        const fc = b.contrat.meme_fichier ? b.fichier : b.contrat.fichier;
        if (fc && ok(fc)) out.doc_contrat = (await ajouter('contrat', cc.id, Object.assign({}, fc, { nom: fc.nom || 'contrat-cadre signé' }))).id;
        if (b.marquer_signe && cc.statut !== 'signe') {
          await signer('contrats_cadre', cc.id, date);
          try { await addAlerte('contrat_signe', cc.id, `✍️ Contrat-cadre de ${cc.distributeur_nom || ''} signé (reçu par e-mail).`); } catch (_) {}
          await apresContratSigne(obj.client_id);
        }
        out.contrat = cc.id;
      }
    }
    if (b.marquer_signe && objet === 'pret') await apresPretSigne(id);
    if (b.marquer_signe && objet === 'contrat') await apresContratSigne(obj.client_id);
    res.json(Object.assign({ ok: true }, out));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Contrat-cadre qui sera joint au bon de prêt (null si déjà signé)
router.get('/prets/:id/contrat-joint', requireAuth, async (req, res) => {
  try {
    const p = await db.get('SELECT * FROM prets WHERE id=$1', [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Prêt introuvable' });
    const cc = await _contratPourPret(p, (req.session.user && req.session.user.id) || null);
    if (!cc) return res.json({ contrat: null });
    const full = await db.get(
      `SELECT cc.*, c.nom AS client_nom_actuel, c.email AS client_email_actuel
         FROM contrats_cadre cc LEFT JOIN clients c ON c.id = cc.client_id WHERE cc.id=$1`, [cc.id]);
    full.manquants = _contratManquants(full);
    delete full.signature_data; delete full.pdf_data;
    res.json({ contrat: full });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/prets/:id', requireAuth, async (req, res) => {
  try {
    const d = req.body || {};
    if (!d.client_id) { try { d.client_id = await _trouverClientPret(d); } catch (_) {} }
    const avantPret = await db.get('SELECT * FROM prets WHERE id=$1', [req.params.id]);
    const row = await db.run(
      `UPDATE prets SET client_id=$1, distributeur_nom=$2, contact=$3, email=$4, tel=$5, adresse=$6,
        formule=$7, designation=$8, num_serie=$9, valeur_ht=$10, bdc_vf=$11, bdc_vf_id=$12, articles=$13,
        livraison_autre=$14, livraison_client_id=$15, livraison_nom=$16, livraison_adresse=$17,
        date_remise=$18, date_retour_prevue=$19, prorogation_date=$20, observations=$21, statut=COALESCE($22, statut),
        updated_at=NOW() WHERE id=$23 RETURNING *`,
      [d.client_id || null, d.distributeur_nom || null, d.contact || null, d.email || null, fmtTel(d.tel) || null,
       d.adresse || null, d.formule || 'essai_court', d.designation || null, d.num_serie || null,
       d.valeur_ht || null, d.bdc_vf || null, d.bdc_vf_id || null, d.articles ? JSON.stringify(d.articles) : null,
       !!d.livraison_autre, d.livraison_client_id || null, d.livraison_nom || null, d.livraison_adresse || null,
       d.date_remise || null, d.date_retour_prevue || null, d.prorogation_date || null,
       d.observations || null, d.statut || null, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Prêt introuvable' });
    await _majEssaiPret(row, d);
    await _alerteSansFiche(row);
    await require('./liens-fauteuil').apresPret(db, row.id, avantPret);   // n° de série, suivi → commande / retour démo
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Changer uniquement le statut (retour, prolongation, clôture, rachat…)
router.post('/prets/:id/statut', requireAuth, async (req, res) => {
  try {
    const statut = String((req.body && req.body.statut) || '').trim();
    if (!PRET_STATUTS.includes(statut)) return res.status(400).json({ error: 'Statut invalide' });
    const extra = (req.body && req.body.prorogation_date) ? req.body.prorogation_date : null;
    const avantPret = await db.get('SELECT * FROM prets WHERE id=$1', [req.params.id]);
    const row = extra
      ? await db.run('UPDATE prets SET statut=$1, prorogation_date=$2, updated_at=NOW() WHERE id=$3 RETURNING id, statut', [statut, extra, req.params.id])
      : await db.run('UPDATE prets SET statut=$1, updated_at=NOW() WHERE id=$2 RETURNING id, statut', [statut, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Prêt introuvable' });
    await require('./liens-fauteuil').apresPret(db, row.id, avantPret);   // Retourné / Racheté → démo de la commande
    res.json({ ok: true, pret: row });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Marquer une offre de prêt comme signée par e-mail (signature hors ligne) avec une date choisie
router.post('/prets/:id/signe-mail', requireAuth, async (req, res) => {
  try {
    const date = (req.body && req.body.date) ? String(req.body.date).slice(0, 10) : null;
    const row = await db.run(
      `UPDATE prets SET statut='signe',
         signed_at = COALESCE($1::date::timestamptz, NOW()),
         signataire_nom = COALESCE(NULLIF(signataire_nom, ''), 'Signé par e-mail'),
         updated_at = NOW()
       WHERE id=$2 RETURNING id, statut, signed_at`,
      [date, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Prêt introuvable' });
    await apresPretSigne(req.params.id);
    res.json({ ok: true, pret: row });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/prets/:id', requireAuth, async (req, res) => {
  try {
    await db.run('DELETE FROM prets WHERE id=$1', [req.params.id]);
    await db.run("DELETE FROM documents_signes WHERE objet='pret' AND objet_id=$1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Envoyer au distributeur le lien de signature en ligne (statut → envoyé)
router.post('/prets/:id/envoyer', requireAuth, async (req, res) => {
  try {
    const p = await db.get('SELECT * FROM prets WHERE id=$1', [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Prêt introuvable' });
    const dest = (req.body && req.body.email) || p.email;
    if (!dest) return res.status(400).json({ error: 'Aucune adresse e-mail pour ce distributeur' });
    const base = process.env.APP_URL || (req.protocol + '://' + req.get('host'));
    const lien = `${base}/pret/${p.token_signature}`;
    const nomFic = (p.distributeur_nom||'distributeur').replace(/[^\w-]+/g,'_');
    // Contrat-cadre à joindre ? (uniquement s'il n'est pas encore signé)
    let cc = null;
    try { cc = await _contratPourPret(p, (req.session.user && req.session.user.id) || null); } catch (e) { console.error('[PRET] contrat joint:', e.message); }
    const pdfData = req.body && req.body.pdf_data;
    const ccPdf = cc && req.body && req.body.contrat_pdf_data;
    const attachments = [];
    if (cc && ccPdf) attachments.push({ filename: `1_Contrat_cadre_pret_${nomFic}.pdf`, content: String(ccPdf).replace(/^data:application\/pdf;base64,/, '') });
    if (pdfData) attachments.push({ filename: `${cc ? '2_' : ''}Bon_de_pret_${nomFic}.pdf`, content: String(pdfData).replace(/^data:application\/pdf;base64,/, '') });
    const blocManuel = attachments.length
      ? `<div style="border:1px dashed #cbd5e1;border-radius:8px;padding:14px 16px;margin-top:16px;background:#f8fafc;font-size:13px;color:#334">
           <b>Vous préférez signer à la main ?</b><br>
           Vous pouvez télécharger ${attachments.length > 1 ? 'les PDF ci-joints, les signer et les' : 'le PDF ci-joint, le signer et le'} renvoyer scanné${attachments.length > 1 ? 's' : ''} à l'adresse :
           <a href="mailto:info@eloflex.fr" style="color:#1F5C8C;font-weight:600">info@eloflex.fr</a>.
         </div>`
      : '';
    const fauteuil = [p.designation, p.num_serie].filter(Boolean).join(' ');
    const relance = !!(req.body && req.body.relance);
    // Relance : même e-mail que l'envoi initial, précédé d'un rappel « en attente de validation »
    const blocRelance = relance
      ? `<div style="border-left:4px solid #E1442E;background:#fff4f2;border-radius:6px;padding:12px 16px;margin:0 0 16px;font-size:14px;color:#222">
           <b>Relance — document${cc ? 's' : ''} en attente de signature</b><br>
           Sauf erreur de notre part, nous n'avons pas encore reçu votre validation de ${cc ? 'l\'offre de prêt et du contrat-cadre' : 'l\'offre de prêt'} envoyé${cc ? 's' : 'e'} précédemment.
           Nous restons dans l'attente de votre confirmation : <b>faute de confirmation ou de signature, nous ne pourrons malheureusement pas expédier votre demande de prêt.</b>
         </div>`
      : '';
    const corps = cc
      ? `<p>Bonjour,</p>
         <p>Nous avons le plaisir de vous confier ${fauteuil ? 'le fauteuil <b>' + fauteuil + '</b>' : 'un fauteuil Eloflex'} en prêt. Comme il s'agit de votre premier prêt avec Eloflex, <b>deux documents</b> sont à valider :</p>
         <table role="presentation" style="width:100%;border-collapse:collapse;margin:6px 0 14px;font-size:14px">
           <tr><td style="padding:8px 10px;border:1px solid #e5e7eb;background:#f8fafc;width:34px;text-align:center;font-weight:700;color:#1F5C8C">1</td>
               <td style="padding:8px 10px;border:1px solid #e5e7eb"><b>Le contrat-cadre de prêt</b> : il fixe une fois pour toutes les règles communes à tous les prêts (durée, responsabilités, assurance, retour). <b>Il ne sera à signer qu'une seule fois</b> : vos prochains prêts ne comporteront plus que le bon de prêt.</td></tr>
           <tr><td style="padding:8px 10px;border:1px solid #e5e7eb;background:#f8fafc;text-align:center;font-weight:700;color:#1F5C8C">2</td>
               <td style="padding:8px 10px;border:1px solid #e5e7eb"><b>Le bon de prêt</b> : il décrit le fauteuil prêté, la formule et la durée du prêt.</td></tr>
         </table>
         <p>Pour vous simplifier la démarche, <b>les deux documents sont réunis sur une seule page</b> : vous les relisez, complétez si besoin les informations manquantes de votre société, puis <b>vous signez une seule fois</b>. Cette signature unique vaut acceptation du contrat-cadre et du bon de prêt.</p>
         <p style="text-align:center;margin:22px 0"><a href="${lien}" style="background:#1F5C8C;color:#fff;text-decoration:none;padding:11px 22px;border-radius:6px;font-weight:600">Ouvrir et signer (une seule signature)</a></p>
         <p style="font-size:12px;color:#666">Si le bouton ne fonctionne pas, copiez ce lien : <br>${lien}</p>`
      : `<p>Bonjour,</p>
         <p>Vous trouverez ci-dessous votre bon de prêt de fauteuil roulant électrique${fauteuil ? ' (<b>' + fauteuil + '</b>)' : ''}. Votre contrat-cadre de prêt étant déjà signé, seul ce bon est à valider. Merci de le relire et de le <b>signer en ligne</b> :</p>
         <p style="text-align:center;margin:22px 0"><a href="${lien}" style="background:#1F5C8C;color:#fff;text-decoration:none;padding:11px 22px;border-radius:6px;font-weight:600">Ouvrir et signer le bon de prêt</a></p>
         <p style="font-size:12px;color:#666">Si le bouton ne fonctionne pas, copiez ce lien : <br>${lien}</p>`;
    // Information importante : le prêt démarre à la livraison effective (et non à la signature)
    const _duree = p.formule === 'long_terme' ? (([3, 6].includes(+p.duree_mois) ? +p.duree_mois : 3) + ' mois') : ((+p.duree_essai ? Math.min(30, +p.duree_essai) : 30) + ' jours');
    const blocLivraison = `<div style="border-left:4px solid #1F5C8C;background:#f2f5f8;border-radius:6px;padding:12px 16px;margin:16px 0 0;font-size:14px;line-height:1.55">
        <b style="color:#1F5C8C">Livraison et début du prêt</b><br>
        Livraison en moyenne sous <b>7 à 10 jours ouvrés après signature</b> du bon de prêt.<br>
        La durée du prêt (<b>${_duree}</b>) court à compter de la <b>date de livraison effective</b>, qui vous sera confirmée par e-mail avec la date de retour correspondante.<br>
        Le numéro de suivi vous sera envoyé dès confirmation par le transporteur, avec sa date de livraison estimée.
      </div>`;
    await envoyerEmailPret({
      to: dest, bcc: BCC_PRETS,
      subject: (relance ? 'Relance — ' : '') + (cc ? `Contrat-cadre et bon de prêt Eloflex — une seule signature en ligne` : `Bon de prêt Eloflex — à signer en ligne`),
      attachments,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#222">
        <div style="background:#1F5C8C;padding:18px 22px;border-radius:8px 8px 0 0"><h2 style="color:#fff;margin:0;font-size:17px">${cc ? 'Eloflex — Contrat-cadre et bon de prêt à signer' : 'Eloflex — Bon de prêt à signer'}</h2></div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:22px">
          ${blocRelance}
          ${corps}
          ${blocLivraison}
          ${blocManuel}
        </div>
        <div style="margin-top:24px">${SIGNATURE_EMAIL_HTML}</div>
      </div>`
    });
    const u = (res.locals && res.locals.user) || {};
    const trace = JSON.stringify([{ date: new Date().toISOString(), par: u.nom || u.email || null, to: dest, relance }]);
    const updated = await db.run(`UPDATE prets SET statut=CASE WHEN statut='brouillon' THEN 'envoye' ELSE statut END,
        envois=COALESCE(envois,'[]'::jsonb) || $2::jsonb, derniere_relance=CASE WHEN $3 THEN NOW() ELSE derniere_relance END,
        nb_relances=COALESCE(nb_relances,0) + CASE WHEN $3 THEN 1 ELSE 0 END, updated_at=NOW()
      WHERE id=$1 RETURNING id, statut, nb_relances`, [p.id, trace, relance]);
    if (cc) await db.run("UPDATE contrats_cadre SET statut=CASE WHEN statut='brouillon' THEN 'envoye' ELSE statut END, updated_at=NOW() WHERE id=$1", [cc.id]);
    res.json({ ok: true, to: dest, statut: updated.statut, contrat_inclus: !!cc, relance, nb_relances: updated.nb_relances });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Prêt : envoi du n° de suivi au distributeur + livraison effective (début du prêt) ──
require('./prets-livraison')(router, { db, requireAuth, envoyerEmailPret, BCC_PRETS, SIGNATURE_EMAIL_HTML: () => SIGNATURE_EMAIL_HTML });

// ── Public (sans authentification) : consultation + signature du bon ──
router.get('/pret-public/:token', async (req, res) => {
  try {
    const p = await db.get(
      `SELECT p.*, u.nom AS signataire_eloflex FROM prets p LEFT JOIN users u ON u.id=p.cree_par WHERE p.token_signature=$1`,
      [req.params.token]);
    if (!p) return res.status(404).json({ error: 'Lien invalide ou expiré' });
    // on n'expose pas les champs sensibles internes
    res.json({
      id: p.id, distributeur_nom: p.distributeur_nom, contact: p.contact, email: p.email, tel: p.tel,
      adresse: p.adresse, formule: p.formule, designation: p.designation, num_serie: p.num_serie,
      valeur_ht: p.valeur_ht, articles: p.articles,
      livraison_autre: p.livraison_autre, livraison_nom: p.livraison_nom, livraison_adresse: p.livraison_adresse,
      date_remise: p.date_remise, date_retour_prevue: p.date_retour_prevue,
      prorogation_date: p.prorogation_date, observations: p.observations, statut: p.statut,
      conditions_essai: p.conditions_essai || null, duree_essai: p.duree_essai || null, duree_mois: p.duree_mois || null,
      date_livraison_estimee: p.date_livraison_estimee || null, date_livraison_effective: p.date_livraison_effective || null,
      signataire_nom: p.signataire_nom, signed_at: p.signed_at,
      signataire_eloflex: p.signataire_eloflex || null, eloflex_date: p.created_at || null,
      contrat: await (async () => {
        if (p.signed_at || !p.client_id) return null;
        const cc = await db.get('SELECT * FROM contrats_cadre WHERE client_id=$1', [p.client_id]);
        return (cc && cc.statut !== 'signe') ? _contratPublic(cc) : null;
      })()
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/pret-public/:token/signer', async (req, res) => {
  try {
    const p = await db.get('SELECT * FROM prets WHERE token_signature=$1', [req.params.token]);
    if (!p) return res.status(404).json({ error: 'Lien invalide ou expiré' });
    if (p.signed_at) return res.status(409).json({ error: 'Ce bon a déjà été signé.' });
    const d = req.body || {};
    if (!d.signataire_nom || !d.signature_data) return res.status(400).json({ error: 'Nom et signature requis' });
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
    const ua = (req.headers['user-agent'] || '').toString().slice(0, 250);
    const nomSign = String(d.signataire_nom).slice(0,120);
    const nomFic = (p.distributeur_nom||'distributeur').replace(/[^\w-]+/g,'_');
    // Contrat-cadre joint (non signé) → signé avec la même signature
    let ccSigne = null;
    if (p.client_id) {
      const cc = await db.get('SELECT * FROM contrats_cadre WHERE client_id=$1', [p.client_id]);
      if (cc && cc.statut !== 'signe') {
        const ci = d.contrat || {};
        const sir = String(ci.siret_distrib || '').replace(/\s+/g, '');
        if (sir && !/^\d{9}(\d{5})?$/.test(sir)) return res.status(400).json({ error: 'Le SIREN doit comporter 9 chiffres (ou le SIRET 14 chiffres).' });
        const siret = cc.siret_distrib || sir || null;
        const siege = cc.siege_distrib || String(ci.siege_distrib || '').trim() || null;
        const rep = cc.representant_distrib || String(ci.representant_distrib || '').trim() || nomSign;
        if (!siret || !siege) return res.status(400).json({ error: 'Merci de compléter le SIREN/SIRET et l\'adresse du siège de votre société (contrat-cadre).' });
        await db.run(
          `UPDATE contrats_cadre SET siret_distrib=$1, siege_distrib=$2, representant_distrib=$3,
             signataire_nom=$4, signature_data=$5, pdf_data=$6, sign_ip=$7, sign_ua=$8,
             signed_at=NOW(), statut='signe', updated_at=NOW() WHERE id=$9`,
          [siret, siege, rep, nomSign, d.signature_data, d.contrat_pdf_data || null, ip, ua, cc.id]);
        ccSigne = cc;
        // SIREN / SIRET / TVA dans la fiche distributeur si absents
        if (sir) {
          try {
            const siren = sir.slice(0, 9);
            const tva = 'FR' + String((12 + 3 * (Number(siren) % 97)) % 97).padStart(2, '0') + siren;
            await db.run(
              `UPDATE clients SET siren=COALESCE(NULLIF(siren,''),$1), siret=COALESCE(NULLIF(siret,''),$2),
                 tva=COALESCE(NULLIF(tva,''),$3), updated_at=NOW() WHERE id=$4`,
              [siren, sir.length === 14 ? sir : null, tva, p.client_id]);
          } catch (e) { console.error('[PRET] maj SIREN client:', e.message); }
        }
        try { await addAlerte('contrat_signe', cc.id, `✍️ Contrat-cadre de prêt signé en ligne (avec le bon de prêt) par ${nomSign} — ${cc.distributeur_nom || ''}.`); } catch(_){}
      }
    }
    await db.run(
      `UPDATE prets SET signataire_nom=$1, signature_data=$2, pdf_data=$3, sign_ip=$4, sign_ua=$5,
        signed_at=NOW(), statut='signe', updated_at=NOW() WHERE id=$6`,
      [nomSign, d.signature_data, d.pdf_data || null, ip, ua, p.id]);
    // e-mail aux deux parties avec le(s) PDF signé(s) en pièce jointe (si fournis)
    try {
      const attachments = [];
      if (ccSigne && d.contrat_pdf_data) attachments.push({ filename: `Contrat_cadre_pret_${nomFic}_signe.pdf`,
             content: String(d.contrat_pdf_data).replace(/^data:application\/pdf;base64,/, ''), encoding: 'base64' });
      if (d.pdf_data) attachments.push({ filename: `Bon_de_pret_${nomFic}${ccSigne ? '_signe' : ''}.pdf`,
             content: d.pdf_data.replace(/^data:application\/pdf;base64,/, ''), encoding: 'base64' });
      await envoyerEmailPret({
        to: p.email || 'sav@eloflex.fr',
        cc: p.email ? 'sav@eloflex.fr' : undefined, bcc: BCC_PRETS,
        subject: ccSigne ? `Contrat-cadre et bon de prêt Eloflex — signés par ${nomSign}` : `Bon de prêt Eloflex — signé par ${nomSign}`,
        html: (() => {
          let arts = p.articles; if (typeof arts === 'string') { try { arts = JSON.parse(arts); } catch (_) { arts = null; } }
          const mats = (Array.isArray(arts) ? arts : []).map(a => [a && a.designation, a && a.num_serie ? 'n° ' + a.num_serie : ''].filter(Boolean).join(' — ')).filter(Boolean);
          if (!mats.length && (p.designation || p.num_serie)) mats.push([p.designation, p.num_serie ? 'n° ' + p.num_serie : ''].filter(Boolean).join(' — '));
          const maintenant = new Date();
          const recap = _mailRecap([
            ['Document' + (ccSigne ? 's' : '') + ' signé' + (ccSigne ? 's' : ''), ccSigne ? 'Contrat-cadre de prêt<br>Bon de prêt' : 'Bon de prêt'],
            ['Distributeur', _escMail(p.distributeur_nom || '')],
            ['Matériel prêté', mats.map(_escMail).join('<br>')],
            ['Signé par', `<b>${_escMail(nomSign)}</b>`],
            ['Date de signature', `<b>${_dateFr(maintenant)}</b> à ${_heureFr(maintenant)}`],
            [p.duree_essai ? "Durée de l'essai" : null, p.duree_essai ? p.duree_essai + ' jours' : null],
          ].filter(x => x[0]));
          return _mailCharte({
            titre: ccSigne ? 'Eloflex — Contrat-cadre et bon de prêt signés' : 'Eloflex — Bon de prêt signé',
            corps: `<p>Bonjour,</p>
              <p>Nous vous remercions : ${ccSigne ? 'le <b>contrat-cadre de prêt</b> et le <b>bon de prêt</b> ont bien été signés' : 'le <b>bon de prêt</b> a bien été signé'} en ligne.</p>
              ${recap}
              ${ccSigne ? '<p>Le contrat-cadre est désormais en place : <b>vos prochains prêts ne comporteront plus que le bon de prêt</b> à signer.</p>' : ''}
              <p>Nous revenons vers vous très prochainement pour l'organisation de la mise à disposition du matériel.</p>
              ${attachments.length ? `<div style="border:1px dashed #cbd5e1;border-radius:8px;padding:12px 16px;margin:14px 0;background:#f8fafc;font-size:13px;color:#334">📎 ${attachments.length > 1 ? 'Les documents signés sont joints' : 'Le document signé est joint'} à cet e-mail (PDF) : conservez-${attachments.length > 1 ? 'les' : 'le'} pour vos archives.</div>` : ''}
              <p>Restant à votre disposition.<br>Bien cordialement</p>`,
          });
        })(),
        attachments
      });
    } catch (mailErr) { console.error('[PRET] e-mail signature:', mailErr.message); }
    // Notification interne (centre d'alertes)
    try { await addAlerte('pret_signe', p.id, `✍️ Bon de prêt signé en ligne par ${d.signataire_nom} — ${p.distributeur_nom || ''} (${p.designation || ''} ${p.num_serie || ''}).`); } catch(_){}
    // Si le contrat-cadre du distributeur est aussi signé → ajout auto au Suivi commandes (démo)
    await apresPretSigne(p.id);
    if (ccSigne) await apresContratSigne(p.client_id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════
// ── CONTRAT-CADRE DE PRÊT (commodat) — signé une fois par distributeur ──
// ══════════════════════════════════════════════════════════════════

// Liste (statut par distributeur), sans les blobs
router.get('/contrats-cadre', requireAuth, async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT cc.id, cc.client_id, cc.distributeur_nom, cc.statut, cc.signataire_nom,
              cc.signed_at, cc.created_at, cc.updated_at,
              (cc.pdf_data IS NOT NULL) AS has_pdf,
              (SELECT COUNT(*)::int FROM documents_signes d WHERE d.objet='contrat' AND d.objet_id=cc.id) AS nb_docs,
              c.nom AS client_nom_actuel, c.email AS client_email_actuel
         FROM contrats_cadre cc LEFT JOIN clients c ON c.id = cc.client_id
        ORDER BY cc.updated_at DESC`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Statut du contrat-cadre pour un distributeur donné
router.get('/contrats-cadre/by-client/:clientId', requireAuth, async (req, res) => {
  try {
    const cc = await db.get(
      `SELECT id, client_id, distributeur_nom, statut, signataire_nom, signed_at,
              (pdf_data IS NOT NULL) AS has_pdf
         FROM contrats_cadre WHERE client_id=$1`, [req.params.clientId]);
    res.json(cc || { statut: 'aucun' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/contrats-cadre/:id', requireAuth, async (req, res) => {
  try {
    const cc = await db.get(
      `SELECT cc.*, c.nom AS client_nom_actuel, c.email AS client_email_actuel,
              c.siret AS client_siret, c.adresse AS client_adresse, c.cp AS client_cp, c.ville AS client_ville
         FROM contrats_cadre cc LEFT JOIN clients c ON c.id = cc.client_id WHERE cc.id=$1`, [req.params.id]);
    if (!cc) return res.status(404).json({ error: 'Contrat-cadre introuvable' });
    res.json(cc);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Crée (ou renvoie) le contrat-cadre d'un distributeur. Idempotent par client_id.
router.post('/contrats-cadre', requireAuth, async (req, res) => {
  try {
    const d = req.body || {};
    if (!d.client_id) return res.status(400).json({ error: 'client_id requis' });
    const existing = await db.get('SELECT * FROM contrats_cadre WHERE client_id=$1', [d.client_id]);
    if (existing) {
      const row = await db.run(
        // Réouverture de la fiche : on ne complète que les champs vides (ne jamais effacer ce qui a été saisi)
        `UPDATE contrats_cadre SET distributeur_nom=COALESCE(distributeur_nom,$1), lieu=COALESCE(lieu,$2),
           representant_eloflex=COALESCE(representant_eloflex,$3), representant_distrib=COALESCE(representant_distrib,$4),
           siret_distrib=COALESCE(NULLIF(siret_distrib,''),$5), siege_distrib=COALESCE(NULLIF(siege_distrib,''),$6), updated_at=NOW()
         WHERE id=$7 RETURNING *`,
        [d.distributeur_nom || null, d.lieu || null, d.representant_eloflex || null,
         d.representant_distrib || null, d.siret_distrib || null, d.siege_distrib || null, existing.id]);
      return res.json(row);
    }
    const token = crypto.randomBytes(20).toString('hex');
    const row = await db.run(
      `INSERT INTO contrats_cadre (client_id, distributeur_nom, lieu, representant_eloflex,
        representant_distrib, siret_distrib, siege_distrib, statut, token_signature, cree_par)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'brouillon',$8,$9) RETURNING *`,
      [d.client_id, d.distributeur_nom || null, d.lieu || null, d.representant_eloflex || null,
       d.representant_distrib || null, d.siret_distrib || null, d.siege_distrib || null,
       token, (req.session.user && req.session.user.id) || null]);
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/contrats-cadre/:id', requireAuth, async (req, res) => {
  try {
    const d = req.body || {};
    const row = await db.run(
      `UPDATE contrats_cadre SET lieu=$1, representant_eloflex=$2, representant_distrib=$3,
         siret_distrib=$4, siege_distrib=$5, updated_at=NOW() WHERE id=$6 RETURNING *`,
      [d.lieu || null, d.representant_eloflex || null, d.representant_distrib || null,
       d.siret_distrib || null, d.siege_distrib || null, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Contrat-cadre introuvable' });
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/contrats-cadre/:id', requireAuth, async (req, res) => {
  try {
    await db.run('DELETE FROM contrats_cadre WHERE id=$1', [req.params.id]);
    await db.run("DELETE FROM documents_signes WHERE objet='contrat' AND objet_id=$1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Marquer signé hors ligne (par e-mail), date choisie
router.post('/contrats-cadre/:id/signe-mail', requireAuth, async (req, res) => {
  try {
    const date = (req.body && req.body.date) ? String(req.body.date).slice(0, 10) : null;
    const row = await db.run(
      `UPDATE contrats_cadre SET statut='signe',
         signed_at = COALESCE($1::date::timestamptz, NOW()),
         signataire_nom = COALESCE(NULLIF(signataire_nom, ''), 'Signé par e-mail'),
         updated_at = NOW()
       WHERE id=$2 RETURNING id, statut, signed_at`,
      [date, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Contrat-cadre introuvable' });
    try { const cc = await db.get('SELECT client_id FROM contrats_cadre WHERE id=$1', [req.params.id]); if (cc) await apresContratSigne(cc.client_id); } catch(_){}
    res.json({ ok: true, contrat: row });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Envoyer au distributeur le lien de signature en ligne du contrat-cadre
router.post('/contrats-cadre/:id/envoyer', requireAuth, async (req, res) => {
  try {
    const cc = await db.get('SELECT * FROM contrats_cadre WHERE id=$1', [req.params.id]);
    if (!cc) return res.status(404).json({ error: 'Contrat-cadre introuvable' });
    const dest = (req.body && req.body.email) || null;
    if (!dest) return res.status(400).json({ error: 'Aucune adresse e-mail fournie' });
    const base = process.env.APP_URL || (req.protocol + '://' + req.get('host'));
    const lien = `${base}/contrat/${cc.token_signature}`;
    const pdfData = req.body && req.body.pdf_data;
    const attachments = pdfData
      ? [{ filename: `Contrat_cadre_pret_${(cc.distributeur_nom||'distributeur').replace(/[^\w-]+/g,'_')}.pdf`,
           content: String(pdfData).replace(/^data:application\/pdf;base64,/, '') }]
      : [];
    const blocManuel = pdfData
      ? `<div style="border:1px dashed #cbd5e1;border-radius:8px;padding:14px 16px;margin-top:16px;background:#f8fafc;font-size:13px;color:#334">
           <b>Vous préférez signer à la main ?</b><br>
           Vous pouvez télécharger le PDF ci-joint, le signer et le renvoyer scanné à l'adresse :
           <a href="mailto:info@eloflex.fr" style="color:#1F5C8C;font-weight:600">info@eloflex.fr</a>.
         </div>`
      : '';
    await envoyerEmailPret({
      to: dest, bcc: BCC_PRETS,
      subject: `Contrat-cadre de prêt Eloflex — à signer en ligne`,
      attachments,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#222">
        <div style="background:#1F5C8C;padding:18px 22px;border-radius:8px 8px 0 0"><h2 style="color:#fff;margin:0;font-size:17px">Eloflex — Contrat-cadre de prêt à signer</h2></div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:22px">
          <p>Bonjour,</p>
          <p>Dans le cadre de la mise à disposition de fauteuils Eloflex en prêt/essai, nous vous invitons à prendre connaissance du <b>contrat-cadre de prêt</b> et à le <b>signer en ligne</b>. Ce contrat n'est à signer qu'une seule fois ; chaque prêt fera ensuite l'objet d'un bon de prêt distinct.</p>
          <p style="text-align:center;margin:22px 0"><a href="${lien}" style="background:#1F5C8C;color:#fff;text-decoration:none;padding:11px 22px;border-radius:6px;font-weight:600">Ouvrir et signer le contrat-cadre</a></p>
          <p style="font-size:12px;color:#666">Si le bouton ne fonctionne pas, copiez ce lien : <br>${lien}</p>
          ${blocManuel}
        </div>
        <div style="margin-top:24px">${SIGNATURE_EMAIL_HTML}</div>
      </div>`
    });
    const updated = await db.run("UPDATE contrats_cadre SET statut=CASE WHEN statut='brouillon' THEN 'envoye' ELSE statut END, updated_at=NOW() WHERE id=$1 RETURNING id, statut", [cc.id]);
    res.json({ ok: true, to: dest, statut: updated.statut });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Public (sans authentification) : consultation + signature du contrat-cadre ──
router.get('/contrat-public/:token', async (req, res) => {
  try {
    const cc = await db.get('SELECT * FROM contrats_cadre WHERE token_signature=$1', [req.params.token]);
    if (!cc) return res.status(404).json({ error: 'Lien invalide ou expiré' });
    res.json({
      id: cc.id, distributeur_nom: cc.distributeur_nom, lieu: cc.lieu,
      representant_eloflex: cc.representant_eloflex, representant_distrib: cc.representant_distrib,
      siret_distrib: cc.siret_distrib, siege_distrib: cc.siege_distrib,
      statut: cc.statut, signataire_nom: cc.signataire_nom, signed_at: cc.signed_at,
      eloflex_date: cc.created_at || null
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/contrat-public/:token/signer', async (req, res) => {
  try {
    const cc = await db.get('SELECT * FROM contrats_cadre WHERE token_signature=$1', [req.params.token]);
    if (!cc) return res.status(404).json({ error: 'Lien invalide ou expiré' });
    if (cc.signed_at) return res.status(409).json({ error: 'Ce contrat a déjà été signé.' });
    const d = req.body || {};
    if (!d.signataire_nom || !d.signature_data) return res.status(400).json({ error: 'Nom et signature requis' });
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
    const ua = (req.headers['user-agent'] || '').toString().slice(0, 250);
    await db.run(
      `UPDATE contrats_cadre SET signataire_nom=$1, signature_data=$2, pdf_data=$3, sign_ip=$4, sign_ua=$5,
        signed_at=NOW(), statut='signe', updated_at=NOW() WHERE id=$6`,
      [String(d.signataire_nom).slice(0,120), d.signature_data, d.pdf_data || null, ip, ua, cc.id]);
    try {
      const attachments = d.pdf_data
        ? [{ filename: `Contrat_cadre_pret_${(cc.distributeur_nom||'distributeur').replace(/[^\w-]+/g,'_')}.pdf`,
             content: d.pdf_data.replace(/^data:application\/pdf;base64,/, ''), encoding: 'base64' }]
        : [];
      await envoyerEmailPret({
        to: 'sav@eloflex.fr', bcc: BCC_PRETS,
        subject: `Contrat-cadre de prêt Eloflex — signé par ${d.signataire_nom} (${cc.distributeur_nom || ''})`,
        html: _mailCharte({
          titre: 'Eloflex — Contrat-cadre de prêt signé',
          corps: `<p>Bonjour,</p>
            <p>Le <b>contrat-cadre de prêt</b> a été signé en ligne.</p>
            ${_mailRecap([
              ['Distributeur', `<b>${_escMail(cc.distributeur_nom || '')}</b>`],
              ['Signé par', `<b>${_escMail(d.signataire_nom)}</b>`],
              ['Date de signature', `<b>${_dateFr(new Date())}</b> à ${_heureFr(new Date())}`],
            ])}
            <p>Les prochains prêts de ce distributeur ne comporteront plus que le bon de prêt à signer.</p>
            ${attachments.length ? '<div style="border:1px dashed #cbd5e1;border-radius:8px;padding:12px 16px;margin:14px 0;background:#f8fafc;font-size:13px;color:#334">📎 Le contrat signé est joint à cet e-mail (PDF).</div>' : ''}`,
        }),
        attachments
      });
    } catch (mailErr) { console.error('[CONTRAT] e-mail signature:', mailErr.message); }
    // Notification interne (centre d'alertes)
    try { await addAlerte('contrat_signe', cc.id, `✍️ Contrat-cadre de prêt signé en ligne par ${d.signataire_nom} — ${cc.distributeur_nom || ''}.`); } catch(_){}
    // Prêts déjà signés de ce distributeur → ajout auto au Suivi commandes (démo)
    await apresContratSigne(cc.client_id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════
// ── DEMANDES D'INFORMATIONS transmises aux distributeurs (leads) ──
// ══════════════════════════════════════════════════════════════════
const DI_STATUTS = ['transmise','relance','retour_recu','essai','vente','sans_suite','absence_retour','autre_distributeur'];
const DI_NON_TRAITEES = ['transmise','relance'];
// Essai interne : tous les e-mails de la demande partent à cette adresse (aucun vers le patient ni les distributeurs)
const DI_EMAIL_ESSAI = 'info@eloflex.fr';
// Relances groupées / automatiques J+15 + récapitulatif à info@ (monté avant les routes /demandes-info/:id)
require('./demandes-relances')(router, { db, envoyerEmailPret, SIGNATURE_EMAIL_HTML, fmtTel });
// Statuts qui montrent qu'un distributeur a pris en charge le patient → l'autre passe en « traité par autre distributeur »
const DI_STATUTS_PRISE_EN_CHARGE = ['essai', 'vente'];
const _diHist = r => { try { return Array.isArray(r.historique) ? r.historique : JSON.parse(r.historique || '[]'); } catch (_) { return []; } };
const _diPar = req => { const u = (req && req.session && req.session.user) || {}; return u.nom || u.prenom || u.email || u.login || null; };

// Demandes « jumelles » : mêmes coordonnées patient, reliées à la demande principale (lien_id = id de la principale).
//  • 'premium' : distributeur Privilèges / Avantage (client2_id / distributeur2_nom)
//  • 'autre'   : 2e distributeur au choix (client3_id / distributeur3_nom)
// La principale garde lien_id = sa jumelle Privilèges (ou, à défaut, l'autre) et role_lien='principal'.
const DI_SLOTS = [
  { type: 'premium', cid: d => d.client2_id, nom: d => d.distributeur2_nom },
  { type: 'autre',   cid: d => d.client3_id, nom: d => d.distributeur3_nom },
];
const _diJumelles = pid => db.all(`SELECT * FROM demandes_info WHERE lien_id=$1 AND role_lien='secondaire' ORDER BY id`, [pid]);
// Toutes les demandes d'un même patient partagé (principale + jumelles)
async function _diGroupe(row) {
  if (!row || !row.role_lien) return row ? [row] : [];
  const pid = row.role_lien === 'secondaire' ? row.lien_id : row.id;
  if (!pid) return [row];
  return db.all(`SELECT * FROM demandes_info WHERE id=$1 OR (lien_id=$1 AND role_lien='secondaire') ORDER BY id`, [pid]);
}
async function _diSyncJumelle(id, par) {
  const d = await db.get('SELECT * FROM demandes_info WHERE id=$1', [id]);
  if (!d || d.role_lien === 'secondaire') return null;
  const tws = await _diJumelles(d.id);
  // Ancienne jumelle pointée par la principale mais pas encore marquée (compatibilité)
  if (d.lien_id && !tws.some(t => t.id === d.lien_id)) {
    const old = await db.get(`SELECT * FROM demandes_info WHERE id=$1 AND role_lien='secondaire'`, [d.lien_id]);
    if (old) tws.push(old);
  }
  const intacte = x => x && ['transmise', 'relance'].includes(x.statut) && !_diHist(x).some(h => h && h.statut === 'emails') && !x.relance_mail_date;
  const retirer = async tw => { if (intacte(tw)) await db.run('DELETE FROM demandes_info WHERE id=$1', [tw.id]);
    else await db.run(`UPDATE demandes_info SET lien_id=NULL, role_lien=NULL WHERE id=$1`, [tw.id]); };
  const patient = [d.nom, d.ville, d.cp, d.telephone, d.email, d.demande_client, !!d.essai_interne];
  const c1 = d.client_id ? await db.get('SELECT nom FROM clients WHERE id=$1', [d.client_id]) : null;
  const nom1 = (c1 && c1.nom) || d.distributeur_nom || 'le distributeur le plus proche';
  const gardees = [], utilisees = new Set();
  for (const s of DI_SLOTS) {
    const cid = parseInt(s.cid(d)) || null, nom = String(s.nom(d) || '').trim() || null;
    const tw = tws.find(t => !utilisees.has(t.id) && (t.lien_type || 'premium') === s.type);
    if (tw) utilisees.add(tw.id);
    if (!cid && !nom) { if (tw) await retirer(tw); continue; }
    const memeDistrib = tw && (cid ? tw.client_id === cid : (!tw.client_id && String(tw.distributeur_nom || '').trim().toLowerCase() === nom.toLowerCase()));
    if (memeDistrib) {
      await db.run(`UPDATE demandes_info SET nom=$1, ville=$2, cp=$3, telephone=$4, email=$5, demande_client=$6, essai_interne=$7, lien_type=$8, updated_at=NOW() WHERE id=$9`, [...patient, s.type, tw.id]);
      await db.run('UPDATE demandes_info SET adresse=$1 WHERE id=$2', [d.adresse || null, tw.id]);
      gardees.push({ id: tw.id, type: s.type }); continue;
    }
    if (tw) await retirer(tw);
    // Essai interne : pas de nouvelle demande reliée (une demande reliée déjà créée suit le statut « essai interne »)
    if (d.essai_interne) continue;
    const c = cid ? await db.get('SELECT nom FROM clients WHERE id=$1', [cid]) : null;
    const hist = [{ statut: 'transmise', date: new Date().toISOString().slice(0, 10), par, detail: `Demande partagée avec ${nom1} (distributeur le plus proche)` }];
    const n = await db.run(`INSERT INTO demandes_info (client_id, distributeur_nom, nom, ville, cp, telephone, email, demande_client, essai_interne, statut, date_transmission, cree_par, historique, lien_id, role_lien, lien_type)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'transmise',$10,$11,$12::jsonb,$13,'secondaire',$14) RETURNING id`,
      [cid, nom || (c && c.nom) || null, ...patient, d.date_transmission || new Date().toISOString().slice(0, 10), d.cree_par, JSON.stringify(hist), d.id, s.type]);
    await db.run('UPDATE demandes_info SET adresse=$1 WHERE id=$2', [d.adresse || null, n.id]);
    gardees.push({ id: n.id, type: s.type });
  }
  // Jumelles en trop (anciennes données) : détachées
  for (const t of tws) if (!utilisees.has(t.id)) await retirer(t);
  const ref = gardees.find(g => g.type === 'premium') || gardees[0] || null;
  await db.run(`UPDATE demandes_info SET lien_id=$1, role_lien=$2 WHERE id=$3`, [ref ? ref.id : null, ref ? 'principal' : null, d.id]);
  try { await _diAssurerFb(); await db.run('UPDATE demandes_info SET contact_facebook=(SELECT contact_facebook FROM demandes_info WHERE id=$1) WHERE lien_id=$1', [d.id]); } catch (_) {}
  return ref ? ref.id : null;
}
// Un des distributeurs a pris le patient en charge → les autres demandes du même patient passent en
// « traité par autre distributeur » (plus de relance)
async function _diPropager(row, par) {
  if (!row || !row.role_lien || !DI_STATUTS_PRISE_EN_CHARGE.includes(row.statut)) return null;
  const autres = (await _diGroupe(row)).filter(o => o.id !== row.id && !DI_STATUTS_PRISE_EN_CHARGE.includes(o.statut) && o.statut !== 'autre_distributeur');
  if (!autres.length) return null;
  const c = row.client_id ? await db.get('SELECT nom FROM clients WHERE id=$1', [row.client_id]) : null;
  for (const o of autres) {
    const hist = _diHist(o);
    hist.push({ statut: 'autre_distributeur', date: new Date().toISOString().slice(0, 10), par, detail: `Pris en charge par ${(c && c.nom) || row.distributeur_nom || 'un autre distributeur'}` });
    await db.run(`UPDATE demandes_info SET statut='autre_distributeur', statut_date=CURRENT_DATE, date_retour=COALESCE(date_retour, CURRENT_DATE),
        historique=$2::jsonb, updated_at=NOW() WHERE id=$1`, [o.id, JSON.stringify(hist)]);
  }
  return autres.map(o => o.id);
}

// Liste avec filtres (client_id, statut, non_traitees, q)
router.get('/demandes-info', requireAuth, async (req, res) => {
  try {
    const conds = [], p = []; let i = 0;
    if (req.query.client_id) { conds.push(`d.client_id = $${++i}`); p.push(req.query.client_id); conds.push('NOT COALESCE(d.essai_interne,FALSE)'); }
    if (req.query.statut)    { conds.push(`d.statut = $${++i}`); p.push(req.query.statut); }
    if (req.query.non_traitees === '1') conds.push(`d.statut = ANY('{transmise,relance}')`);
    if (req.query.q) { conds.push(`(d.nom ILIKE $${++i} OR d.ville ILIKE $${i} OR d.telephone ILIKE $${i} OR d.annotation ILIKE $${i} OR d.adresse ILIKE $${i} OR COALESCE(c.nom,d.distributeur_nom) ILIKE $${i})`); p.push('%'+req.query.q+'%'); }
    const where = conds.length ? 'WHERE '+conds.join(' AND ') : '';
    const rows = await db.all(
      `SELECT d.*, c.nom AS client_nom_actuel, c.email AS client_email_actuel,
              c2.nom AS client2_nom_actuel, COALESCE(c2.privileges,FALSE) AS client2_privileges, COALESCE(c2.avantages,FALSE) AS client2_avantages,
              COALESCE(cl.nom, dl.distributeur_nom) AS lien_nom, dl.statut AS lien_statut,
              c3.nom AS client3_nom_actuel,
              (SELECT t.statut FROM demandes_info t WHERE t.lien_id=d.id AND t.role_lien='secondaire' AND COALESCE(t.lien_type,'premium')='premium' ORDER BY t.id LIMIT 1) AS lien2_statut,
              (SELECT t.statut FROM demandes_info t WHERE t.lien_id=d.id AND t.role_lien='secondaire' AND t.lien_type='autre' ORDER BY t.id LIMIT 1) AS lien3_statut,
              (SELECT string_agg(COALESCE(ct.nom, t.distributeur_nom), ', ' ORDER BY t.id) FROM demandes_info t LEFT JOIN clients ct ON ct.id=t.client_id
                 WHERE d.role_lien='secondaire' AND t.lien_id=d.lien_id AND t.role_lien='secondaire' AND t.id<>d.id) AS lien_autres_noms
       FROM demandes_info d LEFT JOIN clients c ON c.id = d.client_id LEFT JOIN clients c2 ON c2.id = d.client2_id LEFT JOIN clients c3 ON c3.id = d.client3_id
       LEFT JOIN demandes_info dl ON dl.id = d.lien_id LEFT JOIN clients cl ON cl.id = dl.client_id
       ${where} ORDER BY d.date_transmission DESC NULLS LAST, d.id DESC
       LIMIT ${Math.min(parseInt(req.query.limit)||2000, 5000)}`, p);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Compteurs (global ou pour un distributeur)
router.get('/demandes-info/stats', requireAuth, async (req, res) => {
  try {
    // Les essais internes ne comptent dans aucune statistique
    const p = []; let where = 'WHERE NOT COALESCE(essai_interne,FALSE)';
    if (req.query.client_id) { where += ' AND client_id = $1'; p.push(req.query.client_id); }
    const rows = await db.all(`SELECT statut, COUNT(*)::int AS n FROM demandes_info ${where} GROUP BY statut`, p);
    const par = {}; let total = 0, nonTraitees = 0;
    for (const r of rows) { par[r.statut] = r.n; total += r.n; if (DI_NON_TRAITEES.includes(r.statut)) nonTraitees += r.n; }
    // Relances à faire : mail (Transmise, pas de mail, ≥7j) + téléphone (Relancé mail, pas de tél., ≥7j après le mail)
    const rel = await db.get(`SELECT
        COUNT(*) FILTER (WHERE statut='transmise' AND relance_mail_date IS NULL AND date_transmission <= CURRENT_DATE - INTERVAL '7 days')::int AS mail,
        COUNT(*) FILTER (WHERE statut='relance' AND relance_mail_date IS NOT NULL AND relance_tel_date IS NULL AND relance_mail_date <= CURRENT_DATE - INTERVAL '7 days')::int AS tel
      FROM demandes_info ${where}`, p);
    const relMail = (rel && rel.mail) || 0, relTel = (rel && rel.tel) || 0;
    res.json({ total, non_traitees: nonTraitees, par_statut: par, relances_mail: relMail, relances_tel: relTel, relances_a_faire: relMail + relTel });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Récapitulatif agrégé par distributeur (pour le traitement / relance)
router.get('/demandes-info/par-distributeur', requireAuth, async (req, res) => {
  try {
    const rows = await db.all(`
      SELECT COALESCE(c.nom, d.distributeur_nom) AS distributeur,
             MAX(d.client_id) AS client_id,
             MAX(c.email) AS email,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE d.statut = ANY('{transmise,relance}'))::int AS non_traitees,
             COUNT(*) FILTER (WHERE d.statut = 'vente')::int AS ventes,
             COUNT(*) FILTER (WHERE d.statut = 'essai')::int AS essais,
             COUNT(*) FILTER (WHERE d.statut = 'retour_recu')::int AS retours,
             COUNT(*) FILTER (WHERE d.statut = 'sans_suite')::int AS sans_suite,
             MAX(d.date_transmission) AS derniere_date,
             BOOL_OR(d.relance_envoyee) AS relance_envoyee
      FROM demandes_info d LEFT JOIN clients c ON c.id = d.client_id
      WHERE NOT COALESCE(d.essai_interne,FALSE)
      GROUP BY COALESCE(c.nom, d.distributeur_nom)
      ORDER BY non_traitees DESC, total DESC`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Distributeurs Privilèges / Avantage proposables en 2e contact, classés par distance du patient (ville / CP)
// Centre d'une commune française à partir du CP et/ou du nom (geo.api.gouv.fr) — mis en cache
const _diCacheCommune = new Map();
async function _diPositionCommune(cp, ville) {
  const axios = require('axios');
  const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\bst\b/g, 'saint').replace(/[^a-z0-9]+/g, ' ').trim();
  const k = norm(cp) + '|' + norm(ville);
  if (_diCacheCommune.has(k)) return _diCacheCommune.get(k);
  let liste = [];
  const cpOk = /^\d{5}$/.test(String(cp || '').trim());
  if (cpOk) liste = (await axios.get('https://geo.api.gouv.fr/communes', { params: { codePostal: String(cp).trim(), fields: 'nom,centre', format: 'json' }, timeout: 6000 })).data || [];
  if (!liste.length && ville) liste = (await axios.get('https://geo.api.gouv.fr/communes', { params: { nom: ville, fields: 'nom,centre', boost: 'population', limit: 5, format: 'json' }, timeout: 6000 })).data || [];
  const c = (ville && liste.find(x => norm(x.nom) === norm(ville))) || liste[0];
  const pos = c && c.centre && Array.isArray(c.centre.coordinates) ? { lat: c.centre.coordinates[1], lng: c.centre.coordinates[0] } : null;
  if (pos) { if (_diCacheCommune.size > 2000) _diCacheCommune.clear(); _diCacheCommune.set(k, pos); }
  return pos;
}
router.get('/demandes-info/distributeurs-premium', requireAuth, async (req, res) => {
  try {
    const rows = await db.all(`SELECT c.id, c.nom, c.ville, c.cp, COALESCE(c.privileges,FALSE) AS privileges, COALESCE(c.avantages,FALSE) AS avantages,
        COALESCE(c.lat, dc.lat) AS lat, COALESCE(c.lng, dc.lng) AS lng
      FROM clients c
      LEFT JOIN LATERAL (SELECT lat, lng FROM distributeurs_carte WHERE client_id=c.id AND lat IS NOT NULL LIMIT 1) dc ON TRUE
      WHERE (c.privileges IS TRUE OR c.avantages IS TRUE) AND c.type IS DISTINCT FROM 'Particulier'`);
    const cp = String(req.query.cp || '').trim(), ville = String(req.query.ville || '').trim();
    let pos = null;
    // Position du patient : centre de la commune (API Géo de l'État, fiable et sans quota), sinon géocodeur libre
    if (cp || ville) { try { pos = await _diPositionCommune(cp, ville); } catch (_) { pos = null; } }
    if (!pos && (cp || ville)) { try { pos = await geocoderLibre([cp, ville].filter(Boolean).join(' '), 'France'); } catch (_) { pos = null; } }
    const rad = x => x * Math.PI / 180;
    const km = (a, b, c, d) => { const R = 6371, dl = rad(c - a), dg = rad(d - b);
      const h = Math.sin(dl / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
    const out = rows.map(r => ({ ...r, distance_km: (pos && r.lat != null && r.lng != null) ? Math.round(km(pos.lat, pos.lng, parseFloat(r.lat), parseFloat(r.lng))) : null }));
    out.sort((a, b) => (a.distance_km == null) - (b.distance_km == null) || (a.distance_km || 0) - (b.distance_km || 0) || String(a.nom).localeCompare(String(b.nom), 'fr'));
    res.json({ localise: !!pos, distributeurs: out.map(({ lat, lng, ...r }) => r) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/demandes-info', requireAuth, async (req, res) => {
  try {
    const d = req.body || {};
    const statut = DI_STATUTS.includes(d.statut) ? d.statut : 'transmise';
    if (!d.client_id && d.distributeur_nom) { try { const c = await _diTrouverClient(d.distributeur_nom); if (c) d.client_id = c.id; } catch (_) {} }
    if (!d.client3_id && d.distributeur3_nom) { try { const c = await _diTrouverClient(d.distributeur3_nom); if (c) d.client3_id = c.id; } catch (_) {} }
    const row = await db.run(
      `INSERT INTO demandes_info (client_id, distributeur_nom, nom, ville, cp, telephone, email, annotation, statut, date_transmission, date_retour, cree_par, demande_client, relance_mail_date, relance_tel_date, client2_id, distributeur2_nom, essai_interne, client3_id, distributeur3_nom)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
      [d.client_id||null, d.distributeur_nom||null, d.nom||null, d.ville||null, d.cp||null, fmtTel(d.telephone)||null,
       d.email||null, d.annotation||null, statut, d.date_transmission||new Date().toISOString().slice(0,10),
       d.date_retour||null, (req.session.user && req.session.user.id)||null,
       d.demande_client||null, d.relance_mail_date||null, d.relance_tel_date||null,
       parseInt(d.client2_id)||null, (parseInt(d.client2_id) && d.distributeur2_nom) || null, !!d.essai_interne,
       parseInt(d.client3_id)||null, String(d.distributeur3_nom||'').trim() || null]);
    if (row && d.adresse) { await db.run('UPDATE demandes_info SET adresse=$1 WHERE id=$2', [String(d.adresse).trim() || null, row.id]); row.adresse = String(d.adresse).trim() || null; }
    if (row && (row.client2_id || row.client3_id || row.distributeur3_nom)) { const tid = await _diSyncJumelle(row.id, _diPar(req)); if (tid) { row.lien_id = tid; row.role_lien = 'principal'; } }
    if (row && d.contact_facebook) { await _diFbEnregistrer(row.id, true); row.contact_facebook = true; }
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/demandes-info/:id', requireAuth, async (req, res) => {
  try {
    const d = req.body || {};
    const statut = DI_STATUTS.includes(d.statut) ? d.statut : 'transmise';
    const row = await db.run(
      `UPDATE demandes_info SET nom=$1, ville=$2, cp=$3, telephone=$4, email=$5, annotation=$6,
        statut=$7, date_transmission=$8, date_retour=COALESCE($9::date, date_retour), demande_client=$10,
        relance_mail_date=$11, relance_tel_date=$12, updated_at=NOW() WHERE id=$13 RETURNING *`,
      [d.nom||null, d.ville||null, d.cp||null, fmtTel(d.telephone)||null, d.email||null, d.annotation||null,
       statut, d.date_transmission||null, d.date_retour||null, d.demande_client||null,
       d.relance_mail_date||null, d.relance_tel_date||null, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Demande introuvable' });
    if (Object.prototype.hasOwnProperty.call(d, 'essai_interne'))
      await db.run('UPDATE demandes_info SET essai_interne=$1 WHERE id=$2', [!!d.essai_interne, req.params.id]);
    if (Object.prototype.hasOwnProperty.call(d, 'contact_facebook')) { await _diFbEnregistrer(req.params.id, !!d.contact_facebook); row.contact_facebook = !!d.contact_facebook; }
    if (Object.prototype.hasOwnProperty.call(d, 'adresse')) {
      row.adresse = String(d.adresse || '').trim() || null;
      await db.run('UPDATE demandes_info SET adresse=$1 WHERE id=$2', [row.adresse, req.params.id]);
    }
    if (Object.prototype.hasOwnProperty.call(d, 'client2_id') && row.role_lien !== 'secondaire') {
      const c2 = parseInt(d.client2_id) || null;
      const r2 = await db.run('UPDATE demandes_info SET client2_id=$1, distributeur2_nom=$2 WHERE id=$3 RETURNING client2_id, distributeur2_nom',
        [c2, c2 ? (d.distributeur2_nom || null) : null, req.params.id]);
      if (r2) Object.assign(row, r2);
    }
    if (Object.prototype.hasOwnProperty.call(d, 'client3_id') && row.role_lien !== 'secondaire') {
      const c3 = parseInt(d.client3_id) || null, n3 = String(d.distributeur3_nom || '').trim() || null;
      const r3 = await db.run('UPDATE demandes_info SET client3_id=$1, distributeur3_nom=$2 WHERE id=$3 RETURNING client3_id, distributeur3_nom',
        [c3, (c3 || n3) ? n3 : null, req.params.id]);
      if (r3) Object.assign(row, r3);
    }
    if (row.role_lien === 'secondaire') {
      // Demande jumelle : les coordonnées du patient restent communes à tous les distributeurs du patient
      if (row.lien_id) {
        await db.run(`UPDATE demandes_info SET nom=$1, ville=$2, cp=$3, telephone=$4, email=$5, demande_client=$6, updated_at=NOW() WHERE id=$7`,
          [row.nom, row.ville, row.cp, row.telephone, row.email, row.demande_client, row.lien_id]);
        await db.run('UPDATE demandes_info SET adresse=$1 WHERE id=$2', [row.adresse || null, row.lien_id]);
        await _diSyncJumelle(row.lien_id, _diPar(req));
      }
    } else await _diSyncJumelle(row.id, _diPar(req));
    await _diPropager(row, _diPar(req));
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/demandes-info/:id/statut', requireAuth, async (req, res) => {
  try {
    const statut = String((req.body && req.body.statut)||'').trim();
    if (!DI_STATUTS.includes(statut)) return res.status(400).json({ error: 'Statut invalide' });
    const dateStatut = (req.body && req.body.date_statut) ? String(req.body.date_statut).slice(0,10) : null;
    const dateRetour = (req.body && req.body.date_retour) ? String(req.body.date_retour).slice(0,10) : null;
    const setRetour = (!DI_NON_TRAITEES.includes(statut)); // statut "terminé" (hors attente) → date de retour
    const u = (req.session && req.session.user) || {};
    const par = u.nom || u.prenom || u.email || u.login || null;
    // On lit l'historique existant pour y ajouter l'entrée
    const cur = await db.get('SELECT historique FROM demandes_info WHERE id=$1', [req.params.id]);
    if (!cur) return res.status(404).json({ error: 'Demande introuvable' });
    let hist = [];
    try { hist = Array.isArray(cur.historique) ? cur.historique : JSON.parse(cur.historique || '[]'); } catch(_) { hist = []; }
    const entree = { statut, date: dateStatut || new Date().toISOString().slice(0,10), par };
    hist.push(entree);
    const appelEmis = (statut === 'retour_recu'); // "Appel émis" = appel passé au distributeur → date de relance téléphonique
    const row = await db.run(
      `UPDATE demandes_info SET statut=$1,
         statut_date = $2::date,
         historique = $3::jsonb,
         date_retour = CASE WHEN $4::text IS NOT NULL THEN $4::date
                            WHEN $5 THEN COALESCE($2::date, CURRENT_DATE)
                            ELSE date_retour END,
         relance_tel_date = CASE WHEN $6 THEN COALESCE($2::date, CURRENT_DATE) ELSE relance_tel_date END,
         updated_at=NOW() WHERE id=$7 RETURNING *`,
      [statut, entree.date, JSON.stringify(hist), dateRetour, setRetour, appelEmis, req.params.id]);
    const autre = await _diPropager(row, par);
    res.json({ ok: true, demande: row, autre_mise_a_jour: autre });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/demandes-info/:id', requireAuth, async (req, res) => {
  try {
    const d = await db.get('SELECT id, lien_id, role_lien, lien_type FROM demandes_info WHERE id=$1', [req.params.id]);
    if (d && d.role_lien === 'principal') {
      // Principale supprimée → ses demandes reliées aussi
      await db.run(`DELETE FROM demandes_info WHERE role_lien='secondaire' AND (lien_id=$1 OR id=$2)`, [d.id, d.lien_id || 0]);
    }
    await db.run('DELETE FROM demandes_info WHERE id=$1', [req.params.id]);
    if (d && d.role_lien === 'secondaire' && d.lien_id) {
      // Demande reliée supprimée → la principale ne propose plus ce distributeur
      if (d.lien_type === 'autre') await db.run('UPDATE demandes_info SET client3_id=NULL, distributeur3_nom=NULL WHERE id=$1', [d.lien_id]);
      else await db.run('UPDATE demandes_info SET client2_id=NULL, distributeur2_nom=NULL WHERE id=$1', [d.lien_id]);
      await _diSyncJumelle(d.lien_id, _diPar(req));
    }
    res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Import de l'historique Excel (fichier "contacts distributeurs")
router.post('/demandes-info/import-excel', requireAuth, uploadExcel.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Aucun fichier' });
    const wb = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: true });
    const ws = wb.Sheets['CONTACTS'] || wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: false, dateNF: 'yyyy-mm-dd' });
    const norm = s => String(s == null ? '' : s).toLowerCase();
    // Détection ligne d'en-tête + colonnes
    let hdr = -1, col = {};
    for (let r = 0; r < Math.min(rows.length, 10); r++) {
      const line = (rows[r] || []).map(norm);
      if (line.some(c => c.includes('distributeur')) && line.some(c => c.includes('contact') || c.includes('patient'))) {
        hdr = r;
        line.forEach((c, idx) => {
          if (c.includes('coordonn')) col.coord = idx;
          else if (c.includes('distributeur') && col.distrib === undefined) col.distrib = idx;
          else if (c.includes('contact') || c.includes('patient')) col.contact = idx;
          else if (c.includes('date') && col.date === undefined) col.date = idx;
          else if (c.includes('retour') || c.includes('action')) col.annot = idx;
          else if (c.includes('essai')) col.essai = idx;
          else if (c.includes('vente')) col.vente = idx;
        });
        break;
      }
    }
    if (hdr < 0) return res.status(400).json({ error: 'En-têtes non reconnus (attendu : Distributeurs / Patients contacts / Date / Retours actions).' });
    if (col.distrib === undefined) col.distrib = 0;
    if (col.contact === undefined) col.contact = 2;

    // Index des fiches clients par nom normalisé
    const clients = await db.all('SELECT id, nom FROM clients');
    const nk = s => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
    const cidx = {};
    for (const c of clients) cidx[nk(c.nom)] = c.id;

    const reEmail = /[\w.+-]+@[\w-]+\.[\w.-]+/;
    const rePhone = /(?:\+33|0)\s*[1-9](?:[\s.\-]*\d{2}){4}/;
    const statutDe = (txt) => {
      const t = norm(txt);
      if (!t) return 'transmise';
      if (/vendu|command|achat|achet|factur/.test(t)) return 'vente';
      if (/essai/.test(t)) return 'essai';
      if (/plus.*int[ée]ress|pas.*int[ée]ress|arr[êe]t|sans suite|abandon|refus|d[ée]c[ée]d|ne (souhaite|veut)|non renouvel|trop cher/.test(t)) return 'sans_suite';
      if (/relanc|pas de retour|message|r[ée]pondeur|[àa] appeler|pas r[ée]pondu|sans r[ée]ponse|attente|renvoi|renvoy/.test(t)) return 'relance';
      if (/\bok\b|re[çc]u|rendez|\brdv\b|contact pris|pris contact|s.en occupe|programm/.test(t)) return 'retour_recu';
      return 'transmise';
    };
    const parseContact = (contact) => {
      const email = (contact.match(reEmail) || [null])[0];
      const telM = (contact.match(rePhone) || [null])[0];
      const tel = telM ? telM.replace(/[\s.\-]/g, '') : null;
      const cpM = contact.match(/\b(\d{5})\b/);
      const cp = cpM ? cpM[1] : null;
      const segs = contact.split(/\s[-–]\s/).map(s => s.trim()).filter(Boolean);
      const nom = segs[0] || contact;
      let ville = null;
      for (let k = 1; k < segs.length; k++) {
        let s = segs[k];
        if (reEmail.test(s) || rePhone.test(s)) continue;
        s = s.replace(/\b\d{5}\b/g, ' ').replace(/[\d.\-/]{5,}/g, ' ').replace(/\s+/g, ' ').trim();
        if (s && s.length >= 2 && !/^\d+$/.test(s)) { ville = s; break; }
      }
      return { nom, email, tel, cp, ville };
    };
    const toIso = (v) => {
      if (v instanceof Date) return isNaN(v) ? null : v.toISOString().slice(0, 10);
      if (!v) return null;
      const s = String(v).trim();
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
      const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
      if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`; }
      const d = new Date(s); return isNaN(d) ? null : d.toISOString().slice(0, 10);
    };

    const uid = (req.session.user && req.session.user.id) || null;
    const data = [];
    let skipped = 0;
    for (let r = hdr + 1; r < rows.length; r++) {
      const line = rows[r] || [];
      const distrib = (line[col.distrib] || '').toString().trim();
      const contact = (line[col.contact] || '').toString().trim();
      if (!distrib || !contact) { skipped++; continue; }        // lignes de sous-total / vides
      const pc = parseContact(contact);
      const annot0 = col.annot !== undefined ? String(line[col.annot] || '').trim() : '';
      const essai = col.essai !== undefined ? String(line[col.essai] || '').trim() : '';
      const vente = col.vente !== undefined ? String(line[col.vente] || '').trim() : '';
      let statut = statutDe(annot0);
      if (vente) statut = 'vente'; else if (essai && statut === 'transmise') statut = 'essai';
      let annotation = annot0;
      const extra = [];
      if (essai && statut !== 'essai') extra.push('Essai : ' + essai);
      if (vente && statut !== 'vente') extra.push('Vente : ' + vente);
      if (extra.length) annotation = (annotation ? annotation + ' · ' : '') + extra.join(' · ');
      const date = toIso(col.date !== undefined ? line[col.date] : null);
      const clientId = cidx[nk(distrib)] || null;
      data.push([clientId, distrib, pc.nom || contact, pc.ville, pc.cp, pc.tel, pc.email, annotation || null, statut, date, uid]);
    }

    // Option : remplacer l'historique existant avant import
    if (req.query.remplacer === '1' || (req.body && req.body.remplacer)) {
      await db.run('DELETE FROM demandes_info');
    }

    // Insertion par lots (rapide) avec repli ligne-par-ligne si un lot échoue (isolation des erreurs)
    const COLS = '(client_id, distributeur_nom, nom, ville, cp, telephone, email, annotation, statut, date_transmission, cree_par)';
    let inserted = 0, errors = 0, lies = 0, errSample = null;
    const CHUNK = 200;
    for (let i = 0; i < data.length; i += CHUNK) {
      const chunk = data.slice(i, i + CHUNK);
      const ph = [], vals = [];
      chunk.forEach((row, ri) => { const b = ri * 11; ph.push('(' + Array.from({ length: 11 }, (_, k) => '$' + (b + k + 1)).join(',') + ')'); vals.push(...row); });
      try {
        await db.run(`INSERT INTO demandes_info ${COLS} VALUES ${ph.join(',')}`, vals);
        inserted += chunk.length;
      } catch (e) {
        for (const row of chunk) {
          try { await db.run(`INSERT INTO demandes_info ${COLS} VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, row); inserted++; }
          catch (e2) { errors++; if (!errSample) errSample = e2.message; }
        }
      }
    }
    lies = data.filter(row => row[0]).length;
    res.json({ ok: true, inserted, skipped, errors, lies_distributeur: lies, erreur_exemple: errSample });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Envoyer un e-mail de relance au distributeur (liste des demandes non traitées)
router.post('/demandes-info/relance', requireAuth, async (req, res) => {
  try {
    const clientId = req.body && req.body.client_id;
    const dest = (req.body && req.body.email) || null;
    if (!clientId) return res.status(400).json({ error: 'client_id requis' });
    if (!dest) return res.status(400).json({ error: 'Aucune adresse e-mail' });
    const cli = await db.get('SELECT nom FROM clients WHERE id=$1', [clientId]);
    const dmd = await db.all(
      `SELECT * FROM demandes_info WHERE client_id=$1 AND statut = ANY('{transmise,relance}') AND NOT COALESCE(essai_interne,FALSE) ORDER BY date_transmission ASC`, [clientId]);
    if (!dmd.length) return res.status(400).json({ error: 'Aucune demande en attente pour ce distributeur' });
    const lignes = dmd.map(d => `<tr>
        <td style="border:1px solid #e5e7eb;padding:6px 9px">${d.date_transmission || ''}</td>
        <td style="border:1px solid #e5e7eb;padding:6px 9px">${d.contact_facebook ? '<i>Contact Facebook (coordonnées non transmises — RGPD)</i>' + (d.ville ? ' — ' + d.ville : '') : (d.nom||'') + (d.ville?(' — '+d.ville):'') + (d.telephone?(' — '+fmtTel(d.telephone)):'')}</td>
        <td style="border:1px solid #e5e7eb;padding:6px 9px">${d.annotation || ''}</td></tr>`).join('');
    await envoyerEmailPret({
      to: dest,
      subject: `Eloflex — Suivi des demandes patients transmises`,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#222">
        <div style="background:#1F5C8C;padding:16px 20px;border-radius:8px 8px 0 0"><h2 style="color:#fff;margin:0;font-size:16px">Suivi des demandes patients</h2></div>
        <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;padding:20px">
          <p>Bonjour,</p>
          <p>Nous vous avons transmis les demandes patients ci-dessous. Pourriez-vous nous indiquer où en sont ces contacts (rendez-vous, essai, vente, sans suite) ?</p>
          <table style="width:100%;border-collapse:collapse;font-size:13px;margin:10px 0">
            <tr style="background:#F2F5F8"><th style="border:1px solid #e5e7eb;padding:6px 9px;text-align:left">Date</th><th style="border:1px solid #e5e7eb;padding:6px 9px;text-align:left">Contact</th><th style="border:1px solid #e5e7eb;padding:6px 9px;text-align:left">Note</th></tr>
            ${lignes}
          </table>
          <p>Merci d'avance pour votre retour.</p>
        </div>
        <div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div>
      </div>`
    });
    await db.run(`UPDATE demandes_info SET relance_envoyee=TRUE, statut=CASE WHEN statut='transmise' THEN 'relance' ELSE statut END, updated_at=NOW()
      WHERE client_id=$1 AND statut = ANY('{transmise,relance}') AND NOT COALESCE(essai_interne,FALSE)`, [clientId]);
    res.json({ ok: true, to: dest, count: dmd.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Relance pour UN contact précis (bouton sur chaque ligne)
router.post('/demandes-info/:id/relance', requireAuth, async (req, res) => {
  try {
    const id = req.params.id;
    const d = await db.get(
      `SELECT di.*, c.nom AS client_nom, c.email AS client_email FROM demandes_info di LEFT JOIN clients c ON c.id = di.client_id WHERE di.id = $1`, [id]);
    if (!d) return res.status(404).json({ error: 'Demande introuvable' });
    if (d.statut === 'autre_distributeur') return res.status(400).json({ error: 'Patient pris en charge par l’autre distributeur : pas de relance.' });
    // Destinataire = le distributeur (fiche client). On peut forcer une adresse via le corps.
    const destReel = ((req.body && req.body.email) || d.client_email || '').trim();
    const dest = d.essai_interne ? DI_EMAIL_ESSAI : destReel;
    if (!dest) return res.status(400).json({ error: "Aucune adresse e-mail pour ce distributeur (fiche client). Renseignez-la ou saisissez-en une." });
    // Date d'enregistrement du contact au format FR
    const frDate = (v) => {
      if (!v) return '';
      let s;
      if (v instanceof Date) { if (isNaN(v)) return ''; s = v.toISOString().slice(0,10); }
      else s = String(v).slice(0,10);
      const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
    };
    const villeCp = [d.ville, d.cp].filter(Boolean).join(' ');
    const ligne = (v) => v ? `<div style="font-style:italic;font-weight:bold">${String(v)}</div>` : '';
    await envoyerEmailPret({
      to: dest,
      subject: `${d.essai_interne ? '[ESSAI INTERNE] ' : ''}Eloflex — Suivi du contact ${d.nom || ''}`,
      html: `${d.essai_interne ? _diBandeauEssai(destReel || '(aucune adresse)', 'relance au distributeur ' + (d.client_nom || d.distributeur_nom || '')) : ''}<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#222;font-size:14px;line-height:1.5">
        <p>Bonjour</p>
        ${d.contact_facebook
          ? `<p>Le ${frDate(d.date_transmission)}, nous avons transmis vos coordonnées à un contact Facebook${d.ville ? ' (secteur de ' + String(d.ville) + ')' : ''} intéressé par un fauteuil Eloflex. Pour des raisons RGPD, ses coordonnées ne vous ont pas été communiquées.</p>
        <p>Cette personne a-t-elle pris contact avec vous ?</p>`
          : `<p>Nous vous avons transmis les coordonnées d'un contact potentiel le ${frDate(d.date_transmission)} dont voici les coordonnées :</p>
        <div style="margin:10px 0 14px;padding-left:2px">
          ${ligne(d.nom)}
          ${ligne(fmtTel(d.telephone))}
          ${ligne(d.email)}
          ${ligne(d.adresse)}
          ${ligne(villeCp)}
          ${ligne(d.demande_client)}
        </div>
        <p>L'avez-vous contacté suite à cette demande de notre part ?</p>`}
        <p>A défaut de réponse, nous vous contacterons sous peu par téléphone afin d'avoir un suivi</p>
        <p>Nous restons bien entendu à votre disposition si vous avez besoin d'éléments complémentaires.</p>
        <p>Bien cordialement</p>
        <div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div>
      </div>`
    });
    const u = (req.session && req.session.user) || {};
    const par = u.nom || u.prenom || u.email || u.login || null;
    let hist = []; try { hist = Array.isArray(d.historique) ? d.historique : JSON.parse(d.historique || '[]'); } catch(_) { hist = []; }
    hist.push({ statut: 'relance', date: new Date().toISOString().slice(0,10), par });
    await db.run(`UPDATE demandes_info SET relance_envoyee=TRUE, relance_mail_date=CURRENT_DATE,
      statut='relance', statut_date=CURRENT_DATE, historique=$2::jsonb, updated_at=NOW() WHERE id=$1`, [id, JSON.stringify(hist)]);
    res.json({ ok: true, to: dest, essai_interne: !!d.essai_interne });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Relance TÉLÉPHONIQUE : enregistre la date (bouton téléphone sur la ligne)
// ── Distributeur connu seulement par son nom (créé depuis la carte, fiche créée après coup…) ──
// Fiche distributeur au même nom (préférence : avec e-mail, affichée sur la carte, la plus ancienne)
async function _diTrouverClient(nom) {
  const n = normNom(nom); if (!n) return null;
  const rows = await db.all(`SELECT id, nom, email, sur_carte FROM clients WHERE type IS DISTINCT FROM 'Particulier' AND nom ILIKE $1`, ['%' + String(nom).trim().slice(0, 60).replace(/[%_]/g, '') + '%']);
  const L = rows.filter(r => normNom(r.nom) === n);
  L.sort((a, b) => (!!b.email - !!a.email) || (!!b.sur_carte - !!a.sur_carte) || (a.id - b.id));
  return L[0] || null;
}
// Point de la carte du distributeur : relié à la fiche, sinon au même nom
async function _diPointCarte(clientId, nom) {
  if (clientId) { const p = await db.get('SELECT * FROM distributeurs_carte WHERE client_id=$1 ORDER BY (email IS NULL), id LIMIT 1', [clientId]); if (p) return p; }
  const n = normNom(nom); if (!n) return null;
  const rows = await db.all('SELECT * FROM distributeurs_carte WHERE nom ILIKE $1', ['%' + String(nom).trim().slice(0, 60).replace(/[%_]/g, '') + '%']);
  return rows.filter(r => normNom(r.nom) === n).sort((a, b) => (!!b.email - !!a.email) || (a.id - b.id))[0] || null;
}
// Complète les coordonnées manquantes d'un distributeur (e-mail, téléphone, adresse, position) avec son point de la carte
function _diCompleter(x, p) {
  if (!x || !p) return x;
  const vide = v => v == null || String(v).trim() === '';
  if (vide(x.email)) x.email = p.email || x.email;
  if (vide(x.tel)) x.tel = p.tel || x.tel;
  if (vide(x.portable)) x.portable = p.portable || x.portable;
  if (vide(x.adresse)) x.adresse = p.adresse || x.adresse;
  if (vide(x.cp)) x.cp = p.cp || x.cp;
  if (vide(x.ville)) x.ville = p.ville || x.ville;
  if (x.lat == null || x.lng == null) { x.lat = p.lat; x.lng = p.lng; }
  if (vide(x.nom)) x.nom = p.nom;
  return x;
}

// ── E-mails automatiques à la création d'une demande d'info : au contact + au distributeur ──
// ── Contact Facebook : les distributeurs sont seulement prévenus, sans les coordonnées du contact (RGPD) ──
let _diFbOk = false;
async function _diAssurerFb() {
  if (_diFbOk) return;
  await db.run('ALTER TABLE demandes_info ADD COLUMN IF NOT EXISTS contact_facebook BOOLEAN DEFAULT FALSE');
  _diFbOk = true;
}
// Le drapeau suit la demande principale et ses demandes reliées (2e distributeur, Privilèges)
async function _diFbEnregistrer(id, valeur) {
  await _diAssurerFb();
  const r = await db.get('SELECT id, lien_id, role_lien FROM demandes_info WHERE id=$1', [id]);
  if (!r) return;
  const pid = r.role_lien === 'secondaire' && r.lien_id ? r.lien_id : r.id;
  await db.run('UPDATE demandes_info SET contact_facebook=$2 WHERE id=$1 OR lien_id=$1', [pid, !!valeur]);
}
async function _diContexte(id, _relu) {
  await _diAssurerFb();
  const d = await db.get(`SELECT di.*, c.id AS cid, c.nom AS c_nom, c.email AS c_email, c.tel AS c_tel, c.portable AS c_portable,
      c.adresse AS c_adresse, c.adresse2 AS c_adresse2, c.cp AS c_cp, c.ville AS c_ville, c.pays AS c_pays, c.lat AS c_lat, c.lng AS c_lng
    FROM demandes_info di LEFT JOIN clients c ON c.id = di.client_id WHERE di.id=$1`, [id]);
  // Demande créée avec un simple nom de distributeur : rattachement à la fiche du même nom si elle existe désormais
  if (d && !d.cid && d.distributeur_nom && !_relu) {
    const c = await _diTrouverClient(d.distributeur_nom);
    if (c) { await db.run('UPDATE demandes_info SET client_id=$1, updated_at=NOW() WHERE id=$2 AND client_id IS NULL', [c.id, d.id]); return _diContexte(id, true); }
  }
  // Coordonnées absentes de la fiche (ou pas de fiche) : on reprend celles du point de la carte
  if (d) {
    const pt = await _diPointCarte(d.cid, d.c_nom || d.distributeur_nom);
    if (pt) {
      const x = _diCompleter({ nom: d.c_nom, email: d.c_email, tel: d.c_tel, portable: d.c_portable, adresse: d.c_adresse, cp: d.c_cp, ville: d.c_ville, lat: d.c_lat, lng: d.c_lng }, pt);
      Object.assign(d, { c_nom: x.nom, c_email: x.email, c_tel: x.tel, c_portable: x.portable, c_adresse: x.adresse, c_cp: x.cp, c_ville: x.ville, c_lat: x.lat, c_lng: x.lng, point_carte: pt.id });
    }
  }
  if (d && d.client2_id) {
    const c2 = await db.get(`SELECT c.id, c.nom, c.email, c.tel, c.portable, c.adresse, c.adresse2, c.cp, c.ville,
        COALESCE(c.privileges,FALSE) AS privileges, COALESCE(c.avantages,FALSE) AS avantages, COALESCE(c.lat, dc.lat) AS lat, COALESCE(c.lng, dc.lng) AS lng
      FROM clients c LEFT JOIN LATERAL (SELECT lat, lng FROM distributeurs_carte WHERE client_id=c.id AND lat IS NOT NULL LIMIT 1) dc ON TRUE
      WHERE c.id=$1`, [d.client2_id]);
    if (c2) d.d2 = _diCompleter(c2, await _diPointCarte(c2.id, c2.nom));
  }
  // 2e distributeur au choix (fiche liée, sinon simple nom)
  if (d && (d.client3_id || d.distributeur3_nom)) {
    const c3 = d.client3_id ? await db.get(`SELECT c.id, c.nom, c.email, c.tel, c.portable, c.adresse, c.adresse2, c.cp, c.ville,
        COALESCE(c.lat, dc.lat) AS lat, COALESCE(c.lng, dc.lng) AS lng
      FROM clients c LEFT JOIN LATERAL (SELECT lat, lng FROM distributeurs_carte WHERE client_id=c.id AND lat IS NOT NULL LIMIT 1) dc ON TRUE
      WHERE c.id=$1`, [d.client3_id]) : null;
    let c3b = c3;
    if (!c3b && d.distributeur3_nom) { const cc = await _diTrouverClient(d.distributeur3_nom); if (cc) c3b = await db.get('SELECT id, nom, email, tel, portable, adresse, adresse2, cp, ville, lat, lng FROM clients WHERE id=$1', [cc.id]); }
    d.d3 = c3b || { id: null, nom: d.distributeur3_nom, email: '' };
    _diCompleter(d.d3, await _diPointCarte(d.d3.id, d.d3.nom || d.distributeur3_nom));
  }
  if (d && d.cid && (d.c_lat == null || d.c_lng == null)) {
    // Position de la carte : celle déjà connue sur la carte des distributeurs, sinon géocodage
    try {
      const dc = await db.get('SELECT lat, lng FROM distributeurs_carte WHERE client_id=$1 AND lat IS NOT NULL LIMIT 1', [d.cid]);
      let co = dc ? { lat: dc.lat, lng: dc.lng } : null;
      if (!co) {
        co = d.c_adresse ? await geocoderLibre([d.c_adresse, d.c_cp, d.c_ville].filter(Boolean).join(', '), d.c_pays) : null;
        if (!co) co = await geocoderClient({ adresse: d.c_adresse, cp: d.c_cp, ville: d.c_ville });
        if (co) await db.run('UPDATE clients SET lat=$1, lng=$2, geocoded_at=NOW() WHERE id=$3 AND lat IS NULL', [co.lat, co.lng, d.cid]);
      }
      if (co) { d.c_lat = co.lat; d.c_lng = co.lng; }
    } catch (_) {}
  }
  return d;
}
// « Privilèges Eloflex » / « Avantage Eloflex » / les deux
function _labelPremium(c) {
  const l = [c && c.privileges ? 'Privilèges' : null, c && c.avantages ? 'Avantage' : null].filter(Boolean);
  return l.length ? l.join(' et ') + ' Eloflex' : 'Eloflex';
}
// Construit les e-mails d'une demande (sujet + HTML par type) — utilisé pour l'aperçu modifiable et pour l'envoi
async function _diConstruireMails(d, req, veutContact) {
    const p = {}; (await db.all('SELECT cle, valeur FROM parametres')).forEach(r => p[r.cle] = r.valeur);
    const from = (p.email_from_relance || 'info@eloflex.fr').replace(/^.*<|>.*$/g, '').trim() || 'info@eloflex.fr';
    const esc = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const st = 'font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#222;font-size:14px;line-height:1.55';

    // ── Bloc distributeur (sans e-mail) + mini-carte cliquable vers Google Maps ──
    const base = (process.env.APP_URL || p.app_url || (req.protocol + '://' + req.get('host'))).replace(/\/$/, '');
    const blocDistribDe = async (x, etiquette) => {
      const nomD = x.nom || '';
      const adr = [x.adresse, x.adresse2].filter(Boolean);
      const cpv = [x.cp, x.ville].filter(Boolean).join(' ');
      const tels = [x.tel, x.portable].filter(Boolean).map(t => fmtTel(t)).filter((t, i, a) => a.indexOf(t) === i);
      const gmaps = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent([nomD, adr.join(' '), cpv].filter(Boolean).join(', '));
      let carteHtml = '';
      if (x.id && x.lat != null && x.lng != null) {
        try {
          const cm = require('../scripts/carte-mini');
          const png = await cm.pngClient(x.id, x.lat, x.lng);
          if (png) carteHtml = `<a href="${gmaps}" target="_blank" style="display:block;margin-top:12px;text-decoration:none">
            <img src="${base}/carte-mini/${x.id}/${cm.signature(x.id)}.png" width="560" alt="Plan d'accès — ${esc(nomD)}" style="display:block;width:100%;max-width:560px;height:auto;border:0;border-radius:8px"></a>`;
        } catch (e) { console.warn('[DEMANDES] mini-carte :', e.message); }
      }
      if (x.id === d.cid) carteBien = carteBien || !!carteHtml;
      const accent = etiquette ? '#B7791F' : '#2B7DC7';
      return `<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="width:100%;max-width:580px;border-collapse:collapse;margin:8px 0 18px;background:${etiquette ? '#FFF9EC' : '#F5F8FC'};border-left:4px solid ${accent};border-radius:6px">
      <tr><td style="padding:16px 20px">
        ${etiquette ? `<div style="font-size:12px;font-weight:bold;color:${accent};text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">★ ${esc(etiquette)}</div>` : ''}
        <div style="font-size:17px;font-weight:bold;color:#1F3A5F;margin-bottom:8px">${esc(nomD)}</div>
        ${adr.length || cpv ? `<div style="font-size:14px;color:#333;margin-bottom:6px">📍 ${adr.map(esc).join('<br>&nbsp;&nbsp;&nbsp;&nbsp;')}${adr.length && cpv ? '<br>&nbsp;&nbsp;&nbsp;&nbsp;' : ''}${esc(cpv)}</div>` : ''}
        ${tels.length ? `<div style="font-size:15px;color:#333;margin-bottom:2px">📞 ${tels.map(t => `<a href="tel:${t.replace(/\s/g, '')}" style="color:#2B7DC7;text-decoration:none;font-weight:bold">${esc(t)}</a>`).join(' &nbsp;·&nbsp; ')}</div>` : ''}
        ${carteHtml}
        <div style="margin-top:10px"><a href="${gmaps}" target="_blank" style="color:#2B7DC7;font-size:13px;text-decoration:none">🗺️ Voir sur Google Maps (itinéraire, horaires…)</a></div>
      </td></tr></table>`;
    };
    let carteBien = false;
    const blocDistrib = await blocDistribDe({ id: d.cid, nom: d.c_nom || d.distributeur_nom || '', adresse: d.c_adresse, adresse2: d.c_adresse2,
      cp: d.c_cp, ville: d.c_ville, tel: d.c_tel, portable: d.c_portable, lat: d.c_lat, lng: d.c_lng }, null);
    const label2 = d.d2 ? _labelPremium(d.d2) : '';
    
    const blocDistrib2 = (d.d2 && veutContact) ? await blocDistribDe(d.d2, 'Distributeur ' + label2) : '';
    const blocDistrib3 = (d.d3 && veutContact) ? await blocDistribDe(d.d3, null) : '';
    const carteHtml = carteBien;
    const titre = t => `<div style="font-size:15px;font-weight:bold;color:#1F3A5F;margin:18px 0 0">${t}</div>`;
    const nbContacts = 1 + (d.d3 ? 1 : 0) + (d.d2 ? 1 : 0);
    const fb = !!d.contact_facebook;
    // Contact Facebook : simple information au(x) distributeur(s), SANS les coordonnées du contact (RGPD)
    const mailFacebook = () => `<div style="${st}">
      <p>Bonjour,</p>
      <p>Pour information – ${nbContacts > 1 ? `vous faites partie des ${nbContacts} revendeurs dont nous avons transmis les coordonnées` : 'nous avons transmis vos coordonnées'} à un contact Facebook afin qu'il prenne contact avec vous.</p>
      <p>Pour des raisons RGPD, nous ne pouvons pas vous transmettre ses coordonnées : ne soyez donc pas surpris d'être sollicité à propos d'un fauteuil Eloflex dans les jours à venir.</p>
      <p>Nous restons à votre disposition si vous avez la moindre question.</p>
      <p>Bien à vous,</p>
      <div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div></div>`;
    const sujetFacebook = 'Eloflex — Pour information : un contact Facebook va vous solliciter';
    const motNb = ['', 'un', 'deux', 'trois'][nbContacts];
    const mailContact = () => {
      if (nbContacts === 1) return `<div style="${st}">
      <p>Bonjour,</p>
      <p>Vous nous avez contactés pour connaître notre distributeur le plus proche de votre domicile.</p>
      <p>Sachez qu'il peut se déplacer jusqu'à chez vous et vous renseigner sur nos tarifs et modèles.</p>
      ${blocDistrib}
      <p>N'hésitez pas à demander au distributeur d'avoir un essai avec un de nos modèles. Nous ferons le maximum pour trouver une solution afin que cela se réalise.</p>
      <p>${fb ? 'Nous l’avons prévenu de votre prochaine prise de contact.' : 'Nous lui communiquons aussi vos coordonnées.'}</p>
      <p>Nous restons à votre disposition si vous avez la moindre question.</p>
      <p>Bien à vous,</p>
      <div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div></div>`;
      const qui = [d.d3 ? 'deux distributeurs situés près de votre domicile' : 'un distributeur situé près de votre domicile', d.d2 ? `un distributeur reconnu <b>${esc(label2)}</b>` : null].filter(Boolean).join(' et ');
      let n = 0; const sections = [];
      sections.push(titre(`${++n}. Votre distributeur le plus proche`) + blocDistrib);
      if (d.d3) sections.push(titre(`${++n}. Un autre distributeur de notre réseau`) + blocDistrib3);
      if (d.d2) sections.push(titre(`${++n}. Votre distributeur ${esc(label2)}`)
        + `<div style="font-size:13px;color:#555;margin-top:4px">Ce distributeur fait partie de notre réseau ${esc(label2)} : un partenaire de confiance, sélectionné par Eloflex.</div>` + blocDistrib2);
      return `<div style="${st}">
      <p>Bonjour,</p>
      <p>Vous nous avez contactés afin de connaître le distributeur Eloflex le plus proche de chez vous.</p>
      <p>Nous vous proposons ${qui} : ${nbContacts === 2 ? 'vous pouvez contacter l\'un, l\'autre, ou les deux' : 'vous pouvez contacter l\'un ou l\'autre, ou plusieurs d\'entre eux'}. Ils sauront vous renseigner sur nos modèles, nos tarifs et les démarches à suivre.</p>
      ${sections.join('\n')}
      <p>Une fois votre choix fait, le revendeur retenu pourra se déplacer jusqu'à chez vous et organiser un essai avec l'un de nos modèles : nous ferons le maximum pour que cela se réalise.</p>
      <p>${fb ? 'Nous les avons prévenus de votre prochaine prise de contact.' : 'Nous leur communiquons aussi vos coordonnées.'}</p>
      <p>Nous restons à votre disposition si vous avez la moindre question.</p>
      <p>Bien à vous,</p>
      <div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div></div>`;
    };

    // ── Bloc contact (coordonnées complètes + demande) pour le distributeur ──
    const lignes = [['Nom', d.nom], ['Téléphone', d.telephone ? fmtTel(d.telephone) : ''], ['E-mail', d.email],
      ['Adresse', d.adresse], ['Ville', [d.cp, d.ville].filter(Boolean).join(' ')], ['Demande', d.demande_client]].filter(x => x[1]);
    const blocContact = `<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="width:100%;max-width:580px;border-collapse:collapse;margin:14px 0 18px;background:#F5F8FC;border-left:4px solid #2B7DC7">
      ${lignes.map(([k, v]) => `<tr><td style="padding:7px 14px;font-size:13px;color:#666;width:110px;vertical-align:top">${k}</td><td style="padding:7px 14px;font-size:14px;color:#1F3A5F;font-weight:bold">${k === 'E-mail' ? `<a href="mailto:${esc(v)}" style="color:#2B7DC7">${esc(v)}</a>` : k === 'Téléphone' ? `<a href="tel:${esc(String(v).replace(/\s/g, ''))}" style="color:#2B7DC7;text-decoration:none">${esc(v)}</a>` : esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('')}
    </table>`;
    const mailDistrib = () => `<div style="${st}">
      <p>Bonjour,</p>
      <p>Merci de bien vouloir contacter un client potentiel Eloflex :</p>
      ${blocContact}
      <p>Si vous ne possédez pas ou souhaitez avoir un fauteuil de notre gamme pour faire des essais, n'hésitez pas à vous rapprocher de nous afin de trouver une solution.</p>
      <p>Nous lui donnons vos coordonnées afin qu'il prenne contact avec vous pour informations.</p>
      <p>Nous restons à votre disposition si vous avez la moindre question.</p>
      <p>Bien à vous,</p>
      <div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div></div>`;

    // Mail au 2e distributeur (Privilèges / Avantage) : même contact, avec le contexte de la double mise en relation
    const mailDistrib2 = () => `<div style="${st}">
      <p>Bonjour,</p>
      <p>En tant que distributeur <b>${esc(label2)}</b>, nous vous transmettons un client potentiel Eloflex :</p>
      ${blocContact}
      <p>Ce client a également reçu les coordonnées d'un distributeur proche de chez lui ; vous lui avez été présenté comme distributeur ${esc(label2)}. Il est donc susceptible de vous contacter directement.</p>
      <p>Si vous souhaitez un fauteuil de notre gamme pour faire des essais, n'hésitez pas à vous rapprocher de nous afin de trouver une solution.</p>
      <p>Nous restons à votre disposition si vous avez la moindre question.</p>
      <p>Bien à vous,</p>
      <div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div></div>`;

    // Mail au 2e distributeur (au choix) : même contact, en précisant qu'il a aussi reçu d'autres distributeurs
    const mailDistrib3 = () => `<div style="${st}">
      <p>Bonjour,</p>
      <p>Merci de bien vouloir contacter un client potentiel Eloflex :</p>
      ${blocContact}
      <p>Ce client a également reçu les coordonnées d'un autre distributeur de notre réseau, proche de chez lui ; vos coordonnées lui ont été transmises en complément. Il est donc susceptible de vous contacter directement.</p>
      <p>Si vous ne possédez pas ou souhaitez avoir un fauteuil de notre gamme pour faire des essais, n'hésitez pas à vous rapprocher de nous afin de trouver une solution.</p>
      <p>Nous restons à votre disposition si vous avez la moindre question.</p>
      <p>Bien à vous,</p>
      <div style="margin-top:22px">${SIGNATURE_EMAIL_HTML}</div></div>`;
    const sujetDistrib = `Eloflex — Nouveau contact à rappeler : ${d.nom || ''}${d.ville ? ' (' + d.ville + ')' : ''}`;
    if (fb) return {
      from, label2, carte: !!carteHtml, facebook: true,
      contact: { subject: nbContacts > 1 ? `Eloflex — Vos ${motNb} contacts distributeurs` : 'Eloflex — Les coordonnées de votre distributeur le plus proche', html: mailContact() },
      distributeur3: d.d3 ? { subject: sujetFacebook, html: mailFacebook() } : null,
      distributeur: { subject: sujetFacebook, html: mailFacebook() },
      distributeur2: d.d2 ? { subject: sujetFacebook, html: mailFacebook() } : null,
    };
    return {
      from, label2, carte: !!carteHtml,
      contact: { subject: nbContacts > 1 ? `Eloflex — Vos ${motNb} contacts distributeurs` : 'Eloflex — Les coordonnées de votre distributeur le plus proche', html: mailContact() },
      distributeur3: d.d3 ? { subject: sujetDistrib, html: mailDistrib3() } : null,
      distributeur: { subject: `Eloflex — Nouveau contact à rappeler : ${d.nom || ''}${d.ville ? ' (' + d.ville + ')' : ''}`, html: mailDistrib() },
      distributeur2: d.d2 ? { subject: `Eloflex — Nouveau contact à rappeler : ${d.nom || ''}${d.ville ? ' (' + d.ville + ')' : ''}`, html: mailDistrib2() } : null,
    };
}
// Bandeau ajouté en tête des e-mails d'un essai interne
function _diBandeauEssai(destReel, quoi) {
  const e = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto 14px;background:#FFF4CC;border:2px dashed #C98A00;border-radius:8px;padding:10px 14px;font-size:13px;color:#5A3E00">
    <b>ESSAI INTERNE</b> — e-mail non envoyé au destinataire réel.<br>${e(quoi)} · destinataire prévu : <b>${e(destReel)}</b></div>`;
}
// Une demande « jumelle » (2e distributeur) renvoie toujours aux e-mails de la demande principale
async function _diIdPrincipal(id) {
  const r = await db.get('SELECT id, lien_id, role_lien FROM demandes_info WHERE id=$1', [id]);
  return r && r.role_lien === 'secondaire' && r.lien_id ? r.lien_id : (r ? r.id : null);
}
router.post('/demandes-info/:id/facebook', requireAuth, async (req, res) => {
  try { await _diFbEnregistrer(req.params.id, !!(req.body || {}).valeur); res.json({ ok: true, contact_facebook: !!(req.body || {}).valeur }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
router.get('/demandes-info/:id/emails-apercu', requireAuth, async (req, res) => {
  try {
    const pid = await _diIdPrincipal(req.params.id);
    const d = pid ? await _diContexte(pid) : null;
    if (!d) return res.status(404).json({ error: 'Demande introuvable' });
    const hist = _diHist(d);
    res.json({ id: d.id, envois: hist.filter(h => h && h.statut === 'emails').map(h => ({ date: h.date, par: h.par, detail: h.detail })),
      contact_email: d.email || '', contact_nom: d.nom || '', distrib_email: d.c_email || '',
      distrib_nom: d.c_nom || d.distributeur_nom || '', distrib_lie: !!d.cid || !!d.c_email, position: d.c_lat != null && d.c_lng != null,
      essai_interne: !!d.essai_interne, email_essai: DI_EMAIL_ESSAI, contact_facebook: !!d.contact_facebook,
      distrib2: d.d2 ? { nom: d.d2.nom, email: d.d2.email || '', label: _labelPremium(d.d2) } : null,
      distrib3: d.d3 ? { nom: d.d3.nom || '', email: d.d3.email || '', lie: !!d.d3.id } : null });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// Aperçu modifiable : sujet + HTML de chaque e-mail, tels qu'ils partiraient
router.post('/demandes-info/:id/emails-preview', requireAuth, async (req, res) => {
  try {
    const pid = await _diIdPrincipal(req.params.id);
    const d = pid ? await _diContexte(pid) : null;
    if (!d) return res.status(404).json({ error: 'Demande introuvable' });
    const types = Array.isArray((req.body || {}).types) ? req.body.types : ['contact', 'distributeur', 'distributeur2', 'distributeur3'];
    const m = await _diConstruireMails(d, req, types.includes('contact'));
    const out = {};
    for (const t of ['contact', 'distributeur', 'distributeur2', 'distributeur3']) if (types.includes(t) && m[t]) out[t] = m[t];
    res.json({ mails: out, essai_interne: !!d.essai_interne, email_essai: DI_EMAIL_ESSAI, contact_facebook: !!d.contact_facebook });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
router.post('/demandes-info/:id/emails', requireAuth, async (req, res) => {
  try {
    const pid = await _diIdPrincipal(req.params.id);
    if (pid) { try { await _diSyncJumelle(pid, _diPar(req)); } catch (e) { console.warn('[DEMANDES] jumelle :', e.message); } }
    const d = pid ? await _diContexte(pid) : null;
    if (!d) return res.status(404).json({ error: 'Demande introuvable' });
    const envois = (Array.isArray((req.body || {}).envois) ? req.body.envois : [])
      .filter(e => e && /^(contact|distributeur|distributeur2|distributeur3)$/.test(e.type) && /@/.test(String(e.email || '')));
    if (!envois.length) return res.json({ ok: true, envoyes: [] });
    const m = await _diConstruireMails(d, req, envois.some(e => e.type === 'contact'));
    const label2 = m.label2;
    const essai = !!d.essai_interne;
    const envoyes = [], erreurs = [];
    for (const e of envois) {
      const destReel = String(e.email).trim();
      const base = m[e.type]; if (!base) continue;
      // Contenu modifié dans l'aperçu (sinon le texte standard)
      const subject = (typeof e.subject === 'string' && e.subject.trim()) ? e.subject.trim().slice(0, 250) : base.subject;
      const html = (typeof e.html === 'string' && e.html.trim()) ? e.html.slice(0, 400000) : base.html;
      const quoi = e.type === 'contact' ? 'e-mail au patient' : e.type === 'distributeur2' ? 'e-mail au distributeur ' + label2 : e.type === 'distributeur3' ? 'e-mail au 2e distributeur ' + ((d.d3 && d.d3.nom) || '') : 'e-mail au distributeur le plus proche';
      const to = essai ? DI_EMAIL_ESSAI : destReel;
      try {
        await sendBrevoMail({ from: m.from, fromName: 'Eloflex France', to,
          cc: essai || /(^|[,;\s])info@eloflex\.fr($|[,;\s])/i.test(to) ? null : 'info@eloflex.fr',
          subject: (essai ? '[ESSAI INTERNE] ' : '') + subject,
          html: (essai ? _diBandeauEssai(destReel, quoi) : '') + html });
        envoyes.push({ type: e.type, email: to, destinataire_reel: destReel, modifie: html !== base.html || subject !== base.subject });
      } catch (err) { erreurs.push({ type: e.type, email: to, error: err.response && err.response.data ? JSON.stringify(err.response.data).slice(0, 200) : err.message }); }
    }
    if (envoyes.length) {
      const par = _diPar(req), date = new Date().toISOString().slice(0, 10);
      const lib = x => (x.type === 'contact' ? 'contact' : x.type === 'distributeur2' ? 'distributeur ' + label2 : x.type === 'distributeur3' ? '2e distributeur' : 'distributeur') + ' → ' + (essai ? DI_EMAIL_ESSAI + ' (essai interne, au lieu de ' + x.destinataire_reel + ')' : x.email) + (x.modifie ? ' (texte modifié)' : '');
      const hist = _diHist(d);
      hist.push({ statut: 'emails', date, par, detail: (hist.some(h => h && h.statut === 'emails') ? 'Renvoi — ' : '') + envoyes.map(lib).join(', ') });
      await db.run('UPDATE demandes_info SET historique=$2::jsonb, updated_at=NOW() WHERE id=$1', [d.id, JSON.stringify(hist)]);
      // Même trace sur les demandes reliées (autres distributeurs du patient)
      for (const j of await _diJumelles(d.id)) { const h2 = _diHist(j); h2.push({ statut: 'emails', date, par, detail: 'Envoyés depuis la demande principale — ' + envoyes.map(lib).join(', ') });
        await db.run('UPDATE demandes_info SET historique=$2::jsonb, updated_at=NOW() WHERE id=$1', [j.id, JSON.stringify(h2)]); }
    }
    res.json({ ok: !erreurs.length, envoyes, erreurs, carte: m.carte, essai_interne: essai });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/demandes-info/:id/relance-tel', requireAuth, async (req, res) => {
  try {
    const date = (req.body && req.body.date) ? String(req.body.date).slice(0,10) : new Date().toISOString().slice(0,10);
    const row = await db.run(`UPDATE demandes_info SET relance_tel_date=$1::date, updated_at=NOW() WHERE id=$2 RETURNING *`, [date, req.params.id]);
    if (!row) return res.status(404).json({ error: 'Demande introuvable' });
    res.json({ ok: true, demande: row });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Réaffecter un lot de demandes à un autre distributeur (déplacer / fusionner un groupe)
router.post('/demandes-info/reaffecter', requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const nouveau = (b.nouveau_nom || '').trim();
    if (!nouveau) return res.status(400).json({ error: 'Nouveau nom de distributeur requis' });
    // Fiche client cible : soit celle explicitement choisie (client_id), soit rapprochée par nom exact
    let clientId = null;
    const cidRaw = b.client_id != null ? parseInt(b.client_id) : NaN;
    if (!isNaN(cidRaw)) {
      const c = await db.get('SELECT id, nom FROM clients WHERE id=$1', [cidRaw]);
      if (c) clientId = c.id;
    }
    if (!clientId) {
      const match = await db.get('SELECT id FROM clients WHERE LOWER(nom) = LOWER($1) LIMIT 1', [nouveau]);
      clientId = match ? match.id : null;
    }
    let ids = Array.isArray(b.ids) ? b.ids.map(x => parseInt(x)).filter(x => !isNaN(x)) : [];
    let moved = [];
    if (ids.length) {
      const ph = ids.map((_, i) => '$' + (i + 3)).join(',');
      moved = await db.all(
        `UPDATE demandes_info SET distributeur_nom=$1, client_id=$2, updated_at=NOW() WHERE id IN (${ph}) RETURNING id`,
        [nouveau, clientId, ...ids]);
    } else if (b.ancien_nom != null) {
      const anc = String(b.ancien_nom).trim();
      moved = await db.all(
        `UPDATE demandes_info SET distributeur_nom=$1, client_id=$2, updated_at=NOW()
         WHERE client_id IS NULL AND COALESCE(distributeur_nom,'') = $3 RETURNING id`, [nouveau, clientId, anc]);
    } else {
      return res.status(400).json({ error: 'ids ou ancien_nom requis' });
    }
    res.json({ ok: true, deplaces: moved.length, lie_client: clientId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Liste des noms de distributeurs déjà référencés dans les demandes (pour autocomplétion)
router.get('/demandes-info/distributeurs', requireAuth, async (req, res) => {
  try {
    const rows = await db.all(
      `SELECT DISTINCT COALESCE(c.nom, d.distributeur_nom) AS nom
       FROM demandes_info d LEFT JOIN clients c ON c.id = d.client_id
       WHERE COALESCE(c.nom, d.distributeur_nom) IS NOT NULL AND TRIM(COALESCE(c.nom, d.distributeur_nom)) <> ''
       ORDER BY nom`);
    res.json(rows.map(r => r.nom));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── « Test suivi commandes » : vue tableur (lecture ; écritures via /commandes) ──
require('./commandes-tableur')(router, { db, statutCommande, sendBrevoMail, mailCharte: _mailCharte,
  signatureSav: () => SIGNATURE_EMAIL_HTML.replace('Service Commercial', 'Service Après-Vente')
    .replace(/info@eloflex\.fr/g, 'sav@eloflex.fr').replace('06&nbsp;87&nbsp;04&nbsp;69&nbsp;19', '07&nbsp;54&nbsp;37&nbsp;47&nbsp;40') });

// ── Parc de démo : showroom de Paris + dates de prêt souhaitées (rappel par mail) ──
require('./demo-showroom')(router, { db, sendBrevoMail, mailCharte: _mailCharte,
  signatureSav: () => SIGNATURE_EMAIL_HTML.replace('Service Commercial', 'Service Après-Vente')
    .replace(/info@eloflex\.fr/g, 'sav@eloflex.fr').replace('06&nbsp;87&nbsp;04&nbsp;69&nbsp;19', '07&nbsp;54&nbsp;37&nbsp;47&nbsp;40') });

// ── Inventaire mensuel par emplacement (Lagord / Paris / Stock SAV) → régularisation VosFactures ──
require('./inventaires')(router, { db, addAlerte });
// ── Confirmation de commande du distributeur (mail Outlook .msg / .eml, PDF, capture, texte) ──
require('./commande-confirmations')(router, { db });
// Retour d'un fauteuil : confirmation d'état par le distributeur (transferts, prêts)
require('./etat-retour')(router, { db, sendBrevoMail, signature: SIGNATURE_EMAIL_HTML });
require('./pret-retour')(router, { db });
require('./liens-fauteuil').monter(router, { db });
_secu.monterAdmin(router, { adminOnly });
require('./commandes-suede-po')(router, { db, adminOrOp, envoyerEmailPret, SIGNATURE_EMAIL_HTML: () => SIGNATURE_EMAIL_HTML });
// ── Transferts de stock Lagord → Paris (bon de transfert + stock Paris) ──
require('./stock-transferts')(router, { db });

// ── Espace distributeurs : lien magique, bon de commande de pièces depuis les éclatés ──
require('./espace-distributeurs').monterApi(router, {
  db, sendBrevoMail, addAlerte, requireAuth, mailCharte: _mailCharte, mailRecap: _mailRecap,
  signatureSav: () => SIGNATURE_EMAIL_HTML.replace('Service Commercial', 'Service Après-Vente')
    .replace(/info@eloflex\.fr/g, 'sav@eloflex.fr').replace('06&nbsp;87&nbsp;04&nbsp;69&nbsp;19', '07&nbsp;54&nbsp;37&nbsp;47&nbsp;40'),
});

// ── Retours démo (compte rendu de réception des fauteuils de démonstration) ──
require('./retours-demo')(router, {
  db, upload, savePhoto, getPhotoUrl, deleteFiles, sendBrevoMail,
  signatureSav: () => SIGNATURE_EMAIL_HTML.replace('Service Commercial', 'Service Après-Vente')
    .replace(/info@eloflex\.fr/g, 'sav@eloflex.fr').replace('06&nbsp;87&nbsp;04&nbsp;69&nbsp;19', '07&nbsp;54&nbsp;37&nbsp;47&nbsp;40'),
});

module.exports = router;
module.exports.executerTachesQuotidiennes = executerTachesQuotidiennes;
module.exports.envoyerSauvegardeHebdo = envoyerSauvegardeHebdo;
module.exports.SIGNATURE_EMAIL_HTML = SIGNATURE_EMAIL_HTML;
