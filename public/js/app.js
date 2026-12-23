// public/js/app.js v2

let STATE = { view:'dashboard', clientId:null, fauteuilId:null, q:'' };
let CMD_FILTERS = { annee:'', mois:'', statut:'', groupe:'', distributeur:'', q:'', type:'' };
let _cmdReqId = 0; // anti-race condition pour la recherche commandes
// Couleurs des options distributeur (fiche + contours clignotants sur la carte)
const OPT_PRIV_COUL = '#dc2626';   // Privilèges : rouge
const OPT_AVA_COUL  = '#eab308';   // Avantage : jaune
// Colonnes visibles en Suivi commandes (persistées en localStorage)
const CMD_COLS_DEFAULT = { num_annuel: false, paiement: false, facture: false, date_facture: false, demo_origine: false, edi: false, pays: false, retour: false, date_retour: false, notes: false };
// Merge stored prefs with defaults — nouvelles colonnes héritent de false si absentes du stockage
let CMD_COLS = { ...CMD_COLS_DEFAULT, ...JSON.parse(localStorage.getItem('sav_cmd_cols') || '{}') };
let CACHE = { catalogue:[], params:{} };
let TMP_PRODUITS = [];
let CURRENT_USER = null; // Chargé au démarrage via /api/auth/me

const fd  = d => { if(!d)return'—'; const[y,m,day]=d.split('-'); return`${day}/${m}/${y}`; };
// Formatage universel des numéros de téléphone → « 09 67 66 51 29 » (paires espacées).
// Gère 0967665129, 09.67.66.51.29, +33967665129, 0033967665129. Idempotent.
function fmtTel(v){
  if(v==null) return '';
  const raw=String(v).trim(); if(!raw) return '';
  let d=raw.replace(/[^\d+]/g,''); let plus=false;
  if(/^\+33/.test(d)) d='0'+d.slice(3);
  else if(/^0033/.test(d)) d='0'+d.slice(4);
  else if(d[0]==='+'){ plus=true; d=d.slice(1); }
  d=d.replace(/\D/g,''); if(!d) return raw;
  const pairs=d.match(/\d{1,2}/g)||[];
  return (plus?'+':'')+pairs.join(' ');
}
// Version pour l'attribut href="tel:" (chiffres + éventuel +).
function telHref(v){ return String(v==null?'':v).replace(/[^\d+]/g,''); }
window.fmtTel=fmtTel; window.telHref=telHref;
const moisLabel = ym => {
  const[y,m]=ym.split('-');
  const namesFr=['Jan','Fév','Mar','Avr','Mai','Juin','Juil','Aoû','Sep','Oct','Nov','Déc'];
  const namesEn=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const names=(typeof LANG!=='undefined'&&LANG==='en')?namesEn:namesFr;
  return `${names[parseInt(m,10)-1]} ${y.slice(2)}`;
};
const esc = s => String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
// Plusieurs adresses dans un même champ (« a@x.fr; b@y.fr », virgule, espace, « / », retour à la ligne) :
// un lien mailto par adresse, pour écrire à une seule d'entre elles.
function mailsListe(v){ return String(v||'').split(/[,;\s\/]+/).map(x=>x.trim().replace(/^[<(]+|[>).]+$/g,'')).filter(x=>/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)); }
function mailLiens(v, style, sep){
  const l = mailsListe(v); const st = style || 'color:var(--accent);text-decoration:none';
  if(!l.length) return esc(v||'');
  return l.map(m=>`<a href="mailto:${esc(m)}" style="${st}" title="${esc(m)}">${esc(m)}</a>`).join(sep || '<br>');
}
window.mailsListe = mailsListe; window.mailLiens = mailLiens;
// Classe couleur du badge d'intervention (les statuts sont stockés en français). Ouvert=bleu · Fermé=vert · Facturé=violet · En attente=orange.
const sc  = s => s==='Ouvert'?'ouvert':s==='Fermé'?'ferme':s==='Facturé'?'facture':s==='En attente'?'attente':'ouvert';
const $   = id => document.getElementById(id);
const gv  = id => ($( id)||{}).value||'';

// ── Rôle utilisateur ────────────────────────────────────────────────
// Filtre pays actif pour les admins globaux (persisté en localStorage)
let _PAYS_FILTRE = localStorage.getItem('sav_pays_filtre') || '';
function setPaysFiltre(pays){
  _PAYS_FILTRE = pays;
  if(pays) localStorage.setItem('sav_pays_filtre', pays);
  else localStorage.removeItem('sav_pays_filtre');
  renderTopbarPays();
  render();
}

const PAYS_LIST = [
  { code:'',          flag:'🌍', label:'Tous' },
  { code:'France',    flag:'🇫🇷', label:'France' },
  { code:'Sweden',    flag:'🇸🇪', label:'Suède' },
  { code:'UK',        flag:'🇬🇧', label:'UK' },
  { code:'Germany',   flag:'🇩🇪', label:'DE' },
  { code:'Spain',     flag:'🇪🇸', label:'ES' },
  { code:'Belgium',   flag:'🇧🇪', label:'BE' },
  { code:'Switzerland',flag:'🇨🇭',label:'CH' },
  { code:'Netherlands',flag:'🇳🇱',label:'NL' },
];

const isAdmin  = () => CURRENT_USER?.role === 'admin';

// Modules de l'application (dans l'ordre d'affichage)
// Identifiant de société Pennylane (pour construire les liens vers les fiches produit).
const PL_COMPANY_ID = '22996810';
// État de l'image dans la fiche article : undefined = inchangée · '' = suppression · data URL = nouvelle.
let _PIECE_IMG;
// Filtre de statut de la liste des interventions ('' = tous, '__arch__' = archivées).
let INTER_FILTRE = '';
const MODULES = [
  { key:'dashboard',     label:'Tableau de bord' },
  { key:'clients',       label:'Clients / Distributeurs' },
  { key:'carte',         label:'Carte distributeurs' },
  { key:'demandes',      label:"Demandes d'infos" },
  { key:'interventions', label:'Interventions SAV' },
  { key:'commandes',     label:'Suivi commandes' },
  { key:'commandes-tableur', label:'Test suivi commandes (tableur)' },
  { key:'devis',         label:'Devis en attente' },
  { key:'catalogue',     label:'Catalogue pièces' },
  { key:'inventaire',    label:'Inventaire mensuel' },
  { key:'eclates',       label:'Éclatés (schémas pièces)' },
  { key:'prets',         label:'Prêts' },
  { key:'parc-demo',     label:'Parc de démo' },
  { key:'retours-demo',  label:'Retours démo' },
  { key:'transferts',    label:'Transferts fauteuils' },
  { key:'commande-suede',label:'Commande Suède' },
  { key:'retours_suede', label:'Retours Suède' },
  { key:'discussions',   label:'Discussions' },
  { key:'rapports',      label:'Rapports & exports' },
  { key:'alertes',       label:'Alertes' },
  { key:'parametres',    label:'Paramètres' },
];

// Modules qui héritent d'un autre module si non défini explicitement
const PERM_FALLBACK = {
  'discussions': 'commandes',
  'carte':      'clients',       // Carte : par défaut, qui gère les clients voit/modifie la carte
  'devis':      'commandes',     // Devis hérite de commandes
  'dashboard':  'commandes',     // Tableau de bord toujours accessible si commandes
  'parc-demo':  'commandes',     // Parc démo : visible si accès au suivi commandes
  'retours-demo': 'commandes',
  'commandes-tableur': 'commandes', // Vue tableur : mêmes droits que le Suivi commandes   // Retours démo (comptes rendus de réception) : suivent le suivi commandes
  'commande-suede': 'commandes', // Commande Suède : suit le suivi commandes
  'eclates':    'catalogue',     // Éclatés : suivent le catalogue pièces
  'inventaire': 'catalogue',     // Inventaire : suit le catalogue pièces
  // Vues de détail (ouvertes via setView, absentes du menu) → module qui les gouverne.
  'client':     'clients',       // Fiche distributeur : accessible avec l'accès Clients
  'fauteuil':   'clients',       // Fiche fauteuil : idem
  // La vue « Retours Suède » s'appelle 'retours-suede' (tiret) côté menu/rendu, mais la
  // permission est stockée sous 'retours_suede' (underscore) → on fait le pont ici, sinon
  // aucun non-admin ne pourrait y accéder même avec le droit accordé.
  'retours-suede': 'retours_suede',
};

function hasAccess(module) {
  if (module === 'logs') return isAdmin() || hasAccess('dashboard'); // Journal d'activité : pas pour les accès restreints
  if (module === 'tarif') return hasAccess('eclates');                 // Tarif distributeurs : avec les éclatés
  if (isAdmin()) return true;
  const perms = CURRENT_USER?.permissions || {};
  let p = perms[module];
  // Si la clé n'existe pas (module ajouté après la création du compte)
  // → on utilise le module parent comme fallback
  if (p === undefined && PERM_FALLBACK[module]) {
    p = perms[PERM_FALLBACK[module]];
  }
  // Filet de sécurité : tolérer une variante tiret/underscore de la clé (ex. retours-suede ↔ retours_suede)
  if (p === undefined) {
    const alt = module.indexOf('-') >= 0 ? module.replace(/-/g, '_') : module.replace(/_/g, '-');
    if (alt !== module && perms[alt] !== undefined) p = perms[alt];
  }
  return p === 'write' || p === 'read';
}
function canWrite(module) {
  if (isAdmin()) return true;
  const perms = CURRENT_USER?.permissions || {};
  let p = perms[module];
  if (p === undefined && module === 'eclates') p = perms['catalogue'];
  return p === 'write';
}
// Droit d'écriture sur la carte : admin, ou permission 'carte'=write (repli 'clients').
function canWriteCarte() {
  if (isAdmin()) return true;
  const perms = CURRENT_USER?.permissions || {};
  let p = perms['carte'];
  if (p === undefined) p = perms['clients'];
  return p === 'write';
}
window.canWriteCarte = canWriteCarte;
// Rétrocompatibilité (générique sans module)
const isOp = () => isAdmin() || Object.values(CURRENT_USER?.permissions || {}).includes('write');

async function seDeconnecter(){
  if(!confirm(TR('Se déconnecter ?'))) return;
  const versEspace = estDistributeur();
  await fetch('/api/auth/logout', { method:'POST' });
  window.location.href = versEspace ? '/espace' : '/login';
}

function toast(msg,icon='ti-check',color=''){
  $('toast-area').innerHTML=`<div class="toast" style="${color?'background:'+color:''}">${icon?`<i class="ti ${icon}"></i>`:''} ${esc(msg)}</div>`;
  setTimeout(()=>{$('toast-area').innerHTML='';},3000);
}
function showModal(html){
  // Demande d'info ouverte « à côté de la carte » : la fenêtre s'affiche dans le panneau latéral de la carte
  if(window._diVersDock){ window._diVersDock=false; const dk=document.getElementById('di-dock'); if(dk){ dk.innerHTML=`<div class="modal dock-modal">${html}</div>`; diDockAfficher(true); return; } }
  $('modal-area').innerHTML=`<div class="modal-overlay"><div class="modal">${html}</div></div>`;
}
function closeModal(){
  const ma=$('modal-area');
  if(ma && ma.innerHTML.trim()){ ma.innerHTML=''; return; }
  if(typeof diDockOuvert==='function' && diDockOuvert()) diDockFermer();
}
// Fermeture des fenêtres uniquement via les boutons ou la touche Échap (jamais par un clic en dehors)
document.addEventListener('keydown', function(e){ if(e.key==='Escape'){ var ma=document.getElementById('modal-area'); if(ma && ma.innerHTML.trim()){ closeModal(); } } });

// ── Dark mode ─────────────────────────────────────────────────────
function toggleDark(){
  document.body.classList.toggle('dark');
  localStorage.setItem('dark', document.body.classList.contains('dark')?'1':'0');
  CACHE.params.mode_sombre = document.body.classList.contains('dark')?'1':'0';
  API.saveParametres({mode_sombre: CACHE.params.mode_sombre}).catch(()=>{});
}
if(localStorage.getItem('dark')==='1') document.body.classList.add('dark');

// ── Navigation (filtrée par rôle) ────────────────────────────────
const NAV_ROLES = {
  operateur:    ['dashboard','clients','interventions','commandes','catalogue','alertes','retours_suede','transferts'],
  consultation: ['dashboard'],
};

// Titres de sections du menu et boutons du bas : traduits selon la langue de l'interface
const _MENU_EN = { 'Principal':'Main', 'Distributeurs':'Dealers', 'Ressources':'Resources', 'Rapports':'Reports', 'Système':'System',
  "Logs d'activité":'Activity log', 'Mode sombre':'Dark mode', 'Espace distributeur':'Dealer area' };
function traduireMenu(){
  const en = (typeof LANG!=='undefined' && LANG!=='fr');
  document.querySelectorAll('[data-fr]').forEach(el=>{ const fr=el.dataset.fr; el.textContent = en ? (_MENU_EN[fr]||fr) : fr; });
}
window.traduireMenu = traduireMenu;
function appliquerNavRole(){
  if(!CURRENT_USER) return;
  traduireMenu();
  document.querySelectorAll('.nav-item[data-view]').forEach(n => {
    n.style.display = hasAccess(n.dataset.view) ? '' : 'none';
  });
  // Journal d'activité : réservé aux comptes ayant accès au suivi (pas aux accès « éclatés uniquement »)
  const bl=document.getElementById('btn-logs'); if(bl) bl.style.display = (isAdmin() || hasAccess('dashboard')) ? '' : 'none';
  // Titres de section sans aucun module visible : masqués
  document.querySelectorAll('.nav-section .nav-label').forEach(lb => {
    let el = lb.nextElementSibling, vis = false;
    while (el && !el.classList.contains('nav-label')) { if (el.classList.contains('nav-item') && el.style.display !== 'none') { vis = true; break; } el = el.nextElementSibling; }
    lb.style.display = vis ? '' : 'none';
  });
  const userZone = $('user-zone');
  if(userZone) userZone.innerHTML = `
    <span style="font-size:12px;color:var(--text2);flex:1">${esc(CURRENT_USER.nom)}</span>
    ${CURRENT_USER.pays?`<span style="font-size:12px;padding:2px 7px;border-radius:10px;background:var(--accent-soft,rgba(59,130,246,.12));color:var(--accent);font-weight:600">${esc(CURRENT_USER.pays)}</span>`:''}
    <div id="pays-switcher" style="display:flex"></div>
    <button class="btn sm" onclick="seDeconnecter()" title="${TR("Se déconnecter")}" style="padding:4px 8px"><i class="ti ti-logout"></i></button>`;
  // Espace distributeur : interface réduite aux éclatés (pas d'alertes, ni de journal)
  if(CURRENT_USER.role==='distributeur'){
    ['btn-alertes','btn-logs'].forEach(id=>{ const el=document.getElementById(id); if(el) el.style.display='none'; });
    const lg=document.querySelector('.sidebar .logo, .sidebar-logo, .logo'); if(lg && !lg.dataset.esp){ lg.dataset.esp='1'; lg.insertAdjacentHTML('beforeend','<div data-fr="Espace distributeur" style="font-size:11px;font-weight:600;color:var(--text3);margin-top:2px">Espace distributeur</div>'); }
  }
}
const estDistributeur = () => !!(CURRENT_USER && CURRENT_USER.role==='distributeur');
window.estDistributeur = estDistributeur;
// Donner un accès PERMANENT à l'espace distributeur : une adresse de la fiche, une langue.
// Le lien envoyé ne périme pas ; l'accès reste ouvert jusqu'à sa résiliation (bloc « Accès espace distributeur » de la fiche).
async function inviterEspaceDistributeur(id){
  let cl; try{ cl = await API.client(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const mails = mailsListe(cl.email);
  if(!mails.length){ toast(TR('Aucune adresse e-mail valide dans la fiche'),'ti-alert-circle','var(--danger)'); return; }
  let acces=[]; try{ acces = await API.get('/espace/acces?client_id='+id); }catch(_){}
  const actifs = new Set(acces.filter(a=>a.actif).map(a=>a.email.toLowerCase()));
  const premier = mails.find(m=>!actifs.has(m.toLowerCase())) || mails[0];
  showModal(`<div class="modal-header"><i class="ti ti-building-store" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Accès à l’espace distributeur')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="margin:0 0 10px">${TR('Le distributeur reçoit un lien personnel')} <b>${TR('permanent')}</b> ${TR('(éclatés + demande de devis de pièces). Il le garde en favori : plus de nouvelle demande à chaque connexion. L’accès reste ouvert jusqu’à ce que vous le résiliiez depuis cette fiche.')}</p>
      <label class="form-label">${TR('Adresse e-mail')} — ${esc(cl.nom)}</label>
      <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:12px">${mails.map(m=>`<label style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:0.5px solid var(--border);border-radius:8px;cursor:pointer">
        <input type="radio" name="esp-inv-mail" value="${esc(m)}" ${m===premier?'checked':''}> <span class="mono">${esc(m)}</span>
        ${actifs.has(m.toLowerCase())?`<span class="badge g" style="margin-left:auto;font-size:11px"><i class="ti ti-key"></i> ${TR('accès déjà actif')}</span>`:''}</label>`).join('')}</div>
      <label class="form-label">${TR('Langue du distributeur')}</label>
      <select class="form-input" id="esp-inv-lg" style="max-width:220px">${Object.keys(_LG_ESP).map(k=>`<option value="${k}">${_LG_ESP[k]}</option>`).join('')}</select>
    </div>
    <div class="modal-footer">
      <button class="btn" onclick="closeModal()">${TR('Annuler')}</button>
      <button class="btn" onclick="inviterEspaceGo(${id},true)" title="${TR('Si les e-mails n’arrivent pas chez lui : vous lui transmettez le lien vous-même')}"><i class="ti ti-link"></i>${TR('Obtenir le lien sans e-mail')}</button>
      <button class="btn primary" onclick="inviterEspaceGo(${id},false)"><i class="ti ti-mail-forward"></i>${TR('Envoyer le lien par e-mail')}</button>
    </div>`);
}
window.inviterEspaceDistributeur = inviterEspaceDistributeur;
async function inviterEspaceGo(id, sansMail){
  const r0 = document.querySelector('input[name="esp-inv-mail"]:checked'); if(!r0) return;
  try{
    const r = await API.post(`/espace/inviter/${id}`, { email: r0.value, langue: gv('esp-inv-lg')||'fr', sans_mail: !!sansMail });
    afficherLienEspace(r, sansMail ? TR('Lien d’accès permanent de') : TR('Accès ouvert : lien permanent envoyé par e-mail à'));
    espAccesFiche(id);
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.inviterEspaceGo = inviterEspaceGo;
// Bloc « Accès espace distributeur » de la fiche : adresses ayant un accès, résiliation
async function espAccesFiche(cid){
  const z = document.getElementById('esp-acces-fiche-'+cid); if(!z) return;
  let l=[]; try{ l = await API.get('/espace/acces?client_id='+cid); }catch(_){ return; }
  if(!l.length){ z.innerHTML=''; return; }
  const fdt = d => d ? new Date(d).toLocaleDateString('fr-FR') : '';
  z.innerHTML = `<div style="border:0.5px solid var(--border);border-radius:10px;padding:8px 12px">
    <div style="font-size:12px;font-weight:700;color:var(--text2);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px"><i class="ti ti-key"></i> ${TR('Accès espace distributeur')}</div>
    ${l.map(a=>`<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 0;border-top:0.5px solid var(--border)">
      <div style="flex:1;min-width:200px"><span class="mono" style="font-size:13px">${esc(a.email)}</span>
        ${a.actif?`<span class="badge g" style="font-size:11px;margin-left:4px">${TR('Actif')}</span>`:`<span class="badge" style="font-size:11px;margin-left:4px;background:#f3f4f6;color:#6b7280">${TR('Résilié')}</span>`}
        <div style="font-size:12px;color:var(--text3)">${a.actif
          ? [TR('ouvert le')+' '+fdt(a.created_at)+(a.cree_par?' '+TR('par')+' '+esc(a.cree_par):''), a.derniere_connexion?TR('dernière connexion')+' '+fdt(a.derniere_connexion)+' ('+(a.nb_connexions||0)+')':TR('jamais connecté'), _LG_ESP[a.langue]||''].filter(Boolean).join(' · ')
          : TR('résilié le')+' '+fdt(a.resilie_at)+(a.resilie_par?' '+TR('par')+' '+esc(a.resilie_par):'')}</div></div>
      ${a.actif?`<button class="btn sm" onclick="espAccesLien(${a.id},false)" title="${TR('Afficher et copier le lien permanent')}"><i class="ti ti-link"></i></button>
        <button class="btn sm" onclick="espAccesLien(${a.id},true)" title="${TR('Renvoyer le lien par e-mail')}"><i class="ti ti-mail-forward"></i></button>
        <button class="btn sm" style="color:var(--danger)" onclick="espAccesResilier(${a.id},${cid})"><i class="ti ti-lock"></i>${TR('Résilier')}</button>`
      :`<button class="btn sm" onclick="espAccesReactiver(${a.id},${cid})" title="${TR('Rouvre l’accès avec un nouveau lien (l’ancien reste inutilisable)')}"><i class="ti ti-lock-open"></i>${TR('Réactiver')}</button>`}
    </div>`).join('')}</div>`;
}
window.espAccesFiche = espAccesFiche;
async function espAccesLien(id, envoyer){
  try{ const r = await API.post(`/espace/acces/${id}/lien`, { envoyer: !!envoyer });
    if(envoyer) toast(TR('Lien renvoyé à')+' '+r.email,'ti-mail-check','var(--success)'); else afficherLienEspace(r, TR('Lien d’accès permanent de'));
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.espAccesLien = espAccesLien;
async function espAccesResilier(id, cid){
  if(!confirm(TR('Résilier cet accès ? Le distributeur est déconnecté immédiatement et son lien ne fonctionne plus.'))) return;
  try{ await API.post(`/espace/acces/${id}/resilier`, {}); toast(TR('Accès résilié'),'ti-lock','var(--success)');
    if(cid) espAccesFiche(cid); if(document.getElementById('esp-acces-liste')) espAccesListe(); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.espAccesResilier = espAccesResilier;
async function espAccesReactiver(id, cid){
  if(!confirm(TR('Réactiver cet accès ? Un nouveau lien permanent sera envoyé par e-mail au distributeur.'))) return;
  try{ const r = await API.post(`/espace/acces/${id}/reactiver`, { envoyer:true }); toast(TR('Accès réactivé, lien envoyé à')+' '+r.email,'ti-lock-open','var(--success)');
    if(cid) espAccesFiche(cid); if(document.getElementById('esp-acces-liste')) espAccesListe(); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.espAccesReactiver = espAccesReactiver;
// Liste de tous les accès actifs (depuis Clients / Distributeurs)
async function espAccesListe(){
  let l=[]; try{ l = await API.get('/espace/acces'); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const fdt = d => d ? new Date(d).toLocaleDateString('fr-FR') : '—';
  const html = `<div class="modal-header"><i class="ti ti-key" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Accès actifs — espace distributeur')} (${l.length})</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" id="esp-acces-liste">${l.length?`<div class="table-wrap"><table class="t"><thead><tr><th>${TR('Distributeur')}</th><th>${TR('E-mail')}</th><th>${TR('Ouvert le')}</th><th>${TR('Dernière connexion')}</th><th></th></tr></thead><tbody>
      ${l.map(a=>`<tr><td><a href="#" onclick="event.preventDefault();closeModal();setView('client',{clientId:${a.client_id}})">${esc(a.client_nom||'—')}</a></td><td class="mono" style="font-size:12.5px">${esc(a.email)}</td>
        <td>${fdt(a.created_at)}</td><td>${a.derniere_connexion?fdt(a.derniere_connexion)+` <span style="color:var(--text3)">(${a.nb_connexions||0})</span>`:`<span style="color:var(--text3)">${TR('jamais')}</span>`}</td>
        <td style="white-space:nowrap;text-align:right"><button class="btn sm" onclick="espAccesLien(${a.id},false)" title="${TR('Lien permanent')}"><i class="ti ti-link"></i></button>
          <button class="btn sm" style="color:var(--danger)" onclick="espAccesResilier(${a.id})"><i class="ti ti-lock"></i>${TR('Résilier')}</button></td></tr>`).join('')}
      </tbody></table></div>`:`<div class="empty"><i class="ti ti-key-off"></i>${TR('Aucun accès actif.')}</div>`}</div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Fermer')}</button></div>`;
  if(document.getElementById('esp-acces-liste')){ closeModal(); }
  showModal(html);
  const mo=document.querySelector('.modal'); if(mo){ mo.style.maxWidth='900px'; mo.style.width='94vw'; }
}
window.espAccesListe = espAccesListe;

function setView(v, extra={}){
  if(!hasAccess(v)) return;
  // Bon de commande Suède en cours de saisie, pas enregistré : on prévient avant de quitter
  if(!extra.garderPO && typeof csNonEnregistre === 'function' && csNonEnregistre() && document.getElementById('cs-lignes')
     && !confirm(TR('Le bon de commande Suède n’est pas enregistré : quitter quand même ? (il sera perdu)'))) return;
  // Réinitialiser les recherches locales quand on change de vue
  if(v !== 'clients')   window._clientsQ = '';
  if(v !== 'client' && v !== 'carte') window._CARTE_RETOUR = null;   // « Retour à la carte » : seulement en revenant directement de la fiche
  if(v !== 'catalogue') { STATE.q = ''; }
  if(!extra.garderPO && window._CSPO) { window._CSPO.vue = 'liste'; window._CSPO.id = null; window._CSPO.cs = null; }
  // Suivi commandes : on repart d'une recherche vierge à chaque entrée dans la vue.
  // Un appelant peut pré-remplir un filtre via extra (ex. depuis le Parc de démo).
  if(v === 'commandes'){
    CMD_FILTERS = { annee:'', mois:'', statut:'', groupe:'', distributeur:'', q:'', type:'' };
    if(extra.q!=null)            CMD_FILTERS.q = extra.q;
    if(extra.statut!=null)       CMD_FILTERS.statut = extra.statut;
    if(extra.distributeur!=null) CMD_FILTERS.distributeur = extra.distributeur;
    if(extra.groupe!=null)       CMD_FILTERS.groupe = extra.groupe;
    if(extra.type!=null)         CMD_FILTERS.type = extra.type;
  }
  STATE={view:v, clientId:extra.clientId||null, fauteuilId:extra.fauteuilId||null, q:''};
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active', n.dataset.view===v));
  render();
}
document.querySelectorAll('.nav-item').forEach(n=>n.addEventListener('click',()=>setView(n.dataset.view)));


async function render(){
  const ttl=$('topbar-title'),c=$('content'),a=$('topbar-actions');
  a.innerHTML='';
  c.innerHTML=`<div class="empty" style="padding-top:60px"><i class="ti ti-loader-2" style="font-size:29px;display:block;margin-bottom:8px"></i>${t('msg_chargement')}</div>`;
  try{
    if(STATE.view==='dashboard')     await renderDashboard(ttl,c,a);
    else if(STATE.view==='clients')  await renderClients(ttl,c,a);
    else if(STATE.view==='demandes') await renderDemandes(ttl,c,a);
    else if(STATE.view==='client')   await renderClient(ttl,c,a);
    else if(STATE.view==='devis')    await renderDevis(ttl,c,a);
    else if(STATE.view==='fauteuil') await renderFauteuil(ttl,c,a);
    else if(STATE.view==='interventions') await renderInterventions(ttl,c,a);
    else if(STATE.view==='expeditions')   await renderExpeditions(ttl,c,a);
    else if(STATE.view==='commandes')     await renderCommandes(ttl,c,a);
    else if(STATE.view==='commandes-tableur') await renderCommandesTableur(ttl,c,a);
    else if(STATE.view==='catalogue')     await renderCatalogue(ttl,c,a);
    else if(STATE.view==='inventaire')    await renderInventaire(ttl,c,a);
    else if(STATE.view==='eclates')       await renderEclates(ttl,c,a);
    else if(STATE.view==='tarif')         await renderTarif(ttl,c,a);
    else if(STATE.view==='commande-suede') await renderCommandeSuede(ttl,c,a);
    else if(STATE.view==='rapports')      await renderRapports(ttl,c,a);
    else if(STATE.view==='alertes')       await renderAlertes(ttl,c,a);
    else if(STATE.view==='carte')         { renderCarte(ttl,c,a); return; }
  else if(STATE.view==='discussions')   {
    localStorage.setItem('sav_discussions_seen', Date.now());
    localStorage.setItem('sav_fil_seen', Date.now());
    const badge = document.getElementById('discussions-badge');
    if(badge) badge.style.display='none';
    renderDiscussions(ttl,c,a); return;
  }
    else if(STATE.view==='parametres')    await renderParametres(ttl,c,a);
    else if(STATE.view==='retours-suede')  await renderRetoursSuede(ttl,c,a);
    else if(STATE.view==='transferts')     await renderTransferts(ttl,c,a);
    else if(STATE.view==='parc-demo')       await renderParcDemo(ttl,c,a);
    else if(STATE.view==='retours-demo')    await renderRetoursDemo(ttl,c,a);
    else if(STATE.view==='prets')          await renderPrets(ttl,c,a);
    else if(STATE.view==='logs')           await renderLogs(ttl,c,a);
  }catch(e){c.innerHTML=`<div class="empty"><i class="ti ti-alert-circle"></i>Erreur : ${esc(e.message)}</div>`;}
}

// ── Badges ────────────────────────────────────────────────────────
async function refreshDiscussionsBadge(){
  try {
    const me = CURRENT_USER ? CURRENT_USER.id : null;
    const seenNotes = parseInt(localStorage.getItem('sav_discussions_seen')||'0');
    const seenFil   = parseInt(localStorage.getItem('sav_fil_seen')||'0');
    let count = 0;
    // Nouveaux messages/réponses du fil d'équipe
    try {
      const fil = await fetch('/api/discussions/fil?archived=0').then(r => r.ok ? r.json() : []);
      (Array.isArray(fil) ? fil : []).forEach(m => {
        if (new Date(m.created_at).getTime() > seenFil && m.user_id !== me) count++;
        (m.replies || []).forEach(rp => { if (new Date(rp.created_at).getTime() > seenFil && rp.user_id !== me) count++; });
      });
    } catch(_) {}
    // Nouvelles notes de commandes
    try {
      const notes = await API.notesRecent(30);
      count += notes.filter(n => new Date(n.created_at).getTime() > seenNotes && n.user_id !== me).length;
    } catch(_) {}
    const badge = document.getElementById('discussions-badge');
    if (badge) {
      if (count > 0) { badge.textContent = count > 99 ? '99+' : count; badge.style.display = ''; }
      else badge.style.display = 'none';
    }
  } catch(_) {}
}

async function refreshBadges(){
  try{
    const[alertes,cat]=await Promise.all([API.alertes(),API.catalogue()]);
    const nb=alertes.length;
    const bdot=$('badge-alertes'); if(bdot){bdot.style.display=nb>0?'block':'none';}
    const bstock=$('badge-stock'); const nbs=cat.filter(p=>p.stock_actif!==false && p.stock<=p.stock_alerte).length;
    if(bstock){bstock.style.display=nbs>0?'inline-flex':'none';bstock.textContent=nbs;}
  }catch(e){}
}

// ── LOGS / JOURNAL D'ACTIVITÉ (accessible à tous) ────────────────
let _LOGS_F = { q:'', module:'', action:'' };
function _logModLabel(k){ const m=MODULES.find(x=>x.key===k); return m?m.label:(k||'—'); }
function _logActionBadge(a){
  const map={ 'Ajout':'g', 'Modification':'attente', 'Suppression':'urgent' };
  const ic ={ 'Ajout':'ti-plus', 'Modification':'ti-edit', 'Suppression':'ti-trash' };
  return `<span class="badge ${map[a]||''}"><i class="ti ${ic[a]||'ti-point'}"></i> ${esc(a||'—')}</span>`;
}
function _logDate(v){
  if(!v) return '—';
  const s=String(v); const d=s.slice(0,10).split('-'); const h=s.slice(11,16);
  return d.length===3 ? `${d[2]}/${d[1]}/${d[0]}${h?' '+h:''}` : s.slice(0,16).replace('T',' ');
}
async function renderLogs(ttl,c,a){
  ttl.textContent=TR("Logs d'activité");
  a.innerHTML=`<button class="btn sm" onclick="chargerLogs()"><i class="ti ti-refresh"></i>${TR('Actualiser')}</button>`;
  c.innerHTML=`
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center">
      <input class="form-input" id="logs-q" placeholder="${TR('Rechercher (utilisateur…)')}" value="${esc(_LOGS_F.q)}" style="max-width:240px;padding:10px 12px" oninput="_LOGS_F.q=this.value;clearTimeout(window._logT);window._logT=setTimeout(chargerLogs,300)">
      <select class="form-input" id="logs-module" style="width:auto;padding:10px 12px" onchange="_LOGS_F.module=this.value;chargerLogs()">
        <option value="">${TR('Tous les modules')}</option>
        ${MODULES.map(m=>`<option value="${m.key}" ${_LOGS_F.module===m.key?'selected':''}>${esc(m.label)}</option>`).join('')}
      </select>
      <select class="form-input" id="logs-action" style="width:auto;padding:10px 12px" onchange="_LOGS_F.action=this.value;chargerLogs()">
        <option value="">${TR('Toutes les actions')}</option>
        <option value="Ajout" ${_LOGS_F.action==='Ajout'?'selected':''}>${TR('Ajout')}</option>
        <option value="Modification" ${_LOGS_F.action==='Modification'?'selected':''}>${TR('Modification')}</option>
        <option value="Suppression" ${_LOGS_F.action==='Suppression'?'selected':''}>${TR('Suppression')}</option>
      </select>
    </div>
    <div id="logs-body"><div style="color:var(--text2);font-size:14px;padding:20px 0">${t('msg_chargement')}</div></div>`;
  chargerLogs();
}
async function chargerLogs(){
  const el=document.getElementById('logs-body'); if(!el) return;
  let rows=[]; try{ rows=await API.logs({ q:_LOGS_F.q, module:_LOGS_F.module, action:_LOGS_F.action, limit:300 }); }
  catch(e){ el.innerHTML=`<div class="empty"><i class="ti ti-alert-circle"></i>Erreur : ${esc(e.message)}</div>`; return; }
  if(!rows.length){ el.innerHTML=`<div class="empty"><i class="ti ti-history"></i>${TR('Aucune activité enregistrée.')}</div>`; return; }
  el.innerHTML=`<div class="table-wrap"><table class="t">
    <thead><tr>
      <th style="white-space:nowrap">${TR('Date / heure')}</th>
      <th>${TR('Utilisateur')}</th>
      <th>${TR('Action')}</th>
      <th>${TR('Module')}</th>
      <th>${TR('Référence')}</th>
    </tr></thead>
    <tbody>${rows.map(l=>`<tr>
      <td style="white-space:nowrap;font-size:13px;color:var(--text2)">${_logDate(l.created_at)}</td>
      <td style="font-weight:600">${esc(l.user_nom||'—')}</td>
      <td>${_logActionBadge(l.action)}</td>
      <td>${esc(_logModLabel(l.module))}</td>
      <td style="font-size:13px;color:var(--text3)">${l.cible_id?('#'+esc(l.cible_id)):''} <span class="mono" style="font-size:12px">${esc(l.chemin||'')}</span></td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}
window.renderLogs=renderLogs; window.chargerLogs=chargerLogs;

// ── DASHBOARD ────────────────────────────────────────────────────

async function renderDashboard(ttl,c,a){
  ttl.textContent=t('nav_dashboard');
  const auj=new Date().toLocaleDateString('fr-FR',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  c.innerHTML=`
    <div style="font-size:13px;color:var(--text3);margin:-4px 0 12px">${auj.charAt(0).toUpperCase()+auj.slice(1)} — ${TR('ce qui demande une action aujourd’hui')}</div>
    <div class="quick-search-bar">
      <div style="position:relative;flex:1;max-width:560px">
        <i class="ti ti-search" style="position:absolute;left:10px;top:50%;transform:translateY(-50%);color:var(--text3);font-size:17px;pointer-events:none"></i>
        <input class="form-input" id="qs-input" placeholder="${t('qs_placeholder')}"
          style="padding-left:34px;font-size:15px;border-radius:10px"
          oninput="quickSearch(this.value)"
          onkeydown="if(event.key==='Escape'){this.value='';clearQuickSearch();}">
        <div id="qs-results" class="qs-results" style="display:none"></div>
      </div>
    </div>
    <div style="font-size:12.5px;font-weight:700;color:var(--text2);text-transform:uppercase;letter-spacing:.05em;margin:4px 0 8px">${TR('À traiter')}</div>
    <div id="dash-tuiles" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px;margin-bottom:16px"><div style="font-size:13px;color:var(--text3)">${t('msg_chargement')}</div></div>
    ${hasAccess('commandes')?`<div class="card" style="margin-bottom:14px">
      <div class="section-title"><i class="ti ti-clipboard-list"></i>${TR('Commandes')} ${new Date().getFullYear()}
        <button class="btn sm" style="margin-left:auto" onclick="setView('commandes')"><i class="ti ti-arrow-right"></i>${t('cmd_voir_tout')||'Voir toutes les commandes'}</button>
      </div>
      <div id="dash-commandes">${t('msg_chargement')}</div>
    </div>`:''}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:14px">
      ${hasAccess('demandes')?`<div class="card">
        <div class="section-title"><i class="ti ti-address-book"></i>${t('db_dernieres_demandes')||"Dernières demandes d'informations"}
          <button class="btn sm" style="margin-left:auto" onclick="setView('demandes')"><i class="ti ti-arrow-right"></i>${TR('Voir tout')}</button>
        </div>
        <div id="dash-demandes-info">${t('msg_chargement')}</div>
      </div>`:''}
      ${hasAccess('commande-suede')?`<div class="card" id="dash-suede-card">
        <div class="section-title"><i class="ti ti-truck-delivery"></i>${TR('Commandes Suède en cours')}
          <button class="btn sm" style="margin-left:auto" onclick="setView('commande-suede')"><i class="ti ti-arrow-right"></i>${TR('Voir tout')}</button>
        </div>
        <div id="dash-suede">${t('msg_chargement')}</div>
      </div>`:''}
    </div>
    <div class="card" id="dash-transferts-card" style="margin-top:14px;display:none">
      <div class="section-title"><i class="ti ti-arrows-exchange"></i>${t('transferts_en_cours')}
        <button class="btn sm" style="margin-left:auto" onclick="setView('transferts')"><i class="ti ti-arrow-right"></i>${t('transferts_voir_tout')}</button>
      </div>
      <div id="dash-transferts"></div>
    </div>`;
  chargerTuilesDashboard();
  if(hasAccess('commandes')) chargerCommandesDashboard();
  if(hasAccess('demandes')) chargerDemandesInfoDashboard();
  chargerTransfertsDashboard();
}

// Tuiles « À traiter » : un chiffre actionnable par module, clic = liste filtrée
async function chargerTuilesDashboard(){
  const el=document.getElementById('dash-tuiles'); if(!el) return;
  const annee=new Date().getFullYear(), ok=v=>v&&v.status==='fulfilled'?v.value:null;
  const [cmdS, diS, res, demos, st] = await Promise.allSettled([
    hasAccess('commandes')?API.commandesStats(annee):Promise.resolve(null),
    hasAccess('demandes')?API.demandesInfoStats():Promise.resolve(null),
    API.dashboardResume(),
    hasAccess('parc-demo')?API.demosSuivi():Promise.resolve(null),
    hasAccess('interventions')?API.stats():Promise.resolve(null)
  ]);
  const cs=ok(cmdS), ds=ok(diS), r=ok(res)||{}, dm=ok(demos), s=(ok(st)||{}).stats;
  const T=[];
  const tuile=(n,coul,titre,sous,action)=>T.push({n,coul,titre,sous,action});
  if(cs){
    tuile(cs.impaye||0,'#dc2626',TR('Commandes impayées'),TR('clic = liste filtrée « Impayé »'),"setView('commandes',{statut:'Impayé'})");
    tuile(cs.a_preparer||0,'#d97706',TR('Commandes à préparer'),(cs.en_preparation||0)+' '+TR('en préparation'),"setView('commandes',{statut:'À préparer'})");
  }
  if(ds) tuile(ds.relances_a_faire||0,'#2563eb',TR('Relances demandes d’info'),(ds.relances_mail||0)+' '+TR('mail')+' · '+(ds.relances_tel||0)+' '+TR('téléphone'),"DI_RELANCE_ONLY=true;DI_STATUT_FILTRE=new Set();DEMANDES_VUE='distrib';setView('demandes')");
  if(r.prets) tuile(r.prets.retour_depasse||0,'#dc2626',TR('Prêts : retour dépassé'),(r.prets.en_cours||0)+' '+TR('en cours')+' · '+(r.prets.a_signer||0)+' '+TR('bon(s) à signer'),"setView('prets')");
  if(dm){ const dues=(dm||[]).filter(d=>d.du); tuile(dues.length,'#d97706',TR('Démos à suivre'),dues.length?esc(dues.slice(0,2).map(d=>d.client_nom||d.distributeur_nom||'').join(' · '))+(dues.length>2?' …':''):TR('rappel échu'),"setView('alertes')"); }
  if(r.suede){ const q=r.suede; const n=(q.a_valider||0)+(q.a_envoyer||0)+(q.en_attente||0);
    tuile(n,'#7c3aed',TR('Commandes Suède'),[q.a_valider?q.a_valider+' '+TR('à valider'):null,q.a_envoyer?q.a_envoyer+' '+TR('à envoyer'):null,q.en_attente?q.en_attente+' '+TR('en attente de livraison'):null].filter(Boolean).join(' · ')||TR('aucune en cours'),"setView('commande-suede')"); }
  if(s) tuile(s.ouvert||0,'#16a34a',TR('Interventions SAV ouvertes'),(s.nb_interventions||0)+' '+TR('au total'),"setView('interventions')");
  if(r.stock && !r.stock.erreur) tuile((r.stock.rupture||0)+(r.stock.faible||0),'#64748b',TR('Pièces à recommander'),(r.stock.rupture||0)+' '+TR('à zéro')+' · '+(r.stock.faible||0)+' '+TR('sous le seuil')+' — '+TR('vendues ces 6 mois'),"setView('catalogue')");
  if(!T.length){ el.innerHTML=''; return; }
  el.innerHTML=T.map(x=>{ const vide=!x.n; const c=vide?'#cbd5e1':x.coul;
    return `<div class="stat-card" onclick="${x.action}" style="cursor:pointer;position:relative;border-left:4px solid ${c};padding:12px 14px;${vide?'opacity:.6':''}" title="${esc(x.titre)}">
      <i class="ti ti-arrow-right" style="position:absolute;right:12px;top:12px;color:var(--text3)"></i>
      <div style="font-size:28px;font-weight:800;line-height:1.1;color:${vide?'var(--text3)':x.coul}">${x.n}</div>
      <div style="font-size:13.5px;font-weight:600;color:var(--text)">${x.titre}</div>
      <div style="font-size:12px;color:var(--text3);margin-top:2px">${vide?TR('Rien à traiter'):x.sous}</div>
    </div>`; }).join('');
  // Bloc « Commandes Suède en cours »
  const sb=document.getElementById('dash-suede');
  if(sb){
    const L=(r.suede&&r.suede.liste)||[];
    if(!L.length){ sb.innerHTML=`<div style="font-size:13px;color:var(--text3);padding:6px 0">${TR('Aucune commande en cours.')}</div>`; }
    else sb.innerHTML=`<div class="table-wrap"><table class="t"><thead><tr><th>N°</th><th>${TR('Livrer à')}</th><th>${TR('Étape')}</th><th>${TR('Suivi')}</th></tr></thead>
      <tbody>${L.map(x=>{ const lien=lienSuiviColis(x.transporteur,x.num_suivi);
        return `<tr style="cursor:pointer" onclick="${x.etape?`window._CSPO=Object.assign(window._CSPO||{},{vue:'edition',id:${x.id},cs:null,modifie:false});setView('commande-suede',{garderPO:true})`:`setView('commande-suede')`}">
        <td class="mono" style="font-weight:600">${esc(x.numero_bc)}</td><td>${esc(x.livraison_nom||'—')}</td>
        <td>${typeof csBadgeEtape==='function'?csBadgeEtape(x):esc(x.statut||'')}</td>
        <td class="mono" style="font-size:12px">${x.num_suivi?(lien?`<a href="${lien}" target="_blank" rel="noopener" onclick="event.stopPropagation()" style="color:var(--accent)">${esc(x.num_suivi)}</a>`:esc(x.num_suivi))+(x.transporteur?' · '+esc(x.transporteur):''):'—'}</td></tr>`; }).join('')}</tbody></table></div>`;
  }
}
window.chargerTuilesDashboard = chargerTuilesDashboard;

async function chargerDemandesInfoDashboard(){
  const el=document.getElementById('dash-demandes-info'); if(!el) return;
  let rows=[]; try{ rows=await API.demandesInfo({limit:60}); }catch(e){ el.innerHTML=`<div style="font-size:13px;color:var(--danger);padding:6px 0">Erreur : ${esc(e.message)}</div>`; return; }
  rows=(rows||[]).filter(d=>!d.essai_interne).sort((a,b)=>(b.id||0)-(a.id||0)).slice(0,6);
  if(!rows.length){ el.innerHTML=`<div style="font-size:13px;color:var(--text3);padding:6px 0">${TR('Aucune demande.')}</div>`; return; }
  el.innerHTML=`<div class="table-wrap"><table class="t">
      <thead><tr><th>${TR('Date')}</th><th>${TR('Patient')}</th><th>${TR('Distributeur')}</th><th>${TR('Statut')}</th></tr></thead>
      <tbody>${rows.map(d=>`<tr style="cursor:pointer" onclick="setView('demandes')">
        <td style="white-space:nowrap">${_dfd(d.date_transmission)}</td>
        <td>${esc(d.nom||'')}${d.ville?`<span style="color:var(--text3)"> — ${esc(d.ville)}</span>`:''}</td>
        <td>${esc(d.client_nom_actuel||d.distributeur_nom||'—')}</td>
        <td>${diBadge(d.statut)}</td>
      </tr>`).join('')}</tbody>
    </table></div>`;
}
window.chargerDemandesInfoDashboard = chargerDemandesInfoDashboard;

async function chargerDemosDashboard(){
  const el=document.getElementById('dash-demos'); if(!el) return;
  try{
    const demos=await API.demosSuivi();
    const dues=(demos||[]).filter(d=>d.du);
    if(!dues.length){ el.innerHTML=''; return; }
    el.innerHTML=`<div class="card" style="margin-bottom:14px;border-left:4px solid var(--warning)">
      <div class="section-title"><i class="ti ti-wheelchair"></i> ${dues.length} démo(s) à suivre (rappel échu)
        <button class="btn sm" style="margin-left:auto" onclick="setView('alertes')"><i class="ti ti-arrow-right"></i>Traiter</button>
      </div>
      <div style="font-size:13px;color:var(--text2)">${dues.slice(0,6).map(d=>esc((d.client_nom||d.distributeur_nom||'')+' — '+(d.modele||'')+(d.num_serie?' ('+d.num_serie+')':''))).join(' · ')}${dues.length>6?' …':''}</div>
    </div>`;
  }catch(_){ el.innerHTML=''; }
}

async function chargerCommandesDashboard(){
  const el=document.getElementById('dash-commandes');
  if(!el) return;
  // Masquer la carte si l'utilisateur a ce module en "Masquée"
  if(!isAdmin() && !hasAccess('commandes')){
    el.closest('.card')?.remove(); return;
  }
  const anneeEnCours = new Date().getFullYear();
  try{
    const [stats, res] = await Promise.all([
      API.commandesStats(anneeEnCours),
      API.commandes({ per_page: 8 })
    ]);
    const list = res.rows||[];
    const etape=(lib,n,statut,coul,fond)=>`<div onclick="setView('commandes',{statut:'${statut}'})" title="${TR('Voir les commandes')} « ${lib} »" style="flex:1;min-width:92px;cursor:pointer;background:${fond||'var(--bg,#f6f8f7)'};border-radius:10px;padding:8px 10px">
        <div style="font-size:12px;color:${coul||'var(--text2)'}">${lib}</div><div style="font-size:20px;font-weight:700;color:${coul||'var(--text)'}">${n||0}</div></div>`;
    const fl='<span style="align-self:center;color:var(--text3);font-size:16px">›</span>';
    el.innerHTML=`
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px">
        ${etape(TR('À préparer'),stats.a_preparer,'À préparer')}${fl}${etape(TR('En préparation'),stats.en_preparation,'En préparation')}${fl}${etape(TR('Expédiées'),stats.expedie,'Expédié')}${fl}${etape(TR('Livrées'),stats.livre,'Livré')}${fl}${etape(TR('Facturées'),stats.facture,'Facturé')}${fl}${etape(TR('Payées'),stats.paye,'Payé')}
        ${etape(TR('Impayées'),stats.impaye,'Impayé',(stats.impaye||0)>0?'#dc2626':null,(stats.impaye||0)>0?'#fdecec':null)}
        <div onclick="setView('commandes')" style="flex:1;min-width:92px;cursor:pointer;background:var(--bg,#f6f8f7);border-radius:10px;padding:8px 10px"><div style="font-size:12px;color:var(--text2)">${t('cmd_total')||'Total'}</div><div style="font-size:20px;font-weight:700">${stats.total||0}</div></div>
      </div>
      ${!list.length?`<div style="font-size:13px;color:var(--text3)">${t('cmd_empty')||'Aucune commande trouvée'}</div>`:`
      <div class="table-wrap"><table class="t">
        <thead><tr>
          ${CMD_COLS.num_annuel?'<th style="width:40px;text-align:center;color:var(--text3)">#</th>':''}
          <th>${t('col_date')||'Date'}</th>
          <th style="width:80px">Groupe</th>
          <th>${t('col_client')||'Distributeur'}</th>
          <th>${t('cmd_bdc')||'Bdc'}</th>
          <th>${t('cmd_modele')||'Modèle / Pièce'}</th>
          <th style="max-width:110px">${t('cmd_suivi')||'N° suivi'}</th>
          <th>${t('col_statut')||'Statut'}</th>
        </tr></thead>
        <tbody>${list.map(cm=>{
          const lien = lienSuiviColis(cm.transporteur, cm.num_suivi);
          return `<tr onclick="modalCommande(${cm.id})" style="cursor:pointer">
            ${CMD_COLS.num_annuel?`<td style="text-align:center;font-size:12px;color:var(--text3);font-weight:600">${cm.num_annuel||''}</td>`:''}
        <td>${fd(cm.date_commande)}</td>
            <td><span style="font-size:12px;color:var(--text2)">${esc(cm.groupe||'')}</span></td>
            <td>${esc(cm.distributeur_nom)}</td>
            <td class="mono">${poSuedeLigne(cm)}${esc(cm.bdc||'')}${cm.num_commande_distrib?` <span style="color:var(--text3);font-size:12px">(${esc(cm.num_commande_distrib)})</span>`:''}</td>
            <td style="max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(cm.modele||(cm.accessoire||'').split('\n')[0]||'')}">${esc(cm.modele||(cm.accessoire||'').split('\n')[0]||'')}</td>
            <td class="mono" style="max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(cm.num_suivi||'')}${lien?` <a href="${lien}" target="_blank" rel="noopener" onclick="event.stopPropagation()"><i class="ti ti-external-link" style="color:var(--accent)"></i></a>`:''}</td>
            <td><span class="badge ${cmdStatutClass(cm.statut_calc)}">${esc(tStatut(cm.statut_calc))}</span></td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>`}`;
  }catch(e){ el.innerHTML=`<div style="font-size:13px;color:var(--danger)">${esc(e.message)}</div>`; }
}

async function chargerTransfertsDashboard(){  const el=document.getElementById('dash-transferts');
  if(!el) return;
  if(!isAdmin() && !hasAccess('transferts')){
    el.closest('.card')?.remove(); return;
  }
  try{
    const list=(await API.transferts()).filter(tr=>tr.statut!=='Arrivé'&&tr.statut!=='Annulé');
    // Bloc affiché seulement s'il y a des transferts en cours
    const carte=document.getElementById('dash-transferts-card');
    if(!list.length){ if(carte) carte.style.display='none'; return; }
    if(carte) carte.style.display='';
    const scT={'En préparation':'attente','En transit':'ouvert'};
    const stTr={'En préparation':t('transferts_statut_prep'),'En transit':t('transferts_statut_transit')};
    el.innerHTML=`<div class="table-wrap"><table class="t">
      <thead><tr><th>${t('transferts_fauteuil')}</th><th>${t('transferts_depart')}</th><th>${t('transferts_arrivee')}</th><th>${t('transferts_num_suivi')}</th><th>${t('col_statut')}</th></tr></thead>
      <tbody>${list.slice(0,5).map(tr=>`<tr onclick="modalTransfert(${tr.id})" style="cursor:pointer">
        <td><div>${esc(tr.modele||'')}</div><div class="mono" style="color:var(--text3);font-size:12px">${esc(tr.serie||'')}</div></td>
        <td>${esc(tr.client_depart_nom||'—')}</td>
        <td>${esc(tr.client_arrivee_nom||'—')}</td>
        <td class="mono" style="font-size:12px">${tr.num_suivi?`${esc(tr.num_suivi)} <a href="${lienhSuiviInter(tr.transporteur,tr.num_suivi)}" target="_blank" rel="noopener" onclick="event.stopPropagation()"><i class="ti ti-external-link" style="color:var(--accent)"></i></a>`:'—'}</td>
        <td><span class="badge ${scT[tr.statut]||''}">${stTr[tr.statut]||esc(tr.statut)}</span></td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  }catch(e){ el.innerHTML=`<div style="font-size:13px;color:var(--danger)">${esc(e.message)}</div>`; }
}

// ── CLIENTS ───────────────────────────────────────────────────────

// ── COMPLÉTER LES ADRESSES DES DISTRIBUTEURS ──────────────────────
// Récupère les distributeurs à adresse incomplète, propose les adresses
// VosFactures, laisse corriger à la main, puis enregistre en masse.
async function modalCompleterAdresses(){
  showModal(`<div class="modal-header"><i class="ti ti-map-pin-cog" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Compléter les adresses')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="max-width:900px">
      <div id="adr-body"><div style="color:var(--text2);font-size:14px;padding:20px 0">${TR('Analyse des distributeurs et récupération des adresses VosFactures…')}</div></div>
    </div>`);
  try {
    const r = await API.adressesIncompletes();
    window._ADR_LIGNES = r.lignes || [];
    dessinerAdresses(r);
  } catch(e) {
    const b = document.getElementById('adr-body');
    if (b) b.innerHTML = '<div style="color:var(--danger);font-size:14px">Erreur : '+esc(e.message)+'</div>';
  }
}

function dessinerAdresses(r){
  const b = document.getElementById('adr-body');
  if (!b) return;
  const lignes = window._ADR_LIGNES || [];
  if (!lignes.length) {
    b.innerHTML = '<div style="text-align:center;padding:30px 0;color:var(--text2)"><i class="ti ti-circle-check" style="font-size:33px;color:#16a34a;display:block;margin-bottom:8px"></i>'+TR("Tous les distributeurs ont déjà une adresse renseignée.")+'</div>';
    return;
  }
  const infoVF = r.configured
    ? `<span style="color:#16a34a">${r.avec_suggestion}</span> adresse(s) trouvée(s) dans VosFactures sur ${r.total} distributeur(s) à compléter.`
    : `VosFactures non configuré — saisie manuelle uniquement (${r.total} distributeur(s)).`;
  b.innerHTML = `
    <div style="font-size:13px;color:var(--text2);margin-bottom:10px">${infoVF} Vérifiez et corrigez avant d'enregistrer. Les lignes vides seront ignorées.</div>
    <div style="display:flex;gap:8px;margin-bottom:10px">
      <button class="btn sm" onclick="appliquerSuggestionsVF()"><i class="ti ti-download"></i>Reprendre toutes les adresses VosFactures</button>
      <button class="btn sm" onclick="viderAdressesSaisies()"><i class="ti ti-eraser"></i>Tout vider</button>
    </div>
    <div class="table-wrap" style="max-height:52vh;overflow:auto">
      <table class="t"><thead><tr>
        <th style="min-width:150px">${TR('Distributeur')}</th>
        <th style="min-width:200px">Adresse (rue)</th>
        <th style="width:90px">CP</th>
        <th style="min-width:130px">Ville</th>
        <th style="width:120px">VosFactures</th>
      </tr></thead>
      <tbody>${lignes.map((l,i)=>{
        const sugg = l.suggestion_dispo
          ? `<button class="btn sm" title="Reprendre : ${esc(l.vf_street)} ${esc(l.vf_post_code)} ${esc(l.vf_city)}" onclick="reprendreLigneVF(${i})"><i class="ti ti-arrow-left"></i>Reprendre</button>`
          : '<span style="font-size:12px;color:var(--text3)">—</span>';
        return `<tr>
          <td style="font-weight:600;font-size:13px">${esc(l.nom)}</td>
          <td><input class="form-input" id="adr-rue-${i}" value="${esc(l._adresse||'')}" placeholder="${l.suggestion_dispo?esc(l.vf_street):'N° et rue'}" style="padding:4px 7px;font-size:13px;width:100%"></td>
          <td><input class="form-input" id="adr-cp-${i}" value="${esc(l._cp!==undefined?l._cp:(l.cp||''))}" placeholder="${l.vf_post_code?esc(l.vf_post_code):''}" style="padding:4px 7px;font-size:13px;width:80px"></td>
          <td><input class="form-input" id="adr-ville-${i}" value="${esc(l._ville!==undefined?l._ville:(l.ville||''))}" placeholder="${l.vf_city?esc(l.vf_city):''}" style="padding:4px 7px;font-size:13px;width:100%"></td>
          <td>${sugg}</td>
        </tr>`;
      }).join('')}</tbody></table>
    </div>
    <div class="modal-footer" style="margin-top:12px">
      <button class="btn" onclick="closeModal()">${t('btn_annuler')||'Annuler'}</button>
      <button class="btn primary" onclick="enregistrerAdresses()"><i class="ti ti-check"></i>${TR('Enregistrer les adresses')}</button>
    </div>`;
}

// Reprend l'adresse VosFactures d'une seule ligne
function reprendreLigneVF(i){
  const l = (window._ADR_LIGNES||[])[i];
  if (!l) return;
  const rue = document.getElementById('adr-rue-'+i);
  const cp = document.getElementById('adr-cp-'+i);
  const ville = document.getElementById('adr-ville-'+i);
  if (rue && l.vf_street) rue.value = l.vf_street;
  if (cp && l.vf_post_code) cp.value = l.vf_post_code;
  if (ville && l.vf_city) ville.value = l.vf_city;
}
window.reprendreLigneVF = reprendreLigneVF;

// Reprend toutes les adresses VosFactures disponibles
function appliquerSuggestionsVF(){
  (window._ADR_LIGNES||[]).forEach((l,i)=>{ if (l.suggestion_dispo) reprendreLigneVF(i); });
}
window.appliquerSuggestionsVF = appliquerSuggestionsVF;

function viderAdressesSaisies(){
  (window._ADR_LIGNES||[]).forEach((l,i)=>{
    const rue = document.getElementById('adr-rue-'+i);
    if (rue) rue.value = '';
  });
}
window.viderAdressesSaisies = viderAdressesSaisies;

// Collecte les lignes où une rue a été saisie et enregistre
async function enregistrerAdresses(){
  const lignes = window._ADR_LIGNES || [];
  const aEnvoyer = [];
  lignes.forEach((l,i)=>{
    const rue = document.getElementById('adr-rue-'+i)?.value.trim();
    const cp = document.getElementById('adr-cp-'+i)?.value.trim();
    const ville = document.getElementById('adr-ville-'+i)?.value.trim();
    // On n'envoie que si une rue a été renseignée (le but de l'écran)
    if (rue) aEnvoyer.push({ id: l.id, adresse: rue, cp: cp||l.cp||null, ville: ville||l.ville||null });
  });
  if (!aEnvoyer.length) { toast(TR('Aucune adresse à enregistrer'), 'ti-alert-circle'); return; }
  if (!confirm(`Enregistrer ${aEnvoyer.length} adresse(s) ? Les points carte concernés seront repositionnés.`)) return;
  try {
    const r = await API.completerAdresses(aEnvoyer);
    closeModal();
    toast(`${r.maj} adresse(s) enregistrée(s)`, 'ti-check', 'var(--success)');
    if (r.echecs && r.echecs.length) {
      setTimeout(()=>alert(r.echecs.length+' échec(s) : '+r.echecs.map(e=>e.raison).join(', ')), 400);
    }
    render();
  } catch(e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}
window.enregistrerAdresses = enregistrerAdresses;
window.modalCompleterAdresses = modalCompleterAdresses;
window.dessinerAdresses = dessinerAdresses;

async function renderClients(ttl,c,a){
  ttl.textContent=t('nav_clients');
  if(!window._clientsQ) window._clientsQ = '';
  a.innerHTML=`<div style="display:flex;gap:8px;align-items:center;justify-content:space-between;width:100%;flex-wrap:wrap">
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <input id="clients-search" class="search-bar" placeholder="${t('cat_search')||'Rechercher…'}" value="${esc(window._clientsQ)}" style="max-width:260px">
      <button class="btn primary" onclick="modalNewClient()"><i class="ti ti-plus"></i>${t('clients_new')}</button>
      <button class="btn" onclick="espAccesListe()" title="${TR('Distributeurs ayant un accès permanent à l’espace distributeur — résiliation')}"><i class="ti ti-key"></i>${TR('Accès espace distributeur')}</button>
    </div>
    ${(typeof isAdmin==='function' && isAdmin()) ? '<button class="btn" onclick="modalCompleterAdresses()"><i class="ti ti-map-pin-cog"></i>'+TR("Compléter les adresses")+'</button>' : ''}
    ${(typeof isAdmin==='function' && isAdmin()) ? '<button class="btn" onclick="modalControleNoms()" title="'+TR("Compare les noms des fiches et des demandes d’info avec Pennylane (adresse, téléphone, e-mails)")+'"><i class="ti ti-id-badge-2"></i>'+TR("Contrôle des noms")+'</button>' : ''}
  </div>`;
  document.getElementById('clients-search')?.addEventListener('input', e => {
    window._clientsQ = e.target.value;
    clearTimeout(window._CLT); window._CLT = setTimeout(() => chargerListeClients(), 250);
  });
  c.innerHTML=`<div id="esp-demandes-bandeau"></div><div id="clients-list-body"><div style="color:var(--text2);font-size:14px;padding:20px 0">${t('msg_chargement')}</div></div>`;
  chargerListeClients();
  bandeauDemandesEspace();
}

// ── Demandes d'accès à l'espace distributeur ─────────────────────────
const _LG_ESP = { fr:'🇫🇷 Français', en:'🇬🇧 English', sv:'🇸🇪 Svenska' };
async function bandeauDemandesEspace(){
  const el = document.getElementById('esp-demandes-bandeau'); if(!el) return;
  let l = []; try{ l = await API.get('/espace/demandes?statut=attente'); }catch(_){ return; }
  if(!Array.isArray(l) || !l.length){ el.innerHTML=''; return; }
  el.innerHTML = `<div style="background:var(--warning-bg,#fff7ed);border:1px solid #fed7aa;border-radius:12px;padding:12px 14px;margin-bottom:12px">
    <div style="font-weight:700;margin-bottom:6px"><i class="ti ti-key"></i> ${TR('Demandes d’accès à l’espace distributeur')} (${l.length})</div>
    ${l.map(d=>`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:5px 0;border-top:1px solid rgba(0,0,0,.06)">
      <div style="flex:1;min-width:220px"><b>${esc(d.societe||'—')}</b> · ${esc(d.nom||'')} <span class="mono" style="color:var(--text2)">${esc(d.email)}</span>
        <span style="color:var(--text3);font-size:12px">· ${_LG_ESP[d.langue]||''} · ${new Date(d.created_at).toLocaleDateString('fr-FR')}</span></div>
      <button class="btn sm primary" onclick="ouvrirDemandeEspace(${d.id})"><i class="ti ti-check"></i>${TR('Traiter')}</button></div>`).join('')}
  </div>`;
}
async function ouvrirDemandeEspace(id){
  let d; try{ d = await API.get('/espace/demandes/'+id); }catch(e){ toast(TR('Demande introuvable'),'ti-alert-circle','var(--danger)'); return; }
  const deja = d.statut!=='attente';
  const stTxt = { validee:TR('déjà validée'), refusee:TR('refusée'), auto:TR('lien envoyé automatiquement') }[d.statut]||'';
  showModal(`<div class="modal-header"><i class="ti ti-key" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Demande d’accès — espace distributeur')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
    <div style="display:grid;grid-template-columns:150px 1fr;gap:6px 12px;font-size:14px;margin-bottom:14px">
      <div style="color:var(--text2)">${TR('E-mail')}</div><div class="mono"><b>${esc(d.email)}</b></div>
      <div style="color:var(--text2)">${TR('Société')}</div><div>${esc(d.societe||'—')}</div>
      <div style="color:var(--text2)">${TR('Nom')}</div><div>${esc(d.nom||'—')}</div>
      <div style="color:var(--text2)">${TR('Téléphone')}</div><div>${esc(d.tel||'—')}</div>
      <div style="color:var(--text2)">${TR('Langue')}</div><div>${_LG_ESP[d.langue]||'—'}</div>
      <div style="color:var(--text2)">${TR('Reçue le')}</div><div>${new Date(d.created_at).toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'})}${d.nb>1?` · ${d.nb} ${TR('demandes')}`:''}</div>
    </div>
    ${deja?`<div style="background:var(--bg);border-radius:10px;padding:10px 12px;margin-bottom:12px"><i class="ti ti-info-circle"></i> ${TR('Cette demande est')} <b>${stTxt}</b>${d.client_nom?` — ${TR('fiche')} <b>${esc(d.client_nom)}</b>`:''}${d.traite_par?` (${esc(d.traite_par)})`:''}.</div>`:''}
    ${d.statut==='validee'||d.statut==='auto'?'':`<div class="form-group"><label class="form-label">${TR('Fiche distributeur à rattacher')}</label>
      <input class="form-input" id="esp-cli-q" placeholder="${TR('Rechercher une fiche (nom, ville, e-mail…)')}" value="${esc(d.client_nom||d.societe||'')}" oninput="espChercherFiche(this.value)">
      <input type="hidden" id="esp-cli-id" value="${d.client_id||''}">
      <div id="esp-cli-res" style="max-height:220px;overflow:auto;margin-top:6px"></div>
      <div style="font-size:12.5px;color:var(--text2);margin-top:6px">${TR('L’adresse sera ajoutée au champ e-mail de la fiche (si absente) et le lien de connexion envoyé au distributeur dans sa langue.')}</div></div>`}
    </div>
    <div class="modal-footer">
      ${d.statut==='attente'?`<button class="btn" style="color:var(--danger)" onclick="refuserDemandeEspace(${d.id})"><i class="ti ti-ban"></i>${TR('Refuser')}</button>`:''}
      ${d.statut==='validee'||d.statut==='auto'?`<button class="btn" onclick="lienManuelEspace(${d.id})" title="${TR('Si le distributeur ne reçoit pas l’e-mail (spam, quarantaine) : nouveau lien à lui transmettre vous-même')}"><i class="ti ti-link"></i>${TR('Obtenir un lien à transmettre')}</button>`:''}
      <button class="btn" onclick="closeModal()">${TR('Fermer')}</button>
      ${d.statut==='validee'||d.statut==='auto'?'':`<button class="btn primary" onclick="validerDemandeEspace(${d.id})"><i class="ti ti-mail-check"></i>${TR('Valider et envoyer le lien')}</button>`}
    </div>`);
  if(!(d.statut==='validee'||d.statut==='auto')) espChercherFiche($('esp-cli-q').value, d.client_id);
}
async function espChercherFiche(q, selId){
  clearTimeout(window._ESPQ);
  window._ESPQ = setTimeout(async()=>{
    const box = $('esp-cli-res'); if(!box) return;
    let l=[]; try{ l = await API.clients(String(q||'').trim()); }catch(_){}
    l = (l||[]).slice(0,30);
    const cur = selId!=null ? String(selId) : ($('esp-cli-id')||{}).value;
    box.innerHTML = l.length ? l.map(c=>`<label style="display:flex;gap:8px;align-items:flex-start;padding:6px 8px;border-radius:8px;cursor:pointer;${String(c.id)===String(cur)?'background:var(--accent-bg,#eef4ff)':''}">
        <input type="radio" name="esp-cli" value="${c.id}" ${String(c.id)===String(cur)?'checked':''} onchange="$('esp-cli-id').value=this.value">
        <span><b>${esc(c.nom)}</b> <span style="color:var(--text2);font-size:12.5px">${esc([c.cp,c.ville].filter(Boolean).join(' '))}</span><br><span class="mono" style="font-size:12px;color:var(--text3)">${esc(c.email||'')}</span></span></label>`).join('')
      : `<div style="color:var(--text2);font-size:13px;padding:6px">${TR('Aucune fiche trouvée — créez d’abord la fiche distributeur si besoin.')}</div>`;
  }, selId!=null?0:250);
}
async function validerDemandeEspace(id){
  const cid = ($('esp-cli-id')||{}).value;
  if(!cid){ toast(TR('Choisissez la fiche distributeur'),'ti-alert-circle','var(--danger)'); return; }
  try{
    const r = await API.post(`/espace/demandes/${id}/valider`, { client_id: parseInt(cid) });
    afficherLienEspace(r, TR('Accès validé : le lien a été envoyé par e-mail à'));
    bandeauDemandesEspace(); if(typeof refreshBadges==='function') refreshBadges();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
async function refuserDemandeEspace(id){
  if(!confirm(TR('Refuser cette demande d’accès ? Aucun e-mail n’est envoyé au demandeur.'))) return;
  try{ await API.post(`/espace/demandes/${id}/refuser`, {}); closeModal(); toast(TR('Demande refusée'),'ti-ban'); bandeauDemandesEspace(); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
// Lien de connexion affiché avec bouton Copier (secours si l'e-mail est bloqué chez le distributeur)
function afficherLienEspace(r, intro){
  r = r || {};
  showModal(`<div class="modal-header"><i class="ti ti-link" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Lien de connexion — espace distributeur')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="margin-bottom:10px">${intro?`${esc(intro)} <b>${esc(r.email)}</b>${r.client?` (${esc(r.client)})`:''}.`:''}</p>
      <div style="background:var(--bg);border-radius:10px;padding:12px 14px;font-size:13.5px;color:var(--text2);margin-bottom:12px"><i class="ti ti-info-circle"></i> ${TR('Si le distributeur ne reçoit pas l’e-mail (courrier indésirable, quarantaine de sa messagerie), transmettez-lui ce lien vous-même, par e-mail ou par message.')} <b>${TR('Ce lien est permanent')}</b> : ${TR('il reconnecte le distributeur à chaque visite, jusqu’à ce que vous résiliiez l’accès depuis sa fiche.')}</div>
      <div style="display:flex;gap:8px;align-items:center">
        <input class="form-input mono" id="esp-lien" readonly value="${esc(r.lien||'')}" style="flex:1;font-size:12.5px" onclick="this.select()">
        <button class="btn primary" onclick="copierLienEspace()"><i class="ti ti-copy"></i>${TR('Copier')}</button>
      </div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Fermer')}</button></div>`);
}
async function copierLienEspace(){
  const el=$('esp-lien'); if(!el) return;
  try{ await navigator.clipboard.writeText(el.value); }catch(_){ el.select(); try{ document.execCommand('copy'); }catch(__){} }
  toast(TR('Lien copié'),'ti-copy','var(--success)');
}
async function lienManuelEspace(id){
  try{ const r = await API.post(`/espace/demandes/${id}/lien`, {}); afficherLienEspace(r, TR('Nouveau lien de connexion pour')); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
Object.assign(window, { ouvrirDemandeEspace, espChercherFiche, validerDemandeEspace, refuserDemandeEspace, bandeauDemandesEspace, afficherLienEspace, copierLienEspace, lienManuelEspace });

let _clientsReqId = 0;
async function chargerListeClients(){
  const el = document.getElementById('clients-list-body'); if(!el) return;
  const reqId = ++_clientsReqId;
  const list = await API.clients(window._clientsQ||'');
  if(reqId !== _clientsReqId) return; // réponse périmée — une requête plus récente a pris le relais
  el.innerHTML=`<div class="table-wrap"><table class="t">
    <thead><tr>
      <th>${t('col_distributeur')}</th>
      <th>${TR('Adresse complète')}</th>
      <th>${TR('Téléphone')}</th>
      <th>${TR('Mail contact')}</th>
      <th style="text-align:center">${TR('Dernière cmd')}</th>
      <th style="text-align:center" title="${TR('Fauteuils vendus')}">${TR('Fauteuils')}</th>
      <th style="text-align:center">${TR('Interv.')}</th>
      <th style="text-align:center">${TR('Dem. infos')}</th>
      <th></th>
    </tr></thead>
    <tbody>${list.map(cl=>{
      const adr=[cl.adresse,cl.adresse2,[cl.cp,cl.ville].filter(Boolean).join(' '),cl.pays&&cl.pays!=='France'?cl.pays:''].filter(Boolean).join(', ');
      const tel=cl.tel||cl.portable||'';
      return `<tr onclick="setView('client',{clientId:${cl.id}})">
      <td><div style="font-weight:600">${esc(cl.nom)}</div><div style="font-size:12px;color:var(--text3)">${esc(cl.type)}</div></td>
      <td style="font-size:13px;color:var(--text2);max-width:260px">${adr?esc(adr):'<span style="color:var(--text3)">—</span>'}</td>
      <td style="font-size:13px">${tel?esc(fmtTel(tel)):'<span style="color:var(--text3)">—</span>'}</td>
      <td style="font-size:13px;color:var(--text2)">${cl.email?esc(cl.email):'<span style="color:var(--text3)">—</span>'}</td>
      <td style="text-align:center;font-size:13px;white-space:nowrap">${cl.derniere_commande?fd((''+cl.derniere_commande).slice(0,10)):'<span style="color:var(--text3)">—</span>'}</td>
      <td style="text-align:center;font-weight:600">${cl.nb_fauteuils_vendus||0}</td>
      <td style="text-align:center">${cl.nb_interventions||0}</td>
      <td style="text-align:center">${cl.nb_demandes_info?`<span class="badge ouvert">${cl.nb_demandes_info}</span>`:'<span style="color:var(--text3)">—</span>'}</td>
      <td><button class="btn sm" onclick="event.stopPropagation();setView('client',{clientId:${cl.id}})"><i class="ti ti-arrow-right"></i></button></td>
    </tr>`;}).join('')}</tbody>
  </table></div>`;
}

// Bloc « Fiche distributeur » — présentation pratique et lisible.
// Ordre demandé : adresse complète, téléphone, mail, contact, type, groupe,
// voir carte, OpenStreetMap, carte (si coché), EDI (si coché), annotation.
function ficheDistributeurBloc(cl){
  const nomEsc = esc(cl.nom).replace(/'/g,'&#39;');
  const lignes=[cl.adresse,cl.adresse2,[cl.cp,cl.ville].filter(Boolean).join(' '),cl.pays].filter(Boolean);
  const adrTxt=lignes.join(', ');
  const q=encodeURIComponent(adrTxt);
  const row=(icon,label,val)=>`<div style="display:flex;align-items:flex-start;gap:10px;padding:7px 0;border-bottom:0.5px solid var(--border)">
      <i class="ti ${icon}" style="font-size:16px;color:var(--accent);width:18px;text-align:center;margin-top:1px"></i>
      <div style="flex:1;min-width:0">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:.3px;color:var(--text3);font-weight:600">${label}</div>
        <div style="font-size:14px;font-weight:500;word-break:break-word">${val}</div>
      </div>
    </div>`;
  const typeBadge=`<span style="font-size:12px;font-weight:700;padding:2px 9px;border-radius:99px;background:${cl.type==='Particulier'?'#e0e7ff;color:#3730a3':'#dcfce7;color:#166534'}">${esc(cl.type||'Distributeur')}</span>`;
  // Adresse : bloc principal mis en avant
  const adresseBloc = lignes.length
    ? `<div style="background:rgba(59,130,246,.06);border:0.5px solid var(--border);border-radius:12px;padding:11px 13px;margin-bottom:10px">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:.3px;color:var(--text3);font-weight:600;margin-bottom:3px"><i class="ti ti-map-pin" style="font-size:13px"></i> ${TR('Adresse complète')}</div>
        <div style="font-size:14px;font-weight:600;line-height:1.5">${lignes.map(l=>esc(l)).join('<br>')}</div>
        <div style="margin-top:7px;display:flex;gap:12px;flex-wrap:wrap;font-size:12px">
          <span onclick="voirDistributeurSurCarte(${cl.id},'${nomEsc}')" style="color:var(--accent);cursor:pointer;font-weight:600"><i class="ti ti-map-pin" style="font-size:13px"></i> ${TR("Voir sur la carte")}</span>
          <a href="https://www.openstreetmap.org/search?query=${q}" target="_blank" rel="noopener" style="color:var(--text3);text-decoration:none"><i class="ti ti-external-link" style="font-size:13px"></i> OpenStreetMap</a>
          <span onclick="copierAdresse(this,'${esc(adrTxt).replace(/'/g,'&#39;')}')" style="color:var(--text3);cursor:pointer"><i class="ti ti-copy" style="font-size:13px"></i> ${TR("Copier")}</span>
        </div>
      </div>`
    : `<div style="background:rgba(245,158,11,.08);border:0.5px solid var(--border);border-radius:12px;padding:11px 13px;margin-bottom:10px;font-size:13px;color:var(--text2)">
        <i class="ti ti-map-pin-off" style="font-size:14px"></i> ${TR('Adresse')} — ${TR('(à compléter)')}</div>`;
  // Chips d'état : carte (si coché), EDI (si coché), site public, priorité, facturation
  const chips=[];
  if(cl.sur_carte) chips.push(`<span class="badge ouvert" style="cursor:pointer" onclick="voirDistributeurSurCarte(${cl.id},'${nomEsc}')" title="${TR('Affiché sur la carte distributeurs')}"><i class="ti ti-map-2"></i> ${TR('Sur la carte distributeurs')}</span>`);
  if(cl.edi) chips.push(`<span class="badge ouvert" title="${TR('Prélèvement EDI')}"><i class="ti ti-credit-card"></i> ${TR('EDI — Prélèvement')}</span>`);
  if(cl.public_site) chips.push(`<span class="badge hg" title="Visible sur la carte publique eloflex.fr"><i class="ti ti-world"></i> ${TR('Site public')}</span>`);
  if(cl.priorite) chips.push(`<span style="font-size:12px;font-weight:700;color:#fff;background:${({T1:'#dc2626',T2:'#d97706',T3:'#65a30d'})[cl.priorite]||'#888'};padding:2px 8px;border-radius:99px">${TR('Priorité')} ${cl.priorite}</span>`);
  if(cl.privileges) chips.push(`<span style="font-size:12px;font-weight:700;color:#fff;background:${OPT_PRIV_COUL};padding:2px 8px;border-radius:99px"><i class="ti ti-crown"></i> ${TR('Privilèges')}</span>`);
  if(cl.avantages) chips.push(`<span style="font-size:12px;font-weight:700;color:#713f12;background:${OPT_AVA_COUL};padding:2px 8px;border-radius:99px"><i class="ti ti-gift"></i> ${TR('Avantage')}</span>`);
  if(cl.entite_facturation_id) chips.push(`<span class="badge ouvert"><i class="ti ti-receipt"></i> ${TR('Facturé à')} ${esc(cl.entite_facturation_nom||'—')}</span>`);
  const annEsc = cl.annotation ? esc(cl.annotation) : '';
  return `<div class="card">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">
      <div class="section-title" style="margin:0"><i class="ti ti-building-store"></i>${TR("Fiche distributeur")}</div>
      ${typeBadge}
    </div>
    ${adresseBloc}
    <div>
      ${row('ti-phone', TR('Téléphone'), cl.tel?`<a href="tel:${esc(telHref(cl.tel))}" style="color:inherit;text-decoration:none">${esc(fmtTel(cl.tel))}</a>`:'<span style="color:var(--text3)">—</span>')}
      ${cl.portable?row('ti-device-mobile', TR('Portable'), `<a href="tel:${esc(telHref(cl.portable))}" style="color:inherit;text-decoration:none">${esc(fmtTel(cl.portable))}</a>`):''}
      ${row('ti-mail', TR('Mail'), cl.email?mailLiens(cl.email):'<span style="color:var(--text3)">—</span>')}
      ${row('ti-user', TR('Personne de contact'), cl.contact?esc(cl.contact):'<span style="color:var(--text3)">—</span>')}
      ${row('ti-users-group', TR("Groupe d'appartenance"), cl.reseau_carte?esc(cl.reseau_carte):'<span style="color:var(--text3)">—</span>')}
      ${cl.type!=='Particulier'?row('ti-id-badge-2', TR('SIREN / SIRET'), (cl.siren||cl.siret)?`<span class="mono">${esc(cl.siren||'')}${cl.siret?(cl.siren?' · ':'')+esc(cl.siret):''}</span>`:'<span style="color:#d97706">'+TR('à renseigner')+'</span>'):''}
      ${cl.type!=='Particulier'?row('ti-receipt-tax', TR('TVA intracom.'), cl.tva?`<span class="mono">${esc(cl.tva)}</span>`:'<span style="color:var(--text3)">—</span>'):''}
    </div>
    ${chips.length?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:11px">${chips.join('')}</div>`:''}
    <div style="margin-top:12px;background:rgba(250,204,21,.08);border:0.5px solid var(--border);border-radius:12px;padding:10px 12px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:.3px;color:var(--text3);font-weight:700"><i class="ti ti-note" style="font-size:13px"></i> ${TR('Annotation — information spécifique')}</div>
        <button class="btn sm" id="annot-save-${cl.id}" onclick="saveAnnotationDistrib(${cl.id})" style="display:none"><i class="ti ti-check"></i>${TR('Enregistrer')}</button>
      </div>
      <textarea id="annot-${cl.id}" class="form-input" rows="2" placeholder="${TR('Note libre sur ce distributeur…')}" style="width:100%;font-size:14px;resize:vertical" oninput="document.getElementById('annot-save-${cl.id}').style.display='inline-flex'">${annEsc}</textarea>
    </div>
    <div style="margin-top:10px;display:flex;gap:6px">
      <button class="btn sm" onclick="modalEditClient(${cl.id})"><i class="ti ti-edit"></i>${t('btn_modifier')}</button>
      <button class="btn sm" onclick="modalFusionnerClient(${cl.id})"><i class="ti ti-git-merge"></i>${TR('Fusionner')}</button>
      ${cl.email?`<button class="btn sm" onclick="inviterEspaceDistributeur(${cl.id})" title="${TR('Donner au distributeur un accès permanent à l’espace distributeur (éclatés + demande de devis de pièces)')}"><i class="ti ti-building-store"></i>${TR('Donner l’accès à l’espace distributeur')}</button>`:''}
    </div>
    <div id="esp-acces-fiche-${cl.id}" style="margin-top:10px"></div>
  </div>`;
}

async function saveAnnotationDistrib(id){
  const ta=document.getElementById('annot-'+id); if(!ta) return;
  const btn=document.getElementById('annot-save-'+id);
  try{
    if(btn){ btn.disabled=true; btn.innerHTML='<i class="ti ti-loader-2"></i>'; }
    await API.put(`/clients/${id}/annotation`, { annotation: ta.value });
    if(btn){ btn.innerHTML='<i class="ti ti-check"></i>'+TR('Enregistré'); btn.style.display='none'; }
    toast&&toast(TR('Annotation enregistrée'));
  }catch(e){
    if(btn){ btn.disabled=false; btn.innerHTML='<i class="ti ti-check"></i>'+TR('Enregistrer'); }
    alert('Erreur : '+e.message);
  }
}
window.saveAnnotationDistrib=saveAnnotationDistrib;

async function renderClient(ttl,c,a){
  const cl=await API.client(STATE.clientId);
  setTimeout(()=>{ if(typeof espAccesFiche==='function') espAccesFiche(cl.id); }, 0);
  ttl.textContent=cl.nom;
  const depuisCarte = window._CARTE_RETOUR && window._CARTE_RETOUR.clientId === cl.id;
  a.innerHTML=`
    ${depuisCarte?`<button class="btn sm primary" onclick="retourCarte()" title="${TR('Revenir à la carte, au même endroit et avec les mêmes recherches')}"><i class="ti ti-arrow-back-up"></i>${TR('Retour à la carte')}</button>`:''}
    <button class="btn sm success" onclick="exportClientPDF(${cl.id})"><i class="ti ti-file-type-pdf"></i>PDF</button>
    <button class="btn sm" onclick="modalPortail(${cl.id},'${cl.token_portail||''}')"><i class="ti ti-link"></i>Portail</button>
    <button class="btn sm" onclick="modalNewFauteuil(${cl.id})"><i class="ti ti-plus"></i>${TR('Fauteuil')}</button>
    <button class="btn sm" onclick="modalPret(null,${cl.id})"><i class="ti ti-file-certificate"></i>${TR('Bon de prêt')}</button>
    ${cl.type!=='Particulier'?`<button class="btn sm" onclick="modalContrat(${cl.id})"><i class="ti ti-file-description"></i>${TR('Contrat-cadre')}</button>`:''}
    ${cl.type!=='Particulier'&&canWrite('clients')?`<button class="btn sm" onclick="demanderSirenClient(${cl.id})" title="${TR('Envoyer un e-mail de confirmation (SIREN présent dans Pennylane) ou de demande (SIREN manquant)')}"><i class="ti ti-id-badge-2"></i>SIREN</button>`:''}
    <button class="btn sm primary" onclick="modalNewIntervention(null,${cl.id})"><i class="ti ti-plus"></i>Intervention</button>`;
  const s=cl.stats||{};
  c.innerHTML=`
    <div class="breadcrumb"><span onclick="setView('clients')">Clients</span><i class="ti ti-chevron-right" style="font-size:12px"></i>${esc(cl.nom)}</div>
    <div class="grid-2" style="margin-bottom:12px">
      ${ficheDistributeurBloc(cl)}
      <div class="card">
        <div class="section-title"><i class="ti ti-chart-bar"></i>Bilan SAV</div>
        <div class="grid-2">
          <div class="stat-card"><div class="stat-label">Sous garantie</div><div class="stat-value" style="color:var(--success)">${s.garantie||0}</div></div>
          <div class="stat-card"><div class="stat-label">Hors garantie</div><div class="stat-value" style="color:var(--warning)">${s.hors_garantie||0}</div></div>
          <div class="stat-card"><div class="stat-label">Total</div><div class="stat-value">${s.total||0}</div></div>
          <div class="stat-card"><div class="stat-label">Ouvertes</div><div class="stat-value" style="color:var(--accent)">${s.ouvert||0}</div></div>
        </div>
      </div>
    </div>
    <div class="section-title" style="margin-bottom:8px"><i class="ti ti-wheelchair"></i>Fauteuils (${cl.fauteuils.length})</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px">
      ${cl.fauteuils.length===0?`<div class="empty"><i class="ti ti-wheelchair"></i>${t('msg_aucun_fauteuil')}</div>`:cl.fauteuils.map(f=>`
        <div class="fauteuil-card" onclick="setView('fauteuil',{fauteuilId:${f.id},clientId:${cl.id}})">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:6px">
            <div style="font-weight:700;font-size:14px"><i class="ti ti-wheelchair" style="font-size:14px;margin-right:3px"></i>${esc(f.modele)}</div>
            <button class="btn sm" onclick="event.stopPropagation();exportFauteuilPDF(${f.id})"><i class="ti ti-file-type-pdf"></i></button>
          </div>
          <div style="font-size:12px;color:var(--text3)">${TR('Série :')} <span class="mono">${esc(f.serie)}</span></div>
          <div style="font-size:12px;color:var(--text3)">Année : ${f.annee||'—'}</div>
          ${f.date_achat?`<div style="font-size:12px;color:var(--text3)">Achat : ${fd(f.date_achat)}</div>`:''}
          ${f.num_facture?`<div style="font-size:12px;margin:3px 0;display:flex;align-items:center;gap:4px"><i class="ti ti-receipt" style="font-size:13px;color:var(--accent)"></i><span style="color:var(--accent)" class="mono">${esc(f.num_facture)}</span></div>`:''}
          <div style="margin-top:6px">${garantieChip(f)}</div>
          <div style="display:flex;gap:5px;margin-top:6px">
            <span class="badge g">${f.nb_garantie||0} garantie</span>
            <span class="badge hg">${(f.nb_interventions||0)-(f.nb_garantie||0)} HG</span>
          </div>
        </div>`).join('')}
    </div>
    <div class="section-title" style="margin:16px 0 8px"><i class="ti ti-clipboard-list"></i>Commandes</div>
    <div id="client-commandes-list" style="margin-bottom:20px"><div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${TR("Chargement…")}</div></div>
    ${cl.type!=='Particulier'?`<div id="client-demandes" data-client="${cl.id}" data-nom="${esc(cl.nom)}" data-email="${esc(cl.email||'')}" style="margin-bottom:20px"></div>`:''}`;
  chargerCommandesClient(cl.id);
  if(cl.type!=='Particulier') chargerDemandesFiche(cl.id);
}

async function chargerCommandesClient(clientId){
  const el = document.getElementById('client-commandes-list'); if(!el) return;
  try{
    // Filtrage par client_id EXACT (et non par nom) : plusieurs agences partagent le même
    // nom générique (ex. « BASTIDE LE CONFORT MEDICAL » pour Nantes, Poitiers…) → un filtre
    // par nom ramasserait les commandes de toutes les agences. Le client_id isole la bonne fiche.
    const res = await API.commandes({ client_id: clientId, per_page: 200 });
    const list = res.rows||[];
    if(!list.length){
      el.innerHTML=`<div style="font-size:13px;color:var(--text3)">${TR('Aucune commande pour ce distributeur.')}</div>`;
      return;
    }
    el.innerHTML=`<div class="table-wrap"><table class="t">
      <thead><tr>
        ${CMD_COLS.num_annuel?'<th style="width:40px;text-align:center;color:var(--text3)">#</th>':''}
        <th>${t('col_date')||'Date'}</th>
        <th>${t('cmd_bdc')||'Bdc'}</th>
        <th>${t('cmd_modele')||'Modèle / Pièce'}</th>
        <th>${t('cmd_suivi')||'N° suivi'}</th>
        <th>${TR('N° série')}</th>
        <th>${t('col_statut')||'Statut'}</th>
      </tr></thead>
      <tbody>${list.map(cm=>{
        const lien = lienSuiviColis(cm.transporteur, cm.num_suivi);
        return `<tr onclick="modalCommande(${cm.id})" style="cursor:pointer">
          ${CMD_COLS.num_annuel?`<td style="text-align:center;font-size:12px;color:var(--text3);font-weight:600">${cm.num_annuel||''}</td>`:''}
        <td>${fd(cm.date_commande)}</td>
          <td class="mono">${poSuedeLigne(cm)}${esc(cm.bdc||'')}${cm.num_commande_distrib?` <span style="color:var(--text3);font-size:12px">(${esc(cm.num_commande_distrib)})</span>`:''}</td>
          <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(cm.modele||(cm.accessoire||'').split('\n')[0]||'')}${cm.modele_demo?` <span class="badge hg" style="font-size:11px">🔄 ${t('cmd_demo_badge')||'Démo'}</span>`:''}</td>
          <td class="mono">${esc(cm.num_suivi||'')}${lien?` <a href="${lien}" target="_blank" rel="noopener" onclick="event.stopPropagation()"><i class="ti ti-external-link" style="color:var(--accent)"></i></a>`:''}</td>
          <td class="mono">${esc(cm.num_serie||'')}</td>
          <td><span class="badge ${cmdStatutClass(cm.statut_calc)}">${esc(tStatut(cm.statut_calc))}</span>${cm.reliquat?` <i class="ti ti-clock-exclamation" style="color:var(--warning)" title="Reliquat"></i>`:''}${cm.informations?` <i class="ti ti-info-circle" style="color:var(--accent)" title="${esc(cm.informations)}"></i>`:''}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>`;
  }catch(e){ el.innerHTML=`<div style="font-size:13px;color:var(--danger)">${esc(e.message)}</div>`; }
}

function garantieChip(f){
  if(!f.date_achat||!f.duree_garantie_mois) return '<span class="garantie-chip unknown">Garantie inconnue</span>';
  if(f.garantie_active===true||f.garantie_active===null){
    const exp=new Date(f.date_achat); exp.setMonth(exp.getMonth()+(f.duree_garantie_mois||24));
    const j=Math.ceil((exp-new Date())/86400000);
    if(f.garantie_active===null||j>0) return `<span class="garantie-chip active"><i class="ti ti-shield-check" style="font-size:13px"></i>Garantie active (${j>0?j+' j':fd(exp.toISOString().slice(0,10))})</span>`;
  }
  const exp=new Date(f.date_achat); exp.setMonth(exp.getMonth()+(f.duree_garantie_mois||24));
  return `<span class="garantie-chip expired"><i class="ti ti-shield-x" style="font-size:13px"></i>Garantie expirée le ${fd(exp.toISOString().slice(0,10))}</span>`;
}

async function renderFauteuil(ttl,c,a){
  const f=await API.fauteuil(STATE.fauteuilId);
  const inters=f.interventions||[];
  ttl.textContent=`${f.modele} — ${f.serie}`;
  a.innerHTML=`
    <button class="btn sm success" onclick="exportFauteuilPDF(${f.id})"><i class="ti ti-file-type-pdf"></i>PDF</button>
    <button class="btn sm" onclick="modalEditFauteuil(${f.id})"><i class="ti ti-edit"></i>${t('btn_modifier')}</button>
    <button class="btn sm primary" onclick="modalNewIntervention(${f.id},${f.client_id})"><i class="ti ti-plus"></i>Intervention</button>`;
  c.innerHTML=`
    <div class="breadcrumb">
      <span onclick="setView('clients')">Clients</span>
      <i class="ti ti-chevron-right" style="font-size:12px"></i>
      <span ${f.client_id?`onclick="setView('client',{clientId:${f.client_id}})"`:''}>${esc(f.client_nom||'—')}</span>
      <i class="ti ti-chevron-right" style="font-size:12px"></i>${esc(f.modele)}
    </div>
    <div class="grid-2" style="margin-bottom:12px">
      <div class="card">
        <div class="section-title"><i class="ti ti-wheelchair"></i>${TR('Fauteuil')}</div>
        <table style="width:100%;font-size:13px">
          ${[['Modèle',f.modele],['N° de série',f.serie],['Année',f.annee],['Couleur',f.couleur]].map(([k,v])=>`<tr><td style="color:var(--text3);padding:3px 0;width:110px">${k}</td><td style="font-weight:500">${esc(String(v||'—'))}</td></tr>`).join('')}
          ${f.date_achat?`<tr><td style="color:var(--text3);padding:3px 0">Date d'achat</td><td>${fd(f.date_achat)}</td></tr>`:''}
          ${f.num_facture?`<tr><td style="color:var(--text3);padding:3px 0">${TR('Facture')}</td><td><span class="mono" style="color:var(--accent)">${esc(f.num_facture)}</span></td></tr>`:''}
          <tr><td style="color:var(--text3);padding:3px 0">Garantie</td><td>${garantieChip(f)}</td></tr>
        </table>
      </div>
      <div class="card">
        <div class="section-title"><i class="ti ti-chart-bar"></i>${TR('Historique SAV')}</div>
        <div class="grid-2">
          <div class="stat-card"><div class="stat-label">Total</div><div class="stat-value">${inters.length}</div></div>
          <div class="stat-card"><div class="stat-label">Garantie</div><div class="stat-value" style="color:var(--success)">${inters.filter(i=>i.garantie).length}</div></div>
        </div>
      </div>
    </div>
    <div class="card">
      <div class="section-title"><i class="ti ti-tool"></i>Interventions (${inters.length})</div>
      ${inters.length===0?`<div class="empty"><i class="ti ti-tool"></i>${t('msg_aucune_inter')}</div>`:inters.map(i=>`
        <div style="padding:10px;border-bottom:0.5px solid var(--border);cursor:pointer" onclick="viewIntervention(${i.id})" onmouseover="this.style.background='var(--bg)'" onmouseout="this.style.background=''">
          <div style="display:flex;align-items:center;gap:6px;margin-bottom:3px;flex-wrap:wrap">
            <span style="font-weight:700;font-size:14px">${traduireType(i.type)}</span>
            <span class="badge ${i.garantie?'g':'hg'}">${i.garantie?t('badge_garantie'):t('garantie_expiree')}</span>
            <span class="badge ${sc(i.statut)}">${traduireStatut(i.statut)}</span>
            <span style="margin-left:auto;font-size:12px;color:var(--text3)">${fd(i.date)}</span>
          </div>
          <div style="font-size:13px;color:var(--text2)">${esc(i.description||'')}</div>
          <div style="font-size:12px;color:var(--text3);margin-top:3px;display:flex;gap:10px;flex-wrap:wrap">
            <span>${i.produits?.length||0} pièce${(i.produits?.length||0)!==1?'s':''}</span>
            ${i.nb_photos?`<span><i class="ti ti-photo" style="font-size:12px"></i> ${i.nb_photos} photo${i.nb_photos>1?'s':''}</span>`:''}
            ${i.nb_commentaires?`<span><i class="ti ti-message" style="font-size:12px"></i> ${i.nb_commentaires}</span>`:''}
            ${i.envoi_numero?`<span><i class="ti ti-send" style="font-size:12px"></i> ${esc(i.envoi_numero)}</span>`:''}
          </div>
        </div>`).join('')}
    </div>`;
}

// ── INTERVENTIONS ─────────────────────────────────────────────────

async function renderInterventions(ttl,c,a){
  ttl.textContent=t('nav_interventions');
  a.innerHTML=`
    <input class="search-bar" placeholder=""+t('cat_search')+"" value="${esc(STATE.q)}" oninput="STATE.q=this.value;renderInterventions(document.getElementById('topbar-title'),document.getElementById('content'),document.getElementById('topbar-actions'))">
    <select class="search-bar" id="filter-statut" onchange="INTER_FILTRE=this.value;renderInterventions(document.getElementById('topbar-title'),document.getElementById('content'),document.getElementById('topbar-actions'))" style="width:140px">
      ${[['',t('tous_statuts')],['Ouvert',t('inter_statut_ouvert')],['En attente',t('inter_statut_attente')],['Fermé',t('inter_statut_ferme')],['Facturé',t('inter_statut_facture')],['__arch__',TR('Archivées')]].map(([v,l])=>`<option value="${v}" ${INTER_FILTRE===v?'selected':''}>${l}</option>`).join('')}
    </select>
    <button class="btn primary" onclick="modalNewIntervention(null,null)"><i class="ti ti-plus"></i>${t('inter_new')}</button>`;
  const _isArch = INTER_FILTRE==='__arch__';
  const list=await API.interventions({q:STATE.q||undefined, statut:_isArch?undefined:(INTER_FILTRE||undefined), archive:_isArch?1:undefined});
  c.innerHTML=`<div class="table-wrap"><table class="t">
    <thead><tr><th>N° SAV</th><th>${t('col_date')}</th><th>${t('col_client')}</th><th>${t('col_modele')} / ${t('col_serie')}</th><th>${t('col_type')}</th><th>${t('col_description')}</th><th>${t('col_garantie')}</th><th>${t('col_statut')}</th><th>${t('col_technicien')}</th><th style="text-align:center">  </th></tr></thead>
    <tbody>${list.map(i=>`<tr onclick="viewIntervention(${i.id})">
      <td class="mono" style="color:var(--accent);font-size:12px">${esc(i.num_sav||'—')}</td><td>${fd(i.date)}</td><td>${esc(i.client_nom||'')}</td>
      <td><div>${esc(i.modele)}</div><div class="mono" style="color:var(--text3)">${esc(i.serie)}</div></td>
      <td>${esc(traduireType(i.type))}</td>
      <td style="max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(i.description||'')}</td>
      <td><span class="badge ${i.garantie?'g':'hg'}">${i.garantie?t('badge_garantie'):t('garantie_expiree')}</span></td>
      <td><span class="badge ${sc(i.statut)}">${traduireStatut(i.statut)}</span>${i.archive?` <span class="badge" style="background:var(--surface-2,#eef1f4);color:var(--text2);border:0.5px solid var(--border-s)" title="${TR('Intervention archivée')}"><i class="ti ti-archive" style="font-size:11px"></i> ${TR('Archivée')}</span>`:''}</td>
      <td>${esc(i.technicien||'')}</td>
      <td style="text-align:center;color:var(--text3);font-size:12px">${i.nb_photos||''}</td>
      <td style="font-size:12px">${esc(i.envoi_transporteur||'—')}</td>
      <td style="font-size:12px">
        ${i.envoi_numero
          ? `<a href="${lienhSuiviInter(i.envoi_transporteur, i.envoi_numero)}" target="_blank" rel="noopener"
               style="color:var(--accent);font-family:monospace;text-decoration:none" title="Suivre le colis">
               <i class="ti ti-external-link" style="font-size:11px"></i> ${esc(i.envoi_numero)}
             </a>`
          : '—'}
      </td>
      <td style="font-size:12px">${i.envoi_date ? fd(i.envoi_date) : '—'}</td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

// ── EXPÉDITIONS ───────────────────────────────────────────────────

async function renderExpeditions(ttl,c,a){
  ttl.textContent=t('exp_title');
  a.innerHTML=`<button class="btn success" onclick="API.exportExcel('expeditions')"><i class="ti ti-file-spreadsheet"></i>${t('rap_export_excel')}</button>`;
  const list=await API.expeditions();
  c.innerHTML=`
    <div style="font-size:13px;color:var(--text2);margin-bottom:12px">${t('exp_subtitle')}</div>
    ${list.length===0?`<div class="empty"><i class="ti ti-truck-delivery"></i>${t('exp_empty')}</div>`:`
    <div class="table-wrap"><table class="t">
      <thead><tr><th>N°</th><th>${t('col_client')}</th><th>${t('inter_fauteuil').replace(' *','')}</th><th>${t('col_transporteur')||'Transporteur'}</th><th>${t('col_suivi')||'N° Suivi'}</th><th>${t('col_date_envoi')||'Date envoi'}</th></tr></thead>
      <tbody>${list.map(i=>`<tr onclick="viewIntervention(${i.id})">
        <td>#${i.id}</td><td>${esc(i.client_nom)}</td>
        <td><div>${esc(i.modele)}</div><div class="mono" style="color:var(--text3)">${esc(i.serie)}</div></td>
        <td>${esc(i.envoi_transporteur||'')}</td>
        <td class="mono">${esc(i.envoi_numero||'')}</td>
        <td>${fd(i.envoi_date)}</td>
        <td><span class="badge ${(i.jours_attente||0)>10?'urgent':(i.jours_attente||0)>5?'attente':'g'}">${i.jours_attente!=null?i.jours_attente+' j':'—'}</span></td>
        <td><span class="badge ${sc(i.statut)}">${traduireStatut(i.statut)}</span></td>
      </tr>`).join('')}</tbody>
    </table></div>`}`;
}

// ── COMMANDES (suivi distributeurs) ─────────────────────────────────
const cmdStatutClass = s => s==='Payé'?'g':s==='Livré'?'g':s==='Facturé'?'facture':s==='Impayé'?'urgent':s==='Expédié'?'attente':s==='Problème'?'urgent':s==='Annulé'?'hg':s==='Avoir'?'hg':s==='En attente confirmation'?'ouvert':s==='À préparer'?'urgent':'ouvert';
// Commande contenant un fauteuil roulant (vs pièces détachées uniquement)
// Colonne « Articles » : toutes les lignes de la commande avec leur quantité exacte (x1, x2…),
// frais d'envoi exclus ; à défaut (ancienne commande sans lignes) le modèle / les accessoires saisis.
const _FRAIS_ART = /frais|\bport\b|livraison|exp[ée]dition|transport|shipping|\benvoi\b|colissimo|chronopost|remise|offert/i;
function articlesCmd(cm){
  const l = (Array.isArray(cm.lignes_resume) ? cm.lignes_resume : []).filter(x => x && String(x.d||'').trim() && !_FRAIS_ART.test(x.d));
  if(l.length){
    const items = l.map(x => `${esc(String(x.d).trim())} <b style="color:var(--accent);white-space:nowrap">x${parseInt(x.q)||1}</b>`);
    const titre = l.map(x => `${String(x.d).trim()} x${parseInt(x.q)||1}`).join('\n');
    return `<span title="${esc(titre)}">${items.join('<span style="color:var(--text3)"> · </span>')}</span>`;
  }
  return esc(cm.modele || (cm.accessoire||'').replace(/\n/g,' · ')) + (cm.quantite&&cm.quantite>1?` <span style="color:var(--text3)">×${cm.quantite}</span>`:'');
}
const estCmdFauteuil = cm => !!(cm.type_fauteuil_neuf || cm.type_fauteuil_demo || cm.commande_type==='fauteuil' || /eloflex/i.test(cm.modele||''));

const STATUTS_CMD = ['Auto','En attente confirmation','À préparer','En préparation','Expédié','Livré','Facturé','Problème','Annulé'];

function isRealTracking(s){
  if(!s) return false;
  const c = s.trim().replace(/\s+/g,'');
  return c.length>=8 && /\d/.test(c) && /^[A-Z0-9\-]+$/i.test(c);
}

// Traduit les valeurs de statut stockées en DB (toujours en français) vers la langue affichée
function tStatut(s){
  const map = {
    'En attente confirmation': 'En attente confirmation',
    'À préparer':     TR('À préparer'),
    'En préparation': t('cmd_en_prep')||'En préparation',
    'Expédié':        t('cmd_expedie')||'Expédié',
    'Livré':          t('cmd_livre')||'Livré',
    'Facturé':        t('cmd_facture_statut')||'Facturé',
    'Avoir':          t('cmd_avoir_statut')||'Avoir',
    'Problème':       t('cmd_probleme')||'Problème',
    'Annulé':         t('cmd_annule')||'Annulé',
  };
  return map[s] || s;
}

let TMP_CMD_LIGNES = []; // Lignes de la commande en cours d'édition

function renderCmdLignes(){
  const el=$('cmd-lignes-list'); if(!el) return;
  if(!TMP_CMD_LIGNES.length){
    el.innerHTML=`<div style="font-size:13px;color:var(--text3);padding:8px 0">${t('cmd_lignes_empty')||'Aucune ligne — importe un BDC ou ajoute une ligne manuellement.'}</div>`;
    return;
  }
  el.innerHTML=`<table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:4px">
    <thead><tr style="background:var(--bg)">
      <th style="padding:5px 8px;text-align:left;color:var(--text2);font-weight:600">${t('col_designation_court')||'Désignation'}</th>
      <th style="padding:5px 8px;text-align:left;color:var(--text2);font-weight:600;width:130px">${t('col_ref_short')||'Référence'}</th>
      <th style="padding:5px 8px;text-align:center;color:var(--text2);font-weight:600;width:60px">${t('col_qte')||'Qté'}</th>
      <th style="width:32px"></th>
    </tr></thead>
    <tbody>${TMP_CMD_LIGNES.map((l,i)=>`<tr style="${i%2===0?'background:var(--surface)':'background:var(--bg)'}">
      <td style="padding:4px 6px">
        <div style="position:relative">
          <input class="form-input cmd-ligne-search" style="font-size:13px;padding:4px 7px"
            value="${esc(l.designation)}"
            placeholder="${t('cat_search_catalogue')||'Taper nom ou référence catalogue…'}"
            oninput="TMP_CMD_LIGNES[${i}].designation=this.value;searchCmdPieces(${i},this.value)"
            onfocus="searchCmdPieces(${i},this.value)"
            onblur="setTimeout(()=>{const d=document.getElementById('cmd-piece-drop-${i}');if(d)d.style.display='none'},150)">
          <div id="cmd-piece-drop-${i}" class="piece-dropdown" style="display:none"></div>
        </div>
      </td>
      <td style="padding:4px 6px">
        <div style="position:relative">
          <input class="form-input mono cmd-ligne-ref" style="font-size:12px;padding:4px 7px" value="${esc(l.reference||'')}" placeholder="${TR("Réf.")}"
            oninput="TMP_CMD_LIGNES[${i}].reference=this.value;searchCmdPieces(${i},this.value,'ref')"
            onfocus="searchCmdPieces(${i},this.value,'ref')"
            onblur="setTimeout(()=>{const d=document.getElementById('cmd-piece-drop-ref-${i}');if(d)d.style.display='none'},150)">
          <div id="cmd-piece-drop-ref-${i}" class="piece-dropdown" style="display:none"></div>
        </div>
      </td>
      <td style="padding:4px 6px"><input class="form-input" type="number" min="1" style="font-size:13px;padding:4px 7px;text-align:center" value="${l.quantite||1}" oninput="TMP_CMD_LIGNES[${i}].quantite=parseInt(this.value)||1"></td>
      <td style="padding:4px 2px"><button class="btn sm danger" onclick="removeCmdLigne(${i})" style="padding:4px 6px"><i class="ti ti-x"></i></button></td>
    </tr>`).join('')}</tbody>
  </table>`;
}

function searchCmdPieces(idx, q, field){
  field = field==='ref' ? 'ref' : 'desig';
  const dropId = field==='ref' ? 'cmd-piece-drop-ref-'+idx : 'cmd-piece-drop-'+idx;
  const drop = document.getElementById(dropId); if(!drop) return;
  const query = (q||'').toLowerCase().trim();
  if(!query){ drop.style.display='none'; return; }
  // Depuis le champ Référence : on privilégie une correspondance sur la réf ; sinon on cherche partout
  let results = CACHE.catalogue.filter(p =>
    p.designation.toLowerCase().includes(query) ||
    (p.ref && p.ref.toLowerCase().includes(query)) ||
    (p.ref_fournisseur && p.ref_fournisseur.toLowerCase().includes(query))
  );
  if(field==='ref'){
    results.sort((a,b)=>{
      const ar=(a.ref||'').toLowerCase().startsWith(query)?0:1;
      const br=(b.ref||'').toLowerCase().startsWith(query)?0:1;
      return ar-br;
    });
  }
  results = results.slice(0,12);
  if(!results.length){ drop.style.display='none'; return; }
  window._CMD_PIECE_RESULTS = window._CMD_PIECE_RESULTS || {};
  window._CMD_PIECE_RESULTS[field+'-'+idx] = results;
  drop.innerHTML = results.map((p,ri) => `<div class="piece-option" onmousedown="event.preventDefault();selectCmdPieceResult(${idx},${ri},'${field}')">
    <div style="font-size:13px;font-weight:600">${esc(p.designation)}</div>
    <div style="font-size:12px;color:var(--text3);display:flex;gap:8px"><span class="mono">${esc(p.ref||'')}</span></div>
  </div>`).join('');
  drop.style.display = 'block';
}

function selectCmdPieceResult(idx, resultIdx, field){
  field = field==='ref' ? 'ref' : 'desig';
  const store = window._CMD_PIECE_RESULTS || {};
  const p = store[field+'-'+idx] ? store[field+'-'+idx][resultIdx] : null;
  if(!p) return;
  TMP_CMD_LIGNES[idx] = { ...TMP_CMD_LIGNES[idx], designation: p.designation||'', reference: p.ref||'' };
  renderCmdLignes();
  // Focus sur le champ Qté de la ligne sélectionnée
  setTimeout(() => {
    const inputs = document.querySelectorAll('.cmd-ligne-search');
    if(inputs[idx]) inputs[idx].closest('tr')?.querySelector('input[type="number"]')?.focus();
  }, 50);
}

function addCmdLigne(){ TMP_CMD_LIGNES.push({designation:'',reference:'',quantite:1}); renderCmdLignes();
  setTimeout(()=>{const inputs=document.querySelectorAll('.cmd-ligne-search');if(inputs.length)inputs[inputs.length-1].focus();},50);
}
function removeCmdLigne(i){ TMP_CMD_LIGNES.splice(i,1); renderCmdLignes(); }

// Génère le lien de suivi officiel du transporteur à partir du n° de suivi.
// Renvoie null si transporteur inconnu/"Autre" ou n° vide (pas de lien à générer dans ce cas).
// Bon(s) de commande Suède générés depuis le devis de la commande (même n° de devis Pennylane) : ligne grisée au-dessus du BDC
function poSuedeLigne(cm){
  let po = cm && cm.po_suede; if (typeof po === 'string') { try { po = JSON.parse(po); } catch(_) { po = null; } }
  if (!Array.isArray(po) || !po.length) return '';
  return `<div style="font-size:11px;line-height:1.2;color:var(--text3);margin-bottom:2px;white-space:nowrap">${po.map(x =>
    `<a href="#" onclick="event.preventDefault();event.stopPropagation();ouvrirPoSuede(${+x.id})" title="${TR('Bon de commande Suède — ouvrir')}" style="color:var(--text3);text-decoration:none"><i class="ti ti-truck-delivery"></i> ${esc(x.n)}</a>`).join(' · ')}</div>`;
}
function ouvrirPoSuede(id){
  try { closeModal(); } catch(_) {}
  window._CSPO = Object.assign(window._CSPO || {}, { vue: 'edition', id: id, cs: null, modifie: false });
  setView('commande-suede', { garderPO: true });
}
window.poSuedeLigne = poSuedeLigne;
window.ouvrirPoSuede = ouvrirPoSuede;

function lienSuiviColis(transporteur, numero){
  if(!transporteur || !numero) return null;
  const n = encodeURIComponent(numero.trim());
  switch(transporteur){
    case 'Chronopost':  return `https://www.chronopost.fr/tracking-no-cms/suivi-page?listeNumerosLT=${n}&langue=fr`;
    case 'Colissimo':   return `https://www.laposte.fr/outils/suivre-vos-envois?code=${n}`;
    case 'La Poste':    return `https://www.laposte.fr/outils/suivre-vos-envois?code=${n}`;
    case 'DSV':         return `https://www.dsv.com/mydsv/tracking-public/?refNumber=${n}&language_region=fr-FR_FR`;
    case 'DB Schenker': return `https://www.dbschenker.com/app/tracking-public/?refNumber=${n}&language_region=fr-FR_FR`;
    case 'UPS':          return `https://www.ups.com/track?loc=fr_FR&tracknum=${n}`;
    default: return null;
  }
}

function majLienSuiviModal(){
  const wrap = $('cmd-lien-suivi-wrap'); if(!wrap) return;
  const numero = gv('cmd-suivi'), transporteur = gv('cmd-transporteur');
  const lien = lienSuiviColis(transporteur, numero);
  wrap.innerHTML = lien
    ? `<a href="${lien}" target="_blank" rel="noopener" class="btn sm" style="display:inline-flex"><i class="ti ti-external-link"></i>${t('cmd_suivre_colis')||'Suivre le colis'}</a>`
    : '';
}
function majLienReliquat(){
  const wrap = $('cmd-reliquat-lien-wrap'); if(!wrap) return;
  const lien = lienSuiviColis(gv('cmd-reliquat-transporteur'), gv('cmd-reliquat-suivi'));
  wrap.innerHTML = lien
    ? `<a href="${lien}" target="_blank" rel="noopener" class="btn sm" style="display:inline-flex"><i class="ti ti-external-link"></i>${TR('Suivre le reliquat')}</a>`
    : '';
}
window.majLienReliquat = majLienReliquat;

async function renderCommandes(ttl,c,a){
  ttl.textContent=t('cmd_title')||'Suivi des commandes';
  a.innerHTML=`<button class="btn success" onclick="API.exportExcel('commandes')"><i class="ti ti-file-spreadsheet"></i>${t('btn_excel')||'Excel'}</button>
    <button class="btn" onclick="syncCommandesVF()"><i class="ti ti-refresh"></i>${t('cmd_sync_vf')||'Synchroniser VosFactures'}</button>
    <button class="btn" onclick="syncPaiementsPennylane(this)"><i class="ti ti-cash"></i>${TR('Vérifier paiements Pennylane')}</button>`;

  // Stats filtrées par l'année sélectionnée (ou année en cours par défaut pour les compteurs)
  const anneeFiltre = CMD_FILTERS.annee ? parseInt(CMD_FILTERS.annee) : new Date().getFullYear();
  const stats = await API.commandesStats(anneeFiltre, _PAYS_FILTRE||CURRENT_USER.pays||'');
  // Le menu déroulant des années vient toujours de par_annee (toutes années, voir backend)
  const years = Object.keys(stats.par_annee||{}).filter(Boolean).sort((x,y)=>y-x);

  c.innerHTML=`
    <div id="doublons-banner"></div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:8px;margin-bottom:14px">
      <div class="stat-card"><div class="stat-label">Total</div><div class="stat-value">${stats.total}</div></div>
      <div class="stat-card"><div class="stat-label">⏳ Attente</div><div class="stat-value">${stats.en_attente||0}</div></div>
      <div class="stat-card" style="cursor:pointer" onclick="CMD_FILTERS.statut='À préparer';render()"><div class="stat-label">${TR('À préparer')}</div><div class="stat-value" style="color:var(--danger)">${stats.a_preparer||0}</div></div>
      <div class="stat-card"><div class="stat-label">${TR('En prép.')}</div><div class="stat-value" style="color:var(--danger)">${stats.en_preparation}</div></div>
      <div class="stat-card"><div class="stat-label">${TR('Expédié')}</div><div class="stat-value" style="color:var(--warning)">${stats.expedie}</div></div>
      <div class="stat-card"><div class="stat-label">${TR('Livré')}</div><div class="stat-value" style="color:var(--success)">${stats.livre}</div></div>
      <div class="stat-card"><div class="stat-label">${TR('Facturé')}</div><div class="stat-value" style="color:var(--accent)">${stats.facture||0}</div></div>
      <div class="stat-card" style="cursor:pointer${stats.impaye>0?';animation:pulse-danger 2s infinite':''}" onclick="STATE.view='commandes';CMD_FILTERS.statut='Impayé';render()" title="${TR("Voir les commandes impayées")}"><div class="stat-label" style="color:var(--danger)">${TR('⚠️ Impayés')}</div><div class="stat-value" style="color:var(--danger)">${stats.impaye||0}</div></div>
      <div class="stat-card"><div class="stat-label">${TR('🔄 Démos')}</div><div class="stat-value" style="color:var(--warning)">${stats.demo||0}</div></div>
      <div class="stat-card"><div class="stat-label">${TR('Problème')}</div><div class="stat-value" style="color:${stats.probleme>0?'var(--danger)':'var(--text)'}">${stats.probleme}</div></div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;align-items:center">
      <button class="btn" id="btn-kanban-toggle" onclick="CMD_VIEW=CMD_VIEW==='liste'?'kanban':'liste';renderCommandesView()" title="Basculer liste / Kanban">
        <i class="ti ${CMD_VIEW==='kanban'?'ti-list':'ti-layout-kanban'}"></i> ${CMD_VIEW==='kanban'?'Liste':'Kanban'}
      </button>
      <button class="btn primary" onclick="modalNouvelleCommande()"><i class="ti ti-plus"></i>${t('cmd_add')||'Nouvelle commande'}</button>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center">
      <input class="form-input" style="max-width:240px;padding:10px 12px;font-size:15px" placeholder="${t('cmd_search')||'Rechercher (distributeur, bdc, série...)'}" value="${esc(CMD_FILTERS.q)}" oninput="CMD_FILTERS.q=this.value;clearTimeout(window._cmdSearchTimer);window._cmdSearchTimer=setTimeout(()=>renderCommandesTable(1),300)">
      <select class="form-input" style="width:auto;padding:10px 12px;font-size:15px" id="cmd-f-type" onchange="CMD_FILTERS.type=this.value;renderCommandesTable(1)">
        <option value="" ${!CMD_FILTERS.type?'selected':''}>${TR('Toutes les commandes')}</option>
        <option value="fauteuil" ${CMD_FILTERS.type==='fauteuil'?'selected':''}>♿ ${TR('Fauteuils')}</option>
        <option value="accessoire" ${CMD_FILTERS.type==='accessoire'?'selected':''}>📦 ${TR('Accessoires')}</option>
      </select>
      <select class="form-input" style="width:auto;padding:10px 12px;font-size:15px" id="cmd-f-annee" onchange="CMD_FILTERS.annee=this.value;CMD_FILTERS.mois='';render()">
        <option value="">${t('cmd_toutes_annees')||'Toutes années'}</option>
        ${years.map(y=>`<option value="${y}" ${CMD_FILTERS.annee==y?'selected':''}>${y}</option>`).join('')}
      </select>
      <select class="form-input" style="width:auto;padding:10px 12px;font-size:15px" id="cmd-f-mois" onchange="CMD_FILTERS.mois=this.value;renderCommandesTable(1)">
        <option value="">Tous les mois</option>
        ${['Janvier','Février','Mars','Avril','Mai','Juin','Juillet','Août','Septembre','Octobre','Novembre','Décembre'].map((m,i)=>`<option value="${i+1}" ${CMD_FILTERS.mois==i+1?'selected':''}>${m}</option>`).join('')}
      </select>
      <select class="form-input" style="width:auto;padding:10px 12px;font-size:15px" id="cmd-f-statut" onchange="CMD_FILTERS.statut=this.value;renderCommandesTable(1)">
        <option value="">${t('cmd_tous_statuts')||'Tous statuts'}</option>
        <option value="En attente confirmation" ${CMD_FILTERS.statut==='En attente confirmation'?'selected':''}>⏳ ${t('cmd_en_attente')||'En attente'}</option>
        <option value="À préparer" ${CMD_FILTERS.statut==='À préparer'?'selected':''}>${TR('À préparer')}</option>
        <option value="En préparation" ${CMD_FILTERS.statut==='En préparation'?'selected':''}>${t('cmd_en_prep')||'En préparation'}</option>
        <option value="Expédié" ${CMD_FILTERS.statut==='Expédié'?'selected':''}>${t('cmd_expedie')||'Expédié'}</option>
        <option value="Livré" ${CMD_FILTERS.statut==='Livré'?'selected':''}>${t('cmd_livre')||'Livré'}</option>
        <option value="Facturé" ${CMD_FILTERS.statut==='Facturé'?'selected':''}>${t('cmd_facture_statut')||'Facturé'}</option>
        <option value="Payé" ${CMD_FILTERS.statut==='Payé'?'selected':''}>${TR('✅ Payé')}</option>
        <option value="Impayé" ${CMD_FILTERS.statut==='Impayé'?'selected':''}>${TR('⚠️ Impayé')}</option>
        <option value="Avoir" ${CMD_FILTERS.statut==='Avoir'?'selected':''}>${t('cmd_avoir_statut')||'Avoir'}</option>
        <option value="Problème" ${CMD_FILTERS.statut==='Problème'?'selected':''}>${t('cmd_probleme')||'Problème'}</option>
        <option value="Annulé" ${CMD_FILTERS.statut==='Annulé'?'selected':''}>${t('cmd_annule')||'Annulé'}</option>
      </select>
      <input class="form-input" style="width:auto;max-width:180px;padding:10px 12px;font-size:15px" id="cmd-f-distrib" placeholder="${t('cmd_filtre_distrib')||'Filtrer distributeur'}" value="${esc(CMD_FILTERS.distributeur)}" oninput="CMD_FILTERS.distributeur=this.value;renderCommandesTable(1)">
      <button class="btn sm" onclick="toggleColsPanel()" title="Colonnes visibles"><i class="ti ti-layout-columns"></i></button>
      ${CMD_FILTERS.distributeur||CMD_FILTERS.statut||CMD_FILTERS.q||CMD_FILTERS.mois||CMD_FILTERS.type
        ? `<button class="btn sm" onclick="CMD_FILTERS={annee:CMD_FILTERS.annee,mois:'',statut:'',groupe:'',distributeur:'',q:'',type:''};render()" title="Effacer filtres"><i class="ti ti-x"></i></button>`:''}
    </div>
    <div id="cmd-cols-panel" style="display:none;padding:10px 14px;margin-bottom:8px;background:rgba(255,255,255,.55);border:0.5px solid var(--border);border-radius:var(--radius);backdrop-filter:blur(12px)">
      <div style="font-size:12px;font-weight:700;color:var(--text2);margin-bottom:8px;text-transform:uppercase">Colonnes optionnelles</div>
      <div style="display:flex;gap:16px;flex-wrap:wrap">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.num_annuel?'checked':''} onchange="CMD_COLS.num_annuel=this.checked;saveCmdCols();renderCommandesTable(1)"> # N° annuel</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.paiement?'checked':''} onchange="CMD_COLS.paiement=this.checked;saveCmdCols();renderCommandesTable(1)"> 💳 Paiement VF</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.facture?'checked':''} onchange="CMD_COLS.facture=this.checked;saveCmdCols();renderCommandesTable(1)"> ${TR('N° Facture')}</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.date_facture?'checked':''} onchange="CMD_COLS.date_facture=this.checked;saveCmdCols();renderCommandesTable(1)"> Date facturation</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.demo_origine?'checked':''} onchange="CMD_COLS.demo_origine=this.checked;saveCmdCols();renderCommandesTable(1)"> ${TR('🔄 Origine démo')}</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.edi?'checked':''} onchange="CMD_COLS.edi=this.checked;saveCmdCols();renderCommandesTable(1)"> ${TR('💳 EDI (prélèvement)')}</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.pays?'checked':''} onchange="CMD_COLS.pays=this.checked;saveCmdCols();renderCommandesTable(1)"> 🌍 Pays</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.retour?'checked':''} onchange="CMD_COLS.retour=this.checked;saveCmdCols();renderCommandesTable(1)"> ${TR('↩ Retour')}</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.date_retour?'checked':''} onchange="CMD_COLS.date_retour=this.checked;saveCmdCols();renderCommandesTable(1)"> ${TR("📅 Date retour")}</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px"><input type="checkbox" ${CMD_COLS.notes?'checked':''} onchange="CMD_COLS.notes=this.checked;saveCmdCols();renderCommandesTable(1)"> ${TR("📝 Notes")}</label>
      </div>
    </div>
      ${CMD_FILTERS.distributeur
        ? `<span style="display:flex;align-items:center;gap:5px;padding:4px 10px;background:var(--accent-bg);border:0.5px solid var(--accent);border-radius:var(--radius);font-size:13px;color:var(--accent);font-weight:600">
            <i class="ti ti-building-store" style="font-size:13px"></i>
            ${esc(CMD_FILTERS.distributeur)}
            <button onclick="CMD_FILTERS.distributeur='';renderCommandesTable(1)" style="background:none;border:none;cursor:pointer;color:var(--accent);padding:0;line-height:1;font-size:15px" title="Retirer ce filtre">×</button>
           </span>`
        : ''}
    </div>
    <div id="cmd-table-wrap"></div>`;
  await renderCommandesView();
  chargerDoublonsBanner();
}

async function renderCommandesView(){
  if(CMD_VIEW==='kanban') return renderCommandesKanban();
  return renderCommandesTable(1);
}

async function renderCommandesTable(page=1){
  const wrap=$('cmd-table-wrap'); if(!wrap) return;
  wrap.innerHTML=`<div class="empty" style="padding-top:30px"><i class="ti ti-loader-2"></i>${t('msg_chargement')}</div>`;
  const PER_PAGE = 100;
  const res = await API.commandes({
    annee: CMD_FILTERS.annee, mois: CMD_FILTERS.mois, statut: CMD_FILTERS.statut,
    distributeur: CMD_FILTERS.distributeur, q: CMD_FILTERS.q, type: CMD_FILTERS.type,
    per_page: PER_PAGE, page
  });
  const list = res.rows||[];
  const total = res.total || list.length;
  const nbPages = Math.ceil(total / PER_PAGE);

  if(!list.length){ wrap.innerHTML=`<div class="empty"><i class="ti ti-clipboard-list"></i>${t('cmd_empty')||'Aucune commande trouvée'}</div>`; return; }

  // Navigation pagination
  const nav = nbPages > 1 ? `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;padding:8px 14px;background:rgba(255,255,255,.55);border:0.5px solid var(--border);border-radius:12px;backdrop-filter:blur(8px);font-size:14px">
      <button class="btn sm" ${page<=1?'disabled':''} onclick="renderCommandesTable(1)" title="${TR("Première page")}"><i class="ti ti-chevron-left-pipe"></i></button>
      <button class="btn sm" ${page<=1?'disabled':''} onclick="renderCommandesTable(${page-1})"><i class="ti ti-chevron-left"></i></button>
      <span style="color:var(--text2);display:flex;align-items:center;gap:6px">
        Page <b>${page}</b> /
        <input type="number" min="1" max="${nbPages}" value="${page}"
          style="width:52px;padding:3px 6px;border:0.5px solid var(--border-dark);border-radius:6px;background:rgba(255,255,255,.7);font-size:13px;font-weight:600;text-align:center;color:var(--text)"
          onkeydown="if(event.key==='Enter'){const p=parseInt(this.value);if(p>=1&&p<=${nbPages})renderCommandesTable(p);}"
          onblur="const p=parseInt(this.value);if(p>=1&&p<=${nbPages})renderCommandesTable(p);"
          onclick="this.select()">
        <b>${nbPages}</b>
      </span>
      <button class="btn sm" ${page>=nbPages?'disabled':''} onclick="renderCommandesTable(${page+1})"><i class="ti ti-chevron-right"></i></button>
      <button class="btn sm" ${page>=nbPages?'disabled':''} onclick="renderCommandesTable(${nbPages})" title="${TR("Dernière page")}"><i class="ti ti-chevron-right-pipe"></i></button>
      <span style="color:var(--text3);font-size:13px">${total} résultat(s)</span>
    </div>` : `<div style="font-size:13px;color:var(--text2);margin-bottom:8px">${total} ${t('cmd_resultats')||'résultat(s)'}</div>`;

  wrap.innerHTML=`${nav}
    <div class="table-wrap"><table class="t">
      <thead><tr>
        ${CMD_COLS.num_annuel?'<th style="width:40px;text-align:center;color:var(--text3)">#</th>':''}
        <th>${t('col_date')||'Date'}</th><th style="width:75px">Groupe</th>
        ${CMD_COLS.pays&&!CURRENT_USER.pays?'<th style="width:80px">Pays</th>':''}
        <th>${t('col_client')||'Distributeur'}</th>
        <th>${t('cmd_bdc')||'Bdc'}</th><th style="width:30px;text-align:center" title="${TR("Type : fauteuil roulant ou pièces détachées")}"><i class="ti ti-wheelchair"></i></th><th>Articles</th>
        <th>${t('cmd_suivi')||'N° suivi'}</th><th>${TR("Date livraison")}</th><th>${t('cmd_serie')||'N° série'}</th>
        ${CMD_COLS.facture?`<th>${t('cmd_facture')||'N° Facture'}</th>`:''}
        ${CMD_COLS.date_facture?'<th>Date facturation</th>':''}
        ${CMD_COLS.demo_origine?'<th>'+TR("🔄 Origine démo")+'</th>':''}
        ${CMD_COLS.edi?'<th>💳 EDI</th>':''}
        ${CMD_COLS.paiement?'<th>Paiement</th>':''}
        ${CMD_COLS.retour?'<th>'+TR("↩ Retour")+'</th>':''}
        ${CMD_COLS.date_retour?'<th>'+TR("Date retour")+'</th>':''}
        ${CMD_COLS.notes?'<th>'+TR("📝 Notes")+'</th>':''}
        <th>${t('col_statut')||'Statut'}</th><th></th>
      </tr></thead>
      <tbody>${list.map(cm=>`<tr onclick="modalCommande(${cm.id})">
        ${CMD_COLS.num_annuel?`<td style="text-align:center;font-size:12px;color:var(--text3);font-weight:600">${cm.num_annuel||''}</td>`:''}
        <td>${fd(cm.date_commande)}</td>
        <td><span style="font-size:12px;color:var(--text2)">${esc(cm.groupe||'')}</span></td>
        ${CMD_COLS.pays&&!CURRENT_USER.pays?`<td><span style="font-size:12px;color:var(--text2)">${esc(cm.pays||'')}</span></td>`:''}
        <td><span style="cursor:pointer;color:var(--accent)" onclick="event.stopPropagation();CMD_FILTERS.distributeur='${esc(cm.distributeur_nom)}';render()" title="${TR("Filtrer par ce distributeur")}">${esc(cm.distributeur_nom)}</span> ${cm.client_id?`<button onclick="event.stopPropagation();setView('client',{clientId:${cm.client_id}})" title="${TR("Ouvrir la fiche client")}" style="background:none;border:none;cursor:pointer;padding:1px 3px;color:var(--text3);vertical-align:middle" class="btn-fiche-client"><i class="ti ti-user" style="font-size:12px"></i></button>`:`<span title="${TR("Commande non rattachée à une fiche client")}" style="color:var(--border-s);padding:1px 3px;font-size:12px"><i class="ti ti-user-off"></i></span>`}</td>
        <td class="mono">${poSuedeLigne(cm)}${esc(cm.bdc||'')}${cm.num_commande_distrib?` <span style="color:var(--text3);font-size:12px">(${esc(cm.num_commande_distrib)})</span>`:''}</td>
        <td style="text-align:center">${estCmdFauteuil(cm)
          ? `<span class="cmd-fauteuil-ic" title="Commande fauteuil roulant${cm.modele?' — '+esc(cm.modele):''}"><i class="ti ti-wheelchair"></i></span>`
          : `<i class="ti ti-box" style="color:var(--text3);font-size:14px" title="${TR("Pièces détachées")}"></i>`}</td>
        <td>${articlesCmd(cm)}${cm.origine==='showroom'?` <span class="badge" style="font-size:11px;background:#9333ea18;color:#9333ea;border:0.5px solid #9333ea44" title="${TR('Entrée showroom : fauteuil reçu de Suède sans bon de commande — hors numérotation et statistiques de ventes')}">🏬 ${TR('Showroom')}</span>`:''}${cm.modele_demo&&cm.origine!=='showroom'?` <span class="badge hg" style="font-size:11px" title="${cm.demo_rappel_date&&!cm.demo_suivi_resultat?TR('Retour prévu le')+' '+fd(String(cm.demo_rappel_date).slice(0,10)):''}">🔄 ${t('cmd_demo_badge')||'Démo'} ${+cm.demo_duree_mois||1} ${TR('mois')}</span>`:''}${cm.nb_confirmations?` <span title="${TR('Confirmation du distributeur archivée')}" style="font-size:12px">📎</span>`:''}${(cm.est_avoir||/avoir/i.test(cm.informations||''))?` <span class="badge urgent" style="font-size:11px" title="${TR("Cette commande porte un avoir (retour / remboursement) — voir le champ Informations")}">↩ Avoir</span>`:''}${cm.origine==='sav'?` <span class="badge hg" style="font-size:11px" title="Commande issue d'un SAV facturé (hors stats de ventes)">🛠️ SAV</span>`:''}</td>
        <td class="mono">${(()=>{
          if(!cm.num_suivi) return '';
          if(isRealTracking(cm.num_suivi)){
            const l=lienSuiviColis(cm.transporteur,cm.num_suivi);
            return esc(cm.num_suivi)+(l?` <a href="${l}" target="_blank" rel="noopener" onclick="event.stopPropagation()"><i class="ti ti-external-link" style="color:var(--accent)"></i></a>`:'');
          }
          return `<span style="color:var(--text3);font-size:12px" title="${esc(cm.num_suivi)}">${esc(cm.num_suivi)}</span>`;
        })()}</td>
        <td style="font-size:13px;color:var(--text2)">${cm.date_livraison?fd(cm.date_livraison):'—'}</td>
        <td class="mono">${esc(cm.num_serie||'')}</td>
        ${CMD_COLS.facture?`<td class="mono" style="font-size:12px">${esc(cm.num_facture||'')}</td>`:''}
        ${CMD_COLS.date_facture?`<td style="font-size:12px;color:var(--text2)">${cm.date_livraison&&cm.num_facture?fd(cm.date_livraison):'—'}</td>`:''}
        ${CMD_COLS.demo_origine?`<td style="font-size:12px">${cm.demo_origine_nom?`<span class="badge hg" title="${TR("Origine démo")}">🔄 ${esc(cm.demo_origine_nom)}</span>`:'—'}</td>`:''}
        ${CMD_COLS.edi?`<td>${cm.client_edi?'<span class="badge ouvert" style="font-size:11px">💳 EDI</span>':'—'}</td>`:''}
        ${CMD_COLS.paiement?`<td>${cm.facture_paiement_statut?
  `<span class="badge ${(cm.facture_paiement_statut==='paye'||cm.facture_paiement_statut==='payé'||cm.facture_paiement_statut==='paid')?'g':(cm.facture_paiement_statut==='impaye'||cm.facture_paiement_statut==='impayé')?'urgent':cm.facture_paiement_statut==='partiel'?'hg':'attente'}" style="font-size:11px">${
    (cm.facture_paiement_statut==='paye'||cm.facture_paiement_statut==='payé'||cm.facture_paiement_statut==='paid')?'✅ Payé':
    (cm.facture_paiement_statut==='impaye'||cm.facture_paiement_statut==='impayé')?'⚠️ Impayé':
    cm.facture_paiement_statut==='partiel'?'🔸 Partiel':'⏳ En attente'
  }${cm.facture_date_echeance&&cm.facture_paiement_statut!=='payé'?` <span style="font-size:10px;opacity:.8">${fd(cm.facture_date_echeance)}</span>`:''}</span>`
  :'—'}</td>`:''}
        ${CMD_COLS.retour?`<td class="mono" style="font-size:12px">${esc(cm.num_retour||'—')}</td>`:''}
        ${CMD_COLS.date_retour?`<td style="font-size:12px;color:var(--text2)">${cm.date_retour?fd(cm.date_retour):'—'}</td>`:''}
        ${CMD_COLS.notes?`<td style="font-size:12px;color:var(--text2)" title="${esc(cm.derniere_note||'')}"><div style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${cm.notes_count?esc(cm.derniere_note||'')+(cm.notes_count>1?` <span style="color:var(--text3)">(+${cm.notes_count-1})</span>`:''):'<span style="color:var(--text3)">—</span>'}</div></td>`:''}
        <td onclick="event.stopPropagation()" style="position:relative">
          <span class="badge ${cmdStatutClass(cm.statut_calc)}" style="cursor:pointer" onclick="toggleStatutMenu(event,${cm.id},'${esc(cm.statut||'Auto')}')">${esc(tStatut(cm.statut_calc))} <i class="ti ti-chevron-down" style="font-size:10px;opacity:.6"></i></span>
        </td>
        <td style="text-align:center">
          ${cm.client_final ? clientFinalBadge(cm) : ''}
          ${cm.num_retour?`<i class="ti ti-arrow-back-up" style="color:var(--danger);margin-left:2px" title="Retour : ${esc(cm.num_retour)}${cm.date_retour?' — reçu le '+fd(cm.date_retour):''}"></i>`:''}
          ${cm.informations?`<i class="ti ti-info-circle" style="color:var(--text2);margin-left:2px;cursor:help" title="${esc(cm.informations)}"></i>`:''}
          ${(!CMD_COLS.notes && cm.notes_count)?`<i class="ti ti-message-circle" style="color:var(--accent);margin-left:2px;cursor:help" title="${esc(cm.derniere_note||'')}${cm.notes_count>1?' (+'+(cm.notes_count-1)+' note'+(cm.notes_count>2?'s':'')+')':''}"></i>`:''}
          ${cm.reliquat?`<i class="ti ti-clock-exclamation" style="color:var(--warning);margin-left:2px" title="Reliquat${cm.reliquat_description?' : '+cm.reliquat_description:''}"></i>`:''}
          ${(cm.reliquat && cm.reliquat_suivi && lienSuiviColis(cm.reliquat_transporteur,cm.reliquat_suivi))?`<a href="${lienSuiviColis(cm.reliquat_transporteur,cm.reliquat_suivi)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" style="color:var(--warning);margin-left:2px" title="${TR('Suivre le reliquat')} : ${esc(cm.reliquat_suivi)}"><i class="ti ti-truck-delivery"></i></a>`:''}
          ${cm.proforma?`<i class="ti ti-file-invoice" style="color:${cm.proforma_payee?'var(--success)':'var(--warning)'};margin-left:2px" title="${cm.proforma_payee?TR('Proforma réglée — OK expédition'):TR('Proforma en attente de règlement')}${cm.num_proforma?' ('+esc(cm.num_proforma)+')':''}"></i>`:''}
        </td>
      </tr>`).join('')}</tbody>
    </table></div>
    ${nbPages > 1 ? nav : ''}`;
}

// Correspondance réseau distributeur (reseau_carte) → libellé du champ "Groupe" des commandes
var RESEAU_VERS_GROUPE = {
  base: 'De base', bastide: 'Bastide', providom: 'Providom',
  districlub: 'Distri club', negocies: 'Négocié', capvital: 'Cap Vital'
};

// Pré-remplit le "Groupe" d'une commande à partir du réseau du distributeur saisi,
// seulement si le champ Groupe est encore vide (ne jamais écraser un choix manuel).
// ── Autocomplétion du distributeur dans la modale de commande ──
// Propose les fiches clients existantes quand on tape le nom ; en sélectionnant
// une proposition on fixe le client_id exact (évite les doublons/amalgames à la création).
function searchCmdDistrib(q){
  const drop = document.getElementById('cmd-distrib-drop'); if(!drop) return;
  const src = Array.isArray(window._ALL_CLIENTS) ? window._ALL_CLIENTS : (window._ALL_CLIENTS && window._ALL_CLIENTS.rows) || [];
  const query = (q||'').toLowerCase().trim();
  if(!query){ drop.style.display='none'; return; }
  const results = src.filter(c =>
    (c.nom && c.nom.toLowerCase().includes(query)) ||
    (c.ville && c.ville.toLowerCase().includes(query))
  ).slice(0,15);
  if(!results.length){ drop.style.display='none'; return; }
  drop.innerHTML = results.map(c => `<div class="piece-option" onmousedown="event.preventDefault();selectCmdDistrib(${c.id},'${(c.nom||'').replace(/'/g,"\\'")}')">
    <div style="font-size:13px;font-weight:600">${esc(c.nom||'')}</div>
    <div style="font-size:12px;color:var(--text3)">${esc(c.ville||'')}${c.cp?' ('+esc(c.cp)+')':''}</div>
  </div>`).join('');
  drop.style.display = 'block';
}
function cmdDistribInput(v){
  // Saisie manuelle → on annule tout client_id sélectionné précédemment (nouveau distributeur possible)
  const hid = document.getElementById('cmd-client-id'); if(hid) hid.value='';
  searchCmdDistrib(v);
}
function selectCmdDistrib(id, nom){
  const inp = document.getElementById('cmd-distrib');
  const hid = document.getElementById('cmd-client-id');
  if(inp) inp.value = nom;
  if(hid) hid.value = id;
  const drop = document.getElementById('cmd-distrib-drop'); if(drop) drop.style.display='none';
  prefillGroupeDepuisDistrib();
}

async function prefillGroupeDepuisDistrib(){
  var champGroupe = document.getElementById('cmd-groupe');
  var champDistrib = document.getElementById('cmd-distrib');
  if (!champGroupe || !champDistrib) return;
  if (champGroupe.value) return; // déjà renseigné → on respecte le choix
  var nom = champDistrib.value.trim();
  if (!nom) return;
  try {
    var r = await API.reseauParNom(nom);
    if (r && r.reseau && RESEAU_VERS_GROUPE[r.reseau] && !champGroupe.value) {
      champGroupe.value = RESEAU_VERS_GROUPE[r.reseau];
    }
  } catch(_) { /* silencieux : le pré-remplissage est un confort, pas un blocage */ }
}
window.prefillGroupeDepuisDistrib = prefillGroupeDepuisDistrib;

// ── Nouvelle commande : fenêtre initiale d'import VosFactures / Pennylane ──────────
function modalNouvelleCommande(){
  window._NC_SOURCE = 'pennylane';
  showModal(`
    <div class="modal-header">
      <i class="ti ti-clipboard-plus" style="font-size:19px;color:var(--accent)"></i>
      <h2 style="flex:1">${t('cmd_add')||'Nouvelle commande'}</h2>
      <button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button>
    </div>
    <div style="padding:22px;display:flex;flex-direction:column;gap:14px">
      <div style="font-size:14px;color:var(--text2)">${TR('Importer une commande depuis son numéro :')}</div>
      <div style="display:flex;gap:8px">
        <button type="button" id="nc-src-pl" class="btn" onclick="ncSetSource('pennylane')" style="flex:1"><i class="ti ti-brand-stripe"></i> Pennylane</button>
        <button type="button" id="nc-src-vf" class="btn" onclick="ncSetSource('vf')" style="flex:1"><i class="ti ti-file-invoice"></i> VosFactures</button>
      </div>
      <div>
        <label class="form-label">${TR('Numéro de commande (BDC / devis)')}</label>
        <input class="form-input mono" id="nc-numero" placeholder="${TR("Numéro Pennylane ou VosFactures")}" onkeydown="if(event.key==='Enter')importerNouvelleCommande()" oninput="bdcDoublonVerifier(this.value,'nc-doublon')" style="width:100%">
      </div>
      <div id="nc-doublon"></div>
      <div id="nc-msg" style="font-size:13px;color:var(--text3);min-height:16px"></div>
      <div style="display:flex;gap:8px;justify-content:space-between;margin-top:4px">
        <button class="btn" type="button" onclick="closeModal();modalCommande()"><i class="ti ti-edit"></i> Saisie manuelle</button>
        <button class="btn primary" type="button" onclick="importerNouvelleCommande()"><i class="ti ti-download"></i> Importer</button>
      </div>
    </div>
  `);
  setTimeout(function(){ ncSetSource('pennylane'); var i=document.getElementById('nc-numero'); if(i) i.focus(); }, 50);
}
function ncSetSource(src){
  window._NC_SOURCE = src;
  [['vf','vf'],['pl','pennylane']].forEach(function(k){
    var b=document.getElementById('nc-src-'+k[0]); if(b) b.classList.toggle('primary', src===k[1]);
  });
}
async function importerNouvelleCommande(){
  var numero=(document.getElementById('nc-numero').value||'').trim();
  var src=window._NC_SOURCE||'vf';
  var msg=document.getElementById('nc-msg');
  if(!numero){ if(msg) msg.innerHTML='<span style="color:var(--danger)">'+TR("Indique d’abord un numéro.")+'</span>'; return; }
  if(msg) msg.innerHTML='<i class="ti ti-loader-2"></i> Recherche dans '+(src==='pennylane'?'Pennylane':'VosFactures')+'…';
  var today=new Date().toISOString().slice(0,10);
  try{
    var r = src==='pennylane' ? await API.pennylane_bdc_lookup(numero) : await API.vfBdcLookup(numero);
    if(r && r.configured===false){ if(msg) msg.innerHTML='<span style="color:var(--danger)">'+(src==='pennylane'?'Pennylane':'VosFactures')+' non configuré.</span>'; return; }
    if(r && r.found){
      var estFauteuil=/eloflex/i.test(r.modele||'');
      var prefill={
        statut:'Auto',
        distributeur_nom: r.distributeur||'',
        pl_customer_id: (src==='pennylane' && r.pl_customer_id) ? r.pl_customer_id : '',
        bdc: r.numero||numero,
        quantite: r.quantite||1,
        modele: r.modele||'',
        modele_demo: !!r.modele_demo,
        lignes: r.lignes||[],
        date_commande: today,          // date du jour, pas celle tirée de VF/Pennylane
        bdc_source: src,
        bdc_doc_id: (r.vf_id!=null? String(r.vf_id) : ''),
        commande_type: estFauteuil ? 'fauteuil' : (r.modele ? 'pieces' : '')
      };
      if(estFauteuil){ if(r.modele_demo) prefill.type_fauteuil_demo=true; else prefill.type_fauteuil_neuf=true; }
      else if(r.modele){ prefill.type_pieces=true; }
      // Doublon : commande déjà enregistrée avec ce BDC → on prévient AVANT d'ouvrir le formulaire
      var ex = await bdcDoublonVerifier(prefill.bdc, 'nc-doublon', prefill.bdc_doc_id, null, true);
      if(ex && ex.length){
        window._NC_PREFILL = prefill;
        if(msg) msg.innerHTML='<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px"><button class="btn sm" type="button" onclick="closeModal();modalCommande('+ex[0].id+')"><i class="ti ti-external-link"></i> '+TR('Ouvrir la commande existante')+'</button><button class="btn sm" type="button" onclick="closeModal();modalCommande(null, window._NC_PREFILL)"><i class="ti ti-copy"></i> '+TR('Créer quand même')+'</button></div>';
        return;
      }
      closeModal();
      modalCommande(null, prefill);
    } else if(r && r.suggestions && r.suggestions.length){
      // Numéro sans suffixe : Pennylane numérote avec -1/-2/-3 → proposer les documents correspondants
      var chips=r.suggestions.map(function(sg){
        var lbl=esc(sg.numero)+(sg.distributeur?(' — '+esc(sg.distributeur)):'');
        return '<button class="btn sm" type="button" style="margin:2px;text-align:left" onclick="ncChoisirNumero(\''+String(sg.numero).replace(/[^A-Za-z0-9_-]/g,'')+'\')"><i class="ti ti-file-invoice"></i> '+lbl+'</button>';
      }).join('');
      if(msg) msg.innerHTML='<div style="color:var(--warning);margin-bottom:6px">'+TR('Numéro incomplet — Pennylane ajoute un suffixe. Choisissez le bon document :')+'</div><div style="display:flex;flex-direction:column;gap:2px">'+chips+'</div>';
    } else {
      // Introuvable → formulaire vide avec le numéro pré-rempli (saisie manuelle)
      if(msg) msg.innerHTML='<span style="color:var(--warning)">Introuvable dans '+(src==='pennylane'?'Pennylane':'VosFactures')+' — ouverture en saisie manuelle…</span>';
      var ex2 = await bdcDoublonVerifier(numero, 'nc-doublon', null, null, true);
      if(ex2 && ex2.length){
        window._NC_PREFILL = { statut:'Auto', quantite:1, bdc:numero, date_commande:today, bdc_source:src };
        if(msg) msg.innerHTML='<span style="color:var(--warning)">'+TR('Introuvable dans ')+(src==='pennylane'?'Pennylane':'VosFactures')+'.</span><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px"><button class="btn sm" type="button" onclick="closeModal();modalCommande('+ex2[0].id+')"><i class="ti ti-external-link"></i> '+TR('Ouvrir la commande existante')+'</button><button class="btn sm" type="button" onclick="closeModal();modalCommande(null, window._NC_PREFILL)"><i class="ti ti-edit"></i> '+TR('Saisie manuelle quand même')+'</button></div>';
        return;
      }
      setTimeout(function(){ closeModal(); modalCommande(null, { statut:'Auto', quantite:1, bdc:numero, date_commande:today, bdc_source:src }); }, 600);
    }
  }catch(e){ if(msg) msg.innerHTML='<span style="color:var(--danger)">Erreur : '+esc(e.message)+'</span>'; }
}
// Lien direct vers une pièce dans l'interface Pennylane
//   devis → Devis (estimate_id) · BDC / BL / proforma → Documents commerciaux (document_id) · facture → Factures clients (invoice_id)
function urlPennylane(kind, id){
  const base = 'https://app.pennylane.com/companies/' + (typeof PL_COMPANY_ID!=='undefined' && PL_COMPANY_ID ? PL_COMPANY_ID : '22996810') + '/clients/';
  const k = String(kind||'');
  if(!id) return base + (/invoice/.test(k) ? 'customer_invoices' : /commercial|bdc|bl/.test(k) ? 'customer_invoicing_documents' : 'customer_estimates');
  if(/customer_invoice|facture/.test(k)) return base + 'customer_invoices?invoice_id=' + encodeURIComponent(id);
  if(/commercial|bdc|bl/.test(k))        return base + 'customer_invoicing_documents?document_id=' + encodeURIComponent(id);
  return base + 'customer_estimates?estimate_id=' + encodeURIComponent(id);
}
window.urlPennylane = urlPennylane;
// Retrouve une pièce Pennylane par son numéro puis l'ouvre dans l'interface Pennylane
async function ouvrirPennylaneParNumero(numero, defautKind){
  const win = window.open('about:blank','_blank');
  const go = u => { if(win && !win.closed) win.location.href = u; else window.open(u,'_blank','noopener'); };
  try{
    const r = await API.pennylane_bdc_lookup(numero);
    if(r && r.configured===false){ if(win) win.close(); toast(TR('Pennylane non configuré'),'ti-alert-circle','var(--warning)'); return; }
    if(r && r.found && r.vf_id) go(urlPennylane(r.kind, r.vf_id));
    else { go(urlPennylane(defautKind)); toast(TR('Pièce non trouvée dans Pennylane — liste ouverte'),'ti-alert-circle','var(--warning)'); }
  }catch(_){ go(urlPennylane(defautKind)); }
}
window.ouvrirPennylaneParNumero = ouvrirPennylaneParNumero;
// Ouvre le bon de commande dans le bon système (VosFactures ou Pennylane)
function ouvrirBdcSource(){
  var src=(document.getElementById('cmd-bdc-source')||{}).value||'';
  var docid=(document.getElementById('cmd-bdc-docid')||{}).value||'';
  var bdc=(document.getElementById('cmd-bdc').value||'').trim();
  if(src==='pennylane'){
    if(bdc){ ouvrirPennylaneParNumero(bdc, 'quotes'); return; }
    window.open(urlPennylane('quotes', docid||null), '_blank', 'noopener');
    return;
  }
  ouvrirDansVF(docid||null, bdc);
}
// Ouvrir le BDC / devis dans le système choisi (VosFactures OU Pennylane), pour consulter l'un ou l'autre
async function ouvrirBdcDans(sys){
  var src=(document.getElementById('cmd-bdc-source')||{}).value||'';
  var docid=(document.getElementById('cmd-bdc-docid')||{}).value||'';
  var bdc=(document.getElementById('cmd-bdc').value||'').trim();
  if(sys==='pennylane'){
    var win=window.open('about:blank','_blank');
    var go=function(u){ if(win && !win.closed){ win.location.href=u; } else { window.open(u,'_blank','noopener'); } };
    if(!bdc){ if(win)win.close(); toast(TR('Renseigne d\'abord le numéro'),'ti-alert-circle','var(--warning)'); return; }
    try{
      // On récupère le lien de consultation direct du document (public_file_url)
      var r=await API.pennylane_bdc_lookup(bdc);
      if(r && r.configured===false){ if(win)win.close(); toast(TR('Pennylane non configuré'),'ti-alert-circle','var(--warning)'); return; }
      if(r && r.found && r.url_doc){ go(r.url_doc); }
      else if(r && r.found && r.vf_id){ go(urlPennylane(r.kind, r.vf_id)); }
      else { go(urlPennylane('quotes')); toast(TR('Pièce non trouvée dans Pennylane — liste ouverte'),'ti-alert-circle','var(--warning)'); }
    }catch(e){ go(urlPennylane('quotes')); }
    return;
  }
  // VosFactures : ID direct seulement si la pièce vient bien de VosFactures, sinon recherche par n°
  ouvrirDansVF((src==='vf' && docid) ? docid : null, bdc);
}
window.ouvrirBdcDans=ouvrirBdcDans;
// ── Doublon de BDC : vérifié dès la saisie (nouvelle commande + champ BDC de la fiche commande) ──
// zoneId : élément où afficher l'avertissement ; immediat : sans attendre la fin de la frappe (renvoie la liste)
let _bdcDblT = null, _bdcDblSeq = 0;
async function bdcDoublonVerifier(bdc, zoneId, docId, saufId, immediat){
  const z = document.getElementById(zoneId);
  bdc = String(bdc||'').trim();
  clearTimeout(_bdcDblT);
  const seq = ++_bdcDblSeq;
  if(bdc.replace(/[^A-Za-z0-9]/g,'').length < 3 && !docId){ if(z) z.innerHTML=''; return []; }
  if(!immediat){ _bdcDblT = setTimeout(()=>bdcDoublonVerifier(bdc, zoneId, docId, saufId, true), 400); return; }
  let rows = [];
  try{ rows = (await API.get('/commandes/bdc-existant?bdc='+encodeURIComponent(bdc)+(docId?'&doc_id='+encodeURIComponent(docId):'')+(saufId?'&sauf='+saufId:''))).commandes || []; }catch(_){ return []; }
  if(seq !== _bdcDblSeq) return rows;
  const z2 = document.getElementById(zoneId);
  if(!z2) return rows;
  if(!rows.length){ z2.innerHTML=''; return rows; }
  const fdt = d => d ? fd(String(d).slice(0,10)) : '';
  z2.innerHTML = `<div style="margin-top:6px;border:1px solid #F5C26B;background:#FFF7E8;border-radius:9px;padding:8px 10px;font-size:12.5px;color:#7a4b00">
    <div style="font-weight:700;margin-bottom:4px"><i class="ti ti-copy"></i> ${rows.length>1?TR('Doublon possible : ce BDC est déjà enregistré dans')+' '+rows.length+' '+TR('commandes'):TR('Doublon possible : ce BDC est déjà enregistré')}</div>
    ${rows.map(r=>`<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:2px 0">
      <span class="mono" style="font-weight:600">${esc(r.bdc||'')}</span>
      <span>${esc(r.client_nom||r.distributeur_nom||'—')}</span>
      <span style="color:#9a6a1a">${[fdt(r.date_commande), [r.modele, r.num_serie].filter(Boolean).join(' '), r.statut].filter(Boolean).map(esc).join(' · ')}</span>
      <span style="flex:1"></span>
      <button class="btn sm" type="button" onclick="closeModal();setTimeout(()=>modalCommande(${r.id}),150)"><i class="ti ti-external-link"></i>${TR('Ouvrir')}</button></div>`).join('')}
  </div>`;
  return rows;
}
window.bdcDoublonVerifier = bdcDoublonVerifier;
// ── Fiches reliées d'un même fauteuil (prêt, commande démo, transfert de retour, retour démo) ──
// Affiche, en haut de chaque fiche, les autres fiches liées : un clic les ouvre. Les données (n° de série,
// suivis aller / retour, fin de démo) sont synchronisées côté serveur à chaque enregistrement.
async function liensFauteuilAfficher(quoi, id, zoneId){
  let L=null; try{ L=await API.get(`/liens-fauteuil/${quoi}/${id}`); }catch(_){ return; }
  const z=document.getElementById(zoneId); if(!z||!L) return;
  const DEMO={retour:'revenue',facture:'facturée',avoir:'avoir'};
  const puces=[];
  const puce=(ic,lib,detail,js,coul)=>`<button class="btn sm" type="button" onclick="${js}" style="color:${coul};border-color:${coul}55"><i class="ti ${ic}"></i>${esc(lib)}${detail?` <span style="opacity:.75;font-weight:500">· ${esc(detail)}</span>`:''}</button>`;
  if(quoi!=='prets' && L.pret) puces.push(puce('ti-file-certificate',TR('Prêt'),(PRET_STATUTS_UI[L.pret.statut]||{}).l||L.pret.statut||'',`closeModal();setTimeout(()=>modalPret(${L.pret.id}),150)`,'#2563eb'));
  if(quoi!=='commandes' && L.commande) puces.push(puce('ti-clipboard-list',TR('Commande')+(L.commande.bdc?' '+L.commande.bdc:''),L.commande.demo_suivi_resultat?TR('démo')+' '+TR(DEMO[L.commande.demo_suivi_resultat]||L.commande.demo_suivi_resultat):TR('démo en cours'),`closeModal();setTimeout(()=>{ if(STATE.view!=='commandes') setView('commandes'); setTimeout(()=>modalCommande(${L.commande.id}),200); },150)`,'#7c3aed'));
  if(quoi!=='transferts' && L.transfert) puces.push(puce('ti-truck-return',TR('Transfert de retour'),L.transfert.statut||'',`closeModal();setTimeout(()=>modalTransfert(${L.transfert.id}),150)`,'#0d9488'));
  if(quoi!=='retours-demo' && L.retour_demo) puces.push(puce('ti-clipboard-check',TR('Retour démo'),'',`closeModal();setTimeout(()=>rdOuvrir(${L.retour_demo.id}),150)`,'#15803d'));
  if(!puces.length){ z.innerHTML=''; return; }
  z.innerHTML=`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0 0 12px;padding:7px 10px;border:0.5px dashed var(--border);border-radius:10px;font-size:12.5px">
    <span style="color:var(--text3)" title="${TR('N° de série, suivi aller / retour et fin de démo sont mis à jour automatiquement sur toutes ces fiches')}"><i class="ti ti-link"></i> ${TR('Fiches reliées')} :</span>${puces.join('')}</div>`;
}
window.liensFauteuilAfficher = liensFauteuilAfficher;
function ncChoisirNumero(n){ var el=document.getElementById('nc-numero'); if(el){ el.value=n; } importerNouvelleCommande(); }
window.ncChoisirNumero=ncChoisirNumero;
window.modalNouvelleCommande=modalNouvelleCommande; window.ncSetSource=ncSetSource; window.importerNouvelleCommande=importerNouvelleCommande; window.ouvrirBdcSource=ouvrirBdcSource;

async function modalCommande(id, prefill){
  window._currentCmdId = id;
  // Assure que la base produits est chargée pour l'autocomplétion des lignes (désignation / référence)
  if(!CACHE.catalogue.length){ try{ CACHE.catalogue = await API.catalogue(); }catch(e){} }
  // Base clients pour l'autocomplétion du distributeur (propositions quand on tape le nom)
  if(!window._ALL_CLIENTS){ try{ window._ALL_CLIENTS = await API.clients(); }catch(e){ window._ALL_CLIENTS = []; } }
  let cm = id ? await API.commande(id) : Object.assign({statut:'Auto', quantite:1}, prefill||{});

  const hasExp  = !!(cm.num_suivi || cm.date_depart || cm.date_livraison || cm.num_bordereau || cm.num_serie);
  const hasFact = !!(cm.num_facture || cm.num_facture_pennylane || (cm.statut && cm.statut!=='Auto' && cm.statut!=='À préparer' && cm.statut!=='En préparation' && cm.statut!=='En attente confirmation'));
  const initTab = id && (cm.statut_calc==='Expédié'||cm.statut_calc==='Livré') && !hasFact ? 'expedition' : 'commande';
  const type = cm.commande_type || (/eloflex/i.test(cm.modele||'') ? 'fauteuil' : cm.modele ? 'pieces' : '');
  const isFauteuil = type==='fauteuil', isPieces=type==='pieces';

  const tabBtn = (key, label, icon, dot) =>
    `<button id="tab-btn-${key}" onclick="switchCmdTab('${key}')"
      style="flex:1;padding:10px 6px;border:none;background:none;cursor:pointer;font-size:14px;font-weight:600;
             border-bottom:2px solid ${key===initTab?'var(--accent)':'transparent'};
             color:${key===initTab?'var(--accent)':'var(--text2)'};display:flex;align-items:center;justify-content:center;gap:5px">
      <i class="ti ${icon}"></i>${label}${dot?`<span style="width:7px;height:7px;border-radius:50%;background:var(--accent);display:inline-block;margin-left:2px"></span>`:''}
    </button>`;

  showModal(`
    <div class="modal-header">
      <i class="ti ti-clipboard-list" style="font-size:19px;color:var(--accent)"></i>
      <h2 style="flex:1">${id?(t('cmd_edit')||'Modifier'):(t('cmd_add')||'Nouvelle commande')}${cm.distributeur_nom?` <span style="font-weight:400;color:var(--text2);font-size:16px">— ${esc(cm.distributeur_nom)}</span>`:''}</h2>
      ${cm.client_edi?`<span class="badge ouvert" style="font-size:12px;margin-right:4px">💳 EDI</span>`:''}
      ${/avoir/i.test(cm.informations||'')?`<span class="badge urgent" style="font-size:12px;margin-right:4px" title="${esc((cm.informations||'').replace(/"/g,'&quot;').slice(0,140))}">${TR('↩ Avoir / Retour')}</span>`:''}
      ${id&&cm.origine==='showroom'?`<span class="badge" style="font-size:12px;margin-right:4px;background:#9333ea18;color:#9333ea;border:0.5px solid #9333ea44" title="${TR('Fauteuil reçu de Suède sans bon de commande — hors numérotation et statistiques de ventes')}">🏬 ${TR('Entrée showroom')}</span>`:''}
      ${id&&cm.origine==='sav'?`<span class="badge hg" style="font-size:12px;margin-right:4px" title="Commande issue d'un SAV facturé — exclue des stats de ventes et de la numérotation">${TR('🛠️ SAV facturé')}</span>`:''}
      ${id?(cm.intervention_id
        ? `<button class="btn sm" onclick="ouvrirInterventionLiee(${cm.intervention_id})" title="${TR("Voir le SAV lié")}"><i class="ti ti-tool"></i> ${TR('SAV lié')}</button>`
        : `<button class="btn sm" onclick="basculerCommandeVersSAV(${id})" title="${TR("Créer un SAV lié pour cette commande")}"><i class="ti ti-tool"></i> ${TR('Créer SAV')}</button>`):''}
      <button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button>
    </div>
    <div style="display:flex;border-bottom:0.5px solid var(--border-s)">
      ${tabBtn('commande',t('cmd_tab_commande')||'Commande','ti-clipboard-list',false)}
      ${tabBtn('expedition',t('cmd_tab_expedition')||'Expédition','ti-truck-delivery',hasExp)}
      ${tabBtn('facturation',t('cmd_tab_facturation')||'Facturation','ti-receipt-2',hasFact)}
      ${tabBtn('notes','Notes 💬','ti-message-circle',false)}
    </div>
    <div style="display:flex;align-items:center;gap:10px;padding:10px 22px;background:var(--bg);border-bottom:0.5px solid var(--border-s)">
      <span style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--text2)">${t('cmd_statut_label')||'STATUT'}</span>
      <select id="cmd-statut" onchange="majZonePreuveLivraison();majStatutBadge()" style="font-size:13px;padding:4px 8px;border:0.5px solid var(--border-s);border-radius:var(--radius);background:var(--surface);cursor:pointer">
        <option value="Auto" ${(cm.statut||'Auto')==='Auto'?'selected':''}>${t('cmd_auto_option')||t('cmd_auto_option')||'Auto (calculé)'}</option>
        <option value="En attente confirmation" ${cm.statut==='En attente confirmation'?'selected':''}>⏳ En attente confirmation</option>
        <option value="À préparer" ${cm.statut==='À préparer'?'selected':''}>${TR('À préparer')}</option>
        <option value="En préparation" ${cm.statut==='En préparation'?'selected':''}>${t('cmd_en_prep')||'En préparation'}</option>
        <option value="Expédié" ${cm.statut==='Expédié'?'selected':''}>${t('cmd_expedie')||'Expédié'}</option>
        <option value="Livré" ${cm.statut==='Livré'?'selected':''}>${t('cmd_livre')||'Livré'}</option>
        <option value="Facturé" ${cm.statut==='Facturé'?'selected':''}>${t('cmd_facture_statut')||'Facturé'}</option>
        <option value="Payé" ${cm.statut==='Payé'?'selected':''}>${TR('✅ Payé')}</option>
        <option value="Impayé" ${cm.statut==='Impayé'?'selected':''}>${TR('⚠️ Impayé')}</option>
        <option value="Avoir" ${cm.statut==='Avoir'?'selected':''}>${t('cmd_avoir_statut')||'Avoir'}</option>
        <option value="Problème" ${cm.statut==='Problème'?'selected':''}>${t('cmd_probleme')||'Problème'}</option>
        <option value="Annulé" ${cm.statut==='Annulé'?'selected':''}>${t('cmd_annule')||'Annulé'}</option>
      </select>
      <span id="cmd-statut-badge" class="badge ${cmdStatutClass(cm.statut_calc||'À préparer')}" style="font-size:12px">${tStatut(cm.statut_calc||'À préparer')}</span>
      <span style="font-size:12px;color:var(--text3)" id="cmd-statut-auto-hint">${(cm.statut||'Auto')==='Auto'?t('cmd_auto_hint')||'← calculé automatiquement':''}</span>
    </div>
    <div class="modal-body" style="padding-top:16px">
      ${id?`<div id="cmd-liens-fauteuil"></div>`:''}
      <div id="cmd-tab-commande" style="${initTab!=='commande'?'display:none':''}">
        <div class="grid-2">
          <div class="form-group"><label class="form-label">${t('col_client')||'Distributeur'} *</label>
            <div style="position:relative">
              <input class="form-input" id="cmd-distrib" autocomplete="off" value="${esc(cm.distributeur_nom||'')}" required placeholder="${t('col_client')||'Nom du distributeur'}"
                oninput="cmdDistribInput(this.value)"
                onfocus="searchCmdDistrib(this.value)"
                onchange="prefillGroupeDepuisDistrib()"
                onblur="setTimeout(()=>{const d=document.getElementById('cmd-distrib-drop');if(d)d.style.display='none'},150)">
              <input type="hidden" id="cmd-client-id" value="${cm.client_id||''}">
              <input type="hidden" id="cmd-pl-customer" value="${esc(cm.pl_customer_id||'')}">
              <div id="cmd-distrib-drop" class="piece-dropdown" style="display:none"></div>
            </div>
          </div>
          ${cm.facturation_nom?`<div class="form-group" style="grid-column:1/-1;margin:-2px 0 6px"><div style="font-size:13px;color:var(--text2);background:var(--bg);border:0.5px solid var(--border-s);border-radius:6px;padding:7px 10px">${TR('🧾 Facturé à :')} <strong>${esc(cm.facturation_nom)}</strong> <span style="color:var(--text3)">${TR('— défini sur la fiche distributeur')}</span></div></div>`:''}
          <div class="form-group"><label class="form-label">${t('cmd_groupe')||'Groupe'}</label>
            <select class="form-input" id="cmd-groupe">
              <option value="">${TR("— Choisir —")}</option>
              ${['De base','Bastide','Providom','Distri club','Cap Vital','Négocié','Particulier'].map(g=>`<option value="${g}" ${cm.groupe===g?'selected':''}>${g}</option>`).join('')}
            </select>
          </div>
          <div class="form-group" style="grid-column:1/-1"><label class="form-label">${t('cmd_modele')||'Modèle / Article'}</label>
            <input class="form-input" id="cmd-modele" value="${esc(cm.modele||'')}">
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 2fr 2fr;gap:10px;margin-bottom:12px">
          <div class="form-group" style="margin:0"><label class="form-label">${TR('Quantité')}</label>
            <input class="form-input" id="cmd-quantite" type="number" min="1" value="${cm.quantite||1}">
          </div>
          <div class="form-group" style="margin:0"><label class="form-label">${TR("Bdc / Devis")}</label>
            <input type="hidden" id="cmd-bdc-source" value="${cm.bdc_source||(cm.vf_commande_id?'vf':'')}">
            <input type="hidden" id="cmd-bdc-docid" value="${cm.bdc_doc_id||cm.vf_commande_id||''}">
            <div style="display:flex;gap:5px">
              <input class="form-input mono" id="cmd-bdc" value="${esc(cm.bdc||'')}" style="flex:1" placeholder="${t('cmd_num_bdc_placeholder')||'Numéro BDC ou Devis'}" oninput="majStatutBadge();bdcDoublonVerifier(this.value,'cmd-bdc-doublon',null,window._CMD_ID)">
              ${cm.origine==='sav'
                ? `<span title="Commande issue d'un SAV : le contenu (lignes, série, facture, suivi) est repris automatiquement du SAV lié — pas d'import VosFactures ici" style="color:var(--text3);font-size:12px;align-self:center;white-space:nowrap;padding:0 6px"><i class="ti ti-tool"></i> SAV</span>`
                : `<button class="btn sm" type="button" title="Importer depuis Pennylane / VosFactures" onmousedown="lookupBdcVF()"><i class="ti ti-download"></i></button>`}
              <button class="btn sm" type="button" title="${TR("Ouvrir dans VosFactures")}" onclick="ouvrirBdcDans('vf')"><i class="ti ti-file-invoice"></i></button>
              <button class="btn sm" type="button" title="${TR("Ouvrir dans Pennylane")}" onclick="ouvrirBdcDans('pennylane')"><i class="ti ti-brand-stripe"></i></button>
            </div>
            <div id="cmd-bdc-doublon"></div>
            ${(()=>{ let po = cm.po_suede; if (typeof po === 'string') { try { po = JSON.parse(po); } catch(_) { po = null; } }
              return Array.isArray(po) && po.length ? `<div style="font-size:12px;color:var(--text3);margin-top:5px"><i class="ti ti-truck-delivery"></i> ${TR('Bon de commande Suède')} : ${po.map(x => `<a href="#" onclick="event.preventDefault();ouvrirPoSuede(${+x.id})" class="mono" style="color:var(--accent);white-space:nowrap">${esc(x.n)}</a>`).join(', ')}</div>` : ''; })()}
          </div>
          <div class="form-group" style="margin:0"><label class="form-label">${TR("N° commande distributeur")}</label>
            <input class="form-input mono" id="cmd-num-distrib" value="${esc(cm.num_commande_distrib||'')}" placeholder="${t('cmd_ref_interne')||'Réf. interne'}">
          </div>
        </div>
        <div style="background:var(--bg);border:0.5px solid var(--border-s);border-radius:var(--radius);padding:12px;margin-bottom:12px">
          <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--text2);margin-bottom:10px">${t('cmd_type_label')||'TYPE DE COMMANDE'}</div>
          <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:10px">
            <label style="display:flex;align-items:center;gap:7px;cursor:pointer;font-size:14px">
              <input type="checkbox" id="cmd-type-fauteuil-neuf" ${cm.type_fauteuil_neuf?'checked':''} style="width:15px;height:15px;accent-color:var(--accent)" onchange="majTypeSuede();majBdcConfirme()">${t('cmd_type_fauteuil_neuf')||'Fauteuil Neuf'}
            </label>
            <label style="display:flex;align-items:center;gap:7px;cursor:pointer;font-size:14px">
              <input type="checkbox" id="cmd-type-fauteuil-demo" ${cm.type_fauteuil_demo||cm.modele_demo?'checked':''} style="width:15px;height:15px;accent-color:var(--warning)" onchange="majTypeSuede();majBdcConfirme();majSerieDemoHint();const s=document.getElementById('cmd-demo-duree-wrap');if(s)s.style.display=this.checked?'inline-flex':'none'">${t('cmd_type_fauteuil_demo')||'Fauteuil Démo'}
            </label>
            <span id="cmd-demo-duree-wrap" style="display:${cm.type_fauteuil_demo||cm.modele_demo?'inline-flex':'none'};align-items:center;gap:6px;font-size:13px;color:var(--text2)" title="${TR('Durée du prêt de démo : fixe la date de rappel de retour (depuis la livraison)')}">${TR('Durée')} :
              <select class="form-input" id="cmd-demo-duree" style="padding:4px 8px;width:auto">${[1,3,6].map(n=>`<option value="${n}" ${(+cm.demo_duree_mois||1)===n?'selected':''}>${n} ${TR('mois')}</option>`).join('')}</select>
              ${cm.demo_rappel_date&&!cm.demo_suivi_resultat?`<span style="font-size:12px;color:var(--text3)">${TR('retour prévu le')} ${fd(String(cm.demo_rappel_date).slice(0,10))}</span>`:''}</span>
            <label style="display:flex;align-items:center;gap:7px;cursor:pointer;font-size:14px">
              <input type="checkbox" id="cmd-type-pieces" ${cm.type_pieces||(cm.commande_type==='pieces')?'checked':''} style="width:15px;height:15px;accent-color:var(--text2)" onchange="majBdcConfirme()">${t('cmd_type_pieces')||'Pièces détachées'}
            </label>
          </div>
          <div id="cmd-type-section-fauteuil" style="${cm.type_fauteuil_neuf||cm.type_fauteuil_demo||(cm.commande_type==='fauteuil')?'':'display:none'}">
            <div class="grid-2" style="gap:8px;margin-bottom:8px">
              <div class="form-group" style="margin:0"><label class="form-label">${t('cmd_ref_suede')||'Réf. Suède (invoice SE)'}</label><input class="form-input mono" id="cmd-invoice-se" value="${esc(cm.invoice_se||'')}" placeholder="SE-2026-..."></div>
              <div class="form-group" style="margin:0"><label class="form-label">${t('cmd_date_suede')||'Date envoi Suède'}</label><input class="form-input" id="cmd-date-suede" type="date" value="${cm.date_envoi_suede||''}"></div>
            </div>
          </div>
          <div id="cmd-type-section-pieces" style="${cm.type_pieces||(cm.commande_type==='pieces')?'':'display:none'}"></div>
          ${id?`<div id="cmd-conf-zone" style="margin:4px 0 10px"></div>`:''}
          <div id="cmd-bdc-confirme-section" style="${cm.type_fauteuil_neuf||cm.type_fauteuil_demo||cm.type_pieces||cm.commande_type?'':'display:none'}">
            <div style="border-top:0.5px solid var(--border-s);margin-top:8px;padding-top:8px">
              <div style="font-size:12px;font-weight:600;color:var(--text2);margin-bottom:6px">${t('cmd_bdc_confirme_par')||'BDC confirmé par :'}</div>
              <div style="display:flex;gap:14px;flex-wrap:wrap">
                ${['mail','vosfactures','fiche de mesure'].map(m=>`
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px">
                  <input type="radio" name="cmd-confirmation-mode" value="${m}" ${cm.confirmation_mode===m?'checked':''} onchange="toggleDateConfirmation(this)" style="accent-color:var(--accent)">
                  ${m==='mail'?t('cmd_mail')||'✉ Mail':m==='vosfactures'?'📋 Pennylane/VosFactures':`📐 ${t('cmd_fiche_mesure')||'Fiche de mesure'}`}
                </label>`).join('')}
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;color:var(--text3)">
                  <input type="radio" name="cmd-confirmation-mode" value="" ${!cm.confirmation_mode?'checked':''} onchange="toggleDateConfirmation(this)" style="accent-color:var(--text3)">
                  ${t('cmd_non_confirme')||'Non confirmé'}
                </label>
              </div>
              <div id="cmd-date-confirmation-wrap" style="margin-top:8px;${cm.confirmation_mode?'':'display:none'}">
                <label class="form-label" style="font-size:12px;color:var(--text2);margin-bottom:2px;display:block">${t('cmd_date_confirmation')||'Date de confirmation'}</label>
                <input class="form-input" id="cmd-date-confirmation" type="date" style="max-width:180px" value="${cm.date_confirmation||new Date().toISOString().slice(0,10)}">
              </div>
            </div>
          </div>
        </div>
        <div style="margin-bottom:12px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px">
            <span class="form-label" style="margin:0">${t('cmd_lignes_bdc')||'Lignes du bon de commande'}</span>
            <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--text2);cursor:pointer">
              <input type="checkbox" id="cmd-ajout-articles" ${id?'checked':''} onchange="var w=document.getElementById('cmd-ajout-btn-wrap');if(w)w.style.display=this.checked?'':'none'"> Uniquement si oubli ou complément d'articles
            </label>
          </div>
          <div id="cmd-ajout-btn-wrap" style="display:${id?'':'none'};margin-bottom:6px">
            <button class="btn sm" type="button" onclick="addCmdLigne()"><i class="ti ti-plus"></i> ${t('btn_ajouter')||'+ Ajouter'}</button>
          </div>
          <div id="cmd-lignes-list" style="border:0.5px solid var(--border-s);border-radius:var(--radius);padding:6px;min-height:40px"></div>
        </div>
        <div class="grid-2">
          <div class="form-group"><label class="form-label">${t('cmd_date_commande')||'Date commande'}</label><input class="form-input" id="cmd-date" type="date" value="${cm.date_commande || (id ? '' : new Date().toISOString().slice(0,10))}"></div>
          <div class="form-group"><label class="form-label">Pays</label>
            ${CURRENT_USER.pays
              ? `<div class="form-input" style="background:var(--bg);cursor:default">${esc(CURRENT_USER.pays)}</div><input type="hidden" id="cmd-pays" value="${esc(CURRENT_USER.pays)}">`
              : `<select class="form-input" id="cmd-pays">
                  <option value="France" ${(cm.pays||'France')==='France'?'selected':''}>🇫🇷 France</option>
                  <option value="Sweden" ${cm.pays==='Sweden'?'selected':''}>${TR('🇸🇪 Suède')}</option>
                  <option value="UK" ${cm.pays==='UK'?'selected':''}>🇬🇧 United Kingdom</option>
                  <option value="Germany" ${cm.pays==='Germany'?'selected':''}>🇩🇪 Deutschland</option>
                  <option value="Spain" ${cm.pays==='Spain'?'selected':''}>🇪🇸 España</option>
                  <option value="Italy" ${cm.pays==='Italy'?'selected':''}>🇮🇹 Italia</option>
                  <option value="Belgium" ${cm.pays==='Belgium'?'selected':''}>🇧🇪 Belgique</option>
                  <option value="Switzerland" ${cm.pays==='Switzerland'?'selected':''}>🇨🇭 Suisse</option>
                  <option value="Netherlands" ${cm.pays==='Netherlands'?'selected':''}>🇳🇱 Nederland</option>
                </select>`}
          </div>
        </div>
      </div>

      <div id="cmd-tab-expedition" style="${initTab!=='expedition'?'display:none':''}">
        <div class="grid-2">
          <div class="form-group"><label class="form-label">${TR('Client final (bénéficiaire)')}</label>
            <input class="form-input" id="cmd-clientfinal" value="${esc(cm.client_final||'')}" placeholder="${TR("Nom du bénéficiaire")}">
          </div>
          <div class="form-group"><label class="form-label">Type de destinataire</label>
            <select class="form-input" id="cmd-clientfinal-type" onchange="toggleClientFinalForm(this.value)">
              <option value="">${TR('— Même adresse que le distributeur')}</option>
              <option value="particulier" ${cm.client_final_type==='particulier'?'selected':''}>🏠 Particulier</option>
              <option value="entreprise" ${cm.client_final_type==='entreprise'?'selected':''}>🏢 Entreprise / Structure</option>
            </select>
          </div>
        </div>
        <div id="cf-form" style="${cm.client_final_type?'':'display:none'}">
          <div style="background:rgba(255,255,255,.5);border:0.5px solid var(--border);border-radius:10px;padding:14px 16px;margin-top:4px">
            <div id="cf-titre" style="font-size:12px;font-weight:700;color:var(--text3);text-transform:uppercase;letter-spacing:.5px;margin-bottom:10px">
              Adresse de livraison — ${cm.client_final_type==='particulier'?'🏠 Particulier':'🏢 Entreprise / Structure'}
            </div>
            <div class="grid-2">
              <div class="form-group" style="position:relative">
                <label class="form-label" id="cf-nom-label">${cm.client_final_type==='particulier'?'Nom':'Raison sociale / Nom'}</label>
                <input class="form-input" id="cf-nom" value="${esc(cm.cf_nom||'')}" placeholder="Nom / Raison sociale"
                  oninput="cfAutocomplete(this,'nom')">
                <div id="cf-suggest" style="display:none;position:absolute;top:100%;left:0;right:0;background:#fff;border:0.5px solid var(--border);border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.12);z-index:999;max-height:180px;overflow-y:auto"></div>
              </div>
              <div class="form-group" id="cf-prenom-group" style="${cm.client_final_type==='particulier'?'':'display:none'}">
                <label class="form-label">${TR('Prénom')}</label>
                <input class="form-input" id="cf-prenom" value="${esc(cm.cf_prenom||'')}" placeholder="${TR("Prénom")}">
              </div>
              <div class="form-group" style="grid-column:1/-1">
                <label class="form-label">Adresse</label>
                <input class="form-input" id="cf-adresse" value="${esc(cm.cf_adresse||'')}" placeholder="${TR("Numéro et nom de rue")}">
              </div>
              <div class="form-group">
                <label class="form-label">Code postal</label>
                <input class="form-input" id="cf-cp" value="${esc(cm.cf_cp||'')}" placeholder="75001" oninput="cfAutocomplete(this,'cp')">
              </div>
              <div class="form-group">
                <label class="form-label">Ville</label>
                <input class="form-input" id="cf-ville" value="${esc(cm.cf_ville||'')}" placeholder="Paris" oninput="cfAutocomplete(this,'ville')">
              </div>
              <div class="form-group">
                <label class="form-label">${TR('Téléphone')}</label>
                <input class="form-input" id="cf-tel" type="tel" value="${esc(fmtTel(cm.cf_tel||''))}" placeholder="06 00 00 00 00">
              </div>
              <div class="form-group">
                <label class="form-label">Email</label>
                <input class="form-input" id="cf-email" type="email" value="${esc(cm.cf_email||'')}" placeholder="contact@example.fr">
              </div>
            </div>
          </div>
        </div>
        <div class="grid-2">
          <div class="form-group"><label class="form-label">N° suivi</label>
            <input class="form-input mono" id="cmd-suivi" value="${esc(cm.num_suivi||'')}" oninput="majLienSuiviModal();majStatutBadge()" placeholder="${t('cmd_num_transporteur_placeholder')||'Numéro transporteur'}">
          </div>
          <div class="form-group"><label class="form-label">Transporteur</label>
            <select class="form-input" id="cmd-transporteur" onchange="majLienSuiviModal()">
              <option value="">${TR("— Choisir —")}</option>
              <option value="Chronopost" ${cm.transporteur==='Chronopost'?'selected':''}>Chronopost</option>
              <option value="Colissimo" ${cm.transporteur==='Colissimo'?'selected':''}>Colissimo (La Poste)</option>
              <option value="DB Schenker" ${cm.transporteur==='DB Schenker'?'selected':''}>DB Schenker</option>
              <option value="UPS" ${cm.transporteur==='UPS'?'selected':''}>UPS</option>
              <option value="DSV" ${cm.transporteur==='DSV'?'selected':''}>DSV</option>
              <option value="La Poste" ${cm.transporteur==='La Poste'?'selected':''}>La Poste</option>
              <option value="Autre" ${cm.transporteur==='Autre'?'selected':''}>Autre</option>
            </select>
          </div>
          <div id="cmd-lien-suivi-wrap" style="grid-column:1/-1;margin-top:-8px"></div>
          <div class="form-group"><label class="form-label">${TR("Date départ")}</label>
            <input class="form-input" id="cmd-depart" type="date" value="${cm.date_depart||''}">
          </div>
          <div class="form-group"><label class="form-label">${TR("N° Bordereau de livraison")}</label>
            <div style="display:flex;gap:5px">
              <input class="form-input mono" id="cmd-bordereau" value="${esc(cm.num_bordereau||'')}" placeholder="BL-2026-..." style="flex:1" oninput="majStatutBadge()">
              <button class="btn sm" type="button" title="${TR("Ouvrir dans VosFactures")}" onclick="ouvrirBordereau('vf')"><i class="ti ti-external-link"></i> VF</button>
              <button class="btn sm" type="button" title="${TR("Ouvrir dans Pennylane")}" onclick="ouvrirBordereau('pennylane')"><i class="ti ti-external-link"></i> PL</button>
            </div>
          </div>
          <div class="form-group"><label class="form-label">${TR('N° série')}</label>
            <input class="form-input mono" id="cmd-serie" value="${esc(cm.num_serie||'')}" placeholder="${t('cmd_num_serie_placeholder')||'Numéro de série'}" oninput="majSerieDemoHint()">
            <div id="cmd-serie-demo-hint" style="display:none;font-size:12.5px;color:var(--warning);margin-top:4px"><i class="ti ti-info-circle" style="font-size:13px;margin-right:2px"></i>${TR('Fauteuil démo : renseignez le n° de série pour le suivre dans le Parc démo et le rattacher aux prêts / transferts.')}</div>
          </div>
          <div class="form-group"><label class="form-label">${TR("Date livraison")}</label>
            <input class="form-input" id="cmd-livraison" type="date" value="${cm.date_livraison||''}" onchange="majZonePreuveLivraison();majStatutBadge()">
          </div>
        </div>
        <div id="cmd-preuve-zone"></div>
        <div style="margin-top:14px;padding-top:14px;border-top:0.5px solid var(--border-s)">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;color:var(--danger);font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.04em">
            <i class="ti ti-arrow-back-up"></i> Retour produit
          </div>
          <div class="grid-2" style="gap:10px">
            <div class="form-group"><label class="form-label">${t('cmd_suivi_retour')||'N° suivi retour'}</label>
              <input class="form-input mono" id="cmd-num-retour" value="${esc(cm.num_retour||'')}" placeholder="ex: XN123456789JB">
            </div>
            <div class="form-group"><label class="form-label">${t('cmd_transporteur_retour')||'Transporteur retour'}</label>
              <select class="form-input" id="cmd-transporteur-retour">
                <option value="">${TR("— Choisir —")}</option>
                ${['Chronopost','Colissimo','DB Schenker','UPS','TNT','DHL','Autre'].map(tr=>`<option value="${tr}" ${cm.transporteur_retour===tr?'selected':''}>${tr}</option>`).join('')}
              </select>
            </div>
            <div class="form-group"><label class="form-label">${t('cmd_date_retour_reception')||'Date réception retour'}</label>
              <input class="form-input" id="cmd-date-retour" type="date" value="${cm.date_retour||''}">
            </div>
            <div class="form-group" style="display:flex;align-items:flex-end">
              ${cm.num_retour&&lienSuiviColis(cm.transporteur_retour,cm.num_retour)?`<a href="${lienSuiviColis(cm.transporteur_retour,cm.num_retour)}" target="_blank" class="btn sm"><i class="ti ti-external-link"></i> ${TR("Suivre le retour")}</a>`:`<span style="font-size:13px;color:var(--text3)">${t('cmd_renseigne_suivi')||'Renseigne le N° pour suivre'}</span>`}
            </div>
          </div>
          <div style="margin-top:8px">
            <label class="form-label" style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
              ${t('cmd_articles_retournes')||'Articles retournés'}
              <button class="btn sm" type="button" onclick="addRetourLigne()"><i class="ti ti-plus"></i> ${t('btn_ajouter')||'+ Ajouter'}</button>
            </label>
            <div id="cmd-retour-lignes-list" style="border:0.5px solid var(--border-s);border-radius:var(--radius);padding:6px;min-height:36px"></div>
          </div>
        </div>
      </div>

      <div id="cmd-tab-facturation" style="${initTab!=='facturation'?'display:none':''}">
        <div class="grid-2">
          <div class="form-group"><label class="form-label">${t('cmd_facture_vf_label')||'N° facture VosFactures'}</label>
            <input type="hidden" id="cmd-facture-vfid" value="${cm.facture_vf_id||''}">
            <div style="display:flex;gap:5px">
              <input class="form-input mono" id="cmd-facture" value="${esc(cm.num_facture||'')}" style="flex:1" placeholder="${t('cmd_num_facture_placeholder')||'Numéro de facture'}" oninput="majStatutBadge();var _v=document.getElementById('cmd-facture-vfid');if(_v)_v.value=''">
              <button class="btn sm" type="button" title="${TR("Ouvrir la facture dans VosFactures")}" onclick="ouvrirDansVF((document.getElementById('cmd-facture-vfid')||{}).value||null, (document.getElementById('cmd-facture').value||'').trim())"><i class="ti ti-external-link"></i></button>
              ${id&&cm.num_facture?`<button class="btn sm" type="button" onclick="syncPaiementCommande(${id})" title="${TR("Vérifier le paiement dans VosFactures")}"><i class="ti ti-refresh"></i></button>`:''}
            </div>
          </div>
          ${cm.facture_paiement_statut?'<span class="badge '+(cm.facture_paiement_statut==="payé"?"g":cm.facture_paiement_statut==="impayé"?"urgent":"attente")+'" style="font-size:12px">'+(cm.facture_paiement_statut==="payé"?"✅ Payé":cm.facture_paiement_statut==="impayé"?"⚠️ Impayé":"⏳ En attente")+'</span>':''}
          <div class="form-group"><label class="form-label">${t('cmd_facture_pl_label')||'N° facture Pennylane'}</label>
            <div style="display:flex;gap:6px">
              <input class="form-input mono" id="cmd-facture-pl" value="${esc(cm.num_facture_pennylane||'')}" placeholder="FAC-2026-..." style="flex:1" oninput="majStatutBadge()">
              ${id?`<button class="btn sm" type="button" onclick="syncPaiementCommande(${id})" title="${TR("Vérifier le paiement dans Pennylane")}"><i class="ti ti-cash"></i></button>`:''}
              ${id?`<button class="btn sm" type="button" onclick="genererFacturePennylaneModal(${id})" title="${TR("Créer la facture dans Pennylane (brouillon)")}"><i class="ti ti-brand-stripe"></i></button>`:''}
            </div>
          </div>
          <div class="form-group" style="grid-column:1/-1">
            <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:0.5px solid var(--border-s);border-radius:var(--radius);background:${cm.proforma?'var(--warning-bg)':'var(--surface)'}">
              <input type="checkbox" id="cmd-proforma" ${cm.proforma?'checked':''} onchange="majProformaSection()" style="width:16px;height:16px;cursor:pointer;accent-color:var(--accent)">
              <label for="cmd-proforma" style="font-size:14px;font-weight:600;cursor:pointer">${TR('Proforma')}</label>
            </div>
            <div id="cmd-proforma-desc" style="${cm.proforma?'':'display:none'};margin-top:8px">
              <div class="grid-2" style="gap:10px">
                <div class="form-group"><label class="form-label">${TR('N° proforma')}</label>
                  <input class="form-input mono" id="cmd-num-proforma" value="${esc(cm.num_proforma||'')}" placeholder="PRO-2026-...">
                </div>
                <div class="form-group"><label class="form-label">${TR('Date proforma')}</label>
                  <input class="form-input" id="cmd-proforma-date" type="date" value="${cm.proforma_date||''}">
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;margin-top:6px;border:0.5px solid var(--border-s);border-radius:var(--radius);background:${cm.proforma_payee?'var(--success-bg)':'var(--surface)'}">
                <input type="checkbox" id="cmd-proforma-payee" ${cm.proforma_payee?'checked':''} onchange="majStatutBadge()" style="width:16px;height:16px;cursor:pointer;accent-color:var(--success)">
                <label for="cmd-proforma-payee" style="font-size:14px;font-weight:600;cursor:pointer;color:var(--success)">✅ ${TR('Proforma réglée — OK pour expédition')}</label>
              </div>
            </div>
          </div>
          <div class="form-group" style="grid-column:1/-1"><label class="form-label">Informations</label>
            <textarea class="form-input" id="cmd-infos" rows="2" placeholder="${t('cmd_notes_placeholder')||'Notes internes…'}">${esc(cm.informations||'')}</textarea>
          </div>
        </div>
        <div style="margin-bottom:12px">
          <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:0.5px solid var(--border-s);border-radius:var(--radius);background:${cm.reliquat?'var(--warning-bg)':'var(--surface)'}">
            <input type="checkbox" id="cmd-reliquat" ${cm.reliquat?'checked':''} onchange="majReliquatSection()" style="width:16px;height:16px;cursor:pointer;accent-color:var(--warning)">
            <label for="cmd-reliquat" style="font-size:14px;font-weight:600;cursor:pointer;color:var(--warning)">⚠ Reliquat en attente</label>
          </div>
          <div id="cmd-reliquat-desc" style="${cm.reliquat?'':'display:none'};margin-top:8px">
            <textarea class="form-input" id="cmd-reliquat-description" rows="2" placeholder="${t('cmd_reliquat_placeholder')||'Décrire le reliquat…'}">${esc(cm.reliquat_description||'')}</textarea>
            <div class="grid-2" style="gap:10px;margin-top:8px">
              <div class="form-group"><label class="form-label">${TR('N° suivi reliquat')}</label>
                <input class="form-input mono" id="cmd-reliquat-suivi" value="${esc(cm.reliquat_suivi||'')}" oninput="majLienReliquat()" placeholder="${t('cmd_num_transporteur_placeholder')||'Numéro transporteur'}">
              </div>
              <div class="form-group"><label class="form-label">${TR('Transporteur reliquat')}</label>
                <select class="form-input" id="cmd-reliquat-transporteur" onchange="majLienReliquat()">
                  <option value="">${TR("— Choisir —")}</option>
                  ${['Chronopost','Colissimo','DB Schenker','UPS','Autre'].map(tp=>`<option value="${tp}" ${cm.reliquat_transporteur===tp?'selected':''}>${tp==='Colissimo'?'Colissimo (La Poste)':tp}</option>`).join('')}
                </select>
              </div>
              <div id="cmd-reliquat-lien-wrap" style="grid-column:1/-1;margin-top:-4px"></div>
              <div class="form-group"><label class="form-label">${TR('Bon de livraison (n°)')}</label>
                <input class="form-input mono" id="cmd-reliquat-bl" value="${esc(cm.reliquat_bl||'')}" placeholder="${TR('N° du BL')}">
              </div>
              <div class="form-group"><label class="form-label">${TR('Date d’expédition reliquat')}</label>
                <input class="form-input" id="cmd-reliquat-date" type="date" value="${cm.reliquat_date||''}">
              </div>
            </div>
            <div id="cmd-reliquat-bl-zone" style="margin-top:8px"></div>
          </div>
        </div>
        <div style="margin-top:4px;padding-top:14px;border-top:0.5px solid var(--border-s)">
          <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--text2);margin-bottom:10px"><i class="ti ti-receipt-off" style="font-size:14px"></i> ${t('cmd_avoir_titre')||'AVOIR'}</div>
          <div class="grid-2" style="gap:10px;align-items:end">
            <div class="form-group" style="margin:0"><label class="form-label">${t('cmd_avoir_vf_label')||'N° avoir VosFactures'}</label>
              <input class="form-input mono" id="cmd-avoir" value="${esc(cm.num_avoir||'')}" placeholder="AV-2026-...">
            </div>
            <div class="form-group" style="margin:0;display:flex;align-items:flex-end;gap:6px">
              ${cm.num_avoir?`<button class="btn sm" type="button" onclick="ouvrirAvoirVF('${esc(cm.num_avoir)}')" title="Ouvrir l'avoir dans VosFactures"><i class="ti ti-external-link"></i> ${TR("Ouvrir dans VosFactures")}</button>`:`<span style="font-size:13px;color:var(--text3)">${t('cmd_renseigne_avoir')||'Renseigne le N° pour accéder à l\'avoir'}</span>`}
            </div>
          </div>
        </div>
        ${id?`<div style="padding-top:12px;margin-top:12px;border-top:0.5px solid var(--border-s)">
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn sm" onclick="chercherFacturesVF(${id},'${esc(cm.num_facture||'')}')" type="button"><i class="ti ti-search"></i> ${t('cmd_chercher_vf_rattacher')||'Chercher une facture VosFactures à rattacher'}</button>
            <button class="btn sm" onclick="chercherFacturesPennylane(${id},'${esc(cm.num_facture_pennylane||'')}')" type="button"><i class="ti ti-search"></i> ${TR('Chercher une facture Pennylane à rattacher')}</button>
          </div>
          <div id="cmd-vf-suggest-list" style="margin-top:10px"></div>
          <div id="cmd-pl-suggest-list" style="margin-top:10px"></div>
        </div>`:''}
      </div>
    </div>
    <div class="modal-footer">
      ${id?`<button class="btn danger" onclick="supprimerCommande(${id})"><i class="ti ti-trash"></i></button>`:''}
      ${id?`<button class="btn sm" onclick="envoyerEmailConfirmation(${id})" title="Demander confirmation BDC"><i class="ti ti-mail"></i> ${t('btn_confirmer_bdc')||'Confirmer'}</button>`:''}
      ${id&&cm.num_suivi&&isRealTracking(cm.num_suivi)?`<button class="btn sm" onclick="envoyerEmailExpedition(${id})" title="Email d'expédition"><i class="ti ti-mail"></i> ${t('btn_email_exped')||'Email expéd.'}</button>`:''}
      ${id&&(cm.statut_calc==='Livré'||cm.statut_calc==='Facturé')?`<button class="btn sm" onclick="genererFactureVF(${id})" title="${TR("Créer la facture dans VosFactures")}"><i class="ti ti-receipt-2"></i> ${TR('Facture VF')}</button>`:''}
      <button class="btn" onclick="closeModal()">${t('btn_annuler')||'Annuler'}</button>
      <button class="btn primary" onclick="enregistrerCommande(${id||'null'})"><i class="ti ti-check"></i>${t('btn_enregistrer')||'Enregistrer'}</button>
    </div>`);

  window._CMD_ID = id || null;
  window._CMD_PREUVE = id ? {
    url: cm.preuve_livraison_data || cm.preuve_livraison_url, // data:... en priorité (Render-safe)
    mime: cm.preuve_livraison_mime,
    taille: cm.preuve_livraison_taille
  } : {};
  window._CMD_RELIQUAT_BL = id ? { url: cm.reliquat_bl_data || null, mime: cm.reliquat_bl_mime, nom: cm.reliquat_bl_filename } : {};
  window._CMD_CONF_DATE = cm.date_confirmation || null;
  TMP_CMD_LIGNES = (cm.lignes||[]).map(l=>({designation:l.designation||'',reference:l.reference||'',quantite:l.quantite||1}));
  TMP_RETOUR_LIGNES = (cm.retour_lignes||[]).map(l=>({designation:l.designation||'',reference:l.reference||'',quantite:l.quantite||1}));
  if(id) setTimeout(()=>liensFauteuilAfficher('commandes', id, 'cmd-liens-fauteuil'), 60);
  // Nouvelle commande (import ou saisie) : doublon de BDC signalé tout de suite dans le formulaire
  if(!id && cm.bdc) setTimeout(()=>bdcDoublonVerifier(cm.bdc,'cmd-bdc-doublon',cm.bdc_doc_id||null,null,true),50);
  setTimeout(()=>{ renderCmdLignes(); renderRetourLignes(); majLienSuiviModal(); majLienReliquat(); majZonePreuveLivraison(); majZoneReliquatBL(); majSerieDemoHint(); if(id) cmdConfZone(id); if(!id && cm.distributeur_nom) prefillGroupeDepuisDistrib(); }, 60);
}

// ── Confirmation du distributeur : mail glissé depuis Outlook (.msg), .eml, PDF, capture ou texte collé ──
async function cmdConfZone(id){
  const z=document.getElementById('cmd-conf-zone'); if(!z) return;
  let docs=[]; try{ docs=await API.get(`/commandes/${id}/confirmations`); }catch(_){}
  const fdt=iso=>{ if(!iso) return ''; const d=new Date(iso); return isNaN(d)?'':d.toLocaleDateString('fr-FR')+' '+d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'}); };
  const ico=m=>/outlook|rfc822/.test(m||'')?'ti-mail':/pdf/.test(m||'')?'ti-file-type-pdf':/image/.test(m||'')?'ti-photo':'ti-file-text';
  z.innerHTML=`<div style="font-size:12px;font-weight:600;color:var(--text2);margin-bottom:6px"><i class="ti ti-mail-check"></i> ${TR('Confirmation du distributeur')}${docs.length?` <span class="badge g" style="font-size:11px">${docs.length}</span>`:''}</div>
    ${docs.map(d=>{ const a=d.apercu||{}; return `<div style="border:0.5px solid var(--border-s);border-radius:8px;padding:8px 10px;margin-bottom:6px;background:var(--surface)">
      <div style="display:flex;align-items:center;gap:8px"><i class="ti ${ico(d.mime)}" style="color:var(--accent)"></i>
        <a href="/api/documents-signes/fichier/${d.id}" target="_blank" rel="noopener" style="font-weight:600;color:var(--accent);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.objet||d.nom||'')}</a>
        <span style="font-size:11.5px;color:var(--text3);white-space:nowrap">${esc(a.date?fdt(a.date):fdt(d.created_at))}</span>
        <button class="btn sm" type="button" title="${TR('Supprimer')}" onclick="cmdConfSupprimer(${id},${d.id})"><i class="ti ti-trash"></i></button></div>
      ${a.de?`<div style="font-size:12px;color:var(--text2);margin-top:3px">${TR('De')} : ${esc(a.de)}</div>`:''}
      ${a.texte?`<details style="margin-top:4px"><summary style="cursor:pointer;font-size:12px;color:var(--text2)">${esc(a.texte.replace(/\s+/g,' ').slice(0,110))}${a.texte.length>110?'…':''}</summary><div style="white-space:pre-wrap;font-size:12.5px;max-height:260px;overflow:auto;margin-top:4px;padding:6px 8px;background:var(--bg);border-radius:6px">${esc(a.texte)}</div></details>`:''}
      ${a.erreur?`<div style="font-size:12px;color:var(--warning)">${esc(a.erreur)} — ${TR('le fichier reste téléchargeable')}</div>`:''}
      <div style="font-size:11px;color:var(--text3);margin-top:2px">${TR('Ajouté le')} ${fdt(d.created_at)}${d.ajoute_par_nom?' · '+esc(d.ajoute_par_nom):''}</div></div>`; }).join('')}
    <div id="cmd-conf-drop" tabindex="0" style="border:1.5px dashed var(--border);border-radius:8px;padding:12px;text-align:center;font-size:13px;color:var(--text2);cursor:pointer;outline:none"
      ondragover="event.preventDefault();this.style.borderColor='var(--accent)';this.style.background='var(--accent-bg,#eef6f1)'"
      ondragleave="this.style.borderColor='';this.style.background=''"
      ondrop="event.preventDefault();this.style.borderColor='';this.style.background='';cmdConfDepot(${id},event.dataTransfer)"
      onpaste="cmdConfDepot(${id},event.clipboardData,event)"
      onclick="if(event.target===this||event.target.tagName==='SPAN'||event.target.tagName==='I')document.getElementById('cmd-conf-file').click()">
      <i class="ti ti-mail-down" style="font-size:20px;color:var(--accent)"></i><br>
      <span>${TR('Glissez ici le mail de confirmation depuis Outlook')}</span><br>
      <span style="font-size:11.5px;color:var(--text3)">${TR('ou cliquez pour choisir un fichier (.msg, .eml, PDF, image) · ou cliquez ici puis Ctrl+V pour coller une capture')}</span>
      <input type="file" id="cmd-conf-file" accept=".msg,.eml,.pdf,.png,.jpg,.jpeg,.webp,.txt,message/rfc822,application/pdf,image/*" multiple style="display:none" onchange="cmdConfDepot(${id},{files:this.files});this.value=''">
    </div>
    <details style="margin-top:6px"><summary style="cursor:pointer;font-size:12px;color:var(--text2)">${TR('…ou coller le texte de la réponse du distributeur')}</summary>
      <textarea class="form-input" id="cmd-conf-texte" rows="4" style="margin-top:6px" placeholder="${TR('Collez ici le texte du mail (expéditeur, date, message)…')}"></textarea>
      <button class="btn sm" type="button" style="margin-top:6px" onclick="cmdConfTexte(${id})"><i class="ti ti-device-floppy"></i>${TR('Enregistrer le texte')}</button></details>
    <div id="cmd-conf-msg" style="font-size:12px;margin-top:4px"></div>`;
}
function _lireDataURL(f){ return new Promise((ok,ko)=>{ const r=new FileReader(); r.onload=()=>ok(r.result); r.onerror=()=>ko(r.error); r.readAsDataURL(f); }); }
async function cmdConfDepot(id, dt, ev){
  const fichiers=[...((dt&&dt.files)||[])];
  const msg=document.getElementById('cmd-conf-msg');
  if(!fichiers.length){
    // Collage de texte (Ctrl+V) dans la zone
    const t=dt && dt.getData ? (dt.getData('text/plain')||'') : '';
    if(ev && t.trim()){ ev.preventDefault(); const ta=document.getElementById('cmd-conf-texte'); if(ta){ ta.value=t; ta.closest('details').open=true; ta.focus(); } return; }
    if(ev) return;
    if(msg) msg.innerHTML=`<span style="color:var(--warning)">${TR("Outlook n'a pas transmis le mail au navigateur. Glissez-le d'abord sur le bureau, puis déposez le fichier ici.")}</span>`;
    return;
  }
  if(ev) ev.preventDefault();
  for(const f of fichiers){
    if(f.size>15*1024*1024){ toast(TR('Fichier trop lourd (15 Mo max)')+' : '+f.name,'ti-alert-circle','var(--danger)'); continue; }
    if(msg) msg.innerHTML=`<i class="ti ti-loader-2"></i> ${TR('Enregistrement de')} ${esc(f.name||TR('la capture'))}…`;
    try{
      const data=await _lireDataURL(f);
      const nom=f.name || ('capture-'+new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')+'.png');
      const r=await API.post(`/commandes/${id}/confirmation`,{ fichier:{ nom, data } });
      cmdConfMajModal(r);
    }catch(e){ if(msg) msg.innerHTML=`<span style="color:var(--danger)">${esc(e.message)}</span>`; return; }
  }
 toast(TR('Confirmation enregistrée'),'ti-mail-check','var(--success)'); cmdConfZone(id);
}
async function cmdConfTexte(id){
  const t=(document.getElementById('cmd-conf-texte')||{}).value||'';
  if(!t.trim()){ alert(TR('Collez d’abord le texte du mail.')); return; }
  try{ const r=await API.post(`/commandes/${id}/confirmation`,{ texte:t }); cmdConfMajModal(r); toast(TR('Confirmation enregistrée'),'ti-mail-check','var(--success)'); cmdConfZone(id); }
  catch(e){ alert(e.message); }
}
// Le serveur a coché « confirmé par mail » : on aligne le formulaire ouvert pour que « Enregistrer » ne l'efface pas.
function cmdConfMajModal(r){
  const radios=[...document.querySelectorAll('input[name="cmd-confirmation-mode"]')];
  if(radios.length && !radios.some(x=>x.checked && x.value)){
    const m=radios.find(x=>x.value===((r&&r.confirmation_mode)||'mail')); if(m){ m.checked=true; toggleDateConfirmation(m); }
    const inp=document.getElementById('cmd-date-confirmation');
    if(inp && r && /^\d{4}-\d{2}-\d{2}/.test(String(r.date_confirmation||''))) inp.value=String(r.date_confirmation).slice(0,10);
  }
}
async function cmdConfSupprimer(id, docId){
  if(!confirm(TR('Supprimer ce document de confirmation ?'))) return;
  try{ await API.del(`/commandes/${id}/confirmations/${docId}`); cmdConfZone(id); }catch(e){ alert(e.message); }
}
Object.assign(window,{ cmdConfZone, cmdConfDepot, cmdConfTexte, cmdConfSupprimer });

function toggleDateConfirmation(el){
  const wrap=document.getElementById('cmd-date-confirmation-wrap');
  const inp=document.getElementById('cmd-date-confirmation');
  if(!wrap) return;
  if(el && el.value){
    wrap.style.display='';
    if(inp && !inp.value) inp.value=new Date().toISOString().slice(0,10);
  } else {
    wrap.style.display='none';
  }
}
window.toggleDateConfirmation=toggleDateConfirmation;

function switchCmdTab(tab){
  ['commande','expedition','facturation','notes'].forEach(k=>{
    const panel = document.getElementById('cmd-tab-'+k);
    const btn   = document.getElementById('tab-btn-'+k);
    if(panel) panel.style.display = k===tab ? '' : 'none';
    if(btn){
      btn.style.borderBottom = k===tab ? '2px solid var(--accent)' : '2px solid transparent';
      btn.style.color = k===tab ? 'var(--accent)' : 'var(--text2)';
    }
  });
  if(tab==='expedition') setTimeout(()=>{ majLienSuiviModal(); majZonePreuveLivraison(); renderRetourLignes(); }, 30);
  if(tab==='notes') {
    // Cacher tous les panels et injecter les notes dans un conteneur dédié
    ['commande','expedition','facturation'].forEach(k=>{
      const p = document.getElementById('cmd-tab-'+k);
      if(p) p.style.display='none';
    });
    const cmdId = window._currentCmdId;
    let notesDiv = document.getElementById('cmd-notes-panel');
    if(!notesDiv) {
      notesDiv = document.createElement('div');
      notesDiv.id = 'cmd-notes-panel';
      notesDiv.style.cssText = 'height:370px;overflow:hidden;display:flex;flex-direction:column';
      // Insert after the last visible tab panel
      const factPanel = document.getElementById('cmd-tab-facturation');
      if(factPanel && factPanel.parentNode) factPanel.parentNode.appendChild(notesDiv);
    }
    notesDiv.style.display = '';
    if(cmdId){
      notesDiv.innerHTML = '<div style="padding:20px;color:#aaa;text-align:center">'+TR("Chargement...")+'</div>';
      renderNotesTab(cmdId).then(function(h){ notesDiv.innerHTML = h; });
    } else {
      // Nouvelle commande : pas encore d'identifiant, donc pas de fil de notes possible.
      notesDiv.innerHTML = '<div style="padding:26px 20px;color:var(--text3);text-align:center;font-size:13px">'
        + '<i class="ti ti-message-circle" style="font-size:26px;display:block;margin-bottom:8px;opacity:.5"></i>'
        + TR("Enregistrez d’abord la commande pour pouvoir ajouter des notes.") + '</div>';
    }
  } else {
    // Cacher le panel notes si on revient sur un autre onglet
    const notesDiv = document.getElementById('cmd-notes-panel');
    if(notesDiv) notesDiv.style.display='none';
  }
}


function commandeEstLivree(){
  const sel = gv('cmd-statut');
  if (sel === 'Livré' || sel === 'Facturé') return true;
  if ((sel === 'Auto' || !sel) && gv('cmd-livraison')) return true;
  return false;
}

function majZonePreuveLivraison(){
  const zone = $('cmd-preuve-zone'); if(!zone) return;
  if(!window._CMD_ID || !commandeEstLivree()){ zone.innerHTML=''; return; }
  const p = window._CMD_PREUVE || {};
  if(p.url){
    const taille = p.taille ? ' ('+(p.taille/1024).toFixed(0)+' Ko)' : '';
    zone.innerHTML = `<div style="margin-top:6px;padding-top:14px;border-top:0.5px solid var(--border)">
      <div class="form-label" style="margin-bottom:8px">${t('cmd_preuve_livraison')||'Preuve de livraison'}</div>
      <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:0.5px solid var(--border-s);border-radius:var(--radius)">
        <a href="${p.url}" target="_blank" rel="noopener" style="display:flex;align-items:center;gap:8px;color:var(--accent);text-decoration:none">
          <i class="ti ${p.mime==='application/pdf'?'ti-file-type-pdf':'ti-photo'}" style="font-size:21px"></i>
          <span style="font-size:14px">${t('cmd_voir_preuve')||'Voir le document'}${taille}</span>
        </a>
        <button class="btn sm danger" type="button" onmousedown="supprimerPreuveLivraison(${window._CMD_ID})"><i class="ti ti-trash"></i></button>
      </div>
    </div>`;
  } else {
    zone.innerHTML = `<div style="margin-top:6px;padding-top:14px;border-top:0.5px solid var(--border)">
      <div class="form-label" style="margin-bottom:8px">${t('cmd_preuve_livraison')||'Preuve de livraison'}</div>
      <label class="btn sm" style="cursor:pointer;display:inline-flex">
        <i class="ti ti-upload"></i>${t('cmd_uploader_preuve')||'Uploader la preuve (PDF, JPEG, PNG)'}
        <input type="file" accept="application/pdf,image/jpeg,image/png" style="display:none" onchange="uploaderPreuveLivraison(this.files[0])">
      </label>
    </div>`;
  }
}

async function uploaderPreuveLivraison(file){
  if(!file || !window._CMD_ID) return;
  toast(t('cmd_upload_en_cours')||'Envoi en cours…','ti-loader-2');
  try{
    const updated = await API.uploadPreuveLivraison(window._CMD_ID, file);
    window._CMD_PREUVE = { url: updated.preuve_livraison_url, mime: updated.preuve_livraison_mime, taille: updated.preuve_livraison_taille };
    majZonePreuveLivraison();
    toast(t('cmd_preuve_envoyee')||'Preuve de livraison enregistrée');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function supprimerPreuveLivraison(id){
  if(!confirm(t('cmd_confirm_suppr_preuve')||'Supprimer la preuve de livraison ?')) return;
  try{
    await API.deletePreuveLivraison(id);
    window._CMD_PREUVE = {};
    majZonePreuveLivraison();
    toast(t('msg_supprime')||'Supprimé');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

// ── Bon de livraison du reliquat (fichier PDF/photo) ──
function majZoneReliquatBL(){
  const zone = $('cmd-reliquat-bl-zone'); if(!zone) return;
  if(!window._CMD_ID){ zone.innerHTML = `<div style="font-size:12px;color:var(--text3)">${TR('Enregistrez la commande pour joindre un fichier de BL.')}</div>`; return; }
  const p = window._CMD_RELIQUAT_BL || {};
  if(p.url){
    zone.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:0.5px solid var(--border-s);border-radius:var(--radius)">
      <a href="${p.url}" target="_blank" rel="noopener" style="display:flex;align-items:center;gap:8px;color:var(--accent);text-decoration:none">
        <i class="ti ${p.mime==='application/pdf'?'ti-file-type-pdf':'ti-photo'}" style="font-size:20px"></i>
        <span style="font-size:13.5px">${esc(p.nom||TR('Bon de livraison'))}</span>
      </a>
      <button class="btn sm danger" type="button" onmousedown="supprimerReliquatBL(${window._CMD_ID})"><i class="ti ti-trash"></i></button>
    </div>`;
  } else {
    zone.innerHTML = `<label class="btn sm" style="cursor:pointer;display:inline-flex">
      <i class="ti ti-upload"></i>${TR('Joindre le bon de livraison (PDF, JPEG, PNG)')}
      <input type="file" accept="application/pdf,image/jpeg,image/png" style="display:none" onchange="uploaderReliquatBL(this.files[0])">
    </label>`;
  }
}
async function uploaderReliquatBL(file){
  if(!file || !window._CMD_ID) return;
  toast(t('cmd_upload_en_cours')||'Envoi en cours…','ti-loader-2');
  try{
    const up = await API.uploadReliquatBL(window._CMD_ID, file);
    window._CMD_RELIQUAT_BL = { url: up.reliquat_bl_data, mime: up.reliquat_bl_mime, nom: up.reliquat_bl_filename };
    majZoneReliquatBL();
    toast(TR('Bon de livraison enregistré'));
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}
async function supprimerReliquatBL(id){
  if(!confirm(TR('Supprimer le bon de livraison ?'))) return;
  try{ await API.deleteReliquatBL(id); window._CMD_RELIQUAT_BL = {}; majZoneReliquatBL(); toast(t('msg_supprime')||'Supprimé'); }
  catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}
window.majZoneReliquatBL = majZoneReliquatBL; window.uploaderReliquatBL = uploaderReliquatBL; window.supprimerReliquatBL = supprimerReliquatBL;

async function chercherFacturesVF(id, numFacture){
  const zone=$('cmd-vf-suggest-list');
  zone.innerHTML=`<div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${t('msg_chargement')}</div>`;
  // Utiliser le numéro de facture saisi si disponible
  const numFact = numFacture || gv('cmd-facture') || '';
  const url = `/commandes/${id}/factures-vf-suggestions${numFact?'?num_facture='+encodeURIComponent(numFact):''}`;
  try{
    const r = await API.get(url);
    if(!r.configured){ zone.innerHTML=`<div style="font-size:13px;color:var(--text2)">${t('cmd_vf_non_configure')||'VosFactures non configuré'}</div>`; return; }
    if(r.reason){ zone.innerHTML=`<div style="font-size:13px;color:var(--text2)">${esc(r.reason)}</div>`; return; }
    if(!r.factures||!r.factures.length){ zone.innerHTML=`<div style="font-size:13px;color:var(--text2)">${t('cmd_vf_aucune')||'Aucune facture récente trouvée pour ce distributeur'}</div>`; return; }
    zone.innerHTML=`<div class="form-label" style="margin-bottom:8px">${t('cmd_vf_choisir')||'Choisis la facture correspondante (à confirmer toi-même, aucun lien automatique fiable côté VosFactures) :'}</div>
      <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow:auto">
        ${r.factures.map((f,i)=>{
          window._VF_SUGGEST=window._VF_SUGGEST||{}; window._VF_SUGGEST[i]=f;
          return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:0.5px solid var(--border-s);border-radius:var(--radius)">
            <div>
              <div style="font-size:14px;font-weight:600">${esc(f.numero||('#'+f.id))} — ${fd(f.date)}</div>
              <div style="font-size:12px;color:var(--text3)">${f.num_serie?('N° série : '+esc(f.num_serie)):(t('cmd_vf_sans_serie')||'Pas de série détectée')}${f.montant_ttc?' · '+parseFloat(f.montant_ttc).toFixed(2)+' €':''}</div>
            </div>
            <button class="btn sm" type="button" onmousedown="appliquerFactureVF(${i})">${t('cmd_vf_utiliser')||'Utiliser'}</button>
          </div>`;
        }).join('')}
      </div>`;
  }catch(e){ zone.innerHTML=`<div style="font-size:13px;color:var(--danger)">${esc(e.message)}</div>`; }
}

function appliquerFactureVF(i){
  const f = (window._VF_SUGGEST||{})[i]; if(!f) return;
  if($('cmd-facture')) $('cmd-facture').value = f.numero || '';
  if(f.num_serie && $('cmd-serie')) $('cmd-serie').value = f.num_serie;
  if($('cmd-facture-vfid')) $('cmd-facture-vfid').value = f.id || '';
  toast(t('cmd_vf_applique')||'Facture rattachée — vérifie puis enregistre');
}

// ── Rattachement d'une facture Pennylane (complément de VosFactures) ─────────
async function chercherFacturesPennylane(id, numFacture){
  const zone=$('cmd-pl-suggest-list'); if(!zone) return;
  zone.innerHTML=`<div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${t('msg_chargement')||'Chargement…'}</div>`;
  const numFact = numFacture || gv('cmd-facture-pl') || '';
  const url = `/commandes/${id}/factures-pennylane-suggestions${numFact?'?num_facture='+encodeURIComponent(numFact):''}`;
  try{
    const r = await API.get(url);
    if(!r.configured){ zone.innerHTML=`<div style="font-size:13px;color:var(--text2)">${TR('Pennylane non configuré')}</div>`; return; }
    if(r.reason){ zone.innerHTML=`<div style="font-size:13px;color:var(--text2)">${esc(r.reason)}</div>`; return; }
    if(!r.factures||!r.factures.length){ zone.innerHTML=`<div style="font-size:13px;color:var(--text2)">${TR('Aucune facture Pennylane trouvée pour ce distributeur')}</div>`; return; }
    zone.innerHTML=`<div class="form-label" style="margin-bottom:8px"><i class="ti ti-brand-stripe" style="color:#6772e5"></i> ${TR('Choisis la facture Pennylane correspondante (rattachement manuel) :')}</div>
      <div style="display:flex;flex-direction:column;gap:6px;max-height:220px;overflow:auto">
        ${r.factures.map((f,i)=>{
          window._PL_SUGGEST=window._PL_SUGGEST||{}; window._PL_SUGGEST[i]=f;
          return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:0.5px solid var(--border-s);border-radius:var(--radius)">
            <div>
              <div style="font-size:14px;font-weight:600">${esc(f.numero||('#'+f.id))}${f.date?' — '+fd((''+f.date).slice(0,10)):''}</div>
              <div style="font-size:12px;color:var(--text3)">${f.distributeur?esc(f.distributeur)+' · ':''}${f.num_serie?('N° série : '+esc(f.num_serie)):(t('cmd_vf_sans_serie')||'Pas de série détectée')}${f.montant_ttc!=null?' · '+parseFloat(f.montant_ttc).toFixed(2)+' €':''}</div>
            </div>
            <button class="btn sm" type="button" onmousedown="appliquerFacturePennylane(${i})">${t('cmd_vf_utiliser')||'Utiliser'}</button>
          </div>`;
        }).join('')}
      </div>`;
  }catch(e){ zone.innerHTML=`<div style="font-size:13px;color:var(--danger)">${esc(e.message)}</div>`; }
}

function appliquerFacturePennylane(i){
  const f = (window._PL_SUGGEST||{})[i]; if(!f) return;
  if($('cmd-facture-pl')) $('cmd-facture-pl').value = f.numero || '';
  if(f.num_serie && $('cmd-serie') && !gv('cmd-serie')) $('cmd-serie').value = f.num_serie;
  if(typeof majStatutBadge==='function') majStatutBadge();
  toast(t('cmd_vf_applique')||'Facture rattachée — vérifie puis enregistre');
}
window.chercherFacturesPennylane=chercherFacturesPennylane;
window.appliquerFacturePennylane=appliquerFacturePennylane;

async function lookupBdcVF(){
  const numero = gv('cmd-bdc').trim();
  if(!numero){ toast(t('cmd_bdc_requis')||'Indique d\u2019abord un n° de bon de commande','ti-alert-circle','var(--danger)'); return; }
  toast(TR('Recherche du bon de commande (Pennylane / VosFactures)…'),'ti-loader-2');
  try{
    // On tente d'abord Pennylane, puis VosFactures en repli
    let r=null, src='vf';
    try{ const pl=await API.pennylane_bdc_lookup(numero); if(pl && pl.found){ r=pl; src='pennylane'; } }catch(_){}
    if(!r){ r = await API.vfBdcLookup(numero); src='vf'; }
    if(r && r.configured===false){ toast('Aucun système (Pennylane / VosFactures) configuré','ti-alert-circle','var(--danger)'); return; }
    if(!r || !r.found){ toast(TR('Bon de commande introuvable (Pennylane / VosFactures)'),'ti-alert-circle','var(--danger)'); return; }
    // Mémorise la source + l'identifiant de pièce pour le bouton « Ouvrir »
    if($('cmd-bdc-source')) $('cmd-bdc-source').value = src;
    if($('cmd-bdc-docid') && r.vf_id!=null) $('cmd-bdc-docid').value = String(r.vf_id);
    if($('cmd-pl-customer')) $('cmd-pl-customer').value = (src==='pennylane' && r.pl_customer_id) ? r.pl_customer_id : '';
    let remplis = [];
    if(r.distributeur && $('cmd-distrib') && !gv('cmd-distrib')){ $('cmd-distrib').value=r.distributeur; remplis.push('distributeur'); prefillGroupeDepuisDistrib(); }
    if(r.modele     && $('cmd-modele')  && !gv('cmd-modele'))  { $('cmd-modele').value=r.modele;       remplis.push('modèle'); }
    if(r.quantite   && $('cmd-quantite'))                       { $('cmd-quantite').value=r.quantite;   }
    if(r.date_commande && $('cmd-date') && !gv('cmd-date'))    { $('cmd-date').value=r.date_commande;   remplis.push('date'); }
    if(r.num_serie  && $('cmd-serie')   && !gv('cmd-serie'))   { $('cmd-serie').value=r.num_serie;      remplis.push('n° série'); }
    // Démo détectée automatiquement dans le document VosFactures
    if(r.kind==='receipt' && $('cmd-bordereau') && !gv('cmd-bordereau')){ $('cmd-bordereau').value=r.numero||''; remplis.push('bordereau de livraison'); majStatutBadge(); }
    if(r.modele_demo && document.getElementById('cmd-demo')){
      document.getElementById('cmd-demo').checked = true;
      majDemoStyle(document.getElementById('cmd-demo'));
      remplis.push('🔄 modèle démo détecté');
    }
    // Lignes structurées : remplace TMP_CMD_LIGNES
    if(r.lignes && r.lignes.length){
      TMP_CMD_LIGNES = r.lignes.map(l=>({designation:(LANG==='en'&&l.designation_en?l.designation_en:l.designation)||'',reference:l.reference||'',quantite:l.quantite||1}));
      renderCmdLignes();
      remplis.push(`${r.lignes.length} ligne${r.lignes.length>1?'s':''}`);
    }
    toast(remplis.length
      ? `${t('cmd_bdc_rempli')||'Données récupérées'} : ${remplis.join(', ')}`
      : t('cmd_bdc_deja_rempli')||'Bon de commande trouvé (champs déjà remplis conservés)');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function lookupFactureVF(){  const numero = gv('cmd-facture').trim();
  if(!numero){ toast(t('cmd_vf_numero_requis')||'Indique d\u2019abord un n° de facture','ti-alert-circle','var(--danger)'); return; }
  toast(t('cmd_vf_recherche_en_cours')||'Recherche dans VosFactures…','ti-loader-2');
  try{
    const r = await API.vfFactureLookup(numero);
    if(!r.configured){ toast(t('cmd_vf_non_configure')||'VosFactures non configuré','ti-alert-circle','var(--danger)'); return; }
    if(!r.found){ toast(t('cmd_vf_facture_introuvable')||'Facture introuvable dans VosFactures','ti-alert-circle','var(--danger)'); return; }
    if(r.num_serie){ $('cmd-serie').value=r.num_serie; toast(t('cmd_vf_serie_recuperee')||'N° de série récupéré'); }
    else toast(t('cmd_vf_sans_serie')||'Pas de série détectée dans cette facture','ti-alert-circle','var(--danger)');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

let TMP_RETOUR_LIGNES = [];

function renderRetourLignes(){
  const el=$('cmd-retour-lignes-list'); if(!el) return;
  if(!TMP_RETOUR_LIGNES.length){
    el.innerHTML=`<div style="font-size:13px;color:var(--text3);padding:6px 0">${t('cmd_retour_articles_empty')||'Aucun article retourné — cliquez "+ Ajouter"'}</div>`;
    return;
  }
  el.innerHTML=`<table style="width:100%;border-collapse:collapse;font-size:13px">
    <thead><tr style="background:var(--bg)">
      <th style="padding:4px 8px;text-align:left;color:var(--text2);font-weight:600">${t('col_designation_court')||'Désignation'}</th>
      <th style="padding:4px 8px;text-align:left;color:var(--text2);font-weight:600;width:120px">${t('col_ref_short')||'Référence'}</th>
      <th style="padding:4px 8px;text-align:center;color:var(--text2);font-weight:600;width:55px">${t('col_qte')||'Qté'}</th>
      <th style="width:28px"></th>
    </tr></thead>
    <tbody>${TMP_RETOUR_LIGNES.map((l,i)=>`<tr style="${i%2===0?'background:var(--surface)':'background:var(--bg)'}">
      <td style="padding:3px 6px"><input class="form-input" style="font-size:13px;padding:3px 7px" value="${esc(l.designation)}" oninput="TMP_RETOUR_LIGNES[${i}].designation=this.value" placeholder="${TR("Désignation *")}"></td>
      <td style="padding:3px 6px"><input class="form-input mono" style="font-size:12px;padding:3px 7px" value="${esc(l.reference||'')}" oninput="TMP_RETOUR_LIGNES[${i}].reference=this.value" placeholder="${TR("Réf.")}"></td>
      <td style="padding:3px 6px"><input class="form-input" type="number" min="1" style="font-size:13px;padding:3px 7px;text-align:center" value="${l.quantite||1}" oninput="TMP_RETOUR_LIGNES[${i}].quantite=parseInt(this.value)||1"></td>
      <td style="padding:3px 2px"><button class="btn sm danger" onclick="TMP_RETOUR_LIGNES.splice(${i},1);renderRetourLignes()" style="padding:3px 5px"><i class="ti ti-x"></i></button></td>
    </tr>`).join('')}</tbody>
  </table>`;
}
function addRetourLigne(){ TMP_RETOUR_LIGNES.push({designation:'',reference:'',quantite:1}); renderRetourLignes();
  setTimeout(()=>{ const r=document.querySelectorAll('#cmd-retour-lignes-list input'); r[r.length-3]?.focus(); },50); }

// Ouvre le bordereau de livraison saisi dans VosFactures ou dans Pennylane
async function ouvrirBordereau(sys){
  const numero = (gv('cmd-bordereau')||'').trim();
  if(!numero){ toast(TR('Renseigne d\'abord le n° de bordereau'),'ti-alert-circle','var(--warning)'); return; }
  if(sys!=='pennylane'){ ouvrirDansVF(null, numero); return; }
  ouvrirPennylaneParNumero(numero, 'commercial_documents');
}
window.ouvrirBordereau = ouvrirBordereau;

async function lookupBordereauVF(){
  const numero = gv('cmd-bordereau').trim();
  if(!numero){ toast('Indique d\u2019abord un N° de bordereau','ti-alert-circle','var(--danger)'); return; }
  toast(TR('Recherche dans VosFactures…'),'ti-loader-2');
  try{
    const r = await API.vfBdcLookup(numero);
    if(!r.configured){ toast(TR('VosFactures non configuré'),'ti-alert-circle','var(--danger)'); return; }
    if(!r.found){ toast(TR('Bordereau introuvable dans VosFactures'),'ti-alert-circle','var(--danger)'); return; }
    let remplis = [];
    if(r.lignes && r.lignes.length){
      TMP_CMD_LIGNES = r.lignes.map(l=>({designation:(LANG==='en'&&l.designation_en?l.designation_en:l.designation)||'',reference:l.reference||'',quantite:l.quantite||1}));
      renderCmdLignes(); remplis.push(`${r.lignes.length} article(s)`);
    }
    if(r.num_serie && $('cmd-serie') && !gv('cmd-serie')){ $('cmd-serie').value=r.num_serie; remplis.push('n° série'); }
    if(r.date_commande && $('cmd-date') && !gv('cmd-date')){ $('cmd-date').value=r.date_commande; remplis.push('date'); }
    toast(remplis.length ? `Bordereau importé : ${remplis.join(', ')}` : 'Bordereau trouvé (données déjà remplies)');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

function majProformaSection(){
  const on = !!$('cmd-proforma')?.checked;
  const desc = $('cmd-proforma-desc'); if(desc) desc.style.display = on ? '' : 'none';
  const box = $('cmd-proforma')?.closest('div');
  if(box) box.style.background = on ? 'var(--warning-bg)' : 'var(--surface)';
  if(!on){ const pe = $('cmd-proforma-payee'); if(pe) pe.checked = false; }
  majStatutBadge();
}
window.majProformaSection = majProformaSection;

function majStatutBadge(){
  const sel = $('cmd-statut'); if(!sel) return;
  const badge = $('cmd-statut-badge');
  const hint  = $('cmd-statut-auto-hint');
  if(sel.value !== 'Auto'){
    if(badge){ badge.textContent = tStatut(sel.value)||sel.value; badge.className = `badge ${cmdStatutClass(sel.value)}`; }
    if(hint) hint.textContent = '';
    return;
  }
  // Calculer le statut auto côté client
  const bdc      = (gv('cmd-bdc')||'').trim();
  const suivi    = (gv('cmd-suivi')||'').trim();
  const livraison = (gv('cmd-livraison')||'').trim();
  const facture  = (gv('cmd-facture')||'').trim() || (gv('cmd-facture-pl')||'').trim();
  const proformaPayee = !!$('cmd-proforma-payee')?.checked;
  const bordereau = (gv('cmd-bordereau')||'').trim();
  let calc = bordereau ? 'En préparation' : 'À préparer';
  if(proformaPayee)              calc = 'Payé';
  else if(facture)               calc = 'Facturé';
  else if(livraison)             calc = 'Livré';
  else if(isRealTracking(suivi)) calc = 'Expédié';
  // bdc → En préparation (déjà valeur par défaut)
  if(badge){ badge.textContent = tStatut(calc); badge.className = `badge ${cmdStatutClass(calc)}`; }
  if(hint)  hint.textContent = '← calculé automatiquement';
}

// Récupère le nom du compte VosFactures (pour construire les liens), en le
// chargeant à la volée si le boot ne l'a pas encore mis en cache.
async function vfAccount(){
  if(window._VF_ACCOUNT) return window._VF_ACCOUNT;
  try{ const s = await API.vfStatus(); if(s && s.account){ window._VF_ACCOUNT = s.account; return s.account; } }catch(_){}
  return null;
}
window.vfAccount = vfAccount;

async function ouvrirAvoirVF(num){
  const account = await vfAccount();
  if(!account){ toast(TR('Compte VosFactures non configuré'),'ti-alert-circle','var(--warning)'); return; }
  window.open(`https://${account}.vosfactures.fr/invoices?search_text=${encodeURIComponent(num)}`, '_blank', 'noopener');
}

function toggleColsPanel(){
  const el = document.getElementById('cmd-cols-panel');
  if(el) el.style.display = el.style.display === 'none' ? '' : 'none';
}
function saveCmdCols(){
  localStorage.setItem('sav_cmd_cols', JSON.stringify(CMD_COLS));
}

async function voirSuiviTracking(numero){
  const el = document.getElementById('tracking-widget');
  if(el) el.innerHTML = '<span style="font-size:12px;color:var(--text2)"><i class="ti ti-loader-2"></i> '+TR("Chargement du suivi…")+'</span>';
  try{
    const r = await API.tracking(numero);
    if(!el) return;
    if(!r.found){
      const lien = r.lien ? `<a href="${r.lien}" target="_blank" rel="noopener" class="btn sm" style="margin-top:4px">
        <i class="ti ti-external-link"></i> Suivre sur ${esc(r.transporteur||'le site')}
      </a>` : '';
      el.innerHTML = `<div style="font-size:12px;color:var(--text3)">${r.message||'Suivi non disponible'} ${lien}</div>`;
      return;
    }
    const events = r.events||[];
    el.innerHTML = `<div style="background:rgba(255,255,255,.55);border:0.5px solid var(--border);border-radius:10px;padding:10px 12px;margin-top:4px">
      <div style="font-size:12px;font-weight:700;margin-bottom:6px;display:flex;align-items:center;gap:6px">
        <span class="badge ${r.statut==='Livré'?'g':r.statut==='Problème'?'urgent':'attente'}">${r.statut||'En cours'}</span>
        <span style="color:var(--text2)">${esc(r.transporteur||'')}</span>
      </div>
      <div style="font-size:12px;max-height:160px;overflow-y:auto">
        ${events.slice(0,5).map(e=>`<div style="padding:3px 0;border-bottom:0.5px solid var(--border);display:flex;gap:8px">
          <span style="color:var(--text3);white-space:nowrap">${e.date?e.date.slice(0,10):''}</span>
          <span>${esc(e.label||'')}</span>
          ${e.lieu?`<span style="color:var(--text3)">${esc(e.lieu)}</span>`:''}
        </div>`).join('')}
      </div>
    </div>`;
  }catch(e){
    if(el) el.innerHTML = `<span style="font-size:12px;color:var(--danger)">${esc(e.message)}</span>`;
  }
}

function majBdcConfirme(){
  const neuf  = !!document.getElementById('cmd-type-fauteuil-neuf')?.checked;
  const demo  = !!document.getElementById('cmd-type-fauteuil-demo')?.checked;
  const pieces= !!document.getElementById('cmd-type-pieces')?.checked;
  const sec = document.getElementById('cmd-bdc-confirme-section');
  if(sec) sec.style.display = (neuf||demo||pieces) ? '' : 'none';
}

function majTypeSuede(){
  const neuf = !!document.getElementById('cmd-type-fauteuil-neuf')?.checked;
  const demo = !!document.getElementById('cmd-type-fauteuil-demo')?.checked;
  const sec = $('cmd-type-section-fauteuil');
  if(sec) sec.style.display = (neuf||demo) ? '' : 'none';
}

// Astuce n° de série : visible tant qu'un fauteuil démo n'a pas de série renseignée.
function majSerieDemoHint(){
  const hint = document.getElementById('cmd-serie-demo-hint');
  if(!hint) return;
  const demo = !!document.getElementById('cmd-type-fauteuil-demo')?.checked;
  const serie = (document.getElementById('cmd-serie')?.value||'').trim();
  hint.style.display = (demo && !serie) ? '' : 'none';
}
window.majSerieDemoHint = majSerieDemoHint;

function renderTopbarPays(){
  const el = document.getElementById('pays-switcher');
  if(!el) return;
  // Visible uniquement pour les admins globaux (sans pays fixé sur le compte)
  if(!isAdmin() || CURRENT_USER.pays){ el.innerHTML=''; return; }
  // Pays actifs (ceux qui ont des commandes, pour l'instant la liste configurée)
  const actifs = PAYS_LIST.filter(p => ['','France','Sweden'].includes(p.code));
  el.innerHTML = actifs.map(p=>`
    <button onclick="setPaysFiltre('${p.code}')" title="${p.label}" style="
      padding:3px 8px;border:none;border-radius:12px;cursor:pointer;font-size:13px;
      background:${_PAYS_FILTRE===p.code?'var(--accent)':'var(--surface)'};
      color:${_PAYS_FILTRE===p.code?'#fff':'var(--text2)'};
      border:0.5px solid ${_PAYS_FILTRE===p.code?'var(--accent)':'var(--border-s)'};
      margin-left:3px;transition:all .15s">
      ${p.flag} ${p.label}
    </button>`).join('');
}

function majDemoStyle(cb){
  const wrap = document.getElementById('cmd-demo-wrap');
  if(wrap){
    wrap.style.borderColor = cb.checked ? 'var(--warning)' : 'var(--border-s)';
    wrap.style.background  = cb.checked ? 'var(--warning-bg)' : 'var(--surface)';
  }
}

function majReliquatSection(){
  const checked = document.getElementById('cmd-reliquat')?.checked;
  const desc = document.getElementById('cmd-reliquat-desc');
  const wrap = document.getElementById('cmd-reliquat')?.parentElement;
  if(desc) desc.style.display = checked ? '' : 'none';
  if(wrap) wrap.style.background = checked ? 'var(--warning-bg)' : 'var(--surface)';
}

function clientFinalBadge(cm) {
  const t = cm.client_final_type;
  const icon = t==='particulier' ? '🏠' : t==='entreprise' ? '🏢' : '👤';
  const bg   = t==='particulier' ? 'rgba(124,58,237,.12)' : t==='entreprise' ? 'rgba(16,185,129,.12)' : 'rgba(46,124,246,.12)';
  const col  = t==='particulier' ? '#7c3aed' : t==='entreprise' ? '#059669' : '#2e7cf6';
  return '<span title="'+esc(cm.client_final)+'" style="display:inline-flex;align-items:center;gap:3px;background:'+bg+';color:'+col+';border-radius:99px;padding:1px 6px;font-size:11px;font-weight:600">'+icon+' '+esc(cm.client_final)+'</span>';
}

const STATUTS_LISTE = ['Auto','À préparer','En préparation','Expédié','Livré','Facturé','Payé','Impayé','Avoir','Problème','Annulé'];

function toggleStatutMenu(e, id, statutActuel){
  // Fermer tout menu ouvert
  document.querySelectorAll('.statut-menu').forEach(m => m.remove());
  const menu = document.createElement('div');
  menu.className = 'statut-menu';
  menu.style.cssText = `position:fixed;z-index:9999;background:#fff;border:0.5px solid rgba(100,150,200,.30);border-radius:12px;box-shadow:0 8px 32px rgba(80,130,200,.20),0 1px 0 rgba(255,255,255,.9) inset;padding:4px 0;min-width:160px`;
  menu.innerHTML = STATUTS_LISTE.map(s => `
    <div onclick="changerStatutCommande(${id},'${s}');this.closest('.statut-menu').remove()"
      style="padding:7px 14px;cursor:pointer;font-size:14px;${s===statutActuel?'font-weight:700;color:var(--accent)':''}
      display:flex;align-items:center;gap:8px" class="statut-option">
      ${s===statutActuel?'<i class="ti ti-check" style="font-size:13px"></i>':'<span style="width:12px"></span>'}
      <span class="badge ${s==='Auto'?'ouvert':cmdStatutClass(s)}" style="font-size:12px">${tStatut(s)||s}</span>
    </div>`).join('');
  document.body.appendChild(menu);
  const rect = e.target.getBoundingClientRect();
  menu.style.left = `${Math.min(rect.left, window.innerWidth - 180)}px`;
  menu.style.top  = `${rect.bottom + 4}px`;
  setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 50);
}

async function changerStatutCommande(id, statut){
  try{
    await API.updateCommande(id, { statut });
    toast(`Statut → ${tStatut(statut)||statut}`, 'ti-check');
    render();
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function enregistrerCommande(id){
  const d = {
    distributeur_nom: gv('cmd-distrib'), groupe: gv('cmd-groupe'), modele: gv('cmd-modele'),
    quantite: parseInt(gv('cmd-quantite'))||1,
    bdc: gv('cmd-bdc'), date_commande: gv('cmd-date')||null,
    bdc_source: gv('cmd-bdc-source')||null, bdc_doc_id: gv('cmd-bdc-docid')||null,
    // Client final : priorité au champ bénéficiaire édité ; le nom du bloc livraison
    // n'est utilisé que si une adresse distincte est réellement choisie (type non vide).
    // Évite que l'ancien nom (caché) ne « revienne » après suppression.
    client_final: gv('cmd-clientfinal') || (gv('cmd-clientfinal-type') ? gv('cf-nom') : ''),
    client_final_type: gv('cmd-clientfinal-type')||null,
    cf_nom: gv('cmd-clientfinal-type') ? (gv('cf-nom')||null) : null,
    cf_prenom: gv('cmd-clientfinal-type') ? (gv('cf-prenom')||null) : null,
    cf_adresse: gv('cmd-clientfinal-type') ? (gv('cf-adresse')||null) : null,
    cf_cp: gv('cmd-clientfinal-type') ? (gv('cf-cp')||null) : null,
    cf_ville: gv('cmd-clientfinal-type') ? (gv('cf-ville')||null) : null,
    cf_tel: gv('cmd-clientfinal-type') ? (gv('cf-tel')||null) : null,
    cf_email: gv('cmd-clientfinal-type') ? (gv('cf-email')||null) : null,
    num_suivi: gv('cmd-suivi'), transporteur: gv('cmd-transporteur')||null,
    date_depart: gv('cmd-depart')||null, date_livraison: gv('cmd-livraison')||null, num_bordereau: gv('cmd-bordereau')||null,
    num_serie: gv('cmd-serie'), num_facture: gv('cmd-facture'), statut: gv('cmd-statut'),
    facture_vf_id: gv('cmd-facture-vfid')||null,
    informations: gv('cmd-infos'),
    reliquat: !!document.getElementById('cmd-reliquat')?.checked,
    reliquat_description: gv('cmd-reliquat-description')||null,
    reliquat_suivi: gv('cmd-reliquat-suivi')||null,
    reliquat_transporteur: gv('cmd-reliquat-transporteur')||null,
    reliquat_bl: gv('cmd-reliquat-bl')||null,
    reliquat_date: gv('cmd-reliquat-date')||null,
    modele_demo: !!document.getElementById('cmd-demo')?.checked,
    num_retour: gv('cmd-num-retour')||null,
    transporteur_retour: gv('cmd-transporteur-retour')||null,
    date_retour: gv('cmd-date-retour')||null,
    num_commande_distrib: gv('cmd-num-distrib')||null,
    commande_type: document.getElementById('cmd-type-fauteuil-neuf')?.checked ? 'fauteuil' : document.getElementById('cmd-type-pieces')?.checked ? 'pieces' : null,
    type_fauteuil_neuf: !!document.getElementById('cmd-type-fauteuil-neuf')?.checked,
    type_fauteuil_demo: !!document.getElementById('cmd-type-fauteuil-demo')?.checked,
    type_pieces:        !!document.getElementById('cmd-type-pieces')?.checked,
    modele_demo:        !!document.getElementById('cmd-type-fauteuil-demo')?.checked,
    demo_duree_mois:    document.getElementById('cmd-type-fauteuil-demo')?.checked ? (parseInt(gv('cmd-demo-duree'))||1) : null,
    confirmation_mode: document.querySelector('input[name="cmd-confirmation-mode"]:checked')?.value||null,
    confirmation_recue: !!(document.querySelector('input[name="cmd-confirmation-mode"]:checked')?.value),
    invoice_se: gv('cmd-invoice-se')||null,
    date_envoi_suede: gv('cmd-date-suede')||null,
    date_confirmation: document.querySelector('input[name="cmd-confirmation-mode"]:checked')?.value ? (gv('cmd-date-confirmation') || window._CMD_CONF_DATE || new Date().toISOString().slice(0,10)) : null,
    num_avoir: gv('cmd-avoir')||null,
    num_facture_pennylane: gv('cmd-facture-pl')||null,
    proforma: !!document.getElementById('cmd-proforma')?.checked,
    num_proforma: gv('cmd-num-proforma')||null,
    proforma_date: gv('cmd-proforma-date')||null,
    proforma_payee: !!document.getElementById('cmd-proforma-payee')?.checked,
    pays: gv('cmd-pays')||CURRENT_USER.pays||'France',
  };
  // Si une proposition a été sélectionnée dans l'autocomplétion, on rattache à la fiche exacte
  const _cid = parseInt(gv('cmd-client-id'))||null; if(_cid) d.client_id = _cid;
  if(!id && gv('cmd-pl-customer')) d.pl_customer_id = gv('cmd-pl-customer');
  if(!d.distributeur_nom){ toast(t('cmd_err_distrib')||'Le distributeur est requis','ti-alert-circle','var(--danger)'); return; }
  try{
    let cmdId = id;
    if(id) await API.updateCommande(id, d);
    else { const r = await API.createCommande(d); cmdId = r.id;
      if(r.fiche_creee) setTimeout(function(){ toast(TR('Nouvelle fiche distributeur créée')+(d.pl_customer_id?TR(' avec les infos Pennylane'):'')+' — '+TR('e-mail de contrôle envoyé'),'ti-user-plus'); }, 900); }
    // Sauvegarder les lignes si une commande existe
    if(cmdId){
      const lignesValides = TMP_CMD_LIGNES.filter(l=>l.designation?.trim());
      await API.saveCommandeLignes(cmdId, lignesValides);
      const retourValides = TMP_RETOUR_LIGNES.filter(l=>l.designation?.trim());
      if(retourValides.length || window._CMD_ID) await API.saveRetourLignes(cmdId, retourValides);
    }
    closeModal(); toast(t('msg_enregistre')||'Enregistré'); render();
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function supprimerCommande(id){
  if(!confirm(t('cmd_confirm_suppr')||'Supprimer cette commande ?')) return;
  try{ await API.deleteCommande(id); closeModal(); toast(t('msg_supprime')||'Supprimé'); render(); }
  catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function syncCommandesVF(){
  toast(t('cmd_sync_en_cours')||'Synchronisation VosFactures en cours…','ti-loader-2');
  try{
    const r = await API.vfSyncCommandes();
    toast(r.message||(t('cmd_sync_ok')||'Synchronisation terminée'));
    render();
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

// ── CATALOGUE ─────────────────────────────────────────────────────

async function renderCatalogue(ttl,c,a){
  ttl.textContent=t('cat_title');
  a.innerHTML=`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end;row-gap:6px">
    <input id="cat-search" class="search-bar" placeholder="${t('cat_search')}" value="${esc(STATE.q)}" style="max-width:280px">
    <button class="btn" onclick="API.exportExcel('catalogue')"><i class="ti ti-file-spreadsheet"></i>${t('btn_excel')}</button>
    <button class="btn primary" onclick="modalPiece()"><i class="ti ti-plus"></i>${t('piece_add')}</button>
    ${isAdmin()?'<button class="btn" onclick="importerVFIds()" title="Lier IDs VosFactures"><i class="ti ti-plug-connected"></i> Lier VF</button>':''}
    <button class="btn" onclick="syncCataloguePennylane(this)" title="${TR('Rapprocher les articles avec les produits Pennylane (référence → TVA, prix TTC)')}"><i class="ti ti-refresh"></i> ${TR('Sync Pennylane')}</button>
    <button class="btn" onclick="modalBLPennylaneStock()" title="${TR('Bons de livraison Pennylane → sortie de stock (VosFactures + appli), fauteuils exclus')}"><i class="ti ti-truck-delivery"></i> ${TR('BL Pennylane → stock')}</button>
    ${isAdmin()?`<button class="btn" onclick="syncTarifsVF(this)" title="${TR("Récupérer depuis VosFactures : prix d'achat Suède, prix distributeur HT et TVA")}"><i class="ti ti-currency-euro"></i> ${TR('Tarifs VosFactures')}</button>`:''}
    <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;margin-left:8px;color:var(--text2)" title="Afficher le prix d'achat fournisseur (Eloflex AB)">
      <input type="checkbox" id="cat-show-price" ${localStorage.getItem('sav_show_prix_achat')==='1'?'checked':''} onchange="localStorage.setItem('sav_show_prix_achat',this.checked?'1':'0');document.getElementById('cat-table')?.classList.toggle('show-prix',this.checked)">
      Prix achat 🇸🇪
    </label>
    <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;color:var(--text2)" title="${TR('Afficher uniquement les articles présents dans le stock SAV')}">
      <input type="checkbox" id="cat-only-sav" ${localStorage.getItem('sav_only_stock_sav')==='1'?'checked':''} onchange="localStorage.setItem('sav_only_stock_sav',this.checked?'1':'0');chargerListeCatalogue()">
      ${TR('Stock SAV uniquement')}
    </label>
    <select id="cat-sommeil" title="${TR('Pièces en sommeil : retirées du catalogue mais conservées')}" onchange="localStorage.setItem('sav_cat_sommeil',this.value);chargerListeCatalogue()" style="font-size:13px;padding:4px 6px;border:0.5px solid var(--border);border-radius:var(--radius);background:var(--surface);color:var(--text2)">
      <option value="" ${!localStorage.getItem('sav_cat_sommeil')?'selected':''}>${TR('Masquer les pièces en sommeil')}</option>
      <option value="1" ${localStorage.getItem('sav_cat_sommeil')==='1'?'selected':''}>${TR('Afficher aussi les pièces en sommeil')}</option>
      <option value="seul" ${localStorage.getItem('sav_cat_sommeil')==='seul'?'selected':''}>${TR('Uniquement les pièces en sommeil')}</option>
    </select>
  </div>`;
  document.getElementById('cat-search')?.addEventListener('input', e => {
    STATE.q = e.target.value;
    clearTimeout(window._CAT); window._CAT = setTimeout(() => chargerListeCatalogue(), 250);
  });
  c.innerHTML=`<div id="catalogue-list-body"><div style="color:var(--text2);font-size:14px;padding:20px 0">${t('msg_chargement')}</div></div>`;
  chargerListeCatalogue();
}

let _catalogueReqId = 0;
async function chargerListeCatalogue(){
  const el = document.getElementById('catalogue-list-body'); if(!el) return;
  const reqId = ++_catalogueReqId;
  let list = await API.catalogue(STATE.q, false, localStorage.getItem('sav_cat_sommeil')||'');
  if(reqId !== _catalogueReqId) return;
  CACHE.catalogue = list;
  if(localStorage.getItem('sav_only_stock_sav')==='1') list = list.filter(p=>(p.stock_sav||0)>0);
  const _tva = v => (v!=null && v!=='') ? (parseFloat(v)%1===0 ? parseFloat(v).toFixed(0) : parseFloat(v).toFixed(1)) + ' %' : '—';
  const _ttc = v => (v!=null && v!=='') ? parseFloat(v).toFixed(2) + ' €' : '—';
  el.innerHTML=`<div class="table-wrap"><table id="cat-table" class="t ${localStorage.getItem('sav_show_prix_achat')==='1'?'show-prix':''}">
    <thead><tr><th style="width:46px"></th><th>${t('col_ref')}</th><th>${t('col_designation')}</th><th>${t('col_ref_fou')}</th><th class="col-prix" style="width:96px">${TR('Achat Suède HT')}</th><th style="width:110px">${TR('Distributeur HT')}</th><th style="width:66px">${TR('TVA distrib.')}</th><th style="width:118px">${TR('Public TTC conseillé')}</th><th title="${TR('Stock VosFactures (synchronisé chaque nuit)')}">${TR('Stock principal')}</th><th style="width:118px" title="${TR('Stock SAV : saisi à la main, jamais synchronisé avec VosFactures')}">${TR('Stock SAV')}</th><th>${t('col_seuil')}</th><th style="width:40px">PL</th><th style="width:40px">VF</th></tr></thead>
    <tbody>${list.map(p=>`<tr onclick="modalPiece(${p.id})" style="${p.en_sommeil?'opacity:.55':''}">
      <td>${p.has_image?`<img src="/api/catalogue/${p.id}/image" class="cat-mini" style="cursor:zoom-in" title="${TR('Cliquer pour agrandir')}" onclick="event.stopPropagation();catVoirImage(${p.id},'${esc(((p.ref||'')+' — '+(p.designation||'')).replace(/'/g,'&#39;'))}')" onmouseenter="catZoom(event,${p.id})" onmousemove="catZoomMove(event)" onmouseleave="catZoomHide()">`:`<span style="display:inline-grid;place-items:center;width:34px;height:34px;border-radius:5px;background:var(--bg);border:1px solid var(--border-s);color:var(--text3)"><i class="ti ti-photo" style="font-size:14px"></i></span>`}</td>
      <td class="mono">${esc(p.ref)}</td><td>${esc(p.designation)}${p.en_sommeil?` <span style="font-size:11px;font-weight:600;color:#6b7280;background:#e5e7eb;border-radius:99px;padding:1px 7px;white-space:nowrap"><i class="ti ti-moon"></i> ${TR('En sommeil')}</span>`:''}
        <button class="btn sm" style="padding:1px 6px;margin-left:4px;opacity:.6" title="${p.en_sommeil?TR('Réveiller (remettre dans le catalogue)'):TR('Mettre en sommeil (retirer du catalogue)')}" onclick="event.stopPropagation();basculerSommeil(${p.id},${p.en_sommeil?'false':'true'})"><i class="ti ${p.en_sommeil?'ti-sun':'ti-moon'}"></i></button></td>
      <td>${esc(p.ref_fournisseur||'')}</td>
      <td class="col-prix" style="font-weight:700">${_ttc(p.prix_achat_suede)}</td>
      <td style="font-weight:600">${parseFloat(p.pxht||0).toFixed(2)} €</td>
      <td style="color:var(--text2)">${_tva(p.tva_distributeur!=null?p.tva_distributeur:5.5)}</td>
      <td style="font-weight:600">${_ttc(p.prix_public_ttc)}</td>
      <td>${p.stock_actif===false?`<span style="color:var(--text3);font-size:12px" title="${TR('Stock non suivi (fauteuil roulant / scooter)')}">${TR('non suivi')}</span>`:`<span class="badge ${p.stock===0?'urgent':p.stock<=p.stock_alerte?'attente':'g'}" ${p.stock_paris?`title="Lagord ${p.stock-p.stock_paris} · Paris ${p.stock_paris}"`:''}>${p.stock}</span>${p.stock_paris?`<div style="font-size:10.5px;color:var(--text3);white-space:nowrap">L ${p.stock-p.stock_paris} · P ${p.stock_paris}</div>`:''}`}</td>
      <td onclick="event.stopPropagation()" style="white-space:nowrap"><span class="stock-sav-ctl" style="display:inline-flex;align-items:center;gap:4px">
        <button class="btn sm" style="padding:1px 7px" title="−1" onclick="majStockSav(${p.id},-1,this)">−</button>
        <span id="ssav-${p.id}" style="min-width:22px;text-align:center;font-weight:700;color:${(p.stock_sav||0)>0?'#7c3aed':'var(--text3)'};cursor:pointer" title="${TR('Cliquer pour saisir une quantité')}" onclick="saisirStockSav(${p.id})">${p.stock_sav||0}</span>
        <button class="btn sm" style="padding:1px 7px" title="+1" onclick="majStockSav(${p.id},1,this)">+</button></span></td>
      <td style="font-size:12px;color:var(--text3)">${p.stock_alerte}</td>
      <td style="text-align:center">${p.pl_product_id?`<a href="https://app.pennylane.com/companies/${PL_COMPANY_ID}/products?id=${p.pl_product_id}" target="_blank" onclick="event.stopPropagation()" title="${TR('Voir dans Pennylane')}" style="color:var(--accent);font-size:14px"><i class="ti ti-external-link"></i></a>`:'—'}</td>
      <td style="text-align:center">${p.vf_product_id?`<a href="https://eloflex.vosfactures.fr/products/${p.vf_product_id}" target="_blank" onclick="event.stopPropagation()" title="${TR("Voir sur VosFactures")}" style="color:var(--accent);font-size:14px"><i class="ti ti-external-link"></i></a>`:'—'}</td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

// ── Bons de livraison Pennylane → sortie de stock ──
async function modalBLPennylaneStock(){
  let d; try{ d = await API.blPennylaneStock(); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const st = s => s==='sortie' ? '<span style="color:#16a34a;font-weight:600">'+TR('Sorti du stock')+'</span>' : s==='ignore' ? '<span style="color:var(--text3)">'+TR('Rien à sortir')+'</span>' : '<span style="color:var(--danger);font-weight:600">'+TR('Erreur')+'</span>';
  const det = l => { let x=l.lignes; if(typeof x==='string'){ try{x=JSON.parse(x);}catch(_){x={};} } x=x||{};
    return (x.mouvements||[]).map(m=>esc(m.quantite+' × '+m.designation)).join('<br>') + ((x.fauteuils_exclus||[]).length?'<div style="color:var(--text3)">'+TR('Fauteuil(s) exclu(s)')+' : '+esc(x.fauteuils_exclus.join(', '))+'</div>':'') + ((x.hors_catalogue||[]).length?'<div style="color:#d97706">'+TR('Hors catalogue')+' : '+esc(x.hors_catalogue.join(', '))+'</div>':''); };
  showModal(`<div class="modal-header"><i class="ti ti-truck-delivery" style="color:var(--accent)"></i><h2>${TR('BL Pennylane → stock')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="font-size:13px;color:var(--text2);margin-top:0;line-height:1.5">${TR('Chaque bon de livraison émis dans Pennylane sort automatiquement les pièces du stock : un bon de sortie « PL-n° » est créé dans VosFactures (stock de référence) et le stock principal de l’appli est mis à jour. Vérification toutes les heures de 7h à 20h. Les fauteuils roulants et scooters ne sont jamais déstockés. Le stock SAV n’est jamais touché.')}</p>
      <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-bottom:12px">
        <div class="form-group" style="margin:0"><label class="form-label">${TR('Prendre en compte les BL à partir du')}</label><input class="form-input" type="date" id="blpl-depuis" value="${esc(d.depuis||'')}" style="max-width:180px"></div>
        ${isAdmin()?`<button class="btn" onclick="enregistrerDepuisBLPL()">${TR('Enregistrer la date')}</button>`:''}
        <button class="btn" onclick="lancerBLPL(true)"><i class="ti ti-eye"></i> ${TR('Simuler')}</button>
        <button class="btn primary" onclick="lancerBLPL(false)"><i class="ti ti-player-play"></i> ${TR('Traiter maintenant')}</button>
      </div>
      <div id="blpl-res"></div>
      <div style="font-weight:600;margin:10px 0 6px">${TR('BL déjà traités')} (${(d.bl||[]).length})</div>
      ${(d.bl||[]).length ? `<div class="table-wrap" style="max-height:45vh;overflow:auto"><table class="t"><thead><tr><th>${TR('BL')}</th><th>${TR('Date')}</th><th>${TR('Client')}</th><th>${TR('Résultat')}</th><th>${TR('Pièces')}</th></tr></thead><tbody>
        ${d.bl.map(l=>`<tr><td class="mono">${esc(l.numero||'')}</td><td style="white-space:nowrap">${esc(l.date_doc||'')}</td><td>${esc(l.client||'')}</td><td>${st(l.statut)}${l.message?'<div style="font-size:11px;color:var(--text3)">'+esc(l.message)+'</div>':''}</td><td style="font-size:12px">${det(l)}</td></tr>`).join('')}
      </tbody></table></div>` : `<p style="color:var(--text3);font-size:13px">${TR('Aucun BL traité pour le moment.')}</p>`}
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Fermer')}</button></div>`);
}
window.modalBLPennylaneStock = modalBLPennylaneStock;
async function enregistrerDepuisBLPL(){
  try{ await API.setBLPennylaneDepuis(gv('blpl-depuis')); toast(TR('Date enregistrée'),'ti-check','var(--success)'); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.enregistrerDepuisBLPL = enregistrerDepuisBLPL;
async function lancerBLPL(simulation){
  const el = document.getElementById('blpl-res'); if(el) el.innerHTML = '<i class="ti ti-loader-2"></i> '+TR('Lecture des BL Pennylane…');
  try{
    const r = await API.syncBLPennylaneStock({ simulation, depuis: gv('blpl-depuis')||null });
    const lignes = (r.details||[]).map(x=> x.erreur ? '<div style="color:var(--danger)">'+esc(x.numero)+' : '+esc(x.erreur)+'</div>'
      : '<div><b>'+esc(x.numero)+'</b> '+esc(x.client||'')+' — '+((x.mouvements||[]).map(m=>esc(m.quantite+' × '+m.designation)).join(', ')||TR('rien à sortir'))+((x.fauteuils_exclus||[]).length?' <span style="color:var(--text3)">('+TR('fauteuil exclu')+')</span>':'')+((x.hors_catalogue||[]).length?' <span style="color:#d97706">('+TR('hors catalogue')+' : '+esc(x.hors_catalogue.join(', '))+')</span>':'')+'</div>').join('');
    if(el) el.innerHTML = '<div style="background:var(--bg);border:1px solid var(--border-s);border-radius:8px;padding:10px 12px;font-size:13px;line-height:1.6">'
      + (simulation ? '<b>'+TR('Simulation')+'</b> — ' : '') + r.bl_trouves+' '+TR('BL depuis le')+' '+esc(r.depuis)
      + (simulation ? '' : ' · '+r.sorties+' '+TR('sortie(s) de stock')+' · '+r.ignores+' '+TR('sans pièce')+(r.erreurs?' · <span style="color:var(--danger)">'+r.erreurs+' '+TR('erreur(s)')+'</span>':''))
      + (lignes ? '<div style="margin-top:6px">'+lignes+'</div>' : '<div style="color:var(--text3)">'+TR('Aucun nouveau BL à traiter.')+'</div>') + '</div>';
    if(!simulation){ CACHE.catalogue=[]; setTimeout(()=>modalBLPennylaneStock(), 1500); }
  }catch(e){ if(el) el.innerHTML = '<span style="color:var(--danger)">Erreur : '+esc(e.message)+'</span>'; }
}
window.lancerBLPL = lancerBLPL;

async function basculerSommeil(id, v){
  try{ await API.sommeilPiece(id, v); toast(v?TR('Pièce mise en sommeil'):TR('Pièce remise dans le catalogue'),'ti-moon','var(--success)'); CACHE.catalogue=[]; chargerListeCatalogue(); if(typeof refreshBadges==='function') refreshBadges(); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.basculerSommeil = basculerSommeil;

// Stock SAV (jamais synchronisé avec VosFactures) : +1 / −1 ou saisie directe depuis la liste
async function majStockSav(id, delta, btn){
  if(btn) btn.disabled = true;
  try{ const r = await API.stockSav(id, {delta}); const el = document.getElementById('ssav-'+id);
    if(el){ el.textContent = r.stock_sav; el.style.color = r.stock_sav>0 ? '#7c3aed' : 'var(--text3)'; }
    const it = (CACHE.catalogue||[]).find(x=>x.id===id); if(it) it.stock_sav = r.stock_sav;
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
  finally{ if(btn) btn.disabled = false; }
}
window.majStockSav = majStockSav;
async function saisirStockSav(id){
  const it = (CACHE.catalogue||[]).find(x=>x.id===id);
  const v = prompt(TR('Stock SAV de')+' « '+((it&&it.designation)||'')+' » :', it ? (it.stock_sav||0) : 0);
  if(v===null) return; const n = parseInt(v); if(isNaN(n) || n<0){ alert(TR('Quantité invalide')); return; }
  try{ const r = await API.stockSav(id, {valeur:n}); const el = document.getElementById('ssav-'+id);
    if(el){ el.textContent = r.stock_sav; el.style.color = r.stock_sav>0 ? '#7c3aed' : 'var(--text3)'; }
    if(it) it.stock_sav = r.stock_sav;
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.saisirStockSav = saisirStockSav;

// ── RAPPORTS ──────────────────────────────────────────────────────

async function renderRapports(ttl,c,a){
  ttl.textContent=t('rap_title');
  c.innerHTML=`
    <div class="grid-2" style="gap:14px">
      <div class="card">
        <div class="section-title"><i class="ti ti-file-spreadsheet"></i>Export Excel</div>
        <div class="form-group"><label class="form-label">${TR('Période')}</label>
          <div class="grid-2"><input class="form-input" id="exp-from" type="date"><input class="form-input" id="exp-to" type="date"></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px">
          <button class="btn success" onclick="exportExcel('interventions')"><i class="ti ti-tool"></i>Interventions</button>
          <button class="btn success" onclick="exportExcel('catalogue')"><i class="ti ti-box"></i>${TR('Catalogue pièces')}</button>
          <button class="btn success" onclick="exportExcel('clients')"><i class="ti ti-users"></i>Clients</button>
          <button class="btn primary" onclick="exportExcel('complet')"><i class="ti ti-file-zip"></i>Export complet (tous les onglets)</button>
        </div>
      </div>
      <div class="card">
        <div class="section-title"><i class="ti ti-file-type-pdf"></i>Export PDF</div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <div style="font-size:13px;color:var(--text2)">${TR('Les PDF se génèrent depuis chaque fiche client, fauteuil ou intervention via le bouton PDF correspondant.')}</div>
          <div class="divider"></div>
          <div class="section-title"><i class="ti ti-filter"></i>Filtres interventions</div>
          <div class="form-group"><label class="form-label">${TR('Statut')}</label>
            <select class="form-input" id="r-statut"><option value="">Tous</option><option>Ouvert</option><option>En attente</option><option>${TR('Fermé')}</option></select>
          </div>
          <div class="form-group"><label class="form-label">Garantie</label>
            <select class="form-input" id="r-garantie"><option value="">Tous</option><option value="1">Sous garantie</option><option value="0">Hors garantie</option></select>
          </div>
          <button class="btn success" onclick="exportExcelFiltre()"><i class="ti ti-file-spreadsheet"></i>${TR('Export filtré')}</button>
        </div>
      </div>
    </div>`;
}

function exportExcel(type){
  API.exportExcel(type,{date_from:gv('exp-from')||undefined, date_to:gv('exp-to')||undefined});
  toast(TR('Téléchargement en cours…'),'ti-download');
}
function exportExcelFiltre(){
  const params={};
  const s=gv('r-statut'); if(s) params.statut=s;
  const g=gv('r-garantie'); if(g!=='') params.garantie=g;
  API.exportExcel('interventions',params);
  toast(TR('Téléchargement en cours…'),'ti-download');
}

// ── ALERTES ───────────────────────────────────────────────────────

async function renderAlertes(ttl,c,a){
  ttl.textContent=t('alertes_title');
  a.innerHTML=`<button class="btn" onclick="API.marquerToutesLues().then(()=>{refreshBadges();render();})"><i class="ti ti-checks"></i>${t('alertes_tout_lire')}</button>`;
  const [list, demos, prm] = await Promise.all([API.alertes(), API.demosSuivi().catch(()=>[]), API.parametres().catch(()=>null)]);
  const relDemosOff = prm && prm.email_relance_demos==='0';
  const icons={relance:'ti-clock',retour_manquant:'ti-truck-return',garantie_expire:'ti-shield-x',stock_faible:'ti-alert-triangle',stock_zero:'ti-circle-x',intervention_fermee:'ti-circle-check',demo_rappel:'ti-wheelchair'};
  const colors={relance:'var(--warning)',retour_manquant:'var(--accent)',garantie_expire:'var(--danger)',stock_faible:'var(--warning)',stock_zero:'var(--danger)',intervention_fermee:'var(--success)',demo_rappel:'var(--warning)'};
  const demosHtml = (demos&&demos.length) ? `<div class="card" style="margin-bottom:14px">
      <div class="section-title" style="margin-bottom:10px"><i class="ti ti-wheelchair"></i> Démos à suivre (${demos.length})
        ${prm?`<button class="btn sm" style="margin-left:auto" onclick="basculerRelanceDemos(${relDemosOff?1:0})" title="${TR('Activer / désactiver les relances e-mail des démos à rapatrier')}"><i class="ti ${relDemosOff?'ti-mail-off':'ti-mail'}"></i> ${relDemosOff?TR('Relances e-mail désactivées'):TR('Relances e-mail activées')}</button>`:''}</div>
      <div class="table-wrap"><table class="t">
        <thead><tr><th>${TR('Distributeur')}</th><th>${TR('Modèle / Série')}</th><th>${TR('Livraison')}</th><th>Rappel</th><th>${TR('Retour / Prolonger / Facturer')}</th></tr></thead>
        <tbody>${demos.map(d=>`<tr>
          <td>${esc(d.client_nom||d.distributeur_nom)}${d.client_ville?` <span style="color:var(--text3);font-size:12px">${esc(d.client_ville)}</span>`:''}</td>
          <td>${esc(d.modele||'')} ${d.num_serie?`<span class="mono" style="font-size:12px;color:var(--text3)">${esc(d.num_serie)}</span>`:''}</td>
          <td style="font-size:13px">${esc(d.date_livraison||'—')}</td>
          <td><span class="badge ${d.du?'urgent':'hg'}" style="font-size:12px">${esc(d.demo_rappel_date)}${d.du?' ⚠':''}</span></td>
          <td style="white-space:nowrap">
            <button class="btn sm" onclick="demoCloturer(${d.id},'retour')" title="${TR("Retour organisé")}"><i class="ti ti-truck-return"></i></button>
            <button class="btn sm" onclick="demoProlonger(${d.id},'${d.demo_rappel_date}')" title="Prolonger le rappel"><i class="ti ti-calendar-plus"></i></button>
            <button class="btn sm success" onclick="demoCloturer(${d.id},'facture')" title="${TR("Facturé / vendu")}"><i class="ti ti-file-euro"></i></button>
            <button class="btn sm" onclick="demoCloturer(${d.id},'avoir')" title="${TR("Clôturer en avoir (annulation)")}"><i class="ti ti-receipt-refund"></i></button>
          </td></tr>`).join('')}</tbody>
      </table></div>
    </div>` : '';
  c.innerHTML=demosHtml + (list.length===0?`<div class="empty"><i class="ti ti-bell-off"></i>${t('alertes_empty')}</div>`:
    `<div class="card">${list.map(al=>`
      <div class="alerte-row">
        <div class="alerte-icon" style="background:${colors[al.type]||'var(--accent)'}20;color:${colors[al.type]||'var(--accent)'}">
          <i class="ti ${icons[al.type]||'ti-bell'}"></i>
        </div>
        <div style="flex:1">
          <div style="font-size:14px">${esc(al.message)}</div>
          <div style="font-size:12px;color:var(--text3);margin-top:2px">${al.created_at?.slice(0,16).replace('T',' ')}</div>
        </div>
        <button class="btn sm" onclick="API.marquerAlerteLue(${al.id}).then(()=>{refreshBadges();render();})"><i class="ti ti-x"></i></button>
      </div>`).join('')}</div>`);
}

async function basculerRelanceDemos(activer){
  const msg = activer ? TR('Réactiver les relances e-mail des démos à rapatrier ?') : TR('Désactiver les relances e-mail des démos à rapatrier ?\n(Les alertes dans l\'appli restent affichées.)');
  if(!confirm(msg)) return;
  try{ await API.saveParametres({email_relance_demos: activer?'1':'0'}); toast(activer?TR('Relances e-mail démos activées'):TR('Relances e-mail démos désactivées'), activer?'ti-mail':'ti-mail-off'); render(); }catch(e){ alert(e.message); }
}
window.basculerRelanceDemos = basculerRelanceDemos;

// Saisie d'une date dans un calendrier (affiché jj/mm/aaaa) ; renvoie AAAA-MM-JJ ou null si annulé
function choisirDate(titre, iso){
  return new Promise(ok=>{
    const v = /^\d{4}-\d{2}-\d{2}/.test(String(iso||'')) ? String(iso).slice(0,10) : '';
    window._choixDate = d => { closeModal(); window._choixDate = null; ok(d); };
    showModal(`<div class="modal-header"><i class="ti ti-calendar" style="font-size:19px;color:var(--accent)"></i><h2>${esc(titre)}</h2><button class="btn sm" onclick="_choixDate(null)"><i class="ti ti-x"></i></button></div>
      <div class="modal-body"><input type="date" class="form-input" id="choix-date" value="${v}" style="max-width:220px"
        onkeydown="if(event.key==='Enter'&&this.value)_choixDate(this.value)"></div>
      <div class="modal-footer"><button class="btn" onclick="_choixDate(null)">${TR('Annuler')}</button>
        <button class="btn primary" onclick="const x=document.getElementById('choix-date').value; if(!x){alert('${TR('Choisissez une date')}');return;} _choixDate(x)"><i class="ti ti-check"></i>${TR('Valider')}</button></div>`);
    const m=document.querySelector('#modal-area .modal'); if(m) m.style.maxWidth='420px';
    setTimeout(()=>{ const i=document.getElementById('choix-date'); if(i){ i.focus(); try{ i.showPicker && i.showPicker(); }catch(_){} } },60);
  });
}
window.choisirDate = choisirDate;
async function demoProlonger(id, cur){
  const d = await choisirDate(TR('Nouvelle date de rappel'), cur);
  if(!d) return;
  try{ await API.demoProlonger(id, d); toast(TR('Rappel prolongé au ')+fd(d),'ti-calendar-plus'); refreshBadges(); render(); }catch(e){ alert(e.message); }
}
async function demoCloturer(id, resultat){
  const lbl = resultat==='facture' ? TR('vendue / facturée')
            : resultat==='avoir'   ? TR('annulée par avoir')
            : TR('de retour à Éloflex France');
  const suite = resultat==='facture' ? TR('Elle sort du parc démo (conservée dans le Suivi commandes).')
              : resultat==='avoir'   ? TR('Elle sort du parc démo (annulation) et n’apparaît plus que dans l’Historique.')
              : TR('Elle reste dans le parc, marquée « Disponible » pour un autre essai.');
  if(!confirm(TR('Marquer cette démo comme ')+lbl+' ? '+suite)) return;
  // Pour un retour : on saisit la date réelle de retour (sert au planning). Vide = aujourd'hui.
  let retourDate = null;
  if(resultat==='retour'){
    const today = new Date().toISOString().slice(0,10);
    const d = await choisirDate(TR('Date de retour à Éloflex France'), today);
    if(!d) return;                                    // annulé
    retourDate = d;
  }
  const okMsg = resultat==='facture' ? TR('Démo marquée vendue')
              : resultat==='avoir'   ? TR('Démo clôturée par avoir')
              : TR('Démo de retour — disponible');
  try{ await API.demoCloturer(id, resultat, retourDate); toast(okMsg,'ti-check'); refreshBadges(); render(); }catch(e){ alert(e.message); }
}
window.demoProlonger=demoProlonger; window.demoCloturer=demoCloturer;
async function reserverDemoRetour(id, prefill){
  const nom = prompt(TR('Réserver cette unité, à son retour, pour quel distributeur ? (videz le champ pour retirer la réservation)'), prefill||'');
  if(nom===null) return;                       // annulé
  const v = nom.trim();
  try{ await API.demoReserver(id, v); toast(v?TR('Réservé au retour pour ')+v:TR('Réservation retirée'),'ti-bookmark'); render(); }catch(e){ alert(e.message); }
}
window.reserverDemoRetour=reserverDemoRetour;

// ── Parc de démo : showroom de Paris ───────────────────────────────
async function demoShowroom(id, on){
  if(!confirm(on
    ? TR('Mettre cette démo au showroom de Paris ?')+'\n'+TR('Elle reste prêtable à un distributeur et peut être vendue.')
    : TR('Retirer cette démo du showroom ? Elle redevient « Disponible ».'))) return;
  try{ await API.demoShowroom(id, on); toast(on?TR('Démo placée au showroom'):TR('Démo retirée du showroom'),'ti-building-store'); render(); }catch(e){ alert(e.message); }
}
window.demoShowroom = demoShowroom;

// ── Entrée showroom : fauteuils neufs reçus de Suède sans bon de commande ──
// Saisie par lot (une ligne par fauteuil, ou collage depuis Excel : Modèle ⇥ Référence ⇥ N° de série),
// contrôle (aperçu) puis intégration directe dans l'onglet Showroom du Parc de démo.
const _ES_MODELES=['Modèle L','Modèle L2','Modèle R','Modèle F','Modèle P','Modèle D2','Modèle X','Modèle H','Modèle C3','Modèle C','Modèle K','Modèle H2','Modèle S1'];
let _ES = { lignes:[], apercu:null };
function _esModele(v){
  const s=String(v||'').trim(); if(!s) return '';
  const exact=_ES_MODELES.find(m=>m.toLowerCase()===s.toLowerCase()); if(exact) return exact;
  const k=s.toUpperCase().replace(/^MOD[EÈ]LE\s*/,'').replace(/^ELOFLEX\s*/,'').trim();
  return _ES_MODELES.find(m=>m.slice(7).toUpperCase()===k) || s;
}
function modalEntreeShowroom(){
  _ES = { lignes:[{modele:'',reference:'',num_serie:''}], apercu:null };
  const today=new Date().toISOString().slice(0,10);
  showModal(`<div class="modal-header"><i class="ti ti-building-store" style="font-size:19px;color:#9333ea"></i><h2>${TR('Entrée showroom')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="max-width:860px">
      <div style="font-size:13.5px;color:var(--text2);margin-bottom:12px">${TR('Fauteuils neufs reçus de Suède sans bon de commande. Ils arrivent directement dans l’onglet Showroom, rattachés à Eloflex France, hors numérotation annuelle et hors statistiques de ventes.')}</div>
      <div style="display:grid;grid-template-columns:160px 1fr 1fr;gap:10px;margin-bottom:12px">
        <div class="form-group" style="margin:0"><label class="form-label">${TR('Date de réception')}</label><input class="form-input" type="date" id="es-date" value="${today}"></div>
        <div class="form-group" style="margin:0"><label class="form-label">${TR('Réf. Suède (facultatif)')}</label><input class="form-input mono" id="es-invoice" placeholder="${TR('n° de BL / facture SE')}"></div>
        <div class="form-group" style="margin:0"><label class="form-label">${TR('Note (commune au lot)')}</label><input class="form-input" id="es-note" placeholder="${TR('ex. lot reçu par DSV')}"></div>
      </div>
      <details style="margin-bottom:10px"><summary style="cursor:pointer;font-size:13.5px;color:var(--accent)"><i class="ti ti-clipboard"></i> ${TR('Coller une liste depuis Excel')}</summary>
        <div style="font-size:12.5px;color:var(--text3);margin:6px 0">${TR('Une ligne par fauteuil, colonnes : Modèle, Référence, N° de série (tabulation, point-virgule ou virgule).')}</div>
        <textarea class="form-input mono" id="es-coller" rows="4" style="width:100%" placeholder="L&#9;7350006080000&#9;A08L2511000001"></textarea>
        <button class="btn sm" style="margin-top:6px" onclick="esColler()"><i class="ti ti-arrow-down"></i>${TR('Ajouter à la liste')}</button>
      </details>
      <div id="es-table"></div>
      <div id="es-apercu" style="margin-top:10px"></div>
    </div>
    <div class="modal-footer" style="margin-top:12px">
      <button class="btn" onclick="closeModal()">${TR('Annuler')}</button>
      <button class="btn" onclick="esVerifier()"><i class="ti ti-checklist"></i>${TR('Vérifier')}</button>
      <button class="btn primary" id="es-go" onclick="esIntegrer()" disabled><i class="ti ti-building-store"></i>${TR('Intégrer au showroom')}</button>
    </div>`);
  esDessiner();
}
function esDessiner(){
  const b=document.getElementById('es-table'); if(!b) return;
  const opts=v=>`<option value=""></option>`+_ES_MODELES.map(m=>`<option${m===v?' selected':''}>${m}</option>`).join('')+(v&&!_ES_MODELES.includes(v)?`<option selected>${esc(v)}</option>`:'');
  b.innerHTML=`<table class="table" style="width:100%"><thead><tr><th style="width:30px">#</th><th style="width:150px">${TR('Modèle')}</th><th>${TR('Référence')}</th><th>${TR('N° de série')}</th><th style="width:40px"></th></tr></thead><tbody>
    ${_ES.lignes.map((l,i)=>`<tr><td style="color:var(--text3)">${i+1}</td>
      <td><select class="form-input" onchange="esMaj(${i},'modele',this.value)">${opts(l.modele)}</select></td>
      <td><input class="form-input mono" value="${esc(l.reference)}" oninput="esMaj(${i},'reference',this.value)"></td>
      <td><input class="form-input mono" value="${esc(l.num_serie)}" oninput="esMaj(${i},'num_serie',this.value)"></td>
      <td><button class="btn sm" title="${TR('Retirer')}" onclick="esRetirer(${i})"><i class="ti ti-trash"></i></button></td></tr>`).join('')}
    </tbody></table>
    <button class="btn sm" style="margin-top:6px" onclick="esAjouter()"><i class="ti ti-plus"></i>${TR('Ajouter un fauteuil')}</button>`;
}
function _esInvalider(){ _ES.apercu=null; const g=document.getElementById('es-go'); if(g) g.disabled=true; const a=document.getElementById('es-apercu'); if(a) a.innerHTML=''; }
function esMaj(i,k,v){ if(_ES.lignes[i]) _ES.lignes[i][k]=v; _esInvalider(); }
function esAjouter(){ _ES.lignes.push({modele:(_ES.lignes[_ES.lignes.length-1]||{}).modele||'',reference:'',num_serie:''}); _esInvalider(); esDessiner(); }
function esRetirer(i){ _ES.lignes.splice(i,1); if(!_ES.lignes.length) _ES.lignes.push({modele:'',reference:'',num_serie:''}); _esInvalider(); esDessiner(); }
function esColler(){
  const ta=document.getElementById('es-coller'); if(!ta) return;
  const nouvelles=ta.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean).map(x=>{
    const c=x.split(/\t|;|,/).map(y=>y.trim());
    if(c.length===1) return {modele:'',reference:'',num_serie:c[0]};
    if(c.length===2) return {modele:_esModele(c[0]),reference:'',num_serie:c[1]};
    return {modele:_esModele(c[0]),reference:c[1],num_serie:c[2]};
  }).filter(l=>!/^(mod[eè]le|n°|num)/i.test(l.modele+l.num_serie));   // ignore une ligne d'en-tête
  _ES.lignes=_ES.lignes.filter(l=>l.modele||l.reference||l.num_serie).concat(nouvelles);
  if(!_ES.lignes.length) _ES.lignes.push({modele:'',reference:'',num_serie:''});
  ta.value=''; _esInvalider(); esDessiner();
}
function _esPayload(apercu){
  return { apercu, date:gv('es-date'), invoice_se:gv('es-invoice'), note:gv('es-note'),
    unites:_ES.lignes.filter(l=>l.modele||l.reference||l.num_serie) };
}
function esDessinerResultat(r){
  const a=document.getElementById('es-apercu'); if(!a) return;
  const R=r.resume||{};
  a.innerHTML=`<div style="font-size:13.5px;margin-bottom:6px">${r.apercu
      ? `<b>${R.a_integrer}</b> ${TR('fauteuil(s) prêt(s) à intégrer')}${R.en_erreur?` · <span style="color:var(--danger)"><b>${R.en_erreur}</b> ${TR('en erreur (ignoré(s))')}</span>`:''} · ${TR('propriétaire')} : <b>${esc(R.proprietaire||'')}</b>`
      : `<span style="color:var(--success)"><i class="ti ti-check"></i> <b>${R.integres||0}</b> ${TR('fauteuil(s) intégré(s) au showroom')}</span>${R.en_erreur?` · <span style="color:var(--danger)">${R.en_erreur} ${TR('non intégré(s)')}</span>`:''}`}</div>
    <table class="table" style="width:100%"><tbody>${(r.lignes||[]).map(l=>`<tr>
      <td style="width:30px;color:var(--text3)">${l.ligne}</td><td>${esc(l.modele)}</td><td class="mono">${esc(l.num_serie)}</td>
      <td style="font-size:12.5px">${l.erreurs.length?`<span style="color:var(--danger)"><i class="ti ti-x"></i> ${esc(l.erreurs.join(' ; '))}</span>`:(l.commande_id?`<span style="color:var(--success)"><i class="ti ti-check"></i> ${TR('commande')} #${l.commande_id}</span>`:`<span style="color:var(--success)"><i class="ti ti-check"></i> OK</span>`)}${l.alertes.length?`<div style="color:var(--warning)"><i class="ti ti-alert-triangle"></i> ${esc(l.alertes.join(' ; '))}</div>`:''}${l.designation?`<div style="color:var(--text3)">${esc(l.designation)}</div>`:''}</td></tr>`).join('')}</tbody></table>`;
}
async function esVerifier(){
  try{
    const r=await API.entreeShowroom(_esPayload(true));
    _ES.apercu=r; esDessinerResultat(r);
    const g=document.getElementById('es-go'); if(g) g.disabled=!(r.resume&&r.resume.a_integrer>0);
  }catch(e){ alert(e.message); }
}
async function esIntegrer(){
  if(!_ES.apercu) return esVerifier();
  const n=_ES.apercu.resume.a_integrer;
  if(!confirm(TR('Intégrer')+' '+n+' '+TR('fauteuil(s) au showroom de Paris ?'))) return;
  const g=document.getElementById('es-go'); if(g) g.disabled=true;
  try{
    const r=await API.entreeShowroom(_esPayload(false));
    esDessinerResultat(r);
    toast((r.resume.integres||0)+' '+TR('fauteuil(s) ajouté(s) au showroom'),'ti-building-store');
    _ES.apercu=null;
    if(STATE.view==='parc-demo'){ PARC_TAB='show'; }
    const mb=document.querySelector('.modal-footer'); if(mb) mb.innerHTML=`<button class="btn primary" onclick="closeModal();render()">${TR('Fermer')}</button>`;
  }catch(e){ alert(e.message); if(g) g.disabled=false; }
}
Object.assign(window,{modalEntreeShowroom,esMaj,esAjouter,esRetirer,esColler,esVerifier,esIntegrer});

// ── Parc de démo : date de prêt souhaitée par modèle (rappel par mail) ──
function pretSouhaitModal(id, modele){
  const sw = id ? (window._PARC_SOUHAITS||[]).find(x=>x.id===id) : null;
  if(id && !sw) return;
  const today = new Date().toISOString().slice(0,10);
  const v = sw || { modele: modele||'', date_souhaitee:'', date_rappel:'', pour_qui:'', note:'', email: window._PARC_EMAIL_DEFAUT||'sav@eloflex.fr' };
  const mods = (window._PARC_MODELES||[]);
  window._psRappelManuel = !!sw;
  showModal(`<div class="modal-header"><i class="ti ti-calendar-event" style="font-size:19px;color:#9333ea"></i><h2>${sw?TR('Prêt souhaité'):TR('Nouvelle date de prêt souhaitée')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:10px 14px">
        <div class="form-group"><label class="form-label">${TR('Modèle')} *</label><input class="form-input" id="ps-modele" list="ps-mods" value="${esc(v.modele||'')}"><datalist id="ps-mods">${mods.map(m=>`<option value="${esc(m)}">`).join('')}</datalist></div>
        <div class="form-group"><label class="form-label">${TR('Pour (distributeur / client)')}</label><input class="form-input" id="ps-pour" value="${esc(v.pour_qui||'')}"></div>
        <div class="form-group"><label class="form-label">${TR('Date de prêt souhaitée')} *</label><input type="date" class="form-input" id="ps-date" value="${esc((v.date_souhaitee||'').slice(0,10))}" onchange="pretSouhaitAutoRappel()"></div>
        <div class="form-group"><label class="form-label">${TR('Date du rappel par mail')} *</label><input type="date" class="form-input" id="ps-rappel" value="${esc((v.date_rappel||'').slice(0,10))}" onchange="window._psRappelManuel=true"><div style="font-size:11.5px;color:var(--text3);margin-top:3px">${TR('Par défaut 7 jours avant la date souhaitée')}</div></div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Envoyer le rappel à')} *</label><input class="form-input" id="ps-email" value="${esc(v.email||'')}" placeholder="sav@eloflex.fr">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--text2);margin-top:5px;cursor:pointer"><input type="checkbox" id="ps-defaut"> ${TR('Utiliser cette adresse par défaut pour les prochains rappels')}</label></div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Note')}</label><textarea class="form-input" id="ps-note" rows="2">${esc(v.note||'')}</textarea></div>
      </div>
      ${sw&&sw.rappel_envoye_at?`<div style="font-size:12.5px;color:#15803d;margin-top:6px"><i class="ti ti-bell-check"></i> ${TR('Rappel envoyé le')} ${fd(String(sw.rappel_envoye_at).slice(0,10))} ${TR('à')} ${esc(sw.email||'')} — ${TR('changer la date de rappel ou l’adresse le renverra.')}</div>`:''}
    </div>
    <div class="modal-footer">${sw?`<button class="btn danger" style="margin-right:auto" onclick="pretSouhaitSupprimer(${sw.id})"><i class="ti ti-trash"></i>${TR('Supprimer')}</button>`:''}
      <button class="btn" onclick="closeModal()">${TR('Annuler')}</button>
      <button class="btn primary" onclick="pretSouhaitEnregistrer(${sw?sw.id:'null'})"><i class="ti ti-check"></i>${TR('Enregistrer')}</button></div>`);
  const m=document.querySelector('#modal-area .modal'); if(m) m.style.maxWidth='620px';
}
function pretSouhaitAutoRappel(){
  if(window._psRappelManuel) return;
  const d=document.getElementById('ps-date').value; if(!d) return;
  const today=new Date().toISOString().slice(0,10);
  const r=new Date(d+'T12:00:00'); r.setDate(r.getDate()-7);
  let iso=r.toISOString().slice(0,10); if(iso<today) iso = today<=d ? today : d;
  document.getElementById('ps-rappel').value=iso;
}
async function pretSouhaitEnregistrer(id){
  const g=k=>(document.getElementById(k)||{}).value||'';
  const b={ modele:g('ps-modele').trim(), date_souhaitee:g('ps-date'), date_rappel:g('ps-rappel')||g('ps-date'), pour_qui:g('ps-pour').trim(), note:g('ps-note').trim(), email:g('ps-email').trim(), email_par_defaut:document.getElementById('ps-defaut').checked };
  if(!b.modele||!b.date_souhaitee||!b.email){ alert(TR('Modèle, date souhaitée et adresse e-mail sont obligatoires.')); return; }
  try{ if(id) await API.pretSouhaitMaj(id,b); else await API.pretSouhaitCreer(b);
    closeModal(); toast(TR('Prêt souhaité enregistré — rappel le ')+fd(b.date_rappel)+' → '+b.email,'ti-bell'); render();
  }catch(e){ alert(e.message); }
}
async function pretSouhaitSupprimer(id){
  if(!confirm(TR('Supprimer cette date de prêt souhaitée (et son rappel) ?'))) return;
  try{ await API.pretSouhaitSuppr(id); closeModal(); toast(TR('Supprimé'),'ti-trash'); render(); }catch(e){ alert(e.message); }
}
Object.assign(window,{ pretSouhaitModal, pretSouhaitAutoRappel, pretSouhaitEnregistrer, pretSouhaitSupprimer });

// ── PARAMÈTRES ────────────────────────────────────────────────────

async function renderParametres(ttl,c,a){
  ttl.textContent=t('param_title');
  a.innerHTML=`<button class="btn primary" onclick="saveParametres()"><i class="ti ti-check"></i>${t('btn_enregistrer')}</button>`;
  setTimeout(()=>{ fetch('/api/carte/tiles-key').then(r=>r.json()).then(d=>{ const el=document.getElementById('p-carte-fond-info'); if(el) el.textContent = d.maptiler_configure ? TR('Clé MapTiler configurée sur le serveur.') : TR('Aucune clé MapTiler sur le serveur : la carte utilise Esri quel que soit ce choix.'); }).catch(()=>{}); }, 300);
  const p=await API.parametres();
  CACHE.params=p;
  setTimeout(chargerResumeSauvegarde, 50);
  c.innerHTML=`
    <div class="param-section">
      <h3><i class="ti ti-database-export"></i>${TR('Sauvegarde de la base')}</h3>
      <div style="font-size:13px;color:var(--text2);margin-bottom:12px">
        L'ensemble des données (commandes, clients, interventions, notes, points de carte…) dans un fichier unique.
        Une sauvegarde compressée part automatiquement vers info@eloflex.fr chaque lundi.
        Les mots de passe n'y figurent pas.
      </div>
      <div id="sauvegarde-resume" style="font-size:13px;color:var(--text3);margin-bottom:12px">${TR("Chargement…")}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="btn primary" href="/api/sauvegarde/export" download><i class="ti ti-download"></i>${TR('Télécharger la sauvegarde')}</a>
        <button class="btn" onclick="envoyerSauvegardeMaintenant(this)"><i class="ti ti-mail-forward"></i>${TR('Envoyer par courriel')}</button>
      </div>
      <div style="margin-top:16px;padding-top:14px;border-top:0.5px solid var(--border)">
        <div style="font-size:14px;font-weight:600;margin-bottom:4px"><i class="ti ti-database-import"></i> ${TR('Restaurer une sauvegarde')}</div>
        <div style="font-size:13px;color:var(--danger);margin-bottom:8px">${TR('⚠ Remplace TOUTES les données actuelles par celles du fichier. À utiliser sur une base vide ou pour restaurer après incident. Accepte les fichiers .json et .json.gz.')}</div>
        <input type="file" id="restore-file" accept=".json,.gz,application/json,application/gzip" style="font-size:13px">
        <button class="btn danger" onclick="restaurerSauvegarde(this)" style="margin-left:8px"><i class="ti ti-upload"></i>${TR('Restaurer')}</button>
        <div id="restore-result" style="font-size:13px;margin-top:8px"></div>
      </div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-bell"></i>${t('param_alertes')}</h3>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">${t('param_relance')}</label>
          <input class="form-input" id="p-relance" type="number" min="1" value="${p.relance_jours||7}"></div>
        <div class="form-group"><label class="form-label">${t('param_stock_seuil')}</label>
          <input class="form-input" id="p-stock-alerte" type="number" min="0" value="${p.stock_alerte_defaut||2}"></div>
      </div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-mail"></i>${t('param_email_title')}</h3>
      <div style="font-size:13px;color:var(--text2);margin-bottom:10px">${t('param_email_hint')}</div>
      <div class="form-group"><label class="form-label">${t('param_email_active')}</label>
        <select class="form-input" id="p-email-notif">
          <option value="0" ${p.email_notifications!=='1'?'selected':''}>${t('param_email_off')}</option>
          <option value="1" ${p.email_notifications==='1'?'selected':''}>${t('param_email_on')}</option>
        </select>
      </div>
      <div class="form-group"><label class="form-label">${TR('Relances e-mail des démos à rapatrier')}</label>
        <select class="form-input" id="p-relance-demos">
          <option value="1" ${p.email_relance_demos!=='0'?'selected':''}>${TR('Activées')}</option>
          <option value="0" ${p.email_relance_demos==='0'?'selected':''}>${TR('Désactivées (alertes dans l\'appli uniquement)')}</option>
        </select>
      </div>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">${t('param_smtp_server')}</label><input class="form-input" id="p-smtp-host" placeholder="smtp.gmail.com" value="${esc(p.email_smtp_host||'')}"></div>
        <div class="form-group"><label class="form-label">${t('param_smtp_port')}</label><input class="form-input" id="p-smtp-port" type="number" value="${p.email_smtp_port||587}"></div>
        <div class="form-group"><label class="form-label">${t('param_smtp_user')}</label><input class="form-input" id="p-smtp-user" placeholder="sav@eloflex.fr" value="${esc(p.email_smtp_user||'')}"></div>
        <div class="form-group"><label class="form-label">${t('param_smtp_pass')}</label><input class="form-input" id="p-smtp-pass" type="password" placeholder="••••••••" value="${esc(p.email_smtp_pass||'')}"></div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${t('param_email_from')}</label><input class="form-input" id="p-email-from" placeholder="SAV Eloflex <sav@eloflex.fr>" value="${esc(p.email_from||'')}"></div>
        <div class="form-group"><label class="form-label">${TR('CC — Emails SAV (confirmations, expéditions)')}</label><input class="form-input" id="p-email-cc-sav" placeholder="sav@eloflex.fr" value="${esc(p.email_cc_sav||'sav@eloflex.fr')}"></div>
        <div class="form-group"><label class="form-label">${TR("CC — Emails relances devis & BDC")}</label><input class="form-input" id="p-email-cc-relance" placeholder="info@eloflex.fr" value="${esc(p.email_cc_relance||'info@eloflex.fr')}"></div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Contrôle des fiches distributeurs (nouvelle fiche, absente de la carte, adresse en anomalie)')}</label><input class="form-input" id="p-email-controle" placeholder="${TR('vide = pas d\'e-mail')}" value="${esc(p.email_controle_fiches===undefined?'sav@eloflex.fr':(p.email_controle_fiches||''))}"></div>
      </div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-schema"></i> ${TR('Éclatés')}</h3>
      <div class="form-group"><label class="form-label">${TR('Ordre d’affichage des modèles (séparés par des virgules ; les modèles non cités suivent)')}</label>
        <input class="form-input" id="p-ecl-ordre" value="${esc(p.eclates_ordre!=null?p.eclates_ordre:'L2, R, H2, L, F, D2, P, X, K, H, F Pre 2022, D2 Pre 2022, P Pre 2022, S1, C')}"></div>
      <div class="form-group"><label class="form-label">${TR('Prix distributeur HT visibles dans l’espace distributeur')}</label>
        <select class="form-input" id="p-esp-prix"><option value="0" ${p.espace_prix_visibles!=='1'?'selected':''}>${TR('Non — masqués (pièces « sur devis »)')}</option><option value="1" ${p.espace_prix_visibles==='1'?'selected':''}>${TR('Oui — affichés aux distributeurs')}</option></select></div>
      <div class="form-group"><label class="form-label">${TR('Adresse déjà enregistrée dans une fiche distributeur : envoi du lien de connexion')}</label>
        <select class="form-input" id="p-esp-auto"><option value="1" ${p.espace_lien_auto!=='0'?'selected':''}>${TR('Automatique (sav@ est prévenu par e-mail)')}</option><option value="0" ${p.espace_lien_auto==='0'?'selected':''}>${TR('Après validation par l’équipe (comme une adresse inconnue)')}</option></select></div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-clipboard-check"></i> ${TR('Retours démo')}</h3>
      <div style="font-size:13px;color:var(--text2);margin-bottom:10px">${TR('Tarifs HT appliqués aux comptes rendus de retour des fauteuils de démonstration, et destinataires cochés par défaut lors de l’envoi.')}</div>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">${TR('Forfait retour (€ HT)')}</label><input class="form-input" type="number" min="0" step="0.01" id="p-rd-retour" value="${esc(p.retour_demo_forfait_retour!=null?p.retour_demo_forfait_retour:'50')}"></div>
        <div class="form-group"><label class="form-label">${TR('Forfait carton / mousses (€ HT)')}</label><input class="form-input" type="number" min="0" step="0.01" id="p-rd-carton" value="${esc(p.retour_demo_forfait_carton!=null?p.retour_demo_forfait_carton:'90')}"></div>
        <div class="form-group"><label class="form-label">${TR('Nettoyage de base (€ HT)')}</label><input class="form-input" type="number" min="0" step="0.01" id="p-rd-nett-base" value="${esc(p.retour_demo_nettoyage_base!=null?p.retour_demo_nettoyage_base:'0')}"></div>
        <div class="form-group"><label class="form-label">${TR('Nettoyage complet (€ HT)')}</label><input class="form-input" type="number" min="0" step="0.01" id="p-rd-nett-complet" value="${esc(p.retour_demo_nettoyage_complet!=null?p.retour_demo_nettoyage_complet:'0')}"></div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Destinataires par défaut du compte rendu (+ e-mail du distributeur)')}</label><input class="form-input" id="p-rd-emails" value="${esc(p.retour_demo_emails!=null?p.retour_demo_emails:'frederic@eloflex.fr, info@eloflex.fr, sav@eloflex.fr')}"></div>
      </div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-mail"></i> ${TR('Email relances devis (compte séparé)')}</h3>
      <div style="font-size:13px;color:var(--text2);margin-bottom:10px">${TR('Utilisé pour les relances devis et BDC commercial. Laissez vide pour utiliser le même compte que SAV.')}</div>
      <div class="grid-2">
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Expéditeur relances')}</label><input class="form-input" id="p-email-from-relance" placeholder="info@eloflex.fr" value="${esc(p.email_from_relance||p.email_from||'')}"></div>
        <div class="form-group"><label class="form-label">Utilisateur SMTP relances</label><input class="form-input" id="p-smtp-user-relance" placeholder="${TR("Même que SAV si vide")}" value="${esc(p.email_smtp_user_relance||'')}"></div>
        <div class="form-group"><label class="form-label">Mot de passe SMTP relances</label><input class="form-input" type="password" autocomplete="new-password" id="p-smtp-pass-relance" placeholder="${TR("Même que SAV si vide")}" value="${esc(p.email_smtp_pass_relance||'')}"></div>
      </div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-building"></i>${t('param_societe')}</h3>
      <div class="form-group"><label class="form-label">${t('param_nom_societe')}</label>
        <input class="form-input" id="p-societe" value="${esc(p.nom_societe||'Eloflex France')}"></div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-globe"></i>${t('param_portail')}</h3>
      <div class="form-group"><label class="form-label">${t('param_portail')}</label>
        <select class="form-input" id="p-portail"><option value="1" ${p.portail_actif==='1'?'selected':''}>${t('param_portail_on')}</option><option value="0" ${p.portail_actif!=='1'?'selected':''}>${t('param_portail_off')}</option></select>
      </div>
      <div style="font-size:13px;color:var(--text2)">${t('param_portail_hint')}</div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-moon"></i>${t('param_apparence')}</h3>
      <div class="form-group"><label class="form-label">${t('param_dark')}</label>
        <select class="form-input" id="p-dark" onchange="if(this.value==='1')document.body.classList.add('dark');else document.body.classList.remove('dark')">
          <option value="0" ${p.mode_sombre!=='1'?'selected':''}>${t('param_dark_clair')}</option>
          <option value="1" ${p.mode_sombre==='1'?'selected':''}>${t('param_dark_sombre')}</option>
        </select>
      </div>
      <div class="form-group"><label class="form-label">${TR('Fond de la carte des distributeurs')}</label>
        <select class="form-input" id="p-carte-fond">
          <option value="maptiler" ${p.carte_fond!=='esri'?'selected':''}>${TR('MapTiler (bascule automatique sur Esri si le quota est atteint)')}</option>
          <option value="esri" ${p.carte_fond==='esri'?'selected':''}>${TR('Esri (gratuit, sans quota)')}</option>
        </select>
        <div id="p-carte-fond-info" style="font-size:12px;color:var(--text3);margin-top:3px"></div>
      </div>
      <div class="form-group"><label class="form-label">${t('param_langue')}</label>
        <div style="display:flex;gap:8px;margin-top:4px">
          <button class="btn ${LANG==='fr'?'primary':''}" id="btn-lang-fr" onclick="switchLang('fr')" style="min-width:90px">${TR('🇫🇷 Français')}</button>
          <button class="btn ${LANG==='en'?'primary':''}" id="btn-lang-en" onclick="switchLang('en')" style="min-width:90px">🇬🇧 English</button>
        </div>
      </div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-file-import"></i>${t('param_import_title')}</h3>
      <div style="font-size:13px;color:var(--text2);margin-bottom:8px">${t('param_import_hint')}</div>
      <label class="btn" style="cursor:pointer;display:inline-flex;align-items:center;gap:6px">
        <i class="ti ti-file-import"></i>${t('param_import_choose')}
        <input type="file" accept=".xlsx,.xls" style="display:none" onchange="importerExcel(this.files[0])">
      </label>
      <div id="qs-import-progress" style="display:none;margin-top:10px"></div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-refresh"></i>${t('param_vf')}</h3>
      <div class="form-group"><label class="form-label">${t('param_vf_status')}</label>
        <div id="vf-status-detail" style="font-size:13px;color:var(--text2)">${t('param_vf_checking')}</div>
      </div>
      <button class="btn" onclick="syncVosFactures()"><i class="ti ti-refresh"></i>${t('param_vf_sync')}</button>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-link"></i> Rattrapage VosFactures</h3>
      <p style="font-size:13px;color:var(--text2);margin-bottom:10px">
        Parcourt toutes les commandes ayant un n° de BDC ou de facture, retrouve le document VosFactures correspondant
        (y compris les anciens, ex. 2021), puis enregistre le <b>lien</b>, le <b>${TR("statut de paiement")}</b> et les
        <b>infos manquantes</b> (série, modèle, date). Écritures sûres : rien n'est écrasé, seuls les champs vides sont
        complétés. À lancer par exemple après un gros import. Garde l'onglet ouvert pendant le traitement (quelques minutes).
      </p>
      <button class="btn primary" id="btn-rattrapage-vf" onclick="lancerRattrapageVF()"><i class="ti ti-link"></i> Lancer le rattrapage</button>
      <div id="rattrapage-vf-result" style="margin-top:10px"></div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-wheelchair"></i> ${TR('Fiches fauteuils manquantes')}</h3>
      <p style="font-size:13px;color:var(--text2);margin-bottom:10px">
        ${TR("Crée une fiche fauteuil pour chaque n° de série présent dans une commande mais sans fiche (souvent les démos). La fiche est rattachée au distributeur de la vente facturée la plus récente pour ce n° de série, sinon de la commande la plus récente. Rien n'est modifié sur les fiches existantes. Commence par l'aperçu.")}
      </p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" id="btn-fdc-apercu" onclick="fauteuilsDepuisCommandes(true)"><i class="ti ti-eye"></i> ${TR('Aperçu')}</button>
        <button class="btn primary" id="btn-fdc-go" onclick="fauteuilsDepuisCommandes(false)" style="display:none"><i class="ti ti-plus"></i> ${TR('Créer les fiches')}</button>
      </div>
      <div id="fdc-result" style="margin-top:10px"></div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-brand-stripe"></i> Pennylane <span id="pl-status-badge" style="font-size:12px;margin-left:8px"></span></h3>
      <p style="font-size:13px;color:var(--text2);margin-bottom:10px">
        Intégration Pennylane V2 — parallèle à VosFactures.<br>
        Configure la variable d'environnement <code>PENNYLANE_API_KEY</code> dans Render (Environment) avec ton token API Pennylane.
      </p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" onclick="syncPennylane(false)"><i class="ti ti-refresh"></i> Sync Pennylane (90j)</button>
        <button class="btn" onclick="syncPennylane(true)"><i class="ti ti-history"></i> ${TR("Sync historique complet")}</button>
      </div>
      <div id="pl-sync-result" style="margin-top:8px"></div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-id-badge-2"></i> ${TR('Clients Pennylane sans SIREN')}</h3>
      <p style="font-size:13px;color:var(--text2);margin-bottom:10px">
        ${TR("Récupère les clients Pennylane dépourvus de numéro SIREN, recherche automatiquement le SIREN dans l'annuaire officiel des entreprises (par nom + code postal) et calcule le n° de TVA intracommunautaire. Aucune écriture dans Pennylane : le résultat est exporté en Excel (nom, adresse, téléphone, mail, SIREN, TVA, lien Pennylane, lien annuaire).")}
        ${TR("Garde l'onglet ouvert pendant le traitement.")}
      </p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn primary" id="btn-scan-siren" onclick="lancerScanSiren()"><i class="ti ti-search"></i> ${TR('Analyser les clients sans SIREN')}</button>
        <button class="btn" id="btn-export-siren" onclick="telechargerExcelSiren()" style="display:none"><i class="ti ti-file-spreadsheet"></i> ${TR("Télécharger l'Excel")}</button>
        <button class="btn" onclick="telechargerClientsPennylane()"><i class="ti ti-download"></i> ${TR('Exporter tous les clients Pennylane (état actuel)')}</button>
        <button class="btn" onclick="telechargerDistributeursApp()"><i class="ti ti-map-pin"></i> ${TR("Exporter les distributeurs de l'appli (statut carte)")}</button>
      </div>
      <div id="scan-siren-result" style="margin-top:10px"></div>
      <div style="margin-top:16px;padding-top:14px;border-top:0.5px solid var(--border-s)">
        <div style="font-weight:600;font-size:14px;margin-bottom:6px"><i class="ti ti-mail"></i> ${TR('Demandes de SIREN par e-mail')}</div>
        <p style="font-size:13px;color:var(--text2);margin-bottom:10px">
          ${TR("Pour les entreprises de Pennylane (particuliers exclus) : un e-mail de confirmation quand le SIREN est présent, un e-mail de relance quand il manque. Rien n'est envoyé sans ta validation ; chaque envoi est historisé.")}
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" onclick="chargerDemandesSiren()"><i class="ti ti-list-check"></i> ${TR('Préparer la liste')}</button>
          <button class="btn" onclick="modalModelesSiren()"><i class="ti ti-template"></i> ${TR("Modèles d'e-mail")}</button>
        </div>
        <div id="siren-demandes-zone" style="margin-top:10px"></div>
      </div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-copy"></i> Doublons de commandes</h3>
      <p style="font-size:13px;color:var(--text2);margin-bottom:10px">${TR('Commandes ayant le même numéro de BDC ou devis pour le même distributeur.')}</p>
      <button class="btn danger" onclick="supprimerTousDoublons()" id="btn-suppr-doublons"><i class="ti ti-trash"></i> ${TR('Supprimer tous les doublons')}</button>
      <div id="param-doublons-list" style="margin-top:10px"><div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${TR("Chargement…")}</div></div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-clock-exclamation"></i> ${TR('Commandes bloquées')}</h3>
      <p style="font-size:13px;color:var(--text2);margin-bottom:10px">${TR("Commandes \"En préparation\" sans numéro de suivi valide depuis plus de :")}</p>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px">
        <select class="form-input" id="blocage-seuil" style="width:auto" onchange="chargerAlertesBlocage()">
          <option value="3">3 jours</option>
          <option value="7" selected>7 jours</option>
          <option value="14">14 jours</option>
          <option value="30">30 jours</option>
        </select>
        <button class="btn sm" onclick="chargerAlertesBlocage()"><i class="ti ti-refresh"></i> Actualiser</button>
      </div>
      <div id="alertes-blocage-list"><div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${TR("Chargement…")}</div></div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-receipt-2"></i> ${TR("Migration facturation historique")}</h3>
      <p style="font-size:13px;color:var(--text2);margin-bottom:10px">
        Passe toutes les commandes antérieures à juin 2026 (hors Annulé et déjà Facturé) au statut <b>${TR('Facturé')}</b>.<br>
        <span style="color:var(--danger);font-size:12px">${TR("⚠ Action irréversible — à n'exécuter qu'une seule fois.")}</span>
      </p>
      <button class="btn" onclick="lancerMigrationFacture()" id="btn-migration-facture"><i class="ti ti-check"></i> ${TR("Passer l'historique en Facturé")}</button>
      <div id="migration-facture-result" style="margin-top:8px"></div>
    </div>
    <div class="param-section">
      <h3><i class="ti ti-database-export"></i> Nettoyage N° suivi</h3>
      <p style="font-size:13px;color:var(--text2);margin-bottom:10px">${TR("Migre les valeurs texte (\"RETOUR BRICE\", \"SUÈDE\", \"ATTENTE VALIDATION\"…) stockées dans le champ N° suivi vers les champs appropriés : retours → N° retour, autres → Informations.")}</p>
      <button class="btn" onclick="lancerMigrationSuivi()"><i class="ti ti-arrow-merge"></i> Lancer la migration</button>
      <div id="migration-suivi-result" style="margin-top:8px"></div>
    </div>
      <p style="font-size:13px;color:var(--text2);margin-bottom:12px">
        Importe toutes les commandes de ton fichier Excel (onglets 2019, 2020… 2026) sans avoir besoin du terminal.
        L'import est idempotent : relancer ne crée pas de doublons.
      </p>
      <label class="btn" style="cursor:pointer;display:inline-flex">
        <i class="ti ti-upload"></i> Choisir le fichier Excel comptabilité…
        <input type="file" accept=".xlsx,.xls" style="display:none" onchange="importerHistoriqueCommandes(this.files[0])">
      </label>
      <div id="import-commandes-result" style="margin-top:10px"></div>
    </div>`;
  API.vfStatus().then(s=>{const el=$('vf-status-detail');if(el)el.innerHTML=s.configured?`<span style="color:var(--success)">✓ Compte configuré : ${esc(s.account||'')}${s.last_sync?' — Dernière sync : '+s.last_sync.created_at?.slice(0,16).replace('T',' '):''}</span>`:`<span style="color:var(--danger)">${TR('⚠ Non configuré — renseigner VOSFACTURES_API_TOKEN et VOSFACTURES_ACCOUNT dans .env')}</span>`;}).catch(()=>{});

  // Section utilisateurs — toujours affichée dans Paramètres (la route /parametres est déjà adminOnly)
  const usersSection = document.createElement('div');
  usersSection.className = 'param-section';
  usersSection.id = 'section-utilisateurs';
  usersSection.innerHTML = `
    <h3><i class="ti ti-users-group"></i> ${TR('Utilisateurs & accès')}</h3>
    <div id="users-list-wrap" style="margin-bottom:14px"><div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${TR("Chargement…")}</div></div>
    <button class="btn primary" onclick="modalNouvelUtilisateur()"><i class="ti ti-user-plus"></i> ${TR('Ajouter un utilisateur')}</button>`;
  c.appendChild(usersSection);
  chargerListeUtilisateurs();
  chargerAlertesBlocage();
  chargerDoublonsParametres();
  loadPennylaneStatus();
}

async function debloquerUtilisateur(id){
  try{ await API.post(`/admin/securite/debloquer/${id}`, {}); toast(TR('Suspension levée'),'ti-check','var(--success)'); chargerListeUtilisateurs(); }
  catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}
window.debloquerUtilisateur = debloquerUtilisateur;
async function chargerListeUtilisateurs(){
  const wrap = $('users-list-wrap'); if(!wrap) return;
  wrap.innerHTML = `<div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${TR("Chargement…")}</div>`;
  try{
    const users = await API.users();
    let susp = []; try{ susp = (await API.get('/admin/securite')).suspendus || []; }catch(_){}
    if(!users.length){ wrap.innerHTML=`<div style="font-size:13px;color:var(--text2)">${TR('Aucun utilisateur.')}</div>`; return; }
    wrap.innerHTML=`<div class="table-wrap"><table class="t">
      <thead><tr><th>Nom</th><th>E-mail</th><th>Pays</th><th>Type</th><th>${TR('Statut')}</th><th>${TR('Dernière connexion')}</th><th></th></tr></thead>
      <tbody>${users.map(u=>`<tr>
        <td style="font-weight:600">${esc(u.nom)}</td>
        <td style="font-size:13px">${esc(u.email)}</td>
        <td><span style="font-size:13px">${u.pays||'<span style="color:var(--text3)">🌍 Tous</span>'}</span></td>
        <td><span class="badge ${u.role==='admin'?'urgent':'attente'}">${u.role==='admin'?'Administrateur':'Utilisateur'}</span></td>
        <td><span class="badge ${u.actif?'g':'hg'}">${u.actif?'Actif':'Désactivé'}</span>${(()=>{ const b = susp.find(x => x.user_id === u.id); return b ? `<div style="margin-top:4px"><span class="badge urgent" title="${esc(b.raison)}">${TR('Suspendu jusqu’à')} ${new Date(b.jusqua).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}</span> <button class="btn sm" onclick="debloquerUtilisateur(${u.id})">${TR('Lever')}</button><div style="font-size:11.5px;color:var(--text3)">${esc(b.raison)}</div></div>` : ''; })()}</td>
        <td style="font-size:12px;color:var(--text2)">${u.last_login?fd(u.last_login.slice(0,10)):'—'}</td>
        <td style="display:flex;gap:6px;justify-content:flex-end">
          <button class="btn sm" onclick="modalEditerUtilisateur(${u.id})" title="${TR("Modifier")}"><i class="ti ti-edit"></i></button>
          <button class="btn sm" onclick="modalResetPassword(${u.id},'${esc(u.nom)}')" title="Changer le mot de passe"><i class="ti ti-key"></i></button>
          ${u.id!==CURRENT_USER.id?`<button class="btn sm danger" onclick="supprimerUtilisateur(${u.id},'${esc(u.nom)}')" title="${TR("Supprimer")}"><i class="ti ti-trash"></i></button>`:''}
        </td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  }catch(e){ wrap.innerHTML=`<div style="font-size:13px;color:var(--danger)">${esc(e.message)}</div>`; }
}

// Droit EFFECTIF d'un module : valeur explicite, sinon héritage (fallback), sinon masquée.
// Permet d'afficher dans la grille l'accès réel d'un utilisateur pour un module ajouté
// après la création de son compte (évite de le masquer par erreur en enregistrant).
function _effPerm(perms, key){
  let p = perms ? perms[key] : undefined;
  if((p===undefined || p===null || p==='') && PERM_FALLBACK[key]) p = perms ? perms[PERM_FALLBACK[key]] : undefined;
  if(p==='none') return 'hidden';
  return p || 'hidden';
}
function _permGrid(perms={}){
  return `<div style="margin-top:4px;border:0.5px solid var(--border-s);border-radius:var(--radius);overflow:hidden">
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <thead><tr style="background:var(--bg)">
        <th style="padding:6px 10px;text-align:left;font-weight:600;color:var(--text2)">Module</th>
        <th style="padding:6px 10px;text-align:center;font-weight:600;color:var(--success);width:100px">${TR('Accès complet')}</th>
        <th style="padding:6px 10px;text-align:center;font-weight:600;color:var(--warning);width:100px">Lecture seule</th>
        <th style="padding:6px 10px;text-align:center;font-weight:600;color:var(--text3);width:90px">${TR('Masquée')}</th>
      </tr></thead>
      <tbody>${MODULES.map((m,i)=>{const ep=_effPerm(perms,m.key);return `<tr style="${i%2===0?'background:var(--surface)':'background:var(--bg)'}">
        <td style="padding:7px 10px">${m.label}</td>
        <td style="text-align:center"><input type="radio" name="perm-${m.key}" value="write"  ${ep==='write'?'checked':''}></td>
        <td style="text-align:center"><input type="radio" name="perm-${m.key}" value="read"   ${ep==='read'?'checked':''}></td>
        <td style="text-align:center"><input type="radio" name="perm-${m.key}" value="hidden" ${ep==='hidden'?'checked':''}></td>
      </tr>`;}).join('')}</tbody>
    </table>
  </div>`;
}

function _collectPerms(){
  const p={};
  MODULES.forEach(m=>{
    const checked=document.querySelector(`input[name="perm-${m.key}"]:checked`);
    p[m.key]=checked?checked.value:'hidden';
  });
  return p;
}

function _onAdminToggle(){
  const isA = document.getElementById('nu-admin')?.checked || document.getElementById('eu-admin')?.checked;
  const grid = document.getElementById('perm-grid');
  if(grid) grid.style.display = isA ? 'none' : '';
}

function modalNouvelUtilisateur(){
  showModal(`
    <div class="modal-header"><i class="ti ti-user-plus" style="color:var(--accent)"></i><h2>Nouvel utilisateur</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="max-height:70vh;overflow-y:auto">
      <div class="grid-2">
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Prénom et nom *')}</label><input class="form-input" id="nu-nom" placeholder="${TR("Frédéric Dijd")}"></div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">Adresse e-mail *</label><input class="form-input" id="nu-email" type="email" placeholder="frederic@eloflex.fr"></div>
        <div class="form-group"><label class="form-label">Mot de passe * <span style="font-size:11px;color:var(--text2)">(8 car. min.)</span></label><input class="form-input" id="nu-mdp" type="password" placeholder="••••••••"></div>
        <div class="form-group"><label class="form-label">Langue de l'interface</label>
          <select class="form-input" id="nu-langue">
            <option value="fr">${TR('🇫🇷 Français')}</option>
            <option value="en">🇬🇧 English</option>
          </select>
        </div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Pays / Périmètre commandes')}</label>
          <select class="form-input" id="nu-pays">
            <option value="">🌍 Tous pays (admin global)</option>
            <option value="France">🇫🇷 France</option>
            <option value="Sweden">${TR('🇸🇪 Suède')}</option>
            <option value="UK">🇬🇧 United Kingdom</option>
            <option value="Germany">🇩🇪 Deutschland</option>
            <option value="Spain">🇪🇸 España</option>
            <option value="Italy">🇮🇹 Italia</option>
            <option value="Belgium">🇧🇪 Belgique</option>
            <option value="Switzerland">🇨🇭 Suisse</option>
            <option value="Netherlands">🇳🇱 Nederland</option>
          </select>
          <div style="font-size:12px;color:var(--text2);margin-top:4px">${TR('Laisse vide pour un accès admin à tous les pays.')}</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:10px;margin:12px 0;padding:10px 12px;background:var(--danger-bg);border-radius:var(--radius)">
        <input type="checkbox" id="nu-admin" onchange="_onAdminToggle()" style="width:16px;height:16px;cursor:pointer">
        <label for="nu-admin" style="font-size:14px;font-weight:600;color:var(--danger);cursor:pointer">${TR('Administrateur — accès complet à tout (y compris Paramètres et exports)')}</label>
      </div>
      <div id="perm-grid">
        <div style="font-size:13px;font-weight:600;color:var(--text2);margin-bottom:6px">${TR("Permissions par module (cocher une case par ligne, ou aucune pour bloquer l'accès) :")}</div>
        ${_permGrid()}
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" onclick="closeModal()">${TR('Annuler')}</button>
      <button class="btn primary" onclick="creerUtilisateur()"><i class="ti ti-check"></i> ${TR('Créer')}</button>
    </div>`);
}

async function creerUtilisateur(){
  const nom=gv('nu-nom'), email=gv('nu-email'), mot_de_passe=gv('nu-mdp'), langue=gv('nu-langue')||'fr', pays=gv('nu-pays')||null;
  const admin=!!document.getElementById('nu-admin')?.checked;
  const permissions=admin?{}:_collectPerms();
  if(!nom||!email||!mot_de_passe){ toast(TR('Nom, email et mot de passe sont requis.'),'ti-alert-circle','var(--danger)'); return; }
  try{
    await API.createUser({nom, email, mot_de_passe, admin, permissions, langue, pays});
    closeModal(); toast(`Compte créé pour ${nom}`); chargerListeUtilisateurs();
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function modalEditerUtilisateur(id){
  let user;
  try{ const list=await API.users(); user=list.find(u=>u.id===id); } catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); return; }
  if(!user) return;
  const perms = user.permissions||{};
  showModal(`
    <div class="modal-header"><i class="ti ti-edit" style="color:var(--accent)"></i><h2>${TR("Modifier l'utilisateur")}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="max-height:70vh;overflow-y:auto">
      <div class="grid-2">
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Prénom et nom')}</label><input class="form-input" id="eu-nom" value="${esc(user.nom)}"></div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">E-mail</label><input class="form-input" id="eu-email" type="email" value="${esc(user.email)}"></div>
        <div class="form-group"><label class="form-label">Langue de l'interface</label>
          <select class="form-input" id="eu-langue">
            <option value="fr" ${(user.langue||'fr')==='fr'?'selected':''}>${TR('🇫🇷 Français')}</option>
            <option value="en" ${user.langue==='en'?'selected':''}>🇬🇧 English</option>
          </select>
        </div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Pays / Périmètre commandes')}</label>
          <select class="form-input" id="eu-pays">
            <option value="" ${!user.pays?'selected':''}>🌍 Tous pays (admin global)</option>
            <option value="France" ${user.pays==='France'?'selected':''}>🇫🇷 France</option>
            <option value="Sweden" ${user.pays==='Sweden'?'selected':''}>${TR('🇸🇪 Suède')}</option>
            <option value="UK" ${user.pays==='UK'?'selected':''}>🇬🇧 United Kingdom</option>
            <option value="Germany" ${user.pays==='Germany'?'selected':''}>🇩🇪 Deutschland</option>
            <option value="Spain" ${user.pays==='Spain'?'selected':''}>🇪🇸 España</option>
            <option value="Italy" ${user.pays==='Italy'?'selected':''}>🇮🇹 Italia</option>
            <option value="Belgium" ${user.pays==='Belgium'?'selected':''}>🇧🇪 Belgique</option>
            <option value="Switzerland" ${user.pays==='Switzerland'?'selected':''}>🇨🇭 Suisse</option>
            <option value="Netherlands" ${user.pays==='Netherlands'?'selected':''}>🇳🇱 Nederland</option>
          </select>
        </div>
        <div class="form-group"><label class="form-label">${TR('Statut')}</label>
          <select class="form-input" id="eu-actif">
            <option value="1" ${user.actif?'selected':''}>Actif</option>
            <option value="0" ${!user.actif?'selected':''}>${TR('Désactivé')}</option>
          </select>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:10px;margin:12px 0;padding:10px 12px;background:var(--danger-bg);border-radius:var(--radius)">
        <input type="checkbox" id="eu-admin" onchange="_onAdminToggle()" ${user.role==='admin'?'checked':''} style="width:16px;height:16px;cursor:pointer">
        <label for="eu-admin" style="font-size:14px;font-weight:600;color:var(--danger);cursor:pointer">${TR('Administrateur — accès complet à tout')}</label>
      </div>
      <div id="perm-grid" ${user.role==='admin'?'style="display:none"':''}>
        <div style="font-size:13px;font-weight:600;color:var(--text2);margin-bottom:6px">Permissions par module :</div>
        ${_permGrid(perms)}
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" onclick="closeModal()">${TR('Annuler')}</button>
      <button class="btn primary" onclick="enregistrerUtilisateur(${id})"><i class="ti ti-check"></i> ${TR('Enregistrer')}</button>
    </div>`);
}

async function enregistrerUtilisateur(id){
  const admin=!!document.getElementById('eu-admin')?.checked;
  const permissions=admin?{}:_collectPerms();
  const langue=gv('eu-langue')||'fr';
  const pays=gv('eu-pays')||null;
  try{
    await API.updateUser(id, { nom:gv('eu-nom'), email:gv('eu-email'), admin, permissions, langue, actif: gv('eu-actif')==='1', pays });
    closeModal(); toast(TR('Utilisateur mis à jour')); chargerListeUtilisateurs();
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

function modalResetPassword(id, nom){
  showModal(`
    <div class="modal-header"><i class="ti ti-key" style="color:var(--accent)"></i><h2>${TR('Nouveau mot de passe')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div style="margin-bottom:12px;font-size:14px">${TR('Définir un nouveau mot de passe pour')} <b>${esc(nom)}</b>.</div>
      <div class="form-group"><label class="form-label">${TR('Nouveau mot de passe')} <span style="font-size:11px;color:var(--text2)">(8 car. min.)</span></label>
        <input class="form-input" id="rp-mdp" type="password" placeholder="••••••••"></div>
    </div>
    <div class="modal-footer">
      <button class="btn" onclick="closeModal()">${TR('Annuler')}</button>
      <button class="btn primary" onclick="appliquerResetPassword(${id})"><i class="ti ti-check"></i> Appliquer</button>
    </div>`);
}

async function appliquerResetPassword(id){
  const mdp = gv('rp-mdp');
  if(mdp.length < 8){ toast(TR('Minimum 8 caractères.'),'ti-alert-circle','var(--danger)'); return; }
  try{
    const r = await API.resetUserPassword(id, mdp);
    closeModal(); toast(r.message||'Mot de passe mis à jour');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function supprimerUtilisateur(id, nom){
  if(!confirm(`Supprimer définitivement le compte de ${nom} ?`)) return;
  try{
    await API.deleteUser(id);
    toast(`Compte de ${nom} supprimé`);
    chargerListeUtilisateurs();
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function envoyerEmailConfirmation(id){
  if(!confirm(TR('Envoyer un email de demande de confirmation BDC au distributeur ?'))) return;
  toast('Envoi en cours…','ti-loader-2');
  try{
    const r = await API.emailConfirmation(id);
    if(r.ok){ toast(`Email de confirmation envoyé à ${r.to}`,'ti-mail'); closeModal(); render(); }
    else toast(`Non envoyé : ${r.reason}`,'ti-alert-circle','var(--warning)');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

// Ouvre le bon de livraison / bordereau dans VosFactures.
// Le champ peut contenir un ID (ou une URL warehouse_documents…), ou un simple numéro
// de document — dans ce cas on retrouve la pièce par son numéro et on ouvre le document exact.
async function ouvrirBordereauVF(num){
  const account = await vfAccount();
  num = (num == null ? '' : String(num)).trim();
  if(!account){ toast(TR('Compte VosFactures non configuré'),'ti-alert-circle','var(--warning)'); return; }
  if(!num){ return; }
  const base = 'https://' + account + '.vosfactures.fr/';
  const win = window.open('about:blank', '_blank');
  const go = (url) => { if(win && !win.closed){ win.location.href = url; } else { window.open(url, '_blank', 'noopener'); } };
  // ID direct ou URL warehouse_documents collée
  const m = num.match(/warehouse_documents\/(\d+)/);
  if(m){ go(base + 'warehouse_documents/' + m[1]); return; }
  if(/^\d{5,}$/.test(num)){ go(base + 'warehouse_documents/' + num); return; }
  // Sinon : on retrouve le document par son numéro
  try{
    const r = await API.stockLookup(num);
    if(r && r.found && r.vf_id){
      go(base + (r.source === 'invoice' ? 'invoices/' : 'warehouse_documents/') + r.vf_id);
      return;
    }
  }catch(_){}
  go(base + 'documents?q=' + encodeURIComponent(num)); // repli
}
window.ouvrirBordereauVF = ouvrirBordereauVF;

async function genererFactureVF(id){
  if(!confirm('Générer la facture dans VosFactures ?\n\nLa commande passera au statut "Facturé" et le N° de facture sera renseigné automatiquement.')) return;
  toast(TR('Génération en cours…'),'ti-loader-2');
  try{
    const r = await API.genererFacture(id);
    if(r.ok){
      toast(`Facture ${r.numero} créée dans VosFactures`,'ti-receipt-2');
      if(r.url) window.open(r.url,'_blank');
      closeModal(); render();
    } else toast(`Erreur : ${r.reason}`,'ti-alert-circle','var(--warning)');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function ouvrirDansVF(vfId, bdc){
  const account = await vfAccount();
  if(!account){ toast(TR('Compte VosFactures non configuré'),'ti-alert-circle','var(--warning)'); return; }
  // Si on a l'ID VosFactures → lien direct vers le document
  if(vfId){
    window.open(`https://${account}.vosfactures.fr/invoices/${vfId}`, '_blank', 'noopener');
    return;
  }
  if(!bdc){ toast(TR('Renseigne d\'abord le numéro'),'ti-alert-circle','var(--warning)'); return; }
  // Pas d'ID connu : on retrouve le document via l'API (même recherche que l'import) pour
  // ouvrir la pièce EXACTE. La recherche web VosFactures (?search_text=) n'applique pas le
  // filtre → on l'évite si possible. L'onglet est ouvert tout de suite (geste du clic) pour
  // ne pas être bloqué par le navigateur.
  const win = window.open('about:blank', '_blank');
  const urlRecherche = `https://${account}.vosfactures.fr/invoices?search_text=${encodeURIComponent(bdc)}`;
  const aller = (url) => { if(win && !win.closed){ win.location.href = url; } else { window.open(url, '_blank', 'noopener'); } };
  try{
    const r = await API.vfBdcLookup(bdc);
    if(r && r.found && r.vf_id){ aller(`https://${account}.vosfactures.fr/invoices/${r.vf_id}`); }
    else { aller(urlRecherche); }
  }catch(_){ aller(urlRecherche); }
}

async function creerBLVF(id){
  if(!confirm(TR('Créer le bordereau de livraison dans VosFactures ?'))) return;
  toast(TR('Création BL en cours…'),'ti-loader-2');
  try{
    const r = await API.creerBL(id);
    if(r.ok){
      toast(`BL ${r.numero} créé dans VosFactures`,'ti-clipboard-check');
      if(r.url) window.open(r.url,'_blank');
      closeModal(); render();
    } else toast(`Erreur : ${r.reason}`,'ti-alert-circle','var(--warning)');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

// ── Vue Kanban ────────────────────────────────────────────────────
let CMD_VIEW = 'liste'; // 'liste' | 'kanban'

async function renderCommandesKanban(){
  const wrap=$('cmd-table-wrap'); if(!wrap) return;
  wrap.innerHTML=`<div style="color:var(--text2);padding:20px"><i class="ti ti-loader-2"></i> ${TR("Chargement…")}</div>`;
  const reqId = ++_cmdReqId;
  const res = await API.commandes({ annee: CMD_FILTERS.annee, mois: CMD_FILTERS.mois, statut: CMD_FILTERS.statut, distributeur: CMD_FILTERS.distributeur, q: CMD_FILTERS.q, per_page: 500, ...((_PAYS_FILTRE||CURRENT_USER.pays)?{pays:_PAYS_FILTRE||CURRENT_USER.pays}:{}) });
  const list = res.rows||[];
  const COLS = ['En attente confirmation','À préparer','En préparation','Expédié','Livré','Facturé','Payé','Impayé','Problème','Annulé'];
  const grouped = {};
  COLS.forEach(s => grouped[s] = []);
  list.forEach(cm => {
    const s = cm.statut_calc || 'À préparer';
    if(grouped[s]) grouped[s].push(cm); else grouped['À préparer'].push(cm);
  });
  wrap.innerHTML=`<div style="display:flex;gap:10px;overflow-x:auto;padding-bottom:8px">
    ${COLS.map(col=>`
      <div style="min-width:220px;flex:0 0 220px">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--text2);margin-bottom:8px;display:flex;justify-content:space-between">
          <span>${tStatut(col)}</span>
          <span class="badge ${cmdStatutClass(col)}" style="font-size:11px">${grouped[col].length}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px">
          ${grouped[col].map(cm=>`
            <div onclick="modalCommande(${cm.id})" style="padding:10px 12px;background:var(--surface);border:0.5px solid var(--border-s);border-radius:var(--radius);cursor:pointer;font-size:13px">
              <div style="font-weight:700;margin-bottom:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(cm.distributeur_nom)}</div>
              <div style="color:var(--text2);display:flex;justify-content:space-between">
                <span class="mono">${esc(cm.bdc||'—')}</span>
                <span>${fd(cm.date_commande)}</span>
              </div>
              ${cm.modele?`<div style="color:var(--text3);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:3px">${esc(cm.modele)}</div>`:''}
              ${cm.reliquat?`<span class="badge hg" style="font-size:11px;margin-top:4px;display:inline-block">⏰ Reliquat</span>`:''}
              ${cm.modele_demo?`<span class="badge hg" style="font-size:11px;margin-top:4px;display:inline-block">${TR('🔄 Démo')}</span>`:''}
            </div>`).join('')}
          ${grouped[col].length===0?`<div style="font-size:13px;color:var(--text3);text-align:center;padding:12px 0">—</div>`:''}
        </div>
      </div>`).join('')}
  </div>`;
}

async function envoyerEmailExpedition(id){
  if(!confirm(TR('Envoyer la confirmation d\'expédition par email au distributeur ?'))) return;
  toast('Envoi en cours…','ti-loader-2');
  try{
    const r = await API.emailExpedition(id);
    if(r.ok) toast(`Email envoyé à ${r.to}`,'ti-mail');
    else toast(`Non envoyé : ${r.reason}`,'ti-alert-circle','var(--warning)');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function chargerDoublonsBanner(){
  const banner = $('doublons-banner'); if(!banner) return;
  try{
    const rows = await API.commandesDoublons();
    if(!rows.length){ banner.innerHTML=''; return; }
    banner.innerHTML=`
      <div style="display:flex;align-items:flex-start;gap:12px;padding:12px 16px;background:var(--warning-bg);border:0.5px solid var(--warning);border-radius:var(--radius);margin-bottom:14px">
        <i class="ti ti-alert-triangle" style="color:var(--warning);font-size:19px;flex-shrink:0;margin-top:1px"></i>
        <div style="flex:1">
          <div style="font-weight:700;font-size:14px;color:var(--warning);margin-bottom:8px;display:flex;align-items:center;justify-content:space-between">
            <span>${rows.length} doublon${rows.length>1?'s':''} détecté${rows.length>1?'s':''} — même numéro de BDC pour plusieurs commandes</span>
            <button class="btn sm danger" onclick="supprimerTousDoublonsBanner(this)" style="margin-left:12px;white-space:nowrap"><i class="ti ti-trash"></i> ${TR('Supprimer tous')}</button>
          </div>
          <div class="table-wrap"><table class="t" style="font-size:13px">
            <thead><tr><th>BDC</th><th>${TR('Distributeur')}</th><th style="text-align:center">Nb</th><th>Commandes</th></tr></thead>
            <tbody>${rows.map(r=>`<tr>
              <td class="mono"><b>${esc(r.bdc)}</b></td>
              <td>${esc(r.distributeur_nom)}</td>
              <td style="text-align:center"><span class="badge urgent">${r.nb}×</span></td>
              <td>${(Array.isArray(r.ids)?r.ids:[r.ids]).map((id,i)=>`
                <button class="btn sm" onclick="modalCommande(${id})" style="margin:1px">
                  <i class="ti ti-clipboard-list"></i> #${id}
                  ${Array.isArray(r.dates)&&r.dates[i]?' · '+fd(r.dates[i]):''}
                </button>`).join('')}
              </td>
            </tr>`).join('')}
            </tbody>
          </table></div>
        </div>
        <button class="btn sm" onclick="this.closest('[style]').remove()" title="Masquer" style="flex-shrink:0"><i class="ti ti-x"></i></button>
      </div>`;
  }catch(e){ console.warn('doublons:', e.message); }
}

async function chargerAlertesBlocage(){
  const el=$('alertes-blocage-list'); if(!el) return;
  el.innerHTML=`<div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${TR("Chargement…")}</div>`;
  try{
    const jours = parseInt($('blocage-seuil')?.value)||7;
    const data = await API.commandesAlertesBlocage(jours);
    // Support ancien format (tableau) et nouveau format (objet avec 2 listes)
    const nonExp  = Array.isArray(data) ? data : (data.non_expedies||[]);
    const nonFact = Array.isArray(data) ? [] : (data.non_facturees||[]);
    if(!nonExp.length && !nonFact.length){
      el.innerHTML=`<div style="font-size:13px;color:var(--success)"><i class="ti ti-check"></i> ${TR('Aucune alerte — tout est à jour !')}</div>`;
      return;
    }
    const tableRow = (r, type) => `<tr onclick="modalCommande(${r.id})" style="cursor:pointer">
      <td><span class="badge ${type==='non_expedie'?'attente':'urgent'}" style="font-size:11px">${type==='non_expedie'?'📦 Non expédié':'🧾 Non facturé'}</span></td>
      <td>${esc(r.distributeur_nom)}</td>
      <td class="mono">${esc(r.bdc||'')}</td>
      <td style="max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.modele||'')}</td>
      <td>${fd(r.date_commande||r.date_livraison)}</td>
      <td><span class="badge ${r.jours_attente>14?'urgent':'hg'}">${r.jours_attente}j</span></td>
      <td><button class="btn sm" onclick="event.stopPropagation();modalCommande(${r.id})"><i class="ti ti-pencil"></i></button></td>
    </tr>`;
    el.innerHTML=`<div class="table-wrap"><table class="t">
      <thead><tr><th>Type</th><th>${TR('Distributeur')}</th><th>Bdc</th><th>${TR('Modèle')}</th><th>${TR('Date réf.')}</th><th>${TR('Délai')}</th><th></th></tr></thead>
      <tbody>
        ${nonExp.map(r=>tableRow(r,'non_expedie')).join('')}
        ${nonFact.map(r=>tableRow(r,'non_facturee')).join('')}
      </tbody>
    </table></div>`;
  }catch(e){ el.innerHTML=`<div style="font-size:13px;color:var(--danger)">${esc(e.message)}</div>`; }
}

async function supprimerTousDoublonsBanner(btn){
  if(!confirm(TR('Supprimer tous les doublons ?\n\nPour chaque BDC en doublon, la commande la plus complète est conservée (priorité : source VosFactures > N° suivi > N° série > facture).\n\nAction irréversible.'))) return;
  if(btn){ btn.disabled=true; btn.innerHTML='<i class="ti ti-loader-2"></i> Suppression…'; }
  try{
    const r = await API.supprimerDoublons();
    toast(`✅ ${r.supprimes} doublon(s) supprimé(s)`,'ti-check');
    render(); // Recharge la page entière pour effacer la bannière
  }catch(e){
    toast(e.message,'ti-alert-circle','var(--danger)');
    if(btn){ btn.disabled=false; btn.innerHTML='<i class="ti ti-trash"></i> Supprimer tous'; }
  }
}

async function supprimerTousDoublons(){
  const el=$('param-doublons-list');
  const btn=$('btn-suppr-doublons');
  const rows = el?.querySelectorAll('tbody tr');
  const nb = rows?.length || 0;
  if(!confirm(`Supprimer les doublons ?\n\nPour chaque groupe, la commande la plus complète est conservée (priorité : source VosFactures > N° suivi > N° série > facture).\n\nAction irréversible.`)) return;
  if(btn) btn.disabled=true;
  toast('Suppression en cours…','ti-loader-2');
  try{
    const r = await API.supprimerDoublons();
    toast(`✅ ${r.supprimes} doublon(s) supprimé(s) sur ${r.groupes} groupe(s)`,'ti-check');
    chargerDoublonsParametres();
    if(btn){ btn.disabled=true; btn.textContent='✓ Doublons supprimés'; }
  }catch(e){
    toast(e.message,'ti-alert-circle','var(--danger)');
    if(btn) btn.disabled=false;
  }
}

async function chargerDoublonsParametres(){
  const el=$('param-doublons-list'); if(!el) return;
  try{
    const rows = await API.commandesDoublons();
    if(!rows.length){
      el.innerHTML=`<div style="font-size:13px;color:var(--success)"><i class="ti ti-check"></i> ${TR('Aucun doublon détecté.')}</div>`;
      return;
    }
    el.innerHTML=`<div style="font-size:13px;color:var(--warning);margin-bottom:8px;font-weight:600">
      <i class="ti ti-alert-triangle"></i> ${rows.length} BDC en doublon
    </div>
    <div class="table-wrap"><table class="t" style="font-size:13px">
      <thead><tr><th>BDC</th><th>${TR('Distributeur')}</th><th>Nb</th><th>Commandes</th></tr></thead>
      <tbody>${rows.map(r=>`<tr>
        <td class="mono"><b>${esc(r.bdc)}</b></td>
        <td>${esc(r.distributeur_nom)}</td>
        <td><span class="badge urgent">${r.nb}×</span></td>
        <td>${(Array.isArray(r.ids)?r.ids:[r.ids]).map(id=>`
          <button class="btn sm" onclick="setView('commandes');setTimeout(()=>modalCommande(${id}),300)">#${id}</button>`).join(' ')}
        </td>
      </tr>`).join('')}
      </tbody>
    </table></div>`;
  }catch(e){ el.innerHTML=`<div style="font-size:13px;color:var(--danger)">${esc(e.message)}</div>`; }
}

async function lancerMigrationFacture(){
  if(!confirm('Passer TOUTES les commandes antérieures à juin 2026 au statut "Facturé" ?\n\nCela exclut les commandes déjà "Annulé" et déjà "Facturé".\nAction irréversible.')) return;
  const btn=$('btn-migration-facture'); if(btn) btn.disabled=true;
  toast('Migration en cours…','ti-loader-2');
  try{
    const r = await API.migrationFactureHistorique();
    const msg = `✅ ${r.mises_a_jour} commande(s) passée(s) en Facturé.`;
    $('migration-facture-result').innerHTML=`<div style="padding:8px 12px;background:var(--success-bg);border:0.5px solid var(--success);border-radius:var(--radius);font-size:13px;color:var(--success)">${msg}</div>`;
    toast(msg,'ti-check');
    if(btn){ btn.disabled=true; btn.innerHTML='<i class="ti ti-check"></i> Migration effectuée'; }
  }catch(e){
    $('migration-facture-result').innerHTML=`<div style="color:var(--danger);font-size:13px">❌ ${esc(e.message)}</div>`;
    if(btn) btn.disabled=false;
  }
}

async function lancerMigrationSuivi(){
  if(!confirm(TR('Migrer les faux numéros de suivi (RETOUR BRICE, SUÈDE, etc.) vers les champs appropriés ? Cette action est irréversible.'))) return;
  toast('Migration en cours…','ti-loader-2');
  try{
    const r = await API.fixSuivi();
    toast(r.detail,'ti-check');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

let RATT_LAST=null;
async function lancerRattrapageVF(){
  const btn=document.getElementById('btn-rattrapage-vf');
  const out=document.getElementById('rattrapage-vf-result');
  if(!confirm('Lancer le rattrapage VosFactures sur toutes les commandes ? Cela peut prendre plusieurs minutes — garde cet onglet ouvert pendant le traitement.')) return;
  if(btn){ btn.disabled=true; btn.innerHTML='<i class="ti ti-loader-2"></i> Rattrapage en cours…'; }
  const S={ offset:0, total:null, liens:0, paiements:0, infos:0, introuvables:[], errors:0 };
  const LIMIT=80;
  const maj=()=>{
    const pct=S.total?Math.round(100*S.offset/S.total):0;
    if(out) out.innerHTML=
      '<div style="background:#eef2f7;border-radius:8px;overflow:hidden;height:14px;margin-bottom:8px">'+
        '<div style="width:'+pct+'%;height:100%;background:var(--success,#1b8a3a);transition:width .3s"></div></div>'+
      '<div style="font-size:13px;color:var(--text2)">'+pct+'% — '+(S.offset||0)+'/'+(S.total||'?')+' commandes · '+
        S.liens+' liens · '+S.paiements+' paiements · '+S.infos+' infos · '+
        '<b style="color:var(--danger)">'+S.introuvables.length+'</b> introuvables'+(S.errors?(' · '+S.errors+' erreurs réseau'):'')+'</div>';
  };
  maj();
  try{
    while(true){
      let data=null;
      for(let a=0;a<3 && !data;a++){
        try{
          const r=await fetch('/api/admin/vf-rattrapage?offset='+S.offset+'&limit='+LIMIT);
          const j=await r.json();
          if(j && j.ok) data=j;
          else if(j && j.configured===false) throw new Error('VosFactures non configuré');
          else throw new Error('réponse inattendue');
        }catch(e){ if(/non configuré/.test(e.message)) throw e; S.errors++; await new Promise(x=>setTimeout(x,4000)); }
      }
      if(!data) throw new Error('Échec réseau répété au lot '+S.offset);
      S.total=data.total; S.liens+=data.liens||0; S.paiements+=data.paiements||0; S.infos+=data.infos||0;
      if(data.introuvables && data.introuvables.length) S.introuvables.push(...data.introuvables);
      S.offset=data.next_offset; maj();
      if(data.done) break;
    }
    RATT_LAST=S;
    const nbFac=S.introuvables.filter(x=>x.type==='facture').length, nbBdc=S.introuvables.length-nbFac;
    if(out) out.innerHTML=
      '<div style="background:var(--success,#1b8a3a);color:#fff;border-radius:8px;padding:12px 14px;font-size:14px;margin-bottom:8px">'+
        '✓ Rattrapage terminé — '+S.total+' commandes · '+S.liens+' liens créés · '+S.paiements+' paiements · '+S.infos+' infos complétées.</div>'+
      '<div style="font-size:13px;color:var(--text2);margin-bottom:8px">'+S.introuvables.length+' introuvables ('+nbBdc+' BDC, '+nbFac+
        ' factures) — souvent des numéros internes distributeur ou des cases multi-documents, sans correspondance VosFactures.</div>'+
      '<button class="btn sm" onclick="telechargerRapportRattrapage()"><i class="ti ti-download"></i> '+TR("Télécharger le rapport des introuvables")+'</button>';
    toast(TR('Rattrapage VosFactures terminé'),'ti-check');
  }catch(e){
    if(out) out.innerHTML='<div style="color:var(--danger);font-size:14px">Erreur : '+esc(e.message)+
      '. Les commandes déjà traitées sont enregistrées ; tu peux relancer pour reprendre.</div>';
    toast(e.message,'ti-alert-circle','var(--danger)');
  }finally{
    if(btn){ btn.disabled=false; btn.innerHTML='<i class="ti ti-link"></i> Lancer le rattrapage'; }
  }
}
window.lancerRattrapageVF = lancerRattrapageVF;

// ── Créer les fiches fauteuils manquantes depuis les commandes ──
async function fauteuilsDepuisCommandes(dry){
  const out=document.getElementById('fdc-result'), go=document.getElementById('btn-fdc-go');
  if(!dry){
    const n=(window._FDC_LAST||{}).a_creer||0;
    if(!confirm(TR('Créer')+' '+n+' '+TR('fiche(s) fauteuil ?'))) return;
  }
  if(out) out.innerHTML='<div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> '+(dry?TR('Analyse des commandes…'):TR('Création en cours…'))+'</div>';
  try{
    const r=await API.post('/admin/fauteuils-depuis-commandes'+(dry?'?dry=1':''),{});
    window._FDC_LAST=r;
    const ligne=x=>`<tr style="border-top:0.5px solid var(--border-s)">
      <td style="padding:4px 6px" class="mono">${esc(x.serie)}</td>
      <td style="padding:4px 6px">${esc(x.client_nom||'—')}</td>
      <td style="padding:4px 6px;font-size:12px">${esc(x.modele||'')}</td>
      <td style="padding:4px 6px;font-size:12px">${esc(x.bdc||('#'+x.cmd_id))}${x.demo?' <span class="badge hg" style="font-size:10px">Démo</span>':''}${x.vente?' <span class="badge g" style="font-size:10px">'+TR('Vendu')+'</span>':''}</td>
      <td style="padding:4px 6px;font-size:12px;color:var(--text2)">${x.date?fd(x.date):'—'}</td></tr>`;
    const tableau=(rows)=>`<div style="overflow:auto;max-height:320px;border:0.5px solid var(--border-s);border-radius:8px;margin-top:8px">
      <table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="position:sticky;top:0;background:var(--surface)">
      <th style="text-align:left;padding:5px 6px">${TR('N° série')}</th><th style="text-align:left;padding:5px 6px">${TR('Distributeur')}</th>
      <th style="text-align:left;padding:5px 6px">${TR('Modèle')}</th><th style="text-align:left;padding:5px 6px">${TR('Commande')}</th>
      <th style="text-align:left;padding:5px 6px">${TR('Date')}</th></tr></thead><tbody>${rows.map(ligne).join('')}</tbody></table></div>`;
    if(dry){
      out.innerHTML=`<div style="font-size:14px;margin-bottom:4px"><b>${r.a_creer}</b> ${TR('fiche(s) fauteuil à créer')}
        <span style="color:var(--text3);font-size:13px"> · ${r.commandes_avec_serie} ${TR('commandes avec n° de série')} · ${r.fiches_existantes} ${TR('fiches déjà existantes')}</span></div>
        ${r.sans_client?`<div style="font-size:13px;color:var(--warning)">${r.sans_client} ${TR('n° de série ignoré(s) : commande non rattachée à une fiche distributeur')}</div>`:''}
        ${r.a_creer?tableau(r.liste):''}`;
      if(go) go.style.display=r.a_creer?'':'none';
    } else {
      out.innerHTML=`<div style="background:var(--success-bg);border-radius:8px;padding:10px 12px;font-size:14px">✓ ${r.crees} ${TR('fiche(s) fauteuil créée(s).')}</div>`;
      if(go) go.style.display='none';
      toast(r.crees+' '+TR('fiche(s) fauteuil créée(s)'),'ti-check');
    }
  }catch(e){ if(out) out.innerHTML='<div style="color:var(--danger);font-size:13px">'+TR('Erreur : ')+esc(e.message)+'</div>'; }
}
window.fauteuilsDepuisCommandes=fauteuilsDepuisCommandes;

// ── Clients Pennylane sans SIREN : scan annuaire + export Excel ──
let SIREN_SCAN=null;
async function lancerScanSiren(){
  const btn=document.getElementById('btn-scan-siren');
  const exp=document.getElementById('btn-export-siren');
  const out=document.getElementById('scan-siren-result');
  if(btn){ btn.disabled=true; btn.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Analyse en cours…'); }
  if(exp) exp.style.display='none';
  const S={ offset:0, total:null, nbAvec:0, nbTotal:0, items:[], errors:0 };
  const LIMIT=20;
  const maj=(fini)=>{
    const pct=S.total?Math.round(100*S.offset/S.total):0;
    const trouves=S.items.filter(x=>x.siren_propose).length;
    if(out) out.innerHTML=
      '<div style="background:#eef2f7;border-radius:8px;overflow:hidden;height:14px;margin-bottom:8px">'+
        '<div style="width:'+pct+'%;height:100%;background:var(--success,#1b8a3a);transition:width .3s"></div></div>'+
      '<div style="font-size:13px;color:var(--text2)">'+pct+'% — '+(S.offset||0)+'/'+(S.total==null?'?':S.total)+' '+TR('clients sans SIREN analysés')+
        ' · <b style="color:var(--success)">'+trouves+'</b> '+TR('SIREN trouvés')+
        (S.nbAvec?(' · '+S.nbAvec+' '+TR('clients ont déjà un SIREN')):'')+
        (S.errors?(' · '+S.errors+' '+TR('erreurs réseau')):'')+'</div>';
  };
  maj();
  try{
    while(true){
      let data=null;
      for(let a=0;a<3 && !data;a++){
        try{
          const r=await fetch('/api/admin/pennylane-siren?offset='+S.offset+'&limit='+LIMIT);
          const j=await r.json();
          if(j && j.ok) data=j;
          else if(j && j.reason) throw new Error(j.reason);
          else throw new Error(j&&j.error||'réponse inattendue');
        }catch(e){ if(/non configuré/.test(e.message)) throw e; S.errors++; await new Promise(x=>setTimeout(x,3000)); }
      }
      if(!data) throw new Error(TR('Échec réseau répété au lot ')+S.offset);
      S.total=data.total; S.nbAvec=data.nb_avec_siren||0; S.nbTotal=data.nb_total||0;
      if(data.items && data.items.length) S.items.push(...data.items);
      S.offset=data.next_offset; maj();
      if(data.done) break;
    }
    SIREN_SCAN=S;
    const trouves=S.items.filter(x=>x.siren_propose).length;
    const apercu=S.items.slice(0,8).map(x=>'<tr>'+
      '<td style="border-bottom:1px solid var(--border-s);padding:4px 6px">'+esc(x.nom||'')+'</td>'+
      '<td style="border-bottom:1px solid var(--border-s);padding:4px 6px">'+esc(x.ville||'')+'</td>'+
      '<td style="border-bottom:1px solid var(--border-s);padding:4px 6px;font-family:monospace">'+(x.siren_propose?('<span style="color:var(--success)">'+esc(x.siren_propose)+'</span>'):'<span style="color:var(--text3)">—</span>')+'</td>'+
      '<td style="border-bottom:1px solid var(--border-s);padding:4px 6px;color:var(--text3);font-size:12px">'+(x.score!=null?esc(x.cand_nom||'')+' ('+x.score+'%)':'')+'</td>'+
      '</tr>').join('');
    if(out) out.innerHTML=
      '<div style="background:var(--success,#1b8a3a);color:#fff;border-radius:8px;padding:12px 14px;font-size:14px;margin-bottom:8px">'+
        '✓ '+TR('Analyse terminée')+' — '+S.total+' '+TR('clients sans SIREN')+' · '+trouves+' '+TR('SIREN proposés par l\'annuaire')+' · '+S.nbAvec+' '+TR('clients avec SIREN')+' (/'+S.nbTotal+').</div>'+
      (S.items.length?('<div style="overflow:auto;max-height:280px;border:0.5px solid var(--border-s);border-radius:8px;margin-bottom:8px"><table style="width:100%;border-collapse:collapse;font-size:13px">'+
        '<thead><tr style="position:sticky;top:0;background:var(--surface)"><th style="text-align:left;padding:5px 6px">'+TR('Client')+'</th><th style="text-align:left;padding:5px 6px">'+TR('Ville')+'</th><th style="text-align:left;padding:5px 6px">SIREN</th><th style="text-align:left;padding:5px 6px">'+TR('Correspondance annuaire')+'</th></tr></thead>'+
        '<tbody>'+apercu+'</tbody></table></div>'+(S.items.length>8?('<div style="font-size:12px;color:var(--text3);margin-bottom:8px">'+TR('… et')+' '+(S.items.length-8)+' '+TR('autres — tout est dans l\'Excel.')+'</div>'):'')):'')+
      '<div style="font-size:13px;color:var(--text2)">'+TR('Vérifie les SIREN proposés via le lien annuaire de chaque ligne avant de les reporter dans Pennylane.')+'</div>';
    if(exp) exp.style.display='';
    toast(TR('Analyse SIREN terminée'),'ti-check');
  }catch(e){
    if(out) out.innerHTML='<div style="color:var(--danger);font-size:14px">'+TR('Erreur : ')+esc(e.message)+'</div>';
    toast(e.message,'ti-alert-circle','var(--danger)');
  }finally{
    if(btn){ btn.disabled=false; btn.innerHTML='<i class="ti ti-search"></i> '+TR('Analyser les clients sans SIREN'); }
  }
}
window.lancerScanSiren = lancerScanSiren;
function telechargerExcelSiren(){ window.open('/api/admin/pennylane-siren/export.xlsx','_blank'); }
window.telechargerExcelSiren = telechargerExcelSiren;
function telechargerClientsPennylane(){ toast(TR('Export en cours… (garde l\'onglet ouvert)'),'ti-loader-2'); window.open('/api/admin/pennylane-customers-export.xlsx','_blank'); }
window.telechargerClientsPennylane = telechargerClientsPennylane;
function telechargerDistributeursApp(){ toast(TR('Export en cours…'),'ti-loader-2'); window.open('/api/clients/export-distributeurs.xlsx','_blank'); }
window.telechargerDistributeursApp = telechargerDistributeursApp;

// ── Demandes de SIREN par e-mail (confirmation / relance) ──
let SIREN_DEM = { items: [], filtre: 'tous', exclureRecents: true, q: '' };
const SIREN_DELAI_JOURS = 30;
function _sirenRecent(it){ return it.dernier_envoi && (Date.now()-new Date(it.dernier_envoi).getTime()) < SIREN_DELAI_JOURS*86400000; }
function _sirenEmailOk(e){ return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e||'').trim()); }
function _sirenEligibles(type){
  return SIREN_DEM.items.filter(it => it.type===type && _sirenEmailOk(it.email) && !(SIREN_DEM.exclureRecents && _sirenRecent(it)));
}
async function chargerDemandesSiren(refresh){
  const z=document.getElementById('siren-demandes-zone'); if(!z) return;
  z.innerHTML='<div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> '+TR('Lecture des clients Pennylane…')+'</div>';
  try{
    const r=await API.sirenDemandesPreview(!!refresh);
    if(!r.ok){ z.innerHTML='<div style="color:var(--danger);font-size:13px">'+esc(r.reason||'Erreur')+'</div>'; return; }
    SIREN_DEM.items=r.items||[]; SIREN_DEM.nbPart=r.nb_particuliers||0;
    renderDemandesSiren();
  }catch(e){ z.innerHTML='<div style="color:var(--danger);font-size:13px">'+TR('Erreur : ')+esc(e.message)+'</div>'; }
}
function renderDemandesSiren(){
  const z=document.getElementById('siren-demandes-zone'); if(!z) return;
  const it=SIREN_DEM.items;
  const nbC=it.filter(x=>x.type==='confirm').length, nbR=it.filter(x=>x.type==='relance').length;
  const nbSansMail=it.filter(x=>!_sirenEmailOk(x.email)).length;
  const eC=_sirenEligibles('confirm').length, eR=_sirenEligibles('relance').length;
  const q=(SIREN_DEM.q||'').toLowerCase();
  const vis=it.filter(x=>{
    if(SIREN_DEM.filtre==='confirm' && x.type!=='confirm') return false;
    if(SIREN_DEM.filtre==='relance' && x.type!=='relance') return false;
    if(SIREN_DEM.filtre==='sansmail' && _sirenEmailOk(x.email)) return false;
    if(q && !((x.nom||'').toLowerCase().includes(q) || (x.ville||'').toLowerCase().includes(q) || (x.email||'').toLowerCase().includes(q))) return false;
    return true;
  });
  const opt=(v,l)=>`<option value="${v}" ${SIREN_DEM.filtre===v?'selected':''}>${l}</option>`;
  z.innerHTML=`
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;font-size:13px">
      <span class="badge g">✅ ${nbC} ${TR('à confirmer')}</span>
      <span class="badge attente">✉️ ${nbR} ${TR('à relancer')}</span>
      <span class="badge urgent">${nbSansMail} ${TR('sans e-mail')}</span>
      <span style="color:var(--text3)">${SIREN_DEM.nbPart} ${TR('particuliers exclus')}</span>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
      <select class="form-input" style="width:auto" onchange="SIREN_DEM.filtre=this.value;renderDemandesSiren()">
        ${opt('tous',TR('Tous'))}${opt('confirm',TR('À confirmer'))}${opt('relance',TR('À relancer'))}${opt('sansmail',TR('Sans e-mail'))}
      </select>
      <input class="form-input" style="width:200px" placeholder="${TR('Rechercher…')}" value="${esc(SIREN_DEM.q||'')}" oninput="SIREN_DEM.q=this.value;clearTimeout(window._sdq);window._sdq=setTimeout(renderDemandesSiren,250)">
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer"><input type="checkbox" ${SIREN_DEM.exclureRecents?'checked':''} onchange="SIREN_DEM.exclureRecents=this.checked;renderDemandesSiren()"> ${TR('Ignorer ceux contactés il y a moins de')} ${SIREN_DELAI_JOURS} ${TR('jours')}</label>
      <button class="btn sm" onclick="chargerDemandesSiren(true)" title="${TR('Relire Pennylane')}"><i class="ti ti-refresh"></i></button>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <button class="btn success" ${eC?'':'disabled'} onclick="envoyerDemandesSiren('confirm')"><i class="ti ti-send"></i> ${TR('Envoyer les confirmations')} (${eC})</button>
      <button class="btn primary" ${eR?'':'disabled'} onclick="envoyerDemandesSiren('relance')"><i class="ti ti-send"></i> ${TR('Envoyer les relances')} (${eR})</button>
    </div>
    <div id="siren-dem-progress"></div>
    <div style="overflow:auto;max-height:360px;border:0.5px solid var(--border-s);border-radius:8px">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="position:sticky;top:0;background:var(--surface)">
          <th style="text-align:left;padding:6px">${TR('Client')}</th><th style="text-align:left;padding:6px">${TR('E-mail')}</th>
          <th style="text-align:left;padding:6px">SIREN</th><th style="text-align:left;padding:6px">${TR('Demande')}</th>
          <th style="text-align:left;padding:6px">${TR('Dernier envoi')}</th><th></th>
        </tr></thead>
        <tbody>${vis.slice(0,400).map(x=>`<tr style="border-top:0.5px solid var(--border-s)">
          <td style="padding:5px 6px">${esc(x.nom)}${x.ville?`<div style="font-size:11px;color:var(--text3)">${esc(x.ville)}</div>`:''}</td>
          <td style="padding:5px 6px;font-size:12px">${_sirenEmailOk(x.email)?esc(x.email):'<span style="color:var(--danger)">—</span>'}</td>
          <td style="padding:5px 6px" class="mono">${x.siren?esc(x.siren):'<span style="color:var(--text3)">—</span>'}</td>
          <td style="padding:5px 6px">${x.type==='confirm'?'<span class="badge g" style="font-size:11px">'+TR('Confirmation')+'</span>':'<span class="badge attente" style="font-size:11px">'+TR('Relance')+'</span>'}</td>
          <td style="padding:5px 6px;font-size:12px;color:var(--text2)">${x.dernier_envoi?fd(String(x.dernier_envoi).slice(0,10))+(x.nb_envois>1?' (×'+x.nb_envois+')':''):'—'}</td>
          <td style="padding:5px 6px;text-align:right">${_sirenEmailOk(x.email)?`<button class="btn sm" onclick="envoyerDemandeSirenUne('${esc(String(x.pl_id))}')" title="${TR('Envoyer à ce client')}"><i class="ti ti-send"></i></button>`:''}</td>
        </tr>`).join('')}</tbody>
      </table>
      ${vis.length>400?`<div style="padding:6px;font-size:12px;color:var(--text3)">${TR('Affichage limité à 400 lignes — affine avec la recherche.')}</div>`:''}
      ${!vis.length?`<div style="padding:10px;font-size:13px;color:var(--text3)">${TR('Aucun client pour ce filtre.')}</div>`:''}
    </div>`;
}
async function _envoyerLotsSiren(ids, libelle){
  const prog=document.getElementById('siren-dem-progress');
  let ok=0, ko=[];
  for(let i=0;i<ids.length;i+=20){
    const lot=ids.slice(i,i+20);
    if(prog) prog.innerHTML=`<div style="font-size:13px;color:var(--text2);margin-bottom:8px"><i class="ti ti-loader-2"></i> ${esc(libelle)} : ${i}/${ids.length}…</div>`;
    try{
      const r=await API.sirenDemandesEnvoyer(lot);
      (r.resultats||[]).forEach(x=>{ if(x.ok) ok++; else ko.push((x.nom||x.pl_id)+' — '+x.erreur); });
    }catch(e){ lot.forEach(id=>ko.push(id+' — '+e.message)); }
  }
  if(prog) prog.innerHTML=`<div style="font-size:13px;margin-bottom:8px;padding:8px 10px;border-radius:8px;background:${ko.length?'var(--warning-bg)':'var(--success-bg)'}">
    ✓ ${ok} ${TR('e-mail(s) envoyé(s)')}${ko.length?` · ${ko.length} ${TR('échec(s)')} :<div style="font-size:12px;color:var(--text2);margin-top:4px">${ko.slice(0,15).map(esc).join('<br>')}</div>`:''}</div>`;
  toast(ok+' '+TR('e-mail(s) envoyé(s)'),'ti-check');
  return ok;
}
async function envoyerDemandesSiren(type){
  const cibles=_sirenEligibles(type);
  if(!cibles.length) return;
  const lib = type==='confirm' ? TR('confirmations de SIREN') : TR('relances pour SIREN manquant');
  if(!confirm(TR('Envoyer')+' '+cibles.length+' '+lib+' ?\n\n'+TR('Les e-mails partent immédiatement, en copie cachée à l\'adresse SAV.'))) return;
  await _envoyerLotsSiren(cibles.map(x=>String(x.pl_id)), TR('Envoi'));
  const prog=document.getElementById('siren-dem-progress'); const garde=prog?prog.innerHTML:'';
  await chargerDemandesSiren(false);
  const p2=document.getElementById('siren-dem-progress'); if(p2) p2.innerHTML=garde;
}
async function envoyerDemandeSirenUne(plId){
  const x=SIREN_DEM.items.find(i=>String(i.pl_id)===String(plId)); if(!x) return;
  const quoi = x.type==='confirm' ? TR('une demande de confirmation du SIREN')+' '+x.siren : TR('une demande de SIREN (manquant)');
  const deja = x.dernier_envoi ? '\n\n'+TR('Attention : déjà contacté le')+' '+fd(String(x.dernier_envoi).slice(0,10))+'.' : '';
  if(!confirm(TR('Envoyer')+' '+quoi+'\n'+TR('à')+' '+x.nom+' ('+x.email+') ?'+deja)) return;
  await _envoyerLotsSiren([String(plId)], x.nom);
  const prog=document.getElementById('siren-dem-progress'); const garde=prog?prog.innerHTML:'';
  await chargerDemandesSiren(false);
  const p2=document.getElementById('siren-dem-progress'); if(p2) p2.innerHTML=garde;
}
async function modalModelesSiren(){
  let m;
  try{ m=(await API.sirenModeles()).modeles; }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); return; }
  showModal(`
    <div class="modal-header"><i class="ti ti-template" style="color:var(--accent)"></i><h2 style="flex:1">${TR("Modèles d'e-mail — SIREN")}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div style="padding:18px;display:flex;flex-direction:column;gap:10px;max-height:70vh;overflow:auto">
      <div style="font-size:12px;color:var(--text2)">${TR('Variables disponibles')} : <code>{nom}</code> ${TR('(société)')}, <code>{siren}</code>, <code>{tva}</code> ${TR('(n° TVA calculé)')}.</div>
      <div style="font-weight:600;color:var(--success)">✅ ${TR('Confirmation (SIREN présent)')}</div>
      <input class="form-input" id="sm-co" value="${esc(m.confirm_objet)}">
      <textarea class="form-input" id="sm-cc" rows="9">${esc(m.confirm_corps)}</textarea>
      <div style="font-weight:600;color:var(--warning)">✉️ ${TR('Relance (SIREN manquant)')}</div>
      <input class="form-input" id="sm-ro" value="${esc(m.relance_objet)}">
      <textarea class="form-input" id="sm-rc" rows="9">${esc(m.relance_corps)}</textarea>
      <div style="display:flex;justify-content:space-between;gap:8px;margin-top:6px">
        <button class="btn" onclick="reinitModelesSiren()"><i class="ti ti-restore"></i> ${TR('Revenir aux textes par défaut')}</button>
        <button class="btn primary" onclick="saveModelesSiren()"><i class="ti ti-check"></i> ${TR('Enregistrer')}</button>
      </div>
    </div>`);
}
async function saveModelesSiren(){
  const g=id=>(document.getElementById(id)||{}).value||'';
  try{
    await API.saveParametres({ siren_confirm_objet:g('sm-co'), siren_confirm_corps:g('sm-cc'), siren_relance_objet:g('sm-ro'), siren_relance_corps:g('sm-rc') });
    closeModal(); toast(TR('Modèles enregistrés'),'ti-check');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}
async function reinitModelesSiren(){
  if(!confirm(TR('Remettre les textes par défaut ?'))) return;
  try{
    await API.saveParametres({ siren_confirm_objet:'', siren_confirm_corps:'', siren_relance_objet:'', siren_relance_corps:'' });
    closeModal(); modalModelesSiren();
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}
// Demande individuelle depuis la fiche distributeur
async function demanderSirenClient(id){
  let a;
  try{ a=await API.sirenDemandeClient(id,true); }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); return; }
  if(!a.email){ alert(TR("Aucune adresse e-mail pour ce distributeur (ni sur la fiche, ni dans Pennylane). Ajoute-la sur la fiche puis réessaie.")); return; }
  const quoi = a.type==='confirm'
    ? TR('Confirmation du SIREN')+' '+a.siren+' ('+TR('trouvé dans Pennylane')+')'
    : (a.pennylane_trouve ? TR('Relance : SIREN absent dans Pennylane') : TR('Relance : client non retrouvé dans Pennylane, SIREN inconnu'));
  const hist = (a.historique||[]).length ? '\n\n'+TR('Déjà contacté')+' : '+a.historique.map(h=>fd(String(h.envoye_at).slice(0,10))+' ('+(h.type==='confirm'?TR('confirmation'):TR('relance'))+')').join(', ') : '';
  if(!confirm(TR('Envoyer un e-mail à')+' '+a.nom+'\n'+a.email+'\n\n'+quoi+hist+'\n\n'+TR('Confirmer l\'envoi ?'))) return;
  try{ await API.sirenDemandeClient(id,false); toast(TR('E-mail SIREN envoyé'),'ti-check'); }
  catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}
Object.assign(window,{chargerDemandesSiren,renderDemandesSiren,envoyerDemandesSiren,envoyerDemandeSirenUne,modalModelesSiren,saveModelesSiren,reinitModelesSiren,demanderSirenClient});

function telechargerRapportRattrapage(){
  const S=RATT_LAST; if(!S){ toast(TR('Aucun rapport disponible'),'ti-alert-circle','var(--danger)'); return; }
  const e=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const parDist={}; for(const x of S.introuvables){ const k=x.distributeur||'(sans nom)'; (parDist[k]=parDist[k]||[]).push(x); }
  const groupes=Object.entries(parDist).sort((a,b)=>b[1].length-a[1].length);
  const nbFac=S.introuvables.filter(x=>x.type==='facture').length, nbBdc=S.introuvables.length-nbFac;
  let rows='';
  for(const g of groupes){
    rows+='<tr class="grp"><td colspan="3">'+e(g[0])+' <span class="cnt">'+g[1].length+'</span></td></tr>';
    for(const x of g[1]){ const b=x.type==='facture'?'<span class="b b-fac">'+TR("Facture")+'</span>':'<span class="b b-bdc">BDC</span>';
      rows+='<tr><td>'+b+'</td><td class="num">'+e(x.numero)+'</td><td class="id">#'+e(x.id)+'</td></tr>'; }
  }
  const html='<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Rattrapage VosFactures — introuvables</title><style>'+
    'body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;margin:0;background:#f4f6f9;color:#1a2a3a}.wrap{max-width:900px;margin:0 auto;padding:24px}h1{font-size:23px;margin:0 0 4px}.sub{color:#667;margin:0 0 20px;font-size:14px}.cards{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:22px}.card{background:#fff;border-radius:10px;padding:14px 18px;box-shadow:0 1px 3px rgba(0,0,0,.08);flex:1;min-width:130px}.card .n{font-size:27px;font-weight:700}.card .l{font-size:13px;color:#667;text-transform:uppercase;letter-spacing:.04em}.g{color:#1b8a3a}.r{color:#b3261e}table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08)}td{padding:7px 12px;border-bottom:1px solid #eef1f4;font-size:14px}tr.grp td{background:#eef2f7;font-weight:700}.cnt{background:#b3261e;color:#fff;border-radius:10px;padding:1px 8px;font-size:12px;margin-left:6px}.b{display:inline-block;border-radius:4px;padding:1px 7px;font-size:12px;font-weight:600}.b-bdc{background:#e6effa;color:#1a56a0}.b-fac{background:#fdeaea;color:#b3261e}.num{font-family:ui-monospace,Menlo,monospace}.note{background:#fff8e6;border-left:4px solid #c47f00;padding:12px 16px;border-radius:6px;margin:18px 0;font-size:14px;line-height:1.5}'+
    '</style></head><body><div class="wrap"><h1>Rattrapage VosFactures — documents introuvables</h1><p class="sub">'+S.total+' commandes analysées</p><div class="cards">'+
    '<div class="card"><div class="n g">'+S.liens+'</div><div class="l">'+TR("Liens créés")+'</div></div><div class="card"><div class="n g">'+S.paiements+'</div><div class="l">Paiements</div></div><div class="card"><div class="n g">'+S.infos+'</div><div class="l">'+TR("Infos complétées")+'</div></div><div class="card"><div class="n r">'+S.introuvables.length+'</div><div class="l">Introuvables</div></div></div>'+
    '<div class="note"><b>'+TR("À savoir :")+'</b> '+nbBdc+' BDC et '+nbFac+' factures sans correspondance VosFactures — le plus souvent un numéro interne du distributeur, une case contenant deux documents, ou une annotation libre. Ce ne sont pas des erreurs de recherche.</div>'+
    '<table><tbody>'+rows+'</tbody></table></div></body></html>';
  const blob=new Blob([html],{type:'text/html'}); const url=URL.createObjectURL(blob); const a=document.createElement('a');
  a.href=url; a.download='rattrapage-vosfactures-introuvables.html'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),4000);
}
window.telechargerRapportRattrapage = telechargerRapportRattrapage;

async function saveParametres(){
  const p={
    relance_jours:gv('p-relance'),
    stock_alerte_defaut:gv('p-stock-alerte'),
    stock_gestion_active:gv('p-stock-gestion')||'1',
    nom_societe:gv('p-societe'),
    portail_actif:gv('p-portail'),
    mode_sombre:gv('p-dark'),
    sync_vf_auto:gv('p-vf-auto')||'1',
    app_url:gv('p-appurl')||'',
    email_notifications:gv('p-email-notif')||'0',
    email_relance_demos:gv('p-relance-demos')||'1',
    email_controle_fiches:(document.getElementById('p-email-controle')?gv('p-email-controle').trim():'sav@eloflex.fr'),
    email_smtp_host:gv('p-smtp-host')||'',
    email_smtp_port:gv('p-smtp-port')||'587',
    email_smtp_user:gv('p-smtp-user')||'',
    email_smtp_pass:gv('p-smtp-pass')||'',
    email_from:gv('p-email-from')||'',
    email_cc_sav:gv('p-email-cc-sav')||'sav@eloflex.fr',
    email_cc_relance:gv('p-email-cc-relance')||'info@eloflex.fr',
    email_from_relance:gv('p-email-from-relance')||'',
    email_smtp_user_relance:gv('p-smtp-user-relance')||'',
    email_smtp_pass_relance:gv('p-smtp-pass-relance')||''
  };
  if(document.getElementById('p-carte-fond')){ p.carte_fond=gv('p-carte-fond')||'maptiler'; window._MAPTILER_KEY=undefined; window._MAPTILER_HS=false; }
  if(document.getElementById('p-ecl-ordre')) p.eclates_ordre=gv('p-ecl-ordre').trim();
  if(document.getElementById('p-esp-prix')) p.espace_prix_visibles=gv('p-esp-prix')||'0';
  if(document.getElementById('p-esp-auto')) p.espace_lien_auto=gv('p-esp-auto')||'1';
  if(document.getElementById('p-rd-retour')){
    p.retour_demo_forfait_retour=gv('p-rd-retour')||'0';
    p.retour_demo_forfait_carton=gv('p-rd-carton')||'0';
    p.retour_demo_nettoyage_base=gv('p-rd-nett-base')||'0';
    p.retour_demo_nettoyage_complet=gv('p-rd-nett-complet')||'0';
    p.retour_demo_emails=gv('p-rd-emails').trim();
    if(window.rdResetCfg) window.rdResetCfg();
  }
  await API.saveParametres(p);
  if(p.mode_sombre==='1') document.body.classList.add('dark'); else document.body.classList.remove('dark');
  localStorage.setItem('dark', p.mode_sombre==='1'?'1':'0');
  toast(t('param_saved'),'ti-check');
}

// ── DÉTAIL INTERVENTION ───────────────────────────────────────────

async function viewIntervention(id){
  const[i,photos]=await Promise.all([API.intervention(id),API.photos(id)]);
  const total=(i.produits||[]).reduce((s,p)=>s+parseFloat(p.pxht||0)*p.qte,0);
  showModal(`
    <div class="modal-header">
      <i class="ti ti-tool" style="font-size:19px;color:var(--accent)"></i>
      <h2>${esc(i.num_sav||'#'+i.id)} — ${traduireType(i.type)}</h2>
      <button class="btn sm success" onclick="exportInterventionPDF(${i.id})"><i class="ti ti-file-type-pdf"></i>PDF</button>
      <button class="btn sm" onclick="envoyerEmailInter(${i.id})" title="${TR("Envoyer notification au distributeur")}"><i class="ti ti-mail"></i></button>
      <button class="btn sm" onclick="modalEditIntervention(${i.id})"><i class="ti ti-edit"></i></button>
      <button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button>
    </div>
    <div class="modal-body">
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">
        <span class="badge ${i.garantie?'g':'hg'}">${i.garantie?'Sous garantie':'Hors garantie'}</span>
        ${i.garantie_auto?'<span style="font-size:11px;color:var(--text3)">'+TR("détecté auto")+'</span>':''}
        <span class="badge ${sc(i.statut)}">${traduireStatut(i.statut)}</span>
        <span style="font-size:12px;color:var(--text3);margin-left:auto">${fd(i.date)}</span>
      </div>
      <div style="margin-bottom:12px">
        ${i.commande_id
          ? `<button class="btn sm" onclick="ouvrirCommandeLiee(${i.commande_id})"><i class="ti ti-clipboard-list"></i> ${TR('Voir la commande liée')}</button>`
          : `<button class="btn sm" onclick="basculerSAVversCommande(${i.id})" title="${TR("Créer une commande liée « SAV facturé » dans Suivi commandes")}"><i class="ti ti-clipboard-plus"></i> ${TR("Basculer en commande")}</button>`}
      </div>
      <div class="grid-2" style="font-size:13px;margin-bottom:12px">
        <div><div class="stat-label">${TR("Client")}</div><div style="font-weight:600">${esc(i.client_nom||'')}</div></div>
        <div><div class="stat-label">${TR('Fauteuil')}</div><div style="font-weight:600">${esc(i.modele)} – <span class="mono">${esc(i.serie)}</span></div></div>
        <div>
          <div class="stat-label">Facture VosFactures
            <button class="btn sm" style="padding:1px 6px;font-size:11px;margin-left:6px" onclick="toggleEditFacture(${i.id},'${esc(i.num_facture||'')}')"><i class="ti ti-edit" style="font-size:11px"></i></button>
          </div>
          <div id="facture-display-${i.id}">
            ${i.num_facture?`<span class="mono" style="color:var(--accent)">${esc(i.num_facture)}</span>`:'<span style="color:var(--text3)">—</span>'}
          </div>
          <div id="facture-edit-${i.id}" style="display:none;display:flex;gap:6px;align-items:center;margin-top:4px">
            <input class="form-input mono" id="facture-input-${i.id}" style="font-size:13px;padding:4px 8px;flex:1" placeholder="ex: 7574" value="${esc(i.num_facture||'')}">
            <button class="btn sm primary" onclick="saveFactureInter(${i.id})"><i class="ti ti-check"></i></button>
            <button class="btn sm" onclick="document.getElementById('facture-edit-${i.id}').style.display='none';document.getElementById('facture-display-${i.id}').style.display='block'"><i class="ti ti-x"></i></button>
          </div>
        </div>
        <div><div class="stat-label">Technicien</div><div>${esc(i.technicien||'—')}</div></div>
      </div>
      <div class="form-group"><div class="form-label">Description</div><div style="font-size:13px;background:var(--bg);padding:8px;border-radius:var(--radius)">${esc(i.description||'—')}</div></div>
      ${i.notes?`<div class="form-group"><div class="form-label">${TR('Intervention réalisée')}</div><div style="font-size:13px;color:var(--text2)">${esc(i.notes)}</div></div>`:''}
      <div class="divider"></div>
      <div class="section-title"><i class="ti ti-box"></i>${TR('Pièces')}</div>
      ${(i.produits||[]).length===0?'<div style="font-size:13px;color:var(--text3)">'+TR("Aucune pièce")+'</div>':`
        <table class="t"><thead><tr><th>${t('col_designation')}</th><th>${TR('Réf')}</th><th>${t('col_qte')||'Qté'}</th><th>PU HT</th><th>Total HT</th></tr></thead>
        <tbody>${(i.produits||[]).map(p=>`<tr><td>${esc(p.designation)}</td><td class="mono">${esc(p.ref||'')}</td><td>${p.qte}</td><td>${parseFloat(p.pxht||0).toFixed(2)} €</td><td style="font-weight:700">${(parseFloat(p.pxht||0)*p.qte).toFixed(2)} €</td></tr>`).join('')}</tbody></table>
        <div style="text-align:right;padding-top:6px;font-weight:700;font-size:14px">Total HT : ${total.toFixed(2)} €</div>`}
      <div class="divider"></div>
      <div class="section-title"><i class="ti ti-send"></i>${TR('Expédition')}</div>
      ${i.envoi_numero?`<div class="tracking-block"><div style="font-size:12px;font-weight:700;color:var(--text3);margin-bottom:5px;text-transform:uppercase">Envoi</div><div style="font-size:13px">${esc(i.envoi_transporteur)} — <a href="${lienhSuiviInter(i.envoi_transporteur,i.envoi_numero)}" target="_blank" style="color:var(--accent);font-family:monospace;text-decoration:none"><i class="ti ti-external-link" style="font-size:11px"></i> ${esc(i.envoi_numero)}</a> — ${fd(i.envoi_date)}</div></div>`:'<div style="font-size:13px;color:var(--text3)">'+TR("Aucun envoi")+'</div>'}
      ${i.num_bordereau_vf?`<div style="margin-top:8px"><a href="#" data-bl="${esc(i.num_bordereau_vf)}" onclick="event.preventDefault();ouvrirBordereauVF(this.dataset.bl)" style="color:var(--accent);font-size:13px;text-decoration:none;cursor:pointer"><i class="ti ti-file-invoice" style="font-size:12px"></i> BL/Bordereau : ${esc(i.num_bordereau_vf)}</a></div>`:''}
      <div class="section-title" style="margin-top:10px"><i class="ti ti-arrow-back-up"></i>${TR('Retour')}</div>
      ${i.retour_numero?`<div class="tracking-block"><div style="font-size:12px;font-weight:700;color:var(--text3);margin-bottom:5px;text-transform:uppercase">${TR('Retour')}</div><div style="font-size:13px">${esc(i.retour_transporteur)} — <a href="${lienhSuiviInter(i.retour_transporteur,i.retour_numero)}" target="_blank" style="color:var(--accent);font-family:monospace;text-decoration:none"><i class="ti ti-external-link" style="font-size:11px"></i> ${esc(i.retour_numero)}</a> — ${fd(i.retour_date)}</div></div>`:'<div style="font-size:13px;color:var(--text3)">'+TR("Aucun retour")+'</div>'}
      <div class="divider"></div>
      <div class="section-title"><i class="ti ti-photo"></i>Photos (${photos.length})</div>
      <div id="photo-gallery">${renderPhotoGallery(photos,i.id)}</div>
      <div id="photo-upload-zone" class="photo-drop-zone" ondragover="event.preventDefault();this.classList.add('drag-over')" ondragleave="this.classList.remove('drag-over')" ondrop="handlePhotoDrop(event,${i.id})">
        <i class="ti ti-cloud-upload" style="font-size:27px;color:var(--text3);margin-bottom:6px"></i>
        <div style="font-size:14px;color:var(--text2);margin-bottom:3px">${TR('Glisser-déposer des photos ici')}</div>
        <div style="font-size:12px;color:var(--text3);margin-bottom:8px">JPEG, PNG, WEBP — 15 Mo max</div>
        <label class="btn sm primary" style="cursor:pointer"><i class="ti ti-upload"></i>${TR("Choisir des fichiers")}<input type="file" accept="image/*" multiple style="display:none" onchange="handlePhotoFiles(this.files,${i.id})"></label>
      </div>
      <div class="divider"></div>
      <div class="section-title"><i class="ti ti-message"></i>Commentaires (${(i.commentaires||[]).length})</div>
      <div id="commentaires-list">${renderCommentaires(i.commentaires||[],i.id)}</div>
      <div style="display:flex;gap:8px;margin-top:8px">
        <input class="form-input" id="new-comment" placeholder="${TR("Ajouter un commentaire…")}" style="flex:1">
        <button class="btn primary" onclick="addComment(${i.id})"><i class="ti ti-send"></i>${TR('Envoyer')}</button>
      </div>
      <div class="divider"></div>
      <div class="section-title" style="cursor:pointer" onclick="toggleHistorique(${i.id})"><i class="ti ti-history"></i>${TR('Historique des modifications')} <i class="ti ti-chevron-down" id="hist-chevron" style="margin-left:auto"></i></div>
      <div id="historique-list" style="display:none">${renderHistorique(i.historique||[])}</div>
    </div>
    <div class="modal-footer">
      <button class="btn danger" onclick="if(confirm(TR('Supprimer ?')))API.deleteIntervention(${i.id}).then(()=>{closeModal();render();toast(t('msg_supprime'),'ti-trash');})"><i class="ti ti-trash"></i></button>
      <button class="btn" onclick="archiverIntervention(${i.id},${i.archive?0:1})"><i class="ti ti-archive${i.archive?'-off':''}"></i>${i.archive?TR('Désarchiver'):TR('Archiver')}</button>
      <button class="btn" onclick="closeModal()">${TR('Fermer')}</button>
    </div>`);
}
async function archiverIntervention(id, archive){
  try{
    await API.archiverIntervention(id, !!archive);
    toast(archive?TR('Intervention archivée'):TR('Intervention désarchivée'),'ti-archive','var(--success)');
    closeModal(); render();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.archiverIntervention=archiverIntervention;

function renderCommentaires(comms,interId){
  if(!comms.length) return '<div style="font-size:13px;color:var(--text3);margin-bottom:8px">'+TR("Aucun commentaire")+'</div>';
  return comms.map(cm=>`<div class="commentaire-bubble">
    <div class="meta"><span style="font-weight:600">${esc(cm.auteur)}</span><span>${cm.created_at?.slice(0,16).replace('T',' ')}</span></div>
    <div>${esc(cm.texte)}</div>
  </div>`).join('');
}

async function addComment(interId){
  const texte=gv('new-comment').trim();
  if(!texte)return;
  await API.addCommentaire(interId,{auteur:'Équipe SAV',texte});
  const comms=await API.commentaires(interId);
  $('commentaires-list').innerHTML=renderCommentaires(comms,interId);
  $('new-comment').value='';
  toast(TR('Commentaire ajouté'),'ti-message');
}

function renderHistorique(hist){
  if(!hist.length) return '<div style="font-size:13px;color:var(--text3)">'+TR("Aucune modification enregistrée")+'</div>';
  return hist.map(h=>`<div class="historique-row">
    <span style="color:var(--text3);min-width:120px">${h.created_at?.slice(0,16).replace('T',' ')}</span>
    <span style="font-weight:600;min-width:80px">${esc(h.auteur)}</span>
    <span style="color:var(--text2)"><b>${esc(h.champ)}</b>${h.ancienne_valeur?` : <span style="color:var(--danger)">${esc(h.ancienne_valeur)}</span> → `:'  '}<span style="color:var(--success)">${esc(h.nouvelle_valeur)}</span></span>
  </div>`).join('');
}

function toggleHistorique(id){
  const el=$('historique-list'),ch=$('hist-chevron');
  if(!el)return;
  const open=el.style.display==='none';
  el.style.display=open?'block':'none';
  if(ch)ch.className=`ti ${open?'ti-chevron-up':'ti-chevron-down'}`;
  if(open&&!el.dataset.loaded){API.historique(id).then(h=>{el.innerHTML=renderHistorique(h);el.dataset.loaded='1';});}
}

// ── PHOTOS ────────────────────────────────────────────────────────

function renderPhotoGallery(photos,interId){
  if(!photos.length) return '<div style="font-size:13px;color:var(--text3);margin-bottom:10px">'+TR("Aucune photo")+'</div>';
  const _full = x => x.url || ('/uploads/'+x.filename);
  const _thumb = x => x.url_thumb || ('/uploads/thumbs/'+(x.filename_thumb||x.filename));
  return `<div class="photo-grid">${photos.map((p,idx)=>`
    <div class="photo-thumb">
      <img src="${esc(_thumb(p))}" alt="${esc(p.legende||'Photo')}"
        onclick="openLightbox(${interId},${idx},[${photos.map(x=>`'${esc(_full(x))}'`).join(',')}])"
        onerror="this.src='${esc(_full(p))}'">
      <div class="photo-thumb-actions">
        <button class="photo-btn" onclick="editPhotoLegende(${interId},${p.id},'${esc(p.legende||'')}')"><i class="ti ti-pencil"></i></button>
        <button class="photo-btn danger" onclick="deletePhoto(${interId},${p.id})"><i class="ti ti-trash"></i></button>
      </div>
      ${p.legende?`<div class="photo-legende">${esc(p.legende)}</div>`:''}
    </div>`).join('')}</div>`;
}

async function handlePhotoFiles(files,interId){
  if(!files.length)return;
  const zone=$('photo-upload-zone');
  zone.innerHTML='<div style="text-align:center;padding:16px"><i class="ti ti-loader-2" style="font-size:23px"></i><div style="margin-top:5px;font-size:13px">Upload en cours…</div></div>';
  try{
    await API.uploadPhotos(interId,Array.from(files));
    const photos=await API.photos(interId);
    $('photo-gallery').innerHTML=renderPhotoGallery(photos,interId);
    zone.innerHTML=uploadZoneHTML(interId);
    toast(`${files.length} photo${files.length>1?'s':''} ajoutée${files.length>1?'s':''}`, 'ti-photo');
  }catch(e){zone.innerHTML=uploadZoneHTML(interId);toast(TR('Erreur upload : ')+e.message,'ti-alert-circle','var(--danger)');}
}
function handlePhotoDrop(e,interId){e.preventDefault();$('photo-upload-zone').classList.remove('drag-over');if(e.dataTransfer.files.length)handlePhotoFiles(e.dataTransfer.files,interId);}
function uploadZoneHTML(interId){return `<i class="ti ti-cloud-upload" style="font-size:27px;color:var(--text3);margin-bottom:6px"></i><div style="font-size:14px;color:var(--text2);margin-bottom:3px">${TR('Glisser-déposer des photos ici')}</div><div style="font-size:12px;color:var(--text3);margin-bottom:8px">JPEG, PNG, WEBP — 15 Mo max</div><label class="btn sm primary" style="cursor:pointer"><i class="ti ti-upload"></i>${TR("Choisir des fichiers")}<input type="file" accept="image/*" multiple style="display:none" onchange="handlePhotoFiles(this.files,${interId})"></label>`;}
async function deletePhoto(interId,photoId){if(!confirm(TR('Supprimer ?')))return;await API.deletePhoto(interId,photoId);const photos=await API.photos(interId);$('photo-gallery').innerHTML=renderPhotoGallery(photos,interId);toast(TR('Photo supprimée'),'ti-trash');}
async function editPhotoLegende(interId,photoId,cur){const l=prompt(TR('Légende :'),cur);if(l===null)return;await API.updatePhotoLegende(interId,photoId,l);const photos=await API.photos(interId);$('photo-gallery').innerHTML=renderPhotoGallery(photos,interId);}

let LB={filenames:[],idx:0};
function openLightbox(interId,idx,filenames){LB={filenames,idx};showLightbox();}
function showLightbox(){
  const fname=LB.filenames[LB.idx];
  document.getElementById('lightbox-overlay')?.remove();
  const el=document.createElement('div');el.id='lightbox-overlay';
  el.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.93);z-index:500;display:flex;flex-direction:column;align-items:center;justify-content:center;';
  el.innerHTML=`
    <button onclick="closeLightbox()" style="position:absolute;top:16px;right:20px;background:none;border:none;color:#fff;font-size:29px;cursor:pointer"><i class="ti ti-x"></i></button>
    <div style="position:absolute;top:16px;left:50%;transform:translateX(-50%);color:rgba(255,255,255,.5);font-size:13px">${LB.idx+1} / ${LB.filenames.length}</div>
    ${LB.idx>0?`<button onclick="lbNav(-1)" style="position:absolute;left:16px;background:rgba(255,255,255,.12);border:none;color:#fff;font-size:25px;padding:12px 16px;border-radius:8px;cursor:pointer"><i class="ti ti-chevron-left"></i></button>`:''}
    ${LB.idx<LB.filenames.length-1?`<button onclick="lbNav(1)" style="position:absolute;right:16px;background:rgba(255,255,255,.12);border:none;color:#fff;font-size:25px;padding:12px 16px;border-radius:8px;cursor:pointer"><i class="ti ti-chevron-right"></i></button>`:''}
    <img src="${esc(fname)}" style="max-width:90vw;max-height:82vh;object-fit:contain;border-radius:6px;">
    <a href="${esc(fname)}" download style="margin-top:12px;color:rgba(255,255,255,.6);font-size:13px;display:flex;align-items:center;gap:4px;text-decoration:none"><i class="ti ti-download"></i>${TR("Télécharger l'original")}</a>`;
  document.body.appendChild(el);
  el.addEventListener('click',e=>{if(e.target===el)closeLightbox();});
  document.addEventListener('keydown',lbKey);
}
function lbNav(d){LB.idx=Math.max(0,Math.min(LB.filenames.length-1,LB.idx+d));showLightbox();}
function closeLightbox(){document.getElementById('lightbox-overlay')?.remove();document.removeEventListener('keydown',lbKey);}
function lbKey(e){if(e.key==='ArrowRight')lbNav(1);if(e.key==='ArrowLeft')lbNav(-1);if(e.key==='Escape')closeLightbox();}

// ── MODALES CLIENTS ───────────────────────────────────────────────

// ── Contrôle d'adresse (Base Adresse Nationale) dans la fiche distributeur ──
function adrVerifHtml(v){
  if(!v||!v.statut) return '';
  if(v.statut==='ok') return '<span style="color:var(--success)"><i class="ti ti-circle-check"></i> '+esc(v.message||TR('Adresse vérifiée'))+'</span>';
  if(v.statut==='non_verifiee') return '<span style="color:var(--text3)"><i class="ti ti-help-circle"></i> '+esc(v.message||TR('Adresse non vérifiée'))+'</span>';
  var col = v.statut==='approx' ? 'var(--warning)' : 'var(--danger)';
  var sug = v.suggestion && v.suggestion.label ? ' <button type="button" class="btn sm" style="margin-left:6px" onclick="adrAppliquer(window._ADR_SUG)"><i class="ti ti-wand"></i> '+TR('Remplacer par')+' « '+esc(v.suggestion.label)+' »</button>' : '';
  if(v.suggestion) window._ADR_SUG = v.suggestion;
  return '<span style="color:'+col+'"><i class="ti ti-alert-triangle"></i> '+esc(v.message||'')+'</span>'+sug
    +(v.statut==='anomalie'?'<div style="color:var(--text3);font-size:12px;margin-top:2px">'+TR('La fiche peut être enregistrée quand même : un e-mail de contrôle sera envoyé.')+'</div>':'');
}
var _adrT=null, _adrS=null;
function adrVerifierPlusTard(){ clearTimeout(_adrT); _adrT=setTimeout(adrVerifier, 500); }
async function adrVerifier(){
  var el=document.getElementById('f-adr-verif'); if(!el) return null;
  var o={adresse:gv('f-adresse'),cp:gv('f-cp'),ville:gv('f-ville'),pays:gv('f-pays')};
  if(!o.adresse && !o.cp && !o.ville){ el.innerHTML=''; return null; }
  el.innerHTML='<span style="color:var(--text3)"><i class="ti ti-loader-2"></i> '+TR('Vérification de l\'adresse…')+'</span>';
  try{ var v=await API.verifierAdresse(o); el.innerHTML=adrVerifHtml(v); return v; }catch(e){ el.innerHTML=''; return null; }
}
function adrSuggerer(q){
  clearTimeout(_adrS);
  var drop=document.getElementById('f-adr-drop'); if(!drop) return;
  var pays=gv('f-pays'); if(pays && pays!=='France'){ drop.style.display='none'; return; }
  if(!q || q.trim().length<4){ drop.style.display='none'; return; }
  _adrS=setTimeout(async function(){
    try{
      var cp=gv('f-cp'); var r=await API.suggestionsAdresse(q+(cp&&q.indexOf(cp)<0?' '+cp:''));
      window._ADR_LIST=r||[];
      if(!r||!r.length){ drop.style.display='none'; return; }
      drop.innerHTML=r.map(function(a,i){ return '<div class="piece-option" onmousedown="event.preventDefault();adrAppliquer(window._ADR_LIST['+i+'])"><i class="ti ti-map-pin" style="color:var(--text3)"></i> '+esc(a.label)+'</div>'; }).join('');
      drop.style.display='block';
    }catch(_){ drop.style.display='none'; }
  }, 300);
}
function adrAppliquer(a){
  if(!a) return;
  if(a.adresse && document.getElementById('f-adresse')) document.getElementById('f-adresse').value=a.adresse;
  if(a.cp && document.getElementById('f-cp')) document.getElementById('f-cp').value=a.cp;
  if(a.ville && document.getElementById('f-ville')) document.getElementById('f-ville').value=a.ville;
  var drop=document.getElementById('f-adr-drop'); if(drop) drop.style.display='none';
  adrVerifier();
}
window.adrVerifierPlusTard=adrVerifierPlusTard; window.adrSuggerer=adrSuggerer; window.adrAppliquer=adrAppliquer;

function clientForm(d={}){return `<div class="grid-2">
  <div class="form-group"><label class="form-label">Nom *</label><input class="form-input" id="f-nom" value="${esc(d.nom||'')}"></div>
  <div class="form-group"><label class="form-label">Type</label><select class="form-input" id="f-type">${['Distributeur','Revendeur','Particulier'].map(t=>`<option ${d.type===t?'selected':''}>${t}</option>`).join('')}</select></div>
  <div class="form-group"><label class="form-label">Contact</label><input class="form-input" id="f-contact" value="${esc(d.contact||'')}"></div>
  <div class="form-group"><label class="form-label">Email</label><input class="form-input" id="f-email" value="${esc(d.email||'')}"></div>
  <div class="form-group"><label class="form-label">${TR('Téléphone')}</label><input class="form-input" id="f-tel" value="${esc(fmtTel(d.tel||''))}"></div>
  <div class="form-group"><label class="form-label">Portable</label><input class="form-input" id="f-portable" value="${esc(fmtTel(d.portable||''))}"></div>
  <div class="form-group" style="grid-column:1/-1;position:relative"><label class="form-label">Adresse</label><input class="form-input" id="f-adresse" autocomplete="off" placeholder="12 rue des Lilas" value="${esc(d.adresse||'')}" oninput="adrSuggerer(this.value)" onblur="setTimeout(function(){var x=document.getElementById('f-adr-drop');if(x)x.style.display='none';},180);adrVerifierPlusTard()">
    <div id="f-adr-drop" class="piece-dropdown" style="display:none"></div></div>
  <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR("Complément d'adresse")}</label><input class="form-input" id="f-adresse2" placeholder="${TR("Bâtiment B, ZI de la Plaine…")}" value="${esc(d.adresse2||'')}"></div>
  <div class="form-group"><label class="form-label">Code postal</label><input class="form-input" id="f-cp" placeholder="17000" value="${esc(d.cp||'')}" onchange="adrVerifierPlusTard()"></div>
  <div class="form-group"><label class="form-label">Ville</label><input class="form-input" id="f-ville" value="${esc(d.ville||'')}" onchange="adrVerifierPlusTard()"></div>
  <div class="form-group"><label class="form-label">Pays</label><select class="form-input" id="f-pays" onchange="adrVerifierPlusTard()">${optionsPays(d.pays||'France')}</select></div>
  <div id="f-adr-verif" style="grid-column:1/-1;font-size:13px;margin-top:-4px">${adrVerifHtml(d.adresse_verif?{statut:d.adresse_verif,message:d.adresse_verif_msg}:null)}</div>
  <div class="form-group"><label class="form-label">${TR('SIREN')} <span style="font-weight:400;color:var(--text3)">(9 ${TR('chiffres')})</span></label><input class="form-input mono" id="f-siren" value="${esc(d.siren||'')}" placeholder="123456789" oninput="majTvaDepuisSiren()"></div>
  <div class="form-group"><label class="form-label">${TR('SIRET')} <span style="font-weight:400;color:var(--text3)">(14 ${TR('chiffres')})</span></label><input class="form-input mono" id="f-siret" value="${esc(d.siret||'')}" placeholder="12345678900012" oninput="majTvaDepuisSiren()"></div>
  <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('N° TVA intracommunautaire')}</label><div style="display:flex;gap:8px"><input class="form-input mono" id="f-tva-intra" value="${esc(d.tva||'')}" placeholder="FR12123456789" style="flex:1"><button type="button" class="btn sm" onclick="majTvaDepuisSiren(true)" title="${TR('Calculer le numéro de TVA français à partir du SIREN')}"><i class="ti ti-calculator"></i> ${TR('Calculer')}</button></div></div>
  <div class="form-group"><label class="form-label">${TR('Réseau')}</label>
    <select class="form-input" id="f-reseau">
      <option value="">${TR('— Aucun —')}</option>
      ${[['base','De base'],['bastide','Bastide'],['providom','Providom'],['districlub','DistriClub Medical'],['negocies','Négociés'],['capvital','CAP Vital'],['lecarre','Le Carré Medical']].map(r=>`<option value="${r[0]}" ${d.reseau_carte===r[0]?'selected':''}>${r[1]}</option>`).join('')}
    </select>
  </div>
  <div class="form-group"><label class="form-label">${TR('Priorité')}</label>
    <select class="form-input" id="f-priorite">
      <option value="">${TR('— Aucune —')}</option>
      ${[['T1','T1 — Priorité absolue'],['T2','T2 — Priorité moyenne'],['T3','T3 — Priorité basse']].map(p=>`<option value="${p[0]}" ${d.priorite===p[0]?'selected':''}>${p[1]}</option>`).join('')}
    </select>
  </div>
  <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Options')}</label>
    <div style="display:flex;gap:22px;flex-wrap:wrap;font-size:14px">
      <label style="display:flex;align-items:center;gap:7px;cursor:pointer"><input type="checkbox" id="f-privileges" ${d.privileges?'checked':''}>${badgeOptionCarte('privileges',17)}${TR('Privilèges')}</label>
      <label style="display:flex;align-items:center;gap:7px;cursor:pointer"><input type="checkbox" id="f-avantages" ${d.avantages?'checked':''}>${badgeOptionCarte('avantages',17)}${TR('Avantage')}</label>
    </div>
  </div>
  <div class="form-group" style="grid-column:1/-1"><label class="form-label">Facturation</label>
    <select class="form-input" id="f-facturation-mode" onchange="toggleFacturation(this.value)">
      <option value="identique" ${!d.entite_facturation_id?'selected':''}>${TR('Identique (le distributeur se facture lui-même)')}</option>
      <option value="autre" ${d.entite_facturation_id?'selected':''}>${TR("Autre distributeur…")}</option>
    </select>
    <div id="f-entite-wrap" style="margin-top:8px;${d.entite_facturation_id?'':'display:none'}">
      <select class="form-input" id="f-entite">
        <option value="">${TR('— Choisir le distributeur facturé —')}</option>
        ${(window._clientsCache||[]).map(c=>`<option value="${c.id}" ${d.entite_facturation_id==c.id?'selected':''}>${esc(c.nom)}${c.ville?' — '+esc(c.ville):''}</option>`).join('')}
      </select>
    </div>
  </div>
  <div class="form-group" style="grid-column:1/-1">
    <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;border:0.5px solid var(--border-s);border-radius:var(--radius);cursor:pointer;background:${d.sur_carte?'rgba(34,197,94,.08)':'var(--surface)'}">
      <input type="checkbox" id="f-sur-carte" ${d.sur_carte?'checked':''} style="width:16px;height:16px;accent-color:#22c55e">
      <div style="flex:1"><div style="font-size:14px;font-weight:600;color:#16a34a">🗺️ Afficher sur la carte distributeurs</div>
      <div style="font-size:12px;color:var(--text2)">${TR('Le point est créé et positionné depuis la ville, avec le réseau choisi ci-dessus')}</div></div>
    </label>
  </div>
  <div class="form-group" style="grid-column:1/-1">
    <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;border:0.5px solid var(--border-s);border-radius:var(--radius);cursor:pointer;background:${d.public_site?'rgba(217,119,6,.08)':'var(--surface)'}">
      <input type="checkbox" id="f-public-site" ${d.public_site?'checked':''} style="width:16px;height:16px;accent-color:#d97706">
      <div style="flex:1"><div style="font-size:14px;font-weight:600;color:#b45309">🌐 Visible sur le site public (eloflex.fr)</div>
      <div style="font-size:12px;color:var(--text2)">${TR('Ce distributeur apparaîtra sur la carte publique du site (nom, adresse, téléphone uniquement). Nécessite une adresse et un positionnement.')}</div></div>
    </label>
  </div>
  <div class="form-group" style="grid-column:1/-1">
    <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;border:0.5px solid var(--border-s);border-radius:var(--radius);cursor:pointer;background:${d.edi?'rgba(46,124,246,.08)':'var(--surface)'}">
      <input type="checkbox" id="f-edi" ${d.edi?'checked':''} style="width:16px;height:16px;accent-color:var(--accent)">
      <div><div style="font-size:14px;font-weight:600;color:var(--accent)">${TR('💳 EDI — Prélèvement automatique')}</div>
      <div style="font-size:12px;color:var(--text2)">${TR('Ce distributeur règle ses factures par prélèvement EDI')}</div></div>
    </label>
  </div>
</div>`;}
// Cache léger des clients (id/nom/ville) pour le sélecteur « Facturer à » de la fiche
// Cache léger des fiches clients (listes déroulantes, recherches). Rechargé si force=true ou après
// création / modification / suppression d'une fiche (sinon un nouveau distributeur restait introuvable
// dans les recherches — ex. contrat-cadre — jusqu'au rechargement de la page).
async function ensureClientsCache(force){ if(force || !window._clientsCache){ try{ const cs = await API.clients(); window._clientsCache = (cs||[]).map(c=>({id:c.id,nom:c.nom,ville:c.ville,type:c.type,email:c.email})); }catch(e){ if(!window._clientsCache) window._clientsCache=[]; } } }
window.ensureClientsCache = ensureClientsCache;
// N° de TVA intracommunautaire français déduit du SIREN : FR + clé ((12 + 3 × (SIREN mod 97)) mod 97) + SIREN
function tvaFrDepuisSiren(siren){ siren=String(siren||'').replace(/\D/g,''); if(siren.length!==9) return ''; const cle=(12+3*(Number(siren)%97))%97; return 'FR'+String(cle).padStart(2,'0')+siren; }
function majTvaDepuisSiren(force){
  let siren=(gv('f-siren')||'').replace(/\D/g,''); const siret=(gv('f-siret')||'').replace(/\D/g,'');
  if(!siren && siret.length===14){ siren=siret.slice(0,9); const e=document.getElementById('f-siren'); if(e) e.value=siren; }
  const t=document.getElementById('f-tva-intra'); if(!t) return;
  const pays=gv('f-pays')||'France';
  if(siren.length===9 && (force || !t.value.trim()) && /france/i.test(pays)) t.value=tvaFrDepuisSiren(siren);
  else if(force && siren.length!==9) toast(TR('Saisis d’abord un SIREN à 9 chiffres'),'ti-alert-circle','var(--warning)');
}
window.majTvaDepuisSiren = majTvaDepuisSiren;
function toggleFacturation(mode){ const w=document.getElementById('f-entite-wrap'); if(w) w.style.display=(mode==='autre')?'':'none'; }
window.toggleFacturation = toggleFacturation;
async function modalNewClient(){await ensureClientsCache();showModal(`<div class="modal-header"><i class="ti ti-user-plus" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Nouveau client')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div><div class="modal-body">${clientForm()}</div><div class="modal-footer"><button class="btn" onclick="closeModal()">${t('btn_annuler')}</button><button class="btn primary" onclick="saveClient()"><i class="ti ti-check"></i>${t('btn_enregistrer')}</button></div>`);}
async function modalEditClient(id){const cl=await API.client(id);await ensureClientsCache();showModal(`<div class="modal-header"><i class="ti ti-edit" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Modifier client')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div><div class="modal-body">${clientForm(cl)}</div><div class="modal-footer"><button class="btn danger" onclick="deleteClient(${id})"><i class="ti ti-trash"></i></button><button class="btn" onclick="closeModal()">${t('btn_annuler')}</button><button class="btn primary" onclick="saveClient(${id})"><i class="ti ti-check"></i>${t('btn_enregistrer')}</button></div>`);}
async function saveClient(id){
  const surCarte = !!document.getElementById('f-sur-carte')?.checked;
  // Réseau désormais indépendant de la carte ; si affiché sur carte sans réseau choisi, défaut 'base'
  let reseau = gv('f-reseau') || null;
  if (surCarte && !reseau) reseau = 'base';
  const data = {
    nom: gv('f-nom'), type: gv('f-type'), contact: gv('f-contact'),
    email: gv('f-email'), tel: gv('f-tel'), portable: gv('f-portable'),
    adresse: gv('f-adresse'), adresse2: gv('f-adresse2'),
    cp: gv('f-cp'), ville: gv('f-ville'), pays: gv('f-pays'),
    edi: !!document.getElementById('f-edi')?.checked,
    sur_carte: surCarte,
    public_site: !!document.getElementById('f-public-site')?.checked,
    priorite: gv('f-priorite') || null,
    privileges: !!document.getElementById('f-privileges')?.checked,
    avantages: !!document.getElementById('f-avantages')?.checked,
    reseau_carte: reseau,
    siren: (gv('f-siren')||'').replace(/\s+/g,'') || null,
    siret: (gv('f-siret')||'').replace(/\s+/g,'') || null,
    tva: (gv('f-tva-intra')||'').replace(/\s+/g,'').toUpperCase() || null
  };
  if (data.siren && !/^\d{9}$/.test(data.siren)) { alert(TR('Le SIREN doit comporter 9 chiffres.')); return; }
  if (data.siret && !/^\d{14}$/.test(data.siret)) { alert(TR('Le SIRET doit comporter 14 chiffres.')); return; }
  if (data.siret && !data.siren) data.siren = data.siret.slice(0,9);
  // Facturation : Identique (=null) ou Autre (id d'un distributeur existant)
  const factEl = document.getElementById('f-facturation-mode');
  if (factEl) {
    if (factEl.value === 'autre') {
      const eid = gv('f-entite');
      if (!eid) { alert(TR('Sélectionnez le distributeur à facturer, ou choisissez « Identique ».')); return; }
      data.entite_facturation_id = parseInt(eid);
    } else {
      data.entite_facturation_id = null;
    }
  }
  if(!data.nom){ alert(TR('Nom requis')); return; }
  if(surCarte && !data.ville && !data.cp){ alert(TR('Renseignez au moins le code postal ou la ville : ils servent à positionner le point sur la carte.')); return; }
  try{
    const r = id ? await API.updateClient(id, data) : await API.createClient(data);
    toast(id ? 'Client mis à jour' : 'Client créé');
    if (r && r.adresse_verif && r.adresse_verif.statut==='anomalie') {
      setTimeout(function(){ alert(TR('Fiche enregistrée, mais l\'adresse semble incorrecte :\n') + (r.adresse_verif.message||'') + (r.adresse_verif.suggestion&&r.adresse_verif.suggestion.label ? '\n\n'+TR('Suggestion : ')+r.adresse_verif.suggestion.label : '') + '\n\n'+TR('Un e-mail de contrôle a été envoyé.')); }, 300);
    }
    // Retour du positionnement sur la carte
    if (surCarte && r && r.carte && !r.carte.ok) {
      setTimeout(function(){ alert(TR('Client enregistré, mais non placé sur la carte :\n') + (r.carte.reason || 'raison inconnue') + '\n\nVous pouvez le positionner manuellement depuis la carte.'); }, 400);
    } else if (surCarte && r && r.carte && r.carte.action === 'cree') {
      setTimeout(function(){ toast(TR('Placé sur la carte'), 'ti-map-pin', 'var(--success)'); }, 600);
    }
    window._clientsCache = null;
    closeModal(); render();
  }catch(e){ alert(e.message); }
}
async function deleteClient(id){if(!confirm(t('confirm_suppr_client')))return;try{await API.deleteClient(id);}catch(e){alert(e.message);return;}window._clientsCache=null;toast(t('msg_supprime'),'ti-trash');closeModal();setView('clients');}

async function modalPortail(id,token){
  const base=window.location.origin;
  const url=token?`${base}/portail.html?token=${token}`:'Non disponible';
  showModal(`<div class="modal-header"><i class="ti ti-link" style="font-size:19px;color:var(--accent)"></i><h2>${TR("Lien portail client")}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="font-size:14px;color:var(--text2);margin-bottom:12px">${TR("Ce lien permet au client de suivre ses interventions en lecture seule, sans accès à l'administration.")}</p>
      <div class="portail-link"><i class="ti ti-external-link"></i><span id="portail-url">${esc(url)}</span></div>
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="btn primary" onclick="navigator.clipboard.writeText('${esc(url)}');toast(TR('Lien copié'),'ti-copy')"><i class="ti ti-copy"></i>${TR("Copier")}</button>
        <button class="btn" onclick="regenererToken(${id})"><i class="ti ti-refresh"></i>${TR('Régénérer le lien')}</button>
      </div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Fermer')}</button></div>`);}

async function regenererToken(id){if(!confirm(TR('Régénérer invalide l\'ancien lien. Continuer ?')))return;const r=await API.regenererToken(id);const base=window.location.origin;const url=`${base}/portail.html?token=${r.token}`;$('portail-url').textContent=url;toast(TR('Lien régénéré'),'ti-refresh');}

// ── MODALES FAUTEUILS ─────────────────────────────────────────────

function fauteuilForm(d={}, clients=null){const mods=['Modèle L','Modèle L2','Modèle R','Modèle F','Modèle P','Modèle D2','Modèle X','Modèle H','Modèle C3','Modèle C','Modèle K','Modèle H2','Modèle S1'];
  const selDistrib = Array.isArray(clients) ? `<div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Distributeur')}</label><select class="form-input" id="f-client">${clients.map(c=>`<option value="${c.id}" ${d.client_id===c.id?'selected':''}>${esc(c.nom)}</option>`).join('')}</select></div>` : '';
  return `<div class="grid-2">
  ${selDistrib}
  <div class="form-group"><label class="form-label">${TR('Modèle *')}</label><select class="form-input" id="f-modele">${mods.map(m=>`<option ${d.modele===m?'selected':''}>${m}</option>`).join('')}</select></div>
  <div class="form-group"><label class="form-label">${TR('N° de série *')}</label><input class="form-input" id="f-serie" value="${esc(d.serie||'')}"></div>
  <div class="form-group"><label class="form-label">${TR('Année')}</label><input class="form-input" id="f-annee" type="number" value="${d.annee||new Date().getFullYear()}"></div>
  <div class="form-group"><label class="form-label">Couleur</label><input class="form-input" id="f-couleur" value="${esc(d.couleur||'')}"></div>
  <div class="form-group"><label class="form-label">Date d'achat</label><input class="form-input" id="f-dateachat" type="date" value="${d.date_achat||''}"></div>
  <div class="form-group"><label class="form-label">${TR('Durée garantie (mois)')}</label><input class="form-input" id="f-garduree" type="number" min="0" value="${d.duree_garantie_mois||24}"></div>
  <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR("N° facture VosFactures")}</label><input class="form-input" id="f-facture" value="${esc(d.num_facture||'')}"></div>
</div>
<div class="form-group"><label class="form-label">Notes</label><textarea class="form-input" id="f-notes">${esc(d.notes||'')}</textarea></div>`;}
function modalNewFauteuil(clientId){showModal(`<div class="modal-header"><i class="ti ti-wheelchair" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Nouveau fauteuil')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div><div class="modal-body">${fauteuilForm()}</div><div class="modal-footer"><button class="btn" onclick="closeModal()">${t('btn_annuler')}</button><button class="btn primary" onclick="saveFauteuil(null,${clientId})"><i class="ti ti-check"></i>${t('btn_enregistrer')}</button></div>`);}
async function modalEditFauteuil(id){const [f,clients]=await Promise.all([API.fauteuil(id),API.clients()]);showModal(`<div class="modal-header"><i class="ti ti-edit" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Modifier fauteuil')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div><div class="modal-body">${fauteuilForm(f,clients)}</div><div class="modal-footer"><button class="btn danger" onclick="deleteFauteuil(${id},${f.client_id})"><i class="ti ti-trash"></i></button><button class="btn" onclick="closeModal()">${t('btn_annuler')}</button><button class="btn primary" onclick="saveFauteuil(${id})"><i class="ti ti-check"></i>${t('btn_enregistrer')}</button></div>`);}
async function saveFauteuil(id,clientId){const selClient=gv('f-client');const data={client_id:selClient?parseInt(selClient):clientId,modele:gv('f-modele'),serie:gv('f-serie'),annee:parseInt(gv('f-annee')),couleur:gv('f-couleur'),date_achat:gv('f-dateachat'),duree_garantie_mois:parseInt(gv('f-garduree'))||24,num_facture:gv('f-facture'),notes:gv('f-notes')};if(!data.serie){alert(TR('N° de série requis'));return;}try{if(id)await API.updateFauteuil(id,data);else await API.createFauteuil(data);toast(id?'Fauteuil mis à jour':'Fauteuil créé');closeModal();render();}catch(e){alert(e.message);}}
async function deleteFauteuil(id,clientId){if(!confirm(t('confirm_suppr_fauteuil')))return;await API.deleteFauteuil(id);toast(t('msg_supprime'),'ti-trash');closeModal();setView('client',{clientId});}

// ── MODALES INTERVENTIONS ─────────────────────────────────────────

async function modalNewIntervention(fauteuilId,clientId){
  TMP_PRODUITS=[];
  const[clients,fauts]=await Promise.all([API.clients(),fauteuilId?API.fauteuils(clientId||null):Promise.resolve([])]);
  if(!CACHE.catalogue.length) CACHE.catalogue=await API.catalogue();
  TMP_CLIENTS=clients;
  showModal(interForm(null,clients,fauts,fauteuilId,clientId));
  renderProduitsForm();
  // Pré-remplir le fauteuil si fourni via la recherche rapide
  if(fauteuilId){
    const f=fauts.find(ff=>ff.id===fauteuilId);
    if(f) selectFauteuilInter(f.id,f.modele||'',f.serie||'',f.client_id,f.client_nom||'');
  }
}
async function modalEditIntervention(id){
  const i=await API.intervention(id);
  TMP_PRODUITS=JSON.parse(JSON.stringify(i.produits||[]));
  const fauteuil=await API.fauteuil(i.fauteuil_id).catch(()=>null);
  const fauteuilClientId=fauteuil?.client_id;
  const[clients,fauts]=await Promise.all([API.clients(),API.fauteuils(fauteuilClientId||i.client_id)]);
  if(!CACHE.catalogue.length) CACHE.catalogue=await API.catalogue();
  TMP_CLIENTS=clients;
  closeModal();
  setTimeout(()=>{showModal(interForm(i,clients,fauts,i.fauteuil_id,i.client_id,fauteuilClientId));renderProduitsForm();},50);
}

function interForm(i,clients,fauteuils,fauteuilId,clientId,fauteuilClientId){const d=i||{};const autreDistrib=clientId&&fauteuilClientId&&clientId!==fauteuilClientId;return `
  <div class="modal-header"><i class="ti ti-tool" style="font-size:19px;color:var(--accent)"></i><h2>${i?(i.num_sav?esc(i.num_sav):'#'+i.id):t('inter_nouvelle')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
  <div class="modal-body" style="max-height:74vh;overflow-y:auto">
    <div class="grid-2">
      <!-- FAUTEUIL — recherche libre dans toute la base -->
      <div class="form-group" style="grid-column:1/-1">
        <label class="form-label" style="display:flex;justify-content:space-between;align-items:center">
          <span>${TR('Fauteuil *')} <span style="font-size:12px;color:var(--text3);font-weight:400">${TR('(série, modèle ou distributeur)')}</span></span>
          <button type="button" class="btn sm" style="font-size:11px;padding:2px 7px" onclick="toggleNewFauteuilInline()"><i class="ti ti-plus"></i>${TR('Créer')}</button>
        </label>
        <div style="position:relative">
          <input class="form-input" id="f-serie-search" autocomplete="off"
            placeholder="${t('qs_type_serie')||'Taper n° de série, modèle ou distributeur…'}"
            value="${(()=>{const f=fauteuils.find(f=>f.id===(fauteuilId||d.fauteuil_id));return f?esc(f.modele+' — '+f.serie):'';})()}"
            oninput="searchFauteuilInter(this.value)"
            onfocus="if(this.value.length>=2)searchFauteuilInter(this.value)"
            onblur="setTimeout(()=>{const dd=document.getElementById('fauteuil-inter-drop');if(dd)dd.style.display='none'},150)">
          <input type="hidden" id="f-fauteuil" value="${fauteuilId||d.fauteuil_id||''}">
          <div id="fauteuil-inter-drop" class="piece-dropdown" style="display:none"></div>
        </div>
        <!-- Création inline -->
        <div id="new-fauteuil-inline" style="display:none;background:var(--bg);border-radius:var(--radius);padding:10px;margin-top:8px;border:1px dashed var(--border-s)">
          <div style="font-size:12px;font-weight:700;color:var(--text2);margin-bottom:8px;text-transform:uppercase;letter-spacing:.4px">${TR('Nouveau fauteuil')}</div>
          <div class="grid-2" style="gap:6px">
            <div class="form-group" style="margin-bottom:4px"><label class="form-label">${TR('Modèle *')}</label>
              <select class="form-input" id="nf-modele">${['Eloflex L','Eloflex F','Eloflex D2','Eloflex X','Eloflex P','Eloflex H','Eloflex C','Eloflex C3','Eloflex K','Eloflex R','Eloflex S1','Eloflex M+'].map(m=>`<option>${m}</option>`).join('')}</select>
            </div>
            <div class="form-group" style="margin-bottom:4px">
              <label class="form-label" style="display:flex;justify-content:space-between;align-items:center">
                <span>${TR('N° de série *')}</span>
                <label style="display:flex;align-items:center;gap:4px;font-weight:400;font-size:12px;cursor:pointer">
                  <input type="checkbox" id="nf-serie-absent" onchange="toggleSerieAbsent(this.checked)">Numéro absent
                </label>
              </label>
              <input class="form-input mono" id="nf-serie" placeholder="ex: A06L2502011042">
              <div id="nf-serie-absent-msg" style="display:none;font-size:12px;color:var(--warning);margin-top:3px"><i class="ti ti-alert-triangle" style="font-size:12px"></i> ${TR('Numéro temporaire généré automatiquement')}</div>
            </div>
            <div class="form-group" style="margin-bottom:4px"><label class="form-label">Date d'achat</label><input class="form-input" id="nf-dateachat" type="date"></div>
            <div class="form-group" style="margin-bottom:4px"><label class="form-label">${TR('Durée garantie (mois)')}</label><input class="form-input" id="nf-garduree" type="number" value="24"></div>
          </div>
          <div style="display:flex;gap:6px;margin-top:4px">
            <button type="button" class="btn sm primary" onclick="createFauteuilInline()"><i class="ti ti-check"></i>${TR('Créer et sélectionner')}</button>
            <button type="button" class="btn sm" onclick="toggleNewFauteuilInline()">${t('btn_annuler')}</button>
          </div>
        </div>
      </div>

      <!-- DISTRIBUTEUR — avec option "autre distributeur" -->
      <div class="form-group" style="grid-column:1/-1">
        <label class="form-label" style="display:flex;justify-content:space-between;align-items:center">
          <span>${TR('Distributeur')}</span>
          <label style="display:flex;align-items:center;gap:5px;font-weight:400;font-size:12px;cursor:pointer">
            <input type="checkbox" id="f-autre-distrib" ${autreDistrib?"checked":""} onchange="toggleAutreDistrib(this.checked)">
            <span>${TR("Intervention chez un autre distributeur")}</span>
          </label>
        </label>
        <!-- Champ affiché par défaut : distributeur du fauteuil (lecture seule si pas coché) -->
        <div id="distrib-readonly" style="display:${autreDistrib?'none':'flex'};align-items:center;gap:8px;padding:8px 10px;background:var(--bg);border-radius:var(--radius);font-size:14px;border:1px solid var(--border)">
          <i class="ti ti-users" style="color:var(--text3)"></i>
          <span id="distrib-readonly-nom">${esc(clients.find(c=>c.id===(clientId||d.client_id))?.nom||'— sera renseigné depuis le fauteuil —')}</span>
          <input type="hidden" id="f-client" value="${clientId||d.client_id||''}">
        </div>
        <!-- Champ de recherche : visible si "autre distributeur" coché -->
        <div id="distrib-search-wrap" style="display:${autreDistrib?'block':'none'};position:relative">
          <input class="form-input" id="f-client-search" autocomplete="off"
            placeholder="${TR("Rechercher le distributeur…")}"
            value="${autreDistrib ? esc(clients.find(c=>c.id===clientId)?.nom||'') : ''}"
            oninput="document.getElementById('f-client').value='';searchClients(this.value,TMP_CLIENTS)"
            onfocus="searchClients(this.value,TMP_CLIENTS)"
            onblur="setTimeout(()=>{const dr=document.getElementById('client-drop');if(dr)dr.style.display='none'},150)">
          <div id="client-drop" class="piece-dropdown" style="display:none"></div>
        </div>
        <div style="font-size:12px;color:var(--text3);margin-top:4px">
          Cochez si le fauteuil est en intervention chez un distributeur différent de son propriétaire (démo, revente, SAV tiers…)
        </div>
      </div>
      <div class="form-group"><label class="form-label">${t('col_date')}</label><input class="form-input" id="f-date" type="date" value="${d.date||new Date().toISOString().split('T')[0]}"></div>
      <div class="form-group"><label class="form-label">N° SAV</label><input class="form-input mono" id="f-num-sav" placeholder="ex: SAV-2026-001" value="${esc(d.num_sav||'')}"></div>
      <div class="form-group"><label class="form-label">${t('col_type')}</label><select class="form-input" id="f-type">${['Réparation','Maintenance','Diagnostic','Échange standard'].map((v,idx)=>`<option value="${v}" ${d.type===v?'selected':''}>${t('inter_types')[idx]}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">${t('col_statut')}</label><select class="form-input" id="f-statut">${[['Ouvert','inter_statut_ouvert'],['En attente','inter_statut_attente'],['Fermé','inter_statut_ferme'],['Facturé','inter_statut_facture']].map(([v,k])=>`<option value="${v}" ${d.statut===v?'selected':''}>${t(k)}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">${t('col_technicien')}</label><input class="form-input" id="f-tech" value="${esc(d.technicien||'Brice')}"></div>
    </div>
    <div class="form-group"><label class="form-label">${t('col_garantie')}</label>
      <div style="display:flex;gap:12px;margin-top:4px">
        <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:13px"><input type="radio" name="garantie" value="1" ${!i||i.garantie?'checked':''}> <span class="badge g">${t('inter_sous_garantie')}</span></label>
        <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:13px"><input type="radio" name="garantie" value="0" ${i&&!i.garantie?'checked':''}> <span class="badge hg">${t('inter_hors_garantie')}</span></label>
      </div>
    </div>
    <div class="form-group"><label class="form-label">${t('inter_desc')}</label><textarea class="form-input" id="f-desc">${esc(d.description||'')}</textarea></div>
    <div class="form-group"><label class="form-label">${t('intervention_realisee')}</label><textarea class="form-input" id="f-notes" style="min-height:52px">${esc(d.notes||'')}</textarea></div>
    <div class="divider"></div>
    <div class="section-title"><i class="ti ti-box"></i>${t('inter_pieces')}</div>
    <div id="produits-list" style="margin-bottom:8px"></div>
    <button class="btn sm" onclick="addProduitRow()"><i class="ti ti-plus"></i>${t('inter_add_piece')}</button>
    <div class="divider"></div>
    <div class="section-title"><i class="ti ti-send"></i>${t('inter_expedition')}</div>
    <div class="tracking-block"><div class="grid-2">
      <div class="form-group" style="margin-bottom:0"><label class="form-label">${t('col_transporteur')}</label><select class="form-input" id="f-env-trans"><option value="">${t('select_aucun')}</option><option ${d.envoi_transporteur==='La Poste'?'selected':''}>La Poste</option><option ${d.envoi_transporteur==='Chronopost'?'selected':''}>Chronopost</option></select></div>
      <div class="form-group" style="margin-bottom:0"><label class="form-label">${t('col_date')}</label><input class="form-input" id="f-env-date" type="date" value="${d.envoi_date||''}"></div>
      <div class="form-group" style="margin-bottom:0;grid-column:1/-1"><label class="form-label">${t('col_suivi')}</label><input class="form-input" id="f-env-num" value="${esc(d.envoi_numero||'')}"></div>
    </div></div>
    <div class="section-title" style="margin-top:4px"><i class="ti ti-arrow-back-up"></i>${t('inter_retour')}</div>
    <div class="tracking-block"><div class="grid-2">
      <div class="form-group" style="margin-bottom:0"><label class="form-label">${t('col_transporteur')}</label><select class="form-input" id="f-ret-trans"><option value="">${t('select_aucun')}</option><option ${d.retour_transporteur==='La Poste'?'selected':''}>La Poste</option><option ${d.retour_transporteur==='Chronopost'?'selected':''}>Chronopost</option></select></div>
      <div class="form-group" style="margin-bottom:0"><label class="form-label">${t('col_date')}</label><input class="form-input" id="f-ret-date" type="date" value="${d.retour_date||''}"></div>
      <div class="form-group" style="margin-bottom:0;grid-column:1/-1"><label class="form-label">${TR("N° de suivi retour")}</label><input class="form-input" id="f-ret-num" value="${esc(d.retour_numero||'')}"></div>
    </div></div>
    <div class="divider"></div>
    <div class="section-title"><i class="ti ti-receipt"></i>Lien VosFactures</div>
    <div class="form-group" style="margin-bottom:4px">
      <label class="form-label">${TR("N° bordereau / bon de livraison VosFactures")}</label>
      <input class="form-input mono" id="f-bordereau" placeholder="ex: BL-2026-0042" value="${esc(d.num_bordereau_vf||'')}">
      <div style="font-size:12px;color:var(--text3);margin-top:3px">${TR("Permet d'accéder directement au document dans VosFactures depuis la fiche intervention.")}</div>
    </div>
  </div>
  <div class="modal-footer">
    ${i?`<button class="btn danger" onclick="if(confirm(TR('Supprimer ?')))API.deleteIntervention(${i.id}).then(()=>{closeModal();render();toast(t('msg_supprime'),'ti-trash');})"><i class="ti ti-trash"></i></button>`:''}
    <button class="btn" onclick="closeModal()">${t('btn_annuler')}</button>
    <button class="btn primary" onclick="saveIntervention(${i?i.id:'null'})"><i class="ti ti-check"></i>${i?'Mettre à jour':'Enregistrer'}</button>
  </div>`;}

async function refreshFauteuilSelect(){const cid=parseInt(gv('f-client'));const list=cid?await API.fauteuils(cid):await API.fauteuils();$('f-fauteuil').innerHTML=list.map(f=>`<option value="${f.id}">${esc(f.modele)} – ${esc(f.serie)}</option>`).join('');}
function addProduitRow(){
  TMP_PRODUITS.push({ref:'',designation:'',qte:1,pxht:0});
  renderProduitsForm();
  setTimeout(()=>{const inputs=document.querySelectorAll('.piece-search');if(inputs.length)inputs[inputs.length-1].focus();},50);
}
function removeProduit(i){TMP_PRODUITS.splice(i,1);renderProduitsForm();}
function selectPieceResult(idx,resultIdx){
  const p=(window._PIECE_RESULTS&&window._PIECE_RESULTS[idx])?window._PIECE_RESULTS[idx][resultIdx]:null;
  if(!p) return;
  TMP_PRODUITS[idx]={...TMP_PRODUITS[idx],ref:p.ref||'',designation:p.designation||'',pxht:parseFloat(p.pxht||0)};
  renderProduitsForm();
  setTimeout(()=>{const q=document.querySelectorAll('.piece-qte');if(q[idx])q[idx].focus();},50);
}
function selectCatalogueByItem(idx,item){
  TMP_PRODUITS[idx]={...TMP_PRODUITS[idx],ref:item.ref,designation:item.designation,pxht:parseFloat(item.pxht||0)};
  renderProduitsForm();
  setTimeout(()=>{const q=document.querySelectorAll('.piece-qte');if(q[idx])q[idx].focus();},50);
}
function searchPieces(idx,q){
  const drop=document.getElementById('piece-drop-'+idx);if(!drop)return;
  const query=q.toLowerCase().trim();
  if(!query){drop.style.display='none';return;}
  const results=CACHE.catalogue.filter(p=>
    p.designation.toLowerCase().includes(query)||
    (p.ref&&p.ref.toLowerCase().includes(query))||
    (p.ref_fournisseur&&p.ref_fournisseur.toLowerCase().includes(query))
  ).slice(0,12);
  if(!results.length){drop.style.display='none';return;}
  // Stocker les résultats dans une variable globale pour éviter les problèmes d'échappement
  window._PIECE_RESULTS = window._PIECE_RESULTS || {};
  window._PIECE_RESULTS[idx] = results;
  drop.innerHTML=results.map((p,ri)=>`<div class="piece-option" onmousedown="event.preventDefault();selectPieceResult(${idx},${ri})">
    <div style="font-size:13px;font-weight:600">${esc(p.designation)}</div>
    <div style="font-size:12px;color:var(--text3);display:flex;gap:8px"><span class="mono">${esc(p.ref)}</span><span style="margin-left:auto">${parseFloat(p.pxht||0).toFixed(2)} €</span></div>
  </div>`).join('');
  drop.style.display='block';
}
function renderProduitsForm(){
  const el=$('produits-list');if(!el)return;
  if(!TMP_PRODUITS.length){el.innerHTML='<div style="font-size:13px;color:var(--text3)">'+TR("Aucune pièce")+'</div>';return;}
  el.innerHTML=TMP_PRODUITS.map((p,i)=>`
    <div style="display:grid;grid-template-columns:2fr 0.8fr 0.5fr 0.7fr auto;gap:5px;align-items:start;margin-bottom:8px">
      <div>
        ${i===0?`<div class="form-label">${t('col_designation_court')||'Désignation'}</div>`:''}
        <div style="position:relative">
          <input class="form-input piece-search" style="font-size:13px" placeholder="${t('cat_search_placeholder')||'Taper nom ou référence…'}"
            value="${esc(p.designation)}"
            oninput="TMP_PRODUITS[${i}].designation=this.value;searchPieces(${i},this.value)"
            onfocus="searchPieces(${i},this.value)"
            onblur="setTimeout(()=>{const d=document.getElementById('piece-drop-${i}');if(d)d.style.display='none'},150)">
          <div id="piece-drop-${i}" class="piece-dropdown" style="display:none"></div>
        </div>
      </div>
      <div>${i===0?'<div class="form-label">'+TR("Réf")+'</div>':''}<input class="form-input mono" style="font-size:12px" value="${esc(p.ref)}" oninput="TMP_PRODUITS[${i}].ref=this.value"></div>
      <div>${i===0?`<div class="form-label">${t('col_qte')||'Qté'}</div>`:''}<input class="form-input piece-qte" type="number" min="1" value="${p.qte}" oninput="TMP_PRODUITS[${i}].qte=parseInt(this.value)||1"></div>
      <div>${i===0?'<div class="form-label">PU HT</div>':''}<input class="form-input" type="number" step="0.01" value="${parseFloat(p.pxht||0).toFixed(2)}" oninput="TMP_PRODUITS[${i}].pxht=parseFloat(this.value)||0"></div>
      <div style="${i===0?'padding-top:18px':''}"><button class="btn sm danger" onclick="removeProduit(${i})"><i class="ti ti-x"></i></button></div>
    </div>`).join('');
}

// ── Bascule SAV <-> commande ─────────────────────────────────────
async function basculerSAVversCommande(id){
  try{
    const r = await API.basculerSAVenCommande(id);
    if(r && r.commande_id){
      toast(r.existant?'Commande liée déjà existante':'Commande « SAV facturé » créée','ti-clipboard-check','var(--success)');
      closeModal(); setView('commandes'); setTimeout(()=>modalCommande(r.commande_id), 250);
    } else alert((r&&r.error)||'Échec de la bascule');
  }catch(e){ alert(e.message); }
}
window.basculerSAVversCommande = basculerSAVversCommande;
async function ouvrirCommandeLiee(cid){ closeModal(); setView('commandes'); setTimeout(()=>modalCommande(cid), 250); }
window.ouvrirCommandeLiee = ouvrirCommandeLiee;
async function basculerCommandeVersSAV(id){
  try{
    const r = await API.basculerCommandeenSAV(id);
    if(r && r.intervention_id){
      toast(r.existant?'SAV lié déjà existant':'SAV créé depuis la commande','ti-tool','var(--success)');
      closeModal(); setView('interventions'); setTimeout(()=>viewIntervention(r.intervention_id), 250);
    } else alert((r&&r.error)||'Échec de la bascule');
  }catch(e){ alert(e.message); }
}
window.basculerCommandeVersSAV = basculerCommandeVersSAV;
async function ouvrirInterventionLiee(iid){ closeModal(); setView('interventions'); setTimeout(()=>viewIntervention(iid), 250); }
window.ouvrirInterventionLiee = ouvrirInterventionLiee;

async function saveIntervention(id){
  const data={fauteuil_id:parseInt(gv('f-fauteuil')),client_id:parseInt(gv('f-client')),num_sav:gv('f-num-sav')||undefined,date:gv('f-date'),type:gv('f-type'),statut:gv('f-statut'),technicien:gv('f-tech'),garantie:document.querySelector('input[name="garantie"]:checked')?.value==='1',description:gv('f-desc'),notes:gv('f-notes'),envoi_transporteur:gv('f-env-trans'),envoi_numero:gv('f-env-num'),envoi_date:gv('f-env-date'),retour_transporteur:gv('f-ret-trans'),retour_numero:gv('f-ret-num'),retour_date:gv('f-ret-date'),num_bordereau_vf:gv('f-bordereau')||undefined,produits:TMP_PRODUITS};
  if(!data.fauteuil_id||!data.date){alert(TR('Fauteuil et date requis'));return;}
  try{if(id)await API.updateIntervention(id,data);else await API.createIntervention(data);TMP_PRODUITS=[];toast(id?'Intervention mise à jour':'Intervention créée');closeModal();render();refreshBadges();}catch(e){alert(e.message);}
}

// ── MODALES CATALOGUE ─────────────────────────────────────────────

async function modalPiece(id){
  const p=id?CACHE.catalogue.find(x=>x.id===id)||await API.catalogue('',false,'1').then(l=>l.find(x=>x.id===id)):null;
  _PIECE_IMG=undefined;   // état image : inchangée par défaut
  showModal(`<div class="modal-header"><i class="ti ti-box" style="font-size:19px;color:var(--accent)"></i><h2>${id?'Modifier pièce':'Nouvelle pièce'}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div style="display:flex;gap:14px;align-items:flex-start;margin-bottom:12px">
        <div id="f-img-preview" style="width:74px;height:74px;flex:none;border:1px solid var(--border-s);border-radius:8px;overflow:hidden;background:var(--bg);display:grid;place-items:center">${(id&&p?.has_image)?`<img src="/api/catalogue/${id}/image?ts=${Date.now()}" style="width:100%;height:100%;object-fit:cover;cursor:zoom-in" title="${TR('Cliquer pour agrandir')}" onclick="catVoirImage(${id},'${esc(((p.ref||'')+' — '+(p.designation||'')).replace(/'/g,'&#39;'))}')">`:'<i class="ti ti-photo" style="color:var(--text3);font-size:20px"></i>'}</div>
        <div style="flex:1">
          <label class="form-label">${TR('Image')}</label>
          <input type="file" accept="image/*" id="f-img-input" onchange="onPieceImage(event)" style="font-size:12px;display:block;margin-bottom:6px">
          <button type="button" class="btn sm" onclick="removePieceImage()"><i class="ti ti-trash"></i> ${TR('Retirer l’image')}</button>
        </div>
      </div>
      <div class="grid-2">
      <div class="form-group"><label class="form-label">${TR('Référence *')}</label><input class="form-input mono" id="f-ref" value="${esc(p?.ref||'')}"></div>
      <div class="form-group"><label class="form-label">${TR('Réf fournisseur')}</label><input class="form-input" id="f-reffou" value="${esc(p?.ref_fournisseur||'')}"></div>
      <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Désignation *')}</label><input class="form-input" id="f-des" value="${esc(p?.designation||'')}"></div>
      <div class="form-group"><label class="form-label">Fournisseur</label><input class="form-input" id="f-fou" value="${esc(p?.fournisseur||'Eloflex AB')}"></div>
      <div style="grid-column:1/-1;border-top:1px solid var(--border-s);margin-top:4px;padding-top:10px;font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--text3)">${TR('Tarifs')}</div>
      <div class="form-group"><label class="form-label">${TR("Prix d'achat Suède HT (€)")}</label><input class="form-input" id="f-achat" type="number" step="0.01" value="${p?.prix_achat_suede??''}" oninput="majTarifsPiece()"></div>
      <div class="form-group"><label class="form-label">${TR('TVA Suède')}</label><input class="form-input" value="0 %" disabled></div>
      <div class="form-group"><label class="form-label">${TR('Prix de vente distributeur HT (€)')}</label><input class="form-input" id="f-px" type="number" step="0.01" value="${p?.pxht||0}" oninput="majTarifsPiece()"></div>
      <div class="form-group"><label class="form-label">${TR('TVA distributeur')}</label><div style="display:flex;gap:8px;align-items:center"><select class="form-input" id="f-tvadist" onchange="majTarifsPiece()" style="flex:1">
        <option value="5.5" ${parseFloat(p?.tva_distributeur)===20?'':'selected'}>5,5 %</option>
        <option value="20" ${parseFloat(p?.tva_distributeur)===20?'selected':''}>20 %</option></select><span id="f-tvadist-mt" style="white-space:nowrap;font-weight:600;color:var(--text2)"></span></div></div>
      <div class="form-group"><label class="form-label">${TR('Prix de vente public conseillé TTC (€)')}</label><input class="form-input" id="f-pub" type="number" step="0.01" value="${p?.prix_public_ttc??''}" oninput="majTarifsPiece()"></div>
      <div class="form-group"><label class="form-label">${TR('TVA 20 % (sur le prix public)')}</label><input class="form-input" id="f-tva20" disabled></div>
      <div id="f-tarifs-recap" style="grid-column:1/-1;font-size:12.5px;color:var(--text2);background:var(--bg);border:1px solid var(--border-s);border-radius:8px;padding:8px 10px;line-height:1.7"></div>
      <div class="form-group"><label class="form-label">${TR('Poids (kg)')}</label><input class="form-input" id="f-poids" type="number" step="0.01" value="${p?.poids??''}"></div>
      <div class="form-group"><label class="form-label">${TR('Stock principal (VosFactures)')}</label><input class="form-input" id="f-stock" type="number" value="${p?.stock||0}" title="${TR('Recopié chaque nuit depuis VosFactures')}"></div>
      <div class="form-group" style="grid-column:1/-1"><label style="display:flex;align-items:center;gap:8px;font-size:14px;cursor:pointer"><input type="checkbox" id="f-sommeil" ${p?.en_sommeil?'checked':''}> <i class="ti ti-moon"></i> ${TR('Pièce en sommeil (retirée du catalogue, conservée et réaffichable)')}</label></div>
      <div class="form-group"><label class="form-label">${TR('Stock SAV (non synchronisé)')}</label><input class="form-input" id="f-stocksav" type="number" min="0" value="${p?.stock_sav||0}" style="border-color:#c4b5fd"></div>
      <div class="form-group"><label class="form-label">Seuil alerte stock</label><input class="form-input" id="f-stalerte" type="number" value="${p?.stock_alerte||2}"></div>
    </div>
    ${p?.pl_product_id?`<div style="margin-top:10px"><a href="https://app.pennylane.com/companies/${PL_COMPANY_ID}/products?id=${p.pl_product_id}" target="_blank" style="color:var(--accent);font-size:13px;text-decoration:none"><i class="ti ti-external-link"></i> ${TR('Voir dans Pennylane')}</a></div>`:''}</div>
    <div class="modal-footer">
      ${id?`<button class="btn danger" onclick="deletePiece(${id})"><i class="ti ti-trash"></i></button>`:''}
      ${id&&isAdmin()?`<button class="btn" style="margin-right:auto" onclick="modalFusionPiece(${id})" title="${TR('Même pièce enregistrée deux fois : absorber la fiche obsolète dans celle-ci')}"><i class="ti ti-arrows-join"></i>${TR('Fusionner une fiche obsolète')}</button>`:''}
      <button class="btn" onclick="closeModal()">${t('btn_annuler')}</button>
      <button class="btn primary" onclick="savePiece(${id||'null'})"><i class="ti ti-check"></i>${t('btn_enregistrer')}</button>
    </div>`);majTarifsPiece();}
// Calculs affichés dans la fiche article : TTC distributeur, TVA 20 % du prix public, marges.
function majTarifsPiece(){
  const n = id => { const el=document.getElementById(id); const v=el?parseFloat(el.value):NaN; return isNaN(v)?null:v; };
  const f = v => v==null ? '—' : v.toFixed(2).replace('.',',')+' €';
  const achat=n('f-achat'), dist=n('f-px'), tvaD=n('f-tvadist')||5.5, pub=n('f-pub');
  const pubHT = pub!=null ? Math.round(pub/1.2*100)/100 : null, tva20 = pub!=null ? Math.round((pub-pub/1.2)*100)/100 : null;
  const e20=document.getElementById('f-tva20'); if(e20) e20.value = tva20!=null ? f(tva20) : '';
  // Même arrondi que VosFactures : TTC = arrondi(HT × (1 + taux)), TVA = TTC − HT (17 € à 5,5 % → 17,93 €, TVA 0,93 €)
  const distTTC = dist!=null ? Math.round(dist*(1+tvaD/100)*100)/100 : null;
  const tvaMt = dist!=null ? Math.round((distTTC-dist)*100)/100 : null;
  const em=document.getElementById('f-tvadist-mt'); if(em) em.textContent = tvaMt!=null ? 'soit '+f(tvaMt) : '';
  const r=document.getElementById('f-tarifs-recap'); if(!r) return;
  r.innerHTML = `${TR('Distributeur')} : <b>${f(dist)}</b> HT → <b>${f(distTTC)}</b> TTC (${String(tvaD).replace('.',',')} %)<br>`+
    `${TR('Public conseillé')} : <b>${f(pubHT)}</b> HT + ${f(tva20)} TVA 20 % = <b>${f(pub)}</b> TTC<br>`+
    `${TR('Marge distributeur')} : <b>${pubHT!=null&&dist!=null?f(pubHT-dist):'—'}</b> HT · ${TR('Marge Éloflex')} : <b>${dist!=null&&achat!=null?f(dist-achat):'—'}</b> HT`;
}
window.majTarifsPiece = majTarifsPiece;
async function savePiece(id){const data={ref:gv('f-ref'),designation:gv('f-des'),fournisseur:gv('f-fou'),ref_fournisseur:gv('f-reffou'),pxht:parseFloat(gv('f-px'))||0,taux_tva:parseFloat(gv('f-tvadist'))||5.5,tva_distributeur:parseFloat(gv('f-tvadist'))||5.5,prix_ttc_public:Math.round((parseFloat(gv('f-px'))||0)*(1+(parseFloat(gv('f-tvadist'))||5.5)/100)*100)/100,prix_achat_suede:gv('f-achat')===''?null:parseFloat(gv('f-achat')),prix_public_ttc:gv('f-pub')===''?null:parseFloat(gv('f-pub')),poids:gv('f-poids')===''?null:parseFloat(gv('f-poids')),stock:parseInt(gv('f-stock'))||0,stock_sav:Math.max(0,parseInt(gv('f-stocksav'))||0),en_sommeil:!!(document.getElementById('f-sommeil')&&document.getElementById('f-sommeil').checked),stock_alerte:parseInt(gv('f-stalerte'))||2};if(_PIECE_IMG!==undefined)data.image_data=_PIECE_IMG;if(!data.ref||!data.designation){alert(TR('Référence et désignation requises'));return;}try{if(id)await API.updatePiece(id,data);else await API.createPiece(data);CACHE.catalogue=[];_PIECE_IMG=undefined;toast(id?'Pièce mise à jour':'Pièce ajoutée');closeModal();render();refreshBadges();}catch(e){alert(e.message);}}
// ── Fusion de deux fiches d'une même pièce (la fiche obsolète est absorbée par celle-ci) ──
async function modalFusionPiece(id){
  let tous = []; try { tous = await API.catalogue('', false, '1'); } catch(_) {}
  const t0 = tous.find(x => x.id === id); if(!t0) return;
  window._fusionPiece = { id, tous, cible: t0, source: null };
  showModal(`<div class="modal-header"><i class="ti ti-arrows-join" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Fusionner une fiche obsolète')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div style="font-size:13.5px;margin-bottom:10px">${TR('Fiche conservée')} : <b>${esc(t0.designation)}</b> <span class="mono">(${esc(t0.ref)})</span>, ${TR('stock')} ${t0.stock}</div>
      <label class="form-label">${TR('Fiche obsolète à absorber (même pièce)')}</label>
      <input class="form-input" id="fp-q" placeholder="${TR('Référence, désignation ou réf. fournisseur…')}" oninput="fusionPieceChercher(this.value)" autocomplete="off">
      <div id="fp-res" style="max-height:220px;overflow:auto;margin-top:6px"></div>
      <div id="fp-recap" style="margin-top:10px"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="modalPiece(${id})">${t('btn_annuler')}</button>
      <button class="btn primary" id="fp-ok" disabled onclick="fusionPieceValider()"><i class="ti ti-arrows-join"></i>${TR('Fusionner')}</button></div>`);
  const m = document.querySelector('#modal-area .modal'); if (m) m.style.maxWidth = '760px';
  // Suggestion : même code fournisseur (EAN) dans la réf. fournisseur
  const ean = (String(t0.ref_fournisseur||'') + ' ' + t0.ref).match(/\b\d{13}\b/);
  if (ean) { $('fp-q').value = ean[0]; fusionPieceChercher(ean[0]); }
}
function fusionPieceChercher(q){
  const F = window._fusionPiece; if(!F) return;
  const n = s => String(s||'').toLowerCase();
  const mots = n(q).split(/\s+/).filter(Boolean);
  const l = mots.length ? F.tous.filter(p => p.id !== F.id && mots.every(m => n(p.ref+' '+p.designation+' '+(p.ref_fournisseur||'')).includes(m))).slice(0, 30) : [];
  $('fp-res').innerHTML = l.map(p => `<label style="display:flex;gap:8px;align-items:flex-start;padding:6px 8px;border-radius:8px;cursor:pointer">
      <input type="radio" name="fp-src" value="${p.id}" ${F.source&&F.source.id===p.id?'checked':''} onchange="fusionPieceChoisir(${p.id})">
      <span><b>${esc(p.designation)}</b> <span class="mono" style="font-size:12.5px">${esc(p.ref)}</span>${p.en_sommeil?` <span style="font-size:11px;color:#6b7280">(${TR('en sommeil')})</span>`:''}<br>
      <span style="font-size:12px;color:var(--text3)">${esc(p.ref_fournisseur||'')} · ${TR('stock')} ${p.stock}${p.stock_sav?` · SAV ${p.stock_sav}`:''}</span></span></label>`).join('')
    || (mots.length ? `<div style="color:var(--text3);font-size:13px;padding:6px">${TR('Aucune pièce trouvée')}</div>` : '');
}
function fusionPieceChoisir(sid){
  const F = window._fusionPiece; F.source = F.tous.find(p => p.id === sid); const s = F.source, t0 = F.cible;
  const reprendre = /^VF-/i.test(t0.ref) || !/^\d{8,}$/.test(t0.ref);
  $('fp-recap').innerHTML = `<div style="background:var(--bg);border-radius:10px;padding:10px 12px;font-size:13.5px;line-height:1.6">
    <label style="display:flex;gap:8px;align-items:center;cursor:pointer;margin-bottom:6px"><input type="checkbox" id="fp-ref" ${reprendre?'checked':''}> ${TR('Donner à la fiche conservée la référence')} <b class="mono">${esc(s.ref)}</b> (${TR('au lieu de')} <span class="mono">${esc(t0.ref)}</span>)</label>
    • ${TR('L’ancienne fiche passe en sommeil sous la référence')} <span class="mono">${esc(s.ref)}-ANCIEN</span> ${TR('(elle n’est pas supprimée : elle reste liée à son produit VosFactures).')}<br>
    ${s.pl_product_id?`• ${TR('Son lien Pennylane passe sur la fiche conservée (sorties de stock des BL Pennylane).')}<br>`:''}
    ${s.stock_sav?`• ${TR('Son stock SAV')} (${s.stock_sav}) ${TR('est ajouté à la fiche conservée.')}<br>`:''}
    • ${TR('Commandes Suède, zones de rangement et éclatés suivent la fiche conservée.')}
    ${s.stock?`<div style="color:#b45309;margin-top:6px"><i class="ti ti-alert-triangle"></i> ${TR('Stock VosFactures de l’ancienne fiche')} : <b>${s.stock}</b>. ${TR('Il reste sur l’ancien produit VosFactures : la pièce apparaîtra dans le prochain inventaire de Lagord, où la saisir à 0 le remettra à zéro dans VosFactures (et comptez le stock réel sur la fiche conservée).')}</div>`:''}
  </div>`;
  $('fp-ok').disabled = false;
}
async function fusionPieceValider(){
  const F = window._fusionPiece; if(!F || !F.source) return;
  if(!confirm(`${TR('Fusionner')} « ${F.source.designation} » ${TR('dans')} « ${F.cible.designation} » ?`)) return;
  try{
    const r = await API.post(`/catalogue/${F.id}/fusionner`, { source_id: F.source.id, reprendre_ref: !!($('fp-ref')||{}).checked });
    CACHE.catalogue = []; closeModal(); render();
    toast(`${TR('Fiches fusionnées')} : ${r.cible.ref}`, 'ti-arrows-join', 'var(--success)');
  }catch(e){ alert(e.message); }
}
Object.assign(window, { modalFusionPiece, fusionPieceChercher, fusionPieceChoisir, fusionPieceValider });
async function deletePiece(id){if(!confirm(TR('Supprimer ?')))return;await API.deletePiece(id);CACHE.catalogue=[];toast(t('msg_supprime'),'ti-trash');closeModal();render();}
async function syncCataloguePennylane(btn){
  const old = btn?btn.innerHTML:null;
  if(btn){ btn.disabled=true; btn.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Synchro…'); }
  try{
    const r = await API.catalogueSyncPennylane();
    if(r && r.ok){
      toast(`${TR('Pennylane')} : ${r.rapproches} ${TR('article(s) rapproché(s)')}${r.tva_maj?` · TVA ${r.tva_maj}`:''}${r.ttc_maj?` · TTC ${r.ttc_maj}`:''}`,'ti-check','var(--success)');
      CACHE.catalogue=[]; chargerListeCatalogue();
    } else {
      toast((r&&r.reason)||TR('Pennylane indisponible'),'ti-alert-circle','var(--warning)');
    }
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
  finally{ if(btn){ btn.disabled=false; btn.innerHTML=old; } }
}
window.syncCataloguePennylane = syncCataloguePennylane;
async function syncTarifsVF(btn){
  if(!confirm(TR("Mettre à jour le prix d'achat Suède, le prix distributeur HT et la TVA de tous les articles depuis VosFactures ?"))) return;
  const old = btn?btn.innerHTML:null;
  if(btn){ btn.disabled=true; btn.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Synchro…'); }
  try{
    const r = await API.catalogueSyncTarifsVF();
    if(r && r.ok){
      toast(`${r.articles_mis_a_jour} ${TR('article(s) mis à jour')} · ${r.avec_prix_achat} ${TR("avec prix d'achat")}${r.sans_correspondance?` · ${r.sans_correspondance} ${TR('sans correspondance VF')}`:''}`,'ti-check','var(--success)');
      CACHE.catalogue=[]; chargerListeCatalogue();
    } else toast((r&&r.reason)||TR('VosFactures indisponible'),'ti-alert-circle','var(--warning)');
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
  finally{ if(btn){ btn.disabled=false; btn.innerHTML=old; } }
}
window.syncTarifsVF = syncTarifsVF;

// ── Vignette catalogue : agrandissement flottant au survol (jamais rogné par le tableau) ──
function catZoom(e, id){
  let z=document.getElementById('cat-zoom');
  if(!z){ z=document.createElement('div'); z.id='cat-zoom'; document.body.appendChild(z); }
  z.innerHTML='<img src="/api/catalogue/'+id+'/image" alt="">';
  z.style.display='block';
  catZoomMove(e);
}
function catZoomMove(e){
  const z=document.getElementById('cat-zoom'); if(!z||z.style.display==='none') return;
  const pad=18, w=284, h=284;
  let x=e.clientX+pad, y=e.clientY+pad;
  if(x+w>window.innerWidth)  x=e.clientX-w-pad;
  if(y+h>window.innerHeight) y=window.innerHeight-h-8;
  if(y<8) y=8; if(x<8) x=8;
  z.style.left=x+'px'; z.style.top=y+'px';
}
function catZoomHide(){ const z=document.getElementById('cat-zoom'); if(z) z.style.display='none'; }
window.catZoom=catZoom; window.catZoomMove=catZoomMove; window.catZoomHide=catZoomHide;

// Clic sur une vignette : image en grand (plein écran). Clic, Échap ou ✕ pour fermer.
function catVoirImage(id, titre){
  catZoomHide();
  catFermerImage();
  const o=document.createElement('div'); o.id='cat-lightbox';
  o.style.cssText='position:fixed;inset:0;z-index:10000;background:rgba(15,23,42,.86);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;cursor:zoom-out';
  o.innerHTML=`<button title="${TR('Fermer')}" style="position:absolute;top:14px;right:18px;border:0;background:rgba(255,255,255,.15);color:#fff;width:38px;height:38px;border-radius:50%;font-size:20px;cursor:pointer"><i class="ti ti-x"></i></button>
    <img src="/api/catalogue/${id}/image?ts=${Date.now()}" alt="" style="max-width:min(92vw,1400px);max-height:84vh;object-fit:contain;border-radius:8px;background:#fff;box-shadow:0 10px 40px rgba(0,0,0,.4)">
    ${titre?`<div style="color:#fff;margin-top:12px;font-size:14px;font-weight:600;text-align:center;max-width:90vw">${esc(titre)}</div>`:''}`;
  o.addEventListener('click', catFermerImage);
  document.body.appendChild(o);
  document.addEventListener('keydown', _catEchap);
}
function _catEchap(e){ if(e.key==='Escape') catFermerImage(); }
function catFermerImage(){ const o=document.getElementById('cat-lightbox'); if(o) o.remove(); document.removeEventListener('keydown', _catEchap); }
window.catVoirImage=catVoirImage; window.catFermerImage=catFermerImage;

// Réduit une image (fichier) en data URL JPEG compacte pour stockage en base.
function _downscaleImage(file, maxSize, cb){
  const reader=new FileReader();
  reader.onload=function(){
    const img=new Image();
    img.onload=function(){
      let w=img.width, h=img.height;
      const scale=Math.min(1, maxSize/Math.max(w,h));
      w=Math.round(w*scale); h=Math.round(h*scale);
      const cv=document.createElement('canvas'); cv.width=w; cv.height=h;
      const ctx=cv.getContext('2d'); ctx.fillStyle='#fff'; ctx.fillRect(0,0,w,h); ctx.drawImage(img,0,0,w,h);
      try{ cb(cv.toDataURL('image/jpeg',0.82)); }catch(_){ cb(reader.result); }
    };
    img.onerror=function(){ toast(TR('Image illisible'),'ti-alert-circle','var(--danger)'); };
    img.src=reader.result;
  };
  reader.readAsDataURL(file);
}
// _PIECE_IMG : undefined = inchangée ; '' = suppression ; data URL = nouvelle image.
function onPieceImage(e){
  const f=e.target.files && e.target.files[0]; if(!f) return;
  if(!/^image\//.test(f.type)){ toast(TR('Choisissez un fichier image'),'ti-alert-circle','var(--warning)'); return; }
  _downscaleImage(f, 900, function(dataUrl){
    _PIECE_IMG=dataUrl;
    const pv=document.getElementById('f-img-preview');
    if(pv) pv.innerHTML='<img src="'+dataUrl+'" style="width:100%;height:100%;object-fit:cover">';
  });
}
function removePieceImage(){
  _PIECE_IMG='';
  const pv=document.getElementById('f-img-preview');
  if(pv) pv.innerHTML='<i class="ti ti-photo" style="color:var(--text3);font-size:20px"></i>';
  const inp=document.getElementById('f-img-input'); if(inp) inp.value='';
}
window.onPieceImage=onPieceImage; window.removePieceImage=removePieceImage;

// ── EXPORTS PDF ───────────────────────────────────────────────────

async function exportInterventionPDF(id){const i=await API.intervention(id);PDF.intervention(i);toast(t('msg_pdf_genere'),'ti-file-type-pdf');}
async function exportFauteuilPDF(id){const f=await API.fauteuil(id);PDF.fauteuil(f,f.interventions||[]);toast(t('msg_pdf_genere'),'ti-file-type-pdf');}
async function exportClientPDF(id){const cl=await API.client(id);const inters=await API.interventions({client_id:id});PDF.client(cl,cl.fauteuils||[],inters);toast(t('msg_pdf_genere'),'ti-file-type-pdf');}

// ── VOSFACTURES ───────────────────────────────────────────────────

async function importerHistoriqueCommandes(file){
  const el=$('import-commandes-result'); if(!el) return;
  if(!file){ el.innerHTML=''; return; }
  el.innerHTML=`<div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> Import en cours… (peut prendre 1-3 min selon la taille du fichier)</div>`;
  try{
    const r = await API.importCommandesExcel(file);
    const annees = Object.entries(r.stats.par_annee||{}).map(([a,n])=>`${a} : ${n} nouvelles`).join(', ');
    el.innerHTML=`<div style="padding:10px 12px;background:var(--success-bg);border:0.5px solid var(--success);border-radius:var(--radius);font-size:13px">
      <div style="font-weight:700;color:var(--success);margin-bottom:6px"><i class="ti ti-check"></i> ${TR('Import terminé !')}</div>
      <div>${TR('Onglets traités :')} <b>${r.annees?.join(', ')||'—'}</b></div>
      <div>Nouvelles commandes : <b>${r.stats.inserees}</b> ${TR('· Mises à jour :')} <b>${r.stats.maj}</b> · Nouveaux clients : <b>${r.stats.clients_crees}</b></div>
      ${annees?`<div style="margin-top:4px;color:var(--text2)">${annees}</div>`:''}
      ${r.stats.erreurs?`<div style="color:var(--danger);margin-top:4px">⚠ ${r.stats.erreurs} erreur(s)${r.stats.premiere_erreur?' — Première : '+r.stats.premiere_erreur:''}</div>`:''}
    </div>`;
    toast(`Import terminé — ${r.stats.inserees} commandes importées`,'ti-table-import');
  }catch(e){
    el.innerHTML=`<div style="padding:10px 12px;background:var(--danger-bg);border:0.5px solid var(--danger);border-radius:var(--radius);font-size:13px;color:var(--danger)">
      ❌ Erreur : <b>${esc(e.message)}</b><br>
      <span style="font-size:12px;color:var(--text2)">${TR("Vérifie que tu as bien sélectionné le bon fichier Excel (Compta_Eloflex…) et recharge la page si l'erreur persiste.")}</span>
    </div>`;
  }
}

async function genererFacturePennylaneModal(id){
  if(!confirm(TR('Créer un brouillon de facture dans Pennylane ?\n\nLa facture sera créée en brouillon — tu pourras la vérifier et la finaliser dans Pennylane.'))) return;
  toast(TR('Création en cours dans Pennylane…'),'ti-loader-2');
  try{
    const r = await API.pennylaneGenererFacture(id);
    if(r.ok){
      const inp = $('cmd-facture-pl');
      if(inp) inp.value = r.numero || '';
      toast(`Facture Pennylane ${r.numero} créée (brouillon)`,'ti-check');
      if(r.url) window.open(r.url,'_blank');
    } else {
      toast(`Erreur : ${r.reason||r.error}`,'ti-alert-circle','var(--warning)');
    }
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}

async function syncPennylane(full = false){
  const el = $('pl-sync-result');
  if(el) el.innerHTML = `<div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> Synchronisation en cours…</div>`;
  try {
    const r = await API.pennylaneSyncCommandes(full);
    if(el) el.innerHTML = `<div style="font-size:13px;color:var(--success)"><i class="ti ti-check"></i> ${esc(r.message||'OK')}</div>`;
    toast(r.message || 'Sync Pennylane terminé', 'ti-check');
  } catch(e) {
    if(el) el.innerHTML = `<div style="font-size:13px;color:var(--danger)">❌ ${esc(e.message)}</div>`;
  }
}

async function loadPennylaneStatus(){
  const badge = $('pl-status-badge'); if(!badge) return;
  try {
    const s = await API.pennylaneStatus();
    if(s.configured){
      badge.innerHTML = `<span class="badge g" style="font-size:11px">✓ Connecté${s.account?.email?' — '+esc(s.account.email):''}</span>`;
    } else {
      badge.innerHTML = `<span class="badge hg" style="font-size:11px">${TR('Non configuré')}</span>`;
    }
  } catch(_) {
    badge.innerHTML = `<span class="badge hg" style="font-size:11px">${TR('Erreur')}</span>`;
  }
}

async function syncVosFactures(){  const btn=$('btn-sync');if(btn){btn.disabled=true;btn.innerHTML='<i class="ti ti-loader-2"></i>Sync…';}
  try{const r=await API.vfSync();toast(`Sync OK — ${r.results.clients} clients, ${r.results.products} produits`,'ti-refresh');CACHE.catalogue=[];render();}
  catch(e){toast(TR('Erreur sync : ')+e.message,'ti-alert-circle','var(--danger)');}
  finally{if(btn){btn.disabled=false;btn.innerHTML='<i class="ti ti-refresh"></i>Sync VosFactures';}loadVfStatus();}
}
async function loadVfStatus(){
  try{const s=await API.vfStatus();
    if(s.account) window._VF_ACCOUNT=s.account; // Stocké pour construire les liens VF (toujours, même sans widget vf-status)
    const el=$('vf-status');if(!el)return;
    if(!s.configured){el.textContent='⚠ VosFactures non configuré';el.className='vf-status err';}
    else if(s.last_sync){el.textContent=`✓ Sync ${s.last_sync.created_at?.slice(0,10)}`;el.className='vf-status ok';}
    else{el.textContent=`Compte : ${s.account}`;el.className='vf-status';}
  }catch(e){}
}

// ── INIT ──────────────────────────────────────────────────────────

// ── EMAIL NOTIFICATION ───────────────────────────────────────────
async function envoyerEmailInter(id){
  try{
    const r=await API.sendEmailInter(id);
    if(r.ok) toast(`Email envoyé à ${r.to}`,'ti-mail');
    else toast(`Non envoyé : ${r.reason}`,'ti-mail-off');
  }catch(e){alert(TR('Erreur email : ')+e.message);}
}

// ── RETOURS PIÈCES VERS SUÈDE ─────────────────────────────────────
async function renderRetoursSuede(ttl,c,a){
  ttl.textContent=t('retours_title');
  a.innerHTML=`<button class="btn primary" onclick="modalRetour()"><i class="ti ti-plus"></i>${t('retours_new')}</button>`;
  const list=await API.retoursSuede();
  if(!list.length){c.innerHTML=`<div class="empty"><i class="ti ti-package-off"></i><p>${t('retours_empty')}</p></div>`;return;}
  const scR={'En attente':'attente','Envoyé':'ouvert','Remboursé':'g','Refusé':'urgent'};
  const stTr={'En attente':t('retours_statut_attente'),'Envoyé':t('retours_statut_envoye'),'Remboursé':t('retours_statut_rembourse'),'Refusé':t('retours_statut_refuse')};
  c.innerHTML=`<div class="table-wrap"><table class="t">
    <thead><tr><th>${t('retours_num')}</th><th>${t('col_date_envoi')}</th><th>${t('col_description')}</th><th>${t('retours_montant')}</th><th>${t('col_statut')}</th><th></th></tr></thead>
    <tbody>${list.map(r=>`<tr onclick="modalRetour(${r.id})">
      <td class="mono" style="color:var(--accent)">${esc(r.num_retour||'—')}</td>
      <td>${r.date_envoi?fd(r.date_envoi):'—'}</td>
      <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.description||'')}</td>
      <td style="font-weight:700">${parseFloat(r.montant||0).toFixed(2)} €</td>
      <td><span class="badge ${scR[r.statut]||''}">${stTr[r.statut]||esc(r.statut)}</span></td>
      <td><button class="btn sm danger" onclick="event.stopPropagation();if(confirm(t('retours_confirm_suppr')))API.deleteRetour(${r.id}).then(()=>{render();toast(t('msg_supprime'),'ti-trash')})"><i class="ti ti-trash"></i></button></td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

async function modalRetour(id){
  const d=id?await API.retoursSuede().then(l=>l.find(r=>r.id===id)||{}):{};
  showModal(`<div class="modal-header"><i class="ti ti-package" style="font-size:19px;color:var(--accent)"></i><h2>${id?t('retours_modal_edit'):t('retours_modal_new')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body"><div class="grid-2">
      <div class="form-group"><label class="form-label">${t('retours_num')}</label><input class="form-input mono" id="r-num" placeholder="RET-2026-001" value="${esc(d.num_retour||'')}"></div>
      <div class="form-group"><label class="form-label">${t('col_date_envoi')}</label><input class="form-input" id="r-date" type="date" value="${d.date_envoi||''}"></div>
      <div class="form-group" style="grid-column:1/-1"><label class="form-label">${t('retours_desc_label')}</label><textarea class="form-input" id="r-desc" rows="3">${esc(d.description||'')}</textarea></div>
      <div class="form-group"><label class="form-label">${t('retours_montant')} (€)</label><input class="form-input" id="r-montant" type="number" step="0.01" value="${parseFloat(d.montant||0).toFixed(2)}"></div>
      <div class="form-group"><label class="form-label">${t('col_statut')}</label>
        <select class="form-input" id="r-statut">
          ${[['En attente','retours_statut_attente'],['Envoyé','retours_statut_envoye'],['Remboursé','retours_statut_rembourse'],['Refusé','retours_statut_refuse']].map(([v,k])=>`<option value="${v}" ${d.statut===v?'selected':''}>${t(k)}</option>`).join('')}
        </select>
      </div>
      <div class="form-group" style="grid-column:1/-1"><label class="form-label">Notes</label><textarea class="form-input" id="r-notes" rows="2">${esc(d.notes||'')}</textarea></div>
    </div></div>
    <div class="modal-footer">
      ${id?`<button class="btn danger" onclick="if(confirm(t('retours_confirm_suppr')))API.deleteRetour(${id}).then(()=>{closeModal();render();toast(t('msg_supprime'),'ti-trash')})"><i class="ti ti-trash"></i></button>`:''}
      <button class="btn" onclick="closeModal()">${t('btn_annuler')}</button>
      <button class="btn primary" onclick="saveRetour(${id||'null'})"><i class="ti ti-check"></i>${t('btn_enregistrer')}</button>
    </div>`);
}

async function saveRetour(id){
  const data={num_retour:gv('r-num'),date_envoi:gv('r-date')||null,description:gv('r-desc'),statut:gv('r-statut'),montant:parseFloat(gv('r-montant'))||0,notes:gv('r-notes')};
  try{
    id?await API.updateRetour(id,data):await API.createRetour(data);
    toast(id?'Retour mis à jour':'Retour créé','ti-package');
    closeModal();render();
  }catch(e){alert(e.message);}
}

// ── TRANSFERTS FAUTEUILS (modèles d'exposition) ────────────────────
async function renderTransferts(ttl,c,a){
  ttl.textContent=t('transferts_title');
  a.innerHTML=`<button class="btn" onclick="modalTransfert(null,true)" title="${TR('Déposez le bon de transport et l’étiquette DSV : le transfert se remplit tout seul')}"><i class="ti ti-file-import"></i>${TR('Depuis les PDF DSV')}</button><button class="btn primary" onclick="modalTransfert()"><i class="ti ti-plus"></i>${t('transferts_new')}</button>`;
  const list=await API.transferts();
  c.innerHTML=`<div style="font-size:13px;color:var(--text2);margin-bottom:12px">${t('transferts_subtitle')}</div>`;
  if(!list.length){c.innerHTML+=`<div class="empty"><i class="ti ti-arrows-exchange"></i><p>${t('transferts_empty')}</p></div>`;return;}
  const scT={'En préparation':'attente','En transit':'ouvert','Arrivé':'g','Annulé':'urgent'};
  const stTr={'En préparation':t('transferts_statut_prep'),'En transit':t('transferts_statut_transit'),'Arrivé':t('transferts_statut_arrive'),'Annulé':t('transferts_statut_annule')};
  c.innerHTML+=`<div class="table-wrap"><table class="t">
    <thead><tr><th>${t('transferts_fauteuil').replace(' *','')}</th><th>${t('transferts_depart')}</th><th>${t('transferts_date_depart')}</th><th>${t('transferts_arrivee')}</th><th>${t('transferts_date_arrivee')}</th><th>${t('col_transporteur')}</th><th>${t('transferts_num_suivi')}</th><th>${t('col_statut')}</th><th></th></tr></thead>
    <tbody>${list.map(tr=>`<tr onclick="modalTransfert(${tr.id})">
      <td><div style="font-weight:600">${esc(tr.modele||'—')}</div><div class="mono" style="color:var(--text3);font-size:12px">${esc(tr.serie||'')}</div></td>
      <td>${esc(tr.client_depart_nom||'—')}</td>
      <td>${tr.date_depart?fd(tr.date_depart):'—'}</td>
      <td>${esc(tr.client_arrivee_nom||'—')}</td>
      <td>${tr.date_arrivee?fd(tr.date_arrivee):'—'}</td>
      <td>${esc(tr.transporteur||'—')}</td>
      <td class="mono" style="font-size:12px">${tr.num_suivi?`${esc(tr.num_suivi)} <a href="${lienhSuiviInter(tr.transporteur,tr.num_suivi)}" target="_blank" rel="noopener" onclick="event.stopPropagation()"><i class="ti ti-external-link" style="color:var(--accent)"></i></a>`:'—'}</td>
      <td><span class="badge ${scT[tr.statut]||''}">${stTr[tr.statut]||esc(tr.statut)}</span>${tr.pret_id?` <span title="${TR('Retour du prêt')}${tr.pret_statut&&PRET_STATUTS_UI[tr.pret_statut]?' — '+PRET_STATUTS_UI[tr.pret_statut].l:''} — ${TR('cliquer pour ouvrir le prêt')}" onclick="event.stopPropagation();modalPret(${tr.pret_id})" style="cursor:pointer;display:inline-flex;align-items:center;gap:3px;font-size:11.5px;font-weight:600;color:#0d9488;background:#E6F6F4;border-radius:99px;padding:1px 8px;margin-left:4px"><i class="ti ti-file-certificate"></i>${TR('Prêt')}</span>`:''}${tr.nb_documents?` <i class="ti ti-paperclip" title="${tr.nb_documents} ${TR('document(s) transporteur')}" style="color:var(--text3)"></i>`:''}${tr.mail_envoye_at?` <i class="ti ti-mail-check" title="${TR('Distributeur prévenu le')} ${fd(String(tr.mail_envoye_at).slice(0,10))}" style="color:var(--success)"></i>`:''}${tr.etat_confirme_at?` <i class="ti ti-shield-check" title="${TR('État confirmé par le distributeur le')} ${fd(String(tr.etat_confirme_at).slice(0,10))}" style="color:var(--success)"></i>`:tr.etat_demande_at?` <i class="ti ti-hourglass" title="${TR('Confirmation d’état demandée le')} ${fd(String(tr.etat_demande_at).slice(0,10))} — ${TR('en attente')}" style="color:var(--warning)"></i>`:''}</td>
      <td><button class="btn sm danger" onclick="event.stopPropagation();if(confirm(t('transferts_confirm_suppr')))API.deleteTransfert(${tr.id}).then(()=>{render();toast(t('msg_supprime'),'ti-trash')})"><i class="ti ti-trash"></i></button></td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

// ══════════════════════════════════════════════════════════════════
// PARC DÉMO — vue consolidée (lecture seule) : démos déclarées +
// transferts + prêts/essais, pour piloter le parc de démonstration.
// ══════════════════════════════════════════════════════════════════
const _SNZ = s => (s||'').toString().toUpperCase().replace(/[^A-Z0-9]/g,'');
const _PRET_ACTIF = ['signe','en_cours','prolonge','retard','retour_en_cours'];
let PARC_SHOW_CONCLUES = false;   // (obsolète) — remplacé par les onglets du Parc de démo
function parcToggleConclues(v){ PARC_SHOW_CONCLUES = !!v; render(); }
let PARC_TAB = 'demo';            // onglet actif du Parc de démo : 'demo' | 'dispo' | 'hist'
let PARC_PLANNING = false;        // planning (Gantt) des indisponibilités : affiché ou non
let PARC_PLANNING_HIST = false;   // inclure les essais terminés dans le planning
let PARC_UNIT_VIEW = 'list';      // vue du bloc Unités : 'list' | 'plan'
window.parcToggleConclues = parcToggleConclues;
// Seule la VENTE fait sortir une démo du parc. Un retour à Éloflex France la garde
// dans le parc, « Disponible » pour un nouvel essai.
function parcDemoStatut(d){
  if(d.demo_suivi_resultat==='facture') return {l:'Vendu',c:'#15803d',ic:'ti-cash'};
  if(d.demo_suivi_resultat==='avoir')   return {l:'Avoir',c:'#6b7280',ic:'ti-receipt-refund'};
  if(d.demo_suivi_resultat==='retour' && d.demo_showroom) return {l:'Showroom',c:'#9333ea',ic:'ti-building-store'};
  if(d.demo_suivi_resultat==='retour')  return {l:'Disponible',c:'#2563eb',ic:'ti-home-check'};
  if(d.rappel_echu)                     return {l:'Rappel échu',c:'#dc2626',ic:'ti-clock-exclamation'};
  return {l:'En démo',c:'#0d9488',ic:'ti-wheelchair'};
}
// Normalise un libellé de modèle vers sa famille (Modèle H2, D2, P, F, R…) pour le comptage.
function demoModele(m){
  const s=(m||'').toString();
  const mm=s.match(/mod[eè]le\s+([A-Za-z]?[0-9]?[A-Za-z0-9]{0,2})/i);
  if(mm) return 'Modèle '+mm[1].toUpperCase();
  const known=['H2','D2','C3','P','F','R','K','X','L'];
  const hit=s.toUpperCase().split(/[^A-Z0-9]+/).find(tk=>known.includes(tk));
  if(hit) return 'Modèle '+hit;
  return s.trim()||'—';
}
async function renderParcDemo(ttl,c,a){
  ttl.textContent = TR('Parc de démo');
  a.innerHTML = `${(canWrite('parc-demo')||(CURRENT_USER?.permissions||{})['parc-demo']===undefined&&canWrite('commandes'))?`<button class="btn sm primary" onclick="modalEntreeShowroom()" title="${TR('Intégrer des fauteuils neufs reçus de Suède sans bon de commande')}"><i class="ti ti-building-store"></i>${TR('Entrée showroom')}</button>`:''}<button class="btn sm" onclick="render()"><i class="ti ti-refresh"></i>${TR('Actualiser')}</button>`;
  c.innerHTML = `<div style="color:var(--text2);font-size:14px;padding:16px 0"><i class="ti ti-loader-2"></i> ${t('msg_chargement')||'Chargement…'}</div>`;
  let demos=[], prets=[], transferts=[];
  try{
    demos = await API.demosParc();
    prets = await API.prets().catch(()=>[]);
    transferts = await API.transferts().catch(()=>[]);
    const sh = await API.pretsSouhaits().catch(()=>null);
    window._PARC_SOUHAITS = (sh && sh.souhaits) || [];
    window._PARC_EMAIL_DEFAUT = (sh && sh.email_defaut) || 'sav@eloflex.fr';
  }catch(e){ c.innerHTML=`<div class="empty"><i class="ti ti-alert-circle"></i>Erreur : ${esc(e.message)}</div>`; return; }

  // Le statut de commande « Avoir » fait autorité : la démo est une annulation → résultat 'avoir'
  // (sort du parc actif), même si elle avait été marquée « Vendue » auparavant.
  demos.forEach(d=>{ if((d.statut||'')==='Avoir') d.demo_suivi_resultat='avoir'; });

  const fdate = d => d ? fd((''+d).slice(0,10)) : '—';
  const _today = new Date().toISOString().slice(0,10);
  const _recence = d => (''+(d.date_livraison||d.date_commande||'0000-00-00')).slice(0,10) + '#' + String(d.id||0).padStart(12,'0');

  // ── Regroupement par n° de série = unité physique ──────────────────────────
  // Une même unité peut enchaîner plusieurs épisodes de démo (distributeurs
  // successifs, retours, reconditionnements). L'ÉPISODE LE PLUS RÉCENT définit
  // l'état courant de l'unité : ainsi un fauteuil revendu par un 2ᵉ distributeur
  // sort du parc même si un ancien épisode « retour » subsiste. Les démos sans
  // n° de série restent comptées individuellement (unité non traçable).
  const _bySerie = new Map();
  const unites = [];                       // { rep, hist:[], sn }
  demos.forEach(d=>{
    const sn=_SNZ(d.num_serie);
    if(!sn){ unites.push({rep:d, hist:[d], sn:null}); return; }
    if(!_bySerie.has(sn)){ const u={rep:d, hist:[d], sn}; _bySerie.set(sn,u); unites.push(u); }
    else { const u=_bySerie.get(sn); u.hist.push(d); if(_recence(d) > _recence(u.rep)) u.rep=d; }
  });
  const _stU = u => u.rep.demo_suivi_resultat;                 // état courant = épisode le plus récent
  const _TERMINAL = ['facture','avoir'];                       // états qui sortent l'unité du parc actif
  const parcActif   = unites.filter(u=>!_TERMINAL.includes(_stU(u)));  // en essai + disponibles
  const enEssai     = unites.filter(u=>!_stU(u));              // sorties chez un distributeur
  const showroom    = unites.filter(u=>_stU(u)==='retour' && u.rep.demo_showroom);   // au showroom de Paris (prêtables / vendables)
  const disponibles = unites.filter(u=>_stU(u)==='retour' && !u.rep.demo_showroom);  // revenues à Éloflex FR
  const echues      = enEssai.filter(u=>u.rep.rappel_echu);
  const vendues     = unites.filter(u=>_stU(u)==='facture');
  const avoirs      = unites.filter(u=>_stU(u)==='avoir');    // clôturées par avoir (annulation)
  const transEnCours = transferts.filter(tr=>tr.statut!=='Arrivé' && tr.statut!=='Annulé');
  const pretsActifs  = prets.filter(p=>_PRET_ACTIF.includes(p.statut));
  const serieEnTransit = new Set(transEnCours.map(tr=>_SNZ(tr.serie)).filter(Boolean));

  // ── Pivot n° de série : rattacher les prêts actifs et transferts à chaque unité ──
  const pretParSerie = new Map();   // série normalisée -> prêt actif (le plus récent rattaché)
  pretsActifs.forEach(p=>{ pretArticlesOf(p).forEach(ar=>{ const sn=_SNZ(ar.num_serie); if(sn && !pretParSerie.has(sn)) pretParSerie.set(sn, p); }); });
  const transParSerie = new Map();  // série normalisée -> transfert en cours
  transEnCours.forEach(tr=>{ const sn=_SNZ(tr.serie); if(sn && !transParSerie.has(sn)) transParSerie.set(sn, tr); });
  const sansSerie = parcActif.filter(u=>!u.sn).length;
  const _aAvoir = d => !!(d && (d.a_avoir || (d.num_avoir && (''+d.num_avoir).trim())));
  // Démos marquées « Vendues » alors qu'un avoir existe : une vente annulée par avoir
  // devrait normalement être clôturée en « Retour ». À vérifier par l'utilisateur.
  const venduAvecAvoir = vendues.filter(u=>_aAvoir(u.rep)).length;

  // ── Trois onglets : En démo (en essai) · Disponibles (revenus) · Historique ──
  // Une unité vit dans « En démo » tant qu'elle est en essai, bascule en
  // « Disponibles » à son retour ; chaque stint terminé (stint antérieur =
  // changement de main, ou vente) est journalisé dans « Historique ».
  function parcRow(u, ep, mode){
    const d = ep;
    const sn = u.sn;
    const isHist = mode==='hist';
    const supersede = isHist && !d.demo_suivi_resultat;   // épisode passé non clôturé = changement de main
    const s = supersede ? {l:TR('Changé de main'),c:'#6b7280',ic:'ti-arrows-exchange'} : parcDemoStatut(d);
    const enMvt = !isHist && sn && serieEnTransit.has(sn);
    const pretLie = (!isHist && sn) ? pretParSerie.get(sn) : null;   // prêt actif rattaché (par n° de série)
    const pretHolder = pretLie ? (pretLie.client_nom_actuel || pretLie.distributeur_nom || '') : '';
    const detenteur = d.demo_suivi_resultat==='retour'
      ? (d.demo_showroom && !isHist ? TR('Showroom Paris') : 'Éloflex France')
      : (pretHolder || d.demo_localisation_actuelle || d.client_nom || d.distributeur_nom || '—');
    const echeance = (!isHist && pretLie && pretLie.date_retour_prevue) ? (''+pretLie.date_retour_prevue).slice(0,10) : (isHist ? null : d.demo_rappel_date);
    const echEchue = echeance && (''+echeance).slice(0,10) <= _today && d.demo_suivi_resultat!=='facture';
    const mise = d.date_livraison || d.date_commande;
    // Parcours de l'unité (épisodes chronologiques) pour l'info-bulle.
    const histSorted = u.hist.slice().sort((x,y)=>_recence(x).localeCompare(_recence(y)));
    const parcoursTxt = histSorted.map(h=>{
      const who = h.demo_localisation_actuelle||h.client_nom||h.distributeur_nom||'?';
      const r = h.demo_suivi_resultat==='facture'?TR('vendu'):h.demo_suivi_resultat==='retour'?TR('retour'):TR('en démo');
      return who+' ('+r+(_aAvoir(h)?', '+TR('avoir'):'')+')';
    }).join('  →  ');
    const cle = (d.modele||'')+' '+(d.num_serie||'')+' '+(detenteur||'')+' '+(d.demo_origine_nom||'')+' '+(pretHolder||'')+' '+parcoursTxt;
    const histBadge = (!isHist && u.hist.length>1)
      ? ` <span class="badge" style="background:var(--surface-2,#eef1f4);color:var(--text2);border:0.5px solid var(--border-s);font-size:11px;cursor:help" title="${TR('Parcours de l’unité')} : ${esc(parcoursTxt)}"><i class="ti ti-history" style="font-size:12px;margin-right:2px"></i>${u.hist.length} ${TR('épisodes')}</span>`
      : '';
    const serieCell = d.num_serie
      ? `<span class="mono">${esc(d.num_serie)}</span>`
      : `<span class="badge" style="background:var(--warning-bg);color:var(--warning);border:0.5px solid rgba(180,85,31,.3);font-size:11px" title="${TR('Renseignez le n° de série pour suivre l’unité physique et ses transferts')}"><i class="ti ti-alert-triangle" style="font-size:12px;margin-right:2px"></i>${TR('à renseigner')}</span>`;
    const pretBadgeHtml = pretLie
      ? ` <span class="badge" style="background:#7c3aed18;color:#7c3aed;border:0.5px solid #7c3aed44;font-size:11px;cursor:pointer" title="${TR('Prêt actif rattaché à cette unité')} — ${esc(PRET_FORMULES[pretLie.formule]||pretLie.formule||'')}${pretLie.date_retour_prevue?' · '+TR('retour prévu')+' '+fdate(pretLie.date_retour_prevue):''}" onclick="modalPret(${pretLie.id})"><i class="ti ti-file-certificate" style="font-size:12px;margin-right:2px"></i>${TR('prêt')}</span>`
      : '';
    // Réservation : unité promise à un distributeur en attente, à son retour.
    const resaBadge = (!isHist && d.demo_reservation)
      ? ` <span class="badge" style="background:#7c3aed18;color:#7c3aed;border:0.5px solid #7c3aed44;font-size:11px;cursor:pointer" title="${TR('Réservée au retour — cliquez pour modifier / retirer')}" onclick="reserverDemoRetour(${d.id},'${esc((d.demo_reservation||'').replace(/'/g,'&#39;'))}')"><i class="ti ti-bookmark" style="font-size:12px;margin-right:2px"></i>${TR('réservé')} : ${esc(d.demo_reservation)}</span>`
      : '';
    const aAvoir = _aAvoir(d);
    const avoirBadge = (d.demo_suivi_resultat==='facture' && aAvoir)
      ? ` <span class="badge" style="background:#dc262618;color:#dc2626;border:0.5px solid #dc262644;font-size:11px;cursor:pointer" title="${TR('Marquée Vendue mais un avoir existe')}${d.num_avoir?' ('+esc(d.num_avoir)+')':''} — ${TR('vente annulée par avoir : cliquez pour la clôturer en « Avoir » (sort du parc).')}" onclick="demoCloturer(${d.id},'avoir')"><i class="ti ti-alert-triangle" style="font-size:12px;margin-right:2px"></i>${TR('avoir ?')}</span>`
      : ((aAvoir && d.demo_suivi_resultat!=='avoir') ? ` <span class="badge" style="background:#f59e0b18;color:#b45309;border:0.5px solid #f59e0b44;font-size:11px" title="${TR('Un avoir est enregistré sur cette commande')}${d.num_avoir?' ('+esc(d.num_avoir)+')':''}"><i class="ti ti-receipt-refund" style="font-size:12px;margin-right:2px"></i>${TR('avoir')}</span>` : '');
    const voirBtn = `<button class="btn sm" title="${TR('Voir dans le suivi commandes')}" onclick="setView('commandes',{q:'${esc((d.num_serie||d.bdc||d.modele||'').replace(/'/g,'&#39;'))}'})"><i class="ti ti-arrow-right"></i></button>`;
    const actions = isHist
      ? voirBtn
      : `${!d.demo_suivi_resultat ? `<button class="btn sm" title="${TR('Retour à Éloflex France (redevient disponible)')}" onclick="demoCloturer(${d.id},'retour')"><i class="ti ti-truck-return"></i></button><button class="btn sm" title="${TR('Prolonger le rappel')}" onclick="demoProlonger(${d.id},'${d.demo_rappel_date||''}')"><i class="ti ti-calendar-plus"></i></button>` : ''}${d.demo_suivi_resultat==='retour' ? (d.demo_showroom
        ? `<button class="btn sm" title="${TR('Retirer du showroom (redevient « Disponible »)')}" onclick="demoShowroom(${d.id},false)" style="color:#9333ea"><i class="ti ti-building-store"></i><i class="ti ti-arrow-back-up" style="font-size:11px"></i></button>`
        : `<button class="btn sm" title="${TR('Mettre au showroom de Paris')}" onclick="demoShowroom(${d.id},true)"><i class="ti ti-building-store"></i></button>`) : ''}${d.demo_suivi_resultat!=='facture' ? `<button class="btn sm success" title="${TR('Marquer vendu / facturé')}" onclick="demoCloturer(${d.id},'facture')"><i class="ti ti-file-euro"></i></button>` : ''}<button class="btn sm" title="${TR('Clôturer en avoir (annulation — sort du parc)')}" onclick="demoCloturer(${d.id},'avoir')"><i class="ti ti-receipt-refund"></i></button><button class="btn sm" title="${TR('Compte rendu de retour démo (photos, contrôle, pièces, forfaits)')}" onclick="rdNouveau({commande_id:${d.id}${pretLie?', pret_id:'+pretLie.id:''}})"><i class="ti ti-clipboard-check"></i></button>${voirBtn}`;
    return `<tr data-k="${esc(cle.toLowerCase())}" data-echu="${(!isHist && d.rappel_echu)?1:0}" data-noserie="${(!isHist && !sn)?1:0}">
      <td><span class="badge" style="background:${s.c}22;color:${s.c};border:0.5px solid ${s.c}55"><i class="ti ${s.ic}" style="font-size:13px;margin-right:3px"></i>${s.l}</span>${enMvt?` <span class="badge ouvert" title="${TR('Un transfert est en cours pour ce n° de série')}"><i class="ti ti-arrows-exchange"></i></span>`:''}${avoirBadge}</td>
      <td style="font-weight:600">${esc(d.modele||'—')}${histBadge}</td>
      <td style="font-size:12px">${serieCell}</td>
      <td>${(!isHist && d.id)?`<span onclick="event.stopPropagation();modalCommande(${d.id})" title="${TR('Ouvrir la commande (compléter le n° de série)')}" style="cursor:pointer;color:var(--accent);text-decoration:underline;text-underline-offset:2px">${esc(detenteur)}</span>`:esc(detenteur)}${pretBadgeHtml}${resaBadge}</td>
      <td style="font-size:13px;color:var(--text2)">${d.demo_origine_nom?esc(d.demo_origine_nom):'—'}</td>
      <td style="white-space:nowrap">${fdate(mise)}${(!isHist && !d.demo_suivi_resultat && mise)?(()=>{const j=Math.round((new Date(_today+'T00:00:00')-new Date((''+mise).slice(0,10)+'T00:00:00'))/86400000);return j>=0?` <span style="color:${j>60?'var(--danger)':'var(--text3)'};font-size:11px">(${j} j)</span>`:'';})():''}</td>
      <td style="white-space:nowrap;${echEchue?'color:var(--danger);font-weight:600':''}">${echeance?fdate(echeance):'—'}</td>
      <td style="white-space:nowrap">${actions}</td>
    </tr>`;
  }

  const enDemoUnits = enEssai;                 // unités en essai (état courant)
  const dispoUnits  = disponibles;             // unités revenues, disponibles pour un autre essai
  // Historique : stints antérieurs (changements de main) + ventes (épisode terminal).
  const histList = [];
  unites.forEach(u=>{
    u.hist.forEach(ep=>{
      if(ep===u.rep){ if(_TERMINAL.includes(_stU(u))) histList.push({u,ep}); }  // vente / avoir = terminal → historique
      else histList.push({u,ep});                                       // stint antérieur → historique
    });
  });
  histList.sort((a,b)=> _recence(b.ep).localeCompare(_recence(a.ep)));

  const tableHead = `<thead><tr><th>${TR('Statut')}</th><th>${TR('Modèle')}</th><th>${TR('N° série')}</th><th>${TR('Détenteur')}</th><th>${TR('Origine')}</th><th>${TR('Date')}</th><th>${TR('Échéance')}</th><th></th></tr></thead>`;
  const mkTable = (rowsHtml, emptyMsg) => rowsHtml
    ? `<div class="table-wrap"><table class="t parc-tbl">${tableHead}<tbody>${rowsHtml}</tbody></table></div>`
    : `<div class="empty" style="padding:20px"><i class="ti ti-wheelchair"></i>${emptyMsg}</div>`;

  const tabDemoHtml  = mkTable(enDemoUnits.map(u=>parcRow(u,u.rep,'actif')).join(''), TR('Aucun fauteuil en essai actuellement.'));
  const tabDispoHtml = mkTable(dispoUnits.map(u=>parcRow(u,u.rep,'actif')).join(''), TR('Aucun fauteuil disponible (revenu) pour le moment.'));
  const tabShowHtml  = mkTable(showroom.map(u=>parcRow(u,u.rep,'actif')).join(''), TR('Aucun fauteuil au showroom. Depuis l’onglet « Disponibles », bouton')+' <i class="ti ti-building-store"></i>.');
  const tabHistHtml  = mkTable(histList.map(x=>parcRow(x.u,x.ep,'hist')).join(''), TR('Aucune démo dans l’historique.'));

  const _TABS=[['demo','ti-wheelchair',TR('En démo'),enDemoUnits.length],['dispo','ti-home-check',TR('Disponibles'),dispoUnits.length],['show','ti-building-store',TR('Showroom'),showroom.length],['hist','ti-history',TR('Historique'),histList.length]];
  const tabsBar = `<div style="display:flex;gap:2px;border-bottom:0.5px solid var(--border-s);margin-bottom:12px;flex-wrap:wrap">${_TABS.map(([k,ic,lbl,n])=>`<button class="parc-tab-btn" data-tab="${k}" onclick="parcSetTab('${k}')" style="cursor:pointer;border:none;border-bottom:2px solid ${PARC_TAB===k?'var(--accent)':'transparent'};background:none;color:${PARC_TAB===k?'var(--accent)':'var(--text2)'};font-weight:${PARC_TAB===k?'700':'500'};padding:9px 14px;font-size:14px"><i class="ti ${ic}" style="margin-right:5px"></i>${lbl} <span style="opacity:.6">(${n})</span></button>`).join('')}</div>`;

  const demoTable = `${tabsBar}
    <div style="margin-bottom:10px"><input class="form-input" id="parc-q" placeholder="${TR('Rechercher (modèle, série, distributeur…)')}" style="max-width:320px;padding:9px 12px" oninput="parcDemoFiltrer(this.value)"></div>
    <div class="parc-pane" data-tab="demo" style="${PARC_TAB==='demo'?'':'display:none'}">${tabDemoHtml}</div>
    <div class="parc-pane" data-tab="dispo" style="${PARC_TAB==='dispo'?'':'display:none'}">${tabDispoHtml}</div>
    <div class="parc-pane" data-tab="show" style="${PARC_TAB==='show'?'':'display:none'}">${tabShowHtml}</div>
    <div class="parc-pane" data-tab="hist" style="${PARC_TAB==='hist'?'':'display:none'}">${tabHistHtml}</div>`;

  const scT={'En préparation':'attente','En transit':'ouvert','Arrivé':'g','Annulé':'urgent'};
  const transTable = transferts.length ? `<div class="table-wrap"><table class="t">
      <thead><tr><th>${TR('Modèle')}</th><th>${TR('N° série')}</th><th>${TR('Départ')}</th><th>${TR('Arrivée')}</th><th>${TR('Statut')}</th><th>${TR('Départ')}</th><th>${TR('Arrivée')}</th></tr></thead>
      <tbody>${transferts.map(tr=>`<tr style="cursor:pointer" onclick="modalTransfert(${tr.id})">
        <td style="font-weight:600">${esc(tr.modele||'—')}</td>
        <td class="mono" style="font-size:12px">${esc(tr.serie||'—')}</td>
        <td>${esc(tr.client_depart_nom||'—')}</td>
        <td>${esc(tr.client_arrivee_nom||'—')}</td>
        <td><span class="badge ${scT[tr.statut]||''}">${esc(tr.statut||'')}</span></td>
        <td style="white-space:nowrap">${tr.date_depart?fd(tr.date_depart):'—'}</td>
        <td style="white-space:nowrap">${tr.date_arrivee?fd(tr.date_arrivee):'—'}</td>
      </tr>`).join('')}</tbody>
    </table></div>`
    : `<div style="font-size:13px;color:var(--text3);padding:8px 0">${TR('Aucun transfert enregistré.')}</div>`;

  const pretsTable = pretsActifs.length ? `<div class="table-wrap"><table class="t">
      <thead><tr><th>${TR('Distributeur')}</th><th>${TR('Matériel')}</th><th>${TR('Formule')}</th><th>${TR('Statut')}</th><th>${TR('Remise')}</th><th>${TR('Retour prévu')}</th></tr></thead>
      <tbody>${pretsActifs.map(p=>{
        const arts=pretArticlesOf(p); const mat=esc(arts.map(x=>x.designation).filter(Boolean).join(', ')||p.designation||'—');
        return `<tr style="cursor:pointer" onclick="modalPret(${p.id})">
        <td style="font-weight:600">${esc(p.client_nom_actuel||p.distributeur_nom||'—')}</td>
        <td>${mat}</td>
        <td style="font-size:13px">${esc(PRET_FORMULES[p.formule]||p.formule||'—')}</td>
        <td>${pretBadge(p.statut)}</td>
        <td style="white-space:nowrap">${p.date_remise?fd((''+p.date_remise).slice(0,10)):'—'}</td>
        <td style="white-space:nowrap">${p.date_retour_prevue?fd((''+p.date_retour_prevue).slice(0,10)):'—'}</td>
      </tr>`;}).join('')}</tbody>
    </table></div>`
    : `<div style="font-size:13px;color:var(--text3);padding:8px 0">${TR('Aucun prêt / essai actif.')}</div>`;

  // ── Planning (Gantt) des indisponibilités : un fauteuil en essai est indisponible
  // de sa mise en démo jusqu'à son échéance de retour. Repliable (affiché ou non). ──
  const planningUnits = enEssai.map(u=>{ const d=u.rep; return {
    modele: demoModele(d.modele),
    serie: d.num_serie || '',
    bdc: d.bdc || '',
    who: d.demo_localisation_actuelle || d.client_nom || d.distributeur_nom || '',
    start: d.date_livraison || d.date_commande || '',
    end: d.demo_rappel_date || '',
    echu: !!d.rappel_echu, finished:false
  };});
  // Essais TERMINÉS (retour / vendu / avoir / changement de main) — période close.
  // Fin = échéance si connue, sinon date de clôture (updated_at).
  const _resLbl = ep => ep.demo_suivi_resultat==='facture'?TR('vendu'):ep.demo_suivi_resultat==='avoir'?TR('avoir'):ep.demo_suivi_resultat==='retour'?TR('retour'):TR('changé de main');
  const planningHistUnits = histList.map(x=>{ const d=x.ep; return {
    modele: demoModele(d.modele),
    serie: d.num_serie || '',
    bdc: d.bdc || '',
    who: d.demo_localisation_actuelle || d.client_nom || d.distributeur_nom || '',
    start: d.date_livraison || d.date_commande || '',
    end: d.demo_retour_date || d.demo_rappel_date || (d.updated_at ? (''+d.updated_at).slice(0,10) : ''),
    echu:false, finished:true, resultat:_resLbl(d)
  };}).filter(u=>u.start);
  window._PARC_PLAN = { cur: planningUnits, hist: planningHistUnits };
  const _planInit = PARC_PLANNING_HIST ? planningUnits.concat(planningHistUnits) : planningUnits;

  // ── Modèles « sous tension » : 0 exemplaire disponible alors qu'au moins un est en essai ──
  // C'est le cas d'une 2ᵉ demande sur un modèle déjà sorti : on affiche la prochaine
  // libération (échéance de l'unité qui revient le plus tôt) et on propose de réserver
  // cette unité au retour, ou de commander un neuf à la Suède.
  const tensGrp = {};
  const _fam = m => demoModele(m).replace(/^Modèle\s+/i,'').trim().toUpperCase();
  enEssai.forEach(u=>{ if(_fam(u.rep.modele)==='S1') return; const k=demoModele(u.rep.modele); (tensGrp[k]||(tensGrp[k]={modele:k,essai:[],dispo:0})).essai.push(u); });
  disponibles.forEach(u=>{ if(_fam(u.rep.modele)==='S1') return; const k=demoModele(u.rep.modele); (tensGrp[k]||(tensGrp[k]={modele:k,essai:[],dispo:0})).dispo++; });
  const tension = Object.values(tensGrp).filter(g=>g.dispo===0 && g.essai.length>=1).map(g=>{
    const tri = g.essai.slice().sort((a,b)=>{ const da=a.rep.demo_rappel_date||'9999', db=b.rep.demo_rappel_date||'9999'; return (''+da).localeCompare(''+db); });
    return { modele:g.modele, nb:g.essai.length, next:tri[0].rep, essais:tri };
  }).sort((a,b)=> (a.next.demo_rappel_date||'9999').localeCompare(b.next.demo_rappel_date||'9999'));

  // ══ REFONTE — 5 zones : cockpit · actions · inventaire · unités (liste/planning) · secondaire ══
  const _dU = s => s ? Math.round((new Date((''+s).slice(0,10)+'T00:00:00') - new Date(_today+'T00:00:00'))/86400000) : null;
  const retoursProches = enEssai.filter(u=>{ const n=_dU(u.rep.demo_rappel_date); return n!==null && n<=30; }).length;

  // Zone 1 — Cockpit
  const _kpi=(l,v,c,s)=>`<div class="stat-card"><div class="stat-label">${l}</div><div class="stat-value" style="${c?`color:${c}`:''}">${v}</div><div style="font-size:11px;color:var(--text3);margin-top:2px">${s}</div></div>`;
  const cockpit = `<div class="grid-2" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin-bottom:14px">
    ${_kpi(TR('Parc actif'),parcActif.length,'var(--accent)',TR('unités possédées'))}
    ${_kpi(TR('Disponibles'),disponibles.length,'#2563eb',TR('prêtes à repartir'))}
    ${_kpi(TR('Showroom'),showroom.length,'#9333ea',TR('à Paris'))}
    ${_kpi(TR('En essai'),enEssai.length,'#0d9488',TR('chez un distributeur'))}
    ${_kpi(TR('Retours < 30 j'),retoursProches,echues.length?'var(--danger)':'',echues.length?`${TR('dont')} ${echues.length} ${TR('échus')}`:TR('à venir'))}
    ${_kpi(TR('Sous tension'),tension.length,tension.length?'#b45309':'',TR('modèles à 0 dispo'))}
    ${_kpi(TR('Vendues'),vendues.length,'var(--text2)',TR('cumul'))}
  </div>`;

  // Zone 2 — Actions requises (toutes les alertes, priorisées, au même endroit)
  const _actRow=(ic,bg,fg,titre,detail,btns)=>`<div style="display:flex;align-items:center;gap:13px;padding:12px 16px;border-top:0.5px solid var(--border-s)">
    <div style="width:30px;height:30px;border-radius:8px;display:grid;place-items:center;flex:none;background:${bg};color:${fg}"><i class="ti ${ic}"></i></div>
    <div style="flex:1;min-width:0"><div style="font-weight:700">${titre}</div>${detail?`<div style="color:var(--text3);font-size:12.5px">${detail}</div>`:''}</div>
    <div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end">${btns||''}</div></div>`;
  const acts=[];
  if(echues.length) acts.push(_actRow('ti-alert-triangle','#dc262618','#dc2626',
    `${echues.length} ${TR('rappel(s) de retour échu(s)')}`,
    echues.slice(0,3).map(u=>esc(demoModele(u.rep.modele)+' — '+(u.rep.demo_localisation_actuelle||u.rep.client_nom||u.rep.distributeur_nom||''))).join(' · '),
    `<button class="btn sm" onclick="parcFocus('echu')">${TR('Voir')}</button>`));
  if(tension.length) acts.push(_actRow('ti-alert-triangle','#f59e0b18','#b45309',
    `${tension.length} ${TR('modèle(s) sous tension')}`,
    tension.map(tg=>esc(tg.modele+' — '+TR('dispo')+' '+(tg.next.demo_rappel_date?fdate(tg.next.demo_rappel_date):'?'))).join(' · '),
    `<button class="btn sm" onclick="reserverDemoRetour(${tension[0].next.id},'')">${TR('Réserver')}</button><button class="btn sm primary" onclick="setView('commande-suede')"><i class="ti ti-truck-delivery"></i>${TR('Suède')}</button>`));
  if(venduAvecAvoir) acts.push(_actRow('ti-receipt-refund','#f59e0b18','#b45309',
    `${venduAvecAvoir} ${TR('démo(s) « Vendue » avec un avoir')}`, TR('vente annulée : à requalifier en « Avoir »'),
    `<button class="btn sm" onclick="parcGoTab('hist')">${TR('Historique')}</button>`));
  if(sansSerie) acts.push(_actRow('ti-hash','#0d948818','#0d9488',
    `${sansSerie} ${TR('démo(s) sans n° de série')}`, TR('à renseigner pour un suivi fiable à l’unité'),
    `<button class="btn sm" onclick="parcFocus('noserie')">${TR('Compléter')}</button>`));
  const actionsCard = acts.length
    ? `<div class="card" style="margin-bottom:14px"><div class="section-title"><i class="ti ti-checklist"></i>${TR('Actions requises')}</div>${acts.join('')}</div>`
    : `<div class="card" style="margin-bottom:14px;display:flex;align-items:center;gap:10px;padding:14px 16px;color:#0c5c3c"><i class="ti ti-circle-check" style="font-size:18px"></i>${TR('Rien à signaler — parc à jour.')}</div>`;

  // Zone 3 — Inventaire par modèle (hors S1), source unique
  const _isS1=k=>k.replace(/^Modèle\s+/i,'').trim().toUpperCase()==='S1';
  const inv={};
  parcActif.forEach(u=>{
    const k=demoModele(u.rep.modele); if(_isS1(k))return;
    const g=inv[k]||(inv[k]={m:k,essai:0,dispo:0,show:0,units:[]});
    const d=u.rep, enRetour=_stU(u)==='retour', auShow=enRetour&&!!d.demo_showroom;
    if(auShow)g.show++; else if(enRetour)g.dispo++; else g.essai++;
    const distrib=auShow?TR('Showroom Paris'):enRetour?'Éloflex France':(d.demo_localisation_actuelle||d.client_nom||d.distributeur_nom||'—');
    g.units.push({ id:d.id, serie:(u.sn||d.num_serie||''), distrib, dispo:enRetour, show:auShow, echeance:(!enRetour?(d.demo_rappel_date||''):'') });
  });
  // Dates de prêt souhaitées, rattachées au modèle (même sans unité au parc)
  (window._PARC_SOUHAITS||[]).forEach(sw=>{ const k=demoModele(sw.modele); if(_isS1(k))return; const g=inv[k]||(inv[k]={m:k,essai:0,dispo:0,show:0,units:[]}); (g.souhaits||(g.souhaits=[])).push(sw); });
  // Nombre de distributeurs distincts détenant le modèle (hors "Éloflex France" et inconnus)
  Object.values(inv).forEach(g=>{
    g.units.sort((a,b)=> (a.dispo-b.dispo) || String(a.distrib).localeCompare(String(b.distrib)));
    const enEssaiU=g.units.filter(x=>!x.dispo && x.distrib && x.distrib!=='—' && x.distrib!=='Éloflex France');
    g.distribNoms=[...new Set(enEssaiU.map(x=>x.distrib))].sort((a,b)=>a.localeCompare(b));
    g.nbDistrib=g.distribNoms.length;
    // Distributeur → id de sa 1ʳᵉ commande (pour ouvrir la fiche au clic sur la pastille)
    g.distribCmd={}; enEssaiU.forEach(x=>{ if(g.distribCmd[x.distrib]==null && x.id) g.distribCmd[x.distrib]=x.id; });
  });
  const invList=Object.values(inv).sort((a,b)=>(b.essai+b.dispo+b.show)-(a.essai+a.dispo+a.show)||a.m.localeCompare(b.m));
  window._PARC_MODELES = invList.map(g=>g.m);
  const invTot=invList.reduce((t,g)=>({e:t.e+g.essai,d:t.d+g.dispo,s:t.s+g.show,p:t.p+g.essai+g.dispo+g.show}),{e:0,d:0,s:0,p:0});
  // Pastilles « prêt souhaité » (clic = modifier) + bouton d'ajout
  const _souhaitCell=(g)=>{
    const l=(g.souhaits||[]).slice().sort((a,b)=>String(a.date_souhaitee).localeCompare(String(b.date_souhaitee)));
    const chips=l.map(sw=>{ const passe=String(sw.date_souhaitee)<_today; const env=!!sw.rappel_envoye_at;
      const tip=TR('Prêt souhaité le')+' '+fdate(sw.date_souhaitee)+(sw.pour_qui?' — '+sw.pour_qui:'')+'\n'+(env?TR('Rappel envoyé à')+' '+(sw.email||''):TR('Rappel le')+' '+fdate(sw.date_rappel)+' → '+(sw.email||''))+(sw.note?'\n'+sw.note:'');
      return `<span onclick="event.stopPropagation();pretSouhaitModal(${sw.id})" title="${esc(tip)}" style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;font-size:11.5px;padding:2px 7px;border-radius:10px;white-space:nowrap;background:${passe?'#6b728014':'#9333ea14'};color:${passe?'var(--text3)':'#7e22ce'};border:0.5px solid ${passe?'#6b728044':'#9333ea44'}"><i class="ti ${env?'ti-bell-check':'ti-bell'}" style="font-size:12px"></i>${fdate(sw.date_souhaitee)}${sw.pour_qui?' · '+esc(String(sw.pour_qui).slice(0,22)):''}</span>`; }).join('');
    return `<div style="display:flex;flex-wrap:wrap;gap:3px;align-items:center">${chips}<button class="btn sm" style="padding:1px 6px;font-size:11px" title="${TR('Ajouter une date de prêt souhaitée (avec rappel par mail)')}" onclick="event.stopPropagation();pretSouhaitModal(null,'${esc(g.m).replace(/'/g,'&#39;')}')"><i class="ti ti-calendar-plus"></i></button></div>`;
  };
  const nbReco=invList.filter(g=>g.dispo===0&&(g.essai+g.dispo)>0).length;
  const _okBadge=`<span class="badge" style="background:#0d948818;color:#0d9488;border:0.5px solid #0d948844;font-size:11px">OK</span>`;
  const _recoBadge=`<span class="badge" style="background:#f59e0b18;color:#b45309;border:0.5px solid #f59e0b44;font-size:11px">${TR('à recommander ?')}</span>`;
  // Détail dépliable des unités d'un modèle (n° série + distributeur détenteur)
  const _invDetail=(g)=>`<div style="padding:8px 10px 12px">
    <table style="width:100%;font-size:13px;border-collapse:collapse">
      <thead><tr style="color:var(--text3)"><th style="text-align:left;padding:8px 8px">${TR('N° série')}</th><th style="text-align:left;padding:8px 8px">${TR('Distributeur')}</th><th style="text-align:left;padding:8px 8px">${TR('Statut')}</th><th style="text-align:left;padding:8px 8px">${TR('Échéance')}</th></tr></thead>
      <tbody>${g.units.map(x=>`<tr style="border-top:0.5px solid var(--border-s)">
        <td style="padding:22px 8px;font-family:monospace">${x.serie?esc(x.serie):'<span style=\"color:var(--text3)\">—</span>'}</td>
        <td style="padding:22px 8px;font-weight:600">${x.id?`<span onclick="event.stopPropagation();modalCommande(${x.id})" title="${TR('Ouvrir la commande (compléter le n° de série)')}" style="cursor:pointer;color:var(--accent);text-decoration:underline;text-underline-offset:2px">${esc(x.distrib)}</span>`:esc(x.distrib)}</td>
        <td style="padding:22px 8px">${x.show?`<span class="badge" style="font-size:11px;background:#9333ea18;color:#9333ea;border:0.5px solid #9333ea44">${TR('Showroom')}</span>`:x.dispo?`<span class="badge g" style="font-size:11px">${TR('Disponible')}</span>`:`<span class="badge ouvert" style="font-size:11px">${TR('En essai')}</span>`}</td>
        <td style="padding:22px 8px;color:var(--text2)">${x.echeance?fdate(x.echeance):'—'}</td></tr>`).join('')}</tbody>
    </table></div>`;
  const inventaireCard = `<div class="card" style="margin-bottom:14px"><div class="section-title"><i class="ti ti-list-numbers"></i>${TR('Inventaire par modèle')} <span style="font-size:12px;font-weight:400;color:var(--text3)">· ${TR('hors S1')} · ${TR('cliquez un modèle pour le détail')}</span>${nbReco?`<span style="margin-left:auto"><span class="badge" style="background:#f59e0b18;color:#b45309;border:0.5px solid #f59e0b44;font-size:11px">${nbReco} ${TR('à recommander')}</span></span>`:''}</div>
    <div class="table-wrap"><table class="t">
      <thead><tr><th>${TR('Modèle')}</th><th style="text-align:center">${TR('En essai')}</th><th style="text-align:center">${TR('Disponibles')}</th><th style="text-align:center" title="${TR('Démos au showroom de Paris (prêtables ou vendables)')}">${TR('Showroom')}</th><th style="text-align:center">${TR('Total parc')}</th><th>${TR('Prêt souhaité')}</th><th>${TR('Distributeurs')}</th><th>${TR('Statut')}</th></tr></thead>
      <tbody>${invList.length?invList.map((g,i)=>{const tot=g.essai+g.dispo+g.show;const reco=g.dispo===0&&tot>0;return `<tr onclick="parcInvToggle(${i})" style="cursor:pointer">
        <td style="font-weight:600"><i class="ti ti-chevron-right" id="inv-chev-${i}" style="font-size:13px;color:var(--text3);margin-right:4px"></i>${esc(g.m)}</td>
        <td style="text-align:center">${g.essai}</td>
        <td style="text-align:center;font-weight:600;color:${g.dispo===0?'var(--danger)':'#2563eb'}">${g.dispo}</td>
        <td style="text-align:center;font-weight:600;color:${g.show?'#9333ea':'var(--text3)'}">${g.show}</td>
        <td style="text-align:center;font-weight:700">${tot}</td>
        <td>${_souhaitCell(g)}</td>
        <td>${g.distribNoms.length?`<div style="display:flex;flex-wrap:wrap;gap:3px">${g.distribNoms.map(n=>_pastilleDistrib(n,g.distribCmd[n])).join('')}</div>`:'<span style="color:var(--text3)">—</span>'}</td>
        <td>${reco?_recoBadge:(tot>0?_okBadge:'<span style="color:var(--text3);font-size:12px">—</span>')}</td></tr>
        <tr id="inv-det-${i}" style="display:none"><td colspan="8" style="padding:0;background:var(--bg)">${_invDetail(g)}</td></tr>`;}).join(''):`<tr><td colspan="8" style="color:var(--text3);font-size:13px">${TR('Aucun fauteuil de démo actif.')}</td></tr>`}
      <tr style="border-top:2px solid var(--border)"><td style="font-weight:700">${TR('Total')}</td><td style="text-align:center;font-weight:700">${invTot.e}</td><td style="text-align:center;font-weight:700">${invTot.d}</td><td style="text-align:center;font-weight:700;color:#9333ea">${invTot.s}</td><td style="text-align:center;font-weight:700">${invTot.p}</td><td></td><td></td><td></td></tr>
      </tbody></table></div></div>`;

  // Zone 4 — Unités : liste OU planning sur les mêmes données
  const _segCss=`<style>.pd-seg{display:inline-flex;background:var(--surface-2,#eef1f4);border:0.5px solid var(--border-s);border-radius:9px;padding:3px}.pd-seg button{border:0;background:transparent;color:var(--text2);font:inherit;font-size:12.5px;font-weight:600;padding:6px 13px;border-radius:7px;cursor:pointer}.pd-seg button.on{background:var(--surface,#fff);color:var(--accent);box-shadow:0 1px 2px rgba(0,0,0,.08)}
  @keyframes pdFlash{0%,100%{background:transparent}20%,70%{background:#fde68a66}}
  tr.pd-flash>td{animation:pdFlash 1.05s ease-in-out 3;box-shadow:inset 3px 0 0 #f59e0b}</style>`;
  const unitesCard = _segCss+`<div class="card" style="margin-bottom:14px">
    <div class="section-title"><i class="ti ti-list-details"></i>${TR('Unités')}<span style="margin-left:auto" class="pd-seg"><button id="pd-v-list" class="${PARC_UNIT_VIEW==='list'?'on':''}" onclick="parcSetUnitView('list')"><i class="ti ti-list"></i> ${TR('Liste')}</button><button id="pd-v-plan" class="${PARC_UNIT_VIEW==='plan'?'on':''}" onclick="parcSetUnitView('plan')"><i class="ti ti-timeline"></i> ${TR('Planning')}</button></span></div>
    <div id="parc-unit-list" style="${PARC_UNIT_VIEW==='list'?'':'display:none'}">${demoTable}</div>
    <div id="parc-unit-plan" style="${PARC_UNIT_VIEW==='plan'?'':'display:none'}">
      <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;cursor:pointer;color:var(--text2);margin-bottom:10px"><input type="checkbox" ${PARC_PLANNING_HIST?'checked':''} onchange="parcToggleHist(this.checked)"> ${TR('Inclure les essais terminés')}${planningHistUnits.length?` (${planningHistUnits.length})`:''}</label>
      <div id="parc-planning-content">${buildParcPlanning(_planInit)}</div>
    </div></div>`;

  // Zone 5 — Secondaire (replié) : l'essentiel remonte déjà en badges dans les lignes
  const secondary = `<details class="card" style="margin-bottom:10px"><summary style="cursor:pointer;list-style:none;padding:13px 16px;font-weight:700;font-size:14px;display:flex;align-items:center;gap:8px"><i class="ti ti-arrows-exchange"></i>${TR('Transferts en cours')} <span class="badge" style="font-size:11px">${transEnCours.length}</span><span style="margin-left:auto;color:var(--accent);font-size:12px" onclick="event.preventDefault();setView('transferts')">${TR('Gérer')} →</span></summary><div style="padding:0 4px 8px">${transTable}</div></details>
    <details class="card"><summary style="cursor:pointer;list-style:none;padding:13px 16px;font-weight:700;font-size:14px;display:flex;align-items:center;gap:8px"><i class="ti ti-file-certificate"></i>${TR('Prêts / essais actifs')} <span class="badge" style="font-size:11px">${pretsActifs.length}</span><span style="margin-left:auto;color:var(--accent);font-size:12px" onclick="event.preventDefault();setView('prets')">${TR('Gérer')} →</span></summary><div style="padding:0 4px 8px">${pretsTable}</div></details>`;

  c.innerHTML = cockpit + actionsCard + inventaireCard + unitesCard + secondary;
}
window.renderParcDemo = renderParcDemo;
function parcDemoFiltrer(v){
  const q=(v||'').toLowerCase().trim();
  document.querySelectorAll('.parc-tbl tbody tr').forEach(tr=>{
    tr.style.display = (!q || (tr.getAttribute('data-k')||'').includes(q)) ? '' : 'none';
  });
}
window.parcDemoFiltrer = parcDemoFiltrer;
function parcSetTab(k){
  PARC_TAB = k;
  document.querySelectorAll('.parc-pane').forEach(p=>{ p.style.display = (p.getAttribute('data-tab')===k)?'':'none'; });
  document.querySelectorAll('.parc-tab-btn').forEach(b=>{ const on=b.getAttribute('data-tab')===k; b.style.borderBottom='2px solid '+(on?'var(--accent)':'transparent'); b.style.color=on?'var(--accent)':'var(--text2)'; b.style.fontWeight=on?'700':'500'; });
}
window.parcSetTab = parcSetTab;

function parcSetUnitView(v){
  PARC_UNIT_VIEW = v;
  const L=document.getElementById('parc-unit-list'), P=document.getElementById('parc-unit-plan');
  if(L) L.style.display = v==='list' ? '' : 'none';
  if(P) P.style.display = v==='plan' ? '' : 'none';
  const bl=document.getElementById('pd-v-list'), bp=document.getElementById('pd-v-plan');
  if(bl) bl.classList.toggle('on', v==='list');
  if(bp) bp.classList.toggle('on', v==='plan');
}
window.parcSetUnitView = parcSetUnitView;
// Ouvre la liste sur un onglet précis (depuis les « Actions requises »).
function parcGoTab(tab){
  parcSetUnitView('list');
  parcSetTab(tab);
  const el=document.getElementById('parc-unit-list');
  if(el && el.scrollIntoView) el.scrollIntoView({behavior:'smooth', block:'start'});
}
window.parcGoTab = parcGoTab;

// Depuis une « Action requise » : ouvre la liste, va sur le bon onglet et met en
// évidence (surbrillance + défilement) les unités concernées (échues, sans n° de série).
function parcFocus(kind){
  parcSetUnitView('list');
  const sel = kind==='noserie' ? 'tr[data-noserie="1"]' : 'tr[data-echu="1"]';
  // On cherche l'onglet (En démo / Disponibles / Historique) qui contient les lignes visées.
  let targetTab='demo', rows=[];
  for(const t of ['demo','dispo','show','hist']){
    const pane=document.querySelector('.parc-pane[data-tab="'+t+'"]');
    if(!pane) continue;
    const r=pane.querySelectorAll(sel);
    if(r.length){ targetTab=t; rows=Array.from(r); break; }
  }
  parcSetTab(targetTab);
  const list=document.getElementById('parc-unit-list');
  if(list && list.scrollIntoView) list.scrollIntoView({behavior:'smooth', block:'start'});
  if(rows.length){
    setTimeout(()=>{
      rows.forEach(r=>r.classList.add('pd-flash'));
      if(rows[0].scrollIntoView) rows[0].scrollIntoView({behavior:'smooth', block:'center'});
      setTimeout(()=>rows.forEach(r=>r.classList.remove('pd-flash')), 3200);
    }, 300);
  }
}
window.parcFocus = parcFocus;

// Déplie/replie le détail d'un modèle dans l'« Inventaire par modèle » (liste des unités + distributeurs).
function parcInvToggle(i){
  var det=document.getElementById('inv-det-'+i), chev=document.getElementById('inv-chev-'+i);
  if(!det) return;
  var open = det.style.display==='none';
  det.style.display = open ? '' : 'none';
  if(chev){ chev.classList.toggle('ti-chevron-right', !open); chev.classList.toggle('ti-chevron-down', open); }
}
window.parcInvToggle = parcInvToggle;

// Pastille distributeur (initiales + couleur déterministe), nom complet au survol.
// Si un id de commande est fourni, un clic ouvre la fiche commande en pop-up.
function _pastilleDistrib(nom, cmdId){
  var n=String(nom||'').trim(); if(!n) return '';
  var parts=n.split(/\s+/).filter(Boolean);
  var ini=((parts[0]?parts[0][0]:'')+(parts[1]?parts[1][0]:'')).toUpperCase() || (n[0]||'?').toUpperCase();
  var h=0; for(var i=0;i<n.length;i++){ h=(h*31+n.charCodeAt(i))%360; }
  var click = cmdId ? ' onclick="event.stopPropagation();modalCommande('+cmdId+')" ' : '';
  var cur = cmdId ? 'pointer' : 'default';
  var titre = cmdId ? esc(n)+' — '+TR('ouvrir la commande') : esc(n);
  return '<span'+click+' title="'+titre+'" style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:hsl('+h+',55%,45%);color:#fff;font-size:10px;font-weight:700;cursor:'+cur+'">'+esc(ini)+'</span>';
}
window._pastilleDistrib = _pastilleDistrib;

function parcTogglePlanning(){
  PARC_PLANNING = !PARC_PLANNING;
  const el = document.getElementById('parc-planning-body');
  const btn = document.getElementById('parc-planning-btn');
  if(el) el.style.display = PARC_PLANNING ? '' : 'none';
  if(btn) btn.innerHTML = `<i class="ti ti-${PARC_PLANNING?'eye-off':'timeline'}"></i>${PARC_PLANNING?TR('Masquer le planning'):TR('Afficher le planning')}`;
}
window.parcTogglePlanning = parcTogglePlanning;

// Bascule l'inclusion des essais terminés dans le planning, sans recharger la vue.
function parcToggleHist(on){
  PARC_PLANNING_HIST = !!on;
  parcRenderPlanningBody();
}
window.parcToggleHist = parcToggleHist;
function parcRenderPlanningBody(){
  const host = document.getElementById('parc-planning-content');
  if(!host || !window._PARC_PLAN) return;
  const P = window._PARC_PLAN;
  const units = PARC_PLANNING_HIST ? P.cur.concat(P.hist) : P.cur;
  host.innerHTML = buildParcPlanning(units);
}
window.parcRenderPlanningBody = parcRenderPlanningBody;

// Construit le planning (Gantt) des périodes d'indisponibilité des démos en essai.
// units: [{modele, serie, bdc, who, start, end, echu}]
function buildParcPlanning(units){
  const _MOIS=['janv.','févr.','mars','avr.','mai','juin','juil.','août','sept.','oct.','nov.','déc.'];
  const _d = s => s ? new Date((''+s).slice(0,10)+'T00:00:00') : null;
  const rows = units.filter(u=>u.start).map(u=>({...u, sd:_d(u.start), ed: u.end?_d(u.end):null}))
                    .sort((a,b)=> (a.modele||'').localeCompare(b.modele||'') || a.sd-b.sd);
  if(!rows.length) return `<div style="font-size:13px;color:var(--text3);padding:12px">${TR('Aucune période d’indisponibilité à afficher (aucun fauteuil en essai avec date).')}</div>`;
  const today = new Date(new Date().toISOString().slice(0,10)+'T00:00:00');
  const times = rows.flatMap(r=>[r.sd.getTime(), (r.ed||r.sd).getTime()]).concat([today.getTime()]);
  let min = new Date(Math.min(...times)), max = new Date(Math.max(...times));
  min = new Date(min.getFullYear(), min.getMonth(), 1);
  max = new Date(max.getFullYear(), max.getMonth()+1, 0);
  const span = (max - min) || 1;
  const pos = d => ((d - min) / span) * 100;
  // largeur mini : ~70px par mois pour rester lisible
  let months=0; { let c=new Date(min); while(c<=max){ months++; c=new Date(c.getFullYear(), c.getMonth()+1, 1); } }
  const trackMin = Math.max(560, months*70);
  // graduations mensuelles
  let ticks=''; { let c=new Date(min.getFullYear(), min.getMonth(), 1);
    while(c<=max){ const p=pos(c); ticks += `<div style="position:absolute;left:${p}%;top:0;bottom:0;border-left:1px solid var(--border-s)"></div>`
      + `<div style="position:absolute;left:${p}%;top:0;font-size:11px;color:var(--text3);padding-left:3px;white-space:nowrap">${_MOIS[c.getMonth()]} ${(''+c.getFullYear()).slice(2)}</div>`;
      c=new Date(c.getFullYear(), c.getMonth()+1, 1); } }
  const todayP = pos(today);
  const todayLine = (today>=min && today<=max) ? `<div style="position:absolute;left:${todayP}%;top:0;bottom:0;border-left:2px solid #dc2626;z-index:2" title="${TR('Aujourd’hui')}"></div>` : '';
  const fdt = d => d ? fd(d.toISOString().slice(0,10)) : '—';
  const rowsHtml = rows.map(r=>{
    const left = Math.max(0, pos(r.sd));
    const endD = r.ed || max;                          // sans échéance → jusqu'au bord
    const width = Math.max(1.2, pos(endD) - left);
    const col = r.finished ? '#94a3b8' : (r.echu ? '#dc2626' : '#0d9488');   // gris = essai terminé
    const openEnd = !r.ed;
    const tip = `${r.who||'—'} · ${TR('Série')} : ${r.serie||'—'} · ${TR('BDC')} : ${r.bdc||'—'} · ${fdt(r.sd)} → ${r.ed?fdt(r.ed):TR('sans échéance')}${r.finished&&r.resultat?' · '+r.resultat:''}`;
    const bar = `<div style="position:absolute;left:${left}%;width:${width}%;top:5px;height:20px;border-radius:5px;background:${openEnd&&!r.finished?`repeating-linear-gradient(45deg,${col},${col} 6px,${col}bb 6px,${col}bb 12px)`:col};opacity:${r.finished?'.7':'1'};cursor:default;box-shadow:0 1px 2px rgba(0,0,0,.15)" title="${esc(tip)}"></div>`;
    return `<div style="display:flex;align-items:stretch;border-top:0.5px solid var(--border-s)">
      <div style="width:150px;flex:none;padding:6px 8px;font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;${r.finished?'color:var(--text2)':''}" title="${esc((r.modele||'')+' · '+(r.serie||''))}">${esc(r.modele||'—')}${r.serie?` <span style="color:var(--text3);font-weight:400">${esc(r.serie)}</span>`:''}</div>
      <div style="position:relative;flex:1;min-width:${trackMin}px;height:30px">${bar}</div>
    </div>`;
  }).join('');
  return `<div style="overflow-x:auto">
    <div style="min-width:${150+trackMin}px">
      <div style="display:flex"><div style="width:150px;flex:none"></div><div style="position:relative;flex:1;min-width:${trackMin}px;height:20px">${ticks}</div></div>
      <div style="position:relative">${todayLine}${rowsHtml}</div>
    </div>
    <div style="margin-top:10px;display:flex;gap:16px;font-size:11px;color:var(--text3);flex-wrap:wrap">
      <span><span style="display:inline-block;width:14px;height:9px;background:#0d9488;border-radius:2px;margin-right:4px;vertical-align:-1px"></span>${TR('Indisponible (en essai)')}</span>
      <span><span style="display:inline-block;width:14px;height:9px;background:#dc2626;border-radius:2px;margin-right:4px;vertical-align:-1px"></span>${TR('Échéance dépassée')}</span>
      <span><span style="display:inline-block;width:14px;height:9px;background:repeating-linear-gradient(45deg,#0d9488,#0d9488 3px,#0d9488bb 3px,#0d9488bb 6px);border-radius:2px;margin-right:4px;vertical-align:-1px"></span>${TR('Sans échéance renseignée')}</span>
      <span><span style="display:inline-block;width:14px;height:9px;background:#94a3b8;border-radius:2px;margin-right:4px;vertical-align:-1px"></span>${TR('Essai terminé')}</span>
      <span style="color:#dc2626">| ${TR('Aujourd’hui')}</span>
    </div>
  </div>`;
}
window.buildParcPlanning = buildParcPlanning;

async function modalTransfert(id, ouvrirPdf, pre){
  const d = id ? await API.transfert(id) : Object.assign({}, pre||{});
  TMP_CLIENTS = await API.clients();
  window._TR_DOCS = []; window._TR_DSV = {};
  let docs = []; if(id){ try{ docs = await API.transfertDocuments(id); }catch(_){} }
  showModal(`<div class="modal-header"><i class="ti ti-arrows-exchange" style="font-size:19px;color:var(--accent)"></i><h2>${id?t('transferts_modal_edit'):t('transferts_modal_new')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div id="tr-dsv-zone" style="border:1.5px dashed #9cc3ea;background:#f3f8fd;border-radius:10px;padding:10px 12px;margin-bottom:12px"
        ondragover="event.preventDefault();this.style.background='#e3effb'" ondragleave="this.style.background='#f3f8fd'"
        ondrop="event.preventDefault();this.style.background='#f3f8fd';trDsvFichiers(event.dataTransfer.files)">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
          <i class="ti ti-file-import" style="font-size:22px;color:var(--accent)"></i>
          <div style="flex:1;min-width:200px;font-size:13px"><b>${TR('Documents DSV')}</b> — ${TR('déposez les 2 PDF (ici ou chacun dans sa case) : ils sont reconnus automatiquement, et fauteuil, distributeurs, dates et n° de suivi sont remplis. Les 2 PDF sont joints au mail du distributeur.')}</div>
          <label class="btn sm" style="cursor:pointer" title="${TR('Sélectionnez les 2 PDF en même temps')}"><i class="ti ti-upload"></i> ${TR('Choisir les 2 PDF')}<input type="file" id="tr-dsv-input" accept="application/pdf" multiple style="display:none" onchange="trDsvFichiers(this.files);this.value=''"></label>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px">
          ${[['etiquette','ti-barcode',TR('Étiquette à imprimer'),'booking-barcode-…'],['bon','ti-file-text',TR('Bon de transport'),'summary-…']].map(([k,ic,lib,ex])=>`
          <div id="tr-dsv-case-${k}" style="background:#fff;border:1px solid var(--border);border-radius:9px;padding:8px 10px"
            ondragover="event.preventDefault();event.stopPropagation();this.style.borderColor='var(--accent)'" ondragleave="this.style.borderColor=''"
            ondrop="event.preventDefault();event.stopPropagation();this.style.borderColor='';trDsvFichiers(event.dataTransfer.files,'${k}')">
            <div style="display:flex;align-items:center;gap:8px">
              <i class="ti ${ic}" style="font-size:18px;color:var(--accent)"></i>
              <div style="flex:1;min-width:0"><b style="font-size:13px">${lib}</b> <span style="font-size:11.5px;color:var(--text3)">(${ex})</span>
                <div id="tr-dsv-etat-${k}" style="font-size:12px;color:var(--text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${TR('Aucun fichier')}</div></div>
              <label class="btn sm" style="cursor:pointer"><i class="ti ti-upload"></i><input type="file" accept="application/pdf" style="display:none" onchange="trDsvFichiers(this.files,'${k}');this.value=''"></label>
            </div>
          </div>`).join('')}
        </div>
        <div id="tr-dsv-res" style="font-size:12.5px;margin-top:6px"></div>
        <div id="tr-docs-liste" style="font-size:12.5px;margin-top:4px">${docs.map(x=>`<span style="display:inline-flex;align-items:center;gap:4px;background:#fff;border:0.5px solid var(--border);border-radius:99px;padding:2px 9px;margin:2px 4px 2px 0"><i class="ti ti-file-type-pdf" style="color:#d33"></i><a href="/api/transferts/${id}/documents/${x.id}" target="_blank" rel="noopener" style="color:inherit">${esc(x.nom)}</a><i class="ti ti-x" style="cursor:pointer;color:var(--text3)" title="${TR('Retirer')}" onclick="trSupprDoc(${id},${x.id},this)"></i></span>`).join('')}</div>
      </div>
      ${id?`<div id="etat-zone-transferts" style="margin-bottom:12px"></div>`:''}
      <input type="hidden" id="tr-pret-id" value="${d.pret_id?d.pret_id:(id?'0':'')}" ${(!id&&pre&&pre.pret_id)?'data-choisi="1"':''}>
      <div id="tr-pret-zone" style="margin-bottom:12px"></div>
      ${id?`<div id="tr-liens-fauteuil"></div>`:''}
      <div class="form-group">
        <label class="form-label">${t('transferts_fauteuil')}</label>
        <div style="position:relative">
          <input class="form-input" id="tr-fauteuil-search" autocomplete="off"
            placeholder="${TR("Taper n° de série, modèle ou distributeur…")}"
            value="${d.modele?esc(d.modele+' — '+d.serie):''}"
            oninput="searchFauteuilTransfert(this.value)"
            onfocus="if(this.value.length>=2)searchFauteuilTransfert(this.value)"
            onblur="setTimeout(()=>{const dd=document.getElementById('tr-fauteuil-drop');if(dd)dd.style.display='none'},150)">
          <input type="hidden" id="tr-fauteuil-id" value="${d.fauteuil_id||''}">
          <div id="tr-fauteuil-drop" class="piece-dropdown" style="display:none"></div>
        </div>
      </div>
      <div class="divider"></div>
      <div class="grid-2">
        <div class="form-group">
          <label class="form-label">${t('transferts_client_depart')}</label>
          <div style="position:relative">
            <input class="form-input" id="tr-depart-search" autocomplete="off"
              placeholder="${t('select_client')}"
              value="${d.client_depart_nom?esc(d.client_depart_nom):''}"
              oninput="document.getElementById('tr-depart-id').value='';searchClientsTransfert(this.value,'depart')"
              onfocus="searchClientsTransfert(this.value,'depart')"
              onblur="setTimeout(()=>{const dd=document.getElementById('tr-depart-drop');if(dd)dd.style.display='none'},150)">
            <input type="hidden" id="tr-depart-id" value="${d.client_depart_id||''}">
            <div id="tr-depart-drop" class="piece-dropdown" style="display:none"></div>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">${t('transferts_client_arrivee')}</label>
          <div style="position:relative">
            <input class="form-input" id="tr-arrivee-search" autocomplete="off"
              placeholder="${t('select_client')}"
              value="${d.client_arrivee_nom?esc(d.client_arrivee_nom):''}"
              oninput="document.getElementById('tr-arrivee-id').value='';searchClientsTransfert(this.value,'arrivee')"
              onfocus="searchClientsTransfert(this.value,'arrivee')"
              onblur="setTimeout(()=>{const dd=document.getElementById('tr-arrivee-drop');if(dd)dd.style.display='none'},150)">
            <input type="hidden" id="tr-arrivee-id" value="${d.client_arrivee_id||''}">
            <div id="tr-arrivee-drop" class="piece-dropdown" style="display:none"></div>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">${t('transferts_date_depart')}</label>
          <input class="form-input" id="tr-date-depart" type="date" value="${d.date_depart||''}">
        </div>
        <div class="form-group">
          <label class="form-label">${t('transferts_date_arrivee')}</label>
          <input class="form-input" id="tr-date-arrivee" type="date" value="${d.date_arrivee||''}">
        </div>
        <div class="form-group">
          <label class="form-label">${t('transferts_transporteur')}</label>
          <select class="form-input" id="tr-transporteur" onchange="majLienSuiviTransfert()">
            <option value="">${t('select_aucun')}</option>
            <option value="DSV" ${d.transporteur==='DSV'?'selected':''}>${t('transferts_dsv')}</option>
            <option value="Autre" ${d.transporteur==='Autre'?'selected':''}>${t('transferts_autre')}</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">${t('transferts_num_suivi')}</label>
          <div style="display:flex;gap:6px;align-items:center">
            <input class="form-input mono" id="tr-num-suivi" value="${esc(d.num_suivi||'')}" oninput="majLienSuiviTransfert()" style="flex:1">
            <a id="tr-suivi-lien" target="_blank" rel="noopener" title="${t('cmd_suivre_colis')||'Suivre le colis'}" style="display:${d.num_suivi?'inline-flex':'none'};align-items:center;color:var(--accent);padding:0 6px;font-size:17px" ${d.num_suivi?`href="${lienhSuiviInter(d.transporteur,d.num_suivi)}"`:''}><i class="ti ti-external-link"></i></a>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">${TR('Réservation transporteur')}</label>
          <input class="form-input mono" id="tr-reference" value="${esc(d.reference_transport||'')}" placeholder="ex. 261202-064590">
        </div>
        <div class="form-group">
          <label class="form-label">${TR('Créneau d’enlèvement')} / ${TR('livraison estimée')}</label>
          <div style="display:flex;gap:6px"><input class="form-input" id="tr-creneau" value="${esc(d.creneau_enlevement||'')}" placeholder="8:00 - 19:00" style="flex:1"><input class="form-input" id="tr-liv-est" value="${esc(d.date_livraison_estimee||'')}" placeholder="07/12/2026 - 08/12/2026" style="flex:1.4"></div>
        </div>
        <div class="form-group" style="grid-column:1/-1">
          <label class="form-label">${t('col_statut')}</label>
          <select class="form-input" id="tr-statut" onchange="document.getElementById('tr-arrive-hint').style.display=this.value==='Arrivé'?'block':'none'">
            ${[['En préparation','transferts_statut_prep'],['En transit','transferts_statut_transit'],['Arrivé','transferts_statut_arrive'],['Annulé','transferts_statut_annule']].map(([v,k])=>`<option value="${v}" ${d.statut===v?'selected':''}>${t(k)}</option>`).join('')}
          </select>
          <div id="tr-arrive-hint" style="display:${d.statut==='Arrivé'?'block':'none'};font-size:12px;color:var(--warning);margin-top:4px"><i class="ti ti-alert-triangle"></i> ${t('transferts_arrive_hint')}</div>
        </div>
        <div class="form-group" style="grid-column:1/-1">
          <label class="form-label">Notes</label>
          <textarea class="form-input" id="tr-notes" rows="2">${esc(d.notes||'')}</textarea>
        </div>
      </div>
    </div>
    <div class="modal-footer">
      ${id?`<button class="btn danger" onclick="if(confirm(t('transferts_confirm_suppr')))API.deleteTransfert(${id}).then(()=>{closeModal();render();toast(t('msg_supprime'),'ti-trash')})"><i class="ti ti-trash"></i></button>`:''}
      <button class="btn" onclick="closeModal()">${t('btn_annuler')}</button>
      <button class="btn" onclick="saveTransfert(${id||'null'})"><i class="ti ti-check"></i>${t('btn_enregistrer')}</button>
      <button class="btn primary" onclick="saveTransfert(${id||'null'},true)" title="${TR('Enregistre le transfert puis prépare le mail au distributeur avec les PDF joints')}"><i class="ti ti-mail-forward"></i>${TR('Enregistrer et prévenir le distributeur')}</button>
    </div>`);
  // ouverture directe du sélecteur de fichiers
  if(ouvrirPdf) setTimeout(()=>{ const i=document.getElementById('tr-dsv-input'); if(i) i.click(); },150);
  if(id) etatZone('transferts', id);
  if(id) liensFauteuilAfficher('transferts', id, 'tr-liens-fauteuil');
  // PDF déjà joints à ce transfert : affichés dans leur case
  for(const x of docs){ const k=/etiquette|étiquette|booking|barcode|label/i.test(x.nom)?'etiquette':/bon|summary|transport/i.test(x.nom)?'bon':null;
    const el=k&&document.getElementById('tr-dsv-etat-'+k); if(el) el.innerHTML=`<span style="color:var(--success)"><i class="ti ti-paperclip"></i> ${TR('Déjà joint')} : ${esc(x.nom)}</span>`; }
  trPretMaj();
  // mail déjà envoyé
  if(d.mail_envoye_at){ const r=document.getElementById('tr-dsv-res'); if(r) r.innerHTML=`<span style="color:var(--success)"><i class="ti ti-mail-check"></i> ${TR('Distributeur prévenu le')} ${fd(String(d.mail_envoye_at).slice(0,10))}${d.mail_envoye_a?' ('+esc(d.mail_envoye_a)+')':''}</span>`; }
}

// Met à jour le lien de suivi (icône) à côté du n° de suivi dans la modale de transfert
function majLienSuiviTransfert(){
  const n = gv('tr-num-suivi');
  const tr = gv('tr-transporteur');
  const a = document.getElementById('tr-suivi-lien');
  if (!a) return;
  if (n && n.trim()) { a.href = lienhSuiviInter(tr, n.trim()); a.style.display = 'inline-flex'; }
  else { a.style.display = 'none'; a.removeAttribute('href'); }
}
window.majLienSuiviTransfert = majLienSuiviTransfert;

async function searchFauteuilTransfert(q){
  const drop=document.getElementById('tr-fauteuil-drop');
  if(!drop)return;
  if(!q||q.trim().length<2){drop.style.display='none';return;}
  try{
    const res=await API.recherche(q.trim());
    let fauteuils=res.fauteuils||[];
    if(!fauteuils.length){
      // Pas de fiche fauteuil : on tente le n° de série exact (tolérant) puis les commandes
      let ps=null; try{ ps=await API.get('/fauteuils/par-serie?serie='+encodeURIComponent(q.trim())); }catch(_){}
      if(ps && ps.fauteuil){ fauteuils=[ps.fauteuil]; }
      else if(ps && ps.commande){
        const c=ps.commande;
        drop.innerHTML=`<div style="padding:10px 12px;font-size:13px">
          <div style="color:var(--text2);margin-bottom:6px">${TR("Aucune fiche fauteuil pour ce n° de série, mais il figure dans une commande :")}</div>
          <div style="font-weight:600">${esc(c.modele||'?')} <span class="mono" style="color:var(--accent)">${esc(c.num_serie||'')}</span></div>
          <div style="font-size:12px;color:var(--text3);margin-bottom:8px">${esc(c.client_nom||c.distributeur_nom||'')} · ${TR('commande')} ${esc(c.bdc||('#'+c.id))}${c.date_commande?' · '+fd(String(c.date_commande).slice(0,10)):''}</div>
          ${c.client_id?`<button class="btn sm primary" type="button" onmousedown="event.preventDefault();creerFauteuilDepuisCommandeTransfert('${esc(q.trim())}')"><i class="ti ti-plus"></i> ${TR('Créer la fiche fauteuil et l\'utiliser')}</button>`
            :`<span style="color:var(--danger);font-size:12px">${TR("Commande non rattachée à une fiche distributeur — rattache-la d'abord.")}</span>`}
        </div>`;
        drop.style.display='block'; return;
      }
    }
    if(!fauteuils.length){drop.innerHTML=`<div class="qs-empty" style="padding:10px 12px;font-size:13px;color:var(--text3)">${t('qs_no_result')} "${esc(q)}"</div>`;drop.style.display='block';return;}
    drop.innerHTML=fauteuils.map(f=>`<div class="piece-option" onmousedown="event.preventDefault();selectFauteuilTransfert(${f.id},'${esc(f.modele||'')}','${esc(f.serie||'')}',${f.client_id||'null'},'${esc(f.client_nom||'')}')">
      <div style="font-size:14px;font-weight:700">${esc(f.modele||'?')} <span class="mono" style="font-weight:400;font-size:13px;color:var(--accent)">${esc(f.serie)}</span></div>
      <div style="font-size:12px;color:var(--text3)">${esc(f.client_nom||'')}</div>
    </div>`).join('');
    drop.style.display='block';
  }catch(e){}
}

async function creerFauteuilDepuisCommandeTransfert(serie){
  try{
    const r=await API.get('/fauteuils/par-serie?creer=1&serie='+encodeURIComponent(serie));
    if(!r.fauteuil){ toast(TR('Création impossible'),'ti-alert-circle','var(--danger)'); return; }
    const f=r.fauteuil;
    selectFauteuilTransfert(f.id,f.modele||'',f.serie||'',f.client_id||null,f.client_nom||'');
    toast(TR('Fiche fauteuil créée depuis la commande'),'ti-check');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}
window.creerFauteuilDepuisCommandeTransfert=creerFauteuilDepuisCommandeTransfert;

function selectFauteuilTransfert(id,modele,serie,clientId,clientNom){
  document.getElementById('tr-fauteuil-id').value=id;
  document.getElementById('tr-fauteuil-search').value=`${modele} — ${serie}`;
  document.getElementById('tr-fauteuil-drop').style.display='none';
  // Pré-remplir le distributeur de départ si vide
  const departId=document.getElementById('tr-depart-id');
  const departInp=document.getElementById('tr-depart-search');
  if(clientId&&departId&&!departId.value){
    departId.value=clientId;
    if(departInp)departInp.value=clientNom;
  }
  const hp=document.getElementById('tr-pret-id'); if(hp && hp.value!=='0'){ delete hp.dataset.choisi; }   // autre fauteuil → nouvelle détection du prêt
  trPretMaj(true);
}

function searchClientsTransfert(q,which){
  const drop=document.getElementById(`tr-${which}-drop`);
  if(!drop)return;
  const query=(q||'').toLowerCase().trim();
  const results=(query?TMP_CLIENTS.filter(c=>c.nom.toLowerCase().includes(query)):TMP_CLIENTS).slice(0,15);
  if(!results.length){drop.style.display='none';return;}
  drop.innerHTML=results.map(c=>`<div class="piece-option" onmousedown="event.preventDefault();selectClientTransfert(${c.id},'${c.nom.replace(/'/g,"\\'")}','${which}')">
    <div style="font-size:13px;font-weight:600">${esc(c.nom)}</div>
    <div style="font-size:12px;color:var(--text3)">${esc(c.ville||'')}</div>
  </div>`).join('');
  drop.style.display='block';
}

function selectClientTransfert(id,nom,which){
  document.getElementById(`tr-${which}-id`).value=id;
  document.getElementById(`tr-${which}-search`).value=nom;
  document.getElementById(`tr-${which}-drop`).style.display='none';
  if(which==='depart') trPretMaj(true);
}

// ── Prêt ramené par ce transfert (retour d'un fauteuil prêté) ──
// tr-pret-id : '' = détection automatique, '0' = aucun prêt, n = prêt lié.
let _trPretSeq = 0;
async function trPretMaj(recherche){
  const z=document.getElementById('tr-pret-zone'), h=document.getElementById('tr-pret-id'); if(!z||!h) return;
  const seq=++_trPretSeq;
  if(recherche && h.value!=='0' && !h.dataset.choisi) h.value='';
  let v=h.value;
  const carte=(p, lie)=>`<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:${lie?'#EEF7F1':'#F5F8FC'};border:0.5px solid ${lie?'#A7D7B8':'#BFD3EA'};border-radius:10px;padding:8px 12px;font-size:13px">
      <i class="ti ti-file-certificate" style="font-size:18px;color:${lie?'var(--success)':'var(--accent)'}"></i>
      <div style="flex:1;min-width:180px"><b>${lie?TR('Retour du prêt'):TR('Prêt en cours détecté')}</b> — ${esc(p.client_nom||p.client_nom_actuel||p.distributeur_nom||'')}
        <span style="color:var(--text3)">${p.date_retour_prevue?' · '+TR('retour prévu')+' '+fd(String(p.date_retour_prevue).slice(0,10)):''}${p.statut&&PRET_STATUTS_UI[p.statut]?' · '+PRET_STATUTS_UI[p.statut].l:''}</span>
        <div style="font-size:12px;color:var(--text3)">${lie?TR('Le prêt est « Retour en cours », puis passe « Retourné » à l’arrivée du fauteuil ; la confirmation d’état est partagée.'):TR('Lier ce transfert au prêt pour suivre le retour des deux côtés.')}</div></div>
      <button class="btn sm" type="button" onclick="modalPretDepuisTransfert(${p.id})"><i class="ti ti-external-link"></i>${TR('Ouvrir le prêt')}</button>
      ${lie&&p.retour_demo_id?`<button class="btn sm" type="button" onclick="closeModal();setTimeout(()=>rdOuvrir(${p.retour_demo_id}),150)" style="color:#15803d"><i class="ti ti-clipboard-check"></i>${TR('Retour démo')}</button>`:''}
      ${lie?`<button class="btn sm" type="button" onclick="trPretChoisir(0)" title="${TR('Ce transfert ne concerne pas ce prêt')}"><i class="ti ti-unlink"></i>${TR('Délier')}</button>`
           :`<button class="btn sm primary" type="button" onclick="trPretChoisir(${p.id})"><i class="ti ti-link"></i>${TR('Lier')}</button>`}
    </div>`;
  if(v && v!=='0'){
    let p=null; try{ p=await API.get('/prets/'+v); }catch(_){}
    if(seq!==_trPretSeq) return;
    z.innerHTML = p ? carte(p,true) : ''; return;
  }
  const fid=gv('tr-fauteuil-id'), cid=gv('tr-depart-id');
  if(!fid){ z.innerHTML=''; return; }
  let r=null; try{ r=await API.get('/transferts-retour/candidat?fauteuil_id='+encodeURIComponent(fid)+'&client_id='+encodeURIComponent(cid||'')); }catch(_){}
  if(seq!==_trPretSeq) return;
  const p=r&&r.pret;
  if(!p){ z.innerHTML=''; return; }
  if(v===''){ h.value=String(p.id); z.innerHTML=carte(p,true); return; }   // nouveau transfert : lien automatique
  z.innerHTML=carte(p,false);
}
window.trPretMaj = trPretMaj;
function trPretChoisir(pretId){
  const h=document.getElementById('tr-pret-id'); if(!h) return;
  h.value=String(pretId||0); h.dataset.choisi='1'; trPretMaj();
}
window.trPretChoisir = trPretChoisir;
function modalPretDepuisTransfert(pretId){ closeModal(); setTimeout(()=>modalPret(pretId),150); }
window.modalPretDepuisTransfert = modalPretDepuisTransfert;
// Depuis un prêt : ouvre le transfert de retour existant, sinon un nouveau transfert pré-rempli
async function pretOrganiserRetour(pretId){
  let r; try{ r=await API.get('/prets/'+pretId+'/retour-prefill'); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  try{ closeModal(); }catch(_){}
  if(r.transfert_id){ setTimeout(()=>modalTransfert(r.transfert_id),150); return; }
  const pre={ pret_id:r.pret_id, statut:'En préparation',
    client_depart_id:r.client_depart_id, client_depart_nom:r.client_depart_nom,
    client_arrivee_id:r.client_arrivee_id, client_arrivee_nom:r.client_arrivee_nom };
  if(r.fauteuil){ pre.fauteuil_id=r.fauteuil.id; pre.modele=r.fauteuil.modele||''; pre.serie=r.fauteuil.serie||''; }
  setTimeout(async ()=>{
    await modalTransfert(null,false,pre);
    if(!r.fauteuil){
      const inp=document.getElementById('tr-fauteuil-search');
      if(inp && r.serie){ inp.value=r.serie; searchFauteuilTransfert(r.serie); }
      toast(r.serie?TR('Fauteuil à confirmer dans la liste (n° de série du prêt)'):TR('Aucun n° de série sur le prêt : choisissez le fauteuil'),'ti-alert-triangle','var(--warning)');
    }
  },150);
}
window.pretOrganiserRetour = pretOrganiserRetour;
// Clic sur « Retourné » / « Retour en cours » : le retour passe par le transfert fauteuil.
//  • pas encore de transfert → transfert de retour pré-rempli (le prêt passe « Retour en cours » à l'enregistrement)
//  • transfert en cours → on l'ouvre (le prêt passera « Retourné » quand il sera « Arrivé »)
//  • transfert arrivé → prêt « Retourné » + proposition du compte rendu Retour démo
async function pretRetourne(pretId){
  let r; try{ r=await API.get('/prets/'+pretId+'/retour-prefill'); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  if(r.transfert_id && r.transfert_statut==='Arrivé'){
    try{ if(r.pret_statut!=='cloture') await API.setPretStatut(pretId,'cloture',null); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
    toast(TR('Prêt marqué « Retourné »'),'ti-home-check','var(--success)');
    if(STATE.view==='prets') render();
    if(!r.retour_demo_id) setTimeout(()=>proposerRetourDemo({pret_id:pretId, transfert_id:r.transfert_id}),250);
    return;
  }
  if(r.transfert_id) toast(TR('Retour en cours : le prêt passera « Retourné » quand le transfert sera « Arrivé »'),'ti-truck-return','#0891b2');
  pretOrganiserRetour(pretId);
}
window.pretRetourne = pretRetourne;
// Fauteuil revenu sans transfert (déposé par le distributeur…) : « Retourné » directement
async function pretRetourneSansTransfert(pretId){
  if(!confirm(TR('Marquer ce prêt « Retourné » sans transfert de retour ?'))) return;
  try{ await API.setPretStatut(pretId,'cloture',null); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  try{ closeModal(); }catch(_){}
  toast(TR('Prêt marqué « Retourné »'),'ti-home-check','var(--success)');
  if(STATE.view==='prets') render();
  setTimeout(()=>proposerRetourDemo({pret_id:pretId}),250);
}
window.pretRetourneSansTransfert = pretRetourneSansTransfert;
// À l'arrivée du fauteuil : proposer le compte rendu Retour démo pré-rempli (prêt + transfert liés)
function proposerRetourDemo(src){
  showModal(`<div class="modal-header"><i class="ti ti-clipboard-check" style="color:var(--success)"></i><h2>${TR('Fauteuil retourné')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="font-size:14px">${TR('Le prêt est maintenant « Retourné ». Créer le compte rendu Retour démo (photos, contrôle carton / mousses, état, pièces) ?')}
      <div style="font-size:12.5px;color:var(--text3);margin-top:6px">${TR('Distributeur, fauteuil, transporteur, n° de suivi et date d’arrivée sont repris du prêt et du transfert ; les trois restent liés.')}</div></div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Plus tard')}</button>
      <button class="btn primary" onclick="closeModal();setTimeout(()=>rdNouveau(${esc(JSON.stringify(src))}),150)"><i class="ti ti-clipboard-plus"></i>${TR('Créer le retour démo')}</button></div>`);
}
window.proposerRetourDemo = proposerRetourDemo;
function pretCreerRetourDemo(pretId, transfertId){ rdNouveau({pret_id:pretId, transfert_id:transfertId||null}); }
window.pretCreerRetourDemo = pretCreerRetourDemo;

// ── Import des PDF DSV (bon de transport + étiquette) ──────────────
async function _chargerPdfJs(){
  if(window.pdfjsLib) return window.pdfjsLib;
  await new Promise((ok,ko)=>{ const sc=document.createElement('script'); sc.src='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'; sc.onload=ok; sc.onerror=()=>ko(new Error('pdf.js indisponible')); document.head.appendChild(sc); });
  window.pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  return window.pdfjsLib;
}
async function _texteFichierPdf(buf){
  const lib=await _chargerPdfJs(); const doc=await lib.getDocument({data:new Uint8Array(buf)}).promise; let t='';
  for(let i=1;i<=doc.numPages;i++){ const c=await (await doc.getPage(i)).getTextContent(); t+=c.items.map(x=>x.str+(x.hasEOL?'\n':' ')).join('')+'\n'; }
  return t;
}
// Lecture des informations utiles d'un bon de transport / étiquette DSV
function _parserDsv(txt){
  const r={}, m=(re,g=1)=>{ const x=re.exec(txt); return x?x[g].trim():''; };
  r.reservation = m(/Confirmation de la r[ée]servation\s*:\s*(\d[\w-]+)/i) || m(/Consignment ID\s*:\s*(\d[\w-]+)/i) || m(/(\d{6}-\d{6})\s*Consignment ID/i);
  r.bon = /Confirmation de la r[ée]servation/i.test(txt);
  r.stt = m(/Num[ée]ro STT\s*:\s*([A-Z0-9]+)/i);
  const enl=/Date d'enl[èe]vement\s*:\s*(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}))?/i.exec(txt);
  if(enl){ r.date_depart=`${enl[3]}-${enl[2]}-${enl[1]}`; r.creneau=enl[4]||''; }
  else { const e2=/(\d{4}-\d{2}-\d{2})\s*Date\s*:/.exec(txt)||/Date\s*:\s*(\d{4}-\d{2}-\d{2})/.exec(txt); if(e2) r.date_depart=e2[1]; }
  const liv=/Date de livraison[\s\S]{0,40}?(\d{2}\/\d{2}\/\d{4})(?:\s*-\s*(\d{2}\/\d{2}\/\d{4}))?/i.exec(txt);
  if(liv) r.livraison=liv[2]?liv[1]+' - '+liv[2]:liv[1];
  const pos=(/Positions de l'exp[ée]dition([\s\S]*?)(Totaux|$)/i.exec(txt)||[])[1]||'';
  // N° de série (colonne « Marques et numéros », parfois coupé sur 2 lignes : A08L251000 / 6015)
  const ser=/\b([A-Z]{1,2}\d[A-Z0-9]{7,})\b(?:\s*\n\s*(\d{2,8})\s*\n)?/.exec(pos);
  if(ser){ r.series=ser[2]?[ser[1]+ser[2],ser[1]]:[ser[1]]; r.serie=r.series[0]; }
  // Plusieurs fauteuils dans la même réservation (une ligne par position)
  const tousSer=[]; const reS=/\b([A-Z]{1,2}\d[A-Z0-9]{7,})\b(?:\s*\n\s*(\d{2,8})\s*\n)?/g; let xs;
  while((xs=reS.exec(pos))){ const v=xs[2]?xs[1]+xs[2]:xs[1]; if(!tousSer.includes(v)) tousSer.push(v); }
  if(tousSer.length>1) r.autres_series=tousSer;
  const pk=/Package\s*:\s*\d+\s*\/\s*(\d+)/i.exec(txt); if(pk) r.colis=parseInt(pk[1]);
  const wt=/Weight\s*:\s*[\d,.]+\s*\/\s*([\d,.]+)\s*kgs/i.exec(txt); if(wt) r.poids_total=wt[1]+' kg';
  const poids=/([\d,]+)\s*kgs/i.exec(pos); if(poids) r.poids=poids[1]+' kg';
  const bloc=(deb)=>{ const b=(new RegExp(deb+'\\s*([\\s\\S]*?)(?:Adresse d|Informations g|\\n\\d+\\/\\d+\\s|Document n|$)','i').exec(txt)||[])[1]||''; if(!b) return null;
    const lignes=b.split('\n').map(x=>x.trim()).filter(Boolean);
    const cpv=/FR-(\d{5})\s+(.+)/.exec(b);
    const iAdr=lignes.findIndex(x=>/^\d/.test(x)||/^(rue|avenue|bd|boulevard|route|chemin|zone|za|zac|place|impasse|all[ée]e)/i.test(x));
    return { nom:lignes.slice(0, iAdr>0?iAdr:1).join(' '), adresse: iAdr>=0?lignes[iAdr]:'', cp:cpv?cpv[1]:'', ville:cpv?cpv[2].trim():'',
      tel:(/T[ée]l[ée]phone\s*:\s*([+\d .]{9,})/i.exec(b)||[])[1]||'', email:((/e-mail\s*:\s*(\S+@\S+)/i.exec(b)||[])[1]||'').toLowerCase() }; };
  r.enlevement = bloc("Adresse d'enl[èe]vement") || bloc('From');
  if(r.enlevement && !r.bon){ const av=(/^\s*([^\n]+?)\s*\n\s*From/i.exec(txt)||[])[1]; if(av && !/from/i.test(av)) r.enlevement.nom=(av.trim()+' '+r.enlevement.nom).trim(); }
  r.destinataire = bloc('Adresse du destinataire\\*?') || bloc('To');
  for(const k of ['enlevement','destinataire']) if(r[k]&&r[k].nom) r[k].nom=r[k].nom.replace(/\s*-\s*$/,'').trim();
  return r;
}
// Fiche distributeur correspondant à un bloc d'adresse DSV
function _clientPourBloc(bl){
  if(!bl) return null;
  const L=(TMP_CLIENTS||[]).filter(c=>c.type!=='Particulier');
  const n=x=>String(x||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase();
  if(/eloflex/i.test(bl.nom)){
    const E=L.filter(c=>/eloflex/i.test(c.nom)&&!/\bab\b|benelux|sollentuna/i.test(c.nom));
    return E.find(c=>bl.cp&&c.cp===bl.cp) || E.find(c=>/sav/i.test(c.nom)) || E[0] || null;
  }
  if(bl.email){ const c=L.find(c=>String(c.email||'').toLowerCase().split(/[,;\s]+/).includes(bl.email)); if(c) return c; }
  const mots=n(bl.nom).split(/[^a-z0-9]+/).filter(w=>w.length>2&&!['medical','sante','sarl','sas','confort'].includes(w));
  const sc=c=>mots.filter(w=>n(c.nom).includes(w)).length*2+(bl.cp&&c.cp===bl.cp?3:0)+(bl.cp&&String(c.cp||'').slice(0,2)===bl.cp.slice(0,2)?1:0);
  const best=L.map(c=>({c,s:sc(c)})).filter(x=>x.s>=3).sort((a,b)=>b.s-a.s)[0];
  return best?best.c:null;
}
// Les 2 PDF DSV : « booking-barcode-… » = étiquette à imprimer, « summary-… » = bon de transport.
// Chaque PDF va dans sa case (par son nom, sinon par son contenu) ; les informations des deux sont fusionnées
// (le bon de transport prime), et on vérifie qu'ils concernent bien la même réservation.
async function trDsvFichiers(files, force){
  const res=document.getElementById('tr-dsv-res'); if(!files||!files.length) return;
  window._TR_DSV = window._TR_DSV || {};
  res.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Lecture des PDF…');
  try{
    const liste=Array.from(files).filter(f=>/pdf$/i.test(f.type||f.name));
    for(const f of liste){
      const buf=await f.arrayBuffer();
      const b64=await new Promise(ok=>{ const fr=new FileReader(); fr.onload=()=>ok(String(fr.result).split(',')[1]); fr.readAsDataURL(f); });
      const p=_parserDsv(await _texteFichierPdf(buf));
      let k = force && liste.length===1 ? force
        : /booking[-_ ]?barcode|etiquette|étiquette|label/i.test(f.name) ? 'etiquette'
        : /summary|bon[-_ ]de|transport/i.test(f.name) ? 'bon'
        : (p.bon ? 'bon' : 'etiquette');
      window._TR_DSV[k]={ nom:f.name, base64:b64, p };
    }
  }catch(e){ res.innerHTML='<span style="color:var(--danger)">'+esc(e.message)+'</span>'; return; }
  await trDsvAppliquer();
}
window.trDsvFichiers = trDsvFichiers;
async function trDsvAppliquer(){
  const res=document.getElementById('tr-dsv-res'); const D=window._TR_DSV||{};
  const E=D.etiquette, B=D.bon;
  // Cases
  for(const [k,x] of [['etiquette',E],['bon',B]]){
    const el=document.getElementById('tr-dsv-etat-'+k); if(!el) continue;
    el.innerHTML = x ? `<i class="ti ti-x" style="cursor:pointer;color:var(--danger)" title="${TR('Retirer ce PDF')}" onclick="trDsvRetirer('${k}')"></i> <span style="color:var(--success)"><i class="ti ti-check"></i> ${x.p.reservation?esc(x.p.reservation)+' · ':''}${esc(x.nom)}</span>` : TR('Aucun fichier');
  }
  // Pièces jointes, renommées clairement pour le distributeur
  const resa=(B&&B.p.reservation)||(E&&E.p.reservation)||'';
  window._TR_DOCS=[];
  const rE=(E&&E.p.reservation)||resa, rB=(B&&B.p.reservation)||resa;
  if(E) window._TR_DOCS.push({nom:`Etiquette DSV a imprimer${rE?' - '+rE:''}.pdf`, type:'application/pdf', base64:E.base64});
  if(B) window._TR_DOCS.push({nom:`Bon de transport DSV${rB?' - '+rB:''}.pdf`, type:'application/pdf', base64:B.base64});
  if(!E&&!B){ res.innerHTML=''; return; }
  // Fusion : le bon de transport prime, l'étiquette complète
  const info={};
  for(const x of [B,E].filter(Boolean)) for(const k of Object.keys(x.p)) if(x.p[k] && !info[k]) info[k]=x.p[k];
  const set=(id,v)=>{ const el=document.getElementById(id); if(el&&v) el.value=v; };
  set('tr-reference',info.reservation); set('tr-num-suivi',info.stt||info.reservation); set('tr-date-depart',info.date_depart);
  set('tr-creneau',info.creneau); set('tr-liv-est',info.livraison);
  const ts=document.getElementById('tr-transporteur'); if(ts) ts.value='DSV'; majLienSuiviTransfert();
  const dep=_clientPourBloc(info.enlevement), arr=_clientPourBloc(info.destinataire);
  if(dep) selectClientTransfert(dep.id,dep.nom,'depart'); else if(info.enlevement) set('tr-depart-search',info.enlevement.nom);
  if(arr) selectClientTransfert(arr.id,arr.nom,'arrivee'); else if(info.destinataire) set('tr-arrivee-search',info.destinataire.nom);
  let fautOk=false;
  if(info.serie){
    for(const sr of (info.series||[info.serie])){
      try{ const ps=await API.get('/fauteuils/par-serie?serie='+encodeURIComponent(sr));
        if(ps&&ps.fauteuil){ const f=ps.fauteuil; const dv=document.getElementById('tr-depart-id').value;
          selectFauteuilTransfert(f.id,f.modele||'',f.serie||'',dv?null:f.client_id,f.client_nom||''); fautOk=true; info.serie=f.serie||sr; break; }
      }catch(_){}
    }
    if(!fautOk){ set('tr-fauteuil-search',info.serie); searchFauteuilTransfert(info.serie); }
  }
  const notes=document.getElementById('tr-notes');
  const resume=[info.reservation?'Réservation DSV '+info.reservation:'', info.colis>1?info.colis+' colis':'', (info.poids_total||info.poids)?'Poids '+(info.poids_total||info.poids):''].filter(Boolean).join(' · ');
  if(notes && (!notes.value.trim() || /^Réservation DSV /.test(notes.value.trim()))) notes.value=resume;
  const ok=x=>`<span style="color:var(--success)"><i class="ti ti-check"></i> ${x}</span>`, ko=x=>`<span style="color:var(--warning)"><i class="ti ti-alert-triangle"></i> ${x}</span>`, err=x=>`<span style="color:var(--danger);font-weight:600"><i class="ti ti-alert-octagon"></i> ${x}</span>`;
  const diff = E&&B&&E.p.reservation&&B.p.reservation&&E.p.reservation!==B.p.reservation;
  res.innerHTML=[
    diff?err(TR('Les 2 PDF ne concernent pas la même réservation')+` (${TR('étiquette')} ${esc(E.p.reservation)} / ${TR('bon')} ${esc(B.p.reservation)}) : ${TR('vérifiez les fichiers')}`):'',
    E&&B&&!diff?ok(TR('Étiquette et bon de transport de la même réservation')+' '+esc(resa)):'',
    !B?ko(TR('Bon de transport (summary) manquant : n° de suivi, fauteuil et livraison estimée ne sont pas connus')):'',
    !E?ko(TR('Étiquette à imprimer (booking-barcode) manquante')):'',
    info.serie?(fautOk?ok(TR('Fauteuil')+' '+esc(info.serie)):ko(TR('Fauteuil')+' '+esc(info.serie)+' : '+TR('à confirmer dans la liste'))):(B?ko(TR('N° de série non trouvé')):''),
    info.autres_series?ko(TR('Plusieurs fauteuils dans cette réservation')+' ('+info.autres_series.map(esc).join(', ')+') : '+TR('un transfert par fauteuil')):'',
    dep?ok(TR('Départ')+' : '+esc(dep.nom)):ko(TR('Départ')+' : '+esc(info.enlevement?info.enlevement.nom:'?')+' — '+TR('fiche à choisir')),
    arr?ok(TR('Arrivée')+' : '+esc(arr.nom)):ko(TR('Arrivée')+' : '+esc(info.destinataire?info.destinataire.nom:'?')+' — '+TR('fiche à choisir')),
    info.stt?ok(TR('Suivi')+' '+esc(info.stt)):'' ].filter(Boolean).join('<br>');
}
window.trDsvAppliquer = trDsvAppliquer;
function trDsvRetirer(k){ if(window._TR_DSV) delete window._TR_DSV[k]; trDsvAppliquer(); }
window.trDsvRetirer = trDsvRetirer;

async function trSupprDoc(id, docId, el){
  if(!confirm(TR('Retirer ce document du transfert ?'))) return;
  try{ await API.transfertSupprimerDocument(id, docId); const s=el.closest('span'); if(s) s.remove(); }catch(e){ alert(e.message); }
}
window.trSupprDoc = trSupprDoc;
// Mail au distributeur (aperçu modifiable, PDF joints)
async function modalMailTransfert(id){
  let a; try{ a=await API.transfertMail(id,{apercu:true}); }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); return; }
  showModal(`<div class="modal-header"><i class="ti ti-mail-forward" style="color:var(--accent)"></i><h2>${a.retour?TR('Prévenir le distributeur de l’enlèvement'):TR('Prévenir le distributeur de l’expédition')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="max-height:72vh;overflow:auto">
      <div class="form-group"><label class="form-label">${TR('À')} (${esc(a.distributeur||'')})</label><input class="form-input" id="trm-to" value="${esc(a.to||'')}" placeholder="adresse@exemple.fr"></div>
      <div class="form-group"><label class="form-label">${TR('Objet')}</label><input class="form-input" id="trm-subj" value="${esc(a.subject||'')}"></div>
      <div style="font-size:12.5px;color:var(--text2);margin-bottom:6px"><i class="ti ti-paperclip"></i> ${a.pieces&&a.pieces.length?a.pieces.map(esc).join(', '):TR('aucune pièce jointe')} · ${TR('copie à')} sav@eloflex.fr</div>
      <div id="trm-body" contenteditable="true" style="border:1px solid var(--border);border-radius:8px;padding:12px;background:#fff;max-height:420px;overflow:auto;outline:none"></div>
      <div id="trm-msg" style="font-size:13px;margin-top:8px;min-height:18px"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Plus tard')}</button>
      <button class="btn primary" id="trm-go" onclick="envoyerMailTransfert(${id})"><i class="ti ti-send"></i>${TR('Envoyer')}</button></div>`);
  document.getElementById('trm-body').innerHTML=a.html;
}
window.modalMailTransfert = modalMailTransfert;
async function envoyerMailTransfert(id){
  const to=gv('trm-to').trim(), msg=document.getElementById('trm-msg'), b=document.getElementById('trm-go');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+/.test(to)){ msg.innerHTML='<span style="color:var(--danger)">'+TR('Adresse e-mail invalide')+'</span>'; return; }
  b.disabled=true; msg.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Envoi…');
  try{ await API.transfertMail(id,{email:to,subject:gv('trm-subj'),html:document.getElementById('trm-body').innerHTML});
    closeModal(); toast(TR('Mail envoyé à')+' '+to,'ti-mail-check','var(--success)'); if(STATE.view==='transferts') render(); }
  catch(e){ b.disabled=false; msg.innerHTML='<span style="color:var(--danger)">'+esc(e.message)+'</span>'; }
}
window.envoyerMailTransfert = envoyerMailTransfert;

async function saveTransfert(id, prevenir){
  const fauteuilId=parseInt(gv('tr-fauteuil-id'));
  const departId=parseInt(gv('tr-depart-id'));
  const arriveeId=parseInt(gv('tr-arrivee-id'));
  if(!fauteuilId||!departId||!arriveeId){alert(t('transferts_fauteuil')+' / '+t('transferts_client_depart')+' / '+t('transferts_client_arrivee'));return;}
  const data={
    fauteuil_id:fauteuilId, client_depart_id:departId, client_arrivee_id:arriveeId,
    date_depart:gv('tr-date-depart')||null, date_arrivee:gv('tr-date-arrivee')||null,
    transporteur:gv('tr-transporteur')||null, num_suivi:gv('tr-num-suivi')||null,
    statut:gv('tr-statut'), notes:gv('tr-notes'),
    reference_transport:gv('tr-reference')||null, creneau_enlevement:gv('tr-creneau')||null, date_livraison_estimee:gv('tr-liv-est')||null
  };
  const pv=gv('tr-pret-id'); if(pv!=='' && pv!=null) data.pret_id=parseInt(pv)||0;   // '' = détection automatique côté serveur
  try{
    const r = id?await API.updateTransfert(id,data):await API.createTransfert(data);
    const tid = id || (r && r.id);
    if(tid && (window._TR_DOCS||[]).length){ await API.transfertAjouterDocuments(tid, window._TR_DOCS); window._TR_DOCS=[]; window._TR_DSV={}; }
    toast(id?t('msg_inter_maj'):t('msg_inter_cree'),'ti-arrows-exchange');
    closeModal(); if(STATE.view==='transferts'||STATE.view==='prets') render();
    if(prevenir && tid) setTimeout(()=>modalMailTransfert(tid),200);
    else if(r && r.vient_d_arriver && r.pret_id && !r.retour_demo_id) setTimeout(()=>proposerRetourDemo({pret_id:r.pret_id, transfert_id:tid}),250);
  }catch(e){alert(e.message);}
}

// ── LANGUE ───────────────────────────────────────────────────────
let TMP_CLIENTS = [];

function applyNavTranslations(){
  document.querySelectorAll('[data-i18n]').forEach(el=>{
    const key=el.dataset.i18n;
    el.textContent=t(key);
  });
}

function switchLang(lang, doRender=true){
  setLang(lang);
  applyNavTranslations();
  if(typeof traduireMenu==='function') traduireMenu();
  if(doRender) render();
}

// ── RECHERCHE RAPIDE DASHBOARD ────────────────────────────────────
let QS_TIMER=null;
function quickSearch(q){
  clearTimeout(QS_TIMER);
  if(!q||q.length<2){clearQuickSearch();return;}
  QS_TIMER=setTimeout(async()=>{
    try{
      const res=await API.recherche(q);
      showQuickResults(res,q);
    }catch(e){
      const el=$('qs-results');
      if(el){ el.innerHTML=`<div class="qs-empty" style="color:var(--danger)"><i class="ti ti-alert-circle"></i> Erreur recherche : ${esc(e.message)}</div>`; el.style.display='block'; }
    }
  },200);
}
function clearQuickSearch(){const el=$('qs-results');if(el)el.style.display='none';}
function positionQsResults(){
  const inp = document.getElementById('qs-input');
  let el = document.getElementById('qs-results');
  if(!inp || !el) return;
  // Sortir du stacking context backdrop-filter du parent
  if(el.parentElement !== document.body) document.body.appendChild(el);
  const r = inp.getBoundingClientRect();
  el.style.cssText += ';position:fixed !important;top:'+(r.bottom+6)+'px;left:'+r.left+'px;width:'+Math.max(r.width,400)+'px;z-index:99999 !important';
}

function showQuickResults(res,q){
  const el=$('qs-results');if(!el)return;
  const{fauteuils=[],clients=[],commandes=[]}=res;
  if(!fauteuils.length&&!clients.length&&!commandes.length){
    positionQsResults();el.innerHTML=`<div class="qs-empty"><i class="ti ti-search-off"></i> ${TR("Aucun résultat pour \"")}<b>${esc(q)}</b>"</div>`;
    el.style.display='block';return;
  }
  let html='';
  if(fauteuils.length){
    html+=`<div class="qs-section-label">Fauteuils</div>`;
    html+=fauteuils.map(f=>`<div class="qs-item">
      <div style="display:flex;align-items:center;gap:10px">
        <i class="ti ti-wheelchair" style="font-size:19px;color:var(--accent);flex-shrink:0"></i>
        <div style="flex:1;min-width:0">
          <div style="font-weight:700;font-size:14px">${esc(f.modele||'?')} <span class="mono" style="font-weight:400;color:var(--text3);font-size:13px">${esc(f.serie)}</span></div>
          <div style="font-size:13px;color:var(--text2)">${esc(f.client_nom||'')}${f.date_achat?' — achat '+fd(f.date_achat):''}</div>
        </div>
        <span class="badge ${f.nb_interventions>0?'attente':'g'}" style="font-size:11px">${f.nb_interventions} inter.</span>
      </div>
      <div style="display:flex;gap:6px;margin-top:6px;padding-left:28px;flex-wrap:wrap">
        <button class="btn sm primary" onclick="quickNewInter(${f.id},${f.client_id})"><i class="ti ti-plus"></i>${TR('Nouvelle intervention')}</button>
        <button class="btn sm" onclick="setView('fauteuil',{fauteuilId:${f.id},clientId:${f.client_id}});clearQuickSearch()"><i class="ti ti-eye"></i>${TR("Voir la fiche")}</button>
        <button class="btn sm" onclick="${f.commande_id
          ? `setView('commandes');clearQuickSearch();setTimeout(()=>modalCommande(${f.commande_id}),300)`
          : `setView('commandes',{q:${JSON.stringify(f.serie||'')}});clearQuickSearch()`
        }"><i class="ti ti-clipboard-list"></i>${TR('Commande')}</button>
      </div>
    </div>`).join('');
  }
  if(commandes.length){
    html+=`<div class="qs-section-label" style="margin-top:4px">Commandes</div>`;
    html+=commandes.map(cmd=>{
      const statut = cmdStatutClass ? cmdStatutClass(cmd.statut||'En préparation') : '';
      return `<div class="qs-item" onclick="setView('commandes');clearQuickSearch();setTimeout(()=>modalCommande(${cmd.id}),300)" style="cursor:pointer">
        <div style="display:flex;align-items:center;gap:10px">
          <i class="ti ti-clipboard-list" style="font-size:19px;color:var(--accent);flex-shrink:0"></i>
          <div style="flex:1;min-width:0">
            <div style="font-weight:700;font-size:14px">${esc(cmd.distributeur_nom)}${cmd.bdc?` <span class="mono" style="font-weight:400;color:var(--text3);font-size:13px">${esc(cmd.bdc)}</span>`:''}${cmd.modele_demo?` <span class="badge hg" style="font-size:11px">🔄 ${t('cmd_demo_badge')||'Démo'}</span>`:''}</div>
            <div style="font-size:13px;color:var(--text2)">${esc(cmd.modele||'')}${cmd.num_facture?' · Facture : '+esc(cmd.num_facture):''}${cmd.num_serie?' · '+esc(cmd.num_serie):''}${cmd.date_commande?' · '+fd(cmd.date_commande):''}</div>
          </div>
          ${cmd.statut?`<span class="badge ${statut}" style="font-size:11px">${esc(tStatut(cmd.statut))}</span>`:''}
        </div>
      </div>`;
    }).join('');
  }
  if(clients.length){
    html+=`<div class="qs-section-label" style="margin-top:4px">Distributeurs</div>`;
    html+=clients.map(c=>`<div class="qs-item" onclick="setView('client',{clientId:${c.id}});clearQuickSearch()">
      <div style="display:flex;align-items:center;gap:10px">
        <i class="ti ti-users" style="font-size:19px;color:var(--accent);flex-shrink:0"></i>
        <div style="flex:1">
          <div style="font-weight:700;font-size:14px">${esc(c.nom)}</div>
          <div style="font-size:13px;color:var(--text2)">${esc(c.ville||'')} — ${c.nb_fauteuils||0} fauteuil${(c.nb_fauteuils||0)!==1?'s':''}</div>
        </div>
        <button class="btn sm primary" onclick="event.stopPropagation();modalNewIntervention(null,${c.id});clearQuickSearch()"><i class="ti ti-plus"></i>Intervention</button>
      </div>
    </div>`).join('');
  }
  el.innerHTML=html;el.style.display='block';
}
async function quickNewInter(fauteuilId,clientId){clearQuickSearch();const inp=$('qs-input');if(inp)inp.value='';await modalNewIntervention(fauteuilId,clientId);}
async function importerExcel(file){
  if(!file)return;
  const progress=$('qs-import-progress');
  if(progress){progress.style.display='block';progress.innerHTML=`<div class="card" style="padding:12px;display:flex;align-items:center;gap:10px"><i class="ti ti-loader-2" style="font-size:21px;color:var(--accent)"></i><span>Import en cours : <b>${esc(file.name)}</b>…</span></div>`;}
  try{
    const res=await API.importExcel(file);
    const s=res.stats;
    if(progress){progress.innerHTML=`<div class="card" style="padding:12px;background:var(--success-bg);border-color:var(--success)">
      <div style="font-weight:700;color:var(--success);margin-bottom:6px"><i class="ti ti-check"></i> Import réussi (${res.sheets.join(', ')})</div>
      <div style="font-size:13px;display:flex;gap:16px;flex-wrap:wrap">
        <span>✚ ${s.clients} nouveaux clients</span><span>✚ ${s.fauteuils} nouveaux fauteuils</span>
        <span>↻ ${s.doublons} mis à jour</span><span style="color:var(--text3)">— ${s.ignores} ignorés (accessoires)</span>
        ${s.erreurs?`<span style="color:var(--danger)">⚠ ${s.erreurs} erreurs</span>`:''}
      </div>
      <button class="btn sm" style="margin-top:8px" onclick="this.parentElement.parentElement.style.display='none';render()"><i class="ti ti-x"></i>${TR('Fermer')}</button>
    </div>`;}
    refreshBadges();
  }catch(e){
    if(progress){progress.innerHTML=`<div class="card" style="padding:12px;background:var(--danger-bg);border-color:var(--danger)"><div style="color:var(--danger);font-weight:700"><i class="ti ti-alert-circle"></i> Erreur : ${esc(e.message)}</div><button class="btn sm" style="margin-top:8px" onclick="this.parentElement.parentElement.style.display='none'"><i class="ti ti-x"></i>${TR('Fermer')}</button></div>`;}
  }
}
document.addEventListener('click',e=>{const qs=$('qs-results'),inp=$('qs-input');if(qs&&!qs.contains(e.target)&&e.target!==inp)clearQuickSearch();});

// ── RECHERCHE FAUTEUIL DANS FORMULAIRE INTERVENTION ───────────────
async function searchFauteuilInter(q){
  const drop=document.getElementById('fauteuil-inter-drop');
  if(!drop)return;
  if(!q||q.trim().length<2){drop.style.display='none';return;}
  try{
    const res=await API.recherche(q.trim());
    const fauteuils=res.fauteuils||[];
    if(!fauteuils.length){drop.innerHTML=`<div class="qs-empty" style="padding:10px 12px;font-size:13px;color:var(--text3)">${TR("Aucun fauteuil — utilisez \"+ Créer\" pour en ajouter un")}</div>`;drop.style.display='block';return;}
    drop.innerHTML=fauteuils.map(f=>`<div class="piece-option" onmousedown="event.preventDefault();selectFauteuilInter(${f.id},'${esc(f.modele||'')}','${esc(f.serie||'')}',${f.client_id||'null'},'${esc(f.client_nom||'')}')">
      <div style="font-size:14px;font-weight:700">${esc(f.modele||'?')} <span class="mono" style="font-weight:400;font-size:13px;color:var(--accent)">${esc(f.serie)}</span></div>
      <div style="font-size:12px;color:var(--text3)">${esc(f.client_nom||'')}${f.date_achat?' — achat '+fd(f.date_achat):''}</div>
    </div>`).join('');
    drop.style.display='block';
  }catch(e){}
}
function toggleAutreDistrib(checked){
  const readonly=document.getElementById('distrib-readonly');
  const searchWrap=document.getElementById('distrib-search-wrap');
  const cb=document.getElementById('f-autre-distrib');
  if(!readonly||!searchWrap)return;
  if(checked){
    // Passer en mode recherche libre
    readonly.style.display='none';
    searchWrap.style.display='block';
    // Vider le client sélectionné pour forcer un nouveau choix
    const hid=document.getElementById('f-client');if(hid)hid.value='';
    setTimeout(()=>{const inp=document.getElementById('f-client-search');if(inp){inp.value='';inp.focus();}},50);
  } else {
    // Revenir au distributeur du fauteuil
    searchWrap.style.display='none';
    readonly.style.display='flex';
    const inp=document.getElementById('f-client-search');if(inp)inp.value='';
  }
}

function selectFauteuilInter(id,modele,serie,clientId,clientNom){
  const hid=document.getElementById('f-fauteuil');if(hid)hid.value=id;
  const inp=document.getElementById('f-serie-search');if(inp)inp.value=`${modele} — ${serie}`;
  const drop=document.getElementById('fauteuil-inter-drop');if(drop)drop.style.display='none';
  // Mettre à jour l'affichage du distributeur (mode lecture)
  const clientHid=document.getElementById('f-client');
  const distribNom=document.getElementById('distrib-readonly-nom');
  const autreDistrib=document.getElementById('f-autre-distrib');
  if(!autreDistrib?.checked){
    // Mode normal : afficher le distributeur du fauteuil
    if(clientHid)clientHid.value=clientId||'';
    if(distribNom)distribNom.textContent=clientNom||'—';
    const readonly=document.getElementById('distrib-readonly');
    if(readonly)readonly.style.display='flex';
    const searchWrap=document.getElementById('distrib-search-wrap');
    if(searchWrap)searchWrap.style.display='none';
  }
}
function toggleNewFauteuilInline(){
  const el=document.getElementById('new-fauteuil-inline');
  if(!el)return;
  const open=el.style.display==='none';
  el.style.display=open?'block':'none';
  if(open)setTimeout(()=>{const s=document.getElementById('nf-serie');if(s&&!document.getElementById('nf-serie-absent')?.checked)s.focus();},50);
}
function toggleSerieAbsent(checked){
  const inp=document.getElementById('nf-serie');
  const msg=document.getElementById('nf-serie-absent-msg');
  if(!inp)return;
  inp.disabled=checked;inp.value='';inp.style.opacity=checked?'0.4':'1';
  inp.placeholder=checked?'— généré automatiquement —':'ex: A06L2502011042';
  if(msg)msg.style.display=checked?'block':'none';
}
async function createFauteuilInline(){
  const clientId=parseInt(gv('f-client'));
  if(!clientId){alert("Sélectionnez d'abord un distributeur.");return;}
  const serieAbsent=document.getElementById('nf-serie-absent')?.checked;
  const modele=gv('nf-modele');
  const serie=serieAbsent?`INCONNU-${modele.replace(/\s+/g,'-').toUpperCase()}-${Date.now().toString().slice(-6)}`:gv('nf-serie').trim();
  if(!serie){alert('Le numéro de série est requis (ou cochez "Numéro absent").');return;}
  try{
    const f=await API.createFauteuil({client_id:clientId,modele,serie,date_achat:gv('nf-dateachat')||null,duree_garantie_mois:parseInt(gv('nf-garduree'))||24});
    const hid=document.getElementById('f-fauteuil');if(hid)hid.value=f.id;
    const inp=document.getElementById('f-serie-search');if(inp)inp.value=`${f.modele} — ${f.serie}`;
    const el=document.getElementById('new-fauteuil-inline');if(el)el.style.display='none';
    toast(f.already_exists?`Fauteuil (${f.serie}) déjà en base — sélectionné`:`Fauteuil ${f.modele} (${f.serie}) créé`,'ti-wheelchair');
  }catch(e){alert(TR('Erreur : ')+e.message);}
}

// ── RECHERCHE CLIENTS DANS FORMULAIRE ────────────────────────────
function searchClients(q,allClients){
  const drop=document.getElementById('client-drop');if(!drop)return;
  const query=q.toLowerCase().trim();
  const results=(query?allClients.filter(c=>c.nom.toLowerCase().includes(query)||(c.ville&&c.ville.toLowerCase().includes(query))):allClients).slice(0,15);
  if(!results.length){drop.style.display='none';return;}
  drop.innerHTML=results.map(c=>`<div class="piece-option" onmousedown="event.preventDefault();selectClient(${c.id},'${c.nom.replace(/'/g,"\'")}')">
    <div style="font-size:13px;font-weight:600">${esc(c.nom)}</div>
    <div style="font-size:12px;color:var(--text3)">${esc(c.ville||'')}${c.contact?' — '+esc(c.contact):''}</div>
  </div>`).join('');
  drop.style.display='block';
}
async function selectClient(id,nom){
  const inp=document.getElementById('f-client-search');
  const hid=document.getElementById('f-client');
  if(inp)inp.value=nom;
  if(hid)hid.value=id;
  const drop=document.getElementById('client-drop');if(drop)drop.style.display='none';
  // En mode "autre distributeur" on ne recharge pas les fauteuils
  const autreDistrib=document.getElementById('f-autre-distrib');
  if(!autreDistrib?.checked) await refreshFauteuilSelect();
}

// ── FACTURES VF SUR FICHE FAUTEUIL ───────────────────────────────
function toggleEditFacture(interId, currentVal){
  const display = document.getElementById('facture-display-'+interId);
  const edit    = document.getElementById('facture-edit-'+interId);
  const input   = document.getElementById('facture-input-'+interId);
  if(!display||!edit) return;
  display.style.display = 'none';
  edit.style.display    = 'flex';
  if(input){ input.value = currentVal; input.focus(); input.select(); }
}

async function saveFactureInter(interId){
  const input = document.getElementById('facture-input-'+interId);
  if(!input) return;
  const val = input.value.trim();
  try {
    await API.updateIntervention(interId, { num_facture: val || null });
    // Mettre à jour l'affichage
    const display = document.getElementById('facture-display-'+interId);
    const edit    = document.getElementById('facture-edit-'+interId);
    if(display){ display.innerHTML = val ? `<span class="mono" style="color:var(--accent)">${esc(val)}</span>` : '<span style="color:var(--text3)">—</span>'; display.style.display='block'; }
    if(edit)    edit.style.display = 'none';
    toast(TR('Numéro de facture mis à jour'),'ti-receipt');
  } catch(e) { alert(TR('Erreur : ')+e.message); }
}

async function chargerFacturesVF(fauteuilId){
  const el=document.getElementById('factures-vf-content');if(!el)return;
  el.innerHTML='<i class="ti ti-loader-2"></i> Chargement depuis VosFactures…';
  try{
    const{factures,serie,configured}=await API.facturesVF(fauteuilId);
    if(!configured){el.innerHTML='<span style="color:var(--text3)">'+TR("VosFactures non configuré.")+'</span>';return;}
    if(!factures.length){el.innerHTML=`<span style="color:var(--text3)">${TR('Aucune facture trouvée pour la série')} <span class="mono">${esc(serie||'?')}</span>.</span>`;return;}
    el.innerHTML=`<table class="t"><thead><tr><th>${TR('Numéro')}</th><th>${t('col_date')}</th><th>${TR("Client VF")}</th><th>Montant TTC</th><th>${t('col_statut')}</th><th></th></tr></thead>
      <tbody>${factures.map(f=>`<tr>
        <td class="mono" style="color:var(--accent)">${esc(f.numero)}</td>
        <td>${f.date?fd(f.date.substring(0,10)):'—'}</td>
        <td style="font-size:12px">${esc(f.client_nom||'')}</td>
        <td style="font-weight:700">${f.montant_ttc?parseFloat(f.montant_ttc).toFixed(2)+' €':'—'}</td>
        <td><span class="badge ${f.statut==='paid'?'g':'attente'}">${f.statut==='paid'?'Payée':t('inter_statut_attente')}</span></td>
        <td><a href="${esc(f.url)}" target="_blank" class="btn sm"><i class="ti ti-external-link"></i>VF</a></td>
      </tr>`).join('')}</tbody></table>`;
  }catch(e){el.innerHTML=`<span style="color:var(--danger)">Erreur : ${esc(e.message)}</span>`;}
}

// ── SYNC HISTORIQUE VF ────────────────────────────────────────────
let SYNC_POLL_TIMER=null;
async function syncHistorique(){
  const el=document.getElementById('historique-progress');if(!el)return;
  el.style.display='block';
  el.innerHTML=`<div class="card" style="padding:10px;font-size:13px"><div style="font-weight:600;margin-bottom:4px"><i class="ti ti-loader-2"></i> ${TR('Sync historique lancée en arrière-plan…')}</div><div id="sync-histo-msg" style="color:var(--text3)">${TR('Démarrage…')}</div><div style="font-size:12px;color:var(--text3);margin-top:4px">${TR("Cela peut prendre 10 à 20 min. Vous pouvez continuer à utiliser l'application.")}</div></div>`;
  try{await API.vfSyncHistorique();pollSyncHistorique();}catch(e){el.innerHTML=`<div class="card" style="padding:10px;background:var(--danger-bg);border-color:var(--danger);font-size:13px;color:var(--danger)"><i class="ti ti-alert-circle"></i> Erreur : ${esc(e.message)}</div>`;}
}
function pollSyncHistorique(){
  clearInterval(SYNC_POLL_TIMER);
  SYNC_POLL_TIMER=setInterval(async()=>{
    try{
      const s=await API.vfSyncHistoriqueStatus();
      const el=document.getElementById('historique-progress');
      const msg=document.getElementById('sync-histo-msg');
      if(!el){clearInterval(SYNC_POLL_TIMER);return;}
      if(msg)msg.textContent=s.progress||'…';
      if(s.done){
        clearInterval(SYNC_POLL_TIMER);
        if(s.error){el.innerHTML=`<div class="card" style="padding:10px;background:var(--danger-bg);border-color:var(--danger);font-size:13px;color:var(--danger)"><i class="ti ti-alert-circle"></i> Erreur : ${esc(s.error)}<button class="btn sm" style="display:block;margin-top:6px" onclick="this.parentElement.parentElement.style.display='none'"><i class="ti ti-x"></i>${TR('Fermer')}</button></div>`;}
        else{el.innerHTML=`<div class="card" style="padding:10px;background:var(--success-bg);border-color:var(--success);font-size:13px"><div style="font-weight:700;color:var(--success);margin-bottom:6px"><i class="ti ti-check"></i> ${TR('Sync historique terminée !')}</div><div>${esc(s.results?.clients||'—')}</div><div>${esc(s.results?.products||'—')}</div><div>${esc(s.results?.invoices||'—')}</div><button class="btn sm" style="margin-top:8px" onclick="this.parentElement.parentElement.style.display='none';render()"><i class="ti ti-x"></i>${TR('Fermer')}</button></div>`;toast(TR('Sync historique terminée'),'ti-history');}
      }
    }catch(e){}
  },5000);
}

// ── FUSION CLIENTS ────────────────────────────────────────────────
async function modalFusionnerClient(idCible){
  const clients=await API.clients();
  const cible=clients.find(c=>c.id===idCible);if(!cible)return;
  window._FUSION_CLIENTS=clients.filter(c=>c.id!==idCible);
  window._FUSION_OUVERT=cible; // fiche depuis laquelle on a ouvert la modale
  window._FUSION_AUTRE=null;   // autre fiche (doublon) sélectionnée
  showModal(`<div style="width:min(92vw,640px)">
    <div class="modal-header"><i class="ti ti-git-merge" style="font-size:19px;color:var(--accent)"></i><h2>${TR('Fusionner un doublon')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="min-height:340px">
      <div class="form-group"><label class="form-label">${TR("Autre fiche (le doublon)")}</label>
        <div style="position:relative">
          <input class="form-input" id="fusion-search" placeholder="Taper le nom de l'autre fiche…" autocomplete="off"
            oninput="searchFusionClient(this.value)" onfocus="searchFusionClient(this.value)"
            onblur="setTimeout(()=>{const d=document.getElementById('fusion-drop');if(d)d.style.display='none'},150)">
          <input type="hidden" id="fusion-source-id">
          <div id="fusion-drop" class="piece-dropdown" style="display:none;position:absolute;left:0;right:0;top:100%;z-index:50;max-height:300px;overflow-y:auto;background:var(--surface,#fff);border:1px solid var(--border,#ddd);border-radius:var(--radius,8px);box-shadow:0 8px 24px rgba(0,0,0,.14);margin-top:2px"></div>
        </div>
      </div>
      <div class="form-group" id="fusion-choix-garder" style="display:none">
        <label class="form-label">Quelle fiche conserver ?</label>
        <div style="display:flex;flex-direction:column;gap:8px">
          <label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;border:1px solid var(--border);border-radius:var(--radius);padding:10px 12px">
            <input type="radio" name="fusion-garder" value="ouvert" checked onchange="majApercuFusion()" style="margin-top:2px">
            <div><div style="font-weight:600;font-size:14px">${esc(cible.nom)}</div>
              <div style="font-size:12px;color:var(--text3)">Fiche actuelle — ${cible.nb_fauteuils||0} fauteuil(s)</div></div>
          </label>
          <label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer;border:1px solid var(--border);border-radius:var(--radius);padding:10px 12px">
            <input type="radio" name="fusion-garder" value="autre" onchange="majApercuFusion()" style="margin-top:2px">
            <div><div style="font-weight:600;font-size:14px" id="fusion-autre-nom">—</div>
              <div style="font-size:12px;color:var(--text3)" id="fusion-autre-info">—</div></div>
          </label>
        </div>
      </div>
      <div class="form-group"><label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px">
        <input type="checkbox" id="fusion-vf-ignore" checked>
        <span>${TR('Empêcher la sync VosFactures de recréer ce doublon')}</span>
      </label></div>
      <div id="fusion-apercu" style="background:var(--danger-bg);border:1px solid var(--danger);border-radius:var(--radius);padding:8px 12px;font-size:13px;color:var(--danger);display:none"></div>
    </div>
    <div class="modal-footer">
      <button class="btn" onclick="closeModal()">${t('btn_annuler')}</button>
      <button class="btn danger" onclick="confirmerFusion()"><i class="ti ti-git-merge"></i>${TR('Fusionner et supprimer')}</button>
    </div>
  </div>`);
}
function searchFusionClient(q){
  const drop=document.getElementById('fusion-drop');if(!drop)return;
  const query=q.toLowerCase().trim();
  const results=(query?(window._FUSION_CLIENTS||[]).filter(c=>c.nom.toLowerCase().includes(query)):(window._FUSION_CLIENTS||[])).slice(0,30);
  if(!results.length){drop.style.display='none';return;}
  drop.innerHTML=results.map(c=>`<div class="piece-option" onmousedown="event.preventDefault();selectFusionSource(${c.id},'${c.nom.replace(/'/g,"\\'")}',${c.nb_fauteuils||0})"><div style="font-size:13px;font-weight:600">${esc(c.nom)}</div><div style="font-size:12px;color:var(--text3)">${c.nb_fauteuils||0} fauteuil(s)</div></div>`).join('');
  drop.style.display='block';
}
function selectFusionSource(id,nom,nbFauteuils){
  const inp=document.getElementById('fusion-search');if(inp)inp.value=nom;
  const hid=document.getElementById('fusion-source-id');if(hid)hid.value=id;
  const drop=document.getElementById('fusion-drop');if(drop)drop.style.display='none';
  window._FUSION_AUTRE={id,nom,nb_fauteuils:nbFauteuils};
  const bloc=document.getElementById('fusion-choix-garder');if(bloc)bloc.style.display='';
  const an=document.getElementById('fusion-autre-nom');if(an)an.textContent=nom;
  const ai=document.getElementById('fusion-autre-info');if(ai)ai.textContent=`Autre fiche — ${nbFauteuils} fauteuil(s)`;
  majApercuFusion();
}
function majApercuFusion(){
  const ouvert=window._FUSION_OUVERT, autre=window._FUSION_AUTRE;
  if(!ouvert||!autre)return;
  const garder=document.querySelector('input[name="fusion-garder"]:checked')?.value||'ouvert';
  const conserve = garder==='autre' ? autre : ouvert;
  const supprime = garder==='autre' ? ouvert : autre;
  const ap=document.getElementById('fusion-apercu');
  if(ap){
    ap.style.display='';
    ap.innerHTML=`<i class="ti ti-alert-triangle"></i> Les fauteuils, interventions et commandes de <b>${esc(supprime.nom)}</b> ${TR('seront transférés vers')} <b>${esc(conserve.nom)}</b>, puis <b>${esc(supprime.nom)}</b> sera supprimé définitivement.`;
  }
}
async function confirmerFusion(){
  const ouvert=window._FUSION_OUVERT, autre=window._FUSION_AUTRE;
  if(!ouvert||!autre){alert(TR('Veuillez sélectionner une autre fiche.'));return;}
  const garder=document.querySelector('input[name="fusion-garder"]:checked')?.value||'ouvert';
  const idCible  = garder==='autre' ? autre.id : ouvert.id;
  const idSource = garder==='autre' ? ouvert.id : autre.id;
  const nomConserve = garder==='autre' ? autre.nom : ouvert.nom;
  const nomSupprime = garder==='autre' ? ouvert.nom : autre.nom;
  const vfIgnore=document.getElementById('fusion-vf-ignore')?.checked!==false;
  if(!confirm(`Confirmer la fusion ? "${nomSupprime}" sera supprimé et son contenu transféré vers "${nomConserve}".`))return;
  try{
    const r=await API.fusionnerClients(idCible,idSource,vfIgnore);
    toast(`Fusion réussie — ${r.fauteuils_transferes} fauteuil(s) transférés`,'ti-git-merge');
    closeModal();
    // Si on était sur une fiche client : aller sur la fiche conservée (idCible)
    if(STATE.view==='client'){ setView('client',{clientId:idCible}); }
    else { render(); }
  }catch(e){alert(TR('Erreur : ')+e.message);}
}
window.modalFusionnerClient = modalFusionnerClient;
window.searchFusionClient = searchFusionClient;
window.selectFusionSource = selectFusionSource;
window.majApercuFusion = majApercuFusion;
window.confirmerFusion = confirmerFusion;

// ── INIT ────────────────────────────────────────────────────────────
document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active',n.dataset.view==='dashboard'));
applyNavTranslations();

(async () => {
  // Lien « Valider l'accès » du mail sav@ : on garde l'id même si la connexion est demandée d'abord
  try{ const q=new URLSearchParams(location.search).get('espace_demande'); if(q){ sessionStorage.setItem('espace_demande', q); history.replaceState(null,'',location.pathname); } }catch(_){}
  // Charger l'utilisateur courant (rôle, nom) avant d'afficher quoi que ce soit
  try {
    const r = await fetch('/api/auth/me');
    if (r.status === 401) { window.location.href = '/login'; return; }
    CURRENT_USER = await r.json();
  } catch(e) {
    window.location.href = '/login';
    return;
  }
  // Appliquer la langue de l'utilisateur (override la préférence navigateur)
  if(CURRENT_USER.langue && CURRENT_USER.langue !== (typeof LANG !== 'undefined' ? LANG : 'fr')){
    switchLang(CURRENT_USER.langue, false); // false = ne pas sauvegarder en DB (déjà en DB)
  }
  appliquerNavRole();
  // Compte à accès restreint (ex. « éclatés uniquement ») : ouvrir le premier module autorisé
  if(!hasAccess(STATE.view)){
    const premier=[...document.querySelectorAll('.nav-item[data-view]')].find(n=>hasAccess(n.dataset.view));
    if(premier){ STATE.view=premier.dataset.view; document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active', n.dataset.view===STATE.view)); }
  }
  // Langue choisie à la connexion (FR / EN / SV) : les éclatés s'ouvrent dans cette langue
  if(CURRENT_USER.langue_eclates && window._ECL && !window._ECL.lang) window._ECL.lang=CURRENT_USER.langue_eclates;
  if(estDistributeur()){   // espace distributeur : rien d'autre à charger
    render(); return;
  }
  try{ const dm=sessionStorage.getItem('espace_demande'); if(dm){ sessionStorage.removeItem('espace_demande'); setTimeout(()=>ouvrirDemandeEspace(parseInt(dm)),600); } }catch(_){}
  loadVfStatus();
  refreshBadges();
  setInterval(refreshBadges, 60000);
  refreshDiscussionsBadge();
  setInterval(refreshDiscussionsBadge, 45000);
  render();


async function syncPaiementCommande(id){
  toast(TR('Vérification du paiement…'),'ti-loader-2');
  try{
    const resp = await fetch('/api/commandes/'+id+'/sync-paiement',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    const r = await resp.json();
    if(r.ok){
      const st = (r.statut||'').toLowerCase();
      const paid = st==='paye'||st==='payé'||st==='paid';
      const imp  = st==='impaye'||st==='impayé'||st==='unpaid';
      const label = paid?'✅ Payé':imp?'⚠️ Impayé':'⏳ En attente';
      toast(TR('Statut paiement : ')+label,'ti-check',paid?'var(--success)':imp?'var(--danger)':'var(--warning)');
      console.log('[PAIEMENT RAW]', (r.source||'')+' ', JSON.stringify(r.raw,null,2));
      modalCommande(id);
    } else toast(TR('Erreur : ')+(r.reason||r.error||'Inconnu'),'ti-alert-circle','var(--warning)');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
}
window.syncPaiementCommande = syncPaiementCommande;

async function syncPaiementsPennylane(btn){
  if(btn){ btn.disabled=true; btn.dataset._html=btn.innerHTML; btn.innerHTML='<i class="ti ti-loader-2"></i>'+TR('Vérification…'); }
  toast(TR('Vérification des paiements Pennylane…'),'ti-loader-2');
  try{
    const r = await API.syncPaiementsPennylane();
    if(r.ok){
      toast(TR('Paiements Pennylane : ')+`${r.total} ${TR('vérifiés')} · ✅ ${r.paye} · ⚠️ ${r.impaye} · ⏳ ${r.attente}`+(r.introuvable?` · ${r.introuvable} ${TR('introuvables')}`:''),'ti-check','var(--success)');
      renderCommandesView();
    } else toast(TR('Erreur : ')+(r.reason||r.error||'Inconnu'),'ti-alert-circle','var(--warning)');
  }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); }
  finally{ if(btn){ btn.disabled=false; if(btn.dataset._html) btn.innerHTML=btn.dataset._html; } }
}
window.syncPaiementsPennylane = syncPaiementsPennylane;


// ══════════════════════════════════════════════════════════════════
// VUE COMMANDE SUÈDE : réappro pièces auprès d'Eloflex AB
// ══════════════════════════════════════════════════════════════════
async function renderCommandeSuede(ttl, c, a) {
  if (window._CSPO && window._CSPO.vue === 'edition' && typeof csRenderEdition === 'function') return csRenderEdition(ttl, c, a);
  ttl.textContent = t('nav_commande_suede') || 'Commande Suède';
  a.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
    <button class="btn" onclick="modalNouvelleCommandeSuede()" title="${TR('Ancien circuit : bon de commande saisi dans VosFactures')}"><i class="ti ti-download"></i>${TR('Importer de VosFactures')}</button>
    ${typeof csDepuisDevisPL === 'function' ? `<button class="btn" onclick="csDepuisDevisPL()"><i class="ti ti-file-import"></i>${TR('Depuis un devis Pennylane')}</button>` : ''}
    ${typeof csCorrespondances === 'function' ? `<button class="btn" onclick="csCorrespondances()" title="${TR('Références des devis Pennylane → références Suède')}"><i class="ti ti-arrows-exchange"></i>${TR('Correspondances réf.')}</button>` : ''}
    ${typeof csNouveau === 'function' ? `<button class="btn primary" onclick="csNouveau()"><i class="ti ti-plus"></i>${TR('Nouveau bon de commande')}</button>` : ''}</div>`;
  c.innerHTML = `<div id="cs-body"><div style="color:var(--text2);font-size:14px;padding:20px 0">${t('msg_chargement')||'Chargement…'}</div></div>`;
  chargerCommandesSuede();
  // Liste rafraîchie toutes les 30 s (bons créés par les collègues)
  clearInterval(window._csListeTimer);
  window._csListeTimer = setInterval(() => { if (!document.getElementById('cs-body')) { clearInterval(window._csListeTimer); return; } if (!document.hidden && !document.querySelector('.modal-overlay')) chargerCommandesSuede(); }, 30000);
}

async function chargerCommandesSuede() {
  const el = document.getElementById('cs-body');
  if (!el) return;
  try {
    const list = await API.commandesSuede();
    if (!list.length) {
      el.innerHTML = `<div class="empty"><i class="ti ti-truck-delivery"></i>${TR('Aucune commande Suède.')}<br><span style="font-size:13px;color:var(--text3)">${TR('Créez-en une pour réapprovisionner le stock de pièces depuis Eloflex AB.')}</span></div>`;
      return;
    }
    el.innerHTML = `<div class="table-wrap"><table class="t">
      <thead><tr><th>${TR('Référence')}</th><th>${TR('Étape')}</th><th>${TR('Livrer à')}</th><th>Date</th><th>Transporteur</th><th>Suivi</th><th>${TR('Livraison')}</th><th>Lignes</th><th>Stock</th><th></th></tr></thead>
      <tbody>${list.map(cs => {
        const lien = lienSuiviColis(cs.transporteur, cs.num_suivi);
        const badgeStock = cs.stock_integre
          ? '<span class="badge g">'+TR("Intégré")+'</span>'
          : (cs.date_livraison ? '<span class="badge hg">'+TR("À intégrer")+'</span>' : '<span class="badge" style="opacity:.6">En attente</span>');
        const reliquat = cs.total_reliquat > 0 ? ` <span class="badge hg" title="Reliquat">R:${cs.total_reliquat}</span>` : '';
        return `<tr onclick="ouvrirCommandeSuede(${cs.id})" style="cursor:pointer">
          <td style="font-weight:600" class="mono">${esc(cs.numero_bc)}${cs.reference_client ? `<div style="font-size:11.5px;font-weight:400;color:var(--text3)">${TR('Réf. client')} ${esc(cs.reference_client)}</div>` : ''}${cs.devis_pennylane ? `<div style="font-size:11.5px;font-weight:400;color:var(--text3)">${TR('Devis')} ${esc(cs.devis_pennylane)}</div>` : ''}</td>
          <td>${typeof csBadgeEtape === 'function' ? csBadgeEtape(cs) : esc(cs.statut || '')}${cs.valide_par ? `<div style="font-size:11.5px;color:var(--text3)">${TR('validée par')} ${esc(cs.valide_par)}</div>` : (cs.cree_par ? `<div style="font-size:11.5px;color:var(--text3)">${TR('créée par')} ${esc(cs.cree_par)}</div>` : '')}</td>
          <td style="font-size:13px">${esc(cs.livraison_nom || '—')}</td>
          <td>${cs.date_commande ? fd(cs.date_commande) : '—'}</td>
          <td>${esc(cs.transporteur || '—')}</td>
          <td>${lien ? `<a href="${lien}" target="_blank" rel="noopener" onclick="event.stopPropagation()" class="mono" style="color:var(--accent)">${esc(cs.num_suivi)}</a>` : (cs.num_suivi ? `<span class="mono">${esc(cs.num_suivi)}</span>` : '—')}</td>
          <td>${cs.date_livraison ? fd(cs.date_livraison) : '—'}</td>
          <td>${cs.nb_lignes || 0}${reliquat}</td>
          <td>${badgeStock}</td>
          <td><button class="btn sm" onclick="event.stopPropagation();ouvrirCommandeSuede(${cs.id})"><i class="ti ti-arrow-right"></i></button></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>`;
  } catch (e) {
    el.innerHTML = `<div style="color:var(--danger);padding:20px 0;font-size:14px">Erreur : ${esc(e.message)}</div>`;
  }
}

// Lignes en cours de saisie (création). Format aligné sur le serveur :
// { catalogue_id, reference, designation, quantite }
let _csLignes = [];
let _csCatalogue = null;

function modalNouvelleCommandeSuede() {
  _csLignes = [];
  showModal(`
    <div class="modal-header"><h3><i class="ti ti-truck-delivery"></i>${TR('Nouvelle commande Suède')}</h3>
      <button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-group"><label class="form-label">${TR('Référence de la commande')}</label>
        <input class="form-input mono" id="cs-bc" placeholder="STOCK0241" style="max-width:220px">
        <div style="font-size:12px;color:var(--text3);margin-top:3px">${TR("Votre référence interne (ex. STOCK + numéro).")}</div>
      </div>

      <details open style="margin:10px 0;border:0.5px solid var(--border);border-radius:8px;padding:8px 12px">
        <summary style="cursor:pointer;font-size:13px;color:var(--text2)">${TR("Importer depuis un bon de commande VosFactures")}</summary>
        <div style="display:flex;gap:6px;margin-top:8px">
          <input class="form-input" id="cs-vf-url" placeholder="Collez l'URL ou l'ID du document VosFactures" style="flex:1">
          <button class="btn primary" type="button" onclick="importerDocVF()"><i class="ti ti-download"></i>Importer</button>
        </div>
        <div style="font-size:12px;color:var(--text3);margin-top:3px">${TR('Ex. https://eloflex.vosfactures.fr/warehouse_documents/73745036 — ou le numéro du document.')}</div>
        <div id="cs-lookup" style="margin-top:8px"></div>
      </details>

      <div class="section-title" style="margin-top:6px"><i class="ti ti-list"></i>${TR('Pièces commandées')}</div>
      <div style="position:relative;margin-bottom:8px">
        <input class="form-input" id="cs-piece-recherche" placeholder="${TR("Ajouter une pièce du catalogue (réf. ou désignation)…")}" oninput="rechercherPieceSuede(this.value)" autocomplete="off">
        <div id="cs-piece-suggest" style="position:absolute;left:0;right:0;top:100%;background:#fff;border:0.5px solid var(--border);border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.12);z-index:50;max-height:200px;overflow:auto;display:none"></div>
      </div>
      <div id="cs-lignes-liste"></div>

      <div class="grid-2" style="margin-top:10px">
        <div class="form-group"><label class="form-label">Transporteur</label>
          <select class="form-input" id="cs-transporteur">
            <option value="">—</option>
            <option value="UPS">UPS</option>
            <option value="DSV">DSV</option>
            <option value="DB Schenker">DB Schenker</option>
          </select></div>
        <div class="form-group"><label class="form-label">N° de suivi</label>
          <input class="form-input mono" id="cs-suivi" placeholder="1Z…"></div>
      </div>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">${TR("Date de commande")}</label>
          <input class="form-input" id="cs-date" type="date"></div>
        <div class="form-group"><label class="form-label">${TR('Date de livraison prévue')}</label>
          <input class="form-input" id="cs-livraison" type="date"></div>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" onclick="closeModal()">${t('btn_annuler')||'Annuler'}</button>
      <button class="btn primary" onclick="enregistrerCommandeSuede()"><i class="ti ti-check"></i>${TR('Créer')}</button>
    </div>`);
  dessinerLignesSuede();
}

async function rechercherPieceSuede(q) {
  const boite = document.getElementById('cs-piece-suggest');
  if (!boite) return;
  q = (q || '').trim().toLowerCase();
  if (q.length < 1) { boite.style.display = 'none'; return; }
  if (!_csCatalogue) {
    try { _csCatalogue = await API.catalogue(); } catch (_) { _csCatalogue = []; }
  }
  const n = s => String(s || '').toLowerCase();
  const trouves = _csCatalogue.filter(c => n(c.ref).includes(q) || n(c.designation).includes(q)).slice(0, 8);
  if (!trouves.length) { boite.style.display = 'none'; return; }
  boite.innerHTML = trouves.map(c =>
    `<div onclick="ajouterLigneSuede(${c.id})" style="padding:7px 10px;cursor:pointer;border-bottom:0.5px solid rgba(0,0,0,.05);font-size:13px" onmouseover="this.style.background='rgba(46,124,246,.08)'" onmouseout="this.style.background=''">
      <span class="mono" style="color:var(--text3)">${esc(c.ref)}</span> — ${esc(c.designation)}
    </div>`).join('');
  boite.style.display = '';
}
window.rechercherPieceSuede = rechercherPieceSuede;

function ajouterLigneSuede(catalogueId) {
  const art = (_csCatalogue || []).find(c => c.id === catalogueId);
  if (!art) return;
  const existante = _csLignes.find(l => l.catalogue_id === catalogueId);
  if (existante) existante.quantite += 1;
  else _csLignes.push({ catalogue_id: art.id, reference: art.ref, designation: art.designation, quantite: 1, rapproche: true });
  const champ = document.getElementById('cs-piece-recherche');
  if (champ) champ.value = '';
  const boite = document.getElementById('cs-piece-suggest');
  if (boite) boite.style.display = 'none';
  dessinerLignesSuede();
}
window.ajouterLigneSuede = ajouterLigneSuede;

function dessinerLignesSuede() {
  const zone = document.getElementById('cs-lignes-liste');
  if (!zone) return;
  if (!_csLignes.length) {
    zone.innerHTML = '<div style="font-size:13px;color:var(--text3);padding:8px 0">'+TR("Aucune pièce pour l'instant. Ajoutez-les ci-dessus, ou importez un document VosFactures.")+'</div>';
    return;
  }
  zone.innerHTML = `<div class="table-wrap"><table class="t"><thead><tr><th>${TR('Réf.')}</th><th>${TR('Désignation')}</th><th style="width:90px">${TR('Qté')}</th><th></th></tr></thead>
    <tbody>${_csLignes.map((l, i) => `<tr>
      <td class="mono">${esc(l.reference || '—')}${l.rapproche === false ? ' <span class="badge hg" title="Hors catalogue">?</span>' : ''}</td>
      <td>${esc(l.designation)}</td>
      <td><input class="form-input" type="number" min="1" value="${l.quantite}" onchange="majQteLigneSuede(${i}, this.value)" style="width:70px;padding:3px 6px"></td>
      <td><button class="btn sm" onclick="retirerLigneSuede(${i})" title="Retirer"><i class="ti ti-x"></i></button></td>
    </tr>`).join('')}</tbody></table></div>`;
}

function majQteLigneSuede(index, valeur) {
  const q = parseInt(valeur);
  if (_csLignes[index] && q > 0) _csLignes[index].quantite = q;
}
window.majQteLigneSuede = majQteLigneSuede;

function retirerLigneSuede(index) {
  _csLignes.splice(index, 1);
  dessinerLignesSuede();
}
window.retirerLigneSuede = retirerLigneSuede;

// Import direct par URL ou ID du document VosFactures
async function importerDocVF() {
  const saisie = document.getElementById('cs-vf-url')?.value.trim();
  const zone = document.getElementById('cs-lookup');
  if (!saisie) { toast('Collez l\'URL ou l\'ID du document', 'ti-alert-circle'); return; }
  let id = null;
  const m = saisie.match(/warehouse_documents\/(\d+)/) || saisie.match(/\/(\d{4,})/);
  if (m) id = m[1];
  else if (/^\d+$/.test(saisie)) id = saisie;

  if (id) {
    if (zone) zone.innerHTML = '<div style="font-size:13px;color:var(--text2)">'+TR("Chargement du document…")+'</div>';
    try {
      const r = await API.stockDoc(id, '', '1'); // warehouse=1
      if (!r.found || !Array.isArray(r.lignes) || !r.lignes.length) {
        if (zone) zone.innerHTML = '<div style="font-size:13px;color:var(--warning)">'+TR("Document trouvé mais sans lignes exploitables. Ajoutez les pièces manuellement.")+'</div>';
        return;
      }
      fusionnerLignesImportees(r.lignes, r.date);
      if (zone) zone.innerHTML = `<div style="font-size:13px;color:var(--success);padding:6px 0"><i class="ti ti-check"></i> ${r.lignes.length} ligne(s) importée(s)${r.numero ? ' du ' + esc(r.numero) : ''}.</div>`;
    } catch (e) {
      if (zone) zone.innerHTML = `<div style="font-size:13px;color:var(--danger)">Erreur : ${esc(e.message)}</div>`;
    }
    return;
  }
  // Pas d'ID reconnaissable : recherche par numéro via stock-lookup
  if (zone) zone.innerHTML = '<div style="font-size:13px;color:var(--text2)">'+TR("Recherche par numéro…")+'</div>';
  try {
    const r = await API.stockLookup(saisie);
    if (!r.found || !Array.isArray(r.lignes) || !r.lignes.length) {
      if (zone) zone.innerHTML = '<div style="font-size:13px;color:var(--warning)">'+TR("Document introuvable. Ajoutez les pièces manuellement.")+'</div>';
      return;
    }
    fusionnerLignesImportees(r.lignes, r.date);
    if (zone) zone.innerHTML = `<div style="font-size:13px;color:var(--success);padding:6px 0"><i class="ti ti-check"></i> ${r.lignes.length} ligne(s) importée(s)${r.numero ? ' du ' + esc(r.numero) : ''}.</div>`;
  } catch (e) {
    if (zone) zone.innerHTML = `<div style="font-size:13px;color:var(--danger)">Erreur : ${esc(e.message)}</div>`;
  }
}
window.importerDocVF = importerDocVF;

// Ajoute les lignes importées (format serveur : reference/designation/quantite/catalogue_id)
function fusionnerLignesImportees(lignes, dateDoc) {
  for (const l of lignes) {
    const existante = l.catalogue_id
      ? _csLignes.find(x => x.catalogue_id === l.catalogue_id)
      : _csLignes.find(x => x.designation === l.designation && !x.catalogue_id);
    if (existante) existante.quantite += (l.quantite || 0);
    else _csLignes.push({
      catalogue_id: l.catalogue_id || null,
      reference: l.reference || null,
      designation: l.designation,
      quantite: l.quantite || 0,
      rapproche: !!l.catalogue_id
    });
  }
  // Pré-remplir la date de commande depuis le document importé, si le champ est vide
  const champDate = document.getElementById('cs-date');
  if (champDate && !champDate.value && dateDoc) champDate.value = String(dateDoc).slice(0, 10);
  dessinerLignesSuede();
}

async function enregistrerCommandeSuede() {
  const numero_bc = document.getElementById('cs-bc')?.value.trim();
  if (!numero_bc) { toast(TR('Référence requise'), 'ti-alert-circle'); return; }
  try {
    await API.createCommandeSuede({
      numero_bc,
      date_commande: document.getElementById('cs-date')?.value || null,
      transporteur: document.getElementById('cs-transporteur')?.value || null,
      num_suivi: document.getElementById('cs-suivi')?.value || null,
      date_livraison: document.getElementById('cs-livraison')?.value || null,
      lignes: _csLignes.map(l => ({
        catalogue_id: l.catalogue_id || null,
        reference: l.reference || null,
        designation: l.designation,
        quantite: l.quantite || 1
      }))
    });
    closeModal();
    toast(TR('Commande Suède créée'), 'ti-check');
    chargerCommandesSuede();
  } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}

async function ouvrirCommandeSuede(id) {
  try {
    const cs = await API.commandeSuede(id);
    // Bon de commande créé dans l'appli → page d'édition dédiée
    if (cs.etape && typeof csOuvrir === 'function') return csOuvrir(id);
    window._csNumeroBc = cs.numero_bc;
    const lien = lienSuiviColis(cs.transporteur, cs.num_suivi);
    const peutIntegrer = cs.date_livraison && !cs.stock_integre;
    showModal(`
      <div class="modal-header"><h3><i class="ti ti-truck-delivery"></i>${esc(cs.numero_bc)}</h3>
        <button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
      <div class="modal-body">
        <div class="grid-2">
          <div class="form-group"><label class="form-label">${TR('Référence')}</label>
            <input class="form-input mono" value="${esc(cs.numero_bc)}" readonly style="background:rgba(0,0,0,.03)"></div>
          <div class="form-group"><label class="form-label">${TR("Date de commande")}</label>
            <input class="form-input" id="cs-e-date" type="date" value="${cs.date_commande||''}"></div>
          <div class="form-group"><label class="form-label">Transporteur</label>
            <select class="form-input" id="cs-e-transporteur">
              <option value="" ${!cs.transporteur?'selected':''}>—</option>
              <option value="UPS" ${cs.transporteur==='UPS'?'selected':''}>UPS</option>
              <option value="DSV" ${cs.transporteur==='DSV'?'selected':''}>DSV</option>
              <option value="DB Schenker" ${cs.transporteur==='DB Schenker'?'selected':''}>DB Schenker</option>
            </select></div>
          <div class="form-group"><label class="form-label">N° de suivi</label>
            <input class="form-input mono" id="cs-e-suivi" value="${esc(cs.num_suivi||'')}"></div>
        </div>
        <div class="form-group"><label class="form-label">${TR("Date de livraison")}</label>
          <input class="form-input" id="cs-e-livraison" type="date" value="${cs.date_livraison||''}">
          ${lien ? `<a href="${lien}" target="_blank" rel="noopener" style="font-size:13px;color:var(--accent);display:inline-block;margin-top:4px"><i class="ti ti-external-link"></i> Suivre le colis</a>` : ''}
        </div>
        <div class="section-title" style="margin-top:8px"><i class="ti ti-list"></i>Lignes (${cs.lignes.length})</div>
        <div class="table-wrap"><table class="t"><thead><tr><th>${TR('Désignation')}</th><th>${TR('Réf.')}</th><th>${TR('Cmdé')}</th>${cs.stock_integre?'<th>'+TR("Reçu")+'</th><th>Reliquat</th>':''}</tr></thead>
          <tbody>${cs.lignes.map(l => `<tr>
            <td>${esc(l.designation)}${l.catalogue_id?'':' <span class="badge hg" title="'+TR("Non rattaché au catalogue")+'">?</span>'}${!l.catalogue_id&&!cs.stock_integre?` <span onclick="csRelierLigneCommande(${cs.id},${l.id})" style="color:var(--accent);cursor:pointer;font-size:12px;white-space:nowrap"><i class="ti ti-link"></i> ${TR('relier au stock')}</span>`:''}</td>
            <td class="mono">${esc(l.reference||'—')}</td>
            <td>${l.quantite_commandee}</td>
            ${cs.stock_integre?`<td>${l.quantite_recue==null?'—':l.quantite_recue}</td><td>${l.reliquat>0?`<span class="badge hg">${l.reliquat}</span>`:'0'}</td>`:''}
          </tr>`).join('')}</tbody></table></div>
        ${cs.stock_integre ? `<div style="font-size:13px;color:var(--success);margin-top:8px"><i class="ti ti-check"></i> Stock intégré${cs.integre_le?' le '+fd(String(cs.integre_le).slice(0,10)):''}</div>` : ''}
      </div>
      <div class="modal-footer" style="justify-content:space-between">
        <div>${cs.stock_integre ? ((typeof isAdmin === 'function' && isAdmin()) ? `<button class="btn sm" style="color:var(--danger)" onclick="csAnnulerIntegration(${cs.id})" title="${TR('Retire du stock les quantités reçues et remet la commande en attente de livraison')}"><i class="ti ti-arrow-back-up"></i>${TR('Annuler la réception')}</button>` : '') : `<button class="btn sm danger" onclick="supprimerCommandeSuede(${cs.id})"><i class="ti ti-trash"></i>${TR('Supprimer')}</button>`}</div>
        <div style="display:flex;gap:6px">
          ${cs.stock_integre ? '' : `<button class="btn" onclick="sauverCommandeSuede(${cs.id})"><i class="ti ti-device-floppy"></i>${TR('Enregistrer')}</button>`}
          ${peutIntegrer ? `<button class="btn primary" onclick="modalIntegrerStock(${cs.id})"><i class="ti ti-package-import"></i>${TR('Intégrer dans le stock')}</button>` : ''}
        </div>
      </div>`);
  } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}

// Relier une ligne « ? » (non rattachée au catalogue) à une pièce, avant la réception
async function csRelierLigneCommande(csId, ligneId) {
  try {
    const cs = await API.commandeSuede(csId);
    const l = (cs.lignes || []).find(x => x.id === ligneId); if (!l) return;
    if (!_csCatalogue) { try { _csCatalogue = await API.catalogue(); } catch (_) { _csCatalogue = []; } }
    const choix = prompt(TR('Référence de la pièce du catalogue à relier :') + '\n« ' + (l.designation || '') + ' »', l.reference || '');
    if (!choix) return;
    const art = _csTrouverRef(choix);
    if (!art) { toast(TR('Référence introuvable dans le catalogue'), 'ti-alert-circle', 'var(--danger)'); return; }
    await API.put(`/commandes-suede/${csId}/lignes`, [{ id: l.id, catalogue_id: art.id, reference: art.ref, designation: l.designation || art.designation, quantite_commandee: l.quantite_commandee }]);
    toast(TR('Ligne reliée au stock') + ' : ' + art.ref + ' — ' + art.designation, 'ti-link', 'var(--success)');
    ouvrirCommandeSuede(csId);
  } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}
window.csRelierLigneCommande = csRelierLigneCommande;

// Annuler une réception intégrée par erreur (administrateur)
async function csAnnulerIntegration(id) {
  let cs; try { cs = await API.commandeSuede(id); } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); return; }
  const lignes = (cs.lignes || []).filter(l => l.catalogue_id && (parseInt(l.quantite_recue) || 0) > 0);
  const empl = cs.emplacement_reception || '';
  showModal(`<div class="modal-header"><h3><i class="ti ti-arrow-back-up"></i>${TR('Annuler la réception')} ${esc(cs.numero_bc)}</h3><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="margin-top:0">${TR('Les quantités reçues ci-dessous seront retirées du stock, et la commande repassera « en attente de livraison » (date de livraison effacée). Les lignes et leurs références sont conservées pour la vraie réception.')}</p>
      <div class="table-wrap" style="max-height:300px;overflow:auto"><table class="t"><thead><tr><th>${TR('Réf.')}</th><th>${TR('Désignation')}</th><th>${TR('À retirer')}</th><th>${TR('Stock actuel')}</th></tr></thead>
        <tbody>${lignes.map(l => `<tr><td class="mono">${esc(l.reference || '')}</td><td>${esc(l.designation || '')}</td><td><b>−${l.quantite_recue}</b></td><td>${l.catalogue_stock_actuel == null ? '—' : l.catalogue_stock_actuel}</td></tr>`).join('')}</tbody></table></div>
      <div class="form-group" style="margin-top:12px;max-width:340px"><label class="form-label">${TR('Emplacement où la réception avait été faite')}</label>
        <select class="form-input" id="cs-ann-empl"><option value="lagord" ${empl !== 'paris' ? 'selected' : ''}>Lagord</option><option value="paris" ${empl === 'paris' ? 'selected' : ''}>Paris</option></select>
        ${empl ? '' : `<div style="font-size:12px;color:var(--text3);margin-top:3px">${TR('Emplacement non enregistré pour cette réception : vérifiez le choix.')}</div>`}</div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="ouvrirCommandeSuede(${id})">${TR('Retour')}</button>
      <button class="btn danger" onclick="csConfirmerAnnulationIntegration(${id})"><i class="ti ti-arrow-back-up"></i>${TR('Retirer du stock')} (${lignes.length})</button></div>`);
}
window.csAnnulerIntegration = csAnnulerIntegration;
async function csConfirmerAnnulationIntegration(id) {
  try {
    const r = await API.annulerIntegrationSuede(id, (document.getElementById('cs-ann-empl') || {}).value || 'lagord');
    closeModal();
    toast(TR('Réception annulée') + ' : ' + r.pieces + ' ' + TR('pièce(s) retirée(s) du stock'), 'ti-check', 'var(--success)');
    if (window._CSPO && window._CSPO.vue === 'edition') { window._CSPO.cs = null; render(); } else chargerCommandesSuede();
  } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}
window.csConfirmerAnnulationIntegration = csConfirmerAnnulationIntegration;

async function sauverCommandeSuede(id) {
  try {
    await API.updateCommandeSuede(id, {
      numero_bc: window._csNumeroBc,
      date_commande: document.getElementById('cs-e-date')?.value || null,
      transporteur: document.getElementById('cs-e-transporteur')?.value || null,
      num_suivi: document.getElementById('cs-e-suivi')?.value || null,
      date_livraison: document.getElementById('cs-e-livraison')?.value || null
    });
    closeModal();
    toast(TR('Enregistré'), 'ti-check');
    chargerCommandesSuede();
  } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}

// Réception : corriger réf, désignation, quantité reçue, relier au catalogue
async function modalIntegrerStock(id) {
  try {
    const cs = await API.commandeSuede(id);
    if (!_csCatalogue) { try { _csCatalogue = await API.catalogue(); } catch (_) { _csCatalogue = []; } }
    window._csIntLignes = cs.lignes.map(l => ({
      id: l.id, reference: l.reference, designation: l.designation,
      catalogue_id: l.catalogue_id, quantite_commandee: l.quantite_commandee
    }));
    showModal(`
      <div class="modal-header"><h3><i class="ti ti-package-import"></i>Réception ${esc(cs.numero_bc)}</h3>
        <button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
      <div class="modal-body">
        <div style="font-size:13px;color:var(--text2);margin-bottom:10px">${TR('Vérifiez la livraison. Ajustez la quantité reçue (un reliquat est calculé si elle est inférieure à la commande) et, au besoin, corrigez la référence ou reliez une ligne au catalogue pour que le stock soit mis à jour.')}</div>
        <div id="cs-int-liste"></div>
        <div class="form-group" style="margin-top:12px;max-width:340px"><label class="form-label">${TR('Emplacement de réception')}</label>
          <select class="form-input" id="cs-int-empl"><option value="lagord">Lagord</option><option value="paris">Paris</option></select></div>
      </div>
      <div class="modal-footer">
        <button class="btn" onclick="ouvrirCommandeSuede(${id})">${t('btn_annuler')||'Annuler'}</button>
        <button class="btn primary" onclick="confirmerIntegrationStock(${id})"><i class="ti ti-check"></i>${TR('Valider et mettre à jour le stock')}</button>
      </div>`);
    dessinerLignesIntegration();
  } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}

function dessinerLignesIntegration() {
  const zone = document.getElementById('cs-int-liste');
  if (!zone) return;
  const lignes = window._csIntLignes || [];
  zone.innerHTML = `<div class="table-wrap"><table class="t">
    <thead><tr><th>${TR('Réf.')}</th><th>${TR('Désignation')}</th><th style="width:70px">${TR('Cmdé')}</th><th style="width:80px">${TR('Reçu')}</th><th style="width:70px">Reliquat</th></tr></thead>
    <tbody>${lignes.map((l, i) => {
      const recu = (l._recu !== undefined) ? l._recu : l.quantite_commandee;
      const reliquat = Math.max(0, l.quantite_commandee - recu);
      const rattache = !!l.catalogue_id;
      return `<tr>
        <td>
          <input class="form-input mono" value="${esc(l.reference || '')}" onchange="majIntLigne(${i},'reference',this.value)" style="width:90px;padding:3px 6px;font-size:13px" placeholder="${TR("réf.")}">
          ${rattache
            ? '<div style="font-size:11px;color:var(--success)"><i class="ti ti-link"></i> catalogue</div>'
            : `<div style="font-size:11px"><span onclick="relierLigneCatalogue(${i})" style="color:var(--accent);cursor:pointer"><i class="ti ti-link"></i> relier au stock</span></div>`}
        </td>
        <td><input class="form-input" value="${esc(l.designation || '')}" onchange="majIntLigne(${i},'designation',this.value)" style="min-width:160px;padding:3px 6px;font-size:13px"></td>
        <td>${l.quantite_commandee}</td>
        <td><input class="form-input" type="number" min="0" value="${recu}" oninput="majIntLigne(${i},'_recu',this.value)" style="width:70px;padding:3px 6px"></td>
        <td id="cs-int-reliquat-${i}">${reliquat > 0 ? `<span class="badge hg">${reliquat}</span>` : '<span style="color:var(--text3)">0</span>'}</td>
      </tr>`;
    }).join('')}</tbody></table></div>
    <div style="font-size:12px;color:var(--text3);margin-top:6px">${TR("Une ligne « relier au stock » non reliée n'incrémente aucun stock, mais la réception est enregistrée.")}</div>`;
}

function majIntLigne(index, champ, valeur) {
  const l = (window._csIntLignes || [])[index];
  if (!l) return;
  if (champ === '_recu') {
    l._recu = Math.max(0, parseInt(valeur) || 0);
    // Recalculer uniquement la cellule reliquat de cette ligne (sans redessiner tout le tableau,
    // ce qui ferait perdre le focus du champ en cours de saisie)
    const cell = document.getElementById('cs-int-reliquat-' + index);
    if (cell) {
      const reliquat = Math.max(0, l.quantite_commandee - l._recu);
      cell.innerHTML = reliquat > 0 ? `<span class="badge hg">${reliquat}</span>` : '<span style="color:var(--text3)">0</span>';
    }
  } else if (champ === 'reference') {
    l.reference = valeur;
    // Référence saisie présente au catalogue → ligne reliée au stock automatiquement
    const art = _csTrouverRef(valeur);
    if (art) { l.catalogue_id = art.id; l.reference = art.ref; if (!l.designation) l.designation = art.designation; toast(TR('Ligne reliée au stock') + ' : ' + art.ref, 'ti-link', 'var(--success)'); }
    else if (l.catalogue_id) { l.catalogue_id = null; }
    dessinerLignesIntegration();
  } else {
    l[champ] = valeur;
  }
}
window.majIntLigne = majIntLigne;

// Recherche tolérante d'une pièce par référence (espaces, casse, « 7 » initial manquant des EAN 350006…)
function _csTrouverRef(saisie) {
  const n = x => String(x || '').replace(/\s+/g, '').toLowerCase();
  let q = n(saisie); if (!q) return null;
  if (/^350006\d{7}$/.test(q)) q = '7' + q;
  const cat = _csCatalogue || [];
  return cat.find(c => n(c.ref) === q) || cat.find(c => n(c.ref_fournisseur).includes(q) && q.length >= 8) || null;
}
function relierLigneCatalogue(index) {
  const l = (window._csIntLignes || [])[index];
  if (!l) return;
  const choix = prompt(TR('Référence de la pièce du catalogue à relier :'), l.reference || '');
  if (!choix) return;
  const art = _csTrouverRef(choix);
  if (!art) { toast(TR('Référence introuvable dans le catalogue'), 'ti-alert-circle', 'var(--danger)'); return; }
  l.catalogue_id = art.id;
  l.reference = art.ref;
  if (!l.designation) l.designation = art.designation;
  dessinerLignesIntegration();
}
window.relierLigneCatalogue = relierLigneCatalogue;

async function confirmerIntegrationStock(id) {
  const lignes = (window._csIntLignes || []).map(l => ({
    id: l.id,
    reference: l.reference || null,
    designation: l.designation || null,
    catalogue_id: l.catalogue_id || null,
    quantite_recue: (l._recu !== undefined) ? l._recu : l.quantite_commandee
  }));
  try {
    await API.integrerStockSuede(id, lignes, (document.getElementById('cs-int-empl')||{}).value || 'lagord');
    closeModal();
    toast(TR('Stock mis à jour'), 'ti-check', 'var(--success)');
    if (window._CSPO && window._CSPO.vue === 'edition') { window._CSPO.cs = null; render(); } else chargerCommandesSuede();
  } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}

async function supprimerCommandeSuede(id) {
  if (!confirm(TR('Supprimer cette commande Suède ?'))) return;
  try {
    await API.deleteCommandeSuede(id);
    closeModal();
    toast(TR('Supprimé'), 'ti-check');
    chargerCommandesSuede();
  } catch (e) { toast(e.message, 'ti-alert-circle', 'var(--danger)'); }
}

window.renderCommandeSuede = renderCommandeSuede;
window.modalNouvelleCommandeSuede = modalNouvelleCommandeSuede;
window.enregistrerCommandeSuede = enregistrerCommandeSuede;
window.ouvrirCommandeSuede = ouvrirCommandeSuede;
window.sauverCommandeSuede = sauverCommandeSuede;
window.modalIntegrerStock = modalIntegrerStock;
window.confirmerIntegrationStock = confirmerIntegrationStock;
window.supprimerCommandeSuede = supprimerCommandeSuede;

})();

// ═══════════════════════════════════════════════════════════════════
// RATTACHEMENT EN MASSE DES POINTS DE CARTE AUX FICHES CLIENTS
// ═══════════════════════════════════════════════════════════════════
var _ratDonnees = null;
var _ratChoix = {};      // id du point -> id du client retenu (ou null)
var _ratChoixNom = {};   // id du point -> nom du client choisi manuellement (affichage)

function ouvrirRattachements() {
  var div = document.createElement('div');
  div.id = 'modal-rattachements';
  div.innerHTML =
    '<div style="position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9998;display:flex;align-items:center;justify-content:center" onclick="if(event.target===this)fermerRattachements()">' +
      '<div style="background:#fff;border-radius:12px;width:820px;max-width:94vw;height:86vh;display:flex;flex-direction:column" onclick="event.stopPropagation()">' +
        '<div style="padding:18px 22px 12px;border-bottom:0.5px solid var(--border)">' +
          '<h3 style="margin:0 0 4px;font-size:17px">'+TR("Rattacher les points aux fiches clients")+'</h3>' +
          '<div style="font-size:13px;color:var(--text2)">'+TR("Un point relié à une fiche affiche les ventes de ce client, quelle que soit l\\u2019orthographe employée dans les commandes.")+'</div>' +
          '<div id="rat-stats" style="font-size:13px;color:var(--text3);margin-top:8px">'+TR("Chargement…")+'</div>' +
        '</div>' +
        '<div id="rat-liste" style="flex:1;overflow:auto;padding:14px 22px"></div>' +
        '<div style="padding:14px 22px;border-top:0.5px solid var(--border);display:flex;gap:8px;justify-content:flex-end;align-items:center">' +
          '<span id="rat-compteur" style="font-size:13px;color:var(--text3);margin-right:auto"></span>' +
          '<button class="btn" onclick="fermerRattachements()">'+TR("Fermer")+'</button>' +
          '<button class="btn primary" onclick="enregistrerRattachements(this)"><i class="ti ti-check"></i>'+TR("Enregistrer")+'</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  document.body.appendChild(div);
  _ratChoix = {};
  _ratChoixNom = {};
  // Liste des clients pour la recherche manuelle (« Autre fiche… »)
  fetch('/api/carte/clients-liste').then(function(r){ return r.json(); }).then(function(c){ window._RAT_CLIENTS = Array.isArray(c) ? c : []; }).catch(function(){});
  chargerRattachements();
}
window.ouvrirRattachements = ouvrirRattachements;

// Recherche manuelle d'une fiche client pour un point (écran Rattacher)
function ratSearch(pid, q) {
  var drop = document.getElementById('rat-drop-' + pid); if (!drop) return;
  var src = window._RAT_CLIENTS || [];
  var query = (q || '').toLowerCase().trim();
  if (!query) { drop.style.display = 'none'; return; }
  var res = src.filter(function(c){ return (c.nom && c.nom.toLowerCase().indexOf(query) >= 0) || (c.ville && c.ville.toLowerCase().indexOf(query) >= 0); }).slice(0, 20);
  if (!res.length) { drop.style.display = 'none'; return; }
  drop.innerHTML = res.map(function(c){
    return '<div class="piece-option" onmousedown="event.preventDefault();ratSelect(' + pid + ',' + c.id + ',\'' + String(c.nom||'').replace(/'/g,'&#39;') + '\')">' +
      '<div style="font-size:13px;font-weight:600">' + _esc(c.nom) + '</div>' +
      (c.ville ? '<div style="font-size:12px;color:var(--text3)">' + _esc(c.ville) + '</div>' : '') + '</div>';
  }).join('');
  drop.style.display = 'block';
}
window.ratSearch = ratSearch;
function ratSelect(pid, clientId, nom) {
  _ratChoix[pid] = clientId;
  _ratChoixNom[pid] = nom;
  var drop = document.getElementById('rat-drop-' + pid); if (drop) drop.style.display = 'none';
  var inp = document.getElementById('rat-search-' + pid); if (inp) inp.value = '';
  var disp = document.getElementById('rat-choix-' + pid); if (disp) disp.innerHTML = '<i class="ti ti-check"></i> '+TR("Rattaché à :")+' <strong>' + _esc(nom) + '</strong>';
  // Décocher les radios de suggestion de ce point (le choix manuel prime)
  var radios = document.querySelectorAll('input[name="rat-' + pid + '"]');
  radios.forEach(function(r){ r.checked = false; });
  majCompteurRat();
}
window.ratSelect = ratSelect;

function fermerRattachements() {
  var m = document.getElementById('modal-rattachements');
  if (m) m.remove();
}
window.fermerRattachements = fermerRattachements;

function chargerRattachements() {
  fetch('/api/carte/rattachements')
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (!d.ok) throw new Error(d.error || 'chargement impossible');
      _ratDonnees = d;
      var stats = document.getElementById('rat-stats');
      if (stats) stats.innerHTML =
        '<strong>' + d.total + '</strong> points — ' +
        '<span style="color:#16a34a">' + d.lies + ' déjà reliés</span> · ' +
        '<span style="color:#2e7cf6">' + d.avec_suggestion + ' avec une correspondance probable</span> · ' +
        '<span style="color:var(--text3)">' + d.sans_suggestion + ' sans correspondance</span>';
      dessinerRattachements();
    })
    .catch(function(e){
      var l = document.getElementById('rat-liste');
      if (l) l.innerHTML = '<div style="color:var(--danger);padding:20px">Erreur : ' + _esc(e.message) + '</div>';
    });
}

function dessinerRattachements() {
  var l = document.getElementById('rat-liste');
  if (!l || !_ratDonnees) return;

  var aTraiter = _ratDonnees.points.filter(function(p){ return p.etat === 'suggestion'; });
  var sansRien = _ratDonnees.points.filter(function(p){ return p.etat === 'aucune'; });

  if (!aTraiter.length && !sansRien.length) {
    l.innerHTML = '<div style="padding:30px;text-align:center;color:#16a34a"><i class="ti ti-check" style="font-size:27px"></i><br>'+TR("Tous les points sont reliés à une fiche client.")+'</div>';
    majCompteurRat();
    return;
  }

  var html = '';
  if (aTraiter.length) {
    html += '<div style="font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--text3);font-weight:700;margin-bottom:8px">'+TR("Correspondances proposées")+'</div>';
    html += aTraiter.map(function(p){
      var cfg = RESEAUX_CONFIG[p.reseau] || { color: '#888', label: p.reseau };
      var choix = _ratChoix[p.id];
      var options = p.suggestions.map(function(s){
        var actif = (choix === s.id);
        return '<label style="display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:6px;cursor:pointer;' +
               (actif ? 'background:rgba(46,124,246,.1)' : '') + '">' +
          '<input type="radio" name="rat-' + p.id + '" ' + (actif ? 'checked' : '') +
            ' onchange="choisirRattachement(' + p.id + ',' + s.id + ')">' +
          '<span style="flex:1;font-size:14px">' + _esc(s.nom) +
            (s.ville ? ' <span style="color:var(--text3)">— ' + _esc(s.ville) + '</span>' : '') + '</span>' +
          (s.commandes ? '<span style="font-size:12px;background:rgba(46,124,246,.1);color:#2e7cf6;padding:1px 6px;border-radius:99px">' + s.commandes + ' cmd</span>' : '') +
          (s.deja_lie ? '<span style="font-size:12px;color:#d97706" title="'+TR("Déjà relié à un autre point")+'">'+TR("déjà relié")+'</span>' : '') +
          '<span style="font-size:12px;color:var(--text3);width:34px;text-align:right">' + s.score + '%</span>' +
        '</label>';
      }).join('');

      return '<div style="border:0.5px solid var(--border);border-radius:9px;padding:10px 12px;margin-bottom:8px">' +
        '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">' +
          '<span style="width:11px;height:11px;border-radius:50%;background:' + cfg.color + ';flex-shrink:0"></span>' +
          '<strong style="font-size:14px">' + _esc(p.nom) + '</strong>' +
          '<span style="font-size:12px;color:var(--text3)">' + _esc([p.cp, p.ville].filter(Boolean).join(' ')) + '</span>' +
        '</div>' + options +
        '<label style="display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:6px;cursor:pointer">' +
          '<input type="radio" name="rat-' + p.id + '" ' + (choix === null ? 'checked' : '') +
            ' onchange="choisirRattachement(' + p.id + ',null)">' +
          '<span style="font-size:13px;color:var(--text3)">'+TR("Aucune de ces fiches")+'</span>' +
        '</label>' +
        '<div style="position:relative;margin-top:4px;padding-top:6px;border-top:0.5px dashed var(--border)">' +
          '<input id="rat-search-' + p.id + '" placeholder="🔎 Chercher une autre fiche…" autocomplete="off" oninput="ratSearch(' + p.id + ',this.value)" onblur="setTimeout(function(){var d=document.getElementById(\'rat-drop-' + p.id + '\');if(d)d.style.display=\'none\'},150)" style="width:100%;border:0.5px solid var(--border);border-radius:6px;padding:5px 8px;font-size:13px;background:var(--surface)">' +
          '<div id="rat-drop-' + p.id + '" class="piece-dropdown" style="display:none"></div>' +
          '<div id="rat-choix-' + p.id + '" style="font-size:12px;color:#16a34a;margin-top:3px">' + (_ratChoixNom[p.id] ? '<i class="ti ti-check"></i> '+TR("Rattaché à :")+' <strong>' + _esc(_ratChoixNom[p.id]) + '</strong>' : '') + '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  if (sansRien.length) {
    html += '<div style="font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--text3);font-weight:700;margin:18px 0 8px">' +
            'Sans correspondance (' + sansRien.length + ')</div>' +
            '<div style="font-size:13px;color:var(--text3);margin-bottom:8px">'+TR("Ces points n\\u2019ont pas d\\u2019équivalent parmi les fiches clients. Leurs ventes restent rapprochées par le nom.")+'</div>' +
            sansRien.map(function(p){
              var cfg = RESEAUX_CONFIG[p.reseau] || { color: '#888' };
              return '<div style="border:0.5px solid var(--border);border-radius:9px;padding:10px 12px;margin-bottom:8px">' +
                '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">' +
                  '<span style="width:11px;height:11px;border-radius:50%;background:' + cfg.color + ';flex-shrink:0"></span>' +
                  '<strong style="font-size:14px">' + _esc(p.nom) + '</strong>' +
                  '<span style="font-size:12px;color:var(--text3)">' + _esc([p.cp, p.ville].filter(Boolean).join(' ')) + '</span>' +
                '</div>' +
                '<div style="position:relative">' +
                  '<input id="rat-search-' + p.id + '" placeholder="'+TR("🔎 Chercher une fiche à relier…")+'" autocomplete="off" oninput="ratSearch(' + p.id + ',this.value)" onblur="setTimeout(function(){var d=document.getElementById(\'rat-drop-' + p.id + '\');if(d)d.style.display=\'none\'},150)" style="width:100%;border:0.5px solid var(--border);border-radius:6px;padding:5px 8px;font-size:13px;background:var(--surface)">' +
                  '<div id="rat-drop-' + p.id + '" class="piece-dropdown" style="display:none"></div>' +
                  '<div id="rat-choix-' + p.id + '" style="font-size:12px;color:#16a34a;margin-top:3px">' + (_ratChoixNom[p.id] ? '<i class="ti ti-check"></i> '+TR("Rattaché à :")+' <strong>' + _esc(_ratChoixNom[p.id]) + '</strong>' : '') + '</div>' +
                '</div>' +
              '</div>';
            }).join('');
  }

  l.innerHTML = html;
  majCompteurRat();
}

function choisirRattachement(pointId, clientId) {
  _ratChoix[pointId] = clientId;
  majCompteurRat();
}
window.choisirRattachement = choisirRattachement;

function majCompteurRat() {
  var n = Object.keys(_ratChoix).filter(function(k){ return _ratChoix[k] != null; }).length;
  var el = document.getElementById('rat-compteur');
  if (el) el.textContent = n ? n + ' rattachement(s) à enregistrer' : 'Aucun rattachement sélectionné';
}

function enregistrerRattachements(btn) {
  var liens = Object.keys(_ratChoix)
    .filter(function(k){ return _ratChoix[k] != null; })
    .map(function(k){ return { point_id: parseInt(k), client_id: _ratChoix[k] }; });
  if (!liens.length) { toast(TR('Aucun rattachement sélectionné'), 'ti-info-circle'); return; }

  var libelle = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader-2"></i>Enregistrement…'; }
  fetch('/api/carte/rattachements', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ liens: liens })
  })
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (!d.ok) throw new Error(d.error || 'échec');
      toast(d.appliques + ' point(s) rattaché(s)', 'ti-check', 'var(--success)');
      _ratChoix = {};
      chargerRattachements();
      if (typeof chargerPoints === 'function') chargerPoints();
    })
    .catch(function(e){ toast(e.message, 'ti-alert-circle', 'var(--danger)'); })
    .finally(function(){ if (btn) { btn.disabled = false; btn.innerHTML = libelle; } });
}
window.enregistrerRattachements = enregistrerRattachements;


// ═══════════════════════════════════════════════════════════════════
// SAUVEGARDE DE LA BASE
// ═══════════════════════════════════════════════════════════════════
function chargerResumeSauvegarde() {
  var el = document.getElementById('sauvegarde-resume');
  if (!el) return;
  fetch('/api/sauvegarde/resume')
    .then(function(r){ return r.json(); })
    .then(function(d){
      var el = document.getElementById('sauvegarde-resume');
      if (!el || !d.ok) return;
      var principales = ['commandes','clients','interventions','fauteuils','distributeurs_carte','catalogue'];
      var detail = principales
        .filter(function(t){ return d.tables[t] != null; })
        .map(function(t){ return '<strong>' + d.tables[t] + '</strong> ' + t.replace('distributeurs_carte','points de carte'); })
        .join(' · ');
      var derniere = d.derniere_sauvegarde
        ? 'Dernier envoi automatique : ' + _fd(d.derniere_sauvegarde)
        : 'Aucun envoi automatique enregistré pour le moment.';
      el.innerHTML = detail + '<br><span style="color:var(--text3)">' +
        d.total_lignes + ' lignes au total — ' + derniere + '</span>';
    })
    .catch(function(){
      var el = document.getElementById('sauvegarde-resume');
      if (el) el.textContent = '';
    });
}
window.chargerResumeSauvegarde = chargerResumeSauvegarde;

function envoyerSauvegardeMaintenant(btn) {
  if (!confirm(TR('Envoyer la sauvegarde complète à info@eloflex.fr maintenant ?'))) return;
  var libelle = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader-2"></i>Envoi en cours…'; }
  fetch('/api/sauvegarde/envoyer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (d.ok) {
        toast(TR('Sauvegarde envoyée (') + d.poids_mo + ' Mo)' + (d.joint ? '' : ' — trop volumineuse pour être jointe'),
              'ti-check', 'var(--success)');
      } else {
        toast(d.erreur || d.ignore || 'Envoi impossible', 'ti-alert-circle', 'var(--danger)');
      }
      chargerResumeSauvegarde();
    })
    .catch(function(e){ toast(e.message, 'ti-alert-circle', 'var(--danger)'); })
    .finally(function(){ if (btn) { btn.disabled = false; btn.innerHTML = libelle; } });
}
window.envoyerSauvegardeMaintenant = envoyerSauvegardeMaintenant;

// Restaure la base depuis un fichier de sauvegarde (.json ou .json.gz)
async function restaurerSauvegarde(btn){
  const input = document.getElementById('restore-file');
  const zone = document.getElementById('restore-result');
  const f = input && input.files && input.files[0];
  if (!f) { toast(TR('Choisissez d\'abord un fichier de sauvegarde'), 'ti-alert-circle'); return; }
  if (!confirm(TR('Restaurer cette sauvegarde ?\n\nToutes les données actuelles seront REMPLACÉES par celles du fichier. Cette action n\'est pas annulable.'))) return;

  const libelle = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = 'Restauration…'; }
  if (zone) zone.innerHTML = '<span style="color:var(--text2)">Lecture du fichier…</span>';
  try {
    let texte;
    const estGz = /\.gz$/i.test(f.name);
    if (estGz) {
      // Décompression gzip côté navigateur via DecompressionStream
      const ds = new DecompressionStream('gzip');
      const flux = f.stream().pipeThrough(ds);
      texte = await new Response(flux).text();
    } else {
      texte = await f.text();
    }
    const data = JSON.parse(texte);
    if (!data || !data.donnees) { throw new Error('Fichier invalide : structure "donnees" absente'); }
    if (zone) zone.innerHTML = '<span style="color:var(--text2)">Restauration en cours (cela peut prendre un moment)…</span>';
    const r = await API.restaurerSauvegarde(data);
    const lignes = Object.entries(r.rapport || {}).filter(([,n])=>n>0).sort((a,b)=>b[1]-a[1]);
    const total = lignes.reduce((s,[,n])=>s+n,0);
    if (zone) zone.innerHTML = '<span style="color:#16a34a">✓ Restauration réussie — '+total+' ligne(s) importée(s) sur '+lignes.length+' table(s).</span>';
    toast(TR('Sauvegarde restaurée'), 'ti-check', 'var(--success)');
    setTimeout(function(){ chargerResumeSauvegarde(); }, 500);
  } catch(e) {
    if (zone) zone.innerHTML = '<span style="color:var(--danger)">Erreur : '+esc(e.message)+'</span>';
    toast(TR('Échec de la restauration'), 'ti-alert-circle', 'var(--danger)');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = libelle; }
  }
}
window.restaurerSauvegarde = restaurerSauvegarde;


// Lien de suivi transporteur pour les interventions (envoi et retour).
// Renvoie toujours une URL exploitable : 17track sert de repli universel.
function lienhSuiviInter(transporteur, numero) {
  if (!numero) return '#';
  var n = encodeURIComponent(String(numero).trim());
  var t = String(transporteur || '').toLowerCase();
  if (t.indexOf('chronopost') >= 0) return 'https://www.chronopost.fr/tracking-no-cms/suivi-page?listeNumerosLT=' + n + '&langue=fr';
  if (t.indexOf('colissimo') >= 0 || t.indexOf('poste') >= 0) return 'https://www.laposte.fr/outils/suivre-vos-envois?code=' + n;
  if (t.indexOf('dpd') >= 0) return 'https://www.dpd.fr/trace/' + n;
  if (t.indexOf('ups') >= 0) return 'https://www.ups.com/track?loc=fr_FR&tracknum=' + n;
  if (t.indexOf('dhl') >= 0) return 'https://www.dhl.com/fr-fr/home/tracking/tracking-express.html?tracking-id=' + n;
  if (t.indexOf('schenker') >= 0) return 'https://www.dbschenker.com/app/tracking-public/?refNumber=' + n + '&language_region=fr-FR_FR';
  if (t.indexOf('dsv') >= 0) return 'https://www.dsv.com/mydsv/tracking-public/?refNumber=' + n + '&language_region=fr-FR_FR';
  if (t.indexOf('gls') >= 0) return 'https://gls-group.eu/FR/fr/suivi-colis?match=' + n;
  if (t.indexOf('tnt') >= 0) return 'https://www.tnt.com/express/fr_fr/site/outils-expedition/suivi.html?searchType=CON&cons=' + n;
  return 'https://t.17track.net/fr#nums=' + n;
}
window.lienhSuiviInter = lienhSuiviInter;


// ═══════════════════════════════════════════════════════════════════
// VUE DISCUSSIONS — fil des notes internes, toutes commandes
// ═══════════════════════════════════════════════════════════════════
var _DISC_TAB = 'fil';
var _DISC_ARCH = false;
var _DISC_EDIT = null;
var DISC_EMOJIS = ['👍','✅','❤️','👀','🎉'];

function renderDiscussions(ttl, c, a) {
  ttl.textContent = t('nav_discussions') || 'Discussions';
  a.innerHTML = '<button onclick="renderDiscussionsRecharger()" style="background:var(--surface);border:0.5px solid var(--border);border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer"><i class="ti ti-refresh"></i> Actualiser</button>';
  var tab = function(k,lbl){ return '<button id="disc-tab-'+k+'" onclick="switchDiscTab(\''+k+'\')" style="flex:0 0 auto;padding:8px 14px;border:none;background:none;cursor:pointer;font-size:14px;font-weight:600;border-bottom:2px solid transparent;color:var(--text2)">'+lbl+'</button>'; };
  c.innerHTML =
    '<div style="display:flex;gap:4px;border-bottom:0.5px solid var(--border-s);margin-bottom:14px">' +
      tab('fil','💬 Fil d\'équipe') + tab('notes','📦 Notes commandes') +
    '</div>' +
    '<div id="disc-fil"></div>' +
    '<div id="disc-notes" style="display:none"><div id="disc-body" style="color:var(--text2);font-size:14px;padding:10px 0">'+TR("Chargement…")+'</div></div>';
  switchDiscTab(_DISC_TAB);
}
window.renderDiscussions = renderDiscussions;

function switchDiscTab(k){
  _DISC_TAB = k;
  ['fil','notes'].forEach(function(x){
    var pane = document.getElementById('disc-'+x), btn = document.getElementById('disc-tab-'+x);
    if (pane) pane.style.display = (x===k)?'':'none';
    if (btn){ btn.style.borderBottom = (x===k)?'2px solid var(--accent)':'2px solid transparent'; btn.style.color = (x===k)?'var(--accent)':'var(--text2)'; }
  });
  if (k==='fil') chargerFil(); else chargerDiscussions();
}
window.switchDiscTab = switchDiscTab;

function renderDiscussionsRecharger() { if (_DISC_TAB==='fil') chargerFil(); else chargerDiscussions(); }
window.renderDiscussionsRecharger = renderDiscussionsRecharger;

function chargerFil(){
  var host = document.getElementById('disc-fil'); if(!host) return;
  host.innerHTML =
    '<div class="card" style="padding:12px 14px;margin-bottom:14px">' +
      '<textarea id="fil-nouveau" rows="2" placeholder="'+TR("Écrire un message à l'équipe…")+'" style="width:100%;border:0.5px solid var(--border-s);border-radius:8px;padding:8px 10px;font-size:14px;resize:vertical;font-family:inherit"></textarea>' +
      '<div style="display:flex;align-items:center;gap:12px;margin-top:8px">' +
        '<label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--text2);cursor:pointer;margin-left:auto"><input type="checkbox" id="fil-arch-toggle" ' + (_DISC_ARCH?'checked':'') + ' onchange="_DISC_ARCH=this.checked;chargerFil()"> '+TR("Afficher les archivés")+'</label>' +
        '<button class="btn primary" onclick="publierFil()"><i class="ti ti-send"></i> Publier</button>' +
      '</div>' +
    '</div>' +
    '<div id="fil-liste" style="color:var(--text2);font-size:14px">'+TR("Chargement…")+'</div>';
  fetch('/api/discussions/fil?archived=' + (_DISC_ARCH?'1':'0'))
    .then(function(r){ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); })
    .then(function(list){
      var el = document.getElementById('fil-liste'); if(!el) return;
      try { localStorage.setItem('sav_fil_seen', Date.now()); } catch(_) {}
      if (typeof refreshDiscussionsBadge === 'function') refreshDiscussionsBadge();
      if(!Array.isArray(list) || !list.length){ el.innerHTML = '<div class="empty"><i class="ti ti-messages"></i>'+(_DISC_ARCH?'Aucun message archivé.':'Aucun message pour le moment. Sois le premier à publier !')+'</div>'; return; }
      el.innerHTML = list.map(filCarte).join('');
    })
    .catch(function(e){ var el=document.getElementById('fil-liste'); if(el) el.innerHTML='<div style="color:var(--danger);padding:10px 0">Erreur : '+_esc(e.message)+'</div>'; });
}
window.chargerFil = chargerFil;

function filCarte(m){
  var edit = _DISC_EDIT === m.id;
  var reacts = DISC_EMOJIS.map(function(em){
    var found = (m.reactions||[]).find(function(r){ return r.emoji===em; });
    var cnt = found ? found.count : 0, mine = found ? found.mine : false, title = found ? found.users.join(', ') : '';
    return '<button onclick="reactFil('+m.id+',\''+em+'\')" title="'+_esc(title)+'" style="border:0.5px solid '+(mine?'var(--accent)':'var(--border-s)')+';background:'+(mine?'rgba(46,124,246,.10)':'var(--surface)')+';border-radius:99px;padding:2px 9px;font-size:14px;cursor:pointer;line-height:1.5">'+em+(cnt?' <span style="font-size:12px;color:var(--text2)">'+cnt+'</span>':'')+'</button>';
  }).join(' ');
  var actions = '';
  if (m.can_edit){
    actions += '<button onclick="pinFil('+m.id+','+(m.pinned?'false':'true')+')" title="'+(m.pinned?'Désépingler':'Épingler')+'" style="background:none;border:none;cursor:pointer;color:'+(m.pinned?'var(--accent)':'var(--text3)')+';padding:2px 4px"><i class="ti ti-pin'+(m.pinned?'-filled':'')+'"></i></button>';
    actions += '<button onclick="archiveFil('+m.id+','+(m.archived?'false':'true')+')" title="'+(m.archived?'Désarchiver':'Archiver')+'" style="background:none;border:none;cursor:pointer;color:var(--text3);padding:2px 4px"><i class="ti ti-archive"></i></button>';
    actions += '<button onclick="editFil('+m.id+')" title="'+TR("Éditer")+'" style="background:none;border:none;cursor:pointer;color:var(--text3);padding:2px 4px"><i class="ti ti-pencil"></i></button>';
    actions += '<button onclick="supprFil('+m.id+')" title="'+TR("Supprimer")+'" style="background:none;border:none;cursor:pointer;color:var(--danger);padding:2px 4px"><i class="ti ti-trash"></i></button>';
  }
  var corps = edit
    ? '<textarea id="fil-edit-'+m.id+'" rows="3" style="width:100%;border:0.5px solid var(--border-s);border-radius:8px;padding:8px 10px;font-size:14px;resize:vertical;font-family:inherit">'+_esc(m.contenu)+'</textarea>' +
      '<div style="display:flex;gap:6px;justify-content:flex-end;margin-top:6px"><button class="btn sm" onclick="_DISC_EDIT=null;chargerFil()">'+TR("Annuler")+'</button><button class="btn sm primary" onclick="sauverEditFil('+m.id+')">'+TR("Enregistrer")+'</button></div>'
    : '<div style="font-size:14.5px;white-space:pre-wrap;line-height:1.5">'+_esc(m.contenu)+'</div>';
  var initiale = (m.user_nom||'?').trim().charAt(0).toUpperCase();
  return '<div class="card" style="padding:12px 14px;margin-bottom:10px;'+(m.pinned?'border-left:3px solid var(--accent)':'')+'">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">' +
      '<span style="width:26px;height:26px;border-radius:50%;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;flex-shrink:0">'+_esc(initiale)+'</span>' +
      '<span style="font-weight:700;font-size:14px">'+_esc(m.user_nom||'Utilisateur')+'</span>' +
      (m.pinned?'<span class="badge ouvert" style="font-size:11px"><i class="ti ti-pin-filled" style="font-size:11px"></i> '+TR("Épinglé")+'</span>':'') +
      (m.archived?'<span class="badge hg" style="font-size:11px">'+TR("Archivé")+'</span>':'') +
      '<span style="font-size:12px;color:var(--text3)">'+_fd(m.created_at)+ (m.updated_at && m.updated_at!==m.created_at ? ' · modifié' : '') +'</span>' +
      '<span style="margin-left:auto;display:flex;gap:2px">'+actions+'</span>' +
    '</div>' +
    corps +
    (edit ? '' :
      '<div style="display:flex;gap:5px;margin-top:10px;flex-wrap:wrap">'+reacts+'</div>' +
      ((m.replies||[]).length ? '<div style="margin-top:8px">'+(m.replies||[]).map(filReply).join('')+'</div>' : '') +
      '<div style="display:flex;gap:6px;margin-top:8px;padding-left:34px">' +
        '<input id="reply-'+m.id+'" placeholder="'+TR("Répondre…")+'" onkeydown="if(event.key===\'Enter\'){event.preventDefault();repondreFil('+m.id+')}" style="flex:1;border:0.5px solid var(--border-s);border-radius:7px;padding:6px 9px;font-size:13px">' +
        '<button class="btn sm" onclick="repondreFil('+m.id+')"><i class="ti ti-corner-down-right"></i> '+TR("Répondre")+'</button>' +
      '</div>'
    ) +
  '</div>';
}

// Réponse (style réduit, indentée sous le message d'origine)
function filReply(r){
  var edit = _DISC_EDIT === r.id;
  var actions = (r.can_edit && !edit)
    ? '<button onclick="editFil('+r.id+')" title="'+TR("Éditer")+'" style="background:none;border:none;cursor:pointer;color:var(--text3);padding:1px 3px"><i class="ti ti-pencil" style="font-size:13px"></i></button>' +
      '<button onclick="supprFil('+r.id+')" title="'+TR("Supprimer")+'" style="background:none;border:none;cursor:pointer;color:var(--danger);padding:1px 3px"><i class="ti ti-trash" style="font-size:13px"></i></button>'
    : '';
  var corps = edit
    ? '<textarea id="fil-edit-'+r.id+'" rows="2" style="width:100%;border:0.5px solid var(--border-s);border-radius:7px;padding:6px 8px;font-size:13px;resize:vertical;font-family:inherit">'+_esc(r.contenu)+'</textarea><div style="display:flex;gap:6px;justify-content:flex-end;margin-top:4px"><button class="btn sm" onclick="_DISC_EDIT=null;chargerFil()">'+TR("Annuler")+'</button><button class="btn sm primary" onclick="sauverEditFil('+r.id+')">'+TR("Enregistrer")+'</button></div>'
    : '<div style="font-size:13px;white-space:pre-wrap;line-height:1.45;color:var(--text)">'+_esc(r.contenu)+'</div>';
  var ini = (r.user_nom||'?').trim().charAt(0).toUpperCase();
  return '<div style="display:flex;gap:7px;padding:6px 0 6px 10px;border-left:2px solid var(--border-s);margin-left:22px;margin-top:6px">' +
    '<span style="width:20px;height:20px;border-radius:50%;background:var(--text3);color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0">'+_esc(ini)+'</span>' +
    '<div style="flex:1">' +
      '<div style="display:flex;align-items:center;gap:6px"><span style="font-weight:600;font-size:13px">'+_esc(r.user_nom||'Utilisateur')+'</span><span style="font-size:11px;color:var(--text3)">'+_fd(r.created_at)+(r.updated_at && r.updated_at!==r.created_at?' · modifié':'')+'</span><span style="margin-left:auto;display:flex;gap:2px">'+actions+'</span></div>' +
      corps +
    '</div>' +
  '</div>';
}

function repondreFil(id){
  var inp = document.getElementById('reply-'+id); if(!inp) return;
  var contenu = inp.value.trim(); if(!contenu) return;
  fetch('/api/discussions/fil',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contenu:contenu, parent_id:id})})
    .then(function(r){return r.json();}).then(function(d){ if(d&&d.ok){ chargerFil(); } else toast((d&&d.error)||'Erreur','ti-alert-circle','var(--danger)'); })
    .catch(function(e){ toast(TR('Erreur : ')+e.message,'ti-alert-circle','var(--danger)'); });
}
window.filReply = filReply; window.repondreFil = repondreFil;

function publierFil(){
  var ta = document.getElementById('fil-nouveau'); if(!ta) return;
  var contenu = ta.value.trim(); if(!contenu){ toast(TR('Message vide'),'ti-alert-circle','var(--warning)'); return; }
  fetch('/api/discussions/fil',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contenu:contenu})})
    .then(function(r){return r.json();}).then(function(d){ if(d&&d.ok){ chargerFil(); } else toast((d&&d.error)||'Erreur','ti-alert-circle','var(--danger)'); })
    .catch(function(e){ toast(TR('Erreur : ')+e.message,'ti-alert-circle','var(--danger)'); });
}
window.publierFil = publierFil;

function reactFil(id, emoji){
  fetch('/api/discussions/fil/'+id+'/reaction',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({emoji:emoji})})
    .then(function(r){return r.json();}).then(function(){ chargerFil(); }).catch(function(){});
}
window.reactFil = reactFil;

function editFil(id){ _DISC_EDIT = id; chargerFil(); }
window.editFil = editFil;

function sauverEditFil(id){
  var ta = document.getElementById('fil-edit-'+id); if(!ta) return;
  var contenu = ta.value.trim(); if(!contenu){ toast(TR('Message vide'),'ti-alert-circle','var(--warning)'); return; }
  fetch('/api/discussions/fil/'+id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({contenu:contenu})})
    .then(function(r){return r.json();}).then(function(d){ if(d&&d.ok){ _DISC_EDIT=null; chargerFil(); } else toast((d&&d.error)||'Non autorisé','ti-alert-circle','var(--danger)'); })
    .catch(function(e){ toast(TR('Erreur : ')+e.message,'ti-alert-circle','var(--danger)'); });
}
window.sauverEditFil = sauverEditFil;

function supprFil(id){
  if(!confirm(TR('Supprimer ce message ?'))) return;
  fetch('/api/discussions/fil/'+id,{method:'DELETE'})
    .then(function(r){return r.json();}).then(function(d){ if(d&&d.ok){ chargerFil(); } else toast((d&&d.error)||'Non autorisé','ti-alert-circle','var(--danger)'); })
    .catch(function(e){ toast(TR('Erreur : ')+e.message,'ti-alert-circle','var(--danger)'); });
}
window.supprFil = supprFil;

function archiveFil(id, val){
  fetch('/api/discussions/fil/'+id+'/archive',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({archived:val})})
    .then(function(r){return r.json();}).then(function(d){ if(d&&d.ok) chargerFil(); else toast((d&&d.error)||'Non autorisé','ti-alert-circle','var(--danger)'); })
    .catch(function(){});
}
window.archiveFil = archiveFil;

function pinFil(id, val){
  fetch('/api/discussions/fil/'+id+'/pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pinned:val})})
    .then(function(r){return r.json();}).then(function(d){ if(d&&d.ok) chargerFil(); else toast((d&&d.error)||'Non autorisé','ti-alert-circle','var(--danger)'); })
    .catch(function(){});
}
window.pinFil = pinFil;

function chargerDiscussions() {
  var el = document.getElementById('disc-body');
  if (!el) return;
  fetch('/api/notes/recent?limit=80')
    .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function(notes){
      var el = document.getElementById('disc-body');
      if (!el) return;
      if (!Array.isArray(notes) || !notes.length) {
        el.innerHTML = '<div class="empty"><i class="ti ti-messages"></i>'+TR("Aucune note pour le moment.")+'<br><span style="font-size:13px;color:var(--text3)">'+TR("Les notes ajoutées depuis l'onglet Notes d'une commande apparaîtront ici.")+'</span></div>';
        return;
      }
      // Regroupement par commande, en conservant l'ordre d'arrivée
      var groupes = [], index = {};
      notes.forEach(function(n){
        var cle = n.commande_id;
        if (index[cle] === undefined) { index[cle] = groupes.length; groupes.push({ cmd: n, notes: [] }); }
        groupes[index[cle]].notes.push(n);
      });

      el.innerHTML = groupes.map(function(g){
        var cmd = g.cmd;
        var titre = cmd.bdc ? 'BDC ' + _esc(cmd.bdc) : 'Commande #' + cmd.commande_id;
        return '<div class="card" style="margin-bottom:10px;padding:12px 14px">' +
          '<div onclick="_ouvrirCmd(' + cmd.commande_id + ')" style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:8px">' +
            '<i class="ti ti-package" style="font-size:15px;color:var(--accent)"></i>' +
            '<span style="font-weight:700;font-size:14px">' + titre + '</span>' +
            (cmd.distributeur_nom ? '<span style="font-size:13px;color:var(--text3)">— ' + _esc(cmd.distributeur_nom) + '</span>' : '') +
            (cmd.num_serie ? '<span class="mono" style="font-size:12px;color:var(--text3)">' + _esc(cmd.num_serie) + '</span>' : '') +
            '<span style="margin-left:auto;font-size:12px;color:var(--text3)">' + g.notes.length + ' note' + (g.notes.length > 1 ? 's' : '') + '</span>' +
            '<i class="ti ti-arrow-right" style="font-size:14px;color:var(--text3)"></i>' +
          '</div>' +
          g.notes.map(function(n){
            return '<div style="border-left:2px solid var(--border);padding:5px 0 5px 10px;margin-bottom:4px">' +
              '<div style="display:flex;align-items:baseline;gap:8px">' +
                '<span style="font-size:13px;font-weight:600">' + _esc(n.user_nom || 'Utilisateur') + '</span>' +
                '<span style="font-size:12px;color:var(--text3)">' + _fd(n.created_at) + '</span>' +
              '</div>' +
              '<div style="font-size:14px;white-space:pre-wrap;margin-top:2px">' + _esc(n.texte || '') + '</div>' +
            '</div>';
          }).join('') +
        '</div>';
      }).join('');
    })
    .catch(function(e){
      var el = document.getElementById('disc-body');
      if (el) el.innerHTML = '<div style="color:var(--danger);padding:20px 0;font-size:14px">Erreur de chargement : ' + _esc(e.message) + '</div>';
    });
}
window.chargerDiscussions = chargerDiscussions;


// Rapprochement automatique Catalogue <-> produits VosFactures
async function importerVFIds() {
  if (!confirm(TR('Lancer la correspondance automatique VosFactures ↔ Catalogue ?\nCela peut prendre une à deux minutes.'))) return;
  if (typeof toast === 'function') toast(TR('Correspondance en cours…'), 'ti-loader-2');
  try {
    const r = await API.post('/catalogue/import-vf-ids', {});
    if (r && r.ok) {
      toast(r.matched + ' article(s) lié(s) sur ' + r.catalogue + ' (' + r.vf_products + ' produits VF analysés)', 'ti-check', 'var(--success)');
      if (typeof render === 'function') render();
    } else {
      toast((r && r.reason) || 'Aucune correspondance trouvée', 'ti-alert-circle', 'var(--danger)');
    }
  } catch (e) {
    toast(e.message, 'ti-alert-circle', 'var(--danger)');
  }
}
window.importerVFIds = importerVFIds;


// ═══════════════════════════════════════════════════════════════════
// CLIENT FINAL (Expédition) — bascule Particulier / Entreprise
// ═══════════════════════════════════════════════════════════════════

// Affiche ou masque le bloc adresse et adapte ses libellés au type choisi
function toggleClientFinalForm(type) {
  var box = document.getElementById('cf-form');
  if (!box) return;
  var estParticulier = (type === 'particulier');
  box.style.display = type ? '' : 'none';

  var titre = document.getElementById('cf-titre');
  if (titre) titre.textContent = 'Adresse de livraison — ' + (estParticulier ? '🏠 Particulier' : '🏢 Entreprise / Structure');

  var lbl = document.getElementById('cf-nom-label');
  if (lbl) lbl.textContent = estParticulier ? 'Nom' : 'Raison sociale / Nom';

  var grpPrenom = document.getElementById('cf-prenom-group');
  if (grpPrenom) grpPrenom.style.display = estParticulier ? '' : 'none';

  // Passage en entreprise : le prénom n'a plus de sens
  if (!estParticulier) {
    var pr = document.getElementById('cf-prenom');
    if (pr) pr.value = '';
  }
  var sug = document.getElementById('cf-suggest');
  if (sug) sug.style.display = 'none';
}
window.toggleClientFinalForm = toggleClientFinalForm;

// Suggestions issues des destinataires déjà saisis
var _cfTimer = null;
var _cfResultats = [];

function cfAutocomplete(input, champ) {
  var q = (input.value || '').trim();
  var boite = document.getElementById('cf-suggest');
  if (!boite) return;
  if (q.length < 2) { boite.style.display = 'none'; return; }

  clearTimeout(_cfTimer);
  _cfTimer = setTimeout(function() {
    var type = (document.getElementById('cmd-clientfinal-type') || {}).value || '';
    fetch('/api/clients-finaux/suggest?q=' + encodeURIComponent(q) + '&type=' + encodeURIComponent(type))
      .then(function(r){ return r.json(); })
      .then(function(rows){
        if (!Array.isArray(rows) || !rows.length) { boite.style.display = 'none'; return; }
        _cfResultats = rows;
        boite.innerHTML = rows.map(function(c, i){
          var ligne2 = [c.cp, c.ville].filter(Boolean).join(' ');
          return '<div onclick="cfSelect(' + i + ')" style="padding:7px 10px;cursor:pointer;border-bottom:0.5px solid rgba(0,0,0,.06)"' +
            ' onmouseover="this.style.background=\'rgba(46,124,246,.08)\'" onmouseout="this.style.background=\'\'">' +
            '<div style="font-size:13px;font-weight:600">' + _esc([c.nom, c.prenom].filter(Boolean).join(' ')) + '</div>' +
            '<div style="font-size:12px;color:var(--text3)">' + _esc(ligne2 || c.email || '') +
              (c.nb_commandes > 1 ? ' · ' + c.nb_commandes + ' commandes' : '') + '</div>' +
            '</div>';
        }).join('');
        boite.style.display = '';
      })
      .catch(function(){ boite.style.display = 'none'; });
  }, 250);
}
window.cfAutocomplete = cfAutocomplete;

// Remplit le formulaire depuis une suggestion
function cfSelect(index) {
  var c = _cfResultats[index];
  if (!c) return;
  var mettre = function(id, val){ var el = document.getElementById(id); if (el) el.value = val || ''; };
  mettre('cf-nom', c.nom);
  mettre('cf-prenom', c.prenom);
  mettre('cf-adresse', c.adresse);
  mettre('cf-cp', c.cp);
  mettre('cf-ville', c.ville);
  mettre('cf-tel', c.tel);
  mettre('cf-email', c.email);

  // Aligner le type sur celui du destinataire retenu
  var sel = document.getElementById('cmd-clientfinal-type');
  if (sel && c.type && sel.value !== c.type) {
    sel.value = c.type;
    toggleClientFinalForm(c.type);
  }
  var boite = document.getElementById('cf-suggest');
  if (boite) boite.style.display = 'none';
}
window.cfSelect = cfSelect;

// Fermer les suggestions en cliquant ailleurs
document.addEventListener('click', function(e) {
  var boite = document.getElementById('cf-suggest');
  if (!boite || boite.style.display === 'none') return;
  if (e.target.id === 'cf-nom' || boite.contains(e.target)) return;
  boite.style.display = 'none';
});


function copierAdresse(el, txt) {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(txt).then(function(){
      var av = el.innerHTML;
      el.innerHTML = '<i class="ti ti-check" style="font-size:12px"></i> Copié';
      setTimeout(function(){ el.innerHTML = av; }, 1500);
    }).catch(function(){});
  }
}
window.copierAdresse = copierAdresse;


// Helpers globaux (hors IIFE)
function _esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
function _fd(d){ if(!d) return '-'; try{ return new Date(d).toLocaleDateString('fr-FR'); }catch(e){ return String(d).slice(0,10); } }
window._esc = _esc; window._fd = _fd;


// ═══════════════════════════════════════════════════════════════════
// CARTE DISTRIBUTEURS (Leaflet + KML importés)
// ═══════════════════════════════════════════════════════════════════
var _carteMap = null;
var _carteAnnee = new Date().getFullYear();
var _carteReseaux = { base:true, bastide:true, providom:true, districlub:true, negocies:true, capvital:true, lecarre:true };
var _carteHorsCarte = false;   // affiche aussi les distributeurs hors carte (décoché par défaut)
var _carteHorsPoints = [];     // points "hors carte" chargés à la demande
var _carteHorsMarkers = [];
// Filtre par année de dernière commande : par défaut, TOUTES les années affichées
// (pour localiser tous les distributeurs). _carteToutesAnnees=true ignore le filtre.
var _carteAnneesFiltre = {};
var _carteToutesAnnees = true;
var _carteSansAnnee = false; // affiche les points sans année de dernière commande (null ou < 2019)
// Filtre par priorité (T1/T2/T3) : toutes cochées par défaut + "sans priorité"
var _cartePriorites = { T1:true, T2:true, T3:true };
var _cartePrioriteSans = true; // affiche les points sans priorité assignée
var _carteOptions = 'tous';     // filtre Privilèges / Avantage : 'tous' | 'privileges' | 'avantages' | 'les2'
(function(){ _carteAnneesFiltre[new Date().getFullYear()] = true; })();
var _carteMarkers = [];
var _carteClusterGroup = null; // groupe de clustering (leaflet.markercluster) si dispo
var _carteDeptFiltre = '';     // (obsolète) ancien filtre "département couvert"
var _carteDeptGeo = '';        // filtre par département via la recherche "Ville / CP / département" (ex "83", "2A")
var _cartePoints = [];
// Point actuellement ciblé (via « Voir sur la carte ») : les recadrages auto
// (après chargement / resize) doivent le respecter au lieu de revenir sur la France.
var _carteCible = null; // { clientId, nom, lat, lng } ou null

// Limites de la France métropolitaine (Corse incluse)
var FRANCE_BOUNDS = [[41.30, -5.20], [51.15, 9.60]];

// Pays proposés sur la carte (mêmes clés que le champ Pays des commandes)
var PAYS_CARTE = [
  ['France','🇫🇷 France'], ['Belgium','🇧🇪 Belgique'], ['Switzerland','🇨🇭 Suisse'],
  ['Luxembourg','🇱🇺 Luxembourg'], ['Spain','🇪🇸 Espagne'], ['Italy','🇮🇹 Italie'],
  ['Portugal','🇵🇹 Portugal'], ['Germany','🇩🇪 Allemagne'], ['Netherlands','🇳🇱 Pays-Bas'],
  ['Austria','🇦🇹 Autriche'], ['UK','🇬🇧 Royaume-Uni'], ['Ireland','🇮🇪 Irlande'],
  ['Sweden','🇸🇪 Suède'], ['Norway','🇳🇴 Norvège'], ['Denmark','🇩🇰 Danemark'], ['Finland','🇫🇮 Finlande']
];
function optionsPays(selection) {
  return PAYS_CARTE.map(function(p){
    return '<option value="' + p[0] + '"' + ((selection||'France') === p[0] ? ' selected' : '') + '>' + p[1] + '</option>';
  }).join('');
}
function libellePays(code) {
  for (var i = 0; i < PAYS_CARTE.length; i++) if (PAYS_CARTE[i][0] === code) return PAYS_CARTE[i][1];
  return code || '';
}
window.optionsPays = optionsPays; window.libellePays = libellePays;
var _carteResizeBound = false;

// Cadre la carte sur la France, au zoom maximal permis par la fenêtre.
// Les points situés hors de France restent sur la carte : on les atteint
// en dézoomant, ou via la recherche par nom / par ville qui zoome dessus.
function cadrerFrance() {
  if (!_carteMap) return;
  _carteCible = null; // recadrage France explicite → on abandonne toute cible
  _carteMap.invalidateSize();
  _carteMap.fitBounds(FRANCE_BOUNDS, { padding: [0, 0], animate: false });
}
window.cadrerFrance = cadrerFrance;

// Recadrage AUTOMATIQUE (après chargement des points ou redimensionnement).
// Si un distributeur est ciblé (via « Voir sur la carte »), on reste centré dessus
// au lieu de repartir sur la France entière — sinon les recadrages différés de
// chargerPoints (+100/+400/+900 ms) annulaient le centrage sur le point.
function cadrerAuto() {
  if (!_carteMap) return;
  _carteMap.invalidateSize();
  // Retour depuis une fiche : on reprend le cadrage d'avant
  if (window._carteVueRestauree && window._carteVueRestauree.centre) {
    _carteMap.setView(window._carteVueRestauree.centre, window._carteVueRestauree.zoom, { animate: false });
    return;
  }
  if (_carteCible && _carteCible.lat != null && _carteCible.lng != null) {
    _carteMap.setView([parseFloat(_carteCible.lat), parseFloat(_carteCible.lng)], 13, { animate: false });
    return;
  }
  _carteMap.fitBounds(FRANCE_BOUNDS, { padding: [0, 0], animate: false });
}
window.cadrerAuto = cadrerAuto;

var RESEAUX_CONFIG = {
  base:       { label: 'De base',            color: '#e24b4a', letter: 'B', img: '/img/reseaux/base.png' },
  bastide:    { label: 'Bastide',            color: '#378add', letter: 'A', img: '/img/reseaux/bastide.png' },
  providom:   { label: 'Providom',           color: '#ef9f27', letter: 'P', img: '/img/reseaux/providom.png' },
  districlub: { label: 'DistriClub Medical', color: '#7f77dd', letter: 'D', img: '/img/reseaux/districlub.png' },
  negocies:   { label: 'Négociés',           color: '#16a34a', letter: 'N', img: '/img/reseaux/negocies.png' },
  capvital:   { label: 'CAP Vital',          color: '#0891b2', letter: 'V', img: '/img/reseaux/capvital.png' },
  lecarre:    { label: 'Le Carré Medical',   color: '#db2777', letter: 'C', img: '/img/reseaux/lecarre.png' }
};

// Génère le panneau de filtre par année de dernière commande (2019 → année en cours)
// Traduit le libellé d'un réseau : seuls 'base' et 'negocies' ont un sens traduisible ;
// les autres (Bastide, Providom, DistriClub) sont des noms propres → inchangés.
function labelReseauTraduit(cle, labelParDefaut){
  if (cle === 'base') return t('carte_reseau_base') || labelParDefaut;
  if (cle === 'negocies') return t('carte_reseau_negocies') || labelParDefaut;
  return labelParDefaut;
}
window.labelReseauTraduit = labelReseauTraduit;

function legendeAnnees(){
  var actuelle = new Date().getFullYear();
  var html = '<details class="card carte-collapse" style="padding:0;margin-bottom:10px">' +
    '<summary class="section-title carte-collapse-sum" style="padding:13px;margin:0"><i class="ti ti-calendar"></i>'+TR("Année")+'</summary>' +
    '<div style="padding:0 13px 13px">' +
    '<label style="display:flex;align-items:center;gap:8px;padding:4px 4px;cursor:pointer;font-size:13px;font-weight:600;color:var(--text)">' +
      '<input type="checkbox" ' + (_carteToutesAnnees?'checked':'') + ' onchange="basculerToutesAnnees(this.checked)"> ' + (t('carte_toutes_annees')||'Toutes les années') +
    '</label>' +
    '<div id="carte-annees-liste" style="' + (_carteToutesAnnees?'opacity:.4;pointer-events:none':'') + '">';
  for (var y = actuelle; y >= 2019; y--) {
    html += '<label style="display:flex;align-items:center;gap:8px;padding:3px 4px 3px 14px;cursor:pointer;font-size:13px">' +
      '<input type="checkbox" ' + (_carteAnneesFiltre[y]?'checked':'') + ' onchange="basculerAnnee(' + y + ',this.checked)"> ' + y +
      '<span id="cnt-annee-' + y + '" style="margin-left:auto;font-size:12px;color:var(--text3)">0</span>' +
      '</label>';
  }
  html += '<label style="display:flex;align-items:center;gap:8px;padding:3px 4px 3px 14px;cursor:pointer;font-size:13px;color:var(--text2)">' +
    '<input type="checkbox" ' + (_carteSansAnnee?'checked':'') + ' onchange="basculerSansAnnee(this.checked)"> ' + (t('carte_sans_commande')||'Sans commande / avant 2019') +
    '<span id="cnt-annee-sans" style="margin-left:auto;font-size:12px;color:var(--text3)">0</span>' +
    '</label>';
  html += '</div></div></details>';
  return html;
}
function basculerSansAnnee(actif){
  _carteSansAnnee = !!actif;
  afficherMarkers();
}
window.basculerSansAnnee = basculerSansAnnee;
function basculerToutesAnnees(actif){
  _carteToutesAnnees = !!actif;
  var liste = document.getElementById('carte-annees-liste');
  if (liste) { liste.style.opacity = actif?'.4':''; liste.style.pointerEvents = actif?'none':''; }
  afficherMarkers();
}
window.basculerToutesAnnees = basculerToutesAnnees;
function basculerAnnee(annee, actif){
  if (actif) _carteAnneesFiltre[annee] = true;
  else delete _carteAnneesFiltre[annee];
  afficherMarkers();
}
window.basculerAnnee = basculerAnnee;

// Panneau de filtre par priorité (T1/T2/T3 + sans priorité)
function legendePriorites(){
  var libelles = { T1:'T1 — Priorité absolue', T2:'T2 — Priorité moyenne', T3:'T3 — Priorité basse' };
  var couleurs = { T1:'#dc2626', T2:'#d97706', T3:'#65a30d' };
  var html = '<details class="card carte-collapse" style="padding:0;margin-bottom:10px">' +
    '<summary class="section-title carte-collapse-sum" style="padding:13px;margin:0"><i class="ti ti-flag"></i>' + (t('carte_priorite')||'Priorité') + '</summary>' +
    '<div style="padding:0 13px 13px">';
  ['T1','T2','T3'].forEach(function(p){
    html += '<label style="display:flex;align-items:center;gap:8px;padding:3px 4px;cursor:pointer;font-size:13px">' +
      '<input type="checkbox" ' + (_cartePriorites[p]?'checked':'') + ' onchange="basculerPriorite(\'' + p + '\',this.checked)">' +
      '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:' + couleurs[p] + '"></span>' +
      libelles[p] +
      '<span id="cnt-prio-' + p + '" style="margin-left:auto;font-size:12px;color:var(--text3)">0</span>' +
      '</label>';
  });
  html += '<label style="display:flex;align-items:center;gap:8px;padding:3px 4px;cursor:pointer;font-size:13px;color:var(--text2)">' +
    '<input type="checkbox" ' + (_cartePrioriteSans?'checked':'') + ' onchange="basculerPrioriteSans(this.checked)"> ' + (t('carte_priorite_sans')||'Sans priorité') +
    '<span id="cnt-prio-sans" style="margin-left:auto;font-size:12px;color:var(--text3)">0</span>' +
    '</label>';
  html += '</div></details>';
  return html;
}
function basculerPriorite(p, actif){
  if (actif) _cartePriorites[p] = true; else _cartePriorites[p] = false;
  afficherMarkers();
}
window.basculerPriorite = basculerPriorite;
function basculerPrioriteSans(actif){
  _cartePrioriteSans = !!actif;
  afficherMarkers();
}
window.basculerPrioriteSans = basculerPrioriteSans;

// ── Filtre Privilèges / Avantage (Tous par défaut) ──
function passeOptionsCarte(p){
  if (_carteOptions === 'privileges') return !!p.privileges;
  if (_carteOptions === 'avantages')  return !!p.avantages;
  if (_carteOptions === 'les2')       return !!p.privileges || !!p.avantages;   // tous les distributeurs Privilèges ET tous les Avantage (pas seulement ceux qui ont les deux)
  return true;
}
function legendeOptions(){
  var choix = [
    ['tous', TR('Tous'), ''],
    ['privileges', TR('Privilèges'), OPT_PRIV_COUL],
    ['avantages', TR('Avantage'), OPT_AVA_COUL],
    ['les2', TR('Privilèges + Avantage'), '']
  ];
  var html = '<details class="card carte-collapse" style="padding:0;margin-bottom:10px">' +
    '<summary class="section-title carte-collapse-sum" style="padding:13px;margin:0"><i class="ti ti-crown"></i>' + TR('Privilèges / Avantage') + '</summary>' +
    '<div style="padding:0 13px 13px">';
  choix.forEach(function(c){
    var pastille = c[0] === 'les2' ? badgeOptionCarte('privileges', 15) + badgeOptionCarte('avantages', 15)
      : c[0] === 'tous' ? '<span style="display:inline-block;width:15px"></span>'
      : badgeOptionCarte(c[0], 15);
    html += '<label style="display:flex;align-items:center;gap:8px;padding:3px 4px;cursor:pointer;font-size:13px">' +
      '<input type="radio" name="carte-options" ' + (_carteOptions === c[0] ? 'checked' : '') + ' onchange="choisirOptionsCarte(\'' + c[0] + '\')">' +
      pastille + c[1] +
      '<span id="cnt-opt-' + c[0] + '" style="margin-left:auto;font-size:12px;color:var(--text3)">0</span>' +
      '</label>';
  });
  html += '</div></details>';
  return html;
}
function choisirOptionsCarte(v){ _carteOptions = v || 'tous'; afficherMarkers(); }
window.choisirOptionsCarte = choisirOptionsCarte;

// Pastilles fixes Privilèges (couronne rouge) / Avantage (cadeau jaune), cumulables
function badgeOptionCarte(type, taille){
  var t = Math.round((taille || 15) * 1.2), priv = type === 'privileges';   // +20 % partout (pastilles Privilèges / Avantage)
  return '<span style="display:inline-flex;align-items:center;justify-content:center;width:' + t + 'px;height:' + t + 'px;border-radius:50%;' +
    'background:' + (priv ? OPT_PRIV_COUL : OPT_AVA_COUL) + ';border:1.5px solid #fff;box-shadow:0 1px 2px rgba(0,0,0,.4);box-sizing:border-box;flex:0 0 auto">' +
    '<i class="ti ' + (priv ? 'ti-crown' : 'ti-gift') + '" style="font-size:' + Math.round(t * 0.62) + 'px;line-height:1;color:' + (priv ? '#fff' : '#713f12') + '"></i></span>';
}
// Positionnées en haut à gauche de l'icône (le coin haut-droit porte déjà le point « note interne »)
function anneauxOptionsCarte(point, x, y){
  if (!point || (!point.privileges && !point.avantages)) return '';
  var out = '<div style="position:absolute;left:' + x + 'px;top:' + y + 'px;display:flex;flex-direction:column;gap:1px;z-index:2;pointer-events:none">';
  if (point.privileges) out += badgeOptionCarte('privileges', 15);
  if (point.avantages)  out += badgeOptionCarte('avantages', 15);
  return out + '</div>';
}

// Construit le calque de fond de carte : MapTiler (clé) si disponible, sinon Esri (sans clé).
// MapTiler indisponible (quota mensuel du forfait gratuit atteint, clé invalide…) → bascule automatique sur Esri.
function _carteTilesEsri() {
  return L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
    attribution: 'Tuiles © Esri · © OpenStreetMap', maxZoom: 19
  });
}
function _carteBaseTiles() {
  var key = window._MAPTILER_KEY || '';
  if (key && !window._MAPTILER_HS) {
    var mt = L.tileLayer('https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png?key=' + encodeURIComponent(key), {
      attribution: '© MapTiler · © OpenStreetMap', maxZoom: 20, crossOrigin: true
    });
    var erreurs = 0, ok = 0;
    mt.on('tileload', function(){ ok++; });
    mt.on('tileerror', function(){
      erreurs++;
      if (window._MAPTILER_HS || erreurs < 3 || ok > erreurs * 3) return;
      window._MAPTILER_HS = true;   // pour le reste de la session : Esri directement
      var map = mt._map; if (!map) return;
      map.removeLayer(mt); _carteTilesEsri().addTo(map);
      console.warn('[CARTE] MapTiler indisponible (quota ?) → fond de carte Esri');
    });
    return mt;
  }
  return _carteTilesEsri();
}
window._carteBaseTiles = _carteBaseTiles;

function renderCarte(ttl, c, a) {
  ttl.textContent = t('nav_carte') || 'Carte';
  // Récupère (une seule fois) la clé MapTiler éventuellement configurée côté serveur.
  if (window._MAPTILER_KEY === undefined) {
    window._MAPTILER_KEY = '';
    fetch('/api/carte/tiles-key').then(function(r){ return r.json(); }).then(function(d){
      if (d && d.key) { window._MAPTILER_KEY = d.key; }
    }).catch(function(){});
  }
  // Ouverture normale de la carte : aucune cible (voirDistributeurSurCarte la
  // réarmera juste après si on arrive depuis une fiche distributeur).
  _carteCible = null;

  a.innerHTML = '<div style="display:flex;gap:8px;align-items:center">' +
    '<select id="carte-annee" onchange="_carteAnnee=parseInt(this.value);chargerPoints()" style="border:0.5px solid var(--border);border-radius:6px;padding:4px 8px;font-size:14px;background:var(--surface)">' +
    [new Date().getFullYear(), new Date().getFullYear()-1, new Date().getFullYear()-2].map(function(y){
      return '<option value="'+y+'"'+(y===_carteAnnee?' selected':'')+'>'+y+'</option>';
    }).join('') + '</select>' +
    '<button onclick="cadrerFrance()" title="Recentrer sur la France" style="background:var(--surface);border:0.5px solid var(--border);border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer"><i class="ti ti-focus-centered"></i> Recentrer</button>' +
    '<button onclick="window.open(\'/api/carte/export.xlsx\',\'_blank\')" title="'+TR("Exporter la base des distributeurs de la carte en Excel")+'" style="background:var(--surface);border:0.5px solid var(--border);border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer"><i class="ti ti-file-spreadsheet"></i> '+TR("Exporter Excel")+'</button>' +
    (typeof canWriteCarte==='function' && canWriteCarte() ? '<button onclick="modalPointCarte()" style="background:#2e7cf6;color:#fff;border:none;border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer"><i class="ti ti-plus"></i> '+TR("Ajouter")+'</button>' : '') +
    (typeof canWriteCarte==='function' && canWriteCarte() ? '<button onclick="ouvrirRattachements()" title="Relier les points aux fiches clients" style="background:var(--surface);border:0.5px solid var(--border);border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer"><i class="ti ti-link"></i> '+TR("Rattacher")+'</button>' : '') +
    (typeof canWriteCarte==='function' && canWriteCarte() ? '<button onclick="lancerGeocodageCarte()" title="'+TR("Positionner les distributeurs dont l'adresse a été complétée")+'" style="background:var(--surface);border:0.5px solid var(--border);border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer"><i class="ti ti-map-pin-search"></i> '+TR("Géocoder")+'</button>' : '') +
    (typeof canWriteCarte==='function' && canWriteCarte() ? '<button onclick="ouvrirRecalageAdresses()" title="'+TR("Replacer les points sur leur adresse exacte (et non au centre de la commune)")+'" style="background:var(--surface);border:0.5px solid var(--border);border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer"><i class="ti ti-current-location"></i> '+TR("Recaler adresses")+'</button>' : '') +
    (typeof canWriteCarte==='function' && canWriteCarte() ? '<button onclick="controleVillesCarte()" title="'+TR("Repérer les villes ne correspondant pas au code postal")+'" style="background:var(--surface);border:0.5px solid var(--border);border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer"><i class="ti ti-map-check"></i> '+TR("Contrôle villes")+'</button>' : '') +
    (typeof canWriteCarte==='function' && canWriteCarte() ? '<label style="background:var(--surface);border:0.5px solid var(--border);border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer"><input type="file" accept=".kml" multiple style="display:none" onchange="importerKML(this.files)"><i class="ti ti-upload"></i> Importer KML</label>' : '') +
    '</div>';

  var legende = Object.keys(RESEAUX_CONFIG).map(function(k){
    var r = RESEAUX_CONFIG[k];
    return '<label style="display:flex;align-items:center;gap:8px;padding:5px 4px;cursor:pointer;border-radius:6px">' +
      '<input type="checkbox" ' + (_carteReseaux[k]?'checked':'') + ' onchange="_carteReseaux[\'' + k + '\']=this.checked;afficherMarkers()">' +
      (r.img
        ? '<img src="' + r.img + '" width="22" height="22" style="display:block;flex-shrink:0" alt="">'
        : '<span style="width:14px;height:14px;border-radius:50%;background:' + r.color + ';border:2px solid #fff;box-shadow:0 0 0 1px #0002"></span>') +
      '<span style="flex:1;font-size:14px;color:var(--text)">' + labelReseauTraduit(k, r.label) + '</span>' +
      '<span id="cnt-' + k + '" style="font-size:13px;color:var(--text3)">0</span>' +
      '</label>';
  }).join('');

  // Panneau "Recherche" (placé en premier, tout en haut de la sidebar)
  var rechercheCard = '<div class="card" style="padding:13px;margin-bottom:10px">' +
        '<div class="section-title"><i class="ti ti-search"></i>' + (t('carte_recherche')||'Recherche') + '</div>' +
        '<div style="position:relative;margin-bottom:4px">' +
          '<input id="carte-search" class="form-input" placeholder="' + (t('carte_nom_distrib')||'Nom de distributeur…') + '" oninput="rechercheNom()" onkeydown="if(event.key===\'Enter\'){clearTimeout(_tmrRechercheNom);afficherMarkers(true);}" style="width:100%;padding:6px 26px 6px 9px;font-size:14px">' +
          '<span onclick="document.getElementById(\'carte-search\').value=\'\';afficherMarkers(true)" title="Effacer" style="position:absolute;right:7px;top:50%;transform:translateY(-50%);cursor:pointer;color:var(--text3);font-size:14px">✕</span>' +
        '</div>' +
        '<div id="carte-nom-result" style="font-size:12px;color:var(--text3);margin-bottom:8px;min-height:14px"></div>' +
        '<div style="display:flex;gap:6px">' +
          '<input id="carte-geo" class="form-input" placeholder="'+TR("Ville, code postal ou n° de département (ex : 83)")+'" onkeydown="if(event.key===\'Enter\')rechercheGeo()" style="flex:1;padding:6px 9px;font-size:14px">' +
          '<button onclick="rechercheGeo()" style="background:var(--accent);color:#fff;border:none;border-radius:6px;padding:6px 10px;font-size:13px;cursor:pointer"><i class="ti ti-search"></i></button>' +
        '</div>' +
        '<div style="margin-top:8px"><label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--text2);cursor:pointer"><input type="checkbox" id="carte-rayon-actif" onchange="rechercheGeo()"> ' + (t('carte_afficher_rayon')||'Afficher rayon') + ' <select id="carte-rayon" onchange="if(document.getElementById(\'carte-rayon-actif\').checked)rechercheGeo()" style="border:0.5px solid var(--border);border-radius:4px;padding:1px 4px;font-size:13px;background:var(--surface);color:var(--text)"><option value="5">5 km</option><option value="10">10 km</option><option value="25">25 km</option><option value="50" selected>50 km</option><option value="100">100 km</option><option value="150">150 km</option></select></label></div>' +
        '<div id="carte-geo-result" style="margin-top:10px;font-size:13px;color:var(--text2)"></div>' +
        '<div style="margin-top:10px;font-size:12px;color:var(--text3);line-height:1.5">' + (t('carte_aide')||'Recherchez une ville pour voir les distributeurs alentour. Cliquez un point pour le détail.') + '</div>' +
      '</div>';

  // Conteneur en position absolue pour garantir une hauteur
  c.innerHTML = '<style>.carte-collapse>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:6px;user-select:none}.carte-collapse>summary::-webkit-details-marker{display:none}.carte-collapse>summary::after{content:"+";margin-left:auto;font-size:18px;line-height:1;color:var(--text3);font-weight:400}.carte-collapse[open]>summary::after{content:"\\2212"}</style>' +
    '<div id="carte-wrap" style="display:flex;height:75vh;min-height:500px;margin:-18px -20px;background:var(--bg)">' +
    '<div style="width:256px;border-right:0.5px solid var(--border);padding:12px;overflow:auto;flex-shrink:0">' +
      rechercheCard +
      '<details class="card carte-collapse" style="padding:0;margin-bottom:10px">' +
        '<summary class="section-title carte-collapse-sum" style="padding:13px;margin:0"><i class="ti ti-affiliate"></i>' + (t('carte_reseaux')||'Réseaux') + '</summary>' +
        '<div style="padding:0 13px 13px">' +
        legende +
        '<label style="display:flex;align-items:center;gap:8px;padding:7px 4px 0;margin-top:5px;border-top:0.5px solid var(--border);cursor:pointer;font-size:13px;color:var(--text2)">' +
          '<input type="checkbox" ' + (_carteHorsCarte?'checked':'') + ' onchange="basculerHorsCarte(this.checked)">' +
          '<img src="/img/reseaux/inconnu.png" width="18" height="18" style="display:block">' +
          '<span style="flex:1">Autres distributeurs (hors carte)</span>' +
        '</label>' +
        '</div>' +
      '</details>' +
      legendeAnnees() +
      legendePriorites() +
      legendeOptions() +
    '</div>' +
    '<div id="di-dock" style="display:none"></div>' +
    '<div id="carte-leaflet" style="flex:1;height:100%;background:#dce4ec"></div>' +
    '</div>';

  setTimeout(chargerPoints, 150);
}
window.renderCarte = renderCarte;

// Ouvre la carte de l'interface centrée sur un distributeur donné (par client_id).
// Affiche un message si ce distributeur n'a pas encore de point sur la carte.
function voirDistributeurSurCarte(clientId, nom){
  // Afficher toutes les années pour être sûr que le point ciblé n'est pas masqué par le filtre
  _carteToutesAnnees = true;
  setView('carte');
  var essais = 0;
  var minuteur = setInterval(function(){
    essais++;
    // Attendre que la carte et les points soient chargés (chargerPoints est async)
    if (!_carteMap || !Array.isArray(_cartePoints)) {
      if (essais > 40) clearInterval(minuteur); // ~6s max
      return;
    }
    if (_cartePoints.length === 0 && essais < 15) return; // laisser le temps au fetch
    clearInterval(minuteur);
    var pt = _cartePoints.find(function(p){ return p.client_id === clientId; });
    var info = document.getElementById('carte-nom-result');
    if (pt && pt.lat != null && pt.lng != null) {
      // S'assurer que le réseau du point est bien affiché (sinon on ne verrait pas le marker)
      if (_carteReseaux && pt.reseau && _carteReseaux[pt.reseau] === false) {
        _carteReseaux[pt.reseau] = true;
        var cb = document.querySelector('input[onchange*="' + pt.reseau + '"]');
        if (cb) cb.checked = true;
        afficherMarkers();
      }
      // S'assurer que la PRIORITÉ du point n'est pas masquée par le filtre priorité
      // (sinon le marker n'est pas créé → pas de popup). Ajouté avec le filtre priorité du 28/07.
      var prio = pt.priorite;
      if (prio === 'T1' || prio === 'T2' || prio === 'T3') {
        if (_cartePriorites[prio] === false) {
          _cartePriorites[prio] = true;
          var cbp = document.querySelector('input[onchange*="basculerPriorite(\'' + prio + '\'"]');
          if (cbp) cbp.checked = true;
          afficherMarkers();
        }
      } else if (_cartePrioriteSans === false) {
        _cartePrioriteSans = true;
        var cbs = document.querySelector('input[onchange*="basculerPrioriteSans"]');
        if (cbs) cbs.checked = true;
        afficherMarkers();
      }
      // Idem pour le filtre Privilèges / Avantage
      if (!passeOptionsCarte(pt)) {
        _carteOptions = 'tous';
        var cbo = document.querySelector('input[name="carte-options"][onchange*="\'tous\'"]');
        if (cbo) cbo.checked = true;
        afficherMarkers();
      }
      // Armer la cible : les recadrages auto différés (chargerPoints) resteront centrés
      // sur ce distributeur au lieu de repartir sur la France entière.
      _carteCible = { clientId: clientId, nom: nom, lat: pt.lat, lng: pt.lng };
      _carteMap.setView([parseFloat(pt.lat), parseFloat(pt.lng)], 13, { animate: true });
      // Ouvrir la popup du marker correspondant
      var m = _carteMarkers.find(function(mk){
        var ll = mk.getLatLng();
        return Math.abs(ll.lat - parseFloat(pt.lat)) < 1e-6 && Math.abs(ll.lng - parseFloat(pt.lng)) < 1e-6;
      });
      if (m) ouvrirPopupMarkerCarte(m);
      if (info) info.innerHTML = '<span style="color:#16a34a">' + esc(nom || pt.nom) + ' — centré sur la carte</span>';
    } else {
      // Pas de point pour ce distributeur : proposer de l'ajouter directement
      if (info) {
        info.innerHTML = '<div style="color:#b45309;margin-bottom:6px">' + esc(nom || 'Ce distributeur') + ' n\'a pas encore de point sur la carte.</div>' +
          '<button onclick="ajouterDistributeurCarte(' + clientId + ',\'' + String(nom||'').replace(/'/g,'&#39;') + '\')" style="background:#2e7cf6;color:#fff;border:none;border-radius:6px;padding:6px 12px;font-size:13px;cursor:pointer"><i class="ti ti-map-pin-plus"></i> '+TR("Ajouter à la carte maintenant")+'</button>';
      }
    }
  }, 150);
}
window.voirDistributeurSurCarte = voirDistributeurSurCarte;

// Ajoute un distributeur à la carte (coche sur_carte + géocode), sans quitter la carte.
async function ajouterDistributeurCarte(clientId, nom){
  var info = document.getElementById('carte-nom-result');
  if (info) info.innerHTML = '<span style="color:#666">Positionnement de ' + esc(nom || '') + ' en cours…</span>';
  try {
    // Récupérer la fiche complète pour ne pas écraser ses autres champs au PUT
    var cl = await API.client(clientId);
    if (!cl.ville && !cl.cp) {
      if (info) info.innerHTML = '<span style="color:#b45309">'+TR("Impossible : ce distributeur n'a ni ville ni code postal. Complétez son adresse dans sa fiche.")+'</span>';
      return;
    }
    var data = {
      nom: cl.nom, type: cl.type, contact: cl.contact, email: cl.email, tel: cl.tel, portable: cl.portable,
      adresse: cl.adresse, adresse2: cl.adresse2, cp: cl.cp, ville: cl.ville, pays: cl.pays,
      edi: !!cl.edi, entite_facturation_id: cl.entite_facturation_id || null,
      public_site: !!cl.public_site, priorite: cl.priorite || null,
      sur_carte: true, reseau_carte: cl.reseau_carte || 'base'
    };
    var r = await API.updateClient(clientId, data);
    if (r && r.carte && r.carte.ok === false) {
      if (info) info.innerHTML = '<span style="color:#b45309">Non positionné : ' + esc(r.carte.reason || 'adresse introuvable') + '. Vous pouvez le placer manuellement via « Ajouter » sur la carte.</span>';
      return;
    }
    toast(TR('Ajouté à la carte'), 'ti-map-pin', 'var(--success)');
    // Recharger les points puis centrer sur le nouveau
    _cartePoints = [];
    chargerPoints();
    voirDistributeurSurCarte(clientId, nom);
  } catch(e) {
    if (info) info.innerHTML = '<span style="color:#dc2626">Erreur : ' + esc(e.message) + '</span>';
  }
}
window.ajouterDistributeurCarte = ajouterDistributeurCarte;

// Rafraîchit les points/marqueurs SANS reconstruire la carte ni recadrer (conserve la vue
// actuelle). Utilisé après une modification/suppression pour ne pas revenir sur la France.
function rafraichirPointsCarte() {
  if (!_carteMap) { chargerPoints(); return; }
  fetch('/api/carte/points?annee=' + _carteAnnee)
    .then(function(r){ return r.json(); })
    .then(function(data){
      if (!Array.isArray(data)) return;
      _cartePoints = data;
      majCompteursCarte();
      afficherMarkers(); // redessine les marqueurs sur la carte existante, sans recadrer
    })
    .catch(function(){});
}
window.rafraichirPointsCarte = rafraichirPointsCarte;

function chargerPoints() {
  if (typeof L === 'undefined') {
    var cc = document.getElementById('carte-leaflet');
    if (cc) cc.innerHTML = '<div style="padding:40px;text-align:center;color:#dc2626">'+TR("Leaflet non chargé.")+'</div>';
    return;
  }
  // Garantir une hauteur explicite sur le conteneur leaflet
  var leafEl = document.getElementById('carte-leaflet');
  if (leafEl) {
    var rect = leafEl.getBoundingClientRect();
    var h = window.innerHeight - rect.top;
    if (h < 300) h = 500;
    leafEl.style.height = h + 'px';
    console.log('[CARTE] hauteur conteneur:', h, 'top:', rect.top);
  }
  fetch('/api/carte/points?annee=' + _carteAnnee)
    .then(function(r){ return r.json(); })
    .then(function(data){
      if (!Array.isArray(data)) { console.error('Carte: réponse invalide', data); return; }
      _cartePoints = data;
      console.log('[CARTE]', data.length, 'points chargés');

      majCompteursCarte();

      // Init carte
      var container = document.getElementById('carte-leaflet');
      if (!container) return;
      if (_carteMap) { _carteMap.remove(); _carteMap = null; }
      // Les calques de la carte précédente n'existent plus
      _carteRayonCircle = null; _carteGeoMarker = null; _carteMarkers = []; _carteClusterGroup = null;
      _carteMap = L.map('carte-leaflet', { preferCanvas: false });
      _carteMap.fitBounds(FRANCE_BOUNDS, { padding: [0, 0], animate: false });
      // Fond de carte : MapTiler si une clé est configurée (usage « pro » garanti), sinon Esri
      // (sans clé). On évite les tuiles bénévoles d'OpenStreetMap et CARTO qui bloquent/exigent une clé.
      _carteBaseTiles().addTo(_carteMap);
      // Regroupement des points en pastilles chiffrées (leaflet.markercluster) si disponible
      if (typeof L.markerClusterGroup === 'function') {
        _carteClusterGroup = L.markerClusterGroup({ chunkedLoading: true, maxClusterRadius: 48, showCoverageOnHover: false, spiderfyOnMaxZoom: true });
        _carteMap.addLayer(_carteClusterGroup);
      }
      afficherMarkers();
      // Si le filtre "hors carte" est actif, on redessine ses points (données fraîches) sur la
      // nouvelle carte — sinon la case reste cochée mais les points disparaissent au rechargement.
      _carteHorsMarkers = [];
      if (_carteHorsCarte) { _carteHorsPoints = []; basculerHorsCarte(true); }
      // Le conteneur n'a pas toujours sa taille finale à l'init : recadrer après stabilisation
      // (cadrerAuto respecte un distributeur ciblé au lieu de forcer la France)
      setTimeout(cadrerAuto, 100);
      setTimeout(cadrerAuto, 400);
      setTimeout(cadrerAuto, 900);

      // Recadrer automatiquement quand la fenêtre change de taille
      if (!_carteResizeBound) {
        _carteResizeBound = true;
        var tmr = null;
        window.addEventListener('resize', function(){
          if (!_carteMap || !document.getElementById('carte-leaflet')) return;
          clearTimeout(tmr);
          tmr = setTimeout(function(){
            var el = document.getElementById('carte-leaflet');
            if (el) {
              var h = window.innerHeight - el.getBoundingClientRect().top;
              el.style.height = (h < 300 ? 500 : h) + 'px';
            }
            cadrerAuto();
          }, 150);
        });
      }
    })
    .catch(function(e){
      var c = document.getElementById('carte-leaflet');
      if (c) c.innerHTML = '<div style="padding:40px;text-align:center;color:#888">'+TR("Aucun point pour le moment.")+'<br>' + (typeof canWriteCarte==='function'&&canWriteCarte() ? 'Importez vos fichiers KML via le bouton en haut.' : '') + '</div>';
    });
}
window.chargerPoints = chargerPoints;

function pinIconCarte(reseau, point) {
  var cfg = RESEAUX_CONFIG[reseau] || { color:'#888', letter:'?' };
  // Image spécifique par groupe (marqueur = l'image ronde, ancrée en son centre)
  if (cfg.img) {
    var noteI = point.note_interne ? '<div style="position:absolute;top:-1px;right:-1px;width:11px;height:11px;background:#16a34a;border:2px solid #fff;border-radius:50%"></div>' : '';
    var htmlI = '<div style="position:relative;width:34px;height:34px">' + anneauxOptionsCarte(point, -7, -5) +
      '<img src="' + cfg.img + '" width="34" height="34" style="display:block;filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))">' + noteI + '</div>';
    return L.divIcon({ html: htmlI, className: '', iconSize: [34,34], iconAnchor: [17,17], popupAnchor: [0,-18] });
  }
  // Anneau de statut selon commandes
  var ring = point.impayes > 0 ? '#ef4444' : point.en_cours > 0 ? '#f97316' : point.nb_commandes > 0 ? '#22c55e' : '#cbd5e1';
  var noted = point.note_interne ? '<div style="position:absolute;top:-2px;right:-2px;width:11px;height:11px;background:#16a34a;border:2px solid #fff;border-radius:50%"></div>' : '';
  var html = '<div style="position:relative">' + anneauxOptionsCarte(point, -8, -5) +
    '<svg width="30" height="42" viewBox="0 0 30 42" style="display:block;position:relative">' +
    '<circle cx="15" cy="15" r="14" fill="none" stroke="' + ring + '" stroke-width="3"/>' +
    '<path d="M15 3C9 3 4 8 4 14c0 8 11 24 11 24s11-16 11-24C26 8 21 3 15 3z" fill="' + cfg.color + '" stroke="#fff" stroke-width="1.5"/>' +
    '<circle cx="15" cy="14" r="7" fill="#fff"/>' +
    '<text x="15" y="17.5" text-anchor="middle" font-size="10" font-weight="700" fill="' + cfg.color + '">' + cfg.letter + '</text>' +
    '</svg>' + noted + '</div>';
  return L.divIcon({ html: html, className: '', iconSize: [30,42], iconAnchor: [15,42], popupAnchor: [0,-38] });
}

// Met à jour les compteurs (par réseau selon le filtre année actif, par année en absolu)
function majCompteursCarte(){
  var pts = _cartePoints || [];
  // Un point passe-t-il le filtre année courant ?
  var passeAnnee = function(p){
    if (_carteToutesAnnees) return true;
    var da = p.derniere_annee;
    var sansAnnee = !da || da < 2019;
    if (sansAnnee) return _carteSansAnnee;
    return !!_carteAnneesFiltre[da];
  };
  // Compteur par réseau : combien de points visibles selon le filtre année
  Object.keys(RESEAUX_CONFIG).forEach(function(k){
    var el = document.getElementById('cnt-' + k);
    if (!el) return;
    el.textContent = pts.filter(function(p){ return p.reseau === k && passeAnnee(p); }).length;
  });
  // Compteur par année : combien de points ont leur dernière commande cette année (absolu)
  var actuelle = new Date().getFullYear();
  for (var y = actuelle; y >= 2019; y--) {
    var el2 = document.getElementById('cnt-annee-' + y);
    if (el2) el2.textContent = pts.filter(function(p){ return p.derniere_annee === y; }).length;
  }
  // Compteur "sans commande / avant 2019"
  var elSans = document.getElementById('cnt-annee-sans');
  if (elSans) elSans.textContent = pts.filter(function(p){ return !p.derniere_annee || p.derniere_annee < 2019; }).length;
  // Compteurs par priorité (absolu)
  ['T1','T2','T3'].forEach(function(pr){
    var el = document.getElementById('cnt-prio-' + pr);
    if (el) el.textContent = pts.filter(function(p){ return p.priorite === pr; }).length;
  });
  var elPrioSans = document.getElementById('cnt-prio-sans');
  if (elPrioSans) elPrioSans.textContent = pts.filter(function(p){ return p.priorite !== 'T1' && p.priorite !== 'T2' && p.priorite !== 'T3'; }).length;
  // Compteurs Privilèges / Avantage (absolu)
  var cntOpt = { tous: pts.length, privileges: 0, avantages: 0, les2: 0 };
  pts.forEach(function(p){ if (p.privileges) cntOpt.privileges++; if (p.avantages) cntOpt.avantages++; if (p.privileges || p.avantages) cntOpt.les2++; });
  Object.keys(cntOpt).forEach(function(k){ var e = document.getElementById('cnt-opt-' + k); if (e) e.textContent = cntOpt[k]; });
}
window.majCompteursCarte = majCompteursCarte;

// Ouvre le popup d'un marqueur, en dézoomant le cluster qui le contient si nécessaire
function ouvrirPopupMarkerCarte(m) {
  if (!m) return;
  if (_carteClusterGroup && typeof _carteClusterGroup.zoomToShowLayer === 'function') {
    _carteClusterGroup.zoomToShowLayer(m, function(){ m.openPopup(); });
  } else { m.openPopup(); }
}
window.ouvrirPopupMarkerCarte = ouvrirPopupMarkerCarte;

function afficherMarkers(recadrer) {
  if (!_carteMap) return;
  majCompteursCarte();
  var q = (document.getElementById('carte-search') || {}).value || '';
  q = q.trim().toLowerCase();

  // Retirer les anciens
  if (_carteClusterGroup) _carteClusterGroup.clearLayers();
  else _carteMarkers.forEach(function(m){ _carteMap.removeLayer(m); });
  _carteMarkers = [];

  var bounds = [];
  _cartePoints.forEach(function(p){
    if (!_carteReseaux[p.reseau]) return;
    // Filtre par année de dernière commande (sauf si "toutes les années")
    if (!_carteToutesAnnees) {
      var da = p.derniere_annee;
      // "Sans année" = aucune commande datée, ou dernière commande avant 2019
      var sansAnnee = !da || da < 2019;
      if (sansAnnee) {
        if (!_carteSansAnnee) return;
      } else if (!_carteAnneesFiltre[da]) {
        return;
      }
    }
    // Filtre par priorité (T1/T2/T3, ou sans priorité)
    var prio = p.priorite;
    if (prio === 'T1' || prio === 'T2' || prio === 'T3') {
      if (!_cartePriorites[prio]) return;
    } else {
      if (!_cartePrioriteSans) return;
    }
    if (!passeOptionsCarte(p)) return;
    if (q && (p.nom + ' ' + (p.ville||'') + ' ' + (p.description||'')).toLowerCase().indexOf(q) < 0) return;
    // Filtre par département (recherche "Ville / CP / département") : basé sur le CP du point
    if (_carteDeptGeo && !pointDansDepartement(p, _carteDeptGeo)) return;
    var marker = L.marker([parseFloat(p.lat), parseFloat(p.lng)], { icon: pinIconCarte(p.reseau, p) });
    marker._pt = p;   // pour retrouver le marqueur d'un distributeur (demande d'info à côté de la carte)
    marker.bindPopup(function(){ return popupCarte(p); }, { maxWidth: 280 });
    marker.on('popupopen', function(e){ wirePopupCarte(e, p); });
    marker.on('popupclose', function(){ effacerCouverture(); });
    if (_carteClusterGroup) _carteClusterGroup.addLayer(marker); else marker.addTo(_carteMap);
    _carteMarkers.push(marker);
    bounds.push([parseFloat(p.lat), parseFloat(p.lng)]);
  });

  // La couche "Autres distributeurs (hors carte)" suit les mêmes filtres (priorité, recherche, département).
  if (_carteHorsCarte) afficherHorsMarkers();

  if (!recadrer) return;

  var info = document.getElementById('carte-nom-result');
  // Recherche par département (via "Ville / CP / département") : on cadre sur les points du département
  if (_carteDeptGeo) {
    var geoInfo = document.getElementById('carte-geo-result');
    if (bounds.length) {
      _carteMap.fitBounds(bounds, { padding: [50, 50], maxZoom: 11, animate: true });
      if (geoInfo) geoInfo.innerHTML = '<span style="color:#16a34a">' + bounds.length + ' distributeur' + (bounds.length>1?'s':'') + ' — département ' + esc(_carteDeptGeo) + '</span>';
    } else {
      cadrerFrance();
      if (geoInfo) geoInfo.innerHTML = '<span style="color:#dc2626">Aucun distributeur dans le département ' + esc(_carteDeptGeo) + '</span>';
    }
    return;
  }
  if (!q) {
    // Recherche vidée : on revient sur la France entière
    if (info) info.innerHTML = '';
    cadrerFrance();
  } else if (bounds.length === 1) {
    // Un seul résultat : on zoome dessus et on ouvre sa fiche
    _carteMap.setView(bounds[0], 13, { animate: true });
    if (_carteMarkers[0]) ouvrirPopupMarkerCarte(_carteMarkers[0]);
    if (info) info.innerHTML = '<span style="color:#16a34a">'+TR("1 distributeur trouvé")+'</span>';
  } else if (bounds.length > 1) {
    // Plusieurs résultats : on cadre sur l'ensemble
    _carteMap.fitBounds(bounds, { padding: [50, 50], maxZoom: 12, animate: true });
    if (info) info.innerHTML = bounds.length + ' distributeurs trouvés';
  } else {
    if (info) info.innerHTML = '<span style="color:#dc2626">'+TR("Aucun résultat")+'</span>';
  }
}
window.afficherMarkers = afficherMarkers;

// Recherche par nom, avec un léger délai pour ne pas recadrer à chaque frappe
var _tmrRechercheNom = null;
function rechercheNom() {
  clearTimeout(_tmrRechercheNom);
  _tmrRechercheNom = setTimeout(function(){ afficherMarkers(true); }, 300);
}
window.rechercheNom = rechercheNom;

// Sélecteur de priorité dans le popup carte (modifiable sans passer par la fiche client)
function prioSelectCarte(p) {
  var libs = { '':'— Aucune priorité —', T1:'T1 — Priorité absolue', T2:'T2 — Priorité moyenne', T3:'T3 — Priorité basse' };
  var opts = ['','T1','T2','T3'].map(function(v){
    return '<option value="' + v + '"' + ((p.priorite||'')===v?' selected':'') + '>' + libs[v] + '</option>';
  }).join('');
  return '<div style="display:flex;align-items:center;gap:6px;margin-bottom:8px">' +
    '<span style="font-size:12px;color:#888;text-transform:uppercase;letter-spacing:.03em">'+TR("Priorité")+'</span>' +
    '<select onchange="sauverPrioriteCarte(' + p.id + ',this.value)" style="flex:1;border:0.5px solid #cfcfca;border-radius:6px;padding:4px 7px;font-size:13px;cursor:pointer">' + opts + '</select>' +
    '</div>';
}

function popupCarte(p) {
  var cfg = RESEAUX_CONFIG[p.reseau] || { label:'?', color:'#888' };
  // Badges en teinte douce (fond pâle + texte foncé + liseré), harmonisés avec le reste de l'interface
  var chip = function(bg, fg, bd, icon, txt, title){
    return '<span' + (title ? ' title="' + _esc(title) + '"' : '') + ' style="display:inline-flex;align-items:center;gap:4px;background:' + bg + ';color:' + fg + ';border:0.5px solid ' + bd + ';padding:2px 8px;border-radius:99px;font-size:12px;font-weight:500;white-space:nowrap">' +
      (icon ? '<i class="ti ' + icon + '" style="font-size:12px"></i>' : '') + txt + '</span>';
  };
  var PRIO = { T1:['#FCEBEB','#791F1F','#F7C1C1','Priorité absolue'], T2:['#FAEEDA','#633806','#FAC775','Priorité moyenne'], T3:['#EAF3DE','#27500A','#C0DD97','Priorité basse'] }[p.priorite];
  var telTxt   = p.tel ? String(p.tel).trim() : '';
  var mobTxt   = p.portable ? String(p.portable).trim() : '';
  var emailTxt = p.email ? String(p.email).trim() : '';
  var adr      = (p.adresse && p.adresse.trim().toLowerCase() !== String(p.nom||'').trim().toLowerCase()) ? p.adresse.trim() : '';
  var cpv      = ((p.cp||'') + ' ' + (p.ville||'')).trim();
  var ligneAdr = [adr, cpv].filter(Boolean).join(', ') + (p.pays && p.pays !== 'France' ? ' — ' + libellePays(p.pays) : '');
  var ico = function(n){ return '<i class="ti ' + n + '" style="font-size:14px;color:#8a8a85;width:16px;flex:0 0 16px"></i>'; };
  var ligne = function(icon, html){ return '<div style="display:flex;align-items:flex-start;gap:6px;line-height:1.45;margin-bottom:3px">' + ico(icon) + '<div style="min-width:0;flex:1">' + html + '</div></div>'; };
  var lien = function(href, txt){ return '<a href="' + href + '" style="color:#2e7cf6;text-decoration:none;word-break:break-all">' + txt + '</a>'; };

  // Case statut : impayés (rouge) > en cours (orange) > à jour (vert) > aucune commande (gris)
  var st = p.impayes > 0 ? ['#FCEBEB','#A32D2D','#791F1F', TR('Impayé' + (p.impayes>1?'s':'')), p.impayes]
    : p.en_cours > 0 ? ['#FAEEDA','#854F0B','#633806', TR('En cours'), p.en_cours]
    : p.nb_commandes > 0 ? ['#EAF3DE','#3B6D11','#27500A', TR('Statut'), TR('À jour')]
    : ['#F1EFE8','#5F5E5A','#444441', TR('Statut'), TR('Aucune')];
  var caseChiffre = function(bg, lc, vc, lib, val){
    return '<div style="background:' + bg + ';border-radius:8px;padding:6px 9px"><div style="font-size:11px;color:' + lc + '">' + lib + '</div><div style="font-size:16px;font-weight:600;color:' + vc + ';line-height:1.3">' + val + '</div></div>';
  };
  var btnSec = 'background:#fff;border:0.5px solid #cfcfca;color:var(--text);border-radius:6px;padding:6px 4px;font-size:12.5px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:4px';
  var lienPied = 'background:none;border:none;padding:3px 2px;font-size:12.5px;cursor:pointer;color:#6b6b66;display:inline-flex;align-items:center;gap:4px';
  var nomJs = _esc(p.nom).replace(/\'/g,"");
  var peutEcrire = typeof canWriteCarte==='function' && canWriteCarte();
  var secondaires = [];
  if (p.nb_commandes > 0) secondaires.push('<button onclick="filtrerParDistrib(\'' + (p.client_id && (p.noms_rattaches||[]).length === 1 ? _esc(p.noms_rattaches[0]).replace(/\'/g,'') : nomJs) + '\')" style="' + btnSec + '"><i class="ti ti-list" style="font-size:13px"></i>' + TR("Commandes") + '</button>');
  secondaires.push(diDockOuvert()
    ? '<button onclick="nouvelleDemandeDepuisCarte(' + (p.client_id||'null') + ',\'' + nomJs + '\',' + p.id + ')" style="' + btnSec + ';background:#E6F4EA;border-color:#9BD3AE;color:#15803d;font-weight:600"><i class="ti ti-circle-plus" style="font-size:13px"></i>' + TR("Ajouter à la demande") + '</button>'
    : '<button onclick="nouvelleDemandeDepuisCarte(' + (p.client_id||'null') + ',\'' + nomJs + '\',' + p.id + ')" style="' + btnSec + '"><i class="ti ti-message-plus" style="font-size:13px"></i>' + TR("Demande d'info") + '</button>');

  return '<div style="width:272px;font-size:13.5px">' +
    // En-tête : réseau + nom, priorité à droite
    '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">' +
      '<div style="min-width:0"><div style="font-size:12px;font-weight:500;color:' + cfg.color + '">' + labelReseauTraduit(p.reseau, cfg.label) + '</div>' +
      '<div style="font-weight:600;font-size:16px;line-height:1.3;margin-top:1px">' + _esc(p.nom) + '</div></div>' +
      (PRIO ? chip(PRIO[0], PRIO[1], PRIO[2], 'ti-flag', p.priorite, p.priorite + ' — ' + TR(PRIO[3])) : '') +
    '</div>' +
    // Options
    ((p.privileges || p.avantages) ? '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:7px">' +
      (p.privileges ? chip('#FCEBEB','#791F1F','#F7C1C1','ti-crown',TR('Privilèges')) : '') +
      (p.avantages  ? chip('#FAEEDA','#633806','#FAC775','ti-gift',TR('Avantage')) : '') + '</div>' : '') +
    // Coordonnées
    '<div style="border-top:0.5px solid var(--border);margin-top:9px;padding-top:8px">' +
      (ligneAdr ? ligne('ti-map-pin', '<span style="color:#55554f">' + _esc(ligneAdr) + '</span>') : '') +
      (telTxt ? ligne('ti-phone', lien('tel:' + telTxt.replace(/[^0-9+]/g,''), _esc(fmtTel(telTxt)))) : '') +
      (mobTxt ? ligne('ti-device-mobile', lien('tel:' + mobTxt.replace(/[^0-9+]/g,''), _esc(fmtTel(mobTxt)))) : '') +
      (emailTxt ? ligne('ti-mail', mailsListe(emailTxt).length ? mailsListe(emailTxt).map(function(m){ return lien('mailto:' + _esc(m), _esc(m)); }).join('<br>') : _esc(emailTxt)) : '') +
    '</div>' +
    // Chiffres
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:7px;margin:9px 0 8px">' +
      caseChiffre('#F1EFE8','#5F5E5A','var(--text)', TR('Commandes') + ' ' + _carteAnnee, p.nb_commandes || 0) +
      caseChiffre(st[0], st[1], st[2], st[3], st[4]) +
    '</div>' +
    ((p.abs_retour||0) > 3 ? '<div style="background:#FCEBEB;color:#791F1F;border-radius:6px;padding:5px 8px;font-size:12px;margin-bottom:7px"><i class="ti ti-alert-triangle" style="font-size:12px"></i> ' + p.abs_retour + ' ' + TR("demandes sans retour (distributeur peu réactif)") + '</div>' : '') +
    (p.zone_chalandise ? '<div style="font-size:12px;color:#55554f;margin-bottom:5px;display:flex;gap:5px"><i class="ti ti-map-2" style="font-size:13px;color:#8a8a85"></i><span>' + TR('Couvre') + ' ' + _esc(p.zone_chalandise) + (p.rayon_km ? ' — ' + TR('rayon') + ' ' + _esc(String(p.rayon_km)) + ' km' : '') + '</span></div>' : '') +
    (p.note_interne ? '<div style="font-size:12px;color:#55554f;margin-bottom:5px;display:flex;gap:5px"><i class="ti ti-note" style="font-size:13px;color:#8a8a85"></i><span style="font-style:italic">' + _esc(p.note_interne) + '</span></div>' : '') +
    (p.lien_type === 'nom' ? ((p.noms_rattaches||[]).length ? '<details style="font-size:11.5px;color:#8a8a85;margin-bottom:5px"><summary style="cursor:pointer;list-style-position:inside">' + TR('Rapproché par nom') + ' (' + (p.noms_rattaches||[]).length + ')</summary><div style="max-height:90px;overflow:auto;margin-top:3px">' + _esc((p.noms_rattaches||[]).join(', ')) + '</div></details>' : '')
      : p.lien_type !== 'client' ? '<div style="font-size:11.5px;color:#b45309;margin-bottom:5px"><i class="ti ti-link-off" style="font-size:12px"></i> ' + TR("Point non relié à une fiche client — aucune commande affichée. Reliez-le via « Rattacher ».") + '</div>' : '') +
    (!p.client_id ? '<button onclick="carteCreerFiche(' + p.id + ')" style="width:100%;background:#fff7ed;color:#9a3412;border:0.5px solid #fdba74;border-radius:6px;padding:6px 0;font-size:12.5px;cursor:pointer;margin-bottom:6px"><i class="ti ti-user-plus"></i> ' + TR("Créer la fiche distributeur (pour les demandes d'info)") + '</button>' : '') +
    // Actions : une principale, deux secondaires, pied discret
    '<div style="margin-top:8px">' +
      (p.client_id ? '<button onclick="ouvrirFicheDistrib(' + p.client_id + ')" style="width:100%;background:#16a34a;color:#fff;border:none;border-radius:6px;padding:7px 0;font-size:13px;font-weight:500;cursor:pointer;margin-bottom:6px"><i class="ti ti-user"></i> ' + TR("Voir la fiche complète") + '</button>' : '') +
      '<div style="display:grid;grid-template-columns:' + (secondaires.length > 1 ? '1fr 1fr' : '1fr') + ';gap:6px">' + secondaires.join('') + '</div>' +
    '</div>' +
    '<div style="display:flex;align-items:center;gap:10px;border-top:0.5px solid var(--border);margin-top:9px;padding-top:6px">' +
      '<button onclick="copierInfosCarte(' + p.id + ',this)" style="' + lienPied + '"><i class="ti ti-copy" style="font-size:13px"></i>' + TR("Copier") + '</button>' +
      (peutEcrire ? '<button onclick="modalPointCarte(' + p.id + ')" style="' + lienPied + '"><i class="ti ti-edit" style="font-size:13px"></i>' + TR("Modifier") + '</button>' +
        '<button onclick="supprimerPointCarte(' + p.id + ')" title="' + TR('Supprimer') + '" style="' + lienPied + ';margin-left:auto;color:#dc2626"><i class="ti ti-trash" style="font-size:14px"></i></button>' : '') +
    '</div>' +
    '</div>';
}

function wirePopupCarte(e, p) { dessinerCouverture(p); }

// Copie dans le presse-papiers les coordonnées du distributeur affiché (nom, adresse, téléphone(s), e-mail)
async function copierInfosCarte(id, btn){
  var p = (_cartePoints || []).find(function(x){ return x.id === id; });
  if (!p) return;
  var nom = String(p.nom || '').trim();
  var adr = (p.adresse && p.adresse.trim().toLowerCase() !== nom.toLowerCase()) ? p.adresse.trim() : '';
  var cpv = [p.cp, p.ville].filter(Boolean).join(' ').trim();
  var lignes = [nom, adr, cpv, (p.pays && p.pays !== 'France') ? p.pays : '',
    p.tel ? TR('Tél.') + ' ' + fmtTel(String(p.tel).trim()) : '',
    p.portable ? TR('Mob.') + ' ' + fmtTel(String(p.portable).trim()) : '',
    p.email ? String(p.email).trim() : ''].filter(Boolean);
  var texte = lignes.join('\n');
  var ok = false;
  try { await navigator.clipboard.writeText(texte); ok = true; }
  catch (_) {
    var ta = document.createElement('textarea'); ta.value = texte; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch (__) {}
    document.body.removeChild(ta);
  }
  if (ok) {
    if (btn) { var h = btn.innerHTML, c0 = btn.style.color; btn.innerHTML = '<i class="ti ti-check" style="font-size:13px"></i>' + TR('Copié'); btn.style.color = '#16a34a';
      setTimeout(function(){ btn.innerHTML = h; btn.style.color = c0; }, 1500); }
    if (typeof toast === 'function') toast(TR('Coordonnées copiées'), 'ti-copy');
  } else alert(texte);
}
window.copierInfosCarte = copierInfosCarte;

// ── Couverture géographique d'un distributeur (départements colorés + rayon) ──
var _carteCouvertureLayer = null;   // couche des overlays de couverture (départements + cercle)
var _departementsGeoP = null;       // promesse de chargement du fond de départements (une seule fois)
var _departementsIdx = null;        // index code -> feature GeoJSON

function chargerDepartementsGeo() {
  if (_departementsGeoP) return _departementsGeoP;
  var url = 'https://cdn.jsdelivr.net/gh/gregoiredavid/france-geojson@master/departements-version-simplifiee.geojson';
  _departementsGeoP = fetch(url).then(function(r){ return r.json(); }).then(function(geo){
    _departementsIdx = {};
    (geo.features||[]).forEach(function(f){ if (f.properties && f.properties.code) _departementsIdx[String(f.properties.code).toUpperCase()] = f; });
    return _departementsIdx;
  }).catch(function(e){ _departementsGeoP = null; return null; });
  return _departementsGeoP;
}

// Surlignage du contour d'un département lors d'une recherche par n° de département
var _carteDeptSearchLayer = null;
function retirerDepartement() {
  if (_carteDeptSearchLayer && _carteMap) { _carteMap.removeLayer(_carteDeptSearchLayer); }
  _carteDeptSearchLayer = null;
}
function surlignerDepartement(dep) {
  if (!_carteMap || !dep) return;
  chargerDepartementsGeo().then(function(idx){
    if (!idx) return;
    var feat = idx[String(dep).toUpperCase()];
    if (!feat) return;
    retirerDepartement();
    _carteDeptSearchLayer = L.geoJSON(feat, {
      interactive: false,
      style: function(){ return { color:'#2e7cf6', weight:2, opacity:0.9, fillColor:'#2e7cf6', fillOpacity:0.12, dashArray:'5 3' }; }
    }).addTo(_carteMap);
    try { _carteDeptSearchLayer.bringToBack(); } catch(e){}
    try { _carteMap.fitBounds(_carteDeptSearchLayer.getBounds(), { padding:[30,30] }); } catch(e){}
  });
}
window.surlignerDepartement = surlignerDepartement;
window.retirerDepartement = retirerDepartement;

// Extrait les codes départements d'un texte libre ("84, 30, 13" ou "Vaucluse, Gard"…)
function parseDepartements(txt) {
  if (!txt) return [];
  var codes = [];
  // Corse : 2A / 2B
  var corse = txt.toUpperCase().match(/\b2[AB]\b/g);
  if (corse) corse.forEach(function(c){ codes.push(c); });
  // Codes numériques : DOM (971-976) puis départements 2 chiffres (avec 0 ajouté si 1 chiffre)
  var nums = txt.match(/\b\d{1,3}\b/g) || [];
  nums.forEach(function(n){
    if (n.length === 3) { if (/^97[1-6]$/.test(n)) codes.push(n); }
    else { var c = n.length === 1 ? '0' + n : n; if (parseInt(c,10) >= 1 && parseInt(c,10) <= 95) codes.push(c); }
  });
  return [...new Set(codes)];
}

function effacerCouverture() {
  if (_carteCouvertureLayer && _carteMap) { _carteMap.removeLayer(_carteCouvertureLayer); }
  _carteCouvertureLayer = null;
}

function dessinerCouverture(p) {
  effacerCouverture();
  if (!_carteMap || !p) return;
  var cfg = (typeof RESEAUX_CONFIG !== 'undefined' && RESEAUX_CONFIG[p.reseau]) || { color: '#2e7cf6' };
  var couleur = cfg.color || '#2e7cf6';
  var layer = L.layerGroup();
  // 1) Rayon en km
  if (p.rayon_km && parseFloat(p.rayon_km) > 0 && p.lat && p.lng) {
    L.circle([parseFloat(p.lat), parseFloat(p.lng)], {
      radius: parseFloat(p.rayon_km) * 1000,
      color: couleur, weight: 1.5, fillColor: couleur, fillOpacity: 0.10
    }).addTo(layer);
  }
  layer.addTo(_carteMap);
  _carteCouvertureLayer = layer;
  // 2) Départements colorés (fond chargé à la demande)
  var codes = parseDepartements(p.zone_chalandise);
  if (codes.length) {
    chargerDepartementsGeo().then(function(idx){
      if (!idx || _carteCouvertureLayer !== layer) return; // popup fermé/point changé entre-temps
      codes.forEach(function(code){
        var f = idx[code];
        if (!f) return;
        L.geoJSON(f, { style: { color: couleur, weight: 1.5, fillColor: couleur, fillOpacity: 0.22 } })
          .bindTooltip('Dép. ' + code + (f.properties && f.properties.nom ? ' — ' + f.properties.nom : ''), { sticky: true })
          .addTo(layer);
      });
    });
  }
}
window.dessinerCouverture = dessinerCouverture;
window.effacerCouverture = effacerCouverture;

// Ouvre la fiche client complète depuis un point de la carte
function ouvrirFicheDistrib(clientId){
  if (!clientId) return;
  // Mémorise la carte telle qu'elle est (cadrage, recherches, distributeur ouvert) pour « Retour à la carte »
  try {
    var champs = {};
    document.querySelectorAll('#carte-wrap input[id], #carte-wrap select[id]').forEach(function(el){
      if (/^(pc-|di-)/.test(el.id)) return;
      champs[el.id] = (el.type === 'checkbox' || el.type === 'radio') ? { c: el.checked } : { v: el.value };
    });
    var pop = _carteMap && _carteMap._popup && _carteMap._popup._source && _carteMap._popup._source._pt;
    window._CARTE_RETOUR = { clientId: clientId, centre: _carteMap ? _carteMap.getCenter() : null, zoom: _carteMap ? _carteMap.getZoom() : null,
      champs: champs, pointId: pop ? pop.id : null, toutesAnnees: !!window._carteToutesAnnees };
  } catch (_) { window._CARTE_RETOUR = { clientId: clientId }; }
  if (_carteMap) _carteMap.closePopup();
  setView('client', { clientId: clientId });
}
// Retour à la carte depuis la fiche : même cadrage, mêmes recherches et filtres, distributeur rouvert
function retourCarte(){
  var st = window._CARTE_RETOUR; if (!st) { setView('carte'); return; }
  window._carteVueRestauree = (st.centre && st.zoom != null) ? { centre: st.centre, zoom: st.zoom } : null;
  _cartePoints = null;
  setView('carte');
  window._CARTE_RETOUR = st;   // setView('carte') le conserve ; effacé une fois la carte restaurée
  var essais = 0;
  var minuteur = setInterval(function(){
    essais++;
    if (!_carteMap || !Array.isArray(_cartePoints) || !(_carteMarkers || []).length) { if (essais > 60) { clearInterval(minuteur); window._carteVueRestauree = null; } return; }
    clearInterval(minuteur);
    Object.keys(st.champs || {}).forEach(function(id){
      var el = document.getElementById(id), v = st.champs[id]; if (!el) return;
      if ('c' in v) el.checked = v.c; else el.value = v.v;
    });
    var q = (document.getElementById('carte-search') || {}).value, g = (document.getElementById('carte-geo') || {}).value;
    try { if (q) rechercheNom(); } catch (_) {}
    try { if (g) rechercheGeo(); } catch (_) {}
    setTimeout(function(){
      if (st.centre && st.zoom != null) _carteMap.setView(st.centre, st.zoom, { animate: false });
      setTimeout(function(){ window._carteVueRestauree = null; }, 800);
      if (st.pointId) {
        var m = (_carteMarkers || []).find(function(x){ return x._pt && x._pt.id === st.pointId; });
        if (m) setTimeout(function(){ if (_carteClusterGroup && _carteClusterGroup.getVisibleParent && _carteClusterGroup.getVisibleParent(m) !== m) ouvrirPopupMarkerCarte(m); else m.openPopup(); }, 250);
      }
      window._CARTE_RETOUR = null;
    }, (q || g) ? 1100 : 1000);
  }, 150);
}
window.retourCarte = retourCarte;
window.ouvrirFicheDistrib = ouvrirFicheDistrib;
// Depuis la carte : créer une demande d'info pour ce distributeur (client qui a appelé)
function nouvelleDemandeDepuisCarte(clientId, nom, pointId){
  if (_carteMap) _carteMap.closePopup();
  var pt = pointId ? (_cartePoints || []).find(function(x){ return x.id === pointId; }) : null;
  // Demande déjà ouverte à côté de la carte : ce distributeur y est ajouté (principal, 2e ou Privilèges / Avantage)
  if (diDockOuvert()) { diDockAjouterDistrib(clientId, nom, pt); return; }
  diDockOuvrir(clientId || null, nom || '', null);
}

// ══════════════════════════════════════════════════════════════════
// DEMANDE D'INFO À CÔTÉ DE LA CARTE
// La fenêtre de demande s'ouvre dans un panneau entre les filtres et la carte (la carte se réduit).
//  • Depuis la carte : « Demande d'info » ouvre le panneau ; ensuite le même bouton devient
//    « Ajouter à la demande » : le distributeur cliqué remplit le distributeur principal, puis le
//    2e distributeur ou le Privilèges / Avantage si ces cases sont cochées.
//  • Depuis Demandes d'infos : « Nouvelle demande » ouvre la carte avec ce panneau ; chaque
//    distributeur saisi ou choisi dans la liste est centré sur la carte.
//  • À la fermeture (Annuler, ✕, ou enregistrement), on revient à la vue d'origine.
// ══════════════════════════════════════════════════════════════════
var _diDockOrigine = null;
function diDockOuvert(){ var d = document.getElementById('di-dock'); return !!(d && d.style.display !== 'none' && d.innerHTML.trim()); }
window.diDockOuvert = diDockOuvert;
function diDockAfficher(on){
  var d = document.getElementById('di-dock'); if (!d) return;
  if (on) {
    d.style.cssText = 'display:flex;flex:0 0 clamp(400px, 46%, 640px);height:100%;overflow:hidden;border-right:0.5px solid var(--border);background:var(--bg)';
  } else { d.style.cssText = 'display:none'; d.innerHTML = ''; }
  if (_carteMap) setTimeout(function(){ try { _carteMap.invalidateSize(); } catch(e){} }, 60);
}
window.diDockAfficher = diDockAfficher;
// Ouvre la demande dans le panneau (depuis la carte, ou depuis Demandes d'infos → bascule sur la carte)
function diDockOuvrir(clientId, nom, origine, apres){
  _diDockOrigine = origine || null;
  var lancer = function(){
    if (!document.getElementById('di-dock')) { setTimeout(lancer, 150); return; }
    window._diVersDock = true;
    Promise.resolve(modalDemande(clientId || null, nom || '')).then(function(){
      window._diVersDock = false;
      if (typeof apres === 'function') { try { apres(); } catch(e){} }
      if (clientId || nom) setTimeout(function(){ diCarteCentrer(clientId, nom); }, 400);
    });
  };
  if (STATE.view !== 'carte') { setView('carte'); setTimeout(lancer, 700); } else lancer();
}
window.diDockOuvrir = diDockOuvrir;
function diDockFermer(){
  if (_carteMap) { try { _carteMap.closePopup(); } catch(e){} }
  diDockAfficher(false);
  if (_diCarteSurbrillance && _carteMap) { try { _carteMap.removeLayer(_diCarteSurbrillance); } catch(e){} _diCarteSurbrillance = null; }
  if (_diDockOrigine === 'demandes') { _diDockOrigine = null; setView('demandes'); }
}
window.diDockFermer = diDockFermer;
// Depuis Demandes d'infos (bouton « Nouvelle demande »)
function diNouvelleDemandeCarte(){
  if (typeof hasAccess === 'function' && !hasAccess('carte')) { modalDemande(); return; }
  diDockOuvrir(null, '', 'demandes');
}
window.diNouvelleDemandeCarte = diNouvelleDemandeCarte;

// Centre la carte sur un distributeur (par fiche, sinon par nom) et ouvre sa bulle
var _diCarteSurbrillance = null;
function diCarteCentrer(clientId, nom){
  if (!_carteMap || !diDockOuvert()) return;
  var key = function(s){ return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };
  var pts = _cartePoints || [];
  var p = clientId ? pts.find(function(x){ return String(x.client_id) === String(clientId); }) : null;
  if (!p && nom) { var k = key(nom); p = pts.find(function(x){ return key(x.nom) === k; }); }
  if (!p || p.lat == null || p.lng == null) return false;
  var m = (_carteMarkers || []).find(function(x){ return x._pt && x._pt.id === p.id; });
  if (m) { ouvrirPopupMarkerCarte(m); return true; }
  // Point masqué par les filtres : on centre quand même, avec un repère
  var ll = [parseFloat(p.lat), parseFloat(p.lng)];
  _carteMap.setView(ll, 12, { animate: true });
  if (_diCarteSurbrillance) { try { _carteMap.removeLayer(_diCarteSurbrillance); } catch(e){} }
  _diCarteSurbrillance = L.circleMarker(ll, { radius: 16, color: '#16a34a', weight: 3, fillOpacity: 0.15 }).addTo(_carteMap)
    .bindTooltip(_esc(p.nom) + ' — ' + TR('masqué par les filtres'), { permanent: true, direction: 'top' });
  return true;
}
window.diCarteCentrer = diCarteCentrer;

// Ajoute le distributeur cliqué sur la carte à la demande ouverte dans le panneau
function diDockAjouterDistrib(clientId, nom, pt){
  var fiche = clientId ? (window._clientsCache || []).find(function(c){ return String(c.id) === String(clientId); }) : null;
  var nomF = (fiche && fiche.nom) || nom || '';
  var principal = document.getElementById('di-distrib');
  if (!principal) return;
  var o3 = document.getElementById('di-opt3'), o2 = document.getElementById('di-opt2');
  var estOption = !!(pt && (pt.privileges || pt.avantages)) || !!(fiche && (fiche.privileges || fiche.avantages));
  // 1) distributeur principal vide → principal
  if (!principal.value.trim()) {
    principal.value = nomF; diDistribChange(nomF);
    if (clientId) { var h = document.getElementById('di-client-id'); if (h) h.value = clientId; }
    toast(TR('Distributeur principal') + ' : ' + nomF, 'ti-check', 'var(--success)'); return;
  }
  if (clientId && String(clientId) === String(gv('di-client-id'))) { toast(TR('Déjà choisi comme distributeur principal'), 'ti-info-circle'); return; }
  // 2) case Privilèges / Avantage cochée, vide, et distributeur concerné → 3e
  if (o2 && o2.checked && !gv('di-client2-id') && estOption && clientId) {
    var sel = document.getElementById('di-distrib2');
    if (sel) {
      var opt = Array.from(sel.options).find(function(x){ return String(x.value) === String(clientId); });
      if (!opt) { opt = document.createElement('option'); opt.value = clientId; opt.setAttribute('data-nom', nomF); opt.textContent = nomF; sel.appendChild(opt); }
      sel.value = String(clientId); diDistrib2Change();
      toast(TR('Distributeur Privilèges / Avantage') + ' : ' + nomF, 'ti-check', 'var(--success)'); return;
    }
  }
  // 3) case 2e distributeur cochée et vide → 2e
  if (o3 && o3.checked && !gv('di-distrib3').trim()) {
    var i3 = document.getElementById('di-distrib3'); i3.value = nomF; diDistrib3Change(nomF);
    if (clientId) { var h3 = document.getElementById('di-client3-id'); if (h3) h3.value = clientId; }
    toast(TR('2e distributeur') + ' : ' + nomF, 'ti-check', 'var(--success)'); return;
  }
  if (o2 && o2.checked && !gv('di-client2-id') && !estOption) {
    toast(TR('Ce distributeur n’est ni Privilèges ni Avantage : cochez « 2e distributeur » pour l’ajouter'), 'ti-alert-triangle', 'var(--warning)'); return;
  }
  toast(TR('Cochez « 2e distributeur » ou « 3e distributeur Privilèges / Avantage » dans la demande pour ajouter ce distributeur'), 'ti-info-circle', 'var(--warning)');
}
window.diDockAjouterDistrib = diDockAjouterDistrib;
window.nouvelleDemandeDepuisCarte = nouvelleDemandeDepuisCarte;

function filtrerParDistrib(nom) {
  if (typeof STATE !== 'undefined') STATE.view = 'commandes';
  if (typeof CMD_FILTERS !== 'undefined') CMD_FILTERS.distributeur = nom;
  if (typeof render === 'function') render();
}
window.filtrerParDistrib = filtrerParDistrib;

function sauverNoteCarte(id) {
  var ta = document.getElementById('carte-note-' + id);
  if (!ta) return;
  var note = ta.value;
  fetch('/api/carte/points/' + id + '/note', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: note })
  }).then(function(r){ return r.json(); }).then(function(){
    var pt = _cartePoints.find(function(x){ return x.id === id; });
    if (pt) pt.note_interne = note;
    afficherMarkers();
    if (typeof toast === 'function') toast(TR('Note enregistrée'), 'ti-check', 'var(--success)');
  }).catch(function(e){ alert(TR('Erreur : ') + e.message); });
}
window.sauverNoteCarte = sauverNoteCarte;

function sauverCouvertureCarte(id) {
  var ta = document.getElementById('carte-zone-' + id);
  var ra = document.getElementById('carte-rayon-' + id);
  if (!ta) return;
  var zone = ta.value;
  var rayon = ra && ra.value !== '' ? parseFloat(ra.value) : null;
  fetch('/api/carte/points/' + id + '/zone', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zone: zone, rayon_km: rayon })
  }).then(function(r){ return r.json(); }).then(function(){
    var pt = _cartePoints.find(function(x){ return x.id === id; });
    if (pt) { pt.zone_chalandise = zone; pt.rayon_km = (rayon && rayon > 0) ? rayon : null; if (typeof dessinerCouverture === 'function') dessinerCouverture(pt); }
    if (typeof toast === 'function') toast(TR('Couverture enregistrée'), 'ti-map-2', 'var(--success)');
  }).catch(function(e){ alert(TR('Erreur : ') + e.message); });
}
window.sauverCouvertureCarte = sauverCouvertureCarte;

// Enregistre la priorité depuis le popup carte → met à jour la fiche client (répercussion
// automatique dans Clients / distributeurs, et inversement au rechargement de la carte).
function sauverPrioriteCarte(id, prio) {
  fetch('/api/carte/points/' + id + '/priorite', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ priorite: prio || null })
  }).then(function(r){ return r.json(); }).then(function(res){
    if (res && res.error) { alert(res.error); return; }
    var pt = _cartePoints.find(function(x){ return x.id === id; });
    if (pt) pt.priorite = prio || null;
    afficherMarkers();
    if (typeof toast === 'function') toast(TR('Priorité mise à jour'), 'ti-flag', 'var(--success)');
  }).catch(function(e){ alert(TR('Erreur : ') + e.message); });
}
window.sauverPrioriteCarte = sauverPrioriteCarte;

// ── Distributeurs "hors carte" (présents dans Clients/distributeurs, pas sur la carte) ──
function basculerHorsCarte(actif) {
  _carteHorsCarte = !!actif;
  if (!actif) { (_carteHorsMarkers || []).forEach(function(m){ if (_carteMap) _carteMap.removeLayer(m); }); _carteHorsMarkers = []; return; }
  if (_carteHorsPoints.length) { afficherHorsMarkers(); return; }
  var info = document.getElementById('carte-nom-result');
  if (info) info.innerHTML = '<span style="color:#666">'+TR("Chargement des distributeurs hors carte…")+'</span>';
  fetch('/api/carte/hors-carte').then(function(r){ return r.json(); }).then(function(rows){
    _carteHorsPoints = Array.isArray(rows) ? rows : [];
    afficherHorsMarkers();
    if (info) info.innerHTML = _carteHorsPoints.length
      ? '<span style="color:#16a34a">' + _carteHorsPoints.length + ' distributeur(s) hors carte affiché(s)</span>'
      : '<span style="color:#b45309">'+TR("Aucun distributeur hors carte géocodé pour l'instant.")+'</span>';
  }).catch(function(e){ if (info) info.innerHTML = '<span style="color:#dc2626">Erreur : ' + esc(e.message) + '</span>'; });
}
window.basculerHorsCarte = basculerHorsCarte;

function afficherHorsMarkers() {
  (_carteHorsMarkers || []).forEach(function(m){ if (_carteMap) _carteMap.removeLayer(m); });
  _carteHorsMarkers = [];
  if (!_carteMap || !_carteHorsCarte) return;
  var q = ((document.getElementById('carte-search') || {}).value || '').trim().toLowerCase();
  var iconAutres = L.divIcon({
    html: '<img src="/img/reseaux/inconnu.png" width="30" height="30" style="display:block;filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))">',
    className: '', iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -15]
  });
  _carteHorsPoints.forEach(function(c){
    if (c.lat == null || c.lng == null) return;
    // Mêmes filtres que les points de la carte : priorité (T1/T2/T3 ou sans), recherche, département.
    var prio = c.priorite;
    if (prio === 'T1' || prio === 'T2' || prio === 'T3') { if (!_cartePriorites[prio]) return; }
    else { if (!_cartePrioriteSans) return; }
    if (!passeOptionsCarte(c)) return;
    if (q && ((c.nom||'') + ' ' + (c.ville||'') + ' ' + (c.adresse||'')).toLowerCase().indexOf(q) < 0) return;
    if (_carteDeptGeo && !pointDansDepartement(c, _carteDeptGeo)) return;
    var m = L.marker([parseFloat(c.lat), parseFloat(c.lng)], { icon: iconAutres });
    m.bindPopup(popupHorsCarte(c), { maxWidth: 260 });
    m.addTo(_carteMap); _carteHorsMarkers.push(m);
  });
}
function popupHorsCarte(c) {
  return '<div style="width:230px;font-size:14px">' +
    '<div style="font-weight:700;font-size:15px;margin-bottom:4px">' + _esc(c.nom) + ' <span style="font-size:11px;color:#888;font-weight:600">(hors carte)</span></div>' +
    '<div style="color:#666;line-height:1.5;margin-bottom:8px">' +
      ((c.adresse && c.adresse.trim().toLowerCase() !== String(c.nom||'').trim().toLowerCase()) ? _esc(c.adresse) + '<br>' : '') +
      ((c.cp || c.ville) ? _esc((c.cp||'') + ' ' + (c.ville||'')) : '') + '</div>' +
    '<button onclick="ajouterDistributeurCarte(' + c.id + ',\'' + String(c.nom||'').replace(/'/g,'&#39;') + '\')" style="width:100%;background:#2e7cf6;color:#fff;border:none;border-radius:6px;padding:6px 0;font-size:13px;cursor:pointer;margin-bottom:6px"><i class="ti ti-map-pin-plus"></i> '+TR("Ajouter à la carte")+'</button>' +
    (typeof canWriteCarte==='function' && canWriteCarte() ? '<button onclick="passerParticulierCarte(' + c.id + ',\'' + String(c.nom||'').replace(/'/g,'&#39;') + '\',this)" style="width:100%;background:#d97706;color:#fff;border:none;border-radius:6px;padding:6px 0;font-size:13px;cursor:pointer;margin-bottom:6px"><i class="ti ti-user"></i> '+TR("Passer en particulier")+'</button>' : '') +
    '<button onclick="ouvrirFicheDistrib(' + c.id + ')" style="width:100%;background:#16a34a;color:#fff;border:none;border-radius:6px;padding:6px 0;font-size:13px;cursor:pointer">'+TR("Voir la fiche →")+'</button>' +
    '</div>';
}
// Passe une fiche "hors carte" directement en Particulier (la retire de la carte), sans ouvrir la fiche.
async function passerParticulierCarte(id, nom, btn) {
  var libelle = String(nom || '').replace(/&#39;/g, "'");
  if (!confirm(libelle + ' → ' + TR('passer en Particulier ? La fiche sera retirée de la carte.'))) return;
  if (btn) { btn.disabled = true; btn.style.opacity = '.6'; }
  try {
    await API.setClientType(id, 'Particulier');
    _carteHorsPoints = (_carteHorsPoints || []).filter(function(p){ return p.id !== id; });
    if (_carteMap && typeof _carteMap.closePopup === 'function') _carteMap.closePopup();
    afficherHorsMarkers();
    var info = document.getElementById('carte-nom-result');
    if (info) info.innerHTML = '<span style="color:#16a34a">' + _esc(libelle) + TR(' — passé en Particulier, retiré de la carte.') + '</span>';
    if (typeof toast === 'function') toast(TR('Fiche passée en Particulier'), 'ti-user', 'var(--success)');
  } catch (e) {
    if (btn) { btn.disabled = false; btn.style.opacity = ''; }
    alert('Erreur : ' + e.message);
  }
}
window.passerParticulierCarte = passerParticulierCarte;
window.afficherHorsMarkers = afficherHorsMarkers;

// ── Filtre strict "département couvert" ──
function setDeptFiltre(v) {
  var s = String(v || '').toUpperCase().replace(/[^0-9AB]/g, '');
  if (/^\d$/.test(s)) s = '0' + s;            // "5" -> "05"
  _carteDeptFiltre = s;
  afficherMarkers(true);
}
window.setDeptFiltre = setDeptFiltre;

// ── Bouton "Géocoder" : enrichissement VosFactures + positionnement des adresses manquantes ──
async function lancerGeocodageCarte() {
  if (!confirm(TR('Positionner les distributeurs dont l\'adresse est renseignée ?\n\nÉtapes : complément d\'adresse depuis VosFactures, puis géocodage par code postal. Cela peut prendre quelques minutes.'))) return;
  var info = document.getElementById('carte-nom-result');
  var setInfo = function(t, col) { if (info) info.innerHTML = '<span style="color:' + (col || '#666') + '">' + t + '</span>'; };
  try {
    setInfo('Complément des adresses depuis VosFactures…');
    for (var i = 0; i < 12; i++) { var e = await fetch('/api/admin/enrichir-adresses-vf?limit=80', { method: 'POST' }).then(function(r){ return r.json(); }); if (!e || (e.traites || 0) < 80) break; }
    var tot = 0;
    for (var j = 0; j < 60; j++) {
      var r = await fetch('/api/admin/geocoder-hors-carte?limit=15', { method: 'POST' }).then(function(r){ return r.json(); });
      tot += (r.geocodes || 0);
      setInfo('Géocodage en cours… ' + tot + ' positionné(s), ' + (r.restants || 0) + ' restant(s)');
      if (!r.restants || r.restants <= 0) break;
    }
    setInfo('Terminé : ' + tot + ' distributeur(s) positionné(s).', '#16a34a');
    _carteHorsPoints = [];
    if (_carteHorsCarte) basculerHorsCarte(true); // recharge les points hors carte affichés
    if (typeof toast === 'function') toast(TR('Géocodage terminé (') + tot + ')', 'ti-map-pin', 'var(--success)');
  } catch (e) { setInfo('Erreur : ' + esc(e.message), '#dc2626'); }
}
window.lancerGeocodageCarte = lancerGeocodageCarte;

// ── Recaler les points sur leur adresse exacte (Base Adresse Nationale) ──
// Aperçu d'abord : rien n'est modifié tant qu'on ne clique pas sur « Recaler la sélection ».
var _recalEcarts = [];
function fermerRecalage(){ var m = document.getElementById('modal-recalage'); if (m) m.remove(); }
window.fermerRecalage = fermerRecalage;
async function ouvrirRecalageAdresses() {
  fermerRecalage();
  var div = document.createElement('div');
  div.id = 'modal-recalage';
  div.innerHTML =
    '<div style="position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9998;display:flex;align-items:center;justify-content:center" onclick="if(event.target===this)fermerRecalage()">' +
      '<div style="background:#fff;border-radius:12px;width:900px;max-width:95vw;height:86vh;display:flex;flex-direction:column" onclick="event.stopPropagation()">' +
        '<div style="padding:18px 22px 12px;border-bottom:0.5px solid var(--border)">' +
          '<h3 style="margin:0 0 4px;font-size:17px">' + TR("Recaler les points sur leur adresse") + '</h3>' +
          '<div style="font-size:13px;color:var(--text2)">' + TR("Chaque adresse est recherchée dans la Base Adresse Nationale. Sont listés les points situés à plus de 300 m de leur adresse (souvent placés au centre de la commune). Rien n’est modifié avant validation.") + '</div>' +
          '<div id="recal-stats" style="font-size:13px;color:var(--text3);margin-top:8px">' + TR("Analyse des adresses en cours… (1 à 2 minutes)") + '</div>' +
        '</div>' +
        '<div id="recal-liste" style="flex:1;overflow:auto;padding:10px 22px"></div>' +
        '<div style="padding:14px 22px;border-top:0.5px solid var(--border);display:flex;gap:8px;justify-content:flex-end;align-items:center">' +
          '<label style="font-size:13px;margin-right:auto;display:flex;gap:6px;align-items:center"><input type="checkbox" id="recal-tout" checked onchange="document.querySelectorAll(\'.recal-cb\').forEach(function(c){c.checked=this.checked}.bind(this))"> ' + TR("Tout cocher") + '</label>' +
          '<button class="btn" onclick="fermerRecalage()">' + TR("Fermer") + '</button>' +
          '<button class="btn primary" id="recal-go" disabled onclick="appliquerRecalage(this)"><i class="ti ti-current-location"></i>' + TR("Recaler la sélection") + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  document.body.appendChild(div);
  try {
    var r = await fetch('/api/admin/carte/ecarts-adresses?seuil=300').then(function(x){ return x.json(); });
    if (r.error) throw new Error(r.error);
    _recalEcarts = r.ecarts || [];
    var st = document.getElementById('recal-stats');
    if (st) st.textContent = r.analyses + ' ' + TR("adresse(s) analysée(s)") + ' · ' + _recalEcarts.length + ' ' + TR("point(s) à recaler") + ' · ' + r.introuvables + ' ' + TR("adresse(s) non reconnue(s) au numéro ou à la rue (laissées telles quelles)");
    var liste = document.getElementById('recal-liste');
    if (!_recalEcarts.length) { liste.innerHTML = '<div style="padding:30px;text-align:center;color:var(--text3)">' + TR("Tous les points sont bien placés.") + '</div>'; return; }
    var fmt = function(m){ return m == null ? TR('sans position') : (m >= 1000 ? (m/1000).toFixed(1).replace('.',',') + ' km' : m + ' m'); };
    liste.innerHTML = '<table class="table" style="font-size:12.5px"><thead><tr><th></th><th>' + TR('Point') + '</th><th>' + TR('Adresse saisie') + '</th><th>' + TR('Adresse trouvée') + '</th><th style="text-align:right">' + TR('Écart') + '</th></tr></thead><tbody>' +
      _recalEcarts.map(function(e){
        return '<tr><td><input type="checkbox" class="recal-cb" value="' + e.id + '" checked></td><td><b>' + _esc(e.nom) + '</b>' + (e.client_id ? '' : ' <span style="color:var(--text3)">(' + TR('sans fiche') + ')</span>') + '</td>' +
          '<td>' + _esc([e.adresse, e.cp, e.ville].filter(Boolean).join(', ')) + '</td><td>' + _esc(e.trouve) + (e.precision === 'rue' ? ' <span style="color:#b45309">(' + TR('rue') + ')</span>' : '') + '</td>' +
          '<td style="text-align:right;white-space:nowrap">' + fmt(e.ecart_m) + '</td></tr>';
      }).join('') + '</tbody></table>';
    document.getElementById('recal-go').disabled = false;
  } catch (e) {
    var st2 = document.getElementById('recal-stats'); if (st2) st2.innerHTML = '<span style="color:#dc2626">' + TR('Erreur : ') + _esc(e.message) + '</span>';
  }
}
window.ouvrirRecalageAdresses = ouvrirRecalageAdresses;
async function appliquerRecalage(btn) {
  var ids = Array.prototype.map.call(document.querySelectorAll('.recal-cb:checked'), function(c){ return parseInt(c.value); });
  if (!ids.length) return;
  btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader"></i> ' + TR('Recalage…');
  try {
    var r = await fetch('/api/admin/carte/recaler-adresses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ids }) }).then(function(x){ return x.json(); });
    if (r.error) throw new Error(r.error);
    fermerRecalage();
    if (typeof toast === 'function') toast(r.recales + ' ' + TR('point(s) recalé(s)'), 'ti-current-location', 'var(--success)');
    if (typeof rafraichirPointsCarte === 'function') rafraichirPointsCarte();
  } catch (e) { btn.disabled = false; btn.innerHTML = TR('Recaler la sélection'); alert(TR('Erreur : ') + e.message); }
}
window.appliquerRecalage = appliquerRecalage;

// ── Contrôle "ville ↔ code postal" : repère les villes ne correspondant pas au CP officiel ──
async function controleVillesCarte() {
  var info = document.getElementById('carte-nom-result');
  var setInfo = function(t, col) { if (info) info.innerHTML = '<span style="color:' + (col || '#666') + '">' + t + '</span>'; };
  try {
    setInfo('Contrôle des villes en cours…');
    var norm = function(s){ return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').replace(/\bSAINT\b/g,'ST').trim(); };
    var cls = await fetch('/api/clients').then(function(r){ return r.json(); });
    var arr = Array.isArray(cls) ? cls : (cls.rows || []);
    var fiches = arr.filter(function(c){ return c.type !== 'Particulier' && c.ville && String(c.ville).trim() && /^\d{5}$/.test(String(c.cp||'').trim()); });
    var cps = Object.keys(fiches.reduce(function(a,c){ a[String(c.cp).trim()]=1; return a; }, {}));
    var cache = {};
    for (var i = 0; i < cps.length; i++) {
      try { var j = await fetch('https://geo.api.gouv.fr/communes?codePostal=' + cps[i] + '&fields=nom&format=json').then(function(r){ return r.json(); }); cache[cps[i]] = (j||[]).map(function(x){ return { brut:x.nom, n:norm(x.nom) }; }); }
      catch(e) { cache[cps[i]] = null; }
      if (i % 15 === 0) setInfo('Contrôle des villes… ' + i + '/' + cps.length);
    }
    var mism = [];
    fiches.forEach(function(c){
      var off = cache[String(c.cp).trim()]; if (!off || !off.length) return;
      var v = norm(c.ville);
      var ok = off.some(function(o){ return o.n === v || o.n.indexOf(v) >= 0 || v.indexOf(o.n) >= 0; });
      if (!ok) mism.push({ id: c.id, nom: c.nom, ville: c.ville, cp: c.cp, suggestion: off[0].brut, autres: off.map(function(o){ return o.brut; }).join(', ') });
    });
    setInfo(mism.length + ' incohérence(s) trouvée(s).', mism.length ? '#d97706' : '#16a34a');
    afficherModalControleVilles(mism);
  } catch (e) { setInfo('Erreur : ' + esc(e.message), '#dc2626'); }
}
window.controleVillesCarte = controleVillesCarte;

function afficherModalControleVilles(mism) {
  var lignes = mism.length ? mism.map(function(m){
    return '<tr style="border-bottom:0.5px solid var(--border)">' +
      '<td style="padding:6px 8px">' + esc(m.nom) + '</td>' +
      '<td style="padding:6px 8px;color:#dc2626">' + esc(m.ville) + '</td>' +
      '<td style="padding:6px 8px;text-align:center">' + esc(m.cp) + '</td>' +
      '<td style="padding:6px 8px;color:#16a34a">' + esc(m.suggestion) + '</td>' +
      '<td style="padding:6px 8px;text-align:right"><button onclick="corrigerVilleCarte(' + m.id + ',\'' + String(m.suggestion).replace(/'/g,'&#39;') + '\',this)" style="background:#16a34a;color:#fff;border:none;border-radius:6px;padding:4px 10px;font-size:13px;cursor:pointer">Corriger</button></td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="5" style="padding:14px;text-align:center;color:var(--text3)">'+TR("Aucune incohérence détectée 🎉")+'</td></tr>';
  var html = '<div style="position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:9999;display:flex;align-items:center;justify-content:center" onclick="if(event.target===this)this.remove()">' +
    '<div style="background:var(--surface);border-radius:12px;padding:20px;width:760px;max-width:94vw;max-height:86vh;overflow:auto" onclick="event.stopPropagation()">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px"><h3 style="margin:0;font-size:17px">Contrôle ville ↔ code postal — ' + mism.length + ' à vérifier</h3><button onclick="this.closest(\'div[style*=fixed]\').remove()" style="background:var(--bg);border:0.5px solid var(--border);border-radius:6px;padding:4px 10px;cursor:pointer"><i class="ti ti-x"></i></button></div>' +
      '<div style="font-size:13px;color:var(--text2);margin-bottom:10px">'+TR("La ville de la fiche ne correspond pas à la commune officielle du code postal. « Corriger » remplace la ville par la commune officielle proposée.")+'</div>' +
      '<table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="background:var(--bg)"><th style="padding:6px 8px;text-align:left">'+TR("Distributeur")+'</th><th style="padding:6px 8px;text-align:left">Ville (fiche)</th><th style="padding:6px 8px">CP</th><th style="padding:6px 8px;text-align:left">Commune officielle</th><th></th></tr></thead><tbody>' + lignes + '</tbody></table>' +
    '</div></div>';
  var div = document.createElement('div'); div.innerHTML = html; document.body.appendChild(div.firstChild);
}
function corrigerVilleCarte(id, ville, btn) {
  fetch('/api/clients/' + id + '/ville', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ville: ville }) })
    .then(function(r){ return r.json(); }).then(function(res){
      if (res && res.error) { alert(res.error); return; }
      if (btn) { btn.textContent = '✓ Corrigé'; btn.disabled = true; btn.style.background = '#9ca3af'; }
      if (typeof toast === 'function') toast(TR('Ville corrigée'), 'ti-check', 'var(--success)');
    }).catch(function(e){ alert(TR('Erreur : ') + e.message); });
}
window.corrigerVilleCarte = corrigerVilleCarte;

var _carteRayonCircle = null;
var _carteGeoCenter = null;
var _carteGeoMarker = null;

// Styles du repère de recherche (injectés une seule fois)
function stylesRepereGeo() {
  if (document.getElementById('carte-geo-styles')) return;
  var st = document.createElement('style');
  st.id = 'carte-geo-styles';
  st.textContent =
    '@keyframes geoPulse{0%{transform:scale(.5);opacity:.6}70%{transform:scale(1.8);opacity:0}100%{transform:scale(1.8);opacity:0}}' +
    '.geo-onde{position:absolute;inset:0;border-radius:50%;background:#2e7cf6;animation:geoPulse 1.9s ease-out infinite}' +
    '.leaflet-tooltip.geo-label{background:#2e7cf6;color:#fff;border:none;box-shadow:0 2px 7px rgba(0,0,0,.3);' +
      'font-weight:700;font-size:12px;padding:3px 10px;border-radius:99px;white-space:nowrap}' +
    '.leaflet-tooltip.geo-label:before{border-top-color:#2e7cf6}';
  document.head.appendChild(st);
}

// Distance entre deux points (formule Haversine, en km)
function distanceKm(lat1, lng1, lat2, lng2) {
  var R = 6371;
  var dLat = (lat2 - lat1) * Math.PI / 180;
  var dLng = (lng2 - lng1) * Math.PI / 180;
  var a = Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng/2) * Math.sin(dLng/2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// Département officiel d'un code postal (ex "83160" -> "83", Corse -> "2A"/"2B", DOM -> "971"…)
function departementDeCp(cp) {
  cp = String(cp || '').trim();
  if (!/^\d{2}/.test(cp)) return '';
  var d2 = cp.slice(0, 2);
  if (d2 === '97' || d2 === '98') return cp.slice(0, 3);        // DOM-TOM
  if (d2 === '20') {                                            // Corse
    var n = parseInt(cp.slice(0, 5), 10);
    return (!isNaN(n) && n >= 20200) ? '2B' : '2A';
  }
  return d2;
}
// Interprète une requête de recherche comme un n° de département, sinon renvoie ''
function departementDeRequete(q) {
  var s = String(q || '').trim().toUpperCase();
  if (/^2[AB]$/.test(s)) return s;
  if (/^\d{1,3}$/.test(s)) {
    if (s.length === 3) return /^(97[1-6]|98[4-9])$/.test(s) ? s : '';
    var c = s.length === 1 ? '0' + s : s;
    var n = parseInt(c, 10);
    return (n >= 1 && n <= 95) ? c : '';
  }
  return '';
}
// Un point appartient-il au département recherché ? ("20" matche 2A et 2B)
function pointDansDepartement(p, dep) {
  var pd = departementDeCp(p.cp);
  if (!pd) return false;
  if (dep === '20') return pd === '2A' || pd === '2B';
  return pd === dep;
}
window.departementDeCp = departementDeCp;

function rechercheGeo() {
  var q = (document.getElementById('carte-geo') || {}).value || '';
  q = q.trim();
  var resultEl = document.getElementById('carte-geo-result');
  if (!q) {
    // Réinitialiser
    if (_carteRayonCircle && _carteMap) { _carteMap.removeLayer(_carteRayonCircle); _carteRayonCircle = null; }
    if (_carteGeoMarker && _carteMap) { _carteMap.removeLayer(_carteGeoMarker); _carteGeoMarker = null; }
    _carteGeoCenter = null;
    _carteDeptGeo = '';
    retirerDepartement();
    if (resultEl) resultEl.innerHTML = '';
    afficherMarkers();
    cadrerFrance();
    return;
  }
  // Requête = n° de département (ex "83") : on filtre les distributeurs situés dans ce département
  var dep = departementDeRequete(q);
  if (dep) {
    if (_carteRayonCircle && _carteMap) { _carteMap.removeLayer(_carteRayonCircle); _carteRayonCircle = null; }
    if (_carteGeoMarker && _carteMap) { _carteMap.removeLayer(_carteGeoMarker); _carteGeoMarker = null; }
    _carteGeoCenter = null;
    _carteDeptGeo = dep;
    afficherMarkers(true);
    surlignerDepartement(dep);
    return;
  }
  _carteDeptGeo = '';
  retirerDepartement();
  if (resultEl) resultEl.innerHTML = '<span style="color:#999">'+TR("Recherche…")+'</span>';

  // Chercher d'abord dans nos propres points (CP ou ville exacte)
  var qLow = q.toLowerCase();
  var localMatch = _cartePoints.find(function(p){
    return (p.cp && p.cp === q) || (p.ville && p.ville.toLowerCase() === qLow);
  });

  if (localMatch) {
    centrerSurGeo(parseFloat(localMatch.lat), parseFloat(localMatch.lng), localMatch.ville || q);
    return;
  }

  // Sinon géocoder via l'API (Nominatim)
  fetch('/api/carte/geocode-adresse?q=' + encodeURIComponent(q))
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (d.found) {
        centrerSurGeo(d.lat, d.lng, q);
      } else {
        if (resultEl) resultEl.innerHTML = '<span style="color:#dc2626">'+TR("Lieu introuvable")+'</span>';
      }
    })
    .catch(function(e){ if (resultEl) resultEl.innerHTML = '<span style="color:#dc2626">'+TR("Erreur")+'</span>'; });
}
window.rechercheGeo = rechercheGeo;

function centrerSurGeo(lat, lng, label) {
  if (!_carteMap) return;
  _carteGeoCenter = { lat: lat, lng: lng };
  var rayonActif = (document.getElementById('carte-rayon-actif') || {}).checked;
  var rayonKm = parseInt((document.getElementById('carte-rayon') || {}).value || '50');

  stylesRepereGeo();

  // Repère sur le lieu recherché
  if (_carteGeoMarker) { _carteMap.removeLayer(_carteGeoMarker); _carteGeoMarker = null; }
  _carteGeoMarker = L.marker([lat, lng], {
    zIndexOffset: 2000,
    interactive: false,
    icon: L.divIcon({
      className: '',
      html: '<div style="position:relative;width:28px;height:28px;pointer-events:none">' +
              '<div class="geo-onde"></div>' +
              '<div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:14px;height:14px;' +
                'border-radius:50%;background:#2e7cf6;border:3px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.45)"></div>' +
            '</div>',
      iconSize: [28, 28], iconAnchor: [14, 14]
    })
  }).addTo(_carteMap);
  _carteGeoMarker.bindTooltip(_esc(label), {
    permanent: true, direction: 'top', offset: [0, -14], className: 'geo-label'
  });

  // Cercle de rayon
  if (_carteRayonCircle) { _carteMap.removeLayer(_carteRayonCircle); _carteRayonCircle = null; }
  if (rayonActif) {
    _carteRayonCircle = L.circle([lat, lng], {
      radius: rayonKm * 1000, color: '#2e7cf6', weight: 1.5, fillColor: '#2e7cf6', fillOpacity: 0.08
    }).addTo(_carteMap);
    _carteMap.fitBounds(_carteRayonCircle.getBounds(), { padding: [40, 40] });
  } else {
    _carteMap.setView([lat, lng], 10);
  }

  afficherMarkers();

  // Compter et lister les distributeurs proches
  var proches = _cartePoints.filter(function(p){
    if (!_carteReseaux[p.reseau]) return false;
    var dist = distanceKm(lat, lng, parseFloat(p.lat), parseFloat(p.lng));
    p._dist = dist;
    return dist <= rayonKm;
  }).sort(function(a, b){ return a._dist - b._dist; });

  var resultEl = document.getElementById('carte-geo-result');
  if (resultEl) {
    if (proches.length) {
      resultEl.innerHTML = '<div style="font-weight:600;margin-bottom:6px">' + proches.length + ' distributeur' + (proches.length>1?'s':'') + ' dans un rayon de ' + rayonKm + ' km de ' + _esc(label) + ' :</div>' +
        proches.slice(0, 15).map(function(p){
          var cfg = RESEAUX_CONFIG[p.reseau] || { color:'#888' };
          return '<div onclick="zoomSurPoint(' + p.id + ')" style="display:flex;align-items:center;gap:6px;padding:4px 2px;cursor:pointer;border-radius:4px" onmouseover="this.style.background=\'#f0f0ee\'" onmouseout="this.style.background=\'\'">' +
            '<span style="width:9px;height:9px;border-radius:50%;background:' + cfg.color + ';flex-shrink:0"></span>' +
            '<span style="flex:1;font-size:13px">' + _esc(p.nom) + '</span>' +
            '<span style="font-size:12px;color:#999">' + p._dist.toFixed(0) + ' km</span>' +
            '</div>';
        }).join('') +
        (proches.length > 15 ? '<div style="font-size:12px;color:#999;margin-top:4px">… et ' + (proches.length - 15) + ' autres</div>' : '');
    } else {
      resultEl.innerHTML = '<span style="color:#999">'+TR("Aucun distributeur dans ce rayon.")+'</span>';
    }
  }
}
window.centrerSurGeo = centrerSurGeo;

function zoomSurPoint(id) {
  var p = _cartePoints.find(function(x){ return x.id === id; });
  if (!p || !_carteMap) return;
  _carteMap.setView([parseFloat(p.lat), parseFloat(p.lng)], 13);
  // Ouvrir le popup du marker correspondant
  var marker = _carteMarkers.find(function(m){
    var ll = m.getLatLng();
    return Math.abs(ll.lat - parseFloat(p.lat)) < 0.0001 && Math.abs(ll.lng - parseFloat(p.lng)) < 0.0001;
  });
  if (marker) ouvrirPopupMarkerCarte(marker);
}
window.zoomSurPoint = zoomSurPoint;

function modalPointCarte(id) {
  var p = id ? _cartePoints.find(function(x){ return x.id === id; }) : null;
  var titre = p ? 'Modifier le distributeur' : 'Nouveau distributeur';
  var reseauOpts = Object.keys(RESEAUX_CONFIG).map(function(k){
    return '<option value="' + k + '"' + (p && p.reseau===k ? ' selected' : '') + '>' + RESEAUX_CONFIG[k].label + '</option>';
  }).join('');

  var html = '<div style="position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:9999;display:flex;align-items:center;justify-content:center" onclick="if(event.target===this)fermerModalPoint()">' +
    '<div style="background:#fff;border-radius:12px;padding:24px;width:440px;max-width:92vw;max-height:88vh;overflow:auto" onclick="event.stopPropagation()">' +
      '<h3 style="margin:0 0 16px;font-size:17px">' + titre + '</h3>' +
      '<div style="display:flex;flex-direction:column;gap:10px">' +
        '<div><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">'+TR("Réseau")+'</label><select id="pc-reseau" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px">' + reseauOpts + '</select></div>' +
        '<div><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">'+TR("Nom du distributeur *")+'</label><input id="pc-nom" value="' + (p?_esc(p.nom):'') + '" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div>' +
        '<div><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">'+TR("Client rattaché")+' <span style="color:#999">'+TR("(recommandé)")+'</span></label>' +
          '<div style="position:relative">' +
            '<input id="pc-client-search" autocomplete="off" placeholder="'+TR("Taper le nom du client…")+'" oninput="pcClientInput(this.value)" onfocus="searchPcClient(this.value)" onblur="setTimeout(function(){var d=document.getElementById(\'pc-client-drop\');if(d)d.style.display=\'none\'},150)" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px">' +
            '<input type="hidden" id="pc-client" value="' + (p&&p.client_id?p.client_id:'') + '">' +
            '<div id="pc-client-drop" class="piece-dropdown" style="display:none"></div>' +
          '</div>' +
          '<div style="font-size:12px;color:#999;margin-top:3px">'+TR("Lier au client garantit que ses ventes s'affichent, même si l'orthographe diffère.")+'</div>' +
          (p && p.client_id ? '' : '<label style="display:flex;align-items:flex-start;gap:7px;margin-top:6px;font-size:13px;cursor:pointer"><input type="checkbox" id="pc-creer-fiche" checked style="margin-top:2px"><span>'+TR("Sans client choisi : créer la fiche distributeur automatiquement (e-mail, téléphone, adresse, position) — nécessaire pour les demandes d'info")+'</span></label>') +
        '</div>' +
        '<div><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">Adresse</label><input id="pc-adresse" value="' + (p&&p.adresse?_esc(p.adresse):'') + '" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div>' +
        '<div style="display:flex;gap:8px"><div style="width:110px"><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">Code postal</label><input id="pc-cp" value="' + (p&&p.cp?_esc(p.cp):'') + '" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div>' +
        '<div style="flex:1"><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">Ville</label><input id="pc-ville" value="' + (p&&p.ville?_esc(p.ville):'') + '" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div></div>' +
        '<div><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">Pays</label><select id="pc-pays" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px">' + optionsPays(p ? p.pays : 'France') + '</select></div>' +
        '<div style="display:flex;gap:8px"><div style="flex:1"><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">'+TR("Téléphone")+'</label><input id="pc-tel" value="' + (p&&p.tel?_esc(fmtTel(p.tel)):'') + '" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div>' +
        '<div style="flex:1"><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">Portable</label><input id="pc-portable" value="' + (p&&p.portable?_esc(fmtTel(p.portable)):'') + '" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div></div>' +
        '<div><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">Email</label><input id="pc-email" value="' + (p&&p.email?_esc(p.email):'') + '" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div>' +
        '<div style="display:flex;gap:8px">' +
          '<div style="flex:1"><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">'+TR("Priorité")+'</label><select id="pc-priorite" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px">' +
            ['','T1','T2','T3'].map(function(v){ var lib={'':'— Aucune —',T1:'T1 — absolue',T2:'T2 — moyenne',T3:'T3 — basse'}[v]; return '<option value="'+v+'"'+(p&&(p.priorite||'')===v?' selected':'')+'>'+lib+'</option>'; }).join('') +
          '</select></div>' +
          '<div style="width:130px"><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">Rayon (km)</label><input id="pc-rayon" type="number" min="0" step="5" value="' + (p&&p.rayon_km!=null?_esc(String(p.rayon_km)):'') + '" placeholder="optionnel" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div>' +
        '</div>' +
        '<div><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">'+TR("Options")+'</label><div style="display:flex;gap:20px;font-size:14px">' +
          '<label style="display:flex;align-items:center;gap:7px;cursor:pointer"><input type="checkbox" id="pc-privileges"' + (p&&p.privileges?' checked':'') + '>' + badgeOptionCarte('privileges', 16) + TR("Privilèges") + '</label>' +
          '<label style="display:flex;align-items:center;gap:7px;cursor:pointer"><input type="checkbox" id="pc-avantages"' + (p&&p.avantages?' checked':'') + '>' + badgeOptionCarte('avantages', 16) + TR("Avantage") + '</label>' +
        '</div><div style="font-size:12px;color:#999;margin-top:3px">'+TR("Enregistré sur la fiche du client rattaché.")+'</div></div>' +
        '<div><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">'+TR("Zone de chalandise / départements")+'</label><textarea id="pc-zone" rows="2" placeholder="ex : 84, 30, 13 — ou Vaucluse, Gard" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px;resize:vertical;font-family:inherit">' + (p&&p.zone_chalandise?_esc(p.zone_chalandise):'') + '</textarea></div>' +
        '<div><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">'+TR("Note interne")+'</label><textarea id="pc-note" rows="2" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px;resize:vertical;font-family:inherit">' + (p&&p.note_interne?_esc(p.note_interne):'') + '</textarea></div>' +
        '<div style="background:#f8f9fa;border-radius:8px;padding:10px 12px">' +
          '<div style="display:flex;gap:8px;align-items:flex-end">' +
            '<div style="width:120px"><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">Latitude *</label><input id="pc-lat" value="' + (p?p.lat:'') + '" placeholder="48.85" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div>' +
            '<div style="width:120px"><label style="font-size:13px;color:#666;display:block;margin-bottom:3px">Longitude *</label><input id="pc-lng" value="' + (p?p.lng:'') + '" placeholder="2.35" style="width:100%;border:0.5px solid #cfcfca;border-radius:7px;padding:7px 9px;font-size:14px"></div>' +
            '<button onclick="geocoderAdresse()" style="background:#2e7cf6;color:#fff;border:none;border-radius:7px;padding:7px 12px;font-size:13px;cursor:pointer;white-space:nowrap"><i class="ti ti-map-pin"></i> Trouver</button>' +
          '</div>' +
          '<div style="font-size:12px;color:#999;margin-top:5px">'+TR("Cliquez \"Trouver\" pour localiser depuis l'adresse, ou saisissez les coordonnées manuellement.")+'</div>' +
        '</div>' +
      '</div>' +
      '<div style="display:flex;gap:8px;margin-top:18px;justify-content:flex-end">' +
        '<button onclick="fermerModalPoint()" style="background:var(--surface);border:0.5px solid #cfcfca;border-radius:7px;padding:8px 16px;font-size:14px;cursor:pointer">'+TR("Annuler")+'</button>' +
        '<button onclick="sauverPointCarte(' + (id||'null') + ')" style="background:#2e7cf6;color:#fff;border:none;border-radius:7px;padding:8px 16px;font-size:14px;cursor:pointer">'+TR("Enregistrer")+'</button>' +
      '</div>' +
    '</div></div>';

  var div = document.createElement('div');
  div.id = 'modal-point-carte';
  div.innerHTML = html;
  document.body.appendChild(div);
  if (_carteMap) _carteMap.closePopup();

  // Charger la liste des clients pour l'autocomplétion + pré-remplir si déjà rattaché
  fetch('/api/carte/clients-liste')
    .then(function(r){ return r.json(); })
    .then(function(clients){
      window._PC_CLIENTS = Array.isArray(clients) ? clients : [];
      if (p && p.client_id) {
        var cur = window._PC_CLIENTS.find(function(c){ return c.id === p.client_id; });
        var inp = document.getElementById('pc-client-search');
        if (cur && inp) inp.value = cur.nom + (cur.ville ? ' — ' + cur.ville : '');
      }
    })
    .catch(function(){});
}
window.modalPointCarte = modalPointCarte;

// Autocomplétion du client rattaché dans la modale "Modifier" de la carte
function pcClientInput(v) {
  var hid = document.getElementById('pc-client'); if (hid) hid.value = ''; // saisie manuelle annule la sélection
  searchPcClient(v);
}
function searchPcClient(q) {
  var drop = document.getElementById('pc-client-drop'); if (!drop) return;
  var src = window._PC_CLIENTS || [];
  var query = (q || '').toLowerCase().trim();
  var res = (query ? src.filter(function(c){ return (c.nom && c.nom.toLowerCase().indexOf(query) >= 0) || (c.ville && c.ville.toLowerCase().indexOf(query) >= 0); }) : src).slice(0, 25);
  if (!res.length) { drop.style.display = 'none'; return; }
  drop.innerHTML = res.map(function(c){
    return '<div class="piece-option" onmousedown="event.preventDefault();selectPcClient(' + c.id + ',\'' + String(c.nom||'').replace(/'/g,'&#39;') + '\')">' +
      '<div style="font-size:13px;font-weight:600">' + esc(c.nom) + '</div>' +
      (c.ville ? '<div style="font-size:12px;color:var(--text3)">' + esc(c.ville) + '</div>' : '') + '</div>';
  }).join('');
  drop.style.display = 'block';
}
function selectPcClient(id, nom) {
  var inp = document.getElementById('pc-client-search'), hid = document.getElementById('pc-client');
  if (inp) inp.value = nom;
  if (hid) hid.value = id;
  var drop = document.getElementById('pc-client-drop'); if (drop) drop.style.display = 'none';
}
window.pcClientInput = pcClientInput; window.searchPcClient = searchPcClient; window.selectPcClient = selectPcClient;

function fermerModalPoint() {
  var m = document.getElementById('modal-point-carte');
  if (m) m.remove();
}
window.fermerModalPoint = fermerModalPoint;

function geocoderAdresse() {
  var adresse = [document.getElementById('pc-adresse').value, document.getElementById('pc-cp').value, document.getElementById('pc-ville').value].filter(Boolean).join(', ');
  if (!adresse) { alert('Renseignez au moins la ville.'); return; }
  var pays = (document.getElementById('pc-pays') || {}).value || 'France';
  fetch('/api/carte/geocode-adresse?pays=' + encodeURIComponent(pays) + '&q=' + encodeURIComponent(adresse))
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (d.found) {
        document.getElementById('pc-lat').value = d.lat.toFixed(6);
        document.getElementById('pc-lng').value = d.lng.toFixed(6);
        if (typeof toast === 'function') toast(TR('Coordonnées trouvées'), 'ti-check', 'var(--success)');
      } else alert(TR('Adresse introuvable. Saisissez les coordonnées manuellement.'));
    })
    .catch(function(e){ alert(TR('Erreur : ') + e.message); });
}
window.geocoderAdresse = geocoderAdresse;

function sauverPointCarte(id) {
  var data = {
    reseau: document.getElementById('pc-reseau').value,
    nom: document.getElementById('pc-nom').value.trim(),
    adresse: document.getElementById('pc-adresse').value.trim(),
    cp: document.getElementById('pc-cp').value.trim(),
    ville: document.getElementById('pc-ville').value.trim(),
    tel: document.getElementById('pc-tel').value.trim(),
    portable: (document.getElementById('pc-portable') || {}).value ? document.getElementById('pc-portable').value.trim() : '',
    email: document.getElementById('pc-email').value.trim(),
    lat: parseFloat(document.getElementById('pc-lat').value),
    lng: parseFloat(document.getElementById('pc-lng').value),
    client_id: (document.getElementById('pc-client') || {}).value || null,
    pays: (document.getElementById('pc-pays') || {}).value || 'France',
    creer_fiche: !!(document.getElementById('pc-creer-fiche') || {}).checked
  };
  if (!data.nom || isNaN(data.lat) || isNaN(data.lng)) {
    alert('Nom, latitude et longitude sont obligatoires.');
    return;
  }
  // Champs additionnels gérés dans "Modifier" : priorité, zone/rayon, note
  var extra = {
    priorite: (document.getElementById('pc-priorite') || {}).value || null,
    zone: (document.getElementById('pc-zone') || {}).value || '',
    rayon: (document.getElementById('pc-rayon') && document.getElementById('pc-rayon').value !== '') ? parseFloat(document.getElementById('pc-rayon').value) : null,
    note: (document.getElementById('pc-note') || {}).value || '',
    privileges: !!(document.getElementById('pc-privileges') || {}).checked,
    avantages: !!(document.getElementById('pc-avantages') || {}).checked
  };
  var avantOpts = id ? (_cartePoints.find(function(x){ return x.id === id; }) || {}) : {};
  var optsChangees = !!avantOpts.privileges !== extra.privileges || !!avantOpts.avantages !== extra.avantages;
  var url = id ? '/api/carte/points/' + id : '/api/carte/points';
  var method = id ? 'PUT' : 'POST';
  fetch(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (!d.ok) { alert(TR('Erreur : ') + (d.error || 'inconnue')); return; }
      var pid = id || (d && (d.id || (d.point && d.point.id)));
      var suites = [];
      if (pid) {
        suites.push(fetch('/api/carte/points/' + pid + '/zone', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zone: extra.zone, rayon_km: extra.rayon }) }));
        suites.push(fetch('/api/carte/points/' + pid + '/note', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: extra.note }) }));
        if (optsChangees) suites.push(fetch('/api/carte/points/' + pid + '/options', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ privileges: extra.privileges, avantages: extra.avantages }) }).then(function(r){ return r.json(); }).then(function(o){ if (o && o.error) alert(o.error); }).catch(function(){}));
        suites.push(fetch('/api/carte/points/' + pid + '/priorite', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ priorite: extra.priorite }) }).then(function(r){ return r.json(); }).then(function(pr){ if (pr && pr.error) console.warn('Priorité :', pr.error); }).catch(function(){}));
      }
      Promise.all(suites).catch(function(){}).then(function(){
        fermerModalPoint();
        // Modification d'un point existant : on garde la vue actuelle (pas de recadrage France).
        // Nouveau point : rechargement complet pour l'intégrer proprement.
        if (id) rafraichirPointsCarte(); else chargerPoints();
        var fm = d.point && d.point.fiche_maj && d.point.fiche_maj.length ? ' — ' + TR('fiche mise à jour') + ' (' + d.point.fiche_maj.join(', ') + ')' : '';
        if (typeof toast === 'function') toast((id ? TR('Distributeur modifié') : TR('Distributeur ajouté')) + (d.point && d.point.fiche_creee ? ' — ' + TR('fiche distributeur créée') : '') + fm, 'ti-check', 'var(--success)');
        if (window._clientsCache) window._clientsCache = null;
      });
    })
    .catch(function(e){ alert(TR('Erreur : ') + e.message); });
}
window.sauverPointCarte = sauverPointCarte;
// Point de la carte sans fiche : création (ou rattachement à la fiche du même nom) en un clic
function carteCreerFiche(pointId) {
  fetch('/api/carte/points/' + pointId + '/creer-fiche', { method: 'POST' })
    .then(function(r){ return r.json(); })
    .then(function(d){
      if (!d.ok) { alert(TR('Erreur : ') + (d.error || 'inconnue')); return; }
      if (window._clientsCache) window._clientsCache = null;
      if (_carteMap) _carteMap.closePopup();
      rafraichirPointsCarte();
      if (typeof toast === 'function') toast(d.cree ? TR('Fiche distributeur créée et reliée au point') : TR('Point relié à la fiche distributeur existante'), 'ti-check', 'var(--success)');
    })
    .catch(function(e){ alert(TR('Erreur : ') + e.message); });
}
window.carteCreerFiche = carteCreerFiche;

function supprimerPointCarte(id) {
  var p = _cartePoints.find(function(x){ return x.id === id; });
  if (!confirm('Supprimer "' + (p ? p.nom : 'ce distributeur') + '" de la carte ?')) return;
  fetch('/api/carte/points/' + id, { method: 'DELETE' })
    .then(function(r){ return r.json(); })
    .then(function(){
      rafraichirPointsCarte(); // conserve la vue actuelle
      if (typeof toast === 'function') toast(TR('Distributeur supprimé'), 'ti-check', 'var(--success)');
    })
    .catch(function(e){ alert(TR('Erreur : ') + e.message); });
}
window.supprimerPointCarte = supprimerPointCarte;

function importerKML(files) {
  if (!files || !files.length) return;
  var arr = Array.from(files);
  toast('Import de ' + arr.length + ' fichier(s)…', 'ti-loader-2');

  function detectReseau(fname) {
    fname = fname.toLowerCase();
    if (fname.indexOf('bastide') >= 0) return 'bastide';
    if (fname.indexOf('providom') >= 0) return 'providom';
    if (fname.indexOf('districlub') >= 0 || fname.indexOf('distri') >= 0 || fname.indexOf('dcm') >= 0) return 'districlub';
    if (fname.indexOf('negoci') >= 0 || fname.indexOf('négoci') >= 0) return 'negocies';
    if (fname.indexOf('base') >= 0) return 'base';
    return null;
  }

  // Traitement SÉQUENTIEL pour éviter les race conditions
  var idx = 0;
  var resultats = [];
  function suivant() {
    if (idx >= arr.length) {
      // Tout est importé
      var msg = resultats.map(function(r){ return r.label + ': ' + r.inserted; }).join(' — ');
      if (typeof toast === 'function') toast(TR('Import terminé : ') + msg, 'ti-check', 'var(--success)');
      setTimeout(chargerPoints, 300);
      return;
    }
    var file = arr[idx];
    var reseau = detectReseau(file.name);
    if (!reseau) {
      resultats.push({ label: file.name + ' (réseau inconnu)', inserted: 0 });
      idx++; suivant(); return;
    }
    var reader = new FileReader();
    reader.onload = function() {
      fetch('/api/carte/import-kml', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reseau: reseau, kml: reader.result })
      }).then(function(r){ return r.json(); }).then(function(d){
        resultats.push({ label: (RESEAUX_CONFIG[reseau]||{}).label || reseau, inserted: d.inserted || 0 });
        idx++; suivant();
      }).catch(function(e){
        resultats.push({ label: reseau + ' (erreur)', inserted: 0 });
        idx++; suivant();
      });
    };
    reader.readAsText(file);
  }
  suivant();
}
window.importerKML = importerKML;



// ═══════════════════════════════════════════════════════════════════
function _ouvrirCmd(id) {
  if (typeof STATE !== 'undefined') STATE.view = 'commandes';
  if (typeof render === 'function') render();
  setTimeout(function() { if (typeof modalCommande === 'function') modalCommande(id); }, 600);
}
window._ouvrirCmd = _ouvrirCmd;

// Onglet Notes dans fiche commande
function renderNotesTab(cmdId) {
  if (!cmdId) return Promise.resolve('<div style="padding:20px;color:#aaa;text-align:center">'+TR("Enregistrez d'abord la commande.")+'</div>');
  return fetch('/api/commandes/' + cmdId + '/notes')
    .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function(notes) {
      var html = '<div style="display:flex;flex-direction:column;height:370px;overflow:hidden">';
      html += '<div id="notes-list-' + cmdId + '" style="flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px">';
      if (notes.length) {
        for (var i = 0; i < notes.length; i++) {
          var n = notes[i];
          var ini = String(n.user_nom||'?')[0].toUpperCase();
          var dt = String(n.created_at||'').slice(0,16).replace('T',' ');
          html += '<div style="background:rgba(255,255,255,.7);border:0.5px solid #dde3ef;border-radius:9px;padding:10px 12px">';
          html += '<div style="display:flex;align-items:center;gap:7px;margin-bottom:5px">';
          html += '<span style="background:#2e7cf6;color:#fff;border-radius:50%;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700">' + _esc(ini) + '</span>';
          html += '<strong style="font-size:13px">' + _esc(n.user_nom||'?') + '</strong>';
          html += '<span style="font-size:11px;color:#aaa;margin-left:auto">' + dt + '</span>';
          html += '<button onclick="_delNote(' + cmdId + ',' + n.id + ')" style="background:none;border:none;cursor:pointer;color:#ccc;font-size:12px;line-height:1;padding:0 2px">✕</button>';
          html += '</div>';
          html += '<div style="font-size:13px;line-height:1.5;white-space:pre-wrap">' + _esc(n.texte) + '</div>';
          html += '</div>';
        }
      } else {
        html += '<div style="padding:24px;text-align:center;color:#aaa;font-size:13px">'+TR("Aucune note — ajoutez un commentaire ci-dessous.")+'</div>';
      }
      html += '</div>';
      html += '<div style="padding:10px 12px;border-top:0.5px solid #dde3ef;display:flex;gap:8px">';
      html += '<textarea id="ni-' + cmdId + '" placeholder="'+TR("Ajouter une note...")+'" rows="2" style="flex:1;border:0.5px solid #c0c8d8;border-radius:7px;padding:6px 9px;font-size:13px;resize:none;background:rgba(255,255,255,.8)"></textarea>';
      html += '<button onclick="_sendNote(' + cmdId + ')" style="background:#2e7cf6;color:#fff;border:none;border-radius:7px;padding:7px 12px;cursor:pointer;font-size:13px">&#10148;</button>';
      html += '</div>';
      html += '</div>';
      return html;
    })
    .catch(function(e) { return '<div style="padding:20px;color:red;font-size:13px">Erreur : ' + String(e.message) + '</div>'; });
}
window.renderNotesTab = renderNotesTab;

function _sendNote(cmdId) {
  var inp = document.getElementById('ni-' + cmdId);
  if (!inp || !inp.value.trim()) return;
  var txt = inp.value.trim();
  fetch('/api/commandes/' + cmdId + '/notes', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({texte: txt})})
    .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function() {
      inp.value = '';
      var tab = document.getElementById('tab-notes');
      if (tab) renderNotesTab(cmdId).then(function(h) { tab.innerHTML = h; });
    })
    .catch(function(e) { alert(TR('Erreur : ') + e.message); });
}
window._sendNote = _sendNote;

function _delNote(cmdId, noteId) {
  if (!confirm(TR('Supprimer cette note ?'))) return;
  fetch('/api/commandes/' + cmdId + '/notes/' + noteId, {method:'DELETE'})
    .then(function() {
      var tab = document.getElementById('tab-notes');
      if (tab) renderNotesTab(cmdId).then(function(h) { tab.innerHTML = h; });
    })
    .catch(function(e) { alert(TR('Erreur : ') + e.message); });
}
window._delNote = _delNote;


// ══════════════════════════════════════════════════════════════════
// MODULE PRÊTS — bons de prêt / essai de fauteuils aux distributeurs
// ══════════════════════════════════════════════════════════════════
// Statuts de prêt : couleur (c) + icône (ic). Les icônes sont personnalisables ici,
// en un seul endroit (noms d'icônes Tabler : https://tabler.io/icons).
const PRET_STATUTS_UI = {
  brouillon:{l:'Brouillon',c:'#6b7280',ic:'ti-pencil'},
  envoye:   {l:'Envoyé',   c:'#2563eb',ic:'ti-send'},
  signe:    {l:'Signé',    c:'#16a34a',ic:'ti-writing-sign'},
  en_cours: {l:'En cours', c:'#0d9488',ic:'ti-clock-play'},
  retard:   {l:'En retard',c:'#dc2626',ic:'ti-alert-triangle'},
  prolonge: {l:'Prolongé', c:'#d97706',ic:'ti-calendar-plus'},
  retour_en_cours:{l:'Retour en cours',c:'#0891b2',ic:'ti-truck-return'},
  cloture:  {l:'Retourné', c:'#15803d',ic:'ti-home-check'},   // clé interne 'cloture' (anciens « Clôturé »)
  rachete:  {l:'Racheté',  c:'#7c3aed',ic:'ti-cash'}
};
const PRET_FORMULES = { essai_court:'Essai court (15–30 j)', long_terme:'Prêt long terme (≥ 3 mois)' };
function pretBadge(s){ const u=PRET_STATUTS_UI[s]||{l:s,c:'#6b7280'}; return `<span style="display:inline-block;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:600;color:#fff;background:${u.c}">${u.l}</span>`; }

// Sélecteur de statut en icônes (façon « Demandes d'infos ») : l'icône colorée = statut
// actuel, les grisées = les autres ; clic = change le statut.
function pretStatutIcons(p){
  return `<span style="display:inline-flex;align-items:center;gap:1px;white-space:nowrap">${Object.keys(PRET_STATUTS_UI).map(k=>{
    const u=PRET_STATUTS_UI[k], on=(p.statut===k);
    if(on) return `<span title="${u.l}" onclick="event.stopPropagation();setPretStatutInline(${p.id},'${k}')" style="cursor:pointer;background:${u.c};color:#fff;width:25px;height:25px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none"><i class="ti ${u.ic}" style="font-size:15px"></i></span>`;
    return `<span onclick="event.stopPropagation();setPretStatutInline(${p.id},'${k}')" title="${u.l}" style="cursor:pointer;width:23px;height:25px;display:inline-flex;align-items:center;justify-content:center;flex:none"><i class="ti ${u.ic}" style="font-size:17px;color:var(--text3);opacity:.35"></i></span>`;
  }).join('')}</span>`;
}
window.pretStatutIcons = pretStatutIcons;

// Change le statut d'un prêt en un clic. Cas particuliers : « Prolongé » demande une date,
// « Signé » ouvre la fenêtre de signature (pour saisir la date). Les autres sont directs.
async function setPretStatutInline(id, statut){
  try{
    if(statut==='prolonge'){
      const d = await choisirDate(TR('Prorogation accordée jusqu\'au'));
      if(!d) return;
      await API.setPretStatut(id, 'prolonge', {prorogation_date:d});
    } else if(statut==='signe'){
      modalPretSigneMail(id);   // saisie de la date de signature
      return;
    } else if(statut==='cloture' || statut==='retour_en_cours'){
      pretRetourne(id);         // ouvre le transfert de retour (pré-rempli) ; « Retourné » à l'arrivée
      return;
    } else {
      await API.setPretStatut(id, statut, null);
    }
    toast(TR('Statut mis à jour'),'ti-check','var(--success)');
    if(STATE.view==='prets') render();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.setPretStatutInline = setPretStatutInline;

async function renderPrets(ttl,c,a){
  ttl.textContent = TR('Prêts') || 'Prêts';
  a.innerHTML = `<button class="btn sm" onclick="ouvrirContratsModal()"><i class="ti ti-file-description"></i>${TR('Contrats-cadre')}</button><button class="btn sm" onclick="creerPretDepuisPennylane()"><i class="ti ti-brand-stripe"></i>${TR('Depuis Pennylane')}</button><button class="btn sm primary" onclick="modalPret()"><i class="ti ti-plus"></i>${TR('Nouveau bon de prêt')}</button>`;
  let rows=[]; try{ rows = await API.prets(); }catch(e){ c.innerHTML=`<div class="empty"><i class="ti ti-alert-circle"></i>Erreur : ${esc(e.message)}</div>`; return; }
  if(!rows.length){ c.innerHTML=`<div class="empty"><i class="ti ti-file-certificate"></i>${TR('Aucun bon de prêt pour le moment.')}<br><span style="font-size:13px;color:var(--text3)">${TR('Créez-en un depuis une fiche distributeur ou avec « Nouveau bon de prêt ».')}</span></div>`; return; }
  const fdate = d => d ? fd((''+d).slice(0,10)) : '—';
  // Retour du fauteuil (transfert lié) : filtre « Retours en cours » / « Retournés »
  // 3 onglets exclusifs : En cours / Retours en cours / Retournés (un prêt n'apparaît que dans un seul)
  const retourne = p => p.statut==='cloture' || (p.retour_transfert_id && p.retour_statut==='Arrivé') || (!p.retour_transfert_id && p.retour_demo_id);
  const enRetour = p => !retourne(p) && ((p.retour_transfert_id && p.retour_statut!=='Arrivé') || p.statut==='retour_en_cours');
  const enCours  = p => !retourne(p) && !enRetour(p);
  const nbEnCours = rows.filter(enCours).length, nbRetour = rows.filter(enRetour).length, nbRetourne = rows.filter(retourne).length;
  const filtre = window._PRETS_FILTRE || 'tous';
  if(filtre==='retour') rows = rows.filter(enRetour); else if(filtre==='retourne') rows = rows.filter(retourne); else rows = rows.filter(enCours);
  const puce = (k, ic, lib, n) => `<button class="btn sm${filtre===k?' primary':''}" onclick="window._PRETS_FILTRE='${k}';render()"><i class="ti ${ic}"></i>${lib}${n!=null?` <span style="opacity:.75">(${n})</span>`:''}</button>`;
  const filtres = `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">${puce('tous','ti-clock-play',TR('En cours'),nbEnCours)}${puce('retour','ti-truck-return',TR('Retours en cours'),nbRetour)}${puce('retourne','ti-home-check',TR('Retournés'),nbRetourne)}</div>`;
  const lignes = rows.map(p=>{
    const arts = pretArticlesOf(p);
    const nom = esc(p.client_nom_actuel || p.distributeur_nom || '—');
    const mat = esc(arts.map(a=>a.designation).filter(Boolean).join(', ') || p.designation || '—');
    const serie = esc(arts.map(a=>a.num_serie).filter(Boolean).join(', ') || p.num_serie || '—');
    const sign = p.signed_at ? `<span title="Signé le ${fdate(p.signed_at)}" style="color:#16a34a;margin-left:4px"><i class="ti ti-writing-sign"></i></span>` : '';
    const bdcNum = String(p.bdc_vf||'').trim();
    const bdc = bdcNum
      ? `<span class="mono" style="cursor:pointer;color:var(--accent);text-decoration:underline;text-underline-offset:2px" title="${TR('Ouvrir le bon de commande dans Pennylane')}" onclick="ouvrirPennylaneParNumero('${esc(bdcNum).replace(/'/g,'&#39;')}','bdc')">${esc(bdcNum)}</span>`
      : '<span style="color:var(--text3)">—</span>';
    const L = k => `data-l="${esc(TR(k))}"`;
    const relance = pretARelancer(p) ? `<button class="btn sm" style="color:#E1442E;border-color:#E1442E66;font-weight:600" title="${TR('Offre de prêt toujours pas signée : relancer le distributeur')}${p.nb_relances?' — '+p.nb_relances+' '+TR('relance(s)')+(p.derniere_relance?', '+TR('dernière le')+' '+fdate(p.derniere_relance):''):''}" onclick="relancerPret(${p.id})"><i class="ti ti-bell-ringing"></i>${TR('Relancer')}${p.nb_relances?` (${p.nb_relances})`:''}</button>` : '';
    return `<tr>
      <td class="p-dist" ${L('Distributeur')}>${nom}</td>
      <td class="p-bdc" ${L('N° BDC')}>${bdc}</td>
      <td class="p-mat" ${L('Matériel')} title="${mat}"><div class="p-mat-txt">${mat}</div></td>
      <td class="p-serie mono" ${L('N° de série')}>${serie}</td>
      <td class="p-form" ${L('Formule')}>${esc(PRET_FORMULES[p.formule]||p.formule||'—')}</td>
      <td class="p-rem" ${L('Remise')}>${fdate(p.date_remise)}</td>
      <td class="p-ret" ${L('Retour prévu')}>${pretRetourBadge(p)}${fdate(p.date_retour_prevue)}${p.etat_confirme_at?` <i class="ti ti-shield-check" title="${TR('État confirmé par le distributeur le')} ${fd(String(p.etat_confirme_at).slice(0,10))}" style="color:var(--success)"></i>`:p.etat_demande_at?` <i class="ti ti-hourglass" title="${TR('Confirmation d’état demandée le')} ${fd(String(p.etat_demande_at).slice(0,10))} — ${TR('en attente')}" style="color:var(--warning)"></i>`:''}</td>
      <td class="p-stat" ${L('Statut')}><div class="p-statw"><span style="white-space:nowrap">${pretStatutIcons(p)}${sign}</span>${relance}</div></td>
      <td class="p-act"><div class="p-btns">
        <button class="btn sm" title="Aperçu" onclick="apercuPret(${p.id})"><i class="ti ti-eye"></i></button>
        <button class="btn sm" title="PDF" onclick="exportPretPDF(${p.id})"><i class="ti ti-file-type-pdf"></i></button>
        ${p.retour_demo_id?`<button class="btn sm" title="${TR('Compte rendu Retour démo')}" onclick="rdOuvrir(${p.retour_demo_id})" style="color:#15803d"><i class="ti ti-clipboard-check"></i></button>`:''}
        ${(!p.retour_transfert_id && ['signe','en_cours','retard','prolonge','envoye'].includes(p.statut))?`<button class="btn sm" title="${TR('Organiser le retour du fauteuil (transfert / DSV)')}" onclick="pretOrganiserRetour(${p.id})" style="color:#0d9488"><i class="ti ti-truck-return"></i></button>`:''}
        ${p.nb_docs?`<button class="btn sm" title="${TR('Document(s) signé(s) reçu(s)')}" onclick="modalDocsSignes('pret',${p.id},'${esc(String(p.distributeur_nom||'')).replace(/'/g,'&#39;')}')" style="color:#16a34a"><i class="ti ti-paperclip"></i>${p.nb_docs>1?p.nb_docs:''}</button>`:''}
        <button class="btn sm" title="Lien de signature (test, sans e-mail)" onclick="montrerLienSignature(location.origin+'/pret/'+'${p.token_signature||''}')"><i class="ti ti-link"></i></button>
        <button class="btn sm" title="Envoyer le lien de signature" onclick="envoyerPretLien(${p.id})"><i class="ti ti-mail"></i></button>
        <button class="btn sm" title="Modifier" onclick="modalPret(${p.id})"><i class="ti ti-pencil"></i></button>
        <button class="btn sm danger" title="Supprimer" onclick="supprPret(${p.id})"><i class="ti ti-trash"></i></button>
      </div>
      </td></tr>`;
  }).join('');
  // Mise en page adaptative : tableau sur une ligne au-delà de 1280 px de large ; en dessous, chaque prêt
  // tient sur 2 lignes (identité / matériel, puis formule / dates / statut / actions) — plus rien ne sort du cadre.
  c.innerHTML = `<style>
      #prets-tbl{width:100%;border-collapse:collapse}
      #prets-tbl th,#prets-tbl td{padding:11px 12px;vertical-align:middle}
      #prets-tbl tbody tr{border-top:0.5px solid var(--border-s,#e8eaed)}
      #prets-tbl tbody tr:hover{background:var(--surface-2,rgba(0,0,0,.02))}
      #prets-tbl .p-bdc,#prets-tbl .p-rem,#prets-tbl .p-ret,#prets-tbl .p-serie{white-space:nowrap}
      #prets-tbl .p-form{font-size:13px;min-width:105px}
      #prets-tbl .p-mat{min-width:170px;max-width:320px;line-height:1.35}
      #prets-tbl .p-mat-txt{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
      #prets-tbl .p-statw{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
      #prets-tbl .p-btns{display:flex;flex-wrap:wrap;gap:4px;justify-content:flex-end;width:146px;margin-left:auto}
        #prets-tbl.p-2l,#prets-tbl.p-2l tbody{display:block}
        #prets-tbl.p-2l thead{display:none}
        #prets-tbl.p-2l tbody tr{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));column-gap:14px;row-gap:10px;padding:12px 16px;
          grid-template-areas:"dist dist dist bdc bdc mat mat mat mat serie serie serie" "form form rem rem ret ret stat stat stat stat act act"}
        #prets-tbl.p-2l tbody td{display:block;padding:0;border:0;min-width:0;max-width:none;white-space:normal;overflow-wrap:anywhere}
        #prets-tbl.p-2l tbody td[data-l]::before{content:attr(data-l);display:block;font-size:10.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--text3);font-weight:600;margin-bottom:2px}
        #prets-tbl.p-2l .p-dist{grid-area:dist;font-weight:600} #prets-tbl.p-2l .p-bdc{grid-area:bdc} #prets-tbl.p-2l .p-mat{grid-area:mat}
        #prets-tbl.p-2l .p-serie{grid-area:serie;white-space:normal;word-break:break-all} #prets-tbl.p-2l .p-form{grid-area:form}
        #prets-tbl.p-2l .p-rem{grid-area:rem} #prets-tbl.p-2l .p-ret{grid-area:ret} #prets-tbl.p-2l .p-stat{grid-area:stat}
        #prets-tbl.p-2l .p-act{grid-area:act;align-self:end} #prets-tbl.p-2l .p-btns{width:auto}
        #prets-tbl.p-2l .p-mat-txt{-webkit-line-clamp:3}
      
      @media (max-width:860px){
        #prets-tbl.p-2l tbody tr{grid-template-areas:"dist dist dist dist dist dist dist bdc bdc bdc bdc bdc" "mat mat mat mat mat mat mat serie serie serie serie serie" "form form form form rem rem rem rem ret ret ret ret" "stat stat stat stat stat stat stat act act act act act"}
      }
    </style>
    ${filtres}
    ${rows.length?'':`<div class="empty" style="padding:24px"><i class="ti ti-truck-return"></i>${filtre==='retour'?TR('Aucun retour en cours.'):TR('Aucun prêt retourné.')}</div>`}
    <div class="card" style="padding:0;overflow:auto${rows.length?'':';display:none'}">
    <table class="table" id="prets-tbl"><thead><tr>
      <th>${TR('Distributeur')}</th><th>${TR('N° BDC')}</th><th>${TR('Matériel')}</th><th>${TR('N° de série')}</th><th>${TR('Formule')}</th>
      <th>${TR('Remise')}</th><th>${TR('Retour prévu')}</th><th>${TR('Statut')}</th><th></th>
    </tr></thead><tbody>${lignes}</tbody></table></div>`;
  pretsAdapterLargeur();
}
window.renderPrets = renderPrets;
// Badge « Retour en cours » / « Retourné » (transfert lié au prêt) — clic : ouvre le transfert
function pretRetourBadge(p){
  // Retour sans transfert : le compte rendu Retour démo fait foi (date de réception)
  if(!p.retour_transfert_id && p.retour_demo_id){
    const dr = p.retour_demo_date ? fd(String(p.retour_demo_date).slice(0,10)) : '';
    return `<span title="${esc(TR('Retourné')+(dr?' '+TR('le')+' '+dr:'')+' — '+TR('compte rendu Retour démo')+'\n'+TR('Cliquer pour ouvrir le retour démo'))}" onclick="event.stopPropagation();rdOuvrir(${p.retour_demo_id})" style="cursor:pointer;display:flex;width:max-content;align-items:center;gap:4px;font-size:11.5px;font-weight:600;border-radius:99px;padding:2px 9px;margin-bottom:3px;color:#15803d;background:#E7F6EC"><i class="ti ti-clipboard-check"></i>${TR('Retourné')}${dr?' '+dr.slice(0,5):''}</span>`;
  }
  if(!p.retour_transfert_id) return '';
  const fdt = d => d ? fd(String(d).slice(0,10)) : '';
  const arrive = p.retour_statut==='Arrivé';
  const info = arrive
    ? [TR('Retourné')+(p.retour_date_arrivee?' '+TR('le')+' '+fdt(p.retour_date_arrivee):''), p.retour_arrivee_nom||'']
    : [TR('Retour en cours')+' — '+(p.retour_statut||''),
       p.retour_date_depart?TR('Enlèvement')+' '+fdt(p.retour_date_depart)+(p.retour_creneau?' ('+p.retour_creneau+')':''):TR('Date d’enlèvement à fixer'),
       p.retour_livraison_estimee?TR('Livraison estimée')+' '+p.retour_livraison_estimee:'',
       p.retour_reference?TR('Réservation')+' '+(p.retour_transporteur||'')+' '+p.retour_reference:'',
       p.retour_num_suivi?TR('Suivi')+' '+p.retour_num_suivi:''];
  const titre = info.filter(Boolean).join('\n')+'\n'+TR('Cliquer pour ouvrir le transfert');
  const lib = arrive ? TR('Retourné')+(p.retour_date_arrivee?' '+fdt(p.retour_date_arrivee).slice(0,5):'')
                     : TR('Retour en cours')+(p.retour_date_depart?' · '+fdt(p.retour_date_depart).slice(0,5):'');
  return `<span title="${esc(titre)}" onclick="event.stopPropagation();modalTransfert(${p.retour_transfert_id})" style="cursor:pointer;display:flex;width:max-content;align-items:center;gap:4px;font-size:11.5px;font-weight:600;border-radius:99px;padding:2px 9px;margin-bottom:3px;${arrive?'color:#15803d;background:#E7F6EC':'color:#0d9488;background:#E6F6F4'}"><i class="ti ${arrive?'ti-home-check':'ti-truck-return'}"></i>${lib}</span>`;
}
window.pretRetourBadge = pretRetourBadge;
// 2 lignes par prêt si l'écran fait moins de 1280 px de large, ou si le tableau dépasse du cadre
function pretsAdapterLargeur(){
  const t = document.getElementById('prets-tbl'); if(!t) return;
  t.classList.remove('p-2l');
  if(window.innerWidth < 1280 || t.scrollWidth > t.parentElement.clientWidth + 2) t.classList.add('p-2l');
}
window.addEventListener('resize', ()=>{ clearTimeout(window._pretsRz); window._pretsRz = setTimeout(()=>{ if(STATE.view==='prets') pretsAdapterLargeur(); }, 150); });

async function modalPret(id, prefillClientId){
  await ensureClientsCache();
  window._PRET_PL_CLIENT = null;
  let p = { formule:'essai_court', statut:'brouillon' };
  if(id){ try{ p = await API.pret(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; } }
  else if(prefillClientId){
    try{ const cl = await API.client(prefillClientId);
      p.client_id = cl.id; p.distributeur_nom = cl.nom; p.contact = cl.contact||''; p.email = cl.email||'';
      p.tel = cl.tel||cl.portable||''; p.adresse = [cl.adresse, cl.cp, cl.ville].filter(Boolean).join(' ');
    }catch(e){}
  }
  // liste de noms pour l'autocomplétion (datalist) ; noms dédoublonnés
  const noms = [...new Set((window._clientsCache||[]).map(c=>c.nom).filter(Boolean))];
  const dl = noms.map(n=>`<option value="${esc(n)}">`).join('');
  // articles : soit la liste enregistrée, soit une ligne dérivée de l'ancien format
  let arts = Array.isArray(p.articles) ? p.articles : (typeof p.articles==='string' && p.articles ? (()=>{try{return JSON.parse(p.articles);}catch(_){return [];}})() : []);
  if(!arts.length && (p.designation || p.num_serie || p.valeur_ht!=null)) arts = [{designation:p.designation||'', reference:'', num_serie:p.num_serie||'', prix:(p.valeur_ht!=null?p.valeur_ht:'')}];
  if(!arts.length) arts = [{designation:'',reference:'',num_serie:'',prix:''}];
  const today = new Date().toISOString().slice(0,10);
  showModal(`
    <div class="modal-header"><i class="ti ti-file-certificate" style="color:var(--accent)"></i><h2>${id?TR('Modifier le bon de prêt'):TR('Nouveau bon de prêt')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <input type="hidden" id="pret-id" value="${id||''}">
      <input type="hidden" id="pret-client-id" value="${p.client_id||''}">
      <input type="hidden" id="pret-liv-id" value="${p.livraison_client_id||''}">
      <input type="hidden" id="pret-bdc-vfid" value="${esc(p.bdc_vf_id||'')}">
      <div class="form-group" style="position:relative"><label class="form-label">${TR('Distributeur emprunteur')}</label>
        <input class="form-input" id="pret-client-search" autocomplete="off" placeholder="${TR('Taper le nom du distributeur…')}" value="${esc(p.distributeur_nom||'')}" oninput="pretDistribInput('pret-client')" onfocus="pretDistribSearch('pret-client',this.value)" onblur="setTimeout(function(){var d=document.getElementById('pret-client-drop');if(d)d.style.display='none'},150)">
        <div id="pret-client-drop" class="piece-dropdown" style="display:none"></div></div>
      <div id="pret-cc-hint" style="margin:-4px 0 8px"></div>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">${TR('Contact')}</label><input class="form-input" id="pret-contact" value="${esc(p.contact||'')}"></div>
        <div class="form-group"><label class="form-label">${TR('Email')}</label><input class="form-input" id="pret-email" type="email" value="${esc(p.email||'')}"></div>
        <div class="form-group"><label class="form-label">${TR('Téléphone')}</label><input class="form-input" id="pret-tel" value="${esc(fmtTel(p.tel||''))}"></div>
        <div class="form-group"><label class="form-label">${TR('Formule')}</label>
          <select class="form-input" id="pret-formule" onchange="pretFormuleChange()">
            <option value="essai_court" ${p.formule!=='long_terme'?'selected':''}>${PRET_FORMULES.essai_court}</option>
            <option value="long_terme" ${p.formule==='long_terme'?'selected':''}>${PRET_FORMULES.long_terme}</option>
          </select></div>
        <div class="form-group" id="pret-duree-jours-wrap" style="${p.formule==='long_terme'?'display:none':''}"><label class="form-label">${TR("Durée de l'essai (jours, 30 max)")}</label>
          <input class="form-input" id="pret-duree" type="number" min="1" max="30" placeholder="30" value="${p.duree_essai||''}" oninput="if(+this.value>30)this.value=30;pretMajRetour(true)"></div>
        <div class="form-group" id="pret-duree-mois-wrap" style="${p.formule==='long_terme'?'':'display:none'}"><label class="form-label">${TR('Durée du prêt long terme')}</label>
          <select class="form-input" id="pret-duree-mois" onchange="pretMajRetour(true)">${[3,6].map(m=>`<option value="${m}" ${(+p.duree_mois||3)===m?'selected':''}>${m} ${TR('mois')}</option>`).join('')}</select></div>
      </div>
      <div class="form-group"><label class="form-label">${TR('Adresse du distributeur')}</label><input class="form-input" id="pret-adresse" value="${esc(p.adresse||'')}"></div>
      <div class="form-group" style="margin-bottom:6px">
        <label style="display:flex;align-items:center;gap:8px;font-size:14px;cursor:pointer;font-weight:500">
          <input type="checkbox" id="pret-liv-autre" ${p.livraison_autre?'checked':''} onchange="pretToggleLivraison()" style="accent-color:var(--accent)">
          ${TR('Autre adresse de livraison')}</label>
      </div>
      <div id="pret-liv-block" style="${p.livraison_autre?'':'display:none'};border-left:2px solid var(--border);padding-left:12px;margin-bottom:10px">
        <div class="form-group" style="position:relative"><label class="form-label">${TR('Distributeur / destinataire de livraison')}</label>
          <input class="form-input" id="pret-liv-search" autocomplete="off" placeholder="${TR('Distributeur enregistré, ou saisie manuelle…')}" value="${esc(p.livraison_nom||'')}" oninput="pretDistribInput('pret-liv')" onfocus="pretDistribSearch('pret-liv',this.value)" onblur="setTimeout(function(){var d=document.getElementById('pret-liv-drop');if(d)d.style.display='none'},150)">
          <div id="pret-liv-drop" class="piece-dropdown" style="display:none"></div></div>
        <div class="form-group"><label class="form-label">${TR('Adresse de livraison')}</label><input class="form-input" id="pret-liv-adresse" value="${esc(p.livraison_adresse||'')}"></div>
      </div>
      <div class="form-group"><label class="form-label">${TR('N° de bon de commande (Pennylane / VosFactures)')}</label>
        <div style="display:flex;gap:6px">
          <input class="form-input mono" id="pret-bdc-vf" value="${esc(p.bdc_vf||'')}" placeholder="ex. BC-2026-08-2" style="flex:1">
          <button type="button" class="btn sm" title="Ouvrir la pièce" onclick="ouvrirPretVF()"><i class="ti ti-external-link"></i></button>
          <button type="button" class="btn sm primary" onclick="importerPretVF()" title="Récupérer distributeur et matériel depuis la pièce"><i class="ti ti-download"></i> ${TR('Importer')}</button>
        </div>
        <div id="pret-vf-msg" style="font-size:12px;color:var(--text3);margin-top:3px"></div></div>
      <div class="form-group">
        <label class="form-label" style="display:flex;justify-content:space-between;align-items:center">${TR('Matériel prêté')}
          <button type="button" class="btn sm" onclick="addPretArticle()"><i class="ti ti-plus"></i> ${TR('Ajouter')}</button></label>
        <div style="display:grid;grid-template-columns:1fr 90px 120px 90px 30px;gap:6px;font-size:12px;color:var(--text3);margin-bottom:4px;padding:0 2px">
          <span>${TR('Désignation / Modèle')}</span><span>${TR('Réf.')}</span><span>${TR('N° de série')}</span><span>${TR('Prix HT (€)')}</span><span></span></div>
        <div id="pret-articles"></div>
        <div style="font-size:12px;color:var(--text3);margin-top:5px"><i class="ti ti-info-circle" style="font-size:13px;margin-right:2px;color:var(--accent)"></i>${TR('Renseignez le n° de série du fauteuil : le prêt est alors rattaché à l’unité dans le Parc démo (détenteur et échéance suivis automatiquement).')}</div>
        <div style="text-align:right;font-size:14px;margin-top:6px">${TR('Total HT')} : <b id="pret-total">0,00 €</b></div>
      </div>
      <div class="grid-2" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">
        <div class="form-group"><label class="form-label">${TR('Date de départ (expédition)')}</label><input class="form-input" id="pret-depart" type="date" value="${(p.date_depart||'').slice(0,10)}" onchange="pretMajRetour(true)"></div>
        <div class="form-group"><label class="form-label">${p.date_livraison_effective?TR('Début du prêt (livraison effective)'):TR('Début du prêt (≈ livraison)')}</label><input class="form-input" id="pret-remise" type="date" value="${(p.date_remise||'').slice(0,10)||today}" onchange="pretMajRetour(true)"></div>
        <div class="form-group"><label class="form-label">${p.date_livraison_effective?TR('Date de retour prévue'):TR('Retour prévu (prévisionnel)')}</label><input class="form-input" id="pret-retour" type="date" value="${(p.date_retour_prevue||'').slice(0,10)}"></div>
      </div>
      <div style="font-size:12px;color:var(--text3);margin:-6px 0 10px"><i class="ti ti-info-circle" style="color:var(--accent)"></i> ${TR('Essai court (offre 15-30 j) : retour prévisionnel = date de départ + 30 jours minimum (à défaut, début du prêt + 30 j). Le prêt démarre à la livraison effective : une fois confirmée ci-dessous, le retour est recalculé (livraison + 30 j).')}</div>
      ${id?`<div class="card" style="padding:12px 14px;margin:0 0 12px;border:1px solid var(--border-s)">
        <div style="font-weight:700;margin-bottom:8px"><i class="ti ti-truck-delivery" style="color:var(--accent)"></i> ${TR('Expédition et livraison')}</div>
        <div style="display:grid;grid-template-columns:140px 1fr 160px;gap:8px">
          <div class="form-group" style="margin:0"><label class="form-label">${TR('Transporteur')}</label><select class="form-input" id="pret-transp">${['UPS','DSV','La Poste','Chronopost'].map(t=>`<option ${(p.transporteur||'UPS')===t?'selected':''}>${t}</option>`).join('')}</select></div>
          <div class="form-group" style="margin:0"><label class="form-label">${TR('N° de suivi')}</label><input class="form-input mono" id="pret-suivi" value="${esc(p.num_suivi||'')}"></div>
          <div class="form-group" style="margin:0"><label class="form-label">${TR('Livraison estimée')}</label><input class="form-input" id="pret-liv-est" type="date" value="${(p.date_livraison_estimee||'').slice(0,10)}"></div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;margin-top:8px;flex-wrap:wrap">
          <button type="button" class="btn sm" onclick="pretSuiviMail(${id},true)"><i class="ti ti-eye"></i>${TR('Aperçu du mail')}</button>
          <button type="button" class="btn sm primary" onclick="pretSuiviMail(${id},false)"><i class="ti ti-mail-forward"></i>${TR('Envoyer le suivi au distributeur')}</button>
          <span style="font-size:12px;color:var(--text3)">${p.suivi_envoye_at?TR('Dernier envoi le')+' '+fd(String(p.suivi_envoye_at).slice(0,10)):TR('copie à sav@eloflex.fr')}</span>
        </div>
        <div style="border-top:0.5px solid var(--border-s);margin-top:10px;padding-top:10px;display:flex;gap:8px;align-items:end;flex-wrap:wrap">
          <div class="form-group" style="margin:0"><label class="form-label">${TR('Livraison effective (début du prêt)')}</label><input class="form-input" id="pret-liv-eff" type="date" value="${(p.date_livraison_effective||'').slice(0,10)}"></div>
          <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;margin-bottom:8px"><input type="checkbox" id="pret-liv-mail" checked> ${TR('Prévenir le distributeur par e-mail')}</label>
          <button type="button" class="btn sm success" style="margin-bottom:4px" onclick="pretLivraisonEffective(${id})"><i class="ti ti-package-import"></i>${TR('Confirmer la livraison')}</button>
        </div>
        ${p.date_livraison_effective?`<div style="font-size:12px;color:#15803d;margin-top:6px"><i class="ti ti-check"></i> ${TR('Prêt démarré le')} ${fd(String(p.date_livraison_effective).slice(0,10))} — ${TR('retour prévu le')} ${fd(String(p.date_retour_prevue||'').slice(0,10))}</div>`:''}
      </div>`:''}
      ${id?`<div id="pret-liens-fauteuil"></div><div id="pret-retour-zone" style="margin:0 0 12px"></div>`:''}
      ${id?`<div id="etat-zone-prets" style="margin:0 0 12px"></div>`:''}
      <div class="form-group"><label class="form-label">${TR('Observations sur l\'état initial')}</label><textarea class="form-input" id="pret-obs" rows="2">${esc(p.observations||'')}</textarea></div>
      <div class="form-group"><label class="form-label">${TR("Conditions particulières de l'essai")} <span style="font-weight:400;color:var(--text3)">(${TR('reprises de la description Pennylane de la référence ESSAI-… — une condition par ligne')})</span></label>
        <textarea class="form-input" id="pret-conditions" rows="5" style="font-size:13px">${esc(p.conditions_essai||'')}</textarea></div>
      <p style="font-size:12px;color:var(--text3);margin:0">${TR('Rappel automatique : Essai court → avant l\'échéance de retour (retour proposé à +30 j de la remise). Prêt long terme → rappel périodique (bilan trimestriel).')}</p>
    </div>
    <div class="modal-footer">
      ${id && pretARelancer(p) ? `<button class="btn" style="color:#E1442E" onclick="closeModal();relancerPret(${id})"><i class="ti ti-bell-ringing"></i>${TR('Relancer la signature')}</button>` : ''}
      ${id && hasAccess('retours-demo') ? `<button class="btn" style="margin-right:auto" title="${TR('Compte rendu de réception du fauteuil retourné (photos, contrôle, pièces, forfaits)')}" onclick="closeModal();rdNouveau({pret_id:${id}})"><i class="ti ti-clipboard-check"></i>${TR('Retour démo')}</button>` : ''}
      <button class="btn" onclick="closeModal()">${t('btn_annuler')||'Annuler'}</button>
      <button class="btn primary" onclick="savePret()"><i class="ti ti-check"></i>${t('btn_enregistrer')||'Enregistrer'}</button>
    </div>`);
  arts.forEach(a=>addPretArticle(a));
  pretMajTotal();
  pretMajRetour();
  if(p.client_id) majContratCadreHint(p.client_id);
  if(id) etatZone('prets', id);
  if(id) pretRetourZone(id, p.statut);
  if(id) liensFauteuilAfficher('prets', id, 'pret-liens-fauteuil');
}
window.modalPret = modalPret;
// Fenêtre du prêt : transfert de retour lié, ou bouton pour l'organiser
async function pretRetourZone(id, statut){
  const z=document.getElementById('pret-retour-zone'); if(!z) return;
  let r=null; try{ r=(await API.prets()).find(x=>x.id===id); }catch(_){}
  if(!document.getElementById('pret-retour-zone')) return;
  if(r && r.retour_transfert_id){
    const fdt=d=>d?fd(String(d).slice(0,10)):'';
    const arrive=r.retour_statut==='Arrivé';
    z.innerHTML=`<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:${arrive?'#EEF7F1':'#E6F6F4'};border:0.5px solid ${arrive?'#A7D7B8':'#9ED9D1'};border-radius:10px;padding:8px 12px;font-size:13px">
      <i class="ti ${arrive?'ti-home-check':'ti-truck-return'}" style="font-size:19px;color:${arrive?'var(--success)':'#0d9488'}"></i>
      <div style="flex:1;min-width:180px"><b>${arrive?TR('Fauteuil retourné'):TR('Retour en cours')}</b> — ${esc(r.retour_statut||'')}
        <div style="font-size:12px;color:var(--text3)">${[r.retour_date_depart?TR('Enlèvement')+' '+fdt(r.retour_date_depart)+(r.retour_creneau?' ('+esc(r.retour_creneau)+')':''):'', arrive&&r.retour_date_arrivee?TR('Arrivé le')+' '+fdt(r.retour_date_arrivee):'', r.retour_reference?esc((r.retour_transporteur||'')+' '+r.retour_reference):'', r.retour_num_suivi?TR('Suivi')+' '+esc(r.retour_num_suivi):''].filter(Boolean).join(' · ')||TR('Transfert créé, enlèvement à planifier')}</div></div>
      <button class="btn sm" type="button" onclick="closeModal();setTimeout(()=>modalTransfert(${r.retour_transfert_id}),150)"><i class="ti ti-arrows-exchange"></i>${TR('Ouvrir le transfert')}</button>
      ${r.retour_demo_id?`<button class="btn sm" type="button" style="color:#15803d" onclick="closeModal();setTimeout(()=>rdOuvrir(${r.retour_demo_id}),150)"><i class="ti ti-clipboard-check"></i>${TR('Retour démo')}</button>`
        :arrive?`<button class="btn sm" type="button" style="color:#15803d" onclick="closeModal();setTimeout(()=>pretCreerRetourDemo(${id},${r.retour_transfert_id}),150)"><i class="ti ti-clipboard-plus"></i>${TR('Créer le retour démo')}</button>`:''}</div>`;
  } else if(!['cloture','rachete','brouillon'].includes(statut)){
    z.innerHTML=`<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;border:1px dashed #9ED9D1;border-radius:10px;padding:8px 12px;font-size:13px">
      <i class="ti ti-truck-return" style="font-size:19px;color:#0d9488"></i>
      <div style="flex:1;min-width:180px"><b>${TR('Retour du fauteuil')}</b><div style="font-size:12px;color:var(--text3)">${TR('Crée le transfert (fauteuil, distributeur, arrivée SAV Lagord pré-remplis) : déposez-y les PDF DSV. Le prêt passe « Retour en cours », puis « Retourné » à l’arrivée (le compte rendu Retour démo vous est alors proposé).')}</div></div>
      <button class="btn sm" type="button" style="color:#0d9488;border-color:#9ED9D1" onclick="pretOrganiserRetour(${id})"><i class="ti ti-truck-return"></i>${TR('Organiser le retour')}</button>
      <button class="btn sm" type="button" title="${TR('Le fauteuil est déjà revenu sans transfert enregistré (déposé par le distributeur…)')}" onclick="pretRetourneSansTransfert(${id})"><i class="ti ti-home-check"></i>${TR('Déjà retourné')}</button></div>`;
  } else if(statut==='cloture' && r && r.retour_demo_id){
    z.innerHTML=`<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:#EEF7F1;border:0.5px solid #A7D7B8;border-radius:10px;padding:8px 12px;font-size:13px">
      <i class="ti ti-home-check" style="font-size:19px;color:var(--success)"></i><div style="flex:1"><b>${TR('Fauteuil retourné')}</b></div>
      <button class="btn sm" type="button" style="color:#15803d" onclick="closeModal();setTimeout(()=>rdOuvrir(${r.retour_demo_id}),150)"><i class="ti ti-clipboard-check"></i>${TR('Retour démo')}</button></div>`;
  } else z.innerHTML='';
}
window.pretRetourZone = pretRetourZone;

// ── Retour d'un fauteuil : confirmation d'état par le distributeur (transferts, prêts) ──
// Même fonctionnement que la confirmation des commandes : on demande par mail, puis on glisse sa réponse (Outlook).
function _etatUrl(prefix, id, quoi, docId){
  const base = prefix==='prets' ? '/prets/'+id+'/etat' : '/transferts/'+id+'/etat';
  return quoi==='demande' ? base+'/demande' : quoi==='doc' ? base+'/'+docId : base;
}
async function etatZone(prefix, id){
  const z=document.getElementById('etat-zone-'+prefix); if(!z) return;
  let r={docs:[]}; try{ r=await API.get(_etatUrl(prefix,id)); }catch(_){}
  const docs=r.docs||[];
  const fdt=iso=>{ if(!iso) return ''; const d=new Date(iso); return isNaN(d)?'':d.toLocaleDateString('fr-FR')+' '+d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'}); };
  const ico=m=>/outlook|rfc822/.test(m||'')?'ti-mail':/pdf/.test(m||'')?'ti-file-type-pdf':/image/.test(m||'')?'ti-photo':'ti-file-text';
  const etat = r.etat_confirme_at ? `<span class="badge g" style="font-size:11.5px"><i class="ti ti-shield-check"></i> ${TR('État confirmé le')} ${fdt(r.etat_confirme_at).slice(0,10)}</span>`
    : r.etat_demande_at ? `<span class="badge attente" style="font-size:11.5px"><i class="ti ti-hourglass"></i> ${TR('Demandée le')} ${fdt(r.etat_demande_at).slice(0,10)}${r.etat_demande_a?' ('+esc(r.etat_demande_a)+')':''} — ${TR('en attente de réponse')}</span>`
    : `<span style="font-size:12px;color:var(--text3)">${TR('Pas encore demandée')}</span>`;
  z.innerHTML=`<div style="border:0.5px solid var(--border-s);border-radius:10px;padding:10px 12px;background:var(--surface)">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
      <span style="font-size:13px;font-weight:700"><i class="ti ti-package" style="color:var(--accent)"></i> ${TR('Retour : confirmation d’état du distributeur')}</span>${r&&r.lie?`<span style="font-size:11.5px;color:var(--text3)" title="${TR('Les réponses et la demande sont communes au prêt et à son transfert de retour')}"><i class="ti ti-link"></i> ${r.lie.prefix==='prets'?TR('partagée avec le prêt'):TR('partagée avec le transfert de retour')}</span>`:''}
      ${etat}<span style="flex:1"></span>
      ${r.etat_confirme_at?'':`<button class="btn sm" type="button" onclick="etatDemande('${prefix}',${id})" title="${TR('Bon état général, carton d’origine avec mousses de protection, accessoires')}"><i class="ti ti-mail-forward"></i> ${r.etat_demande_at?TR('Relancer'):TR('Demander la confirmation')}</button>`}
    </div>
    ${docs.map(d=>{ const a=d.apercu||{}; return `<div style="border:0.5px solid var(--border-s);border-radius:8px;padding:7px 10px;margin-bottom:6px">
      <div style="display:flex;align-items:center;gap:8px"><i class="ti ${ico(d.mime)}" style="color:var(--accent)"></i>
        <a href="/api/documents-signes/fichier/${d.id}" target="_blank" rel="noopener" style="font-weight:600;color:var(--accent);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.objet||d.nom||'')}</a>
        <span style="font-size:11.5px;color:var(--text3);white-space:nowrap">${esc(a.date?fdt(a.date):fdt(d.created_at))}</span>
        <button class="btn sm" type="button" title="${TR('Supprimer')}" onclick="etatSupprimer('${prefix}',${id},${d.id})"><i class="ti ti-trash"></i></button></div>
      ${a.de?`<div style="font-size:12px;color:var(--text2);margin-top:3px">${TR('De')} : ${esc(a.de)}</div>`:''}
      ${a.texte?`<details style="margin-top:4px"><summary style="cursor:pointer;font-size:12px;color:var(--text2)">${esc(a.texte.replace(/\s+/g,' ').slice(0,110))}${a.texte.length>110?'…':''}</summary><div style="white-space:pre-wrap;font-size:12.5px;max-height:240px;overflow:auto;margin-top:4px;padding:6px 8px;background:var(--bg);border-radius:6px">${esc(a.texte)}</div></details>`:''}
      ${a.erreur?`<div style="font-size:12px;color:var(--warning)">${esc(a.erreur)} — ${TR('le fichier reste téléchargeable')}</div>`:''}</div>`; }).join('')}
    <div tabindex="0" style="border:1.5px dashed var(--border);border-radius:8px;padding:10px;text-align:center;font-size:13px;color:var(--text2);cursor:pointer;outline:none"
      ondragover="event.preventDefault();this.style.borderColor='var(--accent)'" ondragleave="this.style.borderColor=''"
      ondrop="event.preventDefault();this.style.borderColor='';etatDepot('${prefix}',${id},event.dataTransfer)"
      onpaste="etatDepot('${prefix}',${id},event.clipboardData,event)"
      onclick="if(event.target===this||event.target.tagName==='SPAN'||event.target.tagName==='I')document.getElementById('etat-file-${prefix}').click()">
      <i class="ti ti-mail-down" style="font-size:18px;color:var(--accent)"></i>
      <span>${TR('Glissez ici la réponse du distributeur depuis Outlook')}</span><br>
      <span style="font-size:11.5px;color:var(--text3)">${TR('ou cliquez pour choisir un fichier (.msg, .eml, PDF, photo) · ou cliquez puis Ctrl+V pour coller une capture')}</span>
      <input type="file" id="etat-file-${prefix}" accept=".msg,.eml,.pdf,.png,.jpg,.jpeg,.webp,.txt,message/rfc822,application/pdf,image/*" multiple style="display:none" onchange="etatDepot('${prefix}',${id},{files:this.files});this.value=''">
    </div>
    <details style="margin-top:6px"><summary style="cursor:pointer;font-size:12px;color:var(--text2)">${TR('…ou coller le texte de la réponse')}</summary>
      <textarea class="form-input" id="etat-texte-${prefix}" rows="3" style="margin-top:6px"></textarea>
      <button class="btn sm" type="button" style="margin-top:6px" onclick="etatTexte('${prefix}',${id})"><i class="ti ti-device-floppy"></i>${TR('Enregistrer le texte')}</button></details>
    <div id="etat-msg-${prefix}" style="font-size:12px;margin-top:4px"></div></div>`;
}
async function etatDepot(prefix, id, dt, ev){
  const fichiers=[...((dt&&dt.files)||[])], msg=document.getElementById('etat-msg-'+prefix);
  if(!fichiers.length){
    const t=dt && dt.getData ? (dt.getData('text/plain')||'') : '';
    if(ev && t.trim()){ ev.preventDefault(); const ta=document.getElementById('etat-texte-'+prefix); if(ta){ ta.value=t; ta.closest('details').open=true; ta.focus(); } return; }
    if(ev) return;
    if(msg) msg.innerHTML=`<span style="color:var(--warning)">${TR("Outlook n'a pas transmis le mail au navigateur. Glissez-le d'abord sur le bureau, puis déposez le fichier ici.")}</span>`;
    return;
  }
  if(ev) ev.preventDefault();
  for(const f of fichiers){
    if(f.size>15*1024*1024){ toast(TR('Fichier trop lourd (15 Mo max)')+' : '+f.name,'ti-alert-circle','var(--danger)'); continue; }
    if(msg) msg.innerHTML=`<i class="ti ti-loader-2"></i> ${TR('Enregistrement de')} ${esc(f.name||TR('la capture'))}…`;
    try{ const data=await _lireDataURL(f); const nom=f.name || ('capture-'+new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')+'.png');
      await API.post(_etatUrl(prefix,id),{ fichier:{ nom, data } }); }
    catch(e){ if(msg) msg.innerHTML=`<span style="color:var(--danger)">${esc(e.message)}</span>`; return; }
  }
  toast(TR('Réponse du distributeur enregistrée : état confirmé'),'ti-shield-check','var(--success)'); etatZone(prefix,id);
}
async function etatTexte(prefix, id){
  const t=(document.getElementById('etat-texte-'+prefix)||{}).value||'';
  if(!t.trim()){ alert(TR('Collez d’abord le texte du mail.')); return; }
  try{ await API.post(_etatUrl(prefix,id),{ texte:t }); toast(TR('Réponse du distributeur enregistrée : état confirmé'),'ti-shield-check','var(--success)'); etatZone(prefix,id); }
  catch(e){ alert(e.message); }
}
async function etatSupprimer(prefix, id, docId){
  if(!confirm(TR('Supprimer ce document ?'))) return;
  try{ await API.del(_etatUrl(prefix,id,'doc',docId)); etatZone(prefix,id); }catch(e){ alert(e.message); }
}
// Demande de confirmation : aperçu modifiable dans une fenêtre superposée (le formulaire ouvert reste en place)
async function etatDemande(prefix, id){
  let a; try{ a=await API.post(_etatUrl(prefix,id,'demande'),{apercu:true}); }catch(e){ toast(e.message,'ti-alert-circle','var(--danger)'); return; }
  const ov=document.createElement('div'); ov.id='etat-dem-ov';
  ov.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:10050;display:flex;align-items:center;justify-content:center';
  ov.innerHTML=`<div style="background:#fff;border-radius:14px;width:680px;max-width:94vw;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,.25)">
    <div style="padding:14px 18px;border-bottom:0.5px solid var(--border);font-weight:700"><i class="ti ti-mail-forward" style="color:var(--accent)"></i> ${TR('Demander la confirmation d’état')} — ${esc(a.distributeur||'')}</div>
    <div style="padding:14px 18px;overflow:auto">
      <label class="form-label">${TR('À')}</label><input class="form-input" id="etd-to" value="${esc(a.to||'')}" placeholder="adresse@exemple.fr" style="margin-bottom:8px">
      <label class="form-label">${TR('Objet')}</label><input class="form-input" id="etd-subj" value="${esc(a.subject||'')}" style="margin-bottom:8px">
      <div id="etd-body" contenteditable="true" style="border:1px solid var(--border);border-radius:8px;padding:12px;max-height:380px;overflow:auto;outline:none"></div>
      <div style="font-size:12px;color:var(--text3);margin-top:6px">${TR('Copie à')} sav@eloflex.fr · ${TR('texte modifiable avant envoi')}</div>
      <div id="etd-msg" style="font-size:13px;margin-top:6px"></div></div>
    <div style="padding:12px 18px;border-top:0.5px solid var(--border);display:flex;justify-content:flex-end;gap:8px">
      <button class="btn" onclick="document.getElementById('etat-dem-ov').remove()">${TR('Annuler')}</button>
      <button class="btn primary" id="etd-go" onclick="etatDemandeEnvoyer('${prefix}',${id})"><i class="ti ti-send"></i>${TR('Envoyer')}</button></div></div>`;
  document.body.appendChild(ov); document.getElementById('etd-body').innerHTML=a.html;
}
async function etatDemandeEnvoyer(prefix, id){
  const to=gv('etd-to').trim(), m=document.getElementById('etd-msg'), b=document.getElementById('etd-go');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+/.test(to)){ m.innerHTML='<span style="color:var(--danger)">'+TR('Adresse e-mail invalide')+'</span>'; return; }
  b.disabled=true; m.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Envoi…');
  try{ await API.post(_etatUrl(prefix,id,'demande'),{email:to,subject:gv('etd-subj'),html:document.getElementById('etd-body').innerHTML});
    document.getElementById('etat-dem-ov').remove(); toast(TR('Demande envoyée à')+' '+to,'ti-mail-check','var(--success)'); etatZone(prefix,id); }
  catch(e){ b.disabled=false; m.innerHTML='<span style="color:var(--danger)">'+esc(e.message)+'</span>'; }
}
Object.assign(window,{ etatZone, etatDepot, etatTexte, etatSupprimer, etatDemande, etatDemandeEnvoyer });

function pretArticleRowHTML(a){
  a = a || {};
  return `<div class="pret-art-row" style="display:grid;grid-template-columns:1fr 90px 120px 90px 30px;gap:6px;margin-bottom:5px">
    <input class="form-input pa-des" value="${esc(a.designation||'')}" placeholder="Eloflex …">
    <input class="form-input pa-ref" value="${esc(a.reference||'')}">
    <input class="form-input mono pa-ser" value="${esc(a.num_serie||'')}">
    <input class="form-input pa-prix" type="number" step="0.01" value="${a.prix!=null&&a.prix!==''?a.prix:''}" oninput="pretMajTotal()">
    <button type="button" class="btn sm danger" onclick="this.closest('.pret-art-row').remove();pretMajTotal()"><i class="ti ti-x"></i></button>
  </div>`;
}
function addPretArticle(a){ const c=$('pret-articles'); if(!c) return; c.insertAdjacentHTML('beforeend', pretArticleRowHTML(a&&a.designation!==undefined?a:{})); }
window.addPretArticle = addPretArticle;
function lirePretArticles(){
  return [...document.querySelectorAll('#pret-articles .pret-art-row')].map(r=>({
    designation:(r.querySelector('.pa-des').value||'').trim(),
    reference:(r.querySelector('.pa-ref').value||'').trim(),
    num_serie:(r.querySelector('.pa-ser').value||'').trim(),
    prix: r.querySelector('.pa-prix').value!==''?parseFloat(r.querySelector('.pa-prix').value):null
  })).filter(a=>a.designation||a.reference||a.num_serie||a.prix!=null);
}
function pretMajTotal(){
  const tot = lirePretArticles().reduce((s,a)=>s+(a.prix||0),0);
  const el=$('pret-total'); if(el) el.textContent = tot.toLocaleString('fr-FR',{minimumFractionDigits:2,maximumFractionDigits:2})+' €';
}
window.pretMajTotal = pretMajTotal;
// Retour prévu adapté à la formule : Essai court → remise + 30 j.
// force=true (changement de date de remise) recalcule ; sinon ne remplit que si vide.
function pretMajRetour(force){
  const f = gv('pret-formule'); const remise = gv('pret-remise'); const ret = $('pret-retour');
  // Essai court : base = date de départ (expédition) tant que la livraison effective n'est pas confirmée
  const livEff = gv('pret-liv-eff'), depart = gv('pret-depart');
  const base = (f !== 'long_terme' && !livEff && depart) ? depart : remise;
  if(!ret || !base || !(force || !ret.value)) return;
  const d = new Date(base+'T12:00:00'); if(isNaN(d)) return;
  if(f==='long_terme'){
    const m = parseInt(gv('pret-duree-mois'),10) || 3, j = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth()+m); d.setDate(Math.min(j, new Date(d.getFullYear(), d.getMonth()+1, 0).getDate()));
  } else d.setDate(d.getDate() + 30);   // offre 15-30 j : 30 jours minimum
  ret.value = d.toISOString().slice(0,10);
}
window.pretMajRetour = pretMajRetour;
function pretFormuleChange(){
  const lt = gv('pret-formule')==='long_terme';
  const a=$('pret-duree-jours-wrap'), b=$('pret-duree-mois-wrap'); if(a) a.style.display=lt?'none':''; if(b) b.style.display=lt?'':'none';
  pretMajRetour(true);
}
window.pretFormuleChange = pretFormuleChange;
// Expédition : envoi du n° de suivi au distributeur (copie sav@eloflex.fr), avec aperçu
async function pretSuiviMail(id, apercu){
  const body = { transporteur: gv('pret-transp'), num_suivi: (gv('pret-suivi')||'').trim(), date_estimee: gv('pret-liv-est')||null, email: gv('pret-email')||null, apercu: !!apercu };
  if(!body.num_suivi){ alert(TR('Indiquez d’abord le n° de suivi.')); return; }
  if(!apercu && !confirm(TR('Envoyer le suivi')+' '+body.transporteur+' '+body.num_suivi+' '+TR('à')+' '+(body.email||'?')+'\n('+TR('copie à')+' sav@eloflex.fr) ?')) return;
  try{
    const r = await API.post(`/prets/${id}/envoyer-suivi`, body);
    if(apercu){
      const w = window.open('', '_blank');
      if(w){ w.document.write(`<title>${esc(r.sujet)}</title><div style="font-family:Arial;font-size:13px;color:#555;max-width:600px;margin:10px auto"><b>${TR('À')} :</b> ${esc(r.to||'—')} · <b>Cc :</b> ${esc(r.cc)}<br><b>${TR('Objet')} :</b> ${esc(r.sujet)}</div><hr>`+r.html); w.document.close(); }
      return;
    }
    toast(TR('Suivi envoyé à ')+r.to+' (cc sav@eloflex.fr)','ti-mail-check','var(--success)');
  }catch(e){ alert(e.message); }
}
// Livraison effective : début réel du prêt, retour recalculé (+ e-mail au distributeur)
async function pretLivraisonEffective(id){
  const date = gv('pret-liv-eff'); if(!date){ alert(TR('Indiquez la date de livraison effective.')); return; }
  const envoyer = !!($('pret-liv-mail')||{}).checked;
  if(!confirm(TR('Le prêt démarre le')+' '+fd(date)+'. '+TR('La date de retour sera recalculée selon la durée du prêt.')+(envoyer?'\n'+TR('Un e-mail de confirmation sera envoyé au distributeur (copie sav@eloflex.fr).'):'')+'\n'+TR('Continuer ?'))) return;
  try{
    const r = await API.post(`/prets/${id}/livraison-effective`, { date, envoyer, email: gv('pret-email')||null });
    const rt = $('pret-retour'); if(rt) rt.value = r.retour; const rm = $('pret-remise'); if(rm) rm.value = r.debut;
    toast(TR('Prêt démarré le')+' '+fd(r.debut)+' — '+TR('retour le')+' '+fd(r.retour)+(r.mail?' · '+TR('e-mail envoyé'):''),'ti-check','var(--success)');
    if(r.avertissement) alert(r.avertissement);
  }catch(e){ alert(e.message); }
}
Object.assign(window, { pretSuiviMail, pretLivraisonEffective });

// ── Autocomplétion distributeur (même composant déroulant que le reste de l'app) ──
// prefix = 'pret-client' (emprunteur) ou 'pret-liv' (livraison)
function pretDistribInput(prefix){
  const hid = $(prefix+'-id'); if(hid) hid.value=''; // saisie manuelle → plus de fiche liée
  pretDistribSearch(prefix, gv(prefix+'-search'));
}
window.pretDistribInput = pretDistribInput;
function pretDistribSearch(prefix, q){
  const drop = $(prefix+'-drop'); if(!drop) return;
  const src = window._clientsCache || [];
  const query = (q||'').toLowerCase().trim();
  const res = (query ? src.filter(c=> (c.nom&&c.nom.toLowerCase().includes(query)) || (c.ville&&c.ville.toLowerCase().includes(query))) : src).slice(0,25);
  if(!res.length){ drop.style.display='none'; return; }
  drop.innerHTML = res.map(c=>'<div class="piece-option" onmousedown="event.preventDefault();pretDistribSelect(\''+prefix+'\','+c.id+',\''+String(c.nom||'').replace(/\x27/g,'&#39;')+'\')">'+
    '<div style="font-size:13px;font-weight:600">'+esc(c.nom)+'</div>'+
    (c.ville?'<div style="font-size:12px;color:var(--text3)">'+esc(c.ville)+'</div>':'')+'</div>').join('');
  drop.style.display='block';
}
window.pretDistribSearch = pretDistribSearch;
function pretDistribSelect(prefix, id, nom){
  const inp=$(prefix+'-search'), hid=$(prefix+'-id'); if(inp) inp.value=nom; if(hid) hid.value=id;
  const drop=$(prefix+'-drop'); if(drop) drop.style.display='none';
  if(prefix==='pret-client'){ pretRemplirClient(id); majContratCadreHint(id); } else pretRemplirLivraison(id);
}
window.pretDistribSelect = pretDistribSelect;
// Renseigne le champ distributeur depuis un nom (import BDC) : lie la fiche si le nom correspond
// Rapprochement nom Pennylane ↔ fiche distributeur (ex. « BASTIDE LE CONFORT MEDICAL - Agence de DOUAI » → « BASTIDE DOUAI »)
function trouverFicheDistrib(nom, email){
  const norm = s => String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
  const src = (window._clientsCache||[]).filter(c=>c.type!=='Particulier');
  const em = String(email||'').trim().toLowerCase();
  if(em){ const r = src.filter(c=>String(c.email||'').toLowerCase().split(/[,;\s]+/).includes(em)); if(r.length===1) return r[0]; }
  const n = norm(nom); if(!n) return null;
  const ex = src.filter(c=>norm(c.nom)===n); if(ex.length===1) return ex[0];
  const mots = n.split(' ').filter(w=>w.length>2);
  const pr = src.filter(c=>{ const cm = norm(c.nom).split(' ').filter(w=>w.length>2); return cm.length && cm.every(w=>mots.includes(w)); });
  return pr.length===1 ? pr[0] : null;
}
window.trouverFicheDistrib = trouverFicheDistrib;
function pretSetDistrib(prefix, nom, email){
  const inp=$(prefix+'-search'); if(inp) inp.value = nom||'';
  const m = trouverFicheDistrib(nom, email);
  if(m){ pretDistribSelect(prefix, m.id, m.nom); } else { const hid=$(prefix+'-id'); if(hid) hid.value=''; }
}
window.pretSetDistrib = pretSetDistrib;

// Remplit (écrase toujours) contact / email / tél / adresse de l'emprunteur depuis la fiche
function pretRemplirClient(id){
  id = id || gv('pret-client-id'); if(!id) return;
  API.client(id).then(cl=>{
    $('pret-contact').value = cl.contact||'';
    $('pret-email').value   = cl.email||'';
    $('pret-tel').value     = cl.tel||cl.portable||'';
    $('pret-adresse').value = [cl.adresse, cl.cp, cl.ville].filter(Boolean).join(' ');
    pretCompleterDepuisPL();   // champs vides sur la fiche → coordonnées du client Pennylane (import d'un devis)
  }).catch(()=>{});
}
window.pretRemplirClient = pretRemplirClient;
function pretCompleterDepuisPL(){
  const c = window._PRET_PL_CLIENT; if(!c) return;
  const vide=id=>{ const el=$(id); return el && !String(el.value||'').trim(); };
  const adr=[c.adresse, [c.cp, c.ville].filter(Boolean).join(' ')].filter(Boolean).join(' ');
  if(vide('pret-contact') && c.contact) $('pret-contact').value=c.contact;
  if(vide('pret-email') && c.email) $('pret-email').value=c.email;
  if(vide('pret-tel') && c.tel) $('pret-tel').value=c.tel;
  if(vide('pret-adresse') && adr) $('pret-adresse').value=adr;
}
window.pretCompleterDepuisPL = pretCompleterDepuisPL;
function pretRemplirLivraison(id){
  if(!id) return;
  API.client(id).then(cl=>{ $('pret-liv-adresse').value = [cl.adresse, cl.cp, cl.ville].filter(Boolean).join(' '); }).catch(()=>{});
}
window.pretRemplirLivraison = pretRemplirLivraison;
function pretToggleLivraison(){
  const on = $('pret-liv-autre') && $('pret-liv-autre').checked;
  const b = $('pret-liv-block'); if(b) b.style.display = on ? '' : 'none';
}
window.pretToggleLivraison = pretToggleLivraison;

function ouvrirPretVF(){
  const num = (gv('pret-bdc-vf')||'').trim();
  const vfid = gv('pret-bdc-vfid')||null;
  if(!num && !vfid){ toast(TR('Renseigne d\'abord le numéro'),'ti-alert-circle','var(--warning)'); return; }
  ouvrirDansVF(vfid, num);
}
window.ouvrirPretVF = ouvrirPretVF;

async function importerPretVF(){
  const num = (gv('pret-bdc-vf')||'').trim();
  const msg = $('pret-vf-msg');
  if(!num){ if(msg) msg.innerHTML='<span style="color:var(--danger)">'+TR('Indique d’abord un numéro.')+'</span>'; return; }
  if(msg) msg.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Recherche du bon de commande…');
  try{
    // On tente d'abord Pennylane (BC-…, devis, factures), puis VosFactures en repli
    let r = null;
    try{ const pl = await API.pennylane_bdc_lookup(num); if(pl && pl.found) r = pl; }catch(_){}
    if(!r){ r = await API.vfBdcLookup(num); }
    if(r && r.configured===false){ if(msg) msg.innerHTML='<span style="color:var(--danger)">Aucun système (Pennylane / VosFactures) configuré.</span>'; return; }
    if(!r || !r.found){ if(msg) msg.innerHTML='<span style="color:var(--warning)">'+TR('Bon de commande introuvable (Pennylane / VosFactures)')+'</span>'; return; }
    if(r.vf_id!=null) $('pret-bdc-vfid').value = String(r.vf_id);
    if(r.numero) $('pret-bdc-vf').value = r.numero;
    window._PRET_PL_CLIENT = r.client || null;
    if(r.distributeur){ if(typeof ensureClientsCache==='function'){ try{ await ensureClientsCache(); }catch(_){} } pretSetDistrib('pret-client', r.distributeur, r.email || (r.client && r.client.email)); }
    // Coordonnées du client Pennylane : complètent les champs restés vides (fiche non trouvée ou incomplète)
    pretCompleterDepuisPL();
    // Formule déduite du sujet du document (essai court / long terme)
    if(r.formule){ const fs=$('pret-formule'); if(fs){ fs.value=r.formule; } }
    // remplace les lignes articles par celles du BDC
    const cont = $('pret-articles'); if(cont) cont.innerHTML='';
    const es = r.essai || null;
    // Offre d'essai Pennylane : la ligne de durée (ESSAI-15…) n'est pas un article ; le fauteuil d'essai prend
    // pour valeur la « Valeur d'achat en cas de vente » indiquée dans la description de la référence.
    const lignesArt = (r.lignes||[]).filter(l=>!/^ESSAI-\d{1,3}$/i.test(String(l.reference||'').trim()));
    lignesArt.forEach(l=>{
      const estEssai = es && es.reference && String(l.reference||'').trim().toUpperCase()===es.reference;
      const prix = (estEssai && es.valeur_achat!=null) ? es.valeur_achat : (l.prix!=null?l.prix:'');
      addPretArticle({designation:l.designation||'', reference:l.reference||'', num_serie:(l.num_serie||''), prix});
    });
    if(!lignesArt.length) addPretArticle({});
    if(es){
      if(es.duree_jours){ const fs=$('pret-formule'); if(fs) fs.value='essai_court'; const du=$('pret-duree'); if(du) du.value=es.duree_jours; }
      if(es.conditions && es.conditions.length){ const tc=$('pret-conditions'); if(tc) tc.value=es.conditions.join('\n'); }
    }
    // n° de série global détecté → sur la première ligne fauteuil si vide
    if(r.num_serie){ const first=document.querySelector('#pret-articles .pa-ser'); if(first && !first.value) first.value=r.num_serie; }
    pretMajTotal();
    pretMajRetour(!!(es && es.duree_jours));
    // Contrat-cadre du distributeur : on crée le brouillon (idempotent) puis on affiche le statut
    const cidLie = gv('pret-client-id');
    if(cidLie){
      try{ await API.createContratCadre({ client_id: cidLie, distributeur_nom: (gv('pret-client-search')||r.distributeur||null) }); }catch(_){}
      majContratCadreHint(cidLie);
    }
    var note = (r.source==='pennylane' && r.est_pret===false) ? ' <span style="color:#d97706">— ⚠ ce document ne semble pas être un prêt</span>' : '';
    if(es){
      const det=[];
      if(es.valeur_achat!=null) det.push(TR("valeur d'achat")+' '+Number(es.valeur_achat).toLocaleString('fr-FR',{minimumFractionDigits:2})+' € HT');
      if(es.duree_jours) det.push(TR('durée')+' '+es.duree_jours+' j'+(es.duree_demandee>30?' ('+TR('ramenée à 30 j max')+')':''));
      if(es.conditions && es.conditions.length) det.push(es.conditions.length+' '+TR('condition(s)'));
      if(es.reference && es.valeur_achat==null) det.push('⚠ '+TR("valeur d'achat non trouvée dans la description"));
      note += ' <div style="color:#1F5C8C;margin-top:3px">🧪 '+TR("Offre d'essai")+(es.reference?' '+esc(es.reference):'')+' : '+esc(det.join(' · '))+'</div>';
    }
    if(msg) msg.innerHTML='<span style="color:#16a34a">'+(lignesArt.length)+' '+TR('ligne(s) importée(s)')+(r.total_ht?(' — '+TR('total')+' '+Number(r.total_ht).toLocaleString('fr-FR',{minimumFractionDigits:2,maximumFractionDigits:2})+' € HT'):'')+'</span>'+note;
  }catch(e){ if(msg) msg.innerHTML='<span style="color:var(--danger)">Erreur : '+esc(e.message)+'</span>'; }
}
window.importerPretVF = importerPretVF;

// Créer un bon de prêt directement depuis un BDC de prêt Pennylane
async function creerPretDepuisPennylane(){
  const num = prompt(TR('N° du bon de commande de prêt Pennylane (ex. BC-2026-08-2) :'));
  if(!num || !num.trim()) return;
  await modalPret();                       // ouvre un nouveau bon de prêt vierge
  const f = $('pret-bdc-vf'); if(f) f.value = num.trim();
  await importerPretVF();                   // pré-remplit distributeur / matériel / réf / prix / formule
}
window.creerPretDepuisPennylane = creerPretDepuisPennylane;

async function savePret(){
  const cid = gv('pret-client-id');
  const nom = (gv('pret-client-search')||'').trim() || (cid ? ((window._clientsCache||[]).find(c=>String(c.id)===String(cid))||{}).nom : '');
  const articles = lirePretArticles();
  const total = articles.reduce((s,a)=>s+(a.prix||0),0);
  const livAutre = !!($('pret-liv-autre') && $('pret-liv-autre').checked);
  const data = {
    client_id: cid||null, distributeur_nom: nom||null,
    contact: gv('pret-contact')||null, email: gv('pret-email')||null, tel: gv('pret-tel')||null,
    adresse: gv('pret-adresse')||null, formule: gv('pret-formule')||'essai_court',
    bdc_vf: gv('pret-bdc-vf')||null, bdc_vf_id: gv('pret-bdc-vfid')||null,
    articles, valeur_ht: total||null,
    livraison_autre: livAutre,
    livraison_client_id: livAutre ? (gv('pret-liv-id')||null) : null,
    livraison_nom: livAutre ? (gv('pret-liv-search')||null) : null,
    livraison_adresse: livAutre ? (gv('pret-liv-adresse')||null) : null,
    designation: (articles[0]&&articles[0].designation)||null, num_serie: (articles[0]&&articles[0].num_serie)||null,
    date_remise: gv('pret-remise')||null, date_retour_prevue: gv('pret-retour')||null,
    date_depart: gv('pret-depart')||null,
    observations: gv('pret-obs')||null,
    conditions_essai: gv('pret-conditions')||null,
    duree_essai: gv('pret-duree')||null,
    duree_mois: gv('pret-formule')==='long_terme' ? (parseInt(gv('pret-duree-mois'))||3) : null
  };
  const id = gv('pret-id');
  try{
    let cree=null;
    if(id){ await API.updatePret(id, data); } else { cree = await API.createPret(data); }
    closeModal(); toast(TR('Bon de prêt enregistré'),'ti-check','var(--success)');
    if(STATE.view==='prets') render();
    // Nouveau prêt : contrat-cadre généré automatiquement s'il n'est pas signé → envoi groupé (une seule signature)
    if(cree && cree.id && cree.contrat_cadre) setTimeout(()=>assistantContratApresPret(cree.id, true), 350);
    else if(cree && cree.id && !cree.client_id) setTimeout(()=>alert(TR('Attention : aucune fiche distributeur n’est liée à ce bon de prêt')+' (« '+(data.distributeur_nom||'')+' »).\n'+TR('Sans fiche, le contrat-cadre ne peut pas être généré ni joint. Rouvre le bon de prêt et choisis le distributeur dans la liste, puis enregistre.')), 350);
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.savePret = savePret;

// ── Assistant contrat-cadre après un nouveau bon de prêt ─────────────
// S'il n'existe aucun contrat-cadre pour ce distributeur : il est créé (brouillon) et pré-rempli,
// puis on affiche ce qu'il reste à compléter (SIREN/SIRET, représentant, e-mail…) avec l'envoi à signer.
// S'il existe mais n'est pas signé : même fenêtre, pour relancer la signature.
// ── Envoi à signer : bon de prêt + contrat-cadre (si pas encore signé) → une seule signature ──
async function assistantContratApresPret(pretId, apresCreation){
  let p, j;
  try{ p = await API.pret(pretId); j = await API.pretContratJoint(pretId); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const cc = j && j.contrat;
  const email = p.email || p.client_email_actuel || '';
  if(!cc){ // contrat déjà signé : envoi du bon de prêt seul
    if(apresCreation) return;
    const dest = prompt(TR('Contrat-cadre déjà signé : seul le bon de prêt sera envoyé.')+'\n'+TR('Envoyer le lien de signature à :'), email);
    if(!dest) return;
    let pdfData=null; try{ if(typeof PDF!=='undefined' && PDF.pretDoc) pdfData = PDF.pretDoc(p).output('datauristring'); }catch(e){}
    try{ const r = await API.envoyerPret(pretId, dest, pdfData); toast(TR('Bon de prêt envoyé à signer à ')+r.to,'ti-mail','var(--success)'); if(STATE.view==='prets') render(); }
    catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
    return;
  }
  const manque = v => !String(v||'').trim();
  const champ = (id,label,val,req,extra) => `<div class="form-group"><label class="form-label">${label}${req&&manque(val)?' <span style="color:#d97706;font-weight:700">— '+TR('manquant')+'</span>':''}</label>
      <input class="form-input${extra||''}" id="${id}" value="${esc(val||'')}" style="${req&&manque(val)?'border-color:#d97706':''}"></div>`;
  const aFaire = [];
  if(manque(cc.siret_distrib)) aFaire.push(TR('SIREN / SIRET'));
  if(manque(cc.representant_distrib)) aFaire.push(TR('représentant du distributeur'));
  if(manque(cc.siege_distrib)) aFaire.push(TR('adresse du siège'));
  const nouveauCC = cc.statut==='brouillon';
  showModal(`<div class="modal-header"><i class="ti ti-file-description" style="color:var(--accent)"></i><h2>${TR('Bon de prêt + contrat-cadre')} — ${esc(p.distributeur_nom||cc.distributeur_nom||'')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div style="padding:10px 12px;border-radius:8px;margin-bottom:12px;font-size:13px;background:rgba(59,130,246,.08);border:1px solid rgba(59,130,246,.3);line-height:1.5">
        <i class="ti ti-info-circle"></i>
        ${nouveauCC ? TR('Le contrat-cadre de ce distributeur a été généré automatiquement (pas encore signé).') : TR('Le contrat-cadre de ce distributeur n’est pas encore signé')+' ('+contratBadge(cc.statut)+').'}
        ${TR('Il sera joint au bon de prêt dans le même e-mail : le distributeur relit les deux documents sur une seule page et signe une seule fois.')}
        ${aFaire.length
          ? '<div style="margin-top:6px"><b>'+TR('Informations manquantes')+' :</b> '+aFaire.join(', ')+'. '+TR('Tu peux les compléter maintenant ; sinon le distributeur les renseignera lui-même au moment de signer.')+'</div>'
          : '<div style="margin-top:6px">'+TR('Toutes les informations du contrat sont renseignées.')+'</div>'}
      </div>
      <input type="hidden" id="acp-id" value="${cc.id}"><input type="hidden" id="acp-client" value="${cc.client_id||''}"><input type="hidden" id="acp-pret" value="${p.id}">
      <div class="grid-2">
        ${champ('acp-siret',TR('SIREN / SIRET du distributeur'),cc.siret_distrib,true,' mono')}
        ${champ('acp-rep-distrib',TR('Représentant du distributeur (signataire)'),cc.representant_distrib,true)}
        ${champ('acp-rep-eloflex',TR('Représentant Eloflex'),cc.representant_eloflex||(CURRENT_USER&&CURRENT_USER.nom)||'',false)}
        ${champ('acp-lieu',TR('Lieu (Fait à)'),cc.lieu,false)}
      </div>
      ${champ('acp-siege',TR('Siège du distributeur'),cc.siege_distrib,true)}
      ${champ('acp-email',TR('E-mail pour la signature'),email,true)}
      <label style="display:flex;gap:8px;align-items:center;font-size:13px;color:var(--text2)"><input type="checkbox" id="acp-maj-fiche" checked> ${TR('Enregistrer aussi le SIREN / SIRET dans la fiche du distributeur (si absent)')}</label>
      <details style="margin-top:10px"><summary style="cursor:pointer;font-size:13px;color:var(--accent)">${TR('Aperçu du contrat-cadre')}</summary>
        <div style="max-height:45vh;overflow:auto;background:#fff;color:#222;border:1px solid var(--border);border-radius:8px;padding:10px;margin-top:6px">${contratBonHTML(cc)}</div></details>
    </div>
    <div class="modal-footer">
      <button class="btn" onclick="closeModal()">${TR('Plus tard')}</button>
      <button class="btn" onclick="enregistrerAssistantContrat(false)"><i class="ti ti-check"></i> ${TR('Enregistrer')}</button>
      <button class="btn primary" onclick="enregistrerAssistantContrat(true)"><i class="ti ti-mail"></i> ${TR('Envoyer à signer (une seule signature)')}</button>
    </div>`);
}
window.assistantContratApresPret = assistantContratApresPret;

async function enregistrerAssistantContrat(envoyer){
  const id = gv('acp-id'), clientId = gv('acp-client'), pretId = gv('acp-pret');
  const siret = (gv('acp-siret')||'').replace(/\s+/g,'');
  if(siret && !/^\d{9}(\d{5})?$/.test(siret)){ alert(TR('Le SIREN doit comporter 9 chiffres (ou le SIRET 14 chiffres).')); return; }
  const d = { lieu:gv('acp-lieu')||null, representant_eloflex:gv('acp-rep-eloflex')||null, representant_distrib:gv('acp-rep-distrib')||null,
              siret_distrib:siret||null, siege_distrib:gv('acp-siege')||null };
  try{
    await API.updateContratCadre(id, d);
    const box = document.getElementById('acp-maj-fiche');
    if(siret && clientId && box && box.checked){ try{ await API.majSiretClient(clientId, siret); window._clientsCache=null; }catch(e){ toast(TR('SIREN non enregistré dans la fiche : ')+e.message,'ti-alert-circle','var(--warning)'); } }
    if(!envoyer){ toast(TR('Contrat-cadre enregistré'),'ti-check','var(--success)'); closeModal(); return; }
    const dest = (gv('acp-email')||'').trim();
    if(!dest){ alert(TR('Indique l’e-mail du distributeur pour l’envoi à signer.')); return; }
    await envoyerPretEtContrat(pretId, dest);
    closeModal();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.enregistrerAssistantContrat = enregistrerAssistantContrat;

// Envoi groupé : PDF du bon de prêt + PDF du contrat-cadre (s'il reste à signer)
async function envoyerPretEtContrat(pretId, dest, opts){
  const p = await API.pret(pretId);
  const j = await API.pretContratJoint(pretId);
  let pdfData=null, ccPdf=null;
  try{ if(typeof PDF!=='undefined' && PDF.pretDoc) pdfData = PDF.pretDoc(p).output('datauristring'); }catch(e){}
  if(j && j.contrat){ try{ if(typeof PDF!=='undefined' && PDF.contratCadreDoc) ccPdf = PDF.contratCadreDoc(await API.contratCadre(j.contrat.id)).output('datauristring'); }catch(e){} }
  const r = await API.envoyerPret(pretId, dest, pdfData, ccPdf, opts);
  if(r.relance){ toast(TR('Relance envoyée à ')+r.to+(r.contrat_inclus?' ('+TR('offre de prêt + contrat-cadre')+')':''),'ti-bell-ringing','var(--success)'); if(STATE.view==='prets') render(); return r; }
  toast((r.contrat_inclus ? TR('Bon de prêt + contrat-cadre envoyés (une seule signature) à ') : TR('Bon de prêt envoyé à signer à '))+r.to,'ti-mail','var(--success)');
  if(STATE.view==='prets') render();
  return r;
}
window.envoyerPretEtContrat = envoyerPretEtContrat;

// Relance du distributeur qui n'a pas encore signé l'offre de prêt (et le contrat-cadre s'il est joint) :
// même e-mail que l'envoi initial, avec un rappel « en attente de validation ».
async function relancerPret(id){
  let p; try{ p = await API.pret(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  if(p.signed_at){ toast(TR('Cette offre de prêt est déjà signée.'),'ti-check','var(--success)'); return; }
  const deja = p.nb_relances ? '\n'+TR('Déjà relancé')+' '+p.nb_relances+' '+TR('fois')+(p.derniere_relance?' ('+TR('dernière le')+' '+fd(String(p.derniere_relance).slice(0,10))+')':'')+'.' : '';
  const email = prompt(TR('Relancer le distributeur pour la signature de l’offre de prêt.')+deja+'\n\n'+TR('Envoyer la relance à :'), p.email || p.client_email_actuel || '');
  if(!email) return;
  toast(TR('Envoi de la relance…'),'ti-loader-2');
  try{ await envoyerPretEtContrat(id, email.trim(), {relance:true}); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.relancerPret = relancerPret;
// Offre envoyée (ou en brouillon déjà envoyée) mais pas encore signée, et prêt non clôturé
function pretARelancer(p){ return !p.signed_at && ['envoye','brouillon'].includes(p.statut||'') && (p.statut==='envoye' || (Array.isArray(p.envois) && p.envois.length>0)); }
window.pretARelancer = pretARelancer;

function menuPretStatut(id){
  showModal(`<div class="modal-header"><i class="ti ti-adjustments" style="color:var(--accent)"></i><h2>${TR('Statut du prêt')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="display:flex;flex-direction:column;gap:7px">
      <button class="btn primary" onclick="modalPretSigneMail(${id})"><i class="ti ti-mail-check"></i> ${TR('Offre de prêt signée par mail')}</button>
      <button class="btn" onclick="modalDocsSignes('pret',${id},'')"><i class="ti ti-paperclip"></i> ${TR('Joindre / voir les documents signés')}</button>
      <button class="btn" onclick="pretStatut(${id},'en_cours')">${PRET_STATUTS_UI.en_cours.l}</button>
      <button class="btn" onclick="pretStatut(${id},'prolonge')">${PRET_STATUTS_UI.prolonge.l} (${TR('choisir une date')})</button>
      <button class="btn success" onclick="closeModal();setTimeout(()=>pretRetourne(${id}),150)"><i class="ti ti-truck-return"></i> ${PRET_STATUTS_UI.cloture.l} — ${TR('organiser / suivre le retour')}</button>
      <button class="btn" onclick="pretStatut(${id},'rachete')">${PRET_STATUTS_UI.rachete.l}</button>
      <button class="btn danger" onclick="pretStatut(${id},'retard')">${PRET_STATUTS_UI.retard.l}</button>
    </div>`);
}
window.menuPretStatut = menuPretStatut;

// Enregistre une signature reçue par e-mail (hors ligne) : date + document signé (PDF scanné / photo),
// et, si le contrat-cadre du distributeur n'était pas signé, il peut être marqué signé avec le même envoi.
async function modalPretSigneMail(id){
  const today = new Date().toISOString().slice(0,10);
  let cc=null; try{ const j = await API.pretContratJoint(id); cc = j && j.contrat; }catch(_){}
  showModal(`<div class="modal-header"><i class="ti ti-mail-check" style="color:var(--accent)"></i><h2>${TR('Offre de prêt signée par mail')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="font-size:14px;color:var(--text2);margin-top:0">${TR('Le distributeur a renvoyé le document signé par e-mail. Indiquez la date de signature et joignez le fichier reçu.')}</p>
      <div class="form-group"><label class="form-label">${TR('Date de signature')}</label><input class="form-input" id="pret-signe-date" type="date" value="${today}" style="max-width:200px"></div>
      <div class="form-group"><label class="form-label">${TR('Bon de prêt signé (PDF ou photo)')}</label><input class="form-input" id="pret-signe-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp"></div>
      ${cc ? `<div style="border:1px solid rgba(59,130,246,.3);background:rgba(59,130,246,.06);border-radius:8px;padding:10px 12px;margin-top:6px">
        <label style="display:flex;gap:8px;align-items:center;font-weight:600;font-size:14px"><input type="checkbox" id="pret-signe-cc" checked onchange="document.getElementById('pret-signe-cc-opts').style.display=this.checked?'':'none'"> ${TR('Le contrat-cadre a aussi été signé')} (${contratBadge(cc.statut)})</label>
        <div id="pret-signe-cc-opts" style="margin:8px 0 0 24px;font-size:13px;display:flex;flex-direction:column;gap:6px">
          <label><input type="radio" name="pret-signe-ccf" value="meme" checked onchange="document.getElementById('pret-signe-ccfile').style.display='none'"> ${TR('Les 2 documents sont dans le même fichier')}</label>
          <label><input type="radio" name="pret-signe-ccf" value="sep" onchange="document.getElementById('pret-signe-ccfile').style.display=''"> ${TR('Le contrat-cadre est dans un fichier séparé')}</label>
          <input class="form-input" id="pret-signe-ccfile" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" style="display:none">
        </div></div>` : ''}
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${t('btn_annuler')||'Annuler'}</button><button class="btn primary" id="pret-signe-ok" onclick="validerSigneMail(${id})"><i class="ti ti-check"></i>${t('btn_enregistrer')||'Enregistrer'}</button></div>`);
}
window.modalPretSigneMail = modalPretSigneMail;

function lireFichierSigne(inputId){
  const inp = document.getElementById(inputId); const f = inp && inp.files && inp.files[0];
  if(!f) return Promise.resolve(null);
  if(f.size > 15*1024*1024) return Promise.reject(new Error(TR('Fichier trop lourd (15 Mo max)')));
  return new Promise((ok,ko)=>{ const r=new FileReader(); r.onload=()=>ok({ nom:f.name, data:r.result }); r.onerror=()=>ko(new Error(TR('Lecture du fichier impossible'))); r.readAsDataURL(f); });
}
window.lireFichierSigne = lireFichierSigne;

async function validerSigneMail(id){
  const d = gv('pret-signe-date'); if(!d){ toast(TR('Date requise'),'ti-alert-circle','var(--warning)'); return; }
  const btn = document.getElementById('pret-signe-ok'); if(btn) btn.disabled = true;
  try{
    const fichier = await lireFichierSigne('pret-signe-file');
    const body = { date:d, marquer_signe:true };
    if(fichier) body.fichier = fichier;
    const box = document.getElementById('pret-signe-cc');
    if(box && box.checked){
      const sep = (document.querySelector('input[name=pret-signe-ccf]:checked')||{}).value === 'sep';
      body.contrat = sep ? { fichier: await lireFichierSigne('pret-signe-ccfile') } : { meme_fichier: !!fichier };
    }
    await API.ajouterDocSigne('pret', id, body);
    closeModal(); toast(body.contrat ? TR('Bon de prêt et contrat-cadre signés par mail') : TR('Offre de prêt signée par mail'),'ti-check','var(--success)');
    if(STATE.view==='prets') render();
  }catch(e){ if(btn) btn.disabled=false; toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.validerSigneMail = validerSigneMail;

// Documents signés joints (bon de prêt ou contrat-cadre) : consulter, ajouter, supprimer
async function modalDocsSignes(objet, id, titre){
  let docs=[]; try{ docs = await API.docsSignes(objet, id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const ico = m => /pdf/.test(m||'') ? 'ti-file-type-pdf' : 'ti-photo';
  showModal(`<div class="modal-header"><i class="ti ti-paperclip" style="color:var(--accent)"></i><h2>${TR('Documents signés')} — ${esc(titre||'')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      ${docs.length ? `<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px">${docs.map(d=>`<div style="display:flex;align-items:center;gap:10px;border:1px solid var(--border);border-radius:8px;padding:8px 10px">
          <i class="ti ${ico(d.mime)}" style="font-size:20px;color:var(--accent)"></i>
          <div style="flex:1;min-width:0"><a href="/api/documents-signes/fichier/${d.id}" target="_blank" rel="noopener" style="font-weight:600;color:var(--text1)">${esc(d.nom||'document')}</a>
            <div style="font-size:12px;color:var(--text3)">${TR('ajouté le')} ${d.created_at?new Date(d.created_at).toLocaleDateString('fr-FR'):''}${d.ajoute_par_nom?' · '+esc(d.ajoute_par_nom):''}${d.taille?' · '+Math.round(d.taille/1024)+' Ko':''}</div></div>
          <a class="btn sm" href="/api/documents-signes/fichier/${d.id}" target="_blank" rel="noopener" title="${TR('Ouvrir')}"><i class="ti ti-external-link"></i></a>
          <button class="btn sm danger" title="${TR('Supprimer')}" onclick="supprDocSigne(${d.id},'${objet}',${id},'${esc(String(titre||'')).replace(/'/g,'&#39;')}')"><i class="ti ti-trash"></i></button></div>`).join('')}</div>`
        : `<p style="color:var(--text3);font-size:14px;margin-top:0">${TR('Aucun document signé joint pour le moment.')}</p>`}
      <div class="form-group"><label class="form-label">${TR('Ajouter un document signé (PDF ou photo)')}</label><input class="form-input" id="doc-signe-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Fermer')}</button><button class="btn primary" id="doc-signe-ok" onclick="ajouterDocSigneUI('${objet}',${id},'${esc(String(titre||'')).replace(/'/g,'&#39;')}')"><i class="ti ti-upload"></i>${TR('Ajouter')}</button></div>`);
}
window.modalDocsSignes = modalDocsSignes;
async function ajouterDocSigneUI(objet, id, titre){
  const b = document.getElementById('doc-signe-ok'); if(b) b.disabled = true;
  try{ const f = await lireFichierSigne('doc-signe-file'); if(!f){ if(b) b.disabled=false; toast(TR('Choisis un fichier'),'ti-alert-circle','var(--warning)'); return; }
    await API.ajouterDocSigne(objet, id, { fichier:f }); toast(TR('Document ajouté'),'ti-check','var(--success)');
    if(STATE.view==='prets') render(); modalDocsSignes(objet, id, titre);
  }catch(e){ if(b) b.disabled=false; toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.ajouterDocSigneUI = ajouterDocSigneUI;
async function supprDocSigne(docId, objet, id, titre){
  if(!confirm(TR('Supprimer ce document ?'))) return;
  try{ await API.supprDocSigne(docId); if(STATE.view==='prets') render(); modalDocsSignes(objet, id, titre); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.supprDocSigne = supprDocSigne;

async function pretStatut(id, statut){
  let extra=null;
  if(statut==='prolonge'){ const d = await choisirDate(TR('Prorogation accordée jusqu\'au')); if(!d) return; extra={prorogation_date:d}; }
  try{ await API.setPretStatut(id, statut, extra); closeModal(); toast(TR('Statut mis à jour'),'ti-check','var(--success)');
    if(STATE.view==='prets') render();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.pretStatut = pretStatut;

async function envoyerPretLien(id){
  // Contrat-cadre non signé → fenêtre d'envoi groupé ; sinon envoi du bon seul
  let j=null; try{ j = await API.pretContratJoint(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  if(j && j.contrat) return assistantContratApresPret(id, false);
  let p; try{ p = await API.pret(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const email = prompt(TR('Envoyer le lien de signature à :'), p.email || p.client_email_actuel || '');
  if(!email) return;
  try{ await envoyerPretEtContrat(id, email); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.envoyerPretLien = envoyerPretLien;

// Affiche le lien de signature d'un document pour le tester soi-même, sans envoi d'e-mail
function montrerLienSignature(url){
  showModal(`<div class="modal-header"><i class="ti ti-link" style="color:var(--accent)"></i><h2>${TR('Lien de signature')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="font-size:14px;color:var(--text2);margin-top:0">${TR('Ouvre ce lien pour signer le document toi-même (test), sans envoyer d\'e-mail au distributeur.')}</p>
      <input class="form-input mono" id="lien-sign" value="${esc(url)}" readonly onclick="this.select()" style="font-size:13px">
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <button class="btn primary" onclick="window.open(document.getElementById('lien-sign').value,'_blank','noopener')"><i class="ti ti-external-link"></i> ${TR('Ouvrir la page de signature')}</button>
        <button class="btn" onclick="try{navigator.clipboard.writeText(document.getElementById('lien-sign').value);toast(TR('Lien copié'),'ti-copy')}catch(e){}"><i class="ti ti-copy"></i> ${TR('Copier le lien')}</button>
      </div>
    </div>`);
}
window.montrerLienSignature = montrerLienSignature;

async function supprPret(id){
  if(!confirm(TR('Supprimer ce bon de prêt ?'))) return;
  try{ await API.deletePret(id); toast(TR('Supprimé'),'ti-trash');
    if(STATE.view==='prets') render();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.supprPret = supprPret;

async function apercuPret(id){
  let p; try{ p = await API.pret(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  showModal(`<div class="modal-header"><i class="ti ti-file-certificate" style="color:var(--accent)"></i><h2>${TR('Aperçu du bon de prêt')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="max-height:70vh;overflow:auto;background:#fff">${pretBonHTML(p)}</div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Fermer')}</button><button class="btn primary" onclick="exportPretPDF(${id})"><i class="ti ti-file-type-pdf"></i>PDF</button></div>`);
}
window.apercuPret = apercuPret;

async function exportPretPDF(id){
  let p; try{ p = await API.pret(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  if(typeof PDF!=='undefined' && PDF.pret){ PDF.pret(p); } else { toast('Générateur PDF indisponible','ti-alert-circle','var(--danger)'); }
}
window.exportPretPDF = exportPretPDF;

// Normalise la liste d'articles d'un prêt (JSON ou ancien format mono-ligne)
function pretArticlesOf(p){
  let a = p.articles;
  if(typeof a==='string'){ try{ a=JSON.parse(a); }catch(_){ a=null; } }
  if(!Array.isArray(a) || !a.length){
    if(p.designation || p.num_serie || p.valeur_ht!=null) return [{designation:p.designation||'', reference:'', num_serie:p.num_serie||'', prix:p.valeur_ht}];
    return [];
  }
  return a;
}
window.pretArticlesOf = pretArticlesOf;

// Gabarit HTML du bon (aperçu) — repris du modèle Eloflex
function pretBonHTML(p){
  const bx='&#9744;'; const fdi=d=>d?fd((''+d).slice(0,10)):'___ / ___ / ______';
  const formuleTxt = PRET_FORMULES[p.formule]||p.formule||'';
  return `<div style="font-family:Calibri,Arial,sans-serif;color:#222;font-size:12px;line-height:1.45;max-width:760px;margin:0 auto">
    <div style="text-align:center;color:#1F5C8C;font-size:18px;font-weight:bold;margin:0 0 3px">BON DE PRÊT — FAUTEUIL ROULANT ÉLECTRIQUE</div>
    <div style="text-align:center;font-style:italic;color:#666;font-size:12px;margin:0 0 10px;padding-bottom:7px;border-bottom:2px solid #1F5C8C">ELOFLEX FRANCE SAS — Offre de prêt / essai (non valable sur les accessoires)</div>
    <table style="width:100%;border-collapse:collapse;margin:0 0 8px"><tr>
      <td style="border:1px solid #CCC;padding:6px 9px;vertical-align:top;width:50%"><b style="color:#1F5C8C">PRÊTEUR</b><br><b>ELOFLEX FRANCE SAS</b><br>Contact SAV : ${esc(CURRENT_USER&&CURRENT_USER.nom||'')}</td>
      <td style="border:1px solid #CCC;padding:6px 9px;vertical-align:top;width:50%"><b style="color:#1F5C8C">DISTRIBUTEUR EMPRUNTEUR</b><br><b>${esc(p.distributeur_nom||'—')}</b><br>${esc(p.adresse||'')}<br>${esc(p.contact||'')} ${esc(fmtTel(p.tel||''))}<br>${esc(p.email||'')}${p.livraison_autre?`<br><span style="color:#1F5C8C">📦 Livraison : ${esc(p.livraison_nom||'')}${p.livraison_adresse?' — '+esc(p.livraison_adresse):''}</span>`:''}</td>
    </tr></table>
    <table style="width:100%;border-collapse:collapse;margin:0 0 8px"><tr>
      <td style="border:1px solid #CCC;padding:6px 9px;background:#F2F5F8;color:#1F5C8C;font-weight:bold;width:50%">FORMULE : ${esc(formuleTxt)}</td>
      <td style="border:1px solid #CCC;padding:6px 9px;background:#F2F5F8;color:#1F5C8C;font-weight:bold;width:50%">DURÉE</td>
    </tr><tr>
      <td style="border:1px solid #CCC;padding:6px 9px;vertical-align:top">${p.formule==='long_terme'?bx+' Prêt Long Terme (&ge; 3 mois, renouvelable)':bx+' Essai Court (15 à 30 j) — essai patient : 7 jours maximum'}</td>
      <td style="border:1px solid #CCC;padding:6px 9px;vertical-align:top"><b>${esc(pretDureeTxt(p))}</b><br>Livraison sous 7 à 10 jours ouvrés après signature<br>Début du prêt : ${esc(pretDebutTxt(p, d=>fd(d)))}<br>Retour prévu : ${esc(pretRetourTxt(p, d=>fd(d)))}<br>Prorogation jusqu'au : ${fdi(p.prorogation_date)}</td>
    </tr></table>
    <div style="border:1px solid #CCC;border-left:4px solid #1F5C8C;padding:6px 10px;margin:0 0 8px;font-size:11px;line-height:1.5"><b style="color:#1F5C8C">LIVRAISON ET DÉBUT DU PRÊT :</b> ${pretTexteLivraison(p).map(esc).join('<br>')}</div>
    <table style="width:100%;border-collapse:collapse;margin:0 0 8px"><tr>
      <td style="border:1px solid #CCC;padding:5px 7px;background:#F2F5F8;font-weight:bold;font-size:11px">Désignation / Modèle</td>
      <td style="border:1px solid #CCC;padding:5px 7px;background:#F2F5F8;font-weight:bold;font-size:11px">N° de série</td>
      <td style="border:1px solid #CCC;padding:5px 7px;background:#F2F5F8;font-weight:bold;font-size:11px">Valeur HT</td>
      <td style="border:1px solid #CCC;padding:5px 7px;background:#F2F5F8;font-weight:bold;font-size:11px">Emballage OK ?</td>
      <td style="border:1px solid #CCC;padding:5px 7px;background:#F2F5F8;font-weight:bold;font-size:11px">État général</td>
    </tr>
    ${pretArticlesOf(p).map(a=>`<tr>
      <td style="border:1px solid #CCC;padding:6px 7px">${esc(a.designation||'')}</td>
      <td style="border:1px solid #CCC;padding:6px 7px">${esc(a.num_serie||'')}</td>
      <td style="border:1px solid #CCC;padding:6px 7px">${a.prix!=null&&a.prix!==''?esc(Number(a.prix).toFixed(2))+' € HT':''}</td>
      <td style="border:1px solid #CCC;padding:6px 7px;white-space:nowrap">${bx} Oui &nbsp; ${bx} Non</td>
      <td style="border:1px solid #CCC;padding:6px 7px;white-space:nowrap">${bx} Neuf &nbsp; ${bx} TB &nbsp; ${bx} Bon</td>
    </tr>`).join('')}
    <tr><td colspan="2" style="border:1px solid #CCC;padding:5px 7px;text-align:right;font-weight:bold">Total HT</td>
      <td style="border:1px solid #CCC;padding:5px 7px;font-weight:bold">${esc(Number(pretArticlesOf(p).reduce((s,a)=>s+(parseFloat(a.prix)||0),0)).toFixed(2))} € HT</td>
      <td style="border:1px solid #CCC;padding:5px 7px"></td><td style="border:1px solid #CCC;padding:5px 7px"></td></tr></table>
    ${p.observations?`<p style="margin:0 0 8px;font-style:italic;color:#555;font-size:11px">Observations sur l'état initial : ${esc(p.observations)}</p>`:''}
    ${pretConditionsLignes(p.conditions_essai).length?`<div style="border:1px solid #CCC;border-left:4px solid #1F5C8C;padding:7px 10px;margin:0 0 8px">
      <div style="color:#1F5C8C;font-weight:bold;font-size:12px;margin-bottom:4px">CONDITIONS PARTICULIÈRES DE L'ESSAI</div>
      ${pretConditionsLignes(p.conditions_essai).map(t=>`<div style="font-size:11px;line-height:1.5;${/valeur\s+d['’]achat/i.test(t)?'font-weight:bold':''}"><span style="color:#1F5C8C">&#9679;</span> ${esc(t)}</div>`).join('')}
    </div>`:''}
    <div style="background:#1F5C8C;color:#fff;font-weight:bold;font-size:12px;padding:4px 9px">ENGAGEMENTS DE L'EMPRUNTEUR</div>
    <p style="margin:6px 0 6px;font-style:italic;color:#555;font-size:11px">Le distributeur déclare avoir pris connaissance du Contrat-cadre de prêt ELOFLEX et en accepter sans réserve toutes les conditions. Il confirme notamment :</p>
    <table style="width:100%;border-collapse:collapse;margin:0 0 8px;table-layout:fixed"><tr>
      <td style="padding:0 12px 0 0;vertical-align:top;width:50%;font-size:11px;line-height:1.5">
        <span style="color:#1F5C8C">&#9679;</span> Veiller au bon fonctionnement et à une utilisation dans un environnement convenable<br>
        <span style="color:#1F5C8C">&#9679;</span> Utiliser le matériel uniquement pour des essais patients supervisés par un ergothérapeute<br>
        <span style="color:#1F5C8C">&#9679;</span> Laisser le fauteuil au client final 7 jours maximum par essai<br>
        <span style="color:#1F5C8C">&#9679;</span> Faire signer une décharge de responsabilité à chaque patient et la retourner à ELOFLEX<br>
        <span style="color:#1F5C8C">&#9679;</span> Conserver l'emballage et les mousses de protection<br>
        <span style="color:#1F5C8C">&#9679;</span> Signaler immédiatement tout incident ou dommage à ELOFLEX
      </td>
      <td style="padding:0 0 0 12px;vertical-align:top;width:50%;font-size:11px;line-height:1.5">
        <span style="color:#1F5C8C">&#9679;</span> Maintenir le matériel en état quasi-neuf (Prêt Long Terme)<br>
        <span style="color:#1F5C8C">&#9679;</span> Assurer au moins 1 essai / mois (Prêt Long Terme)<br>
        <span style="color:#1F5C8C">&#9679;</span> Confirmer par e-mail le bon état du fauteuil avant retour<br>
        <span style="color:#1F5C8C">&#9679;</span> Prendre en charge les frais de retour (50 € HT / fauteuil)<br>
        <span style="color:#1F5C8C">&#9679;</span> Retourner le fauteuil dans son carton d'origine, propre et fonctionnel
      </td>
    </tr></table>
    <div style="background:#1F5C8C;color:#fff;font-weight:bold;font-size:12px;padding:4px 9px">CONDITIONS FINANCIÈRES EN CAS DE DOMMAGE OU PERTE</div>
    <table style="width:100%;border-collapse:collapse;margin:6px 0 6px;table-layout:fixed">
      <tr><td style="border:1px solid #CCC;padding:6px 9px;background:#F2F5F8;font-weight:bold;width:36%">Perte / destruction totale</td>
        <td style="border:1px solid #CCC;padding:6px 9px">Prix catalogue HT &minus; décote vétusté (5 % / mois, plafonnée à 30 %)</td></tr>
      <tr><td style="border:1px solid #CCC;padding:6px 9px;background:#F2F5F8;font-weight:bold">Dommages partiels / reconditionnement</td>
        <td style="border:1px solid #CCC;padding:6px 9px">Frais réels de remise en état (pièces détachées + main-d'œuvre) sur devis ELOFLEX</td></tr>
      <tr><td style="border:1px solid #CCC;padding:6px 9px;background:#F2F5F8;font-weight:bold">Emballage / mousses manquants</td>
        <td style="border:1px solid #CCC;padding:6px 9px">90 € HT en complément des 50 € HT de frais de retour, soit 140 € HT au total</td></tr>
    </table>
    <p style="margin:0 0 8px;font-size:11px"><strong>Option d'achat :</strong> <span style="font-style:italic;color:#555">l'emprunteur peut proposer le rachat du matériel à tout moment. Prix fixé d'un commun accord, formalisé par une facture de vente distincte.</span></p>
    <div style="background:#1F5C8C;color:#fff;font-weight:bold;font-size:12px;padding:4px 9px">SIGNATURES</div>
    <table style="width:100%;border-collapse:collapse;margin:8px 0 0"><tr>
      <td style="border:1px solid #CCC;padding:6px 9px;width:50%;vertical-align:top"><b>ELOFLEX FRANCE SAS</b><br>${esc(p.signataire_eloflex||(CURRENT_USER&&CURRENT_USER.nom)||'')}<br><span style="font-size:10px;color:#777">Signé électroniquement le ${fd(((p.eloflex_date||p.created_at||new Date().toISOString())+'').slice(0,10))}</span></td>
      <td style="border:1px solid #CCC;padding:6px 9px;width:50%;vertical-align:top"><b>Distributeur</b><br>${p.signataire_nom?('Signé par : '+esc(p.signataire_nom)+(p.signed_at?' le '+fd((''+p.signed_at).slice(0,10)):'')):'Nom : _______________  « Lu et approuvé, bon pour accord »'}<br>${p.signature_data?`<img src="${p.signature_data}" style="max-height:60px;max-width:220px;margin-top:4px">`:'&nbsp;'}</td>
    </tr></table>
  </div>`;
}
window.pretBonHTML = pretBonHTML;

// ══════════════════════════════════════════════════════════════════
// ── CONTRAT-CADRE DE PRÊT (signé une fois par distributeur) ──
// ══════════════════════════════════════════════════════════════════
const CONTRAT_STATUTS_UI = {
  aucun:     { l:'Non créé',  c:'#9ca3af' },
  brouillon: { l:'Brouillon', c:'#6b7280' },
  envoye:    { l:'Envoyé',    c:'#d97706' },
  signe:     { l:'Signé',     c:'#16a34a' },
};
function contratBadge(s){ const u=CONTRAT_STATUTS_UI[s]||{l:s,c:'#6b7280'}; return `<span style="display:inline-block;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:600;color:#fff;background:${u.c}">${u.l}</span>`; }

// Bandeau d'info dans la fenêtre du bon de prêt : le distributeur a-t-il signé son contrat-cadre ?
async function majContratCadreHint(clientId){
  const el = $('pret-cc-hint'); if(!el || !clientId) return;
  try{
    const cc = await API.contratCadreByClient(clientId);
    if(cc && cc.statut==='signe'){
      el.innerHTML = `<div style="font-size:12px;color:#16a34a;display:flex;align-items:center;gap:5px"><i class="ti ti-shield-check"></i> ${TR('Contrat-cadre signé')}${cc.signed_at?(' — '+fd((''+cc.signed_at).slice(0,10))):''}</div>`;
    } else if(cc && (cc.statut==='envoye'||cc.statut==='brouillon')){
      el.innerHTML = `<div style="font-size:12px;color:#d97706;display:flex;align-items:center;gap:6px;flex-wrap:wrap"><i class="ti ti-alert-triangle"></i> ${TR('Contrat-cadre')} : ${contratBadge(cc.statut)} — ${TR('non signé')} <a href="#" onclick="event.preventDefault();closeModal();modalContrat(${clientId})" style="color:var(--accent)">${TR('gérer')}</a></div>`;
    } else {
      el.innerHTML = `<div style="font-size:12px;color:#d97706;display:flex;align-items:center;gap:6px;flex-wrap:wrap"><i class="ti ti-alert-triangle"></i> ${TR('Aucun contrat-cadre pour ce distributeur.')} <a href="#" onclick="event.preventDefault();closeModal();modalContrat(${clientId})" style="color:var(--accent)">${TR('en créer un')}</a></div>`;
    }
  }catch(e){ el.innerHTML=''; }
}
window.majContratCadreHint = majContratCadreHint;

// Gestionnaire global : liste des contrats-cadre + création
async function ouvrirContratsModal(){
  await ensureClientsCache(true);
  let rows=[]; try{ rows = await API.contratsCadre(); }catch(e){}
  const lignes = rows.map(cc=>{
    const nom = esc(cc.client_nom_actuel || cc.distributeur_nom || '—');
    const sign = cc.signed_at ? `<span style="color:#16a34a;font-size:12px;margin-left:4px">${fd((''+cc.signed_at).slice(0,10))}</span>` : '';
    return `<tr style="border-top:0.5px solid var(--border)">
      <td style="padding:9px 10px">${nom}</td>
      <td style="padding:9px 10px">${contratBadge(cc.statut)}${sign}</td>
      <td style="padding:9px 10px;text-align:right;white-space:nowrap">
        <button class="btn sm" title="${TR('Gérer')}" onclick="modalContrat(${cc.client_id})"><i class="ti ti-pencil"></i></button>
        <button class="btn sm" title="Aperçu" onclick="apercuContrat(${cc.id})"><i class="ti ti-eye"></i></button>
        <button class="btn sm" title="PDF" onclick="exportContratPDF(${cc.id})"><i class="ti ti-file-type-pdf"></i></button>
      </td></tr>`;
  }).join('');
  showModal(`<div class="modal-header"><i class="ti ti-file-description" style="color:var(--accent)"></i><h2>${TR('Contrats-cadre de prêt')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-group" style="position:relative"><label class="form-label">${TR('Créer / gérer pour un distributeur')}</label>
        <input class="form-input" id="cc-pick-search" autocomplete="off" placeholder="${TR('Taper le nom du distributeur…')}" oninput="ccPickInput()" onfocus="ccPickInput()" onblur="setTimeout(function(){var d=document.getElementById('cc-pick-drop');if(d)d.style.display='none'},150)">
        <div id="cc-pick-drop" class="piece-dropdown" style="display:none"></div></div>
      ${rows.length?`<div class="card" style="padding:0;overflow:auto;margin-top:6px"><table class="table" style="width:100%"><thead><tr>
        <th style="text-align:left;padding:9px 10px">${TR('Distributeur')}</th><th style="text-align:left;padding:9px 10px">${TR('Statut')}</th><th></th></tr></thead>
        <tbody>${lignes}</tbody></table></div>`:`<div class="empty" style="padding:20px"><i class="ti ti-file-description"></i>${TR('Aucun contrat-cadre pour le moment.')}</div>`}
    </div>`);
}
window.ouvrirContratsModal = ouvrirContratsModal;
function ccPickInput(){
  const drop=$('cc-pick-drop'); if(!drop) return;
  const q=(gv('cc-pick-search')||'').toLowerCase().trim();
  const src=window._clientsCache||[];
  const res=(q?src.filter(c=>c.nom&&c.nom.toLowerCase().includes(q)):src).filter(c=>c.type!=='Particulier').slice(0,25);
  if(!res.length){ drop.style.display='none'; return; }
  drop.innerHTML=res.map(c=>'<div class="piece-option" onmousedown="event.preventDefault();modalContrat('+c.id+')"><div style="font-size:13px;font-weight:600">'+esc(c.nom)+'</div>'+(c.ville?'<div style="font-size:12px;color:var(--text3)">'+esc(c.ville)+'</div>':'')+'</div>').join('');
  drop.style.display='block';
}
window.ccPickInput = ccPickInput;

// Fenêtre de gestion du contrat-cadre d'un distributeur
async function modalContrat(clientId){
  if(!clientId){ toast(TR('Sélectionne un distributeur'),'ti-alert-circle','var(--warning)'); return; }
  let cl=null; try{ cl = await API.client(clientId); }catch(e){}
  // s'assure qu'un contrat existe (création idempotente)
  let cc=null;
  try{
    cc = await API.createContratCadre({
      client_id: clientId,
      distributeur_nom: cl?cl.nom:null,
      siret_distrib: cl?(cl.siret||cl.siren||''):'',
      siege_distrib: cl?[cl.adresse,cl.cp,cl.ville].filter(Boolean).join(' '):''
    });
    cc = await API.contratCadre(cc.id);
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const signe = cc.statut==='signe';
  showModal(`<div class="modal-header"><i class="ti ti-file-description" style="color:var(--accent)"></i><h2>${TR('Contrat-cadre')} — ${esc(cc.distributeur_nom||cl&&cl.nom||'')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <input type="hidden" id="cc-id" value="${cc.id}">
      <div style="margin-bottom:10px">${TR('Statut')} : ${contratBadge(cc.statut)}${cc.signed_at?` <span style="font-size:13px;color:var(--text2)">— ${TR('signé le')} ${fd((''+cc.signed_at).slice(0,10))}${cc.signataire_nom?(' '+TR('par')+' '+esc(cc.signataire_nom)):''}</span>`:''}</div>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">${TR('Représentant Eloflex')}</label><input class="form-input" id="cc-rep-eloflex" value="${esc(cc.representant_eloflex||(CURRENT_USER&&CURRENT_USER.nom)||'')}"></div>
        <div class="form-group"><label class="form-label">${TR('Représentant distributeur')}</label><input class="form-input" id="cc-rep-distrib" value="${esc(cc.representant_distrib||cc.signataire_nom||'')}"></div>
        <div class="form-group"><label class="form-label">${TR('SIRET distributeur')}</label><input class="form-input mono" id="cc-siret" value="${esc(cc.siret_distrib||'')}"></div>
        <div class="form-group"><label class="form-label">${TR('Lieu (Fait à)')}</label><input class="form-input" id="cc-lieu" value="${esc(cc.lieu||'')}"></div>
      </div>
      <div class="form-group"><label class="form-label">${TR('Siège du distributeur')}</label><input class="form-input" id="cc-siege" value="${esc(cc.siege_distrib||'')}"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
        <button class="btn" onclick="apercuContrat(${cc.id})"><i class="ti ti-eye"></i> ${TR('Aperçu')}</button>
        <button class="btn" onclick="exportContratPDF(${cc.id})"><i class="ti ti-file-type-pdf"></i> PDF</button>
        <button class="btn" onclick="modalDocsSignes('contrat',${cc.id},'${esc(String(cc.distributeur_nom||'')).replace(/'/g,'&#39;')}')"><i class="ti ti-paperclip"></i> ${TR('Documents signés')}</button>
        ${signe?'':`<button class="btn" onclick="montrerLienSignature(location.origin+'/contrat/'+'${cc.token_signature||''}')"><i class="ti ti-link"></i> ${TR('Lien de signature')}</button>
        <button class="btn primary" onclick="envoyerContratLien(${cc.id})"><i class="ti ti-mail"></i> ${TR('Envoyer à signer')}</button>
        <button class="btn success" onclick="modalContratSigneMail(${cc.id})"><i class="ti ti-mail-check"></i> ${TR('Signé par mail')}</button>`}
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn danger" style="margin-right:auto" onclick="supprContrat(${cc.id})"><i class="ti ti-trash"></i></button>
      <button class="btn" onclick="closeModal()">${TR('Fermer')}</button>
      <button class="btn primary" onclick="saveContratInfos(${cc.id})"><i class="ti ti-check"></i>${t('btn_enregistrer')||'Enregistrer'}</button>
    </div>`);
}
window.modalContrat = modalContrat;

async function saveContratInfos(id){
  const d = { lieu:gv('cc-lieu')||null, representant_eloflex:gv('cc-rep-eloflex')||null, representant_distrib:gv('cc-rep-distrib')||null, siret_distrib:gv('cc-siret')||null, siege_distrib:gv('cc-siege')||null };
  try{ await API.updateContratCadre(id, d); toast(TR('Contrat-cadre enregistré'),'ti-check','var(--success)'); closeModal(); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.saveContratInfos = saveContratInfos;

async function envoyerContratLien(id){
  // enregistre d'abord les infos saisies
  try{ await API.updateContratCadre(id, { lieu:gv('cc-lieu')||null, representant_eloflex:gv('cc-rep-eloflex')||null, representant_distrib:gv('cc-rep-distrib')||null, siret_distrib:gv('cc-siret')||null, siege_distrib:gv('cc-siege')||null }); }catch(e){}
  let cc; try{ cc = await API.contratCadre(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const dest = prompt(TR('Envoyer le contrat-cadre à signer à :'), cc.client_email_actuel||'');
  if(!dest) return;
  let pdfData=null; try{ if(typeof PDF!=='undefined' && PDF.contratCadreDoc) pdfData = PDF.contratCadreDoc(cc).output('datauristring'); }catch(e){}
  try{ const r = await API.envoyerContratCadre(id, dest, pdfData); toast(TR('Lien de signature envoyé à ')+r.to,'ti-mail','var(--success)'); closeModal(); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.envoyerContratLien = envoyerContratLien;

function modalContratSigneMail(id){
  const today = new Date().toISOString().slice(0,10);
  showModal(`<div class="modal-header"><i class="ti ti-mail-check" style="color:var(--accent)"></i><h2>${TR('Contrat-cadre signé par mail')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <p style="font-size:14px;color:var(--text2);margin-top:0">${TR('Le distributeur a renvoyé le contrat-cadre signé par e-mail. Indiquez la date de signature.')}</p>
      <div class="form-group"><label class="form-label">${TR('Date de signature')}</label><input class="form-input" id="cc-signe-date" type="date" value="${today}" style="max-width:200px"></div>
      <div class="form-group"><label class="form-label">${TR('Contrat signé reçu (PDF ou photo)')}</label><input class="form-input" id="cc-signe-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${t('btn_annuler')||'Annuler'}</button><button class="btn primary" onclick="validerContratSigneMail(${id})"><i class="ti ti-check"></i>${t('btn_enregistrer')||'Enregistrer'}</button></div>`);
}
window.modalContratSigneMail = modalContratSigneMail;
async function validerContratSigneMail(id){
  const d = gv('cc-signe-date'); if(!d){ toast(TR('Date requise'),'ti-alert-circle','var(--warning)'); return; }
  try{ const f = await lireFichierSigne('cc-signe-file');
    await API.signeContratCadreMail(id, d);
    if(f) await API.ajouterDocSigne('contrat', id, { fichier:f });
    closeModal(); toast(TR('Contrat-cadre signé par mail'),'ti-check','var(--success)'); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.validerContratSigneMail = validerContratSigneMail;

async function apercuContrat(id){
  let cc; try{ cc = await API.contratCadre(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  showModal(`<div class="modal-header"><i class="ti ti-file-description" style="color:var(--accent)"></i><h2>${TR('Aperçu du contrat-cadre')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="max-height:70vh;overflow:auto;background:#fff">${contratBonHTML(cc)}</div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Fermer')}</button><button class="btn primary" onclick="exportContratPDF(${id})"><i class="ti ti-file-type-pdf"></i>PDF</button></div>`);
}
window.apercuContrat = apercuContrat;

async function exportContratPDF(id){
  let cc; try{ cc = await API.contratCadre(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  if(typeof PDF!=='undefined' && PDF.contratCadre){ PDF.contratCadre(cc); } else { toast('Générateur PDF indisponible','ti-alert-circle','var(--danger)'); }
}
window.exportContratPDF = exportContratPDF;

async function supprContrat(id){
  if(!confirm(TR('Supprimer ce contrat-cadre ? (le distributeur devra le re-signer)'))) return;
  try{ await API.deleteContratCadre(id); toast(TR('Supprimé'),'ti-trash'); closeModal(); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.supprContrat = supprContrat;

// Aperçu HTML du contrat-cadre (résumé fidèle des articles)
function contratBonHTML(c){
  c = c || {};
  const nom = esc(c.distributeur_nom || c.client_nom_actuel || '…');
  return `<div style="font-family:Calibri,Arial,sans-serif;color:#222;font-size:12px;line-height:1.5;max-width:760px;margin:0 auto">
    <div style="text-align:center;color:#1F5C8C;font-size:17px;font-weight:bold">CONTRAT-CADRE DE PRÊT À USAGE</div>
    <div style="text-align:center;font-style:italic;color:#666;font-size:12px;margin:0 0 10px;border-bottom:2px solid #1F5C8C;padding-bottom:7px">Commodat – Articles 1875 à 1891 du Code civil</div>
    <p><b>Entre</b> ELOFLEX FRANCE SAS, 40 Avenue Augustin Dumont, 92240 Malakoff, SIREN 100 749 134 (« le Prêteur »)${c.representant_eloflex?', représentée par '+esc(c.representant_eloflex):''} <b>et</b> ${nom} (« l'Emprunteur »)${c.siege_distrib?', dont le siège social est situé '+esc(c.siege_distrib):''}${c.siret_distrib?' — '+(String(c.siret_distrib).replace(/\s+/g,'').length===9?'SIREN':'SIRET')+' : '+esc(c.siret_distrib):''}${c.representant_distrib?', représenté par '+esc(c.representant_distrib):''}.</p>
    <h3 style="color:#1F5C8C;font-size:13px;margin:12px 0 4px">Article 1 – Objet et nature juridique</h3>
    <p>Mise à disposition, à titre gratuit et temporaire, de fauteuils roulants électriques Eloflex aux fins exclusives d'essai patient supervisé par un ergothérapeute (arrêté du 6 février 2025 modifié, VPH, art. L.165-1 CSS). Commodat : ELOFLEX conserve la pleine propriété ; aucun transfert de propriété ne résulte de la remise. Chaque prêt fait l'objet d'un Bon de Prêt distinct.</p>
    <h3 style="color:#1F5C8C;font-size:13px;margin:12px 0 4px">Article 2 – Formules de prêt</h3>
    <p><b>Essai Court (15 à 30 j)</b> : max 30 jours calendaires dès la livraison, sauf prorogation écrite. <b>Prêt Long Terme (≥ 3 mois, renouvelable)</b> : réservé aux partenaires sélectionnés, engagements de l'article 4.2.</p>
    <h3 style="color:#1F5C8C;font-size:13px;margin:12px 0 4px">Article 3 – Livraison et état du matériel</h3>
    <p>Expédition par ELOFLEX à ses frais (sauf mention contraire). État des lieux contradictoire par la signature du Bon de Prêt. Conservation de l'emballage et des mousses.</p>
    <h3 style="color:#1F5C8C;font-size:13px;margin:12px 0 4px">Article 4 – Obligations de l'Emprunteur</h3>
    <p style="margin:0 0 3px">4.1 – Communes : essais supervisés par un ergothérapeute ; bon état et propreté ; interdiction de prêter/céder à un tiers ; signalement des incidents ; retour emballé avec mousses ; confirmation par e-mail avant retour ; respect du délai ; frais de retour 50 € HT/fauteuil ; prise en charge MO + pièces de remise en état.</p>
    <p style="margin:0">4.2 – Long Terme : état « quasi neuf » ; ≥ 1 essai/mois ; information en cas d'indisponibilité ; bilan trimestriel simplifié.</p>
    <h3 style="color:#1F5C8C;font-size:13px;margin:12px 0 4px">Article 5 – Responsabilité et garantie du matériel</h3>
    <p>L'Emprunteur est responsable du matériel dès sa réception et jusqu'à son retour effectif chez ELOFLEX (accusé de réception ou bon de livraison signé), articles 1880 à 1884 du Code civil. En cas de perte, vol, destruction ou détérioration importante, et si le matériel n'est pas retourné dans les délais impartis :</p>
    <ul style="margin:4px 0 8px;padding-left:18px">
      <li><b>Perte ou destruction totale</b> : la valeur déclarée dans le Bon de Prêt ou, à défaut, le prix catalogue public HT en vigueur à la date du sinistre.</li>
      <li><b>Dommages partiels</b> : ELOFLEX adresse un devis détaillé des réparations ; à défaut de contestation motivée dans un délai de quinze (15) jours, il est réputé accepté. En cas de contestation motivée, les Parties recherchent un accord amiable ; à défaut d'accord dans un délai de quinze (15) jours, le montant est déterminé par un réparateur indépendant spécialisé choisi d'un commun accord, dont les frais sont supportés par la Partie dont la position a été écartée. L'usure normale n'est pas facturée.</li>
    </ul>
    <p>L'Emprunteur est invité à s'assurer que sa police d'assurance RC professionnelle couvre les biens confiés à titre de prêt. ELOFLEX pourra demander une attestation d'assurance.</p>
    <h3 style="color:#1F5C8C;font-size:13px;margin:12px 0 4px">Article 6 – Frais de retour et d'emballage</h3>
    <table style="border-collapse:collapse;width:100%;font-size:12px;margin:4px 0 8px">
      <tr><th style="border:1px solid #CCC;padding:5px 8px;background:#F2F5F8;text-align:left">Prestation</th>
        <th style="border:1px solid #CCC;padding:5px 8px;background:#F2F5F8">Essai Court</th>
        <th style="border:1px solid #CCC;padding:5px 8px;background:#F2F5F8">Long Terme</th></tr>
      <tr><td style="border:1px solid #CCC;padding:5px 8px">Frais de retour (transport) par fauteuil</td>
        <td style="border:1px solid #CCC;padding:5px 8px;text-align:center">50 € HT</td>
        <td style="border:1px solid #CCC;padding:5px 8px;text-align:center">50 € HT</td></tr>
      <tr><td style="border:1px solid #CCC;padding:5px 8px">Supplément si emballage / mousses manquants</td>
        <td style="border:1px solid #CCC;padding:5px 8px;text-align:center">90 € HT*</td>
        <td style="border:1px solid #CCC;padding:5px 8px;text-align:center">90 € HT*</td></tr>
    </table>
    <p>* En complément des 50 € HT de frais de retour, soit 140 € HT au total si l'emballage d'origine et/ou les mousses de protection sont absents. Ces frais sont facturés séparément à l'issue du prêt et ne constituent en aucun cas une contrepartie financière du prêt.</p>
    <h3 style="color:#1F5C8C;font-size:13px;margin:12px 0 4px">Article 7 – Cession du matériel</h3>
    <p>Offre de rachat possible à tout moment, sans engagement pour ELOFLEX ; prix librement fixé au jour de la vente, formalisé par un bon de commande distinct + facture de vente. Le transfert de propriété met fin au prêt pour ce matériel.</p>
    <h3 style="color:#1F5C8C;font-size:13px;margin:12px 0 4px">Article 8 – Durée et fin du prêt</h3>
    <p>Fin à l'échéance du Bon de Prêt ; par accord mutuel ; à la demande d'ELOFLEX (préavis 15 j Essai Court / 30 j Long Terme) ; de plein droit sans préavis en cas de manquement grave. Restitution sous 7 jours calendaires après notification.</p>
    <h3 style="color:#1F5C8C;font-size:13px;margin:12px 0 4px">Article 9 – Dispositions générales</h3>
    <p>Droit français ; à défaut d'accord amiable, compétence exclusive des juridictions du siège d'ELOFLEX. Modification par avenant écrit ; divisibilité des clauses.</p>
    <p style="margin-top:10px">Fait à ${esc(c.lieu||'……………')}, le ${c.signed_at?fd((''+c.signed_at).slice(0,10)):'……/……/………'} — en deux exemplaires originaux.</p>
    <table style="width:100%;border-collapse:collapse;margin-top:8px"><tr>
      <td style="border:1px solid #CCC;padding:6px 9px;width:50%;vertical-align:top"><b>LE PRÊTEUR — ELOFLEX FRANCE SAS</b><br>Représenté par : ${esc(c.representant_eloflex||'')}<br><span style="font-size:10px;color:#777">Signé électroniquement le ${fd(((c.eloflex_date||c.created_at||new Date().toISOString())+'').slice(0,10))}</span></td>
      <td style="border:1px solid #CCC;padding:6px 9px;width:50%;vertical-align:top"><b>L'EMPRUNTEUR</b><br>${nom}<br>${c.signataire_nom?('Signé par : '+esc(c.signataire_nom)+(c.signed_at?' le '+fd((''+c.signed_at).slice(0,10)):'')):'Nom : _______________  « Lu et approuvé, bon pour accord »'}<br>${c.signature_data?`<img src="${c.signature_data}" style="max-height:60px;max-width:220px;margin-top:4px">`:'&nbsp;'}</td>
    </tr></table>
  </div>`;
}
window.contratBonHTML = contratBonHTML;

// ══════════════════════════════════════════════════════════════════
// ── DEMANDES D'INFORMATIONS (leads transmis aux distributeurs) ──
// ══════════════════════════════════════════════════════════════════
const DI_STATUTS = {
  transmise:   { l:'Transmise',    c:'#2563eb', ic:'ti-send' },
  relance:     { l:'Relancé mail', c:'#d97706', ic:'ti-mail-forward' },
  retour_recu: { l:'Appel émis',   c:'#16a34a', ic:'ti-phone-outgoing' },
  essai:       { l:'Essai',        c:'#7c3aed', ic:'ti-flask' },
  vente:       { l:'Vente',        c:'#15803d', ic:'ti-shopping-cart' },
  sans_suite:  { l:'Sans suite',   c:'#6b7280', ic:'ti-ban' },
  absence_retour:{ l:'Absence de retour', c:'#dc2626', ic:'ti-clock-x' },
  autre_distributeur:{ l:'Traité par l’autre distributeur', c:'#94a3b8', ic:'ti-arrows-exchange' },
};
const DI_NON_TRAITEES = ['transmise','relance'];   // = "En attente" (à traiter) — hors "Absence de retour"
function diBadge(s){ const u=DI_STATUTS[s]||{l:s,c:'#6b7280'}; return `<span style="display:inline-block;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:600;color:#fff;background:${u.c};white-space:nowrap">${u.l}</span>`; }
function diCouleur(s){ return (DI_STATUTS[s]||{c:'#6b7280'}).c; }
function diStatutOptions(sel){ return Object.keys(DI_STATUTS).map(k=>`<option value="${k}" ${k===sel?'selected':''}>${DI_STATUTS[k].l}</option>`).join(''); }
const _dfd = d => d ? fd((''+d).slice(0,10)) : '—';
function _joursDepuis(v){ if(!v) return null; const d=new Date((''+v).slice(0,10)); if(isNaN(d)) return null; return Math.max(0,Math.round((Date.now()-d.getTime())/86400000)); }
// Relances à faire (s'arrêtent dès que la demande est conclue) :
function diRelanceMailDue(d){ return d.statut==='transmise' && !d.relance_mail_date && (_joursDepuis(d.date_transmission)>=7); }
function diRelanceTelDue(d){ return d.statut==='relance' && d.relance_mail_date && !d.relance_tel_date && (_joursDepuis(d.relance_mail_date)>=7); }
function diRelanceDue(d){ return diRelanceMailDue(d) || diRelanceTelDue(d); }
// Sélecteur de statut en icônes : coloré = sélectionné, grisé = non sélectionné ; clic = change le statut
function diStatutIcons(d){
  // Date de chaque statut (dernier passage) pour l'afficher au survol
  const dates = {};
  if(Array.isArray(d.historique)) d.historique.forEach(h=>{ if(h && h.statut && h.date) dates[h.statut]=h.date; });
  if(d.statut && d.statut_date) dates[d.statut]=d.statut_date;
  return `<span style="display:inline-flex;align-items:center;gap:2px;white-space:nowrap">${Object.keys(DI_STATUTS).map(k=>{
    const u=DI_STATUTS[k], on=(d.statut===k);
    const t = u.l + (dates[k] ? ' — '+_dfd(dates[k]) : '');
    if(on) return `<span title="${t}" onclick="event.stopPropagation();setDemandeStatutInline(${d.id},'${k}')" style="cursor:pointer;background:${u.c};color:#fff;width:26px;height:26px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none"><i class="ti ${u.ic}" style="font-size:17px"></i></span>`;
    return `<span onclick="event.stopPropagation();setDemandeStatutInline(${d.id},'${k}')" title="${t}" style="cursor:pointer;width:25px;height:26px;display:inline-flex;align-items:center;justify-content:center;flex:none"><i class="ti ${u.ic}" style="font-size:19px;color:var(--text3);opacity:.3"></i></span>`;
  }).join('')}</span>`;
}
// Indication compacte « patient partagé » (vue par distributeur)
function diLienMini(d){
  const st=x=>x&&DI_STATUTS[x]?' · '+DI_STATUTS[x].l:'';
  const pill=(bg,bd,col,ic,txt,tit)=>`<div title="${tit}" style="margin-top:3px;display:inline-flex;align-items:center;gap:4px;background:${bg};color:${col};border:0.5px solid ${bd};border-radius:99px;padding:1px 7px;font-size:11px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><i class="ti ${ic}"></i> ${txt}</div>`;
  let h='';
  if(d.role_lien==='secondaire') h+=pill('#EEF4FB','#BFD3EA','#1F3A5F','ti-link',TR('Partagée avec')+' '+esc(d.lien_nom||'')+(d.lien_autres_noms?', '+esc(d.lien_autres_noms):'')+st(d.lien_statut),TR('Même patient, transmis aussi à d’autres distributeurs'));
  else {
    if(d.client3_id||d.distributeur3_nom) h+=' '+pill('#EEF4FB','#BFD3EA','#1F3A5F','ti-building-store','+ '+esc(d.client3_nom_actuel||d.distributeur3_nom||'')+st(d.lien3_statut),TR('2e distributeur proposé au patient'));
    if(d.client2_id) h+=' '+pill('#FAEEDA','#FAC775','#633806','ti-star','+ '+esc(d.client2_nom_actuel||d.distributeur2_nom||'')+st(d.lien2_statut),TR('Distributeur Privilèges / Avantage proposé au patient'));
  }
  return h?'<div>'+h+'</div>':'';
}
// Icône historique (placée en dernière colonne)
function diHistCell(d){
  const nb = Array.isArray(d.historique)?d.historique.length:0;
  if(nb<2 && !(Array.isArray(d.historique)&&d.historique.some(h=>h&&h.statut==='emails'))) return '';
  return `<i class="ti ti-history" title="${TR('Historique des statuts')}" onclick="event.stopPropagation();historiqueDemande(${d.id})" style="cursor:pointer;color:var(--text3);font-size:18px"></i>`;
}
async function setDemandeStatutInline(id, statut){
  try{ const r = await API.setDemandeInfoStatut(id, statut, {date_statut:new Date().toISOString().slice(0,10)});
    const nAutres = r && r.autre_mise_a_jour ? (Array.isArray(r.autre_mise_a_jour) ? r.autre_mise_a_jour.length : 1) : 0;
    if(nAutres) toast(nAutres>1 ? TR('Les demandes reliées chez les autres distributeurs passent en « traité par l’autre distributeur » (plus de relance).') : TR('La demande reliée chez l’autre distributeur passe en « traité par l’autre distributeur » (plus de relance).'),'ti-arrows-exchange');
    rafraichirDemandes();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.setDemandeStatutInline = setDemandeStatutInline;
// Groupe d'actions : envoyer le mail de relance (séparé du statut) + éditer + supprimer.
function diActionsCluster(d){
  const blink = diRelanceMailDue(d) ? ' di-blink' : '';
  const relTitle = TR('Relancer par mail')+(d.relance_mail_date?(' — '+TR('dernière : ')+_dfd(d.relance_mail_date)):'');
  return `<span style="display:inline-flex;gap:1px;flex:none">
    ${d.statut==='autre_distributeur' ? `<button class="btn sm" disabled title="${TR('Patient pris en charge par l’autre distributeur : pas de relance')}" style="opacity:.35"><i class="ti ti-mail-off"></i></button>`
      : `<button class="btn sm" title="${relTitle}${d.essai_interne?' — '+TR('essai interne : envoyée à info@eloflex.fr'):''}" onclick="event.stopPropagation();if(confirm('${d.essai_interne?TR('Essai interne : la relance part à info@eloflex.fr. Continuer ?'):TR('Envoyer le mail de relance à ce distributeur ?')}'))relancerMailContact(${d.id})" style="color:${d.relance_mail_date?'#d97706':'var(--accent)'}"><i class="ti ti-mail${blink}"></i></button>`}
    ${(()=>{ const env=(Array.isArray(d.historique)?d.historique:[]).filter(h=>h&&h.statut==='emails'); const der=env[env.length-1];
      const tt = der ? TR('Renvoyer les e-mails contact / distributeur')+' — '+TR('dernier envoi : ')+_dfd(der.date)+(der.detail?' ('+der.detail+')':'') : TR('Envoyer les e-mails contact / distributeur');
      return `<button class="btn sm" title="${esc(tt)}" onclick="event.stopPropagation();modalEmailsDemande(${d.id})" style="color:${der?'var(--success)':'var(--text3)'}"><i class="ti ti-mail-forward"></i></button>`; })()}
    <button class="btn sm" title="${TR('Modifier / changer de distributeur')}" onclick="event.stopPropagation();modalDemande(${d.client_id||'null'},'',${d.id})"><i class="ti ti-pencil"></i></button>
    <button class="btn sm danger" title="${TR('Supprimer ce contact')}" onclick="event.stopPropagation();supprDemande(${d.id})"><i class="ti ti-trash"></i></button>
  </span>`;
}
// Injecte le CSS de clignotement (une seule fois)
function diEnsureBlinkCSS(){
  if(document.getElementById('di-blink-css')) return;
  const s=document.createElement('style'); s.id='di-blink-css';
  s.textContent='@keyframes diBlink{0%,100%{opacity:1}50%{opacity:.15}} .di-blink{animation:diBlink 1s ease-in-out infinite}'
    + ' .di-table td{padding-top:11px!important;padding-bottom:11px!important;font-size:13.5px}'
    + ' .di-table th{padding-top:8px!important;padding-bottom:8px!important}';
  document.head.appendChild(s);
}
// Cellule "Relance mail" : enveloppe cliquable (envoie le mail au distributeur + date). Clignote si en attente et pas de relance après 7 j.
function diRelanceMailCell(d){
  const dt = d.relance_mail_date ? `<span style="font-size:11px;color:var(--text3);display:block;margin-top:2px">${_dfd(d.relance_mail_date)}</span>` : '';
  const j = _joursDepuis(d.date_transmission);
  const blink = (DI_NON_TRAITEES.includes(d.statut) && !d.relance_mail_date && j!=null && j>=7) ? ' di-blink' : '';
  return `<i class="ti ti-mail${blink}" title="${TR('Relancer par mail (au distributeur)')}" onclick="event.stopPropagation();relancerMailContact(${d.id})" style="cursor:pointer;color:${d.relance_mail_date?'#d97706':'var(--accent)'};font-size:18px"></i>${dt}`;
}
// Cellule "Relance téléphonique" : téléphone cliquable (enregistre la date). Clignote 7 j après la relance mail si pas encore fait.
function diRelanceTelCell(d){
  const dt = d.relance_tel_date ? `<span style="font-size:11px;color:var(--text3);display:block;margin-top:2px">${_dfd(d.relance_tel_date)}</span>` : '';
  const j = _joursDepuis(d.relance_mail_date);
  const blink = (DI_NON_TRAITEES.includes(d.statut) && d.relance_mail_date && !d.relance_tel_date && j!=null && j>=7) ? ' di-blink' : '';
  return `<i class="ti ti-phone${blink}" title="${TR('Marquer une relance téléphonique')}" onclick="event.stopPropagation();relanceTel(${d.id})" style="cursor:pointer;color:${d.relance_tel_date?'#16a34a':'var(--text3)'};font-size:18px"></i>${dt}`;
}
async function relancerMailContact(id){
  try{ const r=await API.relanceContactInfo(id); toast(TR('Relance envoyée à ')+r.to,'ti-mail','var(--success)'); rafraichirDemandes(); }
  catch(e){
    if(/adresse/i.test(e.message||'')){
      const dest=prompt(TR('Aucune adresse sur la fiche distributeur. Saisir une adresse e-mail :'),'');
      if(dest){ try{ const r=await API.relanceContactInfo(id,dest); toast(TR('Relance envoyée à ')+r.to,'ti-mail','var(--success)'); rafraichirDemandes(); }catch(e2){ toast('Erreur : '+e2.message,'ti-alert-circle','var(--danger)'); } }
    } else { toast('Erreur : '+(e.message||''),'ti-alert-circle','var(--danger)'); }
  }
}
window.relancerMailContact = relancerMailContact;
async function relanceTel(id){
  const today=new Date().toISOString().slice(0,10);
  const date=prompt(TR('Date de la relance téléphonique :'), today);
  if(date==null) return;
  try{ await API.relanceTelInfo(id, date||today); toast(TR('Relance téléphonique enregistrée'),'ti-phone','var(--success)'); rafraichirDemandes(); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.relanceTel = relanceTel;
// Petite légende des statuts
function diLegende(){
  return `<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;font-size:12px;color:var(--text2);margin-bottom:10px">
    <span style="font-weight:600;color:var(--text3)">${TR('Statuts')} :</span>
    ${Object.keys(DI_STATUTS).map(k=>`<span style="display:inline-flex;align-items:center;gap:4px"><span style="width:9px;height:9px;border-radius:99px;background:${DI_STATUTS[k].c};display:inline-block"></span>${DI_STATUTS[k].i} ${DI_STATUTS[k].l}</span>`).join('')}
  </div>`;
}
// Modale historique des statuts (timeline avec dates)
function historiqueDemande(id){
  const d = trouverDemande(id); if(!d){ toast(TR('Demande introuvable'),'ti-alert-circle','var(--warning)'); return; }
  let hist = Array.isArray(d.historique)?d.historique.slice():[];
  hist.sort((a,b)=>(''+(b.date||'')).localeCompare(''+(a.date||'')));
  const items = hist.length ? hist.map((h,i)=>`<div style="display:flex;gap:10px;align-items:flex-start;padding:8px 0;${i?'border-top:0.5px solid var(--border)':''}">
      <span style="width:11px;height:11px;border-radius:99px;background:${h.statut==='emails'?'#2B7DC7':diCouleur(h.statut)};margin-top:3px;flex:none"></span>
      <div style="flex:1"><div>${h.statut==='emails'?`<span style="display:inline-block;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:600;color:#fff;background:#2B7DC7">✉️ ${TR('E-mails envoyés')}</span>`:diBadge(h.statut)}</div>
      ${h.detail?`<div style="font-size:12px;color:var(--text2);margin-top:2px">${esc(h.detail)}</div>`:''}
      <div style="font-size:12px;color:var(--text3);margin-top:2px">${_dfd(h.date)}${h.par?(' · '+esc(h.par)):''}</div></div>
    </div>`).join('') : `<div style="color:var(--text3);font-size:13px">${TR('Aucun changement de statut enregistré.')}</div>`;
  showModal(`<div class="modal-header"><i class="ti ti-history" style="color:var(--accent)"></i><h2>${TR('Historique du suivi')} — ${esc(d.nom||'')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div style="font-size:13px;color:var(--text3);margin-bottom:6px">${TR('Transmis le')} ${_dfd(d.date_transmission)}</div>
      ${items}
    </div>`);
}
window.historiqueDemande = historiqueDemande;
function trouverDemande(id){
  id = Number(id);
  const groups = window._DI_GROUPS||{};
  for(const k in groups){ const f=(groups[k].items||[]).find(x=>Number(x.id)===id); if(f) return f; }
  return (window._DI_ROWS||[]).find(x=>Number(x.id)===id) || null;
}

// ── Section sur la fiche distributeur ──
async function chargerDemandesFiche(clientId){
  const el = document.getElementById('client-demandes'); if(!el) return;
  const nom = el.getAttribute('data-nom')||''; const email = el.getAttribute('data-email')||'';
  let rows=[]; try{ rows = await API.demandesInfo({client_id:clientId}); }catch(e){ el.innerHTML=''; return; }
  const nonTraitees = rows.filter(r=>DI_NON_TRAITEES.includes(r.statut)).length;
  const absN = rows.filter(r=>r.statut==='absence_retour').length;
  const alerte = absN>3 ? `<div style="background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;border-radius:8px;padding:8px 12px;margin:4px 0 10px;font-size:14px;font-weight:600"><i class="ti ti-alert-triangle"></i> ${TR('Distributeur peu réactif :')} ${absN} ${TR('demandes en « absence de retour » (le distributeur ne fait pas les relances).')}</div>` : '';
  const header = `<div class="section-title" style="margin:4px 0 8px;display:flex;align-items:center;gap:8px">
      <i class="ti ti-address-book"></i>${TR("Demandes d'informations")}
      <span class="badge hg" style="font-weight:600">${rows.length}</span>
      ${nonTraitees?`<span style="color:#d97706;font-size:13px;font-weight:600">● ${nonTraitees} ${TR('en attente')}</span>`:''}
      <span style="margin-left:auto;display:flex;gap:6px">
        <button class="btn sm primary" onclick="modalDemande(${clientId},'${esc(nom).replace(/'/g,'&#39;')}')"><i class="ti ti-plus"></i> ${TR('Ajouter')}</button>
        ${nonTraitees?`<button class="btn sm" onclick="relancerDemandes(${clientId},'${esc(email).replace(/'/g,'&#39;')}')"><i class="ti ti-mail"></i> ${TR('Demander un retour')}</button>`:''}
        <button class="btn sm" onclick="exporterDemandes(${clientId})"><i class="ti ti-download"></i> ${TR('Export')}</button>
      </span></div>` + alerte;
  if(!rows.length){ el.innerHTML = header + `<div style="font-size:13px;color:var(--text3);padding:6px 0">${TR('Aucune demande transmise pour ce distributeur.')}</div>`; return; }
  el.innerHTML = header + demandesTableHTML(rows, false);
}
window.chargerDemandesFiche = chargerDemandesFiche;

// ── Tableau des demandes (réutilisé fiche + vue globale) ──
function demandesTableHTML(rows, withDistrib){
  diEnsureBlinkCSS();
  const lignes = rows.map(d=>`<tr style="border-top:0.5px solid var(--border)">
    <td style="padding:8px 8px;border-left:3px solid ${diCouleur(d.statut)}"><div style="display:flex;align-items:center;gap:12px">${diStatutIcons(d)}${diActionsCluster(d)}</div></td>
    <td style="padding:8px 10px;white-space:nowrap">${_dfd(d.date_transmission)}</td>
    ${withDistrib?`<td style="padding:8px 10px">${esc(d.client_nom_actuel||d.distributeur_nom||'—')}</td>`:''}
    <td style="padding:8px 10px">${esc(d.nom||'')}${d.contact_facebook?diBadgeFb():''}${d.essai_interne?`<div style="margin-top:3px"><span style="display:inline-flex;align-items:center;gap:3px;background:#FFF4CC;color:#5A3E00;border:1px dashed #C98A00;border-radius:99px;padding:1px 7px;font-size:11px;font-weight:700"><i class="ti ti-flask"></i> ${TR('Essai interne')}</span></div>`:''}${d.role_lien==='secondaire'?`<div title="${TR('Même patient, transmis aussi au distributeur le plus proche')}" style="margin-top:3px;display:inline-flex;align-items:center;gap:4px;background:#EEF4FB;color:#1F3A5F;border:0.5px solid #BFD3EA;border-radius:99px;padding:1px 7px;font-size:11.5px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><i class="ti ti-link"></i> ${TR('Partagée avec')} ${esc(d.lien_nom||'')}${d.lien_autres_noms?', '+esc(d.lien_autres_noms):''}${d.lien_statut&&DI_STATUTS[d.lien_statut]?' · '+DI_STATUTS[d.lien_statut].l:''}</div>`:''}${d.client2_id?`<div title="${TR('2e distributeur proposé au patient')}" style="margin-top:3px;display:inline-flex;align-items:center;gap:4px;background:#FAEEDA;color:#633806;border:0.5px solid #FAC775;border-radius:99px;padding:1px 7px;font-size:11.5px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${d.client2_privileges?badgeOptionCarte('privileges',13):''}${d.client2_avantages?badgeOptionCarte('avantages',13):''}+ ${esc(d.client2_nom_actuel||d.distributeur2_nom||'')}${d.lien2_statut&&DI_STATUTS[d.lien2_statut]?' · '+DI_STATUTS[d.lien2_statut].l:''}</div>`:''}${(d.client3_id||d.distributeur3_nom)&&d.role_lien!=='secondaire'?`<div title="${TR('2e distributeur proposé au patient')}" style="margin-top:3px;display:inline-flex;align-items:center;gap:4px;background:#EEF4FB;color:#1F3A5F;border:0.5px solid #BFD3EA;border-radius:99px;padding:1px 7px;font-size:11.5px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><i class="ti ti-building-store"></i> + ${esc(d.client3_nom_actuel||d.distributeur3_nom||'')}${d.lien3_statut&&DI_STATUTS[d.lien3_statut]?' · '+DI_STATUTS[d.lien3_statut].l:''}</div>`:''}</td>
    <td style="padding:8px 10px;white-space:nowrap">${d.telephone?`<a href="tel:${esc(telHref(d.telephone))}" style="color:inherit;text-decoration:none">${esc(fmtTel(d.telephone))}</a>`:'—'}</td>
    <td style="padding:8px 10px;word-break:break-word">${d.email?mailLiens(d.email,'color:var(--accent);text-decoration:none;font-size:13px'):'—'}</td>
    <td style="padding:8px 10px;white-space:nowrap">${esc(d.ville||'')}${d.cp?`<span style="color:var(--text3)"> ${esc(d.cp)}</span>`:''}${(!d.ville&&!d.cp)?'—':''}</td>
    <td style="padding:8px 10px;font-size:13px">${esc(d.demande_client||'')}</td>
    <td style="padding:8px 10px;font-size:13px;color:var(--text2)">${esc(d.annotation||'')}</td>
    <td style="padding:8px 8px;text-align:center">${diHistCell(d)}</td>
    </tr>`).join('');
  return `<div class="card" style="padding:0;overflow:hidden"><div class="table-wrap"><table class="table di-table" style="width:100%;table-layout:fixed">
    <colgroup>
      <col style="width:358px"><col style="width:96px">${withDistrib?'<col style="width:160px">':''}<col style="width:160px"><col style="width:128px">
      <col style="width:220px"><col style="width:128px"><col style="width:300px"><col style="width:280px"><col style="width:44px">
    </colgroup>
    <thead><tr>
    <th style="text-align:left;padding:8px 8px">${TR('Statut')}</th>
    <th style="text-align:left;padding:8px 10px">${TR('Date')}</th>
    ${withDistrib?`<th style="text-align:left;padding:8px 10px">${TR('Distributeur')}</th>`:''}
    <th style="text-align:left;padding:8px 10px">${TR('Contact')}</th>
    <th style="text-align:left;padding:8px 10px">${TR('Téléphone')}</th>
    <th style="text-align:left;padding:8px 10px">${TR('Mail')}</th>
    <th style="text-align:left;padding:8px 10px">${TR('Ville / CP')}</th>
    <th style="text-align:left;padding:8px 10px">${TR('Demande client')}</th>
    <th style="text-align:left;padding:8px 10px">${TR('Annotation de suivi')}</th>
    <th style="text-align:center;padding:8px 6px" title="${TR('Historique')}"><i class="ti ti-history"></i></th>
  </tr></thead><tbody>${lignes}</tbody></table></div></div>`;
}

// ── Vue globale ──
let DEMANDES_FILTRE = { statut:'', non_traitees:false, q:'' };
let DEMANDES_VUE = 'distrib';   // 'liste' | 'distrib'
let DI_OPEN = new Set();         // noms des distributeurs dépliés (persiste au re-render)
function setDemandesVue(v){ DEMANDES_VUE=v; render(); }
window.setDemandesVue = setDemandesVue;
async function renderDemandes(ttl,c,a){
  ttl.textContent = TR("Demandes d'informations");
  a.innerHTML = `<label class="btn sm" style="cursor:pointer"><input type="file" accept=".xlsx,.xls" style="display:none" onchange="importDemandesExcel(this)"><i class="ti ti-upload"></i> ${TR('Importer Excel')}</label>
    <button class="btn sm" onclick="exporterDemandes()"><i class="ti ti-download"></i> ${TR('Export')}</button>
    <button class="btn sm" onclick="modalRelancesDI()" title="${TR('Relancer les distributeurs : contacts transmis il y a 3 mois maximum')}"><i class="ti ti-send"></i> ${TR('Relances')}</button>
    ${(typeof isAdmin==='function' && isAdmin()) ? `<button class="btn sm" onclick="modalControleNoms()" title="${TR('Compare les noms avec Pennylane')}"><i class="ti ti-id-badge-2"></i> ${TR('Contrôle des noms')}</button>` : ''}
    <button class="btn sm primary" onclick="diNouvelleDemandeCarte()" title="${TR('Ouvre la demande à côté de la carte : le distributeur saisi y est centré')}"><i class="ti ti-plus"></i> ${TR('Nouvelle demande')}</button>`;
  let stats={total:0,non_traitees:0,par_statut:{}}; try{ stats=await API.demandesInfoStats(); }catch(e){}
  const tiles = `<div class="grid-2" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin-bottom:12px">
    <div class="stat-card"><div class="stat-label">${TR('Total')}</div><div class="stat-value">${stats.total||0}</div></div>
    <div class="stat-card"><div class="stat-label">${TR('En attente')}</div><div class="stat-value" style="color:#d97706">${stats.non_traitees||0}</div></div>
    <div class="stat-card" title="${TR('Mail')} : ${stats.relances_mail||0} · ${TR('Téléphone')} : ${stats.relances_tel||0}" onclick="DI_RELANCE_ONLY=true;DI_STATUT_FILTRE=new Set();setDemandesVue('distrib')" style="cursor:pointer;border:1px solid ${(stats.relances_a_faire||0)?'#dc2626':'var(--border)'}">
      <div class="stat-label"><i class="ti ti-bell-ringing"></i> ${TR('Relances à faire')}</div>
      <div class="stat-value" style="color:${(stats.relances_a_faire||0)?'#dc2626':'var(--text3)'}">${stats.relances_a_faire||0}</div></div>
    ${['retour_recu','essai','vente'].map(k=>`<div class="stat-card"><div class="stat-label">${DI_STATUTS[k].l}</div><div class="stat-value" style="color:${DI_STATUTS[k].c}">${stats.par_statut[k]||0}</div></div>`).join('')}
  </div>`;
  const vueTabs = `<div style="display:inline-flex;border:1px solid var(--border);border-radius:8px;overflow:hidden;margin-bottom:10px">
    <button class="btn sm" style="border:0;border-radius:0;${DEMANDES_VUE==='liste'?'background:var(--accent);color:#fff':''}" onclick="setDemandesVue('liste')"><i class="ti ti-list"></i> ${TR('Liste')}</button>
    <button class="btn sm" style="border:0;border-radius:0;${DEMANDES_VUE==='distrib'?'background:var(--accent);color:#fff':''}" onclick="setDemandesVue('distrib')"><i class="ti ti-building-store"></i> ${TR('Par distributeur')}</button>
  </div>
  <select class="form-input" style="display:inline-block;width:auto;margin:0 0 10px 8px;padding:5px 10px;font-size:13px;vertical-align:top" title="${TR('Période affichée')}" onchange="DI_ANNEE=this.value;render()">${diAnneeOptions()}</select>`;
  const filtres = `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;align-items:center">
    <input class="form-input" id="di-q" placeholder="${TR('Rechercher (contact, distributeur, ville…)')}" value="${esc(DEMANDES_FILTRE.q)}" oninput="DEMANDES_FILTRE.q=this.value;clearTimeout(window._diT);window._diT=setTimeout(chargerDemandesGlobal,300)" style="max-width:320px">
    <select class="form-input" id="di-statut" onchange="DEMANDES_FILTRE.statut=this.value;chargerDemandesGlobal()" style="max-width:180px"><option value="">${TR('Tous les statuts')}</option>${diStatutOptions(DEMANDES_FILTRE.statut)}</select>
    <label style="display:flex;align-items:center;gap:6px;font-size:14px;cursor:pointer"><input type="checkbox" ${DEMANDES_FILTRE.non_traitees?'checked':''} onchange="DEMANDES_FILTRE.non_traitees=this.checked;chargerDemandesGlobal()"> ${TR('En attente seulement')}</label>
  </div>`;
  if(DEMANDES_VUE==='distrib'){
    c.innerHTML = tiles + vueTabs + `<div id="di-distrib-list"><div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${TR('Chargement…')}</div></div>`;
    chargerDemandesParDistrib();
  } else {
    c.innerHTML = tiles + vueTabs + filtres + `<div id="di-global-list"><div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${TR('Chargement…')}</div></div>`;
    chargerDemandesGlobal();
  }
}
window.renderDemandes = renderDemandes;
// ── Période affichée : Tous / En cours (non clôturées) / une année ──
let DI_ANNEE = 'tous';
const DI_EN_COURS = ['transmise','relance','retour_recu','essai'];
function diAnneeOptions(){
  const an = new Date().getFullYear(), opts = [['tous',TR('Toutes les années')],['encours',TR('En cours (non clôturées)')]];
  for(let y=an; y>=2020; y--) opts.push([String(y), String(y)]);
  return opts.map(([v,l])=>`<option value="${v}" ${DI_ANNEE===v?'selected':''}>${l}</option>`).join('');
}
function diFiltrerAnnee(rows){
  if(!DI_ANNEE || DI_ANNEE==='tous') return rows;
  if(DI_ANNEE==='encours') return rows.filter(d=>DI_EN_COURS.includes(d.statut));
  return rows.filter(d=>String(d.date_transmission||d.created_at||'').slice(0,4)===DI_ANNEE);
}
window.diFiltrerAnnee = diFiltrerAnnee;

// ── Relances groupées : contacts transmis il y a 3 mois maximum ──
let _RDI = null;
async function modalRelancesDI(mois){
  mois = mois || 3;
  let r; try{ r = await API.get('/demandes-info/relances/candidats?mois='+mois); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  _RDI = { mois, r, sel: new Set(r.demandes.filter(d=>!d.relance_off && d.email_distributeur).map(d=>d.id)) };
  showModal(`<div class="modal-header"><i class="ti ti-send" style="color:var(--accent)"></i><h2>${TR('Relances des distributeurs')}</h2>
      <select class="form-input" style="width:auto;padding:4px 8px;font-size:13px" onchange="modalRelancesDI(parseInt(this.value))">${[1,2,3,6].map(m=>`<option value="${m}" ${m===mois?'selected':''}>${m} ${TR('mois')}</option>`).join('')}</select>
      <button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="max-width:920px">
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--bg);border-radius:9px;padding:8px 12px;font-size:13px;margin-bottom:10px">
        <i class="ti ti-clock-play" style="font-size:18px;color:${r.auto?'var(--success)':'var(--text3)'}"></i>
        <div style="flex:1;min-width:240px"><b>${TR('Relance automatique')} J+${r.jours}</b> — ${r.auto?TR('activée'):TR('désactivée')}
          <div style="font-size:12px;color:var(--text3)">${TR('Pour les demandes transmises depuis le')} ${fd(String(r.depuis).slice(0,10))} ${TR('et toujours « Transmise » 15 jours après (jours ouvrés, 9 h 20). Un récapitulatif est envoyé à info@eloflex.fr.')}</div></div>
        ${(typeof isAdmin==='function' && isAdmin())?`<button class="btn sm" onclick="rdiAuto(${r.auto?'false':'true'})">${r.auto?TR('Désactiver'):TR('Activer')}</button>`:''}
      </div>
      <div style="font-size:12.5px;color:var(--text3);margin-bottom:8px">${TR('Contacts « Transmise » ou « Relancé » des')} ${mois} ${TR('derniers mois. Décochez pour ne pas relancer cette fois ; « Désactiver » exclut le contact de toutes les relances (manuelles et automatiques). Un seul e-mail par distributeur, puis un récapitulatif à info@eloflex.fr.')}</div>
      <div id="rdi-liste"></div>
    </div>
    <div class="modal-footer"><span id="rdi-compte" style="flex:1;font-size:13px;color:var(--text2)"></span>
      <button class="btn" onclick="closeModal()">${TR('Fermer')}</button>
      <button class="btn primary" id="rdi-envoyer" onclick="rdiEnvoyer()"><i class="ti ti-send"></i> ${TR('Envoyer les relances')}</button></div>`);
  rdiDessiner();
}
window.modalRelancesDI = modalRelancesDI;
function rdiDessiner(){
  const z=document.getElementById('rdi-liste'); if(!z||!_RDI) return;
  const L=_RDI.r.demandes;
  if(!L.length){ z.innerHTML=`<div class="empty"><i class="ti ti-mood-smile"></i>${TR('Aucun contact à relancer sur cette période.')}</div>`; rdiCompte(); return; }
  const groupes={}; L.forEach(d=>{ const k=d.client_id||('n:'+d.distributeur); (groupes[k]=groupes[k]||{nom:d.distributeur||'—',email:d.email_distributeur,items:[]}).items.push(d); });
  const jours = d => Math.floor((Date.now()-new Date(String(d.date_transmission).slice(0,10)+'T00:00:00'))/86400000);
  z.innerHTML = Object.values(groupes).map(g=>{
    const tous = g.items.filter(d=>!d.relance_off && g.email).every(d=>_RDI.sel.has(d.id)) && g.items.some(d=>!d.relance_off);
    return `<div style="border:0.5px solid var(--border-s,var(--border));border-radius:10px;margin-bottom:8px;overflow:hidden">
      <div style="display:flex;align-items:center;gap:8px;padding:7px 10px;background:var(--bg);font-size:13px">
        <input type="checkbox" ${tous?'checked':''} ${g.email?'':'disabled'} onchange="rdiGroupe(${esc(JSON.stringify(g.items.map(d=>d.id)))},this.checked)">
        <b style="flex:1">${esc(g.nom)}</b>
        ${g.email?`<span style="color:var(--text3);font-size:12px">${esc(g.email)}</span>`:`<span style="color:var(--danger);font-size:12px"><i class="ti ti-mail-off"></i> ${TR('pas d’e-mail sur la fiche')}</span>`}
      </div>
      ${g.items.map(d=>`<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:5px 10px 5px 28px;font-size:13px;border-top:0.5px solid var(--border-s,var(--border));${d.relance_off?'opacity:.5':''}">
        <input type="checkbox" ${_RDI.sel.has(d.id)?'checked':''} ${(d.relance_off||!g.email)?'disabled':''} onchange="rdiCocher(${d.id},this.checked)">
        <span style="min-width:180px">${d.contact_facebook?`<i class="ti ti-brand-facebook" style="color:#1877F2"></i> ${TR('Contact Facebook')}`:esc(d.nom||'—')}</span>
        <span style="color:var(--text3)">${esc([d.ville,d.cp].filter(Boolean).join(' '))}</span>
        <span style="color:var(--text3)">· ${TR('transmis le')} ${fd(String(d.date_transmission).slice(0,10))} (${jours(d)} j)</span>
        ${d.relance_mail_date?`<span class="badge" style="background:#d9770618;color:#b45309">${TR('relancé le')} ${fd(String(d.relance_mail_date).slice(0,10))}</span>`:''}
        <span style="flex:1"></span>
        <button class="btn sm" type="button" onclick="rdiOff(${d.id},${d.relance_off?'false':'true'})" title="${d.relance_off?TR('Réactiver les relances pour ce contact'):TR('Ne plus relancer ce contact (manuel et automatique)')}">${d.relance_off?`<i class="ti ti-bell"></i>${TR('Réactiver')}`:`<i class="ti ti-bell-off"></i>${TR('Désactiver')}`}</button>
      </div>`).join('')}</div>`;
  }).join('');
  rdiCompte();
}
function rdiCompte(){
  const ids=[..._RDI.sel]; const L=_RDI.r.demandes.filter(d=>ids.includes(d.id));
  const nd=new Set(L.map(d=>d.client_id||d.distributeur)).size;
  const c=document.getElementById('rdi-compte'); if(c) c.textContent = L.length ? `${L.length} ${TR('contact(s)')} · ${nd} ${TR('distributeur(s)')} = ${nd} ${TR('e-mail(s)')}` : TR('Aucun contact sélectionné');
  const b=document.getElementById('rdi-envoyer'); if(b) b.disabled=!L.length;
}
function rdiCocher(id,on){ if(on) _RDI.sel.add(id); else _RDI.sel.delete(id); rdiDessiner(); }
function rdiGroupe(ids,on){ ids.forEach(id=>{ const d=_RDI.r.demandes.find(x=>x.id===id); if(on && d && !d.relance_off && d.email_distributeur) _RDI.sel.add(id); else _RDI.sel.delete(id); }); rdiDessiner(); }
async function rdiOff(id,off){
  try{ await API.post(`/demandes-info/${id}/relance-off`,{off}); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const d=_RDI.r.demandes.find(x=>x.id===id); if(d){ d.relance_off=off; if(off) _RDI.sel.delete(id); }
  rdiDessiner();
}
async function rdiAuto(on){
  try{ await API.post('/demandes-info/relances/auto',{actif:on}); toast(on?TR('Relance automatique activée'):TR('Relance automatique désactivée'),'ti-check','var(--success)'); modalRelancesDI(_RDI&&_RDI.mois); }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
async function rdiEnvoyer(){
  const ids=[..._RDI.sel]; if(!ids.length) return;
  const nd=new Set(_RDI.r.demandes.filter(d=>ids.includes(d.id)).map(d=>d.client_id||d.distributeur)).size;
  if(!confirm(TR('Envoyer')+' '+nd+' '+TR('e-mail(s) de relance')+' ('+ids.length+' '+TR('contact(s)')+') '+TR('puis le récapitulatif à info@eloflex.fr ?'))) return;
  const b=document.getElementById('rdi-envoyer'); if(b){ b.disabled=true; b.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Envoi…'); }
  let r; try{ r=await API.post('/demandes-info/relances/envoyer',{ids}); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); if(b){b.disabled=false;b.innerHTML='<i class="ti ti-send"></i> '+TR('Envoyer les relances');} return; }
  const ok=r.bilan.filter(x=>x.etat==='Envoyée');
  showModal(`<div class="modal-header"><i class="ti ti-check" style="color:var(--success)"></i><h2>${TR('Relances envoyées')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body"><p style="font-size:14px">${ok.length} ${TR('distributeur(s) relancé(s)')} — ${TR('récapitulatif envoyé à info@eloflex.fr.')}</p>
      ${r.bilan.map(x=>`<div style="font-size:13px;padding:3px 0"><b>${esc(x.distributeur)}</b> (${x.nb}) — <span style="color:${x.etat==='Envoyée'?'var(--success)':'var(--warning)'}">${esc(x.etat)}</span></div>`).join('')}</div>
    <div class="modal-footer"><button class="btn primary" onclick="closeModal();if(STATE.view==='demandes')render()">${TR('Fermer')}</button></div>`);
}
Object.assign(window,{rdiCocher,rdiGroupe,rdiOff,rdiAuto,rdiEnvoyer});

// ── Contrôle des noms : fiches + demandes d'info ↔ Pennylane ──
async function modalControleNoms(forcer){
  showModal(`<div class="modal-header"><i class="ti ti-id-badge-2" style="color:var(--accent)"></i><h2>${TR('Contrôle des noms — Pennylane')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" id="cn-body"><div style="font-size:13px;color:var(--text2)"><i class="ti ti-loader-2"></i> ${TR('Lecture des clients Pennylane et comparaison (environ 30 s)…')}</div></div>`);
  let r; try{ r=await API.get('/admin/controle-noms'+(forcer?'?forcer=1':'')); }catch(e){ const z=document.getElementById('cn-body'); if(z) z.innerHTML=`<div style="color:var(--danger)">${esc(e.message)}</div>`; return; }
  const z=document.getElementById('cn-body'); if(!z) return;
  const s=r.stats;
  const tuile=(l,v,c)=>`<div class="stat-card"><div class="stat-label">${l}</div><div class="stat-value" style="color:${c||'inherit'}">${v}</div></div>`;
  z.innerHTML=`<div class="grid-2" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:12px">
      ${tuile(TR('Fiches contrôlées'),s.fiches)}${tuile(TR('Même nom'),s.identiques,'var(--success)')}${tuile(TR('Nom différent'),s.differences-s.variantes,'#dc2626')}
      ${tuile(TR('Variantes d’écriture'),s.variantes,'#d97706')}${tuile(TR('Absentes de Pennylane'),s.non_trouves)}${tuile(TR('Demandes d’info à vérifier'),s.demandes,'#7c3aed')}</div>
    <div style="font-size:12px;color:var(--text3);margin-bottom:8px">${TR('Rapprochement : fiche liée, SIREN, e-mail, téléphone, adresse, puis nom. Rien n’est modifié.')} ${TR('Généré le')} ${new Date(r.genere_le).toLocaleString('fr-FR')}.</div>
    <div style="display:flex;gap:8px;margin-bottom:10px"><a class="btn primary sm" href="/api/admin/controle-noms.xlsx" target="_blank"><i class="ti ti-file-spreadsheet"></i> ${TR('Rapport Excel complet')}</a>
      <button class="btn sm" onclick="modalControleNoms(true)"><i class="ti ti-refresh"></i> ${TR('Relancer le contrôle')}</button></div>
    <div style="max-height:46vh;overflow:auto;border:0.5px solid var(--border);border-radius:8px">
      <table class="table" style="font-size:12.5px"><thead><tr><th>${TR('Appli')}</th><th>Pennylane</th><th>${TR('Rapproché par')}</th><th>${TR('E-mail')}</th><th>${TR('Tél.')}</th><th>${TR('Adresse')}</th></tr></thead><tbody>
      ${r.differences.slice(0,300).map(d=>`<tr style="cursor:pointer" onclick="closeModal();setTimeout(()=>modalEditClient(${d.client_id}),150)">
        <td><b>${esc(d.nom_appli)}</b>${d.niveau!=='Nom différent'?` <span class="badge" style="background:#d9770618;color:#b45309;font-size:10.5px">${TR('variante')}</span>`:''}</td><td>${esc(d.nom_pennylane)}</td><td style="color:var(--text3)">${esc(d.rapprochement)}</td>
        <td>${esc(d.email)}</td><td>${esc(d.tel)}</td><td>${esc(d.adresse)}</td></tr>`).join('')}</tbody></table></div>`;
}
window.modalControleNoms = modalControleNoms;
async function chargerDemandesGlobal(){
  const el = document.getElementById('di-global-list'); if(!el) return;
  const params={}; if(DEMANDES_FILTRE.statut) params.statut=DEMANDES_FILTRE.statut; if(DEMANDES_FILTRE.non_traitees) params.non_traitees='1'; if(DEMANDES_FILTRE.q) params.q=DEMANDES_FILTRE.q;
  let rows=[]; try{ rows=await API.demandesInfo(params); }catch(e){ el.innerHTML=`<div class="empty">Erreur : ${esc(e.message)}</div>`; return; }
  rows = diFiltrerAnnee(rows);
  window._DI_ROWS = rows;
  if(!rows.length){ el.innerHTML=`<div class="empty"><i class="ti ti-address-book"></i>${TR('Aucune demande.')}</div>`; return; }
  el.innerHTML = `<div style="font-size:13px;color:var(--text3);margin-bottom:6px">${rows.length} ${TR('demande(s)')}</div>` + demandesTableHTML(rows, true);
}
window.chargerDemandesGlobal = chargerDemandesGlobal;

// ── Vue par distributeur (accordéon alphabétique, façon Excel) ──
let DI_DISTRIB_Q = '';
let DI_STATUT_FILTRE = new Set();   // filtre par catégorie de statut (vue par distributeur)
let DI_RELANCE_ONLY = false;        // filtre "Relances à faire"
const DI_NON_TRAITEES_FILTRE = ['transmise','relance','retour_recu'];   // "Non traitées" = 3 premiers statuts
function diFiltreRelances(){ DI_RELANCE_ONLY=!DI_RELANCE_ONLY; if(STATE.view==='demandes'){ DEMANDES_VUE='distrib'; if(document.getElementById('di-distrib-list')) chargerDemandesParDistrib(); else render(); } }
window.diFiltreRelances = diFiltreRelances;
function diFiltreStatut(k){ if(DI_STATUT_FILTRE.has(k)) DI_STATUT_FILTRE.delete(k); else DI_STATUT_FILTRE.add(k); chargerDemandesParDistrib(); }
window.diFiltreStatut = diFiltreStatut;
function diFiltreNonTraitees(){ const on = DI_STATUT_FILTRE.size===DI_NON_TRAITEES_FILTRE.length && DI_NON_TRAITEES_FILTRE.every(x=>DI_STATUT_FILTRE.has(x)); DI_STATUT_FILTRE = new Set(on?[]:DI_NON_TRAITEES_FILTRE); chargerDemandesParDistrib(); }
window.diFiltreNonTraitees = diFiltreNonTraitees;
function diFiltreReset(){ DI_STATUT_FILTRE = new Set(); chargerDemandesParDistrib(); }
window.diFiltreReset = diFiltreReset;
const _diKey = s => (s==null?'':String(s)).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
async function chargerDemandesParDistrib(){
  const el = document.getElementById('di-distrib-list'); if(!el) return;
  let rows=[]; try{ rows=diFiltrerAnnee((await API.demandesInfo({})).filter(d=>!d.essai_interne)); }catch(e){ el.innerHTML=`<div class="empty">Erreur : ${esc(e.message)}</div>`; return; }
  if(!rows.length){ el.innerHTML=`<div class="empty"><i class="ti ti-building-store"></i>${TR('Aucune demande.')}</div>`; return; }
  // Regroupement par distributeur (hors essais internes)
  const groups = {};
  for(const d of rows){
    const key = (d.client_nom_actuel||d.distributeur_nom||'—').trim() || '—';
    if(!groups[key]) groups[key] = { nom:key, client_id:d.client_id||null, email:d.client_email_actuel||d.email||'', items:[] };
    else if(!groups[key].email && (d.client_email_actuel||d.email)) groups[key].email = d.client_email_actuel||d.email;
    groups[key].items.push(d);
  }
  window._DI_GROUPS = groups;
  // Tri alphabétique robuste (insensible aux accents et à la casse)
  let list = Object.values(groups).sort((a,b)=>{ const ka=_diKey(a.nom), kb=_diKey(b.nom); return ka<kb?-1:ka>kb?1:0; });
  // Recherche : distributeur OU contact (nom / mail / téléphone / ville / CP / annotation)
  const q = _diKey(DI_DISTRIB_Q);
  if(q){
    list = list.map(g=>{
      const nameHit = _diKey(g.nom).includes(q);
      if(nameHit) return Object.assign({}, g, {_open:true, _items:g.items});
      const its = g.items.filter(d=> _diKey(d.nom).includes(q) || _diKey(d.email).includes(q) || _diKey(d.telephone).includes(q) || _diKey(d.ville).includes(q) || _diKey(d.cp).includes(q) || _diKey(d.adresse).includes(q) || _diKey(d.annotation).includes(q));
      return its.length ? Object.assign({}, g, {_open:true, _items:its}) : null;
    }).filter(Boolean);
  }
  // Filtre par catégorie de statut (n'affiche que les demandes des statuts sélectionnés)
  if(DI_STATUT_FILTRE.size){
    list = list.map(g=>{
      const base = g._items || g.items;
      const its = base.filter(d=>DI_STATUT_FILTRE.has(d.statut));
      return its.length ? Object.assign({}, g, {_items:its, _open:true}) : null;
    }).filter(Boolean);
  }
  // Filtre "Relances à faire"
  if(DI_RELANCE_ONLY){
    list = list.map(g=>{
      const base = g._items || g.items;
      const its = base.filter(diRelanceDue);
      return its.length ? Object.assign({}, g, {_items:its, _open:true}) : null;
    }).filter(Boolean);
  }
  const ntActif = DI_STATUT_FILTRE.size===DI_NON_TRAITEES_FILTRE.length && DI_NON_TRAITEES_FILTRE.every(x=>DI_STATUT_FILTRE.has(x));
  const filtres = `<div style="display:inline-flex;gap:3px;align-items:center;flex-wrap:wrap">
      <button class="btn sm${ntActif?' primary':''}" title="${TR('Non traitées (Transmise, Relancé mail, Appel émis)')}" onclick="diFiltreNonTraitees()"><i class="ti ti-inbox"></i> ${TR('Non traitées')}</button>
      <button class="btn sm${DI_RELANCE_ONLY?' primary':''}" title="${TR('Relances à faire (mail à 7j, tél. à 7j après le mail)')}" onclick="diFiltreRelances()"><i class="ti ti-bell-ringing"></i> ${TR('Relances à faire')}</button>
      <span style="width:1px;height:22px;background:var(--border);margin:0 4px"></span>
      ${Object.keys(DI_STATUTS).map(k=>{const u=DI_STATUTS[k];const on=DI_STATUT_FILTRE.has(k);return `<span onclick="diFiltreStatut('${k}')" title="${u.l}" style="cursor:pointer;width:26px;height:26px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;${on?('background:'+u.c):''}"><i class="ti ${u.ic}" style="font-size:18px;color:${on?'#fff':'var(--text3)'};opacity:${on?1:.4}"></i></span>`;}).join('')}
      ${(DI_STATUT_FILTRE.size||DI_RELANCE_ONLY)?`<button class="btn sm" title="${TR('Réinitialiser le filtre')}" onclick="DI_STATUT_FILTRE=new Set();DI_RELANCE_ONLY=false;chargerDemandesParDistrib()"><i class="ti ti-x"></i></button>`:''}
    </div>`;
  const barre = `<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
    <input class="form-input" id="di-distrib-q" autofocus placeholder="${TR('Rechercher : distributeur, contact, mail, téléphone…')}" value="${esc(DI_DISTRIB_Q)}" oninput="DI_DISTRIB_Q=this.value;clearTimeout(window._diDT);window._diDT=setTimeout(chargerDemandesParDistrib,250)" style="max-width:300px">
    ${filtres}
    <span style="flex:1"></span>
    <span style="font-size:13px;color:var(--text3)">${list.length} ${TR('distributeur(s)')}</span>
    <button class="btn sm" onclick="toggleTousDistrib(true)"><i class="ti ti-chevrons-down"></i> ${TR('Tout déplier')}</button>
    <button class="btn sm" onclick="toggleTousDistrib(false)"><i class="ti ti-chevrons-up"></i> ${TR('Tout replier')}</button>
  </div>`;
  diEnsureBlinkCSS();
  window._DI_GID2NOM = {};
  const blocs = list.map((g,i)=>{
    const gid = 'dg'+i;
    const srcItems = g._items || g.items;
    const nt = g.items.filter(x=>DI_NON_TRAITEES.includes(x.statut)).length;
    const absN = g.items.filter(x=>x.statut==='absence_retour').length;
    const alerte = absN>3;   // distributeur peu réactif : >3 "absence de retour"
    const items = srcItems.slice().sort((a,b)=>(''+(b.date_transmission||'')).localeCompare(''+(a.date_transmission||'')));
    const ntBadge = nt ? `<span title="${nt} ${TR('en attente')}" style="width:8px;height:8px;border-radius:99px;background:#d97706;display:inline-block;flex:none"></span>` : '';
    const open = DI_OPEN.has(g.nom) || !!g._open;
    window._DI_GID2NOM[gid] = g.nom;
    const lignes = items.map(d=>{
      return `<tr style="border-top:0.5px solid var(--border)">
      <td style="padding:7px 8px;border-left:3px solid ${diCouleur(d.statut)}"><div style="display:flex;align-items:center;gap:12px">${diStatutIcons(d)}${diActionsCluster(d)}</div></td>
      <td style="padding:7px 10px;white-space:nowrap">${_dfd(d.date_transmission)}</td>
      <td style="padding:7px 10px;word-break:break-word">${esc(d.nom||'')}${d.contact_facebook?diBadgeFb():''}${diLienMini(d)}</td>
      <td style="padding:7px 10px;white-space:nowrap">${d.telephone?`<a href="tel:${esc(telHref(d.telephone))}" style="color:inherit;text-decoration:none">${esc(fmtTel(d.telephone))}</a>`:'—'}</td>
      <td style="padding:7px 10px;word-break:break-word">${d.email?mailLiens(d.email,'color:var(--accent);text-decoration:none;font-size:13px'):'—'}</td>
      <td style="padding:7px 10px;word-break:break-word"${d.adresse?` title="${esc(d.adresse)}"`:''}>${esc(d.ville||'')}${d.cp?`<span style="color:var(--text3)"> ${esc(d.cp)}</span>`:''}${(!d.ville&&!d.cp)?'—':''}</td>
      <td style="padding:7px 10px;font-size:13px;word-break:break-word">${esc(d.demande_client||'')}</td>
      <td style="padding:7px 10px;font-size:13px;color:var(--text2);word-break:break-word">${esc(d.annotation||'')}</td>
      <td style="padding:7px 8px;text-align:center">${diHistCell(d)}</td>
      </tr>`;
    }).join('');
    return `<div style="border-top:0.5px solid var(--border)">
      <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;user-select:none">
        <i id="ic-${gid}" class="ti ${open?'ti-eye-off':'ti-eye'}" title="${alerte?(absN+' '+TR('demandes sans retour du distributeur !')):TR('Voir les demandes')}" onclick="toggleDistribGroup('${gid}')" style="color:${alerte?'#dc2626':'var(--accent)'};width:18px;cursor:pointer;font-size:18px"></i>
        <span style="font-weight:600;cursor:pointer;${alerte?'color:#dc2626':''}" onclick="toggleDistribGroup('${gid}')">${esc(g.nom)}${alerte?` <i class="ti ti-alert-triangle" title="${absN} ${TR('demandes sans retour')}" style="font-size:14px"></i>`:''}</span>
        ${ntBadge}
        <span style="background:var(--bg2,#eef1f4);border:1px solid var(--border);border-radius:50%;width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;flex:none" title="${TR('Nombre de demandes')}">${g.items.length}</span>
        <span style="flex:1"></span>
        <button class="btn sm primary" title="${TR('Nouvelle demande pour ce distributeur')}" onclick="event.stopPropagation();diNouvelleDemandeGroupe('${gid}')"><i class="ti ti-plus"></i></button>
        ${g.client_id?`<button class="btn sm" title="${TR('Coordonnées du distributeur')}" onclick="event.stopPropagation();diPopupDistrib(${g.client_id})"><i class="ti ti-user"></i></button>`:''}
        <button class="btn sm" title="${TR('Renommer / réaffecter ce distributeur')}" onclick="reaffecterGroupe('${g.nom.replace(/'/g,'&#39;')}')"><i class="ti ti-arrow-move-right"></i></button>
      </div>
      <div id="bd-${gid}" style="display:${open?'block':'none'};overflow:hidden">
        <div class="table-wrap"><table class="table di-table" style="width:100%;table-layout:fixed">
          <colgroup>
            <col style="width:358px"><col style="width:96px"><col style="width:160px"><col style="width:128px">
            <col style="width:220px"><col style="width:128px"><col style="width:300px"><col style="width:280px"><col style="width:44px">
          </colgroup>
          <thead><tr>
          <th style="text-align:left;padding:6px 8px;font-size:12px">${TR('Statut')}</th>
          <th style="text-align:left;padding:6px 10px;font-size:12px">${TR('Date')}</th>
          <th style="text-align:left;padding:6px 10px;font-size:12px">${TR('Contact')}</th>
          <th style="text-align:left;padding:6px 10px;font-size:12px">${TR('Téléphone')}</th>
          <th style="text-align:left;padding:6px 10px;font-size:12px">${TR('Mail')}</th>
          <th style="text-align:left;padding:6px 10px;font-size:12px">${TR('Ville / CP')}</th>
          <th style="text-align:left;padding:6px 10px;font-size:12px">${TR('Demande client')}</th>
          <th style="text-align:left;padding:6px 10px;font-size:12px">${TR('Annotation de suivi')}</th>
          <th style="text-align:center;padding:6px 6px;font-size:12px" title="${TR('Historique')}"><i class="ti ti-history"></i></th>
        </tr></thead><tbody>${lignes}</tbody></table></div>
      </div>
    </div>`;
  }).join('');
  el.innerHTML = barre + `<div class="card" style="padding:0">${blocs || `<div class="empty" style="padding:20px">${TR('Aucun distributeur.')}</div>`}</div>`;
  // Garder le focus + curseur dans la barre de recherche après re-render
  const qi=document.getElementById('di-distrib-q'); if(qi && DI_DISTRIB_Q){ qi.focus(); const v=qi.value; qi.value=''; qi.value=v; }
}
window.chargerDemandesParDistrib = chargerDemandesParDistrib;
function toggleDistribGroup(gid){
  const bd=document.getElementById('bd-'+gid), ic=document.getElementById('ic-'+gid); if(!bd) return;
  const open = bd.style.display==='none';
  if(open){
    // Un seul distributeur ouvert à la fois : on ferme tous les autres
    document.querySelectorAll('[id^="bd-dg"]').forEach(x=>{ if(x!==bd) x.style.display='none'; });
    document.querySelectorAll('[id^="ic-dg"]').forEach(x=>{ if(x!==ic){ x.classList.add('ti-eye'); x.classList.remove('ti-eye-off'); } });
    DI_OPEN.clear();
  }
  bd.style.display = open?'block':'none';
  if(ic){ ic.classList.toggle('ti-eye',!open); ic.classList.toggle('ti-eye-off',open); }
  const nom=(window._DI_GID2NOM||{})[gid];
  if(nom){ if(open) DI_OPEN.add(nom); else DI_OPEN.delete(nom); }
}
window.toggleDistribGroup = toggleDistribGroup;
function toggleTousDistrib(open){
  document.querySelectorAll('[id^="bd-dg"]').forEach(bd=>{ bd.style.display = open?'block':'none'; });
  document.querySelectorAll('[id^="ic-dg"]').forEach(ic=>{ ic.classList.toggle('ti-eye',!open); ic.classList.toggle('ti-eye-off',open); });
  const map=window._DI_GID2NOM||{};
  if(open){ Object.values(map).forEach(n=>DI_OPEN.add(n)); } else { DI_OPEN.clear(); }
}
window.toggleTousDistrib = toggleTousDistrib;
async function relancerContact(id, email){
  const dest = prompt(TR('Envoyer la demande de retour (au distributeur) à :'), email||'');
  if(!dest) return;
  try{ const r = await API.relanceContactInfo(id, dest);
    toast(TR('Relance envoyée à ')+r.to,'ti-mail','var(--success)');
    if(DEMANDES_VUE==='distrib') chargerDemandesParDistrib(); else if(STATE.view==='demandes') chargerDemandesGlobal(); else if(STATE.view==='client') chargerDemandesFiche(STATE.clientId);
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.relancerContact = relancerContact;
async function reaffecterGroupe(nom){
  // Fenêtre de rattachement / renommage avec autocomplétion des fiches Clients
  const g = (window._DI_GROUPS||{})[nom]; if(!g){ return; }
  await ensureClientsCache();
  if(!window._DISTRIB_NOMS){ try{ window._DISTRIB_NOMS = await API.distributeursReferences(); }catch(e){ window._DISTRIB_NOMS=[]; } }
  const clientNoms=(window._clientsCache||[]).map(c=>c.nom).filter(Boolean);
  const noms=[...new Set([...clientNoms, ...(window._DISTRIB_NOMS||[])])].filter(n=>n&&n.trim()&&n.trim()!=='0').sort((a,b)=>_diKey(a)<_diKey(b)?-1:_diKey(a)>_diKey(b)?1:0);
  window._DI_NOMS_LISTE = noms;
  showModal(`<div class="modal-header"><i class="ti ti-arrow-move-right" style="color:var(--accent)"></i><h2>${TR('Rattacher / renommer le distributeur')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <input type="hidden" id="di-client-id" value="${g.client_id||''}">
      <div style="font-size:14px;color:var(--text2);margin-bottom:12px"><strong>${g.items.length}</strong> ${TR('demande(s) actuellement sous')} « <strong>${esc(nom)}</strong> ».</div>
      <div class="form-group"><label class="form-label">${TR('Rattacher à ce distributeur (fiche Clients) ou nouveau nom')}</label>
        <div style="position:relative">
          <input class="form-input" id="di-distrib" autocomplete="off" value="${esc(nom)}" placeholder="${TR('Nom du distributeur')}" oninput="diDistribInput(this.value)" onfocus="diDistribInput(this.value)" onblur="setTimeout(diDistribHideDrop,200)">
          <div id="di-distrib-drop" style="display:none;position:absolute;z-index:60;left:0;right:0;top:calc(100% + 2px);max-height:240px;overflow:auto;background:rgba(255,255,255,0.98);border:0.5px solid var(--border);border-radius:10px;box-shadow:0 8px 24px rgba(30,60,110,.18)"></div>
        </div>
        <div id="di-distrib-lien" style="font-size:13px;margin-top:4px"></div></div>
      <div style="font-size:12px;color:var(--text3)">${TR('Choisissez une fiche existante dans la liste pour un rattachement correct, ou tapez un nouveau nom.')}</div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${t('btn_annuler')||'Annuler'}</button><button class="btn primary" onclick="confirmerReaffectation('${nom.replace(/'/g,'&#39;')}')"><i class="ti ti-check"></i> ${t('btn_enregistrer')||'Enregistrer'}</button></div>`);
  setTimeout(()=>{ const di=$('di-distrib'); if(di) diDistribChange(di.value); },0);
}
window.reaffecterGroupe = reaffecterGroupe;
async function confirmerReaffectation(nom){
  const g = (window._DI_GROUPS||{})[nom]; if(!g){ return; }
  const nn = (gv('di-distrib')||'').trim(); if(!nn){ toast(TR('Nom vide'),'ti-alert-circle','var(--warning)'); return; }
  const clientId = gv('di-client-id') || null;
  try{
    const r = await API.reaffecterDemandes({ ids: g.items.map(x=>x.id), nouveau_nom: nn, client_id: clientId });
    closeModal();
    toast(`${r.deplaces} ${TR('demande(s) déplacée(s) vers')} « ${nn} »${r.lie_client?(' — '+TR('lié à la fiche')):''}`,'ti-check','var(--success)');
    window._DISTRIB_NOMS = null;
    chargerDemandesParDistrib();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.confirmerReaffectation = confirmerReaffectation;
// Bouton « + » sur chaque distributeur : nouvelle demande déjà rattachée à ce distributeur
async function diNouvelleDemandeGroupe(gid){
  const nom=(window._DI_GID2NOM||{})[gid]; const g=(window._DI_GROUPS||{})[nom]; if(!g) return;
  const finir=()=>{ const el=document.getElementById('di-distrib'); if(el && !el.value){ el.value=g.nom; diDistribChange(g.nom); }
    const n=document.getElementById('di-nom'); if(n) n.focus(); };
  // Avec accès à la carte : la demande s'ouvre à côté de la carte, centrée sur ce distributeur
  if(typeof hasAccess!=='function' || hasAccess('carte')){ diDockOuvrir(g.client_id||null, g.nom, 'demandes', finir); return; }
  await modalDemande(g.client_id||null, g.nom); finir();
}
window.diNouvelleDemandeGroupe = diNouvelleDemandeGroupe;
// Popup « coordonnées du distributeur » (au lieu d'ouvrir la fiche complète)
async function diPopupDistrib(clientId){
  if(!clientId) return;
  let c=null;
  try{ c=await API.client(clientId); }catch(e){ c=(window._clientsCache||[]).find(x=>x.id===clientId)||null; }
  if(!c){ toast(TR('Fiche distributeur introuvable'),'ti-alert-circle','var(--danger)'); return; }
  const liste=v=>String(v||'').split(/[,;\s]+/).map(x=>x.trim()).filter(Boolean);
  const tels=[c.tel,c.portable].filter(Boolean).map(t=>fmtTel(t)).filter((t,i,a)=>a.indexOf(t)===i);
  const mails=liste(c.email);
  const adr=[c.adresse,c.adresse2].filter(Boolean);
  const cpv=[c.cp,c.ville].filter(Boolean).join(' ');
  const pays=c.pays&&!/^(fr|france)$/i.test(c.pays)?c.pays:'';
  const texteAdr=[...adr,cpv,pays].filter(Boolean).join('\n');
  const gmaps='https://www.google.com/maps/search/?api=1&query='+encodeURIComponent([c.nom,adr.join(' '),cpv,pays].filter(Boolean).join(', '));
  const ligne=(ic,lab,val)=>val?`<div style="display:flex;gap:10px;padding:8px 0;border-bottom:0.5px solid var(--border)"><i class="ti ${ic}" style="color:var(--accent);font-size:18px;width:20px;flex:none;margin-top:1px"></i><div style="flex:1;min-width:0"><div style="font-size:11.5px;color:var(--text3);text-transform:uppercase;letter-spacing:.04em">${lab}</div><div style="font-size:14.5px;word-break:break-word">${val}</div></div></div>`:'';
  const copier=(txt,lib)=>`<button class="btn sm" style="margin-left:6px" title="${TR('Copier')}" onclick="navigator.clipboard.writeText(this.dataset.t).then(()=>toast('${lib} ${TR('copié(e)')}','ti-copy'))" data-t="${esc(txt)}"><i class="ti ti-copy"></i></button>`;
  const badges=(c.privileges?badgeOptionCarte('privileges',16)+' Privilèges ':'')+(c.avantages?badgeOptionCarte('avantages',16)+' Avantage':'');
  window._DI_POPUP_C={id:c.id,nom:c.nom};
  showModal(`<div class="modal-header"><i class="ti ti-building-store" style="color:var(--accent)"></i><h2>${esc(c.nom||'')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      ${badges?`<div style="display:flex;align-items:center;gap:6px;font-size:13px;margin-bottom:6px">${badges}</div>`:''}
      ${ligne('ti-user',TR('Contact'),esc(c.contact||''))}
      ${ligne('ti-map-pin',TR('Adresse'),texteAdr?esc(texteAdr).replace(/\n/g,'<br>')+copier(texteAdr,TR('Adresse'))+` <a class="btn sm" href="${gmaps}" target="_blank" rel="noopener" title="Google Maps"><i class="ti ti-map-2"></i></a>`:'')}
      ${ligne('ti-phone',TR('Téléphone'),tels.map(t=>`<a href="tel:${esc(telHref(t))}" style="color:inherit;text-decoration:none;font-weight:600">${esc(t)}</a>`+copier(t,TR('Téléphone'))).join('<br>'))}
      ${ligne('ti-mail',TR('E-mail'),mails.map(m=>`<a href="mailto:${esc(m)}" style="color:var(--accent);text-decoration:none">${esc(m)}</a>`+copier(m,TR('E-mail'))).join('<br>'))}
      ${ligne('ti-id',TR('SIRET'),esc(c.siret||''))}
      ${ligne('ti-notes',TR('Annotation'),c.annotation?esc(c.annotation).replace(/\n/g,'<br>'):'')}
      ${(!texteAdr&&!tels.length&&!mails.length)?`<div style="color:var(--warning);font-size:13px;margin-top:8px"><i class="ti ti-alert-triangle"></i> ${TR('Aucune coordonnée renseignée sur la fiche.')}</div>`:''}
    </div>
    <div class="modal-footer"><button class="btn" style="margin-right:auto" onclick="closeModal();ouvrirFicheDistrib(${c.id})"><i class="ti ti-external-link"></i> ${TR('Fiche complète')}</button>
      <button class="btn" onclick="closeModal()">${TR('Fermer')}</button>
      <button class="btn primary" onclick="closeModal();(typeof hasAccess!=='function'||hasAccess('carte'))?diDockOuvrir(window._DI_POPUP_C.id, window._DI_POPUP_C.nom, 'demandes'):modalDemande(window._DI_POPUP_C.id, window._DI_POPUP_C.nom)"><i class="ti ti-plus"></i> ${TR('Nouvelle demande')}</button></div>`);
}
window.diPopupDistrib = diPopupDistrib;
function voirDemandesDistrib(nom){ DEMANDES_FILTRE={statut:'',non_traitees:false,q:nom}; DEMANDES_VUE='liste'; render(); }
window.voirDemandesDistrib = voirDemandesDistrib;

// ── Ajout / modification ──
// Pastille « Contact Facebook » (distributeurs prévenus sans les coordonnées du contact)
function diBadgeFb(){ return `<div style="margin-top:3px"><span title="${TR('Contact Facebook : les distributeurs ont été prévenus sans ses coordonnées (RGPD)')}" style="display:inline-flex;align-items:center;gap:3px;background:#E7F0FD;color:#1B4F9C;border:1px solid #B9D0F5;border-radius:99px;padding:1px 7px;font-size:11px;font-weight:700"><i class="ti ti-brand-facebook"></i> ${TR('Contact Facebook')}</span></div>`; }
window.diBadgeFb = diBadgeFb;
async function modalDemande(clientId, distribNom, id){
  await ensureClientsCache();
  let d = { statut:'transmise', date_transmission:new Date().toISOString().slice(0,10) };
  if(id){ try{ const all = (window._DI_ROWS||[]); d = all.find(x=>x.id===id) || await API.demandesInfo({}).then(r=>r.find(x=>x.id===id)); }catch(e){} }
  else if(clientId){ d.client_id=clientId; d.distributeur_nom=distribNom||((window._clientsCache||[]).find(c=>c.id===clientId)||{}).nom||''; }
  // Liste de référence : fiches clients (distributeurs) + distributeurs déjà présents dans les demandes
  if(!window._DISTRIB_NOMS){ try{ window._DISTRIB_NOMS = await API.distributeursReferences(); }catch(e){ window._DISTRIB_NOMS=[]; } }
  const clientNoms = (window._clientsCache||[]).filter(c=>c.type!=='Particulier').map(c=>c.nom).filter(Boolean);
  const noms=[...new Set([...clientNoms, ...(window._DISTRIB_NOMS||[])])]
    .filter(n=>n && n.trim() && n.trim()!=='0')
    .sort((a,b)=>_diKey(a)<_diKey(b)?-1:_diKey(a)>_diKey(b)?1:0);
  window._DI_NOMS_LISTE = noms;
  showModal(`<div class="modal-header"><i class="ti ti-address-book" style="color:var(--accent)"></i><h2>${id?TR('Modifier la demande'):TR("Nouvelle demande d'information")}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <input type="hidden" id="di-id" value="${id||''}">
      <input type="hidden" id="di-client-id" value="${d.client_id||''}">
      <label style="display:flex;align-items:flex-start;gap:9px;background:#EEF4FD;border:1px dashed #6E9BE0;border-radius:10px;padding:9px 12px;margin-bottom:12px;cursor:pointer">
        <input type="checkbox" id="di-facebook" ${d.contact_facebook?'checked':''} style="margin-top:3px">
        <span><b><i class="ti ti-brand-facebook" style="color:#1877F2"></i> ${TR('Contact Facebook')}</b><br><span style="font-size:12.5px;color:var(--text2)">${TR('Le ou les distributeurs reçoivent seulement une information : leurs coordonnées ont été transmises à un contact Facebook, qui va les solliciter. Les coordonnées du contact ne leur sont pas communiquées (RGPD).')}</span></span>
      </label>
      ${d.role_lien==='secondaire'?`<div style="font-size:12.5px;background:#EEF4FB;border:0.5px solid #BFD3EA;border-radius:8px;padding:8px 11px;margin-bottom:12px"><i class="ti ti-link"></i> ${TR('Demande partagée avec')} <b>${esc(d.lien_nom||'')}</b> (${TR('distributeur le plus proche')})${d.lien_autres_noms?' '+TR('et')+' <b>'+esc(d.lien_autres_noms)+'</b>':''}. ${TR('Les coordonnées du patient sont communes à toutes ces demandes ; les e-mails se gèrent depuis la demande principale.')}</div>`:''}
      <div class="form-group"><label class="form-label">${TR('Distributeur')}</label>
        <div style="position:relative">
          <input class="form-input" id="di-distrib" autocomplete="off" value="${esc(d.distributeur_nom||'')}" placeholder="${TR('Nom du distributeur (lié à une fiche existante)')}" oninput="diDistribInput(this.value)" onfocus="diDistribInput(this.value)" onblur="setTimeout(diDistribHideDrop,200)">
          <div id="di-distrib-drop" style="display:none;position:absolute;z-index:60;left:0;right:0;top:calc(100% + 2px);max-height:240px;overflow:auto;background:rgba(255,255,255,0.98);border:0.5px solid var(--border);border-radius:10px;box-shadow:0 8px 24px rgba(30,60,110,.18)"></div>
        </div>
        <div id="di-distrib-lien" style="font-size:13px;margin-top:4px"></div></div>
      <div class="form-group" style="background:#F3F7FC;border:0.5px solid #BFD3EA;border-radius:10px;padding:10px 12px;${d.role_lien==='secondaire'?'display:none':''}">
        <label style="display:flex;align-items:center;gap:8px;font-weight:600;cursor:pointer"><input type="checkbox" id="di-opt3" ${(d.client3_id||d.distributeur3_nom)?'checked':''} onchange="diOptToggle()"> <i class="ti ti-building-store"></i> ${TR('2e distributeur')}</label>
        <div id="di-opt3-bloc" style="display:${(d.client3_id||d.distributeur3_nom)?'block':'none'};margin-top:8px">
          <input type="hidden" id="di-client3-id" value="${d.client3_id||''}">
          <div style="position:relative">
            <input class="form-input" id="di-distrib3" autocomplete="off" value="${esc(d.client3_nom_actuel||d.distributeur3_nom||'')}" placeholder="${TR('Nom du 2e distributeur')}" oninput="diDistrib3Input(this.value)" onfocus="diDistrib3Input(this.value)" onblur="setTimeout(diDistrib3HideDrop,200)">
            <div id="di-distrib3-drop" style="display:none;position:absolute;z-index:60;left:0;right:0;top:calc(100% + 2px);max-height:240px;overflow:auto;background:rgba(255,255,255,0.98);border:0.5px solid var(--border);border-radius:10px;box-shadow:0 8px 24px rgba(30,60,110,.18)"></div>
          </div>
          <div id="di-distrib3-lien" style="font-size:13px;margin-top:4px"></div>
          <div style="font-size:12px;color:var(--text3);margin-top:4px">${TR('Proposé au patient en plus du distributeur le plus proche : une demande reliée, avec les coordonnées du patient, est créée sur sa fiche ; les e-mails en tiennent compte.')}</div>
        </div>
      </div>
      <div class="form-group" style="background:#FFF9EC;border:0.5px solid #FAC775;border-radius:10px;padding:10px 12px;${d.role_lien==='secondaire'?'display:none':''}">
        <label style="display:flex;align-items:center;gap:8px;font-weight:600;cursor:pointer"><input type="checkbox" id="di-opt2" ${d.client2_id?'checked':''} onchange="diOptToggle()"> ${badgeOptionCarte('privileges',15)}${badgeOptionCarte('avantages',15)} ${TR('3e distributeur Privilèges / Avantage')}</label>
        <div id="di-opt2-bloc" style="display:${d.client2_id?'block':'none'};margin-top:8px">
        <input type="hidden" id="di-client2-id" value="${d.client2_id||''}">
        <input type="hidden" id="di-distrib2-nom" value="${esc(d.distributeur2_nom||'')}">
        <select class="form-input" id="di-distrib2" onchange="diDistrib2Change()"><option value="">${TR('— Aucun —')}</option>${d.client2_id?`<option value="${d.client2_id}" selected>${esc(d.client2_nom_actuel||d.distributeur2_nom||'')}</option>`:''}</select>
        <div id="di-distrib2-info" style="font-size:12px;color:var(--text3);margin-top:4px">${TR('Proposé au patient en plus du distributeur le plus proche : une demande reliée, avec les coordonnées du patient, est créée sur sa fiche. Classés par distance une fois la ville / le CP du patient saisis.')}</div>
        </div>
      </div>
      <div class="grid-2">
        <div class="form-group"><label class="form-label">${TR('Nom du contact / patient')}</label><input class="form-input" id="di-nom" value="${esc(d.nom||'')}"></div>
        <div class="form-group"><label class="form-label">${TR('Téléphone')}</label><input class="form-input" id="di-tel" value="${esc(fmtTel(d.telephone||''))}"></div>
        <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Adresse')} <span style="font-weight:400;text-transform:none;color:var(--text3)">(${TR('facultatif')})</span></label><input class="form-input" id="di-adresse" autocomplete="off" value="${esc(d.adresse||'')}" placeholder="${TR('N° et rue, complément…')}"></div>
        <div class="form-group" style="position:relative"><label class="form-label">${TR('Ville')}</label><input class="form-input" id="di-ville" autocomplete="off" value="${esc(d.ville||'')}" oninput="diGeoSaisie('ville')" onblur="diGeoFermer('ville')" onchange="diChargerPremium()"><div id="di-geo-ville" class="di-geo-box" style="display:none"></div></div>
        <div class="form-group" style="position:relative"><label class="form-label">${TR('Code postal')}</label><input class="form-input" id="di-cp" autocomplete="off" inputmode="numeric" value="${esc(d.cp||'')}" oninput="diGeoSaisie('cp')" onblur="diGeoFermer('cp')" onchange="diChargerPremium()"><div id="di-geo-cp" class="di-geo-box" style="display:none"></div></div>
        <div class="form-group"><label class="form-label">${TR('E-mail')}</label><input class="form-input" id="di-email" value="${esc(d.email||'')}"></div>
        <div class="form-group"><label class="form-label">${TR('Statut')}</label><select class="form-input" id="di-statut">${diStatutOptions(d.statut)}</select></div>
        <div class="form-group"><label class="form-label">${TR('Date de transmission')}</label><input class="form-input" id="di-date" type="date" value="${(d.date_transmission||'').slice(0,10)}"></div>
        <div class="form-group"><label class="form-label">${TR('Relance mail (date)')}</label><input class="form-input" id="di-rel-mail" type="date" value="${(d.relance_mail_date||'').slice(0,10)}"></div>
        <div class="form-group"><label class="form-label">${TR('Relance téléphonique (date)')}</label><input class="form-input" id="di-rel-tel" type="date" value="${(d.relance_tel_date||'').slice(0,10)}"></div>
      </div>
      <div class="form-group"><label class="form-label">${TR('Demande client')}</label><textarea class="form-input" id="di-demande" rows="2" placeholder="${TR('Ce que demande / recherche le client')}">${esc(d.demande_client||'')}</textarea></div>
      <div class="form-group"><label class="form-label">${TR('Annotation de suivi')}</label><textarea class="form-input" id="di-annot" rows="2">${esc(d.annotation||'')}</textarea></div>
      <label style="display:inline-flex;align-items:center;gap:7px;font-size:13px;color:var(--text2);cursor:pointer;margin-top:2px" title="${TR('Aucun e-mail ne part au patient ni aux distributeurs : tous les e-mails (et relances) de cette demande sont envoyés à info@eloflex.fr. La demande n’apparaît pas sur les fiches distributeurs ni dans les statistiques.')}">
        <input type="checkbox" id="di-essai" ${d.essai_interne?'checked':''}> <i class="ti ti-flask"></i> ${TR('Essai interne')}</label>
    </div>
    <div class="modal-footer">${id?`<button class="btn" style="margin-right:auto" onclick="closeModal();modalEmailsDemande(${id})" title="${TR('Envoyer les e-mails au contact et/ou au distributeur')}"><i class="ti ti-mail-forward"></i> ${TR('E-mails contact / distributeur')}</button>`:''}<button class="btn" onclick="closeModal()">${t('btn_annuler')||'Annuler'}</button><button class="btn primary" onclick="saveDemande()"><i class="ti ti-check"></i>${t('btn_enregistrer')||'Enregistrer'}</button></div>`);
  setTimeout(()=>{ const di=$('di-distrib'); if(di) diDistribChange(di.value); const d3=$('di-distrib3'); if(d3&&d3.value) diDistrib3Change(d3.value, true); diChargerPremium(); },0);
}
window.modalDemande = modalDemande;
// ── Aide à la saisie Ville / Code postal (demandes d'info) ───────────────────
// • CP (5 chiffres) → communes correspondantes (geo.api.gouv.fr) ; ville remplie
//   automatiquement s'il n'y en a qu'une, sinon liste à choisir ; alerte si la ville
//   saisie ne correspond pas au CP.
// • Ville (3 lettres et +) → suggestions tolérantes aux fautes (Géoplateforme IGN),
//   un clic remplit la ville bien orthographiée + le CP.
let _diGeoT = null, _diGeoReq = 0;
const _diGeoNorm = s => String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\bst\b/g,'saint').replace(/\bste\b/g,'sainte').replace(/[^a-z0-9]+/g,' ').trim();
function _diGeoStyle(){
  if (document.getElementById('di-geo-style')) return;
  const st=document.createElement('style'); st.id='di-geo-style';
  st.textContent='.di-geo-box{position:absolute;left:0;right:0;top:100%;z-index:60;background:#fff;color:var(--text,#1f2937);border:1px solid rgba(100,150,200,.35);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.15);margin-top:2px;max-height:240px;overflow:auto;font-size:13px}'+
    '.di-geo-box .dg-it{padding:7px 10px;cursor:pointer;display:flex;justify-content:space-between;gap:8px}.di-geo-box .dg-it:hover{background:rgba(46,124,246,.10)}'+
    '.di-geo-box .dg-cp{color:var(--text3,#667);font-variant-numeric:tabular-nums}.di-geo-box .dg-msg{padding:7px 10px;color:var(--text3,#667);font-size:12px}.di-geo-box .dg-warn{padding:7px 10px;color:#b45309;font-size:12px;font-weight:600}';
  document.head.appendChild(st);
}
function _diGeoAfficher(champ, html){
  _diGeoStyle();
  const b=document.getElementById('di-geo-'+champ); if(!b) return;
  if(!html){ b.style.display='none'; b.innerHTML=''; return; }
  b.innerHTML=html; b.style.display='block';
}
function diGeoFermer(champ){ setTimeout(()=>_diGeoAfficher(champ,''), 200); }
window.diGeoFermer = diGeoFermer;
function diGeoChoisir(nom, cp){
  const v=document.getElementById('di-ville'), c=document.getElementById('di-cp');
  if(v) v.value=nom; if(c && cp) c.value=cp;
  _diGeoAfficher('ville',''); _diGeoAfficher('cp','');
  diChargerPremium();
}
window.diGeoChoisir = diGeoChoisir;
const _diGeoItem = (nom, cp) => `<div class="dg-it" data-nom="${esc(nom)}" data-cp="${esc(cp||'')}" onmousedown="event.preventDefault();diGeoChoisir(this.dataset.nom,this.dataset.cp)"><span>${esc(nom)}</span><span class="dg-cp">${esc(cp||'')}</span></div>`;
function diGeoSaisie(champ){
  clearTimeout(_diGeoT);
  _diGeoT = setTimeout(()=> champ==='cp' ? _diGeoParCp() : _diGeoParVille(), champ==='cp' ? 150 : 350);
}
window.diGeoSaisie = diGeoSaisie;
async function _diGeoParCp(){
  const cpEl=document.getElementById('di-cp'), vEl=document.getElementById('di-ville'); if(!cpEl) return;
  const cp=cpEl.value.replace(/\s/g,'');
  if(!/^\d{5}$/.test(cp)){ _diGeoAfficher('cp',''); return; }
  const req=++_diGeoReq;
  let L=[]; try{ L=await fetch('https://geo.api.gouv.fr/communes?fields=nom&codePostal='+cp).then(r=>r.json()); }catch(e){ return; }
  if(req!==_diGeoReq) return;
  if(!Array.isArray(L) || !L.length){ _diGeoAfficher('cp', `<div class="dg-warn">${TR('Code postal inconnu')}</div>`); return; }
  L.sort((a,b)=>a.nom.localeCompare(b.nom,'fr'));
  const ville=(vEl&&vEl.value||'').trim();
  if(ville){
    const ok=L.find(x=>_diGeoNorm(x.nom)===_diGeoNorm(ville));
    if(ok){ if(vEl.value!==ok.nom) vEl.value=ok.nom; _diGeoAfficher('cp',''); return; }
    _diGeoAfficher('cp', `<div class="dg-warn">${TR('La ville saisie ne correspond pas à ce code postal')} :</div>`+L.map(x=>_diGeoItem(x.nom,cp)).join(''));
    return;
  }
  if(L.length===1){ vEl.value=L[0].nom; _diGeoAfficher('cp',''); diChargerPremium(); return; }
  _diGeoAfficher('cp', `<div class="dg-msg">${L.length} ${TR('communes pour ce code postal')} :</div>`+L.map(x=>_diGeoItem(x.nom,cp)).join(''));
}
async function _diGeoParVille(){
  const vEl=document.getElementById('di-ville'); if(!vEl) return;
  const q=vEl.value.trim();
  if(q.length<3){ _diGeoAfficher('ville',''); return; }
  const req=++_diGeoReq;
  let F=[]; try{ const j=await fetch('https://data.geopf.fr/geocodage/search?index=address&type=municipality&limit=6&q='+encodeURIComponent(q)).then(r=>r.json()); F=(j&&j.features)||[]; }catch(e){ return; }
  if(req!==_diGeoReq || document.activeElement!==vEl) return;
  const vus=new Set(), L=[];
  for(const f of F){ const p=f.properties||{}; const nom=p.city||p.name; if(!nom) continue; const k=nom+'|'+(p.postcode||''); if(vus.has(k)) continue; vus.add(k); L.push({nom, cp:p.postcode||'', score:p.score||0}); }
  if(!L.length){ _diGeoAfficher('ville', `<div class="dg-warn">${TR('Aucune commune trouvée — vérifiez l\u2019orthographe')}</div>`); return; }
  const exact=L.some(x=>_diGeoNorm(x.nom)===_diGeoNorm(q));
  const entete = exact ? '' : `<div class="dg-msg">${TR('Vouliez-vous dire')} :</div>`;
  _diGeoAfficher('ville', entete+L.map(x=>_diGeoItem(x.nom,x.cp)).join(''));
}
// 2e distributeur Privilèges / Avantage : liste classée par distance du patient
let _diPremiumReq = 0;
async function diChargerPremium(){
  const sel=$('di-distrib2'), info=$('di-distrib2-info'); if(!sel) return;
  const req=++_diPremiumReq, actuel=gv('di-client2-id');
  if(info) info.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Recherche des distributeurs Privilèges / Avantage…');
  let r; try{ r=await API.diDistribPremium(gv('di-cp'), gv('di-ville')); }catch(e){ if(info) info.textContent='Erreur : '+e.message; return; }
  if(req!==_diPremiumReq || !document.getElementById('di-distrib2')) return;
  const L=r.distributeurs||[];
  const lib=x=>[x.privileges?TR('Privilèges'):null, x.avantages?TR('Avantage'):null].filter(Boolean).join(' + ');
  const opts=L.map(x=>`<option value="${x.id}" data-nom="${esc(x.nom)}" ${String(x.id)===String(actuel)?'selected':''}>${esc(x.nom)}${x.ville?' — '+esc(x.ville):''}${x.distance_km!=null?' · '+x.distance_km+' km':''} (${lib(x)})</option>`).join('');
  const garde = actuel && !L.some(x=>String(x.id)===String(actuel)) ? `<option value="${esc(actuel)}" data-nom="${esc(gv('di-distrib2-nom'))}" selected>${esc(gv('di-distrib2-nom'))} (${TR('n’est plus Privilèges / Avantage')})</option>` : '';
  sel.innerHTML=`<option value="">${TR('— Aucun —')}</option>`+garde+opts;
  if(info) info.innerHTML = !L.length ? TR('Aucun distributeur n’est coché Privilèges ou Avantage pour l’instant (fiche distributeur ou carte).')
    : r.localise ? TR('Classés du plus proche au plus éloigné du patient.') : TR('Saisissez la ville ou le CP du patient pour les classer par distance.');
}
window.diChargerPremium = diChargerPremium;
function diDistrib2Change(){
  const sel=$('di-distrib2'); if(!sel) return;
  const o=sel.options[sel.selectedIndex];
  const h=$('di-client2-id'), n=$('di-distrib2-nom');
  if(h) h.value=sel.value||''; if(n) n.value=sel.value?(o.getAttribute('data-nom')||''):'';
  if(sel.value && typeof diCarteCentrer==='function') diCarteCentrer(sel.value, o.getAttribute('data-nom'));
}
window.diDistrib2Change = diDistrib2Change;
function diDistribChange(nom){
  const val=(nom||'').trim();
  const m=(window._clientsCache||[]).find(c=>(c.nom||'').toLowerCase()===val.toLowerCase());
  const h=$('di-client-id'); if(h) h.value = m?m.id:'';
  if(m && typeof diCarteCentrer==='function') { clearTimeout(window._diCentreT); window._diCentreT=setTimeout(()=>diCarteCentrer(m.id, m.nom), 250); }
  const lien=$('di-distrib-lien');
  if(lien){
    if(!val){ lien.innerHTML=''; }
    else if(m){ lien.innerHTML=`<span style="color:var(--success)"><i class="ti ti-link"></i> ${TR('Lié à la fiche')} : <strong>${esc(m.nom)}</strong></span>`; }
    else { lien.innerHTML=`<span style="color:var(--text3)"><i class="ti ti-alert-triangle"></i> ${TR('Nouveau distributeur (non lié à une fiche existante)')}</span>`; }
  }
}
window.diDistribChange = diDistribChange;
// Autocomplétion personnalisée (la datalist native ne s'affiche plus au-delà de ~1000 options)
function diDistribInput(val){
  const drop=document.getElementById('di-distrib-drop'); if(!drop) return;
  diDistribChange(val);
  const q=_diKey(val);
  const list=window._DI_NOMS_LISTE||[];
  const matches=(q?list.filter(n=>_diKey(n).includes(q)):list).slice(0,15);
  window._DI_MATCH=matches;
  if(!matches.length){ drop.style.display='none'; return; }
  drop.innerHTML=matches.map((n,i)=>`<div onmousedown="event.preventDefault();diDistribPick(${i})" onmouseover="this.style.background='rgba(46,124,246,.10)'" onmouseout="this.style.background='transparent'" style="padding:8px 11px;cursor:pointer;font-size:14px;color:var(--text);border-bottom:0.5px solid var(--border)">${esc(n)}</div>`).join('');
  drop.style.display='block';
}
window.diDistribInput=diDistribInput;
function diDistribPick(i){
  const n=(window._DI_MATCH||[])[i]; if(n==null) return;
  const inp=$('di-distrib'); if(inp) inp.value=n;
  diDistribChange(n);
  diDistribHideDrop();
}
window.diDistribPick=diDistribPick;
function diDistribHideDrop(){ const d=document.getElementById('di-distrib-drop'); if(d) d.style.display='none'; }
window.diDistribHideDrop=diDistribHideDrop;
// Options « 2e distributeur » / « 3e distributeur Privilèges / Avantage » (cases à cocher)
function diOptToggle(){
  for(const k of ['2','3']){ const c=document.getElementById('di-opt'+k), b=document.getElementById('di-opt'+k+'-bloc'); if(c&&b) b.style.display=c.checked?'block':'none'; }
  const dock = typeof diDockOuvert==='function' && diDockOuvert();
  // Liste Privilèges / Avantage rechargée à l'ouverture de la case : distances à jour avec la ville / le CP du patient
  const c2o=document.getElementById('di-opt2'); if(c2o && c2o.checked && typeof diChargerPremium==='function') diChargerPremium();
  const c3=document.getElementById('di-opt3'); if(c3&&c3.checked){ const i=document.getElementById('di-distrib3');
    if(dock){ if(i) i.placeholder=TR('Saisir le nom, ou cliquer un distributeur sur la carte → « Ajouter à la demande »'); }
    else if(i&&!i.value) setTimeout(()=>i.focus(),0); }
  const c2=document.getElementById('di-opt2'); if(dock && c2 && c2.checked && !gv('di-client2-id')) toast(TR('Choisissez dans la liste, ou cliquez un distributeur Privilèges / Avantage sur la carte → « Ajouter à la demande »'),'ti-map-pin');
}
window.diOptToggle=diOptToggle;
function diDistrib3Change(nom, init){
  const val=(nom||'').trim();
  const m=(window._clientsCache||[]).find(c=>(c.nom||'').toLowerCase()===val.toLowerCase());
  const h=$('di-client3-id'); if(h && !(init && h.value && !m)) h.value = m?m.id:'';
  if(m && !init && typeof diCarteCentrer==='function') { clearTimeout(window._diCentreT); window._diCentreT=setTimeout(()=>diCarteCentrer(m.id, m.nom), 250); }
  const lien=$('di-distrib3-lien');
  if(lien){
    if(!val) lien.innerHTML='';
    else if(m) lien.innerHTML=`<span style="color:var(--success)"><i class="ti ti-link"></i> ${TR('Lié à la fiche')} : <strong>${esc(m.nom)}</strong>${m.email?'':' — <span style="color:var(--warning)">'+TR('pas d’e-mail sur la fiche')+'</span>'}</span>`;
    else lien.innerHTML=`<span style="color:var(--text3)"><i class="ti ti-alert-triangle"></i> ${TR('Distributeur non lié à une fiche : son e-mail sera à saisir à l’envoi')}</span>`;
  }
}
window.diDistrib3Change=diDistrib3Change;
function diDistrib3Input(val){
  const drop=document.getElementById('di-distrib3-drop'); if(!drop) return;
  diDistrib3Change(val);
  const q=_diKey(val);
  const list=window._DI_NOMS_LISTE||[];
  const matches=(q?list.filter(n=>_diKey(n).includes(q)):list).slice(0,15);
  window._DI_MATCH3=matches;
  if(!matches.length){ drop.style.display='none'; return; }
  drop.innerHTML=matches.map((n,i)=>`<div onmousedown="event.preventDefault();diDistrib3Pick(${i})" onmouseover="this.style.background='rgba(46,124,246,.10)'" onmouseout="this.style.background='transparent'" style="padding:8px 11px;cursor:pointer;font-size:14px;color:var(--text);border-bottom:0.5px solid var(--border)">${esc(n)}</div>`).join('');
  drop.style.display='block';
}
window.diDistrib3Input=diDistrib3Input;
function diDistrib3Pick(i){
  const n=(window._DI_MATCH3||[])[i]; if(n==null) return;
  const inp=$('di-distrib3'); if(inp) inp.value=n;
  diDistrib3Change(n); diDistrib3HideDrop();
}
window.diDistrib3Pick=diDistrib3Pick;
function diDistrib3HideDrop(){ const d=document.getElementById('di-distrib3-drop'); if(d) d.style.display='none'; }
window.diDistrib3HideDrop=diDistrib3HideDrop;
async function saveDemande(){
  const id=gv('di-id');
  const data={
    client_id: gv('di-client-id')||null, distributeur_nom: gv('di-distrib')||null,
    nom: gv('di-nom')||null, telephone: gv('di-tel')||null, adresse: gv('di-adresse')||null, ville: gv('di-ville')||null, cp: gv('di-cp')||null,
    email: gv('di-email')||null, statut: gv('di-statut')||'transmise',
    date_transmission: gv('di-date')||null, annotation: gv('di-annot')||null,
    demande_client: gv('di-demande')||null,
    relance_mail_date: gv('di-rel-mail')||null, relance_tel_date: gv('di-rel-tel')||null,
    client2_id: gv('di-client2-id')||null, distributeur2_nom: gv('di-distrib2-nom')||null,
    client3_id: gv('di-client3-id')||null, distributeur3_nom: gv('di-distrib3')||null,
    essai_interne: !!(document.getElementById('di-essai')||{}).checked,
    contact_facebook: !!(document.getElementById('di-facebook')||{}).checked
  };
  const opt2=document.getElementById('di-opt2'), opt3=document.getElementById('di-opt3');
  if(opt2 && !opt2.checked){ data.client2_id=null; data.distributeur2_nom=null; }
  if(opt3 && !opt3.checked){ data.client3_id=null; data.distributeur3_nom=null; }
  if(opt2 && opt2.checked && !data.client2_id){ toast(TR('Choisissez le distributeur Privilèges / Avantage, ou décochez l’option'),'ti-alert-circle','var(--danger)'); return; }
  if(opt3 && opt3.checked && !data.distributeur3_nom){ toast(TR('Saisissez le 2e distributeur, ou décochez l’option'),'ti-alert-circle','var(--danger)'); return; }
  const memeD=(a,b)=>a&&b&&String(a)===String(b);
  const memeN=(a,b)=>a&&b&&_diKey(a)===_diKey(b);
  if(memeD(data.client2_id,data.client_id)){ toast(TR('Le distributeur Privilèges / Avantage doit être différent du distributeur principal'),'ti-alert-circle','var(--danger)'); return; }
  if(memeD(data.client3_id,data.client_id) || memeN(data.distributeur3_nom,data.distributeur_nom)){ toast(TR('Le 2e distributeur doit être différent du distributeur principal'),'ti-alert-circle','var(--danger)'); return; }
  if(memeD(data.client3_id,data.client2_id)){ toast(TR('Le 2e distributeur et le distributeur Privilèges / Avantage doivent être différents'),'ti-alert-circle','var(--danger)'); return; }
  const cidAvant = gv('di-client-id')||STATE.clientId;
  try{ let cree=null; if(id){ await API.updateDemandeInfo(id,data); } else { cree = await API.createDemandeInfo(data); }
    closeModal(); toast(TR('Demande enregistrée'),'ti-check','var(--success)');
    rafraichirDemandes(cidAvant);
    // Nouvelle demande → proposer l'envoi des e-mails automatiques (contact + distributeur)
    if(cree && cree.id) setTimeout(()=>modalEmailsDemande(cree.id), 250);
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.saveDemande = saveDemande;
// ── Choix des e-mails automatiques d'une demande d'info (contact / distributeur / autre adresse) ──
async function modalEmailsDemande(id){
  let a; try{ a = await API.diEmailsApercu(id); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  const ligne = (k, titre, sousTitre, email, coche) => `
    <div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;margin-bottom:10px">
      <label style="display:flex;align-items:center;gap:8px;font-weight:600;cursor:pointer"><input type="checkbox" id="dim-${k}" ${coche?'checked':''} onchange="dimMaj()"> ${titre}</label>
      <div style="font-size:12px;color:var(--text3);margin:2px 0 6px 24px">${sousTitre}</div>
      <input class="form-input" id="dim-${k}-email" style="margin-left:24px;width:calc(100% - 24px)" value="${esc(String(email||'').split(/[,;\s]+/).filter(Boolean).join('; '))}" placeholder="adresse@exemple.fr ; autre@exemple.fr" oninput="dimMaj()" onblur="dimNormaliserMails(this)">
    </div>`;
  const env = a.envois||[]; window._DIM_RENVOI = env.length>0;
  showModal(`<div class="modal-header"><i class="ti ti-mail-forward" style="color:var(--accent)"></i><h2>${env.length?TR('Renvoyer les e-mails de la demande'):TR('Envoyer les e-mails de la demande')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      ${a.essai_interne?`<div style="background:#FFF4CC;border:2px dashed #C98A00;border-radius:10px;padding:9px 12px;margin-bottom:10px;font-size:13px;color:#5A3E00"><b><i class="ti ti-flask"></i> ${TR('Essai interne')}</b> — ${TR('aucun e-mail ne part aux adresses ci-dessous : tous sont envoyés à')} <b>${esc(a.email_essai||'info@eloflex.fr')}</b>, ${TR('avec la mention « essai interne » et le destinataire prévu')}.</div>`:''}
      ${env.length?`<div style="font-size:12.5px;background:var(--bg);border-radius:8px;padding:8px 12px;margin-bottom:10px;line-height:1.6">
        <b><i class="ti ti-history"></i> ${TR('Déjà envoyés')} :</b><br>${env.slice(-5).reverse().map(x=>_dfd(x.date)+(x.par?' · '+esc(x.par):'')+(x.detail?' — '+esc(x.detail):'')).join('<br>')}
        <div style="color:var(--text3);margin-top:4px">${TR('Vous pouvez renvoyer les e-mails (problème de réception, e-mail supprimé…) en corrigeant l’adresse si besoin.')}</div></div>`:''}
      <label style="display:flex;align-items:flex-start;gap:9px;background:${a.contact_facebook?'#E7F0FD':'transparent'};border:1px dashed #6E9BE0;border-radius:10px;padding:8px 12px;margin-bottom:10px;cursor:pointer;font-size:13px">
        <input type="checkbox" id="dim-fb" ${a.contact_facebook?'checked':''} onchange="dimBasculerFb(${a.id||id},this.checked)" style="margin-top:2px">
        <span><b><i class="ti ti-brand-facebook" style="color:#1877F2"></i> ${TR('Contact Facebook')}</b> — ${TR('les distributeurs sont seulement informés qu’un contact Facebook va les solliciter, sans ses coordonnées (RGPD).')}</span>
      </label>
      ${ligne('contact', '👤 '+TR('Au contact')+(a.contact_nom?' — '+esc(a.contact_nom):''), ((a.distrib2||a.distrib3)?TR('Ses contacts')+' : '+[TR('le distributeur le plus proche'), a.distrib3?TR('le 2e distributeur')+' ('+esc(a.distrib3.nom)+')':null, a.distrib2?TR('le distributeur')+' '+esc(a.distrib2.label):null].filter(Boolean).join(', ')+' — ':'')+TR('Coordonnées du distributeur le plus proche (téléphone, adresse, plan)')+(a.position?'':' — <span style="color:var(--warning)">'+TR('position inconnue : pas de plan, lien Google Maps seul')+'</span>'), a.contact_email, true)}
      ${ligne('distrib', '🏪 '+TR('Au distributeur')+(a.distrib_nom?' — '+esc(a.distrib_nom):''), a.distrib_lie?TR('Coordonnées complètes du contact et sa demande'):'<span style="color:var(--warning)">'+TR('Distributeur non relié à une fiche : saisissez son adresse e-mail')+'</span>', a.distrib_email, true)}
      ${a.distrib3?ligne('distrib3', '🏪 '+TR('Au 2e distributeur')+' — '+esc(a.distrib3.nom), a.distrib3.lie?TR('Coordonnées du contact, en précisant qu’il a aussi reçu un autre distributeur proche de chez lui'):'<span style="color:var(--warning)">'+TR('Distributeur non relié à une fiche : saisissez son adresse e-mail')+'</span>', a.distrib3.email, true):''}
      ${a.distrib2?ligne('distrib2', '★ '+TR('Au distributeur')+' '+esc(a.distrib2.label)+' — '+esc(a.distrib2.nom), TR('Coordonnées du contact, en précisant qu’il a aussi reçu un distributeur proche de chez lui'), a.distrib2.email, true):''}
      <div style="border:1px dashed var(--border);border-radius:10px;padding:10px 12px">
        <label style="display:flex;align-items:center;gap:8px;font-weight:600;cursor:pointer"><input type="checkbox" id="dim-autre" onchange="dimMaj()"> ✉️ ${TR('Une autre adresse')}</label>
        <div style="display:flex;gap:8px;margin:6px 0 0 24px">
          <input class="form-input" id="dim-autre-email" style="flex:1" placeholder="adresse@exemple.fr" oninput="document.getElementById('dim-autre').checked=!!this.value.trim();dimMaj()">
          <select class="form-input" id="dim-autre-type" style="width:auto"><option value="contact">${TR('Message « contact »')}</option><option value="distributeur">${TR('Message « distributeur »')}</option></select>
        </div>
      </div>
      <div style="font-size:12px;color:var(--text3);margin-top:10px"><i class="ti ti-copy"></i> ${TR('Copie à')} info@eloflex.fr · ${TR('signature du service commercial')}</div>
      <div id="dim-msg" style="font-size:13px;margin-top:8px;min-height:18px"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Ne rien envoyer')}</button>
      <button class="btn primary" id="dim-go" onclick="dimApercu(${a.id||id})"><i class="ti ti-eye"></i> <span id="dim-go-lbl">${TR('Aperçu avant envoi')}</span></button></div>`);
  window._DIM_ESSAI = !!a.essai_interne;
  // Contact Facebook : sous-titres des distributeurs adaptés (aucune coordonnée transmise)
  if(a.contact_facebook) ['distrib','distrib2','distrib3'].forEach(k=>{ const c=document.getElementById('dim-'+k); const box=c&&c.closest('div[style*="border:1px solid"]');
    if(box && box.children[1]) box.children[1].innerHTML='<i class="ti ti-brand-facebook" style="color:#1877F2"></i> '+TR('Information seulement : ses coordonnées ont été transmises à un contact Facebook — aucune coordonnée du contact (RGPD)'); });
  dimMaj();
}
window.modalEmailsDemande = modalEmailsDemande;
async function dimBasculerFb(id, val){
  try{ await API.post('/demandes-info/'+id+'/facebook', { valeur: !!val }); modalEmailsDemande(id);
    if(typeof rafraichirDemandes==='function') try{ rafraichirDemandes(); }catch(_){} }
  catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.dimBasculerFb = dimBasculerFb;
// Nettoie la saisie (plusieurs adresses séparées par « ; », virgule ou espace) sans toucher aux adresses elles-mêmes
function dimNormaliserMails(el){ if(!el) return; el.value=String(el.value||'').split(/[,;\s]+/).map(x=>x.trim()).filter(Boolean).join('; '); dimMaj(); }
window.dimNormaliserMails = dimNormaliserMails;
function _dimEnvois(){
  // Une ou plusieurs adresses par destinataire, séparées par « ; » (la virgule et l'espace sont aussi acceptés)
  const out=[]; const un=v=>/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(v);
  const liste=v=>String(v||'').split(/[,;\s]+/).map(x=>x.trim()).filter(Boolean);
  const ok=v=>{ const l=liste(v); return l.length>0 && l.every(un); };
  const add=(k,type)=>{ const c=document.getElementById('dim-'+k); const v=liste(gv('dim-'+k+'-email')).join('; '); if(c&&c.checked) out.push({type, email:v, valide:ok(v)}); };
  add('contact','contact'); add('distrib','distributeur'); add('distrib2','distributeur2'); add('distrib3','distributeur3'); add('autre', gv('dim-autre-type')||'contact');
  return out;
}
function dimMaj(){
  const e=_dimEnvois(); const l=document.getElementById('dim-go-lbl'); if(!l) return;
  const verbe = TR('Aperçu avant envoi');
  l.textContent = e.length ? verbe+' ('+e.length+' e-mail'+(e.length>1?'s':'')+')' : verbe;
  const b=document.getElementById('dim-go'); if(b) b.disabled=!e.length;
}
window.dimMaj = dimMaj;
async function dimEnvoyer(id){
  const e=_dimEnvois(), msg=document.getElementById('dim-msg');
  const bad=e.filter(x=>!x.valide);
  if(bad.length){ msg.innerHTML='<span style="color:var(--danger)">'+TR('Adresse e-mail invalide :')+' '+esc(bad.map(x=>{ const l=String(x.email||'').split(/[,;\s]+/).filter(Boolean); const f=l.filter(v=>!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(v)); return f.length?f.join(', '):'(vide)'; }).join(', '))+'</span>'; return; }
  const b=document.getElementById('dim-go'); b.disabled=true; msg.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Envoi en cours…');
  try{
    const r=await API.diEmailsEnvoyer(id, e.map(x=>({type:x.type,email:x.email})));
    if(r.erreurs && r.erreurs.length){ b.disabled=false; msg.innerHTML='<span style="color:var(--danger)">'+TR('Échec :')+' '+esc(r.erreurs.map(x=>x.email+' ('+x.error+')').join(' · '))+'</span>'; return; }
    closeModal(); toast(TR('E-mails envoyés :')+' '+r.envoyes.map(x=>x.email).join(', '),'ti-mail-check','var(--success)');
  }catch(err){ b.disabled=false; msg.innerHTML='<span style="color:var(--danger)">Erreur : '+esc(err.message)+'</span>'; }
}
window.dimEnvoyer = dimEnvoyer;
// ── Aperçu modifiable des e-mails avant envoi (ton, informations complémentaires…) ──
async function dimApercu(id){
  const e=_dimEnvois(), msg=document.getElementById('dim-msg');
  const bad=e.filter(x=>!x.valide);
  if(bad.length){ msg.innerHTML='<span style="color:var(--danger)">'+TR('Adresse e-mail invalide :')+' '+esc(bad.map(x=>{ const l=String(x.email||'').split(/[,;\s]+/).filter(Boolean); const f=l.filter(v=>!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(v)); return f.length?f.join(', '):'(vide)'; }).join(', '))+'</span>'; return; }
  if(!e.length) return;
  msg.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Préparation de l’aperçu…');
  let r; try{ r=await API.diEmailsPreview(id, [...new Set(e.map(x=>x.type))]); }catch(err){ msg.innerHTML='<span style="color:var(--danger)">Erreur : '+esc(err.message)+'</span>'; return; }
  window._DIM = { id, envois:e, mails:r.mails||{}, essai:!!r.essai_interne, emailEssai:r.email_essai||'info@eloflex.fr' };
  const LIB = { contact:'👤 '+TR('Au patient'), distributeur:'🏪 '+TR('Au distributeur le plus proche'), distributeur2:'★ '+TR('Au distributeur Privilèges / Avantage'), distributeur3:'🏪 '+TR('Au 2e distributeur') };
  showModal(`<div class="modal-header"><i class="ti ti-eye" style="color:var(--accent)"></i><h2>${TR('Aperçu des e-mails — modifiables avant envoi')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body" style="max-height:72vh;overflow:auto">
      ${window._DIM.essai?`<div style="background:#FFF4CC;border:2px dashed #C98A00;border-radius:10px;padding:8px 12px;margin-bottom:12px;font-size:13px;color:#5A3E00"><b><i class="ti ti-flask"></i> ${TR('Essai interne')}</b> — ${TR('chaque e-mail part à')} <b>${esc(window._DIM.emailEssai)}</b> ${TR('(objet préfixé « [ESSAI INTERNE] », destinataire prévu rappelé en tête)')}.</div>`:''}
      <div style="font-size:12.5px;color:var(--text3);margin-bottom:10px"><i class="ti ti-pencil"></i> ${TR('Cliquez dans le texte pour le modifier (ton plus amical, information complémentaire…). Les modifications ne valent que pour cet envoi.')}</div>
      ${e.map((x,k)=>{ const m=window._DIM.mails[x.type]||{subject:'',html:''};
        return `<div style="border:1px solid var(--border);border-radius:12px;margin-bottom:14px;overflow:hidden">
          <div style="background:var(--bg);padding:8px 12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <b style="font-size:13.5px">${LIB[x.type]||x.type}</b>
            <span style="font-size:12.5px;color:var(--text2)">${TR('À')} : ${window._DIM.essai?`<b>${esc(window._DIM.emailEssai)}</b> <span style="color:var(--text3)">(${TR('au lieu de')} ${esc(x.email)})</span>`:`<b>${esc(x.email)}</b>`}</span>
            <button class="btn sm" style="margin-left:auto" onclick="dimRetablir(${k})" title="${TR('Revenir au texte d’origine')}"><i class="ti ti-arrow-back-up"></i> ${TR('Texte d’origine')}</button>
          </div>
          <div style="padding:10px 12px">
            <label class="form-label">${TR('Objet')}</label>
            <input class="form-input" id="dimp-subj-${k}" value="${esc(m.subject)}" style="margin-bottom:8px">
            <div id="dimp-body-${k}" contenteditable="true" style="border:1px solid var(--border);border-radius:8px;padding:12px;background:#fff;max-height:420px;overflow:auto;outline:none"></div>
          </div></div>`; }).join('')}
      <div id="dimp-msg" style="font-size:13px;min-height:18px"></div>
    </div>
    <div class="modal-footer"><button class="btn" style="margin-right:auto" onclick="modalEmailsDemande(${id})"><i class="ti ti-arrow-left"></i> ${TR('Retour')}</button>
      <button class="btn" onclick="closeModal()">${TR('Ne rien envoyer')}</button>
      <button class="btn primary" id="dimp-go" onclick="dimEnvoyerApercu()"><i class="ti ti-send"></i> ${window._DIM.essai?TR('Envoyer en essai interne'):TR('Envoyer')} (${e.length})</button></div>`);
  const mo=document.querySelector('.modal'); if(mo){ mo.style.maxWidth='880px'; mo.style.width='94vw'; }
  e.forEach((x,k)=>{ const el=document.getElementById('dimp-body-'+k); if(el) el.innerHTML=(window._DIM.mails[x.type]||{}).html||''; });
}
window.dimApercu = dimApercu;
function dimRetablir(k){
  const D=window._DIM; if(!D) return; const x=D.envois[k]; const m=D.mails[x.type]||{};
  const el=document.getElementById('dimp-body-'+k); if(el) el.innerHTML=m.html||'';
  const s=document.getElementById('dimp-subj-'+k); if(s) s.value=m.subject||'';
}
window.dimRetablir = dimRetablir;
async function dimEnvoyerApercu(){
  const D=window._DIM; if(!D) return;
  const msg=document.getElementById('dimp-msg'), b=document.getElementById('dimp-go');
  const envois=D.envois.map((x,k)=>{ const m=D.mails[x.type]||{}; const html=(document.getElementById('dimp-body-'+k)||{}).innerHTML||''; const subject=((document.getElementById('dimp-subj-'+k)||{}).value||'').trim();
    return { type:x.type, email:x.email, subject: subject!==m.subject?subject:undefined, html: html!==m.html?html:undefined }; });
  b.disabled=true; msg.innerHTML='<i class="ti ti-loader-2"></i> '+TR('Envoi en cours…');
  try{
    const r=await API.diEmailsEnvoyer(D.id, envois);
    if(r.erreurs && r.erreurs.length){ b.disabled=false; msg.innerHTML='<span style="color:var(--danger)">'+TR('Échec :')+' '+esc(r.erreurs.map(x=>x.email+' ('+x.error+')').join(' · '))+'</span>'; return; }
    closeModal();
    toast(r.essai_interne ? TR('Essai interne : e-mails envoyés à')+' '+esc((r.envoyes[0]||{}).email||'info@eloflex.fr')+' ('+r.envoyes.length+')' : TR('E-mails envoyés :')+' '+r.envoyes.map(x=>x.email).join(', '),'ti-mail-check','var(--success)');
    rafraichirDemandes();
  }catch(err){ b.disabled=false; msg.innerHTML='<span style="color:var(--danger)">Erreur : '+esc(err.message)+'</span>'; }
}
window.dimEnvoyerApercu = dimEnvoyerApercu;

function rafraichirDemandes(clientId){
  window._DISTRIB_NOMS = null;   // recharger l'autocomplétion (nouveaux distributeurs)
  if(STATE.view==='demandes'){ if(DEMANDES_VUE==='distrib') chargerDemandesParDistrib(); else chargerDemandesGlobal(); }
  else if(STATE.view==='client') chargerDemandesFiche(clientId||STATE.clientId);
}
window.rafraichirDemandes = rafraichirDemandes;

function menuDemandeStatut(id){
  const d = trouverDemande(id) || {};
  const today = new Date().toISOString().slice(0,10);
  showModal(`<div class="modal-header"><i class="ti ti-adjustments" style="color:var(--accent)"></i><h2>${TR('Changer le statut')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-group"><label class="form-label">${TR('Date du changement')}</label>
        <input class="form-input" type="date" id="di-statut-date" value="${today}"></div>
      <div style="font-size:12px;color:var(--text3);margin-bottom:8px">${TR('Statut actuel')} : ${d.statut?diBadge(d.statut):'—'}</div>
      <div style="display:flex;flex-direction:column;gap:7px">
        ${Object.keys(DI_STATUTS).map(k=>`<button class="btn" style="justify-content:flex-start;border-left:4px solid ${DI_STATUTS[k].c}${k===d.statut?';background:var(--bg2,#eef1f4)':''}" onclick="setDemandeStatut(${id},'${k}')">${DI_STATUTS[k].l}${k===d.statut?' ✓':''}</button>`).join('')}
      </div>
    </div>`);
}
window.menuDemandeStatut = menuDemandeStatut;
async function setDemandeStatut(id, statut){
  const date = (document.getElementById('di-statut-date')||{}).value || '';
  try{ await API.setDemandeInfoStatut(id, statut, date?{date_statut:date}:{}); closeModal(); toast(TR('Statut mis à jour'),'ti-check','var(--success)');
    rafraichirDemandes();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.setDemandeStatut = setDemandeStatut;
async function supprDemande(id){
  if(!confirm(TR('Supprimer cette demande ?'))) return;
  try{ await API.deleteDemandeInfo(id); toast(TR('Supprimé'),'ti-trash');
    rafraichirDemandes();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.supprDemande = supprDemande;

async function relancerDemandes(clientId, email){
  const dest = prompt(TR('Envoyer la demande de retour à :'), email||'');
  if(!dest) return;
  try{ const r = await API.relanceDemandesInfo(clientId, dest);
    toast(TR('Relance envoyée à ')+r.to+' ('+r.count+')','ti-mail','var(--success)');
    if(STATE.view==='client') chargerDemandesFiche(clientId); else if(STATE.view==='demandes') chargerDemandesGlobal();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
}
window.relancerDemandes = relancerDemandes;

// Export CSV (ouvrable dans Excel)
async function exporterDemandes(clientId){
  let rows;
  try{ rows = clientId ? await API.demandesInfo({client_id:clientId}) : (window._DI_ROWS || await API.demandesInfo({})); }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); return; }
  if(!rows.length){ toast(TR('Aucune demande à exporter'),'ti-alert-circle','var(--warning)'); return; }
  const esc2 = v => { v=(v==null?'':String(v)); return /[";\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v; };
  const head=['Distributeur','Date','Contact','Téléphone','Email','Ville','CP','Demande client','Relance mail','Relance tél.','Annotation de suivi','Statut'];
  const lines=[head.join(';')].concat(rows.map(d=>[
    d.client_nom_actuel||d.distributeur_nom||'', (d.date_transmission||'').slice(0,10), d.nom||'', d.telephone||'', d.email||'',
    d.ville||'', d.cp||'', d.demande_client||'', (d.relance_mail_date||'').slice(0,10), (d.relance_tel_date||'').slice(0,10),
    d.annotation||'', (DI_STATUTS[d.statut]||{}).l||d.statut||''
  ].map(esc2).join(';')));
  const blob=new Blob(['﻿'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download='demandes_informations.csv'; a.click(); URL.revokeObjectURL(url);
}
window.exporterDemandes = exporterDemandes;

// Import de l'historique Excel
async function importDemandesExcel(input){
  const f = input.files && input.files[0]; if(!f){ return; }
  const remplacer = confirm(TR("Remplacer tout l'historique des demandes existant ?")+"\n\n"+TR("OK = vider puis importer.   Annuler = ajouter à l'existant."));
  const fd2 = new FormData(); fd2.append('file', f);
  toast(TR('Import en cours…'),'ti-loader-2');
  try{
    const url = '/api/demandes-info/import-excel' + (remplacer ? '?remplacer=1' : '');
    const r = await fetch(url,{method:'POST',body:fd2}).then(x=>x.json());
    if(r.error){ toast('Erreur : '+r.error,'ti-alert-circle','var(--danger)'); input.value=''; return; }
    let msg = `${r.inserted} ${TR('demande(s) importée(s)')} — ${r.lies_distributeur} ${TR('reliées à un distributeur')}`;
    if(r.errors){ msg += ` — ${r.errors} ${TR('erreur(s)')}`; }
    toast(msg, r.errors ? 'ti-alert-triangle' : 'ti-check', r.errors ? 'var(--warning)' : 'var(--success)');
    if(STATE.view==='demandes') chargerDemandesGlobal();
  }catch(e){ toast('Erreur : '+e.message,'ti-alert-circle','var(--danger)'); }
  input.value='';
}
window.importDemandesExcel = importDemandesExcel;
