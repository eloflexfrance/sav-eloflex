// public/js/tarif-ui.js
// ─────────────────────────────────────────────────────────────────────────────
// Affichage du Tarif distributeurs interactif. Code partagé entre :
//  • l'appli (vue « Tarif distributeurs », espace distributeur compris) — public/js/tarif.js ;
//  • le fichier HTML autonome exporté depuis l'appli (ce fichier y est recopié tel quel).
// TarifUI.render(conteneur, data, hooks) — hooks : { ajouter(ligne), ouvrirEclate(emplacements, titre),
//   peutCommander(), apresRendu() } ; aucune dépendance à l'appli.
// ─────────────────────────────────────────────────────────────────────────────
(function(){
'use strict';
const e_ = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nRef = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const eur = (v, vide) => { if (v == null || v === '') return vide || '—'; const n = +v; return (Number.isInteger(n) ? n.toLocaleString('fr-FR') : n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })) + ' €'; };
const sansAccent = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const CODES = ['L', 'F', 'D2', 'P', 'R', 'H2', 'X', 'C3', 'K', 'L2', 'H'];

function css(){
  if (document.getElementById('tf-css')) return;
  const s = document.createElement('style'); s.id = 'tf-css';
  s.textContent = `
.tf{--tf-acc:#1F5C8C;--tf-acc2:#E8792B;--tf-bd:var(--border,#e2e8f0);--tf-bg:var(--bg,#f6f8fa);--tf-t2:var(--text2,#55606b);--tf-t3:var(--text3,#8a949e);--tf-card:var(--card,#fff);font-size:14px}
.tf-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
.tf-bar input,.tf-bar select{height:36px;border:1px solid var(--tf-bd);border-radius:9px;padding:0 10px;font-size:14px;background:var(--tf-card);color:inherit}
.tf-bar input{flex:1;min-width:200px}
.tf-tabs{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--tf-bd);margin-bottom:14px}
.tf-tabs button{border:none;background:none;padding:9px 14px;font-size:14px;font-weight:600;color:var(--tf-t2);cursor:pointer;border-bottom:3px solid transparent;margin-bottom:-1px}
.tf-tabs button.on{color:var(--tf-acc);border-bottom-color:var(--tf-acc)}
.tf-tabs small{font-weight:500;color:var(--tf-t3);margin-left:4px}
.tf-h{font-size:16px;font-weight:700;color:var(--tf-acc);margin:18px 0 10px;display:flex;align-items:center;gap:8px}
.tf-h span{font-size:12px;font-weight:600;background:#fff4d6;color:#8a5a00;border-radius:20px;padding:2px 9px}
.tf-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,520px),1fr));gap:14px;align-items:stretch}
.tf-card>.tf-foot{margin-top:auto}
.tf-card{background:var(--tf-card);border:1px solid var(--tf-bd);border-radius:14px;overflow:hidden;display:flex;flex-direction:column;container-type:inline-size}
.tf-tw{overflow-x:auto;max-width:100%}
.tf-mini{display:none}
}

/* Accessoires : cartes de même hauteur sur une ligne, bloc photo/description de hauteur fixe → tableaux alignés */
.tf-grid.tf-ga{align-items:stretch}
.tf-grid.tf-ga .tf-top{min-height:170px;box-sizing:border-box}
.tf-top{display:flex;gap:14px;padding:14px}
.tf-ph{width:150px;height:112px;flex-shrink:0;border-radius:10px;object-fit:contain;background:#fff}
.tf-acc .tf-ph{width:140px;height:140px;object-fit:contain;cursor:zoom-in}
.tf-tt{font-size:18px;font-weight:800}
.tf-cl{display:inline-block;font-size:11.5px;font-weight:700;border-radius:20px;padding:2px 9px;margin:4px 6px 0 0;background:#e6f0fb;color:var(--tf-acc)}
.tf-cl.hl{background:#f2f2f2;color:#555}.tf-cl.at{background:#fff0e6;color:#b4541a}
.tf-desc{margin:6px 0 0;padding-left:16px;color:var(--tf-t2);font-size:13px;line-height:1.45}
.tf-t{width:100%;border-collapse:collapse;font-size:13px}
.tf-t th{text-align:left;font-size:11.5px;text-transform:uppercase;letter-spacing:.02em;color:var(--tf-t3);font-weight:700;padding:7px 10px;border-bottom:1px solid var(--tf-bd);background:var(--tf-bg)}
.tf-t td{padding:7px 10px;border-bottom:1px solid var(--tf-bd);vertical-align:middle}
.tf-t tr:last-child td{border-bottom:none}
.tf-t .num{text-align:right;white-space:nowrap}
.tf-t .px{font-weight:800;color:var(--tf-acc)}
.tf-ref{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;white-space:nowrap}
.tf-act{white-space:nowrap;text-align:right}
.tf-b{border:1px solid var(--tf-bd);background:var(--tf-card);color:var(--tf-acc);border-radius:8px;height:30px;padding:0 9px;font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:5px}
.tf-b:hover{background:var(--tf-acc);color:#fff;border-color:var(--tf-acc)}
.tf-b.pl{background:var(--tf-acc);color:#fff;border-color:var(--tf-acc)}
.tf-foot{display:flex;gap:8px;flex-wrap:wrap;padding:10px 14px;border-top:1px solid var(--tf-bd);background:var(--tf-bg)}
.tf-det{padding:0 14px 14px;display:none}.tf-det.on{display:block}
.tf-det h4{font-size:13px;margin:12px 0 6px;color:var(--tf-acc)}
.tf-kv{display:grid;grid-template-columns:auto 1fr;gap:3px 14px;font-size:13px}.tf-kv b{color:var(--tf-t2);font-weight:600}
.tf-note{font-size:12.5px;color:var(--tf-t2);background:var(--tf-bg);border-radius:10px;padding:10px 12px;margin-top:12px;line-height:1.5}
.tf-box{background:var(--tf-card);border:1px solid var(--tf-bd);border-radius:14px;padding:14px 16px;margin-top:14px}
.tf-box ul{margin:6px 0 0;padding-left:18px;line-height:1.55}
.tf-cgv{font-size:13px;line-height:1.55;color:var(--tf-t2);column-width:330px;column-gap:32px;margin-top:10px}
.tf-cgv h4{font-size:13.5px;font-weight:800;color:var(--tf-acc);margin:14px 0 4px;break-after:avoid}
.tf-cgv h4:first-child{margin-top:0}
.tf-cgv p{margin:0 0 7px;text-align:left}
.tf-cgv ul{margin:0 0 7px;padding-left:18px}.tf-cgv li{margin-bottom:3px}
.tf-vide{padding:24px;color:var(--tf-t3);text-align:center}
.tf-mark{background:#fff3a3;border-radius:3px}
.tf-hero{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:16px;padding:14px 16px 10px;align-items:center;border-bottom:1px solid var(--tf-bd);background:linear-gradient(135deg,#ffffff 0%,#ffffff 55%,#eef4fa 100%)}
.tf-phm{height:300px;display:flex;align-items:center;justify-content:center;background:#fff;border-radius:12px}
.tf-phm img{max-width:100%;max-height:100%;object-fit:contain;cursor:zoom-in;mix-blend-mode:multiply}
.tf-info{min-width:0;display:flex;flex-direction:column;gap:4px}
.tf-info .tf-tt{font-size:22px;line-height:1.15}
.tf-specs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px 10px}
.tf-sub{padding:10px 16px 12px;border-bottom:1px solid var(--tf-bd);background:#fbfcfe}.tf-sub .tf-tailles{margin-top:10px}
.tf-specs div{background:#fff;border:1px solid var(--tf-bd);border-radius:9px;padding:5px 8px;min-width:0}
.tf-specs small{display:block;font-size:10.5px;color:var(--tf-t3);text-transform:uppercase;letter-spacing:.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tf-specs b{font-size:13px;color:var(--tf-t1,#1d2530)}
.tf-tailles{margin-top:10px}.tf-tailles small{display:block;font-size:10.5px;color:var(--tf-t3);text-transform:uppercase;letter-spacing:.02em;margin-bottom:4px}
.tf-tailles div{display:flex;gap:6px;flex-wrap:wrap}
.tf-tailles .tf-opts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}.tf-opts .tf-tl{width:100%;box-sizing:border-box;justify-content:flex-start;line-height:1.25}
.tf-tailles .tf-optn{display:block;font-size:11.5px;color:var(--tf-t3);margin-top:6px;line-height:1.4}.tf-sup{font-size:11px;font-weight:600;color:var(--tf-t3);white-space:nowrap;cursor:help}
.tf-tl{border:1.5px solid var(--tf-bd);background:#fff;border-radius:8px;padding:4px 9px;font-size:12.5px;font-weight:700;color:var(--tf-t2);cursor:pointer;display:inline-flex;align-items:center;gap:5px}
.tf-tl input{margin:0;accent-color:#fff;width:14px;height:14px;cursor:pointer}
.tf-tl:hover{border-color:var(--tf-acc);color:var(--tf-acc)}.tf-tl.on{background:var(--tf-acc);border-color:var(--tf-acc);color:#fff}.tf-tl:not(.on) input{accent-color:var(--tf-acc)}
.tf-from{margin-top:10px;font-size:13px;color:var(--tf-t2)}.tf-from b{font-size:18px;color:var(--tf-acc)}
.tf-sref{font-size:10.5px;color:var(--tf-t3);margin-top:3px;white-space:normal;line-height:1.3}
.tf-rs{font-size:11.5px;line-height:1.35}
.tf-cols{columns:460px 2;column-gap:14px}
.tf-cols>.tf-card{break-inside:avoid;margin-bottom:14px;display:flex}
.tf-pch{padding:11px 14px;font-weight:800;color:var(--tf-acc);font-size:13.5px;text-transform:uppercase;letter-spacing:.03em;border-bottom:1px solid var(--tf-bd);display:flex;align-items:baseline;gap:8px}
.tf-pch small{font-weight:600;color:var(--tf-t3);text-transform:none;letter-spacing:0;font-size:12px}
.tf-tp td{padding-top:6px;padding-bottom:6px}
.tf-thumb{width:60px;position:relative}
.tf-thumb img,.tf-vg{width:52px;height:52px;border-radius:8px;object-fit:contain;background:#fff;border:1px solid var(--tf-bd);display:block;cursor:zoom-in}
.tf-vg{background:#f3f5f7 linear-gradient(90deg,#f3f5f7,#e8ecef,#f3f5f7);cursor:default}.tf-vg.vide{background:#f6f7f8;border-style:dashed}
.tf-cam{position:absolute;right:2px;bottom:2px;width:22px;height:22px;border-radius:6px;border:1px solid var(--tf-bd);background:#fff;cursor:pointer;font-size:12px;padding:0;display:flex;align-items:center;justify-content:center}
.tf-cam .ti+.tf-mini{display:none!important}
.tf-ord{display:flex;gap:4px;align-items:center;padding:8px 12px 0}.tf-drag{cursor:grab;font-size:16px;color:var(--tf-t3);padding:0 4px;user-select:none;display:inline-block}.tf-drag:active{cursor:grabbing}
.tf-mv{width:24px;height:24px;border:1px solid var(--tf-bd);border-radius:6px;background:#fff;cursor:pointer;font-size:12px;line-height:1;padding:0;margin-right:2px;color:var(--tf-t2)}.tf-mv:hover{border-color:var(--tf-acc);color:var(--tf-acc)}
.tf-drop-av{box-shadow:inset 0 4px 0 #E8792B!important}.tf-drop-ap{box-shadow:inset 0 -4px 0 #E8792B!important}.tf-card.tf-drop-av{box-shadow:-4px 0 0 #E8792B!important}.tf-card.tf-drop-ap{box-shadow:4px 0 0 #E8792B!important}
.tf-camg{position:absolute;right:6px;bottom:6px;height:30px;padding:0 10px;font-size:12px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.18)}
.tf-lb{position:fixed;inset:0;background:rgba(10,15,20,.75);z-index:80;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;padding:20px;cursor:zoom-out}
.tf-lb img{max-width:min(92vw,720px);max-height:80vh;background:#fff;border-radius:12px;object-fit:contain}
.tf-lb div{color:#fff;font-size:14px;font-weight:600}
.tf-in{width:92px;height:30px;border:1.5px solid var(--tf-bd);border-radius:7px;padding:0 7px;text-align:right;font-size:13px;font-weight:700;background:#fffdf5;color:inherit}
/* Carte étroite (3 colonnes, petit écran…) : boutons compacts, colonnes resserrées, rien de masqué */
@container (max-width:620px){
  .tf-t th,.tf-t td{padding:6px 6px}
  .tf-t{font-size:12.5px}
  .tf-ref{font-size:11px}
  .tf-t th{font-size:10.5px;letter-spacing:0}
  .tf-t td.lppr{font-size:11px}
  .tf-b{height:28px;padding:0 7px;font-size:12px}
  .tf-b .ti,.tf-b .tf-lbl{display:none}.tf-b .tf-mini{display:inline}
}
@container (max-width:620px){ .tf-phm{height:250px} }
@container (max-width:520px){ .tf-tailles .tf-opts{grid-template-columns:repeat(2,minmax(0,1fr))} }
@container (max-width:470px){ .tf-hero{grid-template-columns:1fr} .tf-phm{height:220px} .tf-specs{grid-template-columns:1fr 1fr} .tf-tailles .tf-opts{grid-template-columns:1fr} }
@media (max-width:640px){.tf-top{flex-direction:column}.tf-ph{width:100%;height:200px}}
`;
  document.head.appendChild(s);
}

// Un accessoire / une pièce concerne-t-il le modèle choisi ?
function pourModele(txt, code){
  if (!code) return true;
  const t = String(txt || '').toUpperCase();
  if (/\bTOUS\b/.test(t)) return true;
  const toks = t.replace(/MOD[ÈE]LES?/g, ' ').split(/[\s\/,()+—–-]+/).filter(Boolean);
  return toks.includes(code);
}
const mentionneModele = d => /mod[èe]les?\s/i.test(d) || /\b(L|F|D2|P|R|X|H|H2|L2|C3|K)\/(L|F|D2|P|R|X|H|H2|L2|C3|K)\b/.test(d);

function render(root, D, hooks){
  css();
  hooks = hooks || {};
  const S = root._tf = root._tf || { onglet: 'fauteuils', q: '', modele: '', ouverts: {} };
  const ecl = D.eclates || {};
  const q = sansAccent(S.q).trim();
  const match = (...txt) => !q || q.split(/\s+/).every(w => sansAccent(txt.join(' ')).includes(w) || nRef(txt.join(' ')).includes(nRef(w)) && nRef(w).length >= 4);
  const peut = hooks.peutCommander ? hooks.peutCommander() : true;
  // Mode modification des prix (équipe autorisée, dans l'appli seulement)
  const edit = !!(S.edit && hooks.sauverPrix);
  const px = (ref, champ, val, vide, cls) => edit && ref
    ? `<td class="num"><input class="tf-in${cls ? ' ' + cls : ''}" data-pref="${e_(ref)}" data-champ="${champ}" value="${val == null ? '' : String(val).replace('.', ',')}" inputmode="decimal" title="${champ === 'ht' ? 'Tarif distributeur HT' : 'Prix public TTC'} — Entrée pour enregistrer"></td>`
    : `<td class="num${cls ? ' ' + cls : ''}">${eur(val, vide)}</td>`;
  const btnEcl = (ref, titre) => { const l = ecl[nRef(ref)]; if (!l || !l.length || !hooks.ouvrirEclate) return '';
    return `<button class="tf-b" data-ecl="${e_(nRef(ref))}" data-tt="${e_(titre)}" title="Voir la pièce sur l’éclaté (${l.length} emplacement${l.length > 1 ? 's' : ''})"><i class="ti ti-schema"></i><span class="tf-lbl">Éclaté</span><span class="tf-mini">Éclaté</span></button>`; };
  const btnAddN = lignes => peut && hooks.ajouter ? `<button class="tf-b" data-add="${e_(JSON.stringify(lignes))}" title="Ajouter à la demande de devis${lignes.length > 1 ? ' (avec ' + (lignes.length - 1) + ' accessoire' + (lignes.length > 2 ? 's' : '') + ')' : ''}"><i class="ti ti-file-plus"></i><span class="tf-lbl">Devis</span><span class="tf-mini">+ Devis</span></button>` : '';
  const varPour = (re, code) => { for (const a of (D.accessoires || [])) { if (!re.test(a.nom)) continue; const v = (a.variantes || []).find(x => pourModele(x.modeles, code)); if (v) return { a, v }; } return null; };
  const ordo = !!(edit && hooks.ordonner);
  const btnSuppr = (type, ref, des) => edit && hooks.supprimerArticle ? `<button class="tf-b" data-suppr-art="${type}" data-ref="${e_(ref)}" data-des="${e_(des)}" title="Retirer du tarif" style="color:#b42318"><i class="ti ti-trash"></i><span class="tf-mini">✕</span></button>` : '';
  const btnAdd = (ref, des, pu, modele) => peut && hooks.ajouter ? `<button class="tf-b" data-add="${e_(JSON.stringify({ ref, designation: des, pu, modele: modele || '' }))}" title="Ajouter à la demande de devis"><i class="ti ti-file-plus"></i><span class="tf-lbl">Devis</span><span class="tf-mini">+ Devis</span></button>` : '';

  // ── Fauteuils ──
  const mods = (D.modeles || []).filter(m => (!S.modele || m.code === S.modele)
    && match(m.nom, m.ref, m.classe, (m.configs || []).map(c => c.designation + ' ' + c.ref).join(' '), (m.equipements || []).join(' ')));
  S.tailles = S.tailles || {};
  const carteModele = m => {
    const lpp = m.lpp;
    const tailles = taillesModele(m);
    const tSel = S.tailles[m.code] && tailles.includes(S.tailles[m.code]) ? S.tailles[m.code] : (tailles[0] || null);
    const fdm = (D.fdm || {})[m.code] || {};
    const op = (S.opts = S.opts || {})[m.code] = S.opts[m.code] || {};
    op.ceint = true;                                      // ceinture : de série, toujours cochée          // équipement de série : ceinture cochée par défaut
    if (op.supp === undefined) op.supp = 'droit';         // équipement de série : support de manette droit par défaut
    const serie = !!fdm.equip_serie;
    const vKitA = varPour(/^kit a\b/i, m.code), vEcl = varPour(/direction et feux/i, m.code);
    // Coussin Ease (One / Wedge) : variante du modèle, taille la plus proche (≤) de la largeur d'assise choisie
    const vEase = type => { const a = (D.accessoires || []).find(x => new RegExp('^ease ' + type + '\\b.*coussin', 'i').test(x.nom)); if (!a) return null;
      const vs = (a.variantes || []).filter(v => pourModele(v.modeles, m.code)); if (!vs.length) return null;
      const cm = v => parseFloat(((/(\d{2}(?:[.,]\d)?)\s*cm/.exec(v.modeles) || [])[1] || '0').replace(',', '.'));
      const ok = vs.filter(v => !tSel || cm(v) <= tSel).sort((x, y) => cm(y) - cm(x));
      return { a, v: ok[0] || vs.sort((x, y) => cm(x) - cm(y))[0] }; };
    const vOne = vEase('one'), vWedge = vEase('wedge');
    const vPant = cote => { for (const a of (D.accessoires || [])) { if (!/^pantographe/i.test(a.nom)) continue;
      const v = (a.variantes || []).find(x => pourModele(x.modeles, m.code) && new RegExp(cote, 'i').test(x.modeles)); if (v) return { a, v }; } return null; };
    // Désignation de la ligne : sur une configuration Nouvelle nomenclature (avec LPPR), le support de manette est retiré
    // (pantographe inclus) ; sur le modèle de base, pantographe / kit feux stop / protège-vêtements partent en accessoires payants.
    const choixL = c => { const nn = !!(c && c.lppr);
      const ser = serie ? [op.ceint ? 'ceinture' : '', !nn && !op.pant && op.supp ? `support de manette ${op.supp}` : '',
        nn ? (op.pant ? `pantographe ${op.pant}` : '') : '', nn && op.ecl ? 'kit feux stop' : '', nn && op.prot ? 'protège-vêtements' : ''] : [];
      return [tSel ? `assise ${tSel} cm` : ''].concat(ser).filter(Boolean).join(', '); };
    // Lignes de devis : fauteuil + accessoires payants.
    // Équipements « nouvelle nomenclature » (pantographe, protège-vêtements) : inclus dans les configurations LPPR (-E/-O/-W/-A),
    // facturés comme accessoires sur le modèle de base (sans LPPR). Kit A (accessoire complémentaire, LPP 9948893) :
    // inclus dans la configuration « + kit A », ajouté comme accessoire payant sur les autres lignes.
    const supplements = c => {
      const out = [], base = !c.lppr, avecA = /-A$/i.test(String(c.ref || ''));
      if (serie && base && op.pant) { const vp = vPant(op.pant); out.push(vp ? { ref: vp.v.ref, designation: `Pantographe ${op.pant} — ${m.nom}`, pu: vp.v.prix_ht, modele: m.nom } : { ref: '', designation: `Pantographe ${op.pant} — ${m.nom}`, pu: null, modele: m.nom }); }
      if (serie && base && op.ecl) out.push(vEcl ? { ref: vEcl.v.ref, designation: `Kit feux stop (${vEcl.a.nom}) — ${m.nom}`, pu: vEcl.v.prix_ht, modele: m.nom } : { ref: '', designation: `Kit feux stop — ${m.nom}`, pu: null, modele: m.nom });
      if (serie && base && op.prot) out.push({ ref: '', designation: `Protège-vêtements — ${m.nom}`, pu: null, modele: m.nom });
      const suf = String(c.ref || '').toUpperCase().slice(-2);
      if (op.coussin === 'one' && vOne && suf !== '-O') out.push({ ref: vOne.v.ref, designation: `Coussin Ease One (${vOne.v.modeles}) — LPPR 9903695 — ${m.nom}`, pu: vOne.v.prix_ht, modele: m.nom });
      if (op.coussin === 'wedge' && vWedge && suf !== '-W') out.push({ ref: vWedge.v.ref, designation: `Coussin Ease Wedge (${vWedge.v.modeles}) — LPPR 9903695 — ${m.nom}`, pu: vWedge.v.prix_ht, modele: m.nom });
      if (op.kita && !avecA && vKitA) out.push({ ref: vKitA.v.ref, designation: `Commande tierce personne (kit A) — LPP 9948893 — ${m.nom}`, pu: vKitA.v.prix_ht, modele: m.nom });
      return out;
    };
    const lignesDevis = c => [{ ref: refSuede(c)[0] || c.ref, designation: c.designation + (choixL(c) ? ' — ' + choixL(c) : ''), pu: c.prix_ht, modele: m.nom }].concat(supplements(c));
    const suppHt = c => supplements(c).reduce((t, l) => t + (+l.pu || 0), 0);
    const refSuede = c => { if (c.suede_tailles && tSel != null) { const k = Object.keys(c.suede_tailles).map(Number).find(t => t === tSel || ([43, 45].includes(t) && [43, 45].includes(tSel))); if (k != null) return [c.suede_tailles[k], k]; } return c.ref_suede ? [c.ref_suede, c.taille_suede] : [null, null]; };
    const ouvert = !!S.ouverts[m.code];
    return `<div class="tf-card" id="tf-m-${e_(m.code)}">
      <div class="tf-hero">
        ${m.photo || (edit && hooks.choisirImage) ? `<div class="tf-phm" style="position:relative">${m.photo ? `<img src="${m.photo}" alt="${e_(m.nom)}" loading="lazy" data-zoom="${e_(m.nom)}" title="Agrandir">` : ''}${edit && hooks.choisirImage ? `<button class="tf-b tf-camg" data-imgm="${e_(m.code)}" title="Importer une photo (remplace celle de l’éclaté)"><i class="ti ti-camera"></i>Changer la photo</button>` : ''}</div>` : ''}
        <div class="tf-info">
          <div class="tf-tt">${e_(m.nom)}</div>
          <div><span class="tf-cl ${lpp ? '' : 'hl'}">${e_(lpp ? (m.lpp_en_cours ? 'FRE — Classe B — LPP en cours' : 'FRE — Classe B — LPP') : m.hors_tarif ? 'Hors tarif PDF — prix de l’appli' : 'Produit hors LPP')}</span>${(m.atouts || []).map(a => `<span class="tf-cl at">${e_(a.charAt(0) + a.slice(1).toLowerCase())}</span>`).join('')}</div>
          ${m.ref ? `<div style="font-size:12px;color:var(--tf-t3);margin-top:6px">Réf. <span class="tf-ref">${e_(m.ref)}</span></div>` : ''}
          ${tailles.length ? `<div class="tf-tailles"><small>Largeur d’assise</small><div>${tailles.map(t => `<label class="tf-tl ${t === tSel ? 'on' : ''}" title="Afficher les références Suède pour ${t} cm"><input type="checkbox" data-taille="${t}" data-mod="${e_(m.code)}" ${t === tSel ? 'checked' : ''}> ${t} cm</label>`).join('')}</div></div>` : ''}
          ${(() => { const p = (m.configs || []).map(c => +c.prix_ht).filter(x => x > 0); return p.length ? `<div class="tf-from">à partir de <b>${eur(Math.min(...p))}</b> HT</div>` : ''; })()}
        </div>
      </div>
      <div class="tf-sub">
          ${(() => { const cles = specsCles(m.caracteristiques); return cles.length ? `<div class="tf-specs">${cles.map(([k, v]) => `<div><small>${e_(k)}</small><b>${e_(v)}</b></div>`).join('')}</div>` : ''; })()}
          ${serie ? `<div class="tf-tailles"><small>Équipement de série (merci d’indiquer votre choix)</small><div class="tf-opts">
            <label class="tf-tl on" title="De série"><input type="checkbox" checked disabled> Ceinture</label>
            <label class="tf-tl ${op.supp === 'droit' ? 'on' : ''}"><input type="checkbox" data-opt="supp" data-val="droit" data-mod="${e_(m.code)}" ${op.supp === 'droit' ? 'checked' : ''}> Support de manette droit</label>
            <label class="tf-tl ${op.supp === 'gauche' ? 'on' : ''}"><input type="checkbox" data-opt="supp" data-val="gauche" data-mod="${e_(m.code)}" ${op.supp === 'gauche' ? 'checked' : ''}> Support de manette gauche</label>
            <label class="tf-tl ${op.pant === 'droit' ? 'on' : ''}"><input type="checkbox" data-opt="pant" data-val="droit" data-mod="${e_(m.code)}" ${op.pant === 'droit' ? 'checked' : ''}> Pantographe droit</label>
            <label class="tf-tl ${op.pant === 'gauche' ? 'on' : ''}"><input type="checkbox" data-opt="pant" data-val="gauche" data-mod="${e_(m.code)}" ${op.pant === 'gauche' ? 'checked' : ''}> Pantographe gauche</label>
            <label class="tf-tl ${op.ecl ? 'on' : ''}"><input type="checkbox" data-opt="ecl" data-mod="${e_(m.code)}" ${op.ecl ? 'checked' : ''}> Kit feux stop</label>
            <label class="tf-tl ${op.prot ? 'on' : ''}"><input type="checkbox" data-opt="prot" data-mod="${e_(m.code)}" ${op.prot ? 'checked' : ''}> Protège-vêtements</label>
          </div>
          ${op.pant || op.ecl || op.prot ? `<div class="tf-optn">Inclus dans les configurations Nouvelle nomenclature CPAM ; sur le <b>modèle de base</b> (sans LPPR), ajoutés au devis comme accessoires payants : ${[op.pant ? `pantographe ${vPant(op.pant) ? eur(vPant(op.pant).v.prix_ht) + ' HT' : 'sur demande'}` : '', op.ecl ? `kit feux stop ${vEcl ? eur(vEcl.v.prix_ht) + ' HT' : 'sur demande'}` : '', op.prot ? 'protège-vêtements sur demande' : ''].filter(Boolean).join(', ')}.</div>` : ''}</div>` : ''}
          ${vKitA || vOne || vWedge ? `<div class="tf-tailles"><small>Options PAP</small><div class="tf-opts">
            ${vOne ? `<label class="tf-tl ${op.coussin === 'one' ? 'on' : ''}"><input type="checkbox" data-opt="coussin" data-val="one" data-mod="${e_(m.code)}" ${op.coussin === 'one' ? 'checked' : ''}> Coussin Ease One (LPPR 9903695)</label>` : ''}
            ${vWedge ? `<label class="tf-tl ${op.coussin === 'wedge' ? 'on' : ''}"><input type="checkbox" data-opt="coussin" data-val="wedge" data-mod="${e_(m.code)}" ${op.coussin === 'wedge' ? 'checked' : ''}> Coussin Ease Wedge (LPPR 9903695)</label>` : ''}
            ${vKitA ? `<label class="tf-tl ${op.kita ? 'on' : ''}"><input type="checkbox" data-opt="kita" data-mod="${e_(m.code)}" ${op.kita ? 'checked' : ''}> Commande tierce personne (kit A) — LPP 9948893</label>` : ''}
          </div>
          ${op.coussin || op.kita ? `<div class="tf-optn">${[op.coussin === 'one' && vOne ? `Coussin Ease One ${e_(vOne.v.modeles.replace(/^.*—\s*/, ''))} : inclus dans « + PAP Ease One », ajouté (${eur(vOne.v.prix_ht)} HT) sur les autres lignes` : '', op.coussin === 'wedge' && vWedge ? `Coussin Ease Wedge ${e_(vWedge.v.modeles.replace(/^.*—\s*/, ''))} : inclus dans « + PAP Ease Wedge », ajouté (${eur(vWedge.v.prix_ht)} HT) sur les autres lignes` : '', op.kita && vKitA ? `Kit A : inclus dans « + kit A », ajouté (${eur(vKitA.v.prix_ht)} HT) sur les autres lignes` : ''].filter(Boolean).join('. ')}.</div>` : ''}</div>` : ''}
      </div>
      <div class="tf-tw"><table class="tf-t"><thead><tr><th>Configuration</th><th>Réf.</th>${lpp ? '<th>LPPR</th>' : ''}<th class="num">Tarif distr. HT</th><th class="num">${lpp ? 'PLV TTC' : 'Prix public moyen TTC'}</th><th></th></tr></thead>
        <tbody>${(m.configs || []).map(c => `<tr><td>${e_(c.designation)}</td><td class="tf-ref">${(() => { const [rs, tt] = refSuede(c); return rs ? `<span class="tf-rs" title="Références à commander à la Suède">${rs.split(' + ').map(e_).join('<br>+ ')}</span>` : e_(c.ref); })()}</td>${lpp ? `<td class="lppr" style="font-size:12px;color:var(--tf-t2)">${e_(c.lppr || '—')}</td>` : ''}
          ${(() => { const sp = supplements(c); const cell = px(c.ref, 'ht', c.prix_ht, 'Sur demande', 'px'); return sp.length && !edit ? cell.replace(/<\/td>$/, `<div class="tf-sup" title="${e_(sp.map(l => l.designation + ' : ' + eur(l.pu, 'sur demande')).join('\n'))}">+ ${sp.length} accessoire${sp.length > 1 ? 's' : ''}${suppHt(c) ? ' : ' + eur(suppHt(c)) : ''}</div></td>`) : cell; })()}${px(c.ref, 'pub', lpp ? c.plv : c.prix_public)}<td class="tf-act">${btnAddN(lignesDevis(c))}</td></tr>`).join('')}</tbody></table></div>
      <div class="tf-det ${ouvert ? 'on' : ''}">
        ${(m.equipements || []).length ? `<h4>Équipements</h4><ul class="tf-desc" style="columns:2;column-gap:20px">${m.equipements.map(x => `<li>${e_(x)}</li>`).join('')}</ul>` : ''}
        ${(m.caracteristiques || []).length ? `<h4>Caractéristiques</h4><div class="tf-kv">${m.caracteristiques.map(([k, v]) => `<b>${e_(k)}</b><span>${e_(v)}</span>`).join('')}</div>` : ''}
        ${m.lppr_info ? `<div class="tf-note">${e_(m.lppr_info)}${(m.adjonctions || []).length ? '<br><b>Adjonctions :</b> ' + m.adjonctions.map(e_).join(' · ') : ''}</div>` : ''}
      </div>
      <div class="tf-foot">
        ${fdm.accessoires && fdm.accessoires.length ? `<button class="tf-b" data-acc-mod="${e_(m.code)}" title="Accessoires compatibles d’après la fiche de mesure"><i class="ti ti-puzzle"></i>Accessoires compatibles</button>` : ''}
        <button class="tf-b" data-det="${e_(m.code)}"><i class="ti ti-list-details"></i>${ouvert ? 'Masquer les caractéristiques' : 'Caractéristiques'}</button>
        ${m.lien_web ? `<a class="tf-b" href="${e_(m.lien_web)}" target="_blank" rel="noopener" style="text-decoration:none"><i class="ti ti-world"></i>Voir sur eloflex.fr</a>` : ''}
        ${m.eclate && hooks.ouvrirEclate ? `<button class="tf-b pl" data-mod-ecl="${m.eclate.id}" data-tt="${e_(m.nom)}"><i class="ti ti-schema"></i>Éclaté du ${e_(m.nom.replace('Modèle', 'modèle'))}</button>` : ''}
      </div></div>`;
  };
  const lppM = mods.filter(m => m.lpp), horsM = mods.filter(m => !m.lpp && !m.hors_tarif), autresM = mods.filter(m => m.hors_tarif);
  const htmlFauteuils = (lppM.length ? `<div class="tf-h">Modèles avec LPP — Classe B <span>${e_(D.note_config || '')}</span></div><div class="tf-grid">${lppM.map(carteModele).join('')}</div>` : '')
    + (horsM.length ? `<div class="tf-h">Modèles hors LPP</div><div class="tf-grid">${horsM.map(carteModele).join('')}</div>` : '')
    + (autresM.length ? `<div class="tf-h">Autres modèles <span>Absents du tarif PDF : prix du catalogue de l’appli</span></div><div class="tf-grid">${autresM.map(carteModele).join('')}</div>` : '')
    + (!q && !S.modele && (D.essai || []).length ? `<div class="tf-box"><b style="color:var(--tf-acc)">${e_(D.essai_titre || 'Fauteuils Eloflex France — offre d’essai')}</b> <span style="color:var(--tf-t3);font-size:12.5px">${e_(D.essai_note || '(non valable sur les accessoires)')}</span><ul>${D.essai.map(x => `<li>${e_(x)}</li>`).join('')}</ul></div>` : '');

  // ── Accessoires ──
  const fdmAcc = S.modele && D.fdm && D.fdm[S.modele] && (D.fdm[S.modele].accessoires || []).length ? new Set(D.fdm[S.modele].accessoires.map(nRef)) : null;
  const accs = (D.accessoires || []).map(a => ({ ...a, vs: (a.variantes || []).filter(v => fdmAcc ? fdmAcc.has(nRef(v.ref)) : pourModele(v.modeles, S.modele)) }))
    .filter(a => a.vs.length && match(a.nom, (a.description || []).join(' '), a.vs.map(v => v.ref + ' ' + v.modeles).join(' ')));
  const carteAcc = a => `<div class="tf-card tf-acc" ${ordo ? `data-acc="${e_(a.nom)}" data-grp="${e_(a.groupe || 'Accessoires')}"` : ''}>${ordo ? `<div class="tf-ord"><span class="tf-drag" draggable="true" data-drag="acc" data-k="${e_(a.nom)}" title="Glisser pour déplacer">⠿</span><button class="tf-mv" data-mv="acc" data-k="${e_(a.nom)}" data-dir="-1" title="Monter">↑</button><button class="tf-mv" data-mv="acc" data-k="${e_(a.nom)}" data-dir="1" title="Descendre">↓</button></div>` : ''}<div class="tf-top">${a.photo || (edit && hooks.choisirImage) ? `<div style="position:relative;flex-shrink:0">${a.photo ? `<img class="tf-ph" src="${a.photo}" alt="${e_(a.nom)}" loading="lazy" data-zoom="${e_(a.nom)}" title="Agrandir">` : '<div class="tf-ph" style="border:1px dashed var(--tf-bd)"></div>'}${edit && hooks.choisirImage ? `<button class="tf-b tf-camg" data-imga="${e_(a.nom)}" title="Importer une photo"><i class="ti ti-camera"></i>Photo</button>` : ''}</div>` : ''}
      <div style="flex:1;min-width:0"><div class="tf-tt" style="font-size:16px">${e_(a.nom)}${edit && hooks.renommer ? ` <button class="tf-b" data-ren="accessoire" data-nom="${e_(a.nom)}" title="Modifier le nom et la description" style="height:26px;padding:0 8px;font-size:12px;vertical-align:middle"><i class="ti ti-pencil"></i>Modifier</button>` : ''}</div><ul class="tf-desc">${(a.description || []).map(x => `<li>${e_(x)}</li>`).join('')}</ul></div></div>
    <div class="tf-tw"><table class="tf-t"><thead><tr><th>Pour modèles</th><th>Réf.</th><th class="num">Tarif distr. HT</th><th class="num">Prix public TTC</th><th></th></tr></thead>
      <tbody>${a.vs.map(v => `<tr><td>${e_(v.modeles)}${v.lppr ? `<div style="font-size:11.5px;color:var(--tf-t3)">LPPR ${e_(v.lppr)}</div>` : ''}</td><td class="tf-ref">${e_(v.ref)}</td>
        ${edit ? px(v.ref, 'ht', v.prix_ht, '', 'px') : `<td class="num px">${eur(v.prix_ht)}${v.unite ? `<div style="font-size:11px;color:var(--tf-t3);font-weight:500">${e_(v.unite)}</div>` : ''}</td>`}${px(v.ref, 'pub', v.prix_public)}
        <td class="tf-act">${btnEcl(v.ref, a.nom)} ${btnAdd(v.ref, a.nom + ' — ' + v.modeles, v.prix_ht, '')}${btnSuppr('accessoire', v.ref, a.nom + ' — ' + v.modeles)}</td></tr>`).join('')}</tbody></table></div>${edit && hooks.ajouterArticle ? `<div style="padding:6px 12px 10px"><button class="tf-b" data-add-art="accessoire" data-nom="${e_(a.nom)}"><i class="ti ti-plus"></i>Ajouter une variante</button></div>` : ''}</div>`;
  const accA = accs.filter(a => a.groupe !== 'Gamme Ease'), accE = accs.filter(a => a.groupe === 'Gamme Ease');
  const htmlAcc = (edit && hooks.ajouterArticle ? `<div style="margin:0 0 12px;display:flex;gap:8px;flex-wrap:wrap"><button class="tf-b pl" data-add-art="accessoire"><i class="ti ti-plus"></i>Ajouter un accessoire</button>${ordo ? '<button class="tf-b" data-az="acc"><i class="ti ti-sort-ascending-letters"></i>Trier A → Z</button>' : ''}</div>` : '') + (accA.length ? `<div class="tf-grid tf-ga">${accA.map(carteAcc).join('')}</div>` : '')
    + (accE.length ? `<div class="tf-h">Gamme Ease — fait main en Suède</div><div class="tf-grid tf-ga">${accE.map(carteAcc).join('')}</div>` : '');

  // ── Pièces détachées ──
  const pcs = (D.pieces || []).filter(p => (!S.modele || !mentionneModele(p.designation) || pourModele(p.designation, S.modele)) && match(p.designation, p.ref, p.categorie));
  const cats = [...new Set(pcs.map(p => p.categorie))];
  const vgCache = root._vg = root._vg || {};
  const vignette = p => {
    const src = p.photo || p.img || p.vignette || vgCache[nRef(p.ref)];
    const locs = ecl[nRef(p.ref)];
    const camera = edit && hooks.choisirImage ? `<button class="tf-cam" data-img="${e_(p.ref)}" title="Ajouter / remplacer la photo"><i class="ti ti-camera"></i><span class="tf-mini" style="display:inline">📷</span></button>` : '';
    if (src) return `<td class="tf-thumb"><img src="${e_(src)}" alt="" loading="lazy" data-zoom="${e_(p.designation)}" title="Agrandir">${camera}</td>`;
    if (locs && locs.length && hooks.vignette) return `<td class="tf-thumb"><div class="tf-vg" data-vg="${e_(nRef(p.ref))}"></div>${camera}</td>`;
    return `<td class="tf-thumb"><div class="tf-vg vide"></div>${camera}</td>`;
  };
  // Une carte par catégorie, sur 2 colonnes (1 sur écran étroit), empilées sans trou
  const htmlPieces = (edit && hooks.ajouterArticle ? `<div style="margin:0 0 12px;display:flex;gap:8px;flex-wrap:wrap"><button class="tf-b pl" data-add-art="piece"><i class="ti ti-plus"></i>Ajouter une pièce détachée</button>${ordo ? '<button class="tf-b" data-az="pc"><i class="ti ti-sort-ascending-letters"></i>Trier A → Z</button>' : ''}</div>` : '') + (cats.length ? `<div class="tf-cols">${cats.map(cat => { const l = pcs.filter(p => p.categorie === cat);
    return `<div class="tf-card tf-pc" ${ordo ? `data-cat="${e_(cat)}"` : ''}><div class="tf-pch">${ordo ? `<span class="tf-drag" draggable="true" data-drag="cat" data-k="${e_(cat)}" title="Glisser pour déplacer la catégorie">⠿</span><button class="tf-mv" data-mv="cat" data-k="${e_(cat)}" data-dir="-1" title="Monter">↑</button><button class="tf-mv" data-mv="cat" data-k="${e_(cat)}" data-dir="1" title="Descendre">↓</button>` : ''}${e_(cat)}${edit && hooks.renommer ? ` <button class="tf-b" data-ren="categorie" data-nom="${e_(cat)}" title="Renommer la catégorie" style="height:24px;padding:0 7px;font-size:11.5px"><i class="ti ti-pencil"></i>Renommer</button>` : ''}<small>${l.length} article${l.length > 1 ? 's' : ''}</small></div>
      <div class="tf-tw"><table class="tf-t tf-tp"><thead><tr><th style="width:60px"></th><th>Désignation (l’unité)</th><th class="num">Tarif HT</th><th class="num">Public TTC</th><th></th></tr></thead><tbody>
      ${l.map(p => `<tr ${ordo ? `data-pk="${e_(p.ref)}" data-pcat="${e_(p.categorie)}"` : ''}>${vignette(p)}<td><div style="font-weight:600">${ordo ? `<span class="tf-drag" draggable="true" data-drag="pc" data-k="${e_(p.ref)}" title="Glisser pour déplacer">⠿</span><button class="tf-mv" data-mv="pc" data-k="${e_(p.ref)}" data-dir="-1" title="Monter">↑</button><button class="tf-mv" data-mv="pc" data-k="${e_(p.ref)}" data-dir="1" title="Descendre">↓</button> ` : ''}${e_(p.designation)}</div><div class="tf-ref" style="color:var(--tf-t3);margin-top:2px">${e_(p.ref)}</div></td>${px(p.ref, 'ht', p.prix_ht, '', 'px')}${px(p.ref, 'pub', p.prix_ttc)}
        <td class="tf-act">${btnEcl(p.ref, p.designation)} ${btnAdd(p.ref, p.designation, p.prix_ht, '')}${btnSuppr('piece', p.ref, p.designation)}</td></tr>`).join('')}
      </tbody></table></div></div>`; }).join('')}</div>` : '');

  // ── Conditions ──
  const htmlCond = (edit && hooks.editerConditions ? `<div style="margin:0 0 12px"><button class="tf-b pl" data-cond><i class="ti ti-pencil"></i>Modifier les conditions</button></div>` : '') + `<div class="tf-box"><b style="color:var(--tf-acc)">Informations</b><ul><li>${e_(D.mentions || '')}</li><li>${e_(D.validite || '')}</li></ul></div>
    ${(D.essai || []).length ? `<div class="tf-box"><b style="color:var(--tf-acc)">${e_(D.essai_titre || 'Fauteuils Eloflex France — offre d’essai')}</b> <span style="color:var(--tf-t3);font-size:12.5px">${e_(D.essai_note || '(non valable sur les accessoires)')}</span><ul>${D.essai.map(x => `<li>${e_(x)}</li>`).join('')}</ul></div>` : ''}
    ${D.cgv || D.cgv_sections ? `<div class="tf-box"><b style="color:var(--tf-acc);font-size:15px">${e_(D.cgv_titre || 'Conditions et garanties 2026')}</b><div class="tf-cgv">${(D.cgv_sections || []).length
      ? D.cgv_sections.map(sec => `<h4>${e_(sec.titre)}</h4>${(sec.p || []).map(x => typeof x === 'string' ? `<p>${e_(x)}</p>` : `<ul>${(x.liste || []).map(li => `<li>${e_(li)}</li>`).join('')}</ul>`).join('')}`).join('')
      : `<p style="white-space:pre-wrap">${e_(D.cgv)}</p>`}</div>${(D.cgv_pied || []).length ? `<div style="font-size:11.5px;color:var(--tf-t3);margin-top:10px">${D.cgv_pied.map(e_).join('<br>')}</div>` : ''}</div>` : ''}
    <div style="font-size:12.5px;color:var(--tf-t3);margin-top:12px">${e_(D.contact || '')}</div>`;

  const n = { fauteuils: mods.length, accessoires: accs.length, pieces: pcs.length };
  const vide = msg => `<div class="tf-vide">${msg}</div>`;
  const corps = S.onglet === 'fauteuils' ? (htmlFauteuils || vide('Aucun fauteuil ne correspond.'))
    : S.onglet === 'accessoires' ? (htmlAcc || vide('Aucun accessoire ne correspond.'))
    : S.onglet === 'pieces' ? (htmlPieces || vide('Aucune pièce ne correspond.')) : htmlCond;
  root.innerHTML = `<div class="tf">
    <div class="tf-bar">
      <input id="tf-q" placeholder="Rechercher une référence, une pièce, un accessoire…" value="${e_(S.q)}" autocomplete="off">
      <select id="tf-mod"><option value="">Tous les modèles</option>${CODES.map(c => `<option value="${c}" ${S.modele === c ? 'selected' : ''}>Modèle ${c}</option>`).join('')}</select>
      ${hooks.sauverPrix ? `<button class="tf-b ${edit ? 'pl' : ''}" id="tf-edit" style="height:36px"><i class="ti ti-pencil"></i>${edit ? 'Terminer les modifications' : 'Modifier les prix'}</button>` : ''}
    </div>
    ${edit ? `<div class="tf-note" style="margin:-4px 0 12px;background:#fff8e6"><b>Modification des prix</b> : changez un montant puis <b>Entrée</b> (ou cliquez ailleurs) pour l’enregistrer. Le prix est mis à jour partout où la référence figure dans le tarif.
      <label style="display:flex;gap:6px;align-items:center;margin-top:6px"><input type="checkbox" id="tf-rep" ${S.repercuter !== false ? 'checked' : ''}> Répercuter aussi sur l’article du catalogue de l’appli (prix distributeur HT / prix public TTC), donc sur les éclatés et les devis</label></div>` : ''}
    <div class="tf-tabs">${[['fauteuils', 'Fauteuils'], ['accessoires', 'Accessoires'], ['pieces', 'Pièces détachées'], ['conditions', 'Conditions']].map(([k, l]) =>
      `<button data-tab="${k}" class="${S.onglet === k ? 'on' : ''}">${l}${n[k] != null ? `<small>${n[k]}</small>` : ''}</button>`).join('')}</div>
    <div id="tf-corps">${corps}</div>
    <div style="font-size:11.5px;color:var(--tf-t3);margin-top:14px">${e_(D.titre || '')} — ${e_(D.edition || '')}. ${e_(D.validite || '')}</div>
  </div>`;
  // ── Évènements ──
  const qi = root.querySelector('#tf-q');
  qi.addEventListener('input', () => { clearTimeout(S._t); S._t = setTimeout(() => {
    S.q = qi.value; const pos = qi.selectionStart;
    // une recherche bascule sur l'onglet qui a des résultats
    render(root, D, hooks);
    const r = root._tf; const cpt = { fauteuils: 0, accessoires: 0, pieces: 0 };
    root.querySelectorAll('.tf-tabs small').forEach((s, i) => { cpt[['fauteuils', 'accessoires', 'pieces'][i]] = +s.textContent; });
    if (S.q && r.onglet !== 'conditions' && !cpt[r.onglet]) { const k = ['pieces', 'accessoires', 'fauteuils'].find(x => cpt[x]); if (k) { r.onglet = k; render(root, D, hooks); } }
    const q2 = root.querySelector('#tf-q'); q2.focus(); try { q2.setSelectionRange(pos, pos); } catch (_) {}
  }, 220); });
  root.querySelector('#tf-mod').addEventListener('change', ev => { S.modele = ev.target.value; render(root, D, hooks); });
  root.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { S.onglet = b.dataset.tab; render(root, D, hooks); }));
  root.querySelectorAll('[data-det]').forEach(b => b.addEventListener('click', () => { S.ouverts[b.dataset.det] = !S.ouverts[b.dataset.det]; render(root, D, hooks); }));
  root.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => { try { const v = JSON.parse(b.dataset.add); (Array.isArray(v) ? v : [v]).forEach(l => hooks.ajouter(l)); } catch (_) {} }));
  root.querySelectorAll('[data-ecl]').forEach(b => b.addEventListener('click', () => hooks.ouvrirEclate(ecl[b.dataset.ecl] || [], b.dataset.tt, S.modele)));
  root.querySelectorAll('[data-mod-ecl]').forEach(b => b.addEventListener('click', () => hooks.ouvrirEclate([{ modele_id: +b.dataset.modEcl, modele: b.dataset.tt }], b.dataset.tt, '')));
  root.querySelectorAll('input[data-opt]').forEach(b => b.addEventListener('change', () => { const o = S.opts[b.dataset.mod] = S.opts[b.dataset.mod] || {};
    if (b.dataset.val) o[b.dataset.opt] = b.checked ? b.dataset.val : null; else o[b.dataset.opt] = b.checked;
    if (b.checked && b.dataset.opt === 'pant') o.supp = null;      // pantographe choisi : plus de support de manette
    if (b.checked && b.dataset.opt === 'supp') o.pant = null;      // support de manette choisi : plus de pantographe
    render(root, D, hooks); }));
  root.querySelectorAll('[data-acc-mod]').forEach(b => b.addEventListener('click', () => { S.modele = b.dataset.accMod; S.onglet = 'accessoires'; render(root, D, hooks); root.scrollIntoView({ block: 'start' }); }));
  root.querySelectorAll('input[data-taille]').forEach(b => b.addEventListener('change', () => { S.tailles[b.dataset.mod] = +b.dataset.taille; render(root, D, hooks); }));   // une seule taille cochée à la fois
  const be = root.querySelector('#tf-edit'); if (be) be.addEventListener('click', () => { S.edit = !S.edit; render(root, D, hooks); });
  const rep = root.querySelector('#tf-rep'); if (rep) rep.addEventListener('change', () => { S.repercuter = rep.checked; });
  root.querySelectorAll('.tf-in').forEach(inp => {
    inp.dataset.init = inp.value;
    const sauver = async () => {
      if (inp.value.trim() === inp.dataset.init || inp.dataset.busy) return;
      const v = inp.value.trim().replace(/\s|€/g, '').replace(',', '.');
      if (v !== '' && !(+v >= 0)) { inp.style.borderColor = '#b42318'; return; }
      inp.dataset.busy = '1'; inp.style.borderColor = '#E8792B';
      try {
        const r = await hooks.sauverPrix({ ref: inp.dataset.pref, champ: inp.dataset.champ, valeur: v === '' ? null : +v, repercuter: S.repercuter !== false });
        majLocal(D, inp.dataset.pref, inp.dataset.champ, v === '' ? null : +v);
        root.querySelectorAll(`.tf-in[data-pref="${CSS.escape(inp.dataset.pref)}"][data-champ="${inp.dataset.champ}"]`).forEach(x => { x.value = inp.value; x.dataset.init = inp.value; x.style.borderColor = '#1d7a3e'; });
        if (hooks.message) hooks.message(`${inp.dataset.pref} : ${inp.dataset.champ === 'ht' ? 'tarif distributeur HT' : 'prix public TTC'} ${v === '' ? 'vidé' : 'enregistré (' + eur(+v) + ')'} — ${r.tarif} ligne(s) du tarif${S.repercuter !== false ? `, ${r.catalogue} article(s) du catalogue` : ''}`);
      } catch (e) { inp.style.borderColor = '#b42318'; if (hooks.message) hooks.message('Erreur : ' + e.message, true); }
      finally { delete inp.dataset.busy; }
    };
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); sauver(); } if (ev.key === 'Escape') { inp.value = inp.dataset.init; inp.blur(); } });
    inp.addEventListener('change', sauver);
  });
  // Vignettes tirées des éclatés (pièces sans photo) : calculées à la demande, une seule fois
  root.querySelectorAll('[data-vg]').forEach(async el => {
    const r = el.dataset.vg; if (vgCache[r] === null) return;
    try {
      const src = vgCache[r] || await hooks.vignette(window.TarifUI.emplacementPrefere(ecl[r], S.modele));
      vgCache[r] = src || null;
      if (src && el.isConnected) el.outerHTML = `<img src="${src}" alt="" data-zoom="" title="Agrandir (schéma de l’éclaté)">`;
      else if (el.isConnected) el.classList.add('vide');
    } catch (_) { vgCache[r] = null; if (el.isConnected) el.classList.add('vide'); }
  });
  if (!root._lbOk) root._lbOk = true, root.addEventListener('click', ev => {
    const im = ev.target.closest && ev.target.closest('img[data-zoom]'); if (!im || !root.contains(im)) return;
    const lb = document.createElement('div'); lb.className = 'tf-lb';
    lb.innerHTML = `<img src="${im.getAttribute('src')}" alt=""><div>${e_(im.dataset.zoom || '')}</div>`;
    lb.onclick = () => lb.remove(); document.body.appendChild(lb);
  });
  root.querySelectorAll('[data-add-art]').forEach(b => b.addEventListener('click', () => hooks.ajouterArticle(b.dataset.addArt, { nom: b.dataset.nom || '',
    categories: [...new Set((D.pieces || []).map(p => p.categorie))], noms: (D.accessoires || []).map(a => a.nom) })));
  root.querySelectorAll('[data-ren]').forEach(b => b.addEventListener('click', () => { const a = (D.accessoires || []).find(x => x.nom === b.dataset.nom);
    hooks.renommer(b.dataset.ren, b.dataset.nom, a ? { description: a.description || [], groupe: a.groupe } : {}, [...new Set((D.pieces || []).map(p => p.categorie))]); }));
  // ── Réorganisation (glisser-déposer + flèches) ──
  if (ordo) {
    const sauverAcc = () => hooks.ordonner({ type: 'accessoires', ordre: (D.accessoires || []).map(a => ({ nom: a.nom, groupe: a.groupe || 'Accessoires' })) });
    const sauverPc = () => hooks.ordonner({ type: 'pieces', ordre: (D.pieces || []).map(p => ({ ref: p.ref, categorie: p.categorie })) });
    const deplacer = (liste, i, j) => { const [x] = liste.splice(i, 1); liste.splice(j, 0, x); };
    const regrouperCats = cats => { const o = cats.length ? cats : [...new Set(D.pieces.map(p => p.categorie))]; D.pieces = o.flatMap(c => D.pieces.filter(p => p.categorie === c)).concat(D.pieces.filter(p => !o.includes(p.categorie))); };
    const listeCats = () => [...new Set((D.pieces || []).map(p => p.categorie))];
    const fini = sauver => { sauver(); render(root, D, hooks); };
    // Flèches : échange avec le voisin (même rubrique / même catégorie)
    root.querySelectorAll('[data-mv]').forEach(b => b.addEventListener('click', ev => { ev.stopPropagation();
      const dir = +b.dataset.dir, k = b.dataset.k;
      if (b.dataset.mv === 'acc') { const L = D.accessoires, i = L.findIndex(a => a.nom === k); if (i < 0) return; const g = L[i].groupe || 'Accessoires';
        let j = i + dir; while (j >= 0 && j < L.length && (L[j].groupe || 'Accessoires') !== g) j += dir; if (j < 0 || j >= L.length) return; [L[i], L[j]] = [L[j], L[i]]; fini(sauverAcc); }
      else if (b.dataset.mv === 'cat') { const C = listeCats(), i = C.indexOf(k), j = i + dir; if (i < 0 || j < 0 || j >= C.length) return; deplacer(C, i, j); regrouperCats(C); fini(sauverPc); }
      else { const L = D.pieces, i = L.findIndex(p => p.ref === k); if (i < 0) return; const c = L[i].categorie;
        let j = i + dir; while (j >= 0 && j < L.length && L[j].categorie !== c) j += dir; if (j < 0 || j >= L.length) return; [L[i], L[j]] = [L[j], L[i]]; fini(sauverPc); } }));
    // Glisser-déposer
    let glisse = null;
    root.querySelectorAll('[data-drag]').forEach(h => h.addEventListener('dragstart', ev => { glisse = { type: h.dataset.drag, k: h.dataset.k }; ev.dataTransfer.effectAllowed = 'move'; try { ev.dataTransfer.setData('text/plain', h.dataset.k); } catch (_) {} }));
    const cibles = { acc: '[data-acc]', cat: '[data-cat]', pc: '[data-pk]' };
    const nettoyer = () => root.querySelectorAll('.tf-drop-av,.tf-drop-ap').forEach(x => x.classList.remove('tf-drop-av', 'tf-drop-ap'));
    const apres = (el, ev, horiz) => { const r = el.getBoundingClientRect(); return horiz ? ev.clientX > r.left + r.width / 2 : ev.clientY > r.top + r.height / 2; };
    Object.entries(cibles).forEach(([type, sel]) => root.querySelectorAll(sel).forEach(el => {
      el.addEventListener('dragover', ev => { if (!glisse || glisse.type !== type) return; ev.preventDefault(); nettoyer(); el.classList.add(apres(el, ev, type === 'acc') ? 'tf-drop-ap' : 'tf-drop-av'); });
      el.addEventListener('dragleave', () => el.classList.remove('tf-drop-av', 'tf-drop-ap'));
      el.addEventListener('drop', ev => { if (!glisse || glisse.type !== type) return; ev.preventDefault(); ev.stopPropagation(); nettoyer();
        const ap = apres(el, ev, type === 'acc'), g = glisse; glisse = null;
        if (type === 'acc') { const L = D.accessoires, i = L.findIndex(a => a.nom === g.k); if (i < 0 || el.dataset.acc === g.k) return; const [x] = L.splice(i, 1);
          x.groupe = el.dataset.grp || x.groupe; let j = L.findIndex(a => a.nom === el.dataset.acc); L.splice(j + (ap ? 1 : 0), 0, x); fini(sauverAcc); }
        else if (type === 'cat') { const C = listeCats(), i = C.indexOf(g.k); if (i < 0 || el.dataset.cat === g.k) return; C.splice(i, 1); const j = C.indexOf(el.dataset.cat); C.splice(j + (ap ? 1 : 0), 0, g.k); regrouperCats(C); fini(sauverPc); }
        else { const L = D.pieces, i = L.findIndex(p => p.ref === g.k); if (i < 0 || el.dataset.pk === g.k) return; const [x] = L.splice(i, 1);
          x.categorie = el.dataset.pcat || x.categorie; const j = L.findIndex(p => p.ref === el.dataset.pk); L.splice(j + (ap ? 1 : 0), 0, x); regrouperCats(listeCats()); fini(sauverPc); } }); }));
    root.addEventListener('dragend', () => { glisse = null; nettoyer(); });
    // Tri alphabétique
    root.querySelectorAll('[data-az]').forEach(b => b.addEventListener('click', () => {
      const cmp = (a, b) => String(a).localeCompare(String(b), 'fr', { sensitivity: 'base', numeric: true });
      if (b.dataset.az === 'acc') { D.accessoires.sort((a, b) => cmp(a.nom, b.nom)); fini(sauverAcc); }
      else { const C = listeCats().sort(cmp); D.pieces.sort((a, b) => C.indexOf(a.categorie) - C.indexOf(b.categorie) || cmp(a.designation, b.designation)); fini(sauverPc); } }));
  }
  root.querySelectorAll('[data-cond]').forEach(b => b.addEventListener('click', () => hooks.editerConditions(D)));
  root.querySelectorAll('[data-suppr-art]').forEach(b => b.addEventListener('click', () => hooks.supprimerArticle(b.dataset.supprArt, b.dataset.ref, b.dataset.des)));
  root.querySelectorAll('[data-imgm]').forEach(b => b.addEventListener('click', async ev => { ev.stopPropagation();
    const m = (D.modeles || []).find(x => x.code === b.dataset.imgm); if (!m) return;
    try { const r = await hooks.choisirImage(m.ref, { cible: 'fauteuil', code: m.code, eclate_id: m.eclate ? m.eclate.id : null, titre: m.nom }); if (r) { m.photo = r; render(root, D, hooks); } } catch (_) {} }));
  root.querySelectorAll('[data-imga]').forEach(b => b.addEventListener('click', async ev => { ev.stopPropagation();
    const a = (D.accessoires || []).find(x => x.nom === b.dataset.imga); if (!a) return;
    try { const r = await hooks.choisirImage(((a.variantes || [])[0] || {}).ref || a.nom, { cible: 'accessoire', nom: a.nom }); if (r) { a.photo = r; render(root, D, hooks); } } catch (_) {} }));
  root.querySelectorAll('[data-img]').forEach(b => b.addEventListener('click', async () => {
    try { const r = await hooks.choisirImage(b.dataset.img); if (r) { majPhoto(D, b.dataset.img, r); delete vgCache[nRef(b.dataset.img)]; render(root, D, hooks); } } catch (_) {}
  }));
  if (hooks.apresRendu) hooks.apresRendu();
}

// Tailles d'assise proposées : « De série 45 cm — Possibilités 48 - 50 - 55 cm » → [45, 48, 50, 55]
function taillesModele(m){
  if (Array.isArray(m.tailles) && m.tailles.length) return [...m.tailles].map(Number).sort((a, b) => a - b);
  const L = Array.isArray(m.caracteristiques) ? m.caracteristiques : [];
  const x = L.find(([k]) => /largeur d.assise/i.test(String(k)));
  let t = x ? (String(x[1]).match(/\b(3[6-9]|[4-6]\d)\b/g) || []).map(Number) : [];
  if (/réglable de/i.test(x ? x[1] : '')) t = [];        // assise réglable (K) : pas de tailles
  const cfg = (m.configs || []).flatMap(c => Object.keys(c.suede_tailles || {}).map(Number));
  return [...new Set(t.concat(t.length ? [] : cfg))].sort((a, b) => a - b);
}
// Caractéristiques mises en avant sur la carte d'un fauteuil (4 à 6 valeurs clés)
function specsCles(car){
  const L = Array.isArray(car) ? car : [], out = [];
  const pick = (re, lib) => { const x = L.find(([k]) => re.test(String(k))); if (x && out.length < 6 && !out.some(o => o[0] === lib)) out.push([lib, String(x[1]).replace(/\s*—\s*Possibilités.*$/, '').replace(/^De série\s*/i, '').replace(/^Max\s*/i, '').replace(/\s*si 3[èe]me batterie( ajoutée)?/i, ' (3e batt.)')]); };
  pick(/poids avec batter|poids total/i, 'Poids total');
  pick(/autonomie/i, 'Autonomie');
  pick(/poids utilisateur|charge max/i, 'Utilisateur max');
  pick(/^vitesse/i, 'Vitesse');
  return out;
}
function majPhoto(D, ref, src){ const r = nRef(ref); (D.pieces || []).forEach(p => { if (nRef(p.ref) === r) { p.photo = src; delete p.img; } }); }
// Mise à jour locale d'un prix (même règle que le serveur : toutes les lignes portant la référence)
function majLocal(D, ref, champ, val){
  const r = nRef(ref);
  (D.modeles || []).forEach(m => (m.configs || []).forEach(c => { if (nRef(c.ref) === r) c[champ === 'ht' ? 'prix_ht' : (m.lpp ? 'plv' : 'prix_public')] = val; }));
  (D.accessoires || []).forEach(a => (a.variantes || []).forEach(v => { if (nRef(v.ref) === r) v[champ === 'ht' ? 'prix_ht' : 'prix_public'] = val; }));
  (D.pieces || []).forEach(p => { if (nRef(p.ref) === r) p[champ === 'ht' ? 'prix_ht' : 'prix_ttc'] = val; });
}
// Choix d'un emplacement quand une pièce figure sur plusieurs éclatés : modèle filtré d'abord
function emplacementPrefere(locs, code){
  if (!locs || !locs.length) return null;
  if (code) { const re = new RegExp('\\b' + code + '$', 'i'); const l = locs.find(x => re.test(String(x.modele || '').trim())); if (l) return l; }
  return locs[0];
}
window.TarifUI = { render, emplacementPrefere, eur, e_, nRef };
})();
