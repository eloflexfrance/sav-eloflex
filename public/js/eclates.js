// public/js/eclates.js — Éclatés interactifs (schémas de pièces détachées)
// Vue « Éclatés » : liste des modèles, visionneuse (zoom, bulles cliquables, nomenclature liée au
// catalogue pièces) et mode édition (textes, références, quantités, bulles).
(function(){
'use strict';

// ── État ────────────────────────────────────────────────────────────
const E = window._ECL = window._ECL || { modeleId: null, data: null, vueId: null, sel: null, selN: [], edit: false, lang: null, svgCache: {} };
let vb = null, fit = null, svg = null, back = null, addMode = null;
const $ = id => document.getElementById(id);
const e_ = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const normRef = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ── Textes FR / EN (langue de l'éclaté, indépendante du reste de l'appli) ──
const TX = {
  fr: { list:'Éclatés', back:'Tous les éclatés', search:'Rechercher une pièce ou une référence…', copy:'Copier', copied:'Copié ✓', qty:'Qté',
    detail:'Voir le détail →', posOn:(p,n)=>`Repère ${p} sur « ${n} » →`, notMarked:'Non repéré sur ce schéma', dup:'Repère en double dans le document',
    sold:'Vendu séparément', cables:'Câbles (sans repère)', subasm:'Sous-ensemble réf. ', marks:'repères', page:'page',
    noLine:'Aucune ligne dans la nomenclature', none:'Aucun résultat', posShort:'repère', horscat:'Absent du catalogue', stock:'Stock',
    ocr:'Schéma en image : repères détectés automatiquement, certains peuvent manquer', fiche:'Fiche article', creer:"Créer l'article",
    foot:'Survole un repère ou une ligne. Clic = sélectionner. Molette / pincement = zoom, glisser = déplacer.',
    edit:'Modifier', editOn:'Mode édition', addLine:'Ajouter une ligne', addBulle:'Ajouter une bulle', editView:'Renommer la vue',
    editFoot:'Mode édition : clic sur une bulle pour la renuméroter ou la supprimer ; crayon sur une ligne pour la modifier.' },
  en: { list:'Exploded views', back:'All exploded views', search:'Search a part or a reference…', copy:'Copy', copied:'Copied ✓', qty:'Qty',
    detail:'View detail →', posOn:(p,n)=>`Callout ${p} on “${n}” →`, notMarked:'No callout on this drawing', dup:'Duplicate callout in document',
    sold:'Sold separately', cables:'Cables (no callout)', subasm:'Sub-assembly ref. ', marks:'callouts', page:'page',
    noLine:'No line in the parts list', none:'No results', posShort:'callout', horscat:'Not in catalogue', stock:'Stock',
    ocr:'Raster drawing: callouts detected automatically, some may be missing', fiche:'Part record', creer:'Create part',
    foot:'Hover a callout or a line. Click = select. Wheel / pinch = zoom, drag = pan.',
    edit:'Edit', editOn:'Edit mode', addLine:'Add a line', addBulle:'Add a callout', editView:'Rename view',
    editFoot:'Edit mode: click a callout to renumber or delete it; pencil on a line to edit it.' },
  sv: { list:'Sprängskisser', back:'Alla sprängskisser', search:'Sök en del eller ett artikelnummer…', copy:'Kopiera', copied:'Kopierat ✓', qty:'Antal',
    detail:'Visa detalj →', posOn:(p,n)=>`Position ${p} på ”${n}” →`, notMarked:'Ingen position på denna ritning', dup:'Dubbel position i dokumentet',
    sold:'Säljs separat', cables:'Kablar (utan position)', subasm:'Delenhet art.nr ', marks:'positioner', page:'sida',
    noLine:'Ingen rad i reservdelslistan', none:'Inga resultat', posShort:'position', horscat:'Saknas i katalogen', stock:'Lager',
    ocr:'Rasterritning: positioner identifierade automatiskt, vissa kan saknas', fiche:'Artikelkort', creer:'Skapa artikel',
    foot:'För muspekaren över en position eller rad. Klick = välj. Hjul / nyp = zooma, dra = flytta.',
    edit:'Redigera', editOn:'Redigeringsläge', addLine:'Lägg till rad', addBulle:'Lägg till position', editView:'Byt namn på vy',
    editFoot:'Redigeringsläge: klicka på en position för att numrera om eller ta bort den.' }
};
// Libellés de l'interface éclatés en anglais (comptes en anglais)
if (typeof EN_STR !== 'undefined') Object.assign(EN_STR, {
  "Photos": "Photos",
  "Ajouter des photos": "Add photos",
  "Photos de la pièce ou de la zone concernée (facultatif) : utile quand la pièce n’est pas vendue séparément ou difficile à identifier.": "Photos of the part or the area concerned (optional): useful when the part is not sold separately or is hard to identify.",
  "Retirer la photo": "Remove photo",
  "photos maximum.": "photos maximum.",
  "Impossible de lire cette image :": "Unable to read this image:",
  "Préparation des photos…": "Preparing photos…",
  "Ajoutez au moins une pièce, une photo ou décrivez votre besoin dans « Informations complémentaires ».": "Add at least one part, a photo, or describe your need under “Additional information”.",

  'Éclatés': 'Exploded views', 'Éclaté': 'Exploded view', 'Référence (tous modèles)…': 'Part number (all models)…',
  'vues': 'views', 'lignes': 'lines', 'PDF éclaté': 'PDF', 'Site web': 'Website', 'Notice': 'User manual', 'Fiche technique': 'Technical data',
  'Liens': 'Links', 'Télécharger la fiche éclaté (PDF français ou anglais)': 'Download the exploded view (PDF in English, Swedish or French)',
  'Télécharger l’éclaté en PDF': 'Download the exploded view as PDF', 'Langue': 'Language', 'Contenu': 'Content',
  'Toutes les vues du modèle': 'All views of the model', 'Vue affichée uniquement': 'Current view only', 'Télécharger': 'Download',
  'Préparation': 'Preparing', 'Aucun éclaté importé pour le moment.': 'No exploded view yet.', 'Repère': 'Callout', 'Dessin illisible': 'Unreadable drawing',
  'Modifier les liens (site, notice, fiche technique)': 'Edit links (website, user manual, technical data)', 'Page du fauteuil sur le site': 'Wheelchair page on the website',
  'Notice d’utilisation (PDF)': 'User manual (PDF)', 'Fiche technique (PDF)': 'Technical data (PDF)', 'Liens enregistrés': 'Links saved',
  'comptes en anglais / suédois': 'English / Swedish accounts', 'Changer la photo': 'Change photo', 'Photo': 'Photo', 'Photo enregistrée': 'Photo saved',
  'Laisser un champ vide pour retirer le lien. Les documents sont sur': 'Leave a field empty to remove the link. Documents are on',
  "Adresse de la page du fauteuil sur le site web (laisser vide pour retirer le lien) :": "Address of the wheelchair page on the website (leave empty to remove the link):",
  "Lien enregistré": "Link saved",
  "Lecture du fichier impossible": "Unable to read the file",
  "caractéristiques": "specifications",
  "Spécifications techniques": "Technical specifications",
  "Envoyer par e-mail tous les éclatés en PDF": "E-mail all exploded views as PDF",
  "Envoyer des éclatés par e-mail": "E-mail exploded views",
  "Importer des éclatés": "Import exploded views",
  "Éclaté bientôt disponible": "Exploded view coming soon",
  "Caractéristiques techniques": "Technical specifications",
  "Caractéristiques": "Specifications",
  "Utilisez « Importer des éclatés » avec les fichiers .json fournis.": "Use “Import exploded views” with the supplied .json files.",
  "L’éclaté de ce modèle sera bientôt disponible.": "The exploded view of this model will be available soon.",
  "Supprimer l’éclaté": "Delete the exploded view",
  "repère": "callout",
  "Le remplacer ? (les modifications faites dans l’appli sur ce modèle seront perdues)": "Replace it? (changes made in the app on this model will be lost)",
  "Erreurs :": "Errors:",
  "éclaté(s) importé(s)": "exploded view(s) imported",
  "Cliquez à l’endroit de la nouvelle bulle (Échap pour annuler)": "Click where the new callout goes (Esc to cancel)",
  "Prix public conseillé TTC": "Recommended retail price incl. VAT",
  "Ajouter à la demande de devis": "Add to the quote request",
  "Ajouter au devis": "Add to quote",
  "Ajouté": "Added",
  "Modifier la ligne": "Edit line",
  "Nouvelle ligne": "New line",
  "Repère(s)": "Callout(s)",
  "Désignation anglaise (document)": "English description (document)",
  "Désignation française (laisser vide pour utiliser le catalogue)": "French description (leave empty to use the catalogue)",
  "Catalogue": "Catalogue",
  "Dernière modification": "Last modified",
  "Supprimer cette ligne ?": "Delete this line?",
  "Nom français (laisser vide pour utiliser le catalogue)": "French name (leave empty to use the catalogue)",
  "Nom anglais": "English name",
  "Référence du sous-ensemble": "Sub-assembly part number",
  "Numéro de la bulle (laisser vide pour la supprimer) :": "Callout number (leave empty to delete it):",
  "Supprimer cette bulle ?": "Delete this callout?",
  "Bulle enregistrée": "Callout saved",
  "Numéro de la nouvelle bulle :": "New callout number:",
  "Cliquez maintenant sur la pièce pour tracer le trait (Échap = sans trait)": "Now click the part to draw the leader line (Esc = no line)",
  "Bulle ajoutée": "Callout added",
  "Adresse e-mail du destinataire": "Recipient e-mail address",
  "Fiches à joindre (PDF en français)": "Sheets to attach (PDF in French)",
  "Tout cocher": "Select all",
  "Tout décocher": "Unselect all",
  "copie à": "copy to",
  "PDF sélectionné(s)": "PDF selected",
  "Cochez au moins une fiche": "Select at least one sheet",
  "Préparation des PDF": "Preparing PDFs",
  "Envoi de l’e-mail": "Sending the e-mail",
  "Éclatés envoyés à": "Exploded views sent to",
  "e-mails": "e-mails",
  "Demande de devis de pièces détachées": "Spare parts quote request",
  "Demande de devis": "Quote request",
  "ajouté à la demande de devis": "added to the quote request",
  "Demande de devis — pièces détachées": "Quote request — spare parts",
  "Ouvrez un éclaté et cliquez sur « Ajouter au devis » à côté des pièces souhaitées. Vous pouvez aussi ajouter une pièce que vous ne trouvez pas, ou simplement décrire votre besoin dans « Informations complémentaires ».": "Open an exploded view and click “Add to quote” next to the parts you need. You can also add a part you cannot find, or simply describe your need under “Additional information”.",
  "Ajouter une pièce non trouvée dans les éclatés": "Add a part not found in the exploded views",
  "Informations complémentaires": "Additional information",
  "Tout ce qui peut nous aider : n° de série du fauteuil, description d’une pièce introuvable, urgence, contraintes de livraison, question…": "Anything that helps us: wheelchair serial number, description of a part you cannot find, urgency, delivery constraints, question…",
  "Votre référence": "Your reference",
  "ex. n° de dossier patient, n° interne…": "e.g. patient file no., internal no.…",
  "Montants indicatifs, tarifs distributeur HT en vigueur, hors frais de port. Eloflex vous adresse le devis définitif (frais de port et délai compris).": "Indicative amounts, current dealer prices excl. VAT, excluding shipping. Eloflex will send you the final quote (shipping and lead time included).",
  "Eloflex vous adresse le devis : prix, frais de port et délai de livraison.": "Eloflex will send you the quote: prices, shipping costs and delivery time.",
  "Vider": "Empty",
  "Continuer mes recherches": "Continue browsing",
  "Télécharger le PDF": "Download PDF",
  "Envoyer la demande de devis à Eloflex": "Send the quote request to Eloflex",
  "PU HT": "Unit price excl. VAT",
  "Réf. (si connue)": "Part no. (if known)",
  "Description de la pièce, modèle du fauteuil…": "Part description, wheelchair model…",
  "sur devis": "on quote",
  "Retirer": "Remove",
  "Les prix et les frais de port vous seront communiqués dans le devis Eloflex.": "Prices and shipping costs will be given in the Eloflex quote.",
  "Total TTC": "Total incl. VAT",
  "pièce(s) hors tarif : prix communiqué dans le devis": "part(s) without a listed price: price given in the quote",
  "Hors frais de port (ajoutés dans le devis)": "Excluding shipping (added in the quote)",
  "Vider la demande de devis ?": "Empty the quote request?",
  "Ajoutez au moins une pièce ou décrivez votre besoin dans « Informations complémentaires ».": "Add at least one part or describe your need under “Additional information”.",
  "Envoi…": "Sending…",
  "Demande de devis envoyée": "Quote request sent",
  "Merci ! Votre demande de devis": "Thank you! Your quote request",
  "a bien été transmise à Eloflex. Vous en recevez une copie par e-mail et le PDF vient d’être téléchargé.": "has been sent to Eloflex. You will receive a copy by e-mail and the PDF has just been downloaded.",
  "Notre équipe vous adresse très prochainement le devis, frais de port et délai de livraison compris.": "Our team will send you the quote shortly, including shipping costs and delivery time.",
  "Référence": "Part number",
  "Désignation": "Description",
  "Qté": "Qty",
  "Total HT": "Total excl. VAT",
  "TVA": "VAT",
  "Fermer": "Close",
  "Source": "Source",
  "Distributeur": "Dealer",
  "Nom du distributeur": "Dealer name",
  "Adresse de livraison": "Delivery address",
  "Vos coordonnées": "Your details",
  "Nom du magasin": "Shop name",
  "Nom Prénom": "Last name First name",
  "Adresse": "Address",
  "CP": "Postcode",
  "Ville": "City",
  "Téléphone": "Phone",
  "Mail": "E-mail",
  "Adresse de livraison différente": "Different delivery address",
  "Merci de compléter les champs obligatoires (en rouge).": "Please fill in the required fields (in red).",
  "Supprimer": "Delete",
  "Société / demandeur": "Company / requester",
  "Réf.": "Ref.",
  "Chargement…": "Loading…",
  "Erreur": "Error",
  "Bon de commande Suède": "Purchase order (Sweden)",
  "BC Suède": "PO Sweden",
  "Commander ce fauteuil": "Order this wheelchair",
  "Ajouter à un bon de commande Suède": "Add to a purchase order to Sweden",
  "Quantité": "Quantity",
  "Configuration / options / accessoires (facultatif)": "Configuration / options / accessories (optional)",
  "Nouveau bon de commande": "New purchase order",
  "Bons en attente (non envoyés)": "Pending orders (not sent yet)",
  "Aucun bon en attente.": "No pending order.",
  "Brouillon": "Draft",
  "Validée": "Approved",
  "article(s)": "item(s)",
  "Livrer à": "Deliver to",
  "Accessoires de série": "Standard accessories",
  "Gaucher": "Left handed",
  "Ajouter": "Add",
  "Annuler": "Cancel",
  "ajouté au bon": "added to order",
  "Ouvrir le bon de commande": "Open the purchase order",
  "Continuer": "Continue",
  "Ce bon était validé : il repasse en brouillon et devra être revalidé.": "This order was approved: it goes back to draft and must be approved again.",
  "livraison Paris par défaut, modifiable dans le bon": "delivery to Paris by default, can be changed in the order"
});
// Libellés suédois : traduction automatique depuis l'anglais (public/js/trad-sv.js)
const SV = s => (typeof tradSV === 'function') ? tradSV(s) : s;
// Liens du site : eloflex.fr pour l'interface en français, eloflex.se sinon (comptes suédois / anglais)
const SITE_SE = () => typeof LANG !== 'undefined' && LANG !== 'fr';
const lienM = (m, k) => SITE_SE() ? (m[k + '_se'] || '') : (m[k] || '');
const L = () => E.lang || (typeof LANG !== 'undefined' && LANG === 'en' ? 'en' : 'fr');
const T = k => (TX[L()] || TX.en)[k];
// Libellés « demande de devis » selon la langue de la visionneuse (FR / EN / SV)
const SV_UI = {
"Photos": "Foton",
"Ajouter des photos": "Lägg till foton",
"Photos de la pièce ou de la zone concernée (facultatif) : utile quand la pièce n’est pas vendue séparément ou difficile à identifier.": "Foton av delen eller det berörda området (valfritt): användbart när delen inte säljs separat eller är svår att identifiera.",
"Retirer la photo": "Ta bort fotot",
"photos maximum.": "foton max.",
"Impossible de lire cette image :": "Det går inte att läsa bilden:",
"Préparation des photos…": "Förbereder foton…",
"Ajoutez au moins une pièce, une photo ou décrivez votre besoin dans « Informations complémentaires ».": "Lägg till minst en del, ett foto eller beskriv ditt behov under ”Övrig information”.",
"Adresse de livraison": "Leveransadress",
"Vos coordonnées": "Era uppgifter",
"Nom du magasin": "Butikens namn",
"Nom Prénom": "Efternamn Förnamn",
"Adresse": "Adress",
"CP": "Postnummer",
"Ville": "Ort",
"Téléphone": "Telefon",
"Mail": "E-post",
"Adresse de livraison différente": "Annan leveransadress",
"Merci de compléter les champs obligatoires (en rouge).": "Fyll i de obligatoriska fälten (i rött).",
"Ajouter une pièce non trouvée dans les éclatés": "Lägg till en del som inte finns i sprängskisserna",
"Ajoutez au moins une pièce ou décrivez votre besoin dans « Informations complémentaires ».": "Lägg till minst en del eller beskriv ditt behov under ”Övrig information”.",
"Continuer mes recherches": "Fortsätt söka",
"Demande de devis de pièces détachées": "Offertförfrågan reservdelar",
"Demande de devis envoyée": "Offertförfrågan skickad",
"Demande de devis — pièces détachées": "Offertförfrågan — reservdelar",
"Demande de devis": "Offertförfrågan",
"Description de la pièce, modèle du fauteuil…": "Beskrivning av delen, rullstolsmodell…",
"Désignation": "Benämning",
"Eloflex vous adresse le devis : prix, frais de port et délai de livraison.": "Eloflex skickar offerten: pris, frakt och leveranstid.",
"Envoi…": "Skickar…",
"Envoyer la demande de devis à Eloflex": "Skicka offertförfrågan till Eloflex",
"Fermer": "Stäng",
"Hors frais de port (ajoutés dans le devis)": "Exkl. frakt (läggs till i offerten)",
"Informations complémentaires": "Övrig information",
"Les prix et les frais de port vous seront communiqués dans le devis Eloflex.": "Priser och frakt anges i offerten från Eloflex.",
"Merci ! Votre demande de devis": "Tack! Din offertförfrågan",
"Montants indicatifs, tarifs distributeur HT en vigueur, hors frais de port. Eloflex vous adresse le devis définitif (frais de port et délai compris).": "Vägledande belopp, gällande återförsäljarpriser exkl. moms och frakt. Eloflex skickar den slutliga offerten (inkl. frakt och leveranstid).",
"Nom du distributeur": "Återförsäljarens namn",
"Notre équipe vous adresse très prochainement le devis, frais de port et délai de livraison compris.": "Vårt team skickar snart offerten, inklusive frakt och leveranstid.",
"Ouvrez un éclaté et cliquez sur « Ajouter au devis » à côté des pièces souhaitées. Vous pouvez aussi ajouter une pièce que vous ne trouvez pas, ou simplement décrire votre besoin dans « Informations complémentaires ».": "Öppna en sprängskiss och klicka på ”Lägg till i offert” bredvid de delar du behöver. Du kan också lägga till en del du inte hittar, eller bara beskriva ditt behov under ”Övrig information”.",
"PU HT": "À-pris exkl. moms",
"Qté": "Antal",
"Retirer": "Ta bort",
"Réf. (si connue)": "Art.nr (om känt)",
"Référence": "Art.nr",
"Société / demandeur": "Företag / beställare",
"TVA": "Moms",
"Total HT": "Summa exkl. moms",
"Total TTC": "Summa inkl. moms",
"Tout ce qui peut nous aider : n° de série du fauteuil, description d’une pièce introuvable, urgence, contraintes de livraison, question…": "Allt som kan hjälpa oss: rullstolens serienummer, beskrivning av en del som saknas, brådska, leveranskrav, frågor…",
"Télécharger le PDF": "Ladda ner PDF",
"Vider la demande de devis ?": "Töm offertförfrågan?",
"Vider": "Töm",
"Votre référence": "Er referens",
"a bien été transmise à Eloflex. Vous en recevez une copie par e-mail et le PDF vient d’être téléchargé.": "har skickats till Eloflex. Du får en kopia via e-post och PDF:en har laddats ner.",
"ajouté à la demande de devis": "tillagd i offertförfrågan",
"ex. n° de dossier patient, n° interne…": "t.ex. patientärende, internt nr…",
"pièce(s) hors tarif : prix communiqué dans le devis": "del(ar) utan listpris: pris anges i offerten",
"sur devis": "enligt offert",
"Ajouter au devis": "Lägg till i offert",
"Ajouté": "Tillagd",
"Ajouter à la demande de devis": "Lägg till i offertförfrågan"
};
const TV = s => L() === 'sv' ? (SV_UI[s] || ((typeof EN_STR !== 'undefined' && EN_STR[s]) || s)) : L() === 'en' ? ((typeof EN_STR !== 'undefined' && EN_STR[s]) || TR(s)) : TR(s);
const peutModifier = () => (typeof canWrite === 'function') && canWrite('eclates');

// ── Données dérivées ────────────────────────────────────────────────
function expandPos(p){
  const out = [];
  String(p || '').split(/[,\s]+/).forEach(part => {
    if (!part) return;
    const m = part.match(/^(\d+)[-–](\d+)$/);
    if (m){ const a = +m[1], b = +m[2]; if (b > a && b - a < 60) for (let k = a; k <= b; k++) out.push(String(k)); }
    else { const n = part.replace(/[^0-9]/g, ''); if (n && /^\d+$/.test(part.replace(/[-–]$/, ''))) out.push(n); }
  });
  return out;
}
function prepare(d){
  const byVue = {};
  d.lignes.forEach(l => {
    l.nums = l.cable ? [] : expandPos(l.pos);
    l.fr = l.desc_fr || l.cat_designation || l.desc_fr_auto || l.desc_en || '';
    l.horscat = !l.cat_id && !!l.ref;
    (byVue[l.vue_id] = byVue[l.vue_id] || []).push(l);
  });
  d.vues.forEach(v => {
    v.reperes = Array.isArray(v.reperes) ? v.reperes : [];
    const all = byVue[v.id] || [];
    v.items = all.filter(l => !l.cable); v.extras = all.filter(l => l.cable);
    v.label_fr = v.nom_fr || v.assembly_designation || v.nom_en || ('Page ' + v.page);
    v.label_en = v.nom_en || v.nom_fr || ('Page ' + v.page);
    const byPos = {};
    v.items.forEach(i => (byPos[i.pos] = byPos[i.pos] || []).push(i));
    Object.values(byPos).forEach(rows => {
      if (rows.length > 1 && new Set(rows.map(r => r.ref + '|' + r.desc_en)).size > 1){
        const lr = new Set(rows.map(r => String(r.desc_en || '').toLowerCase().replace(/\b(left|right|l|r)\b/g, '').replace('&', '').trim())).size === 1;
        rows.forEach(r => r.dup = lr ? 'lr' : 'dup');
      }
    });
  });
  return d;
}
const vname = v => L() === 'fr' ? v.label_fr : L() === 'sv' ? SV(v.label_en) : v.label_en;
const label = it => L() === 'fr' ? it.fr : L() === 'sv' ? SV(it.desc_en || it.fr) : (it.desc_en || it.fr);
const cur = () => E.data && E.data.vues.find(v => v.id === E.vueId);
const assemblyView = ref => ref && E.data.vues.find(v => v.assembly_ref && normRef(v.assembly_ref) === normRef(ref));
function elsewhere(ref, vid){
  const out = [];
  E.data.vues.forEach(v => { if (v.id === vid) return;
    v.items.forEach(it => { if (normRef(it.ref) === normRef(ref) && v.reperes.some(b => !b.deleted && it.nums.includes(b.num))) out.push({ v, pos: it.pos }); }); });
  return out;
}

// ── CSS ─────────────────────────────────────────────────────────────
function cssPanier(){
  if (document.getElementById('ecl-panier-css')) return;
  const st = document.createElement('style'); st.id = 'ecl-panier-css';
  st.textContent = `.ecl-cmd{margin-top:5px;border:1px solid #1F5C8C55;background:#1F5C8C10;color:#1F5C8C;border-radius:6px;padding:3px 8px;font-size:11.5px;font-weight:600;cursor:pointer;white-space:nowrap}
    .ecl-cmd:hover{background:#1F5C8C;color:#fff}
    .ecl-pan-badge{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;border-radius:9px;background:#E1442E;color:#fff;font-size:11px;font-weight:700;padding:0 5px;margin-left:4px}
    #ecl-pan-tbl{width:100%;border-collapse:collapse;font-size:13px}
    #ecl-pan-tbl th{text-align:left;font-size:11px;text-transform:uppercase;color:var(--text3);padding:6px;border-bottom:1px solid var(--border)}
    #ecl-pan-tbl td{padding:6px;border-bottom:1px solid var(--border);vertical-align:middle}`;
  document.head.appendChild(st);
}
function css(){
  if ($('ecl-css')) return;
  const s = document.createElement('style'); s.id = 'ecl-css';
  s.textContent = `
.ecl-wrap{display:flex;flex-direction:column;height:calc(100vh - 150px);min-height:520px;border:1px solid var(--border);border-radius:var(--radius,12px);overflow:hidden;background:var(--surface,#fff)}
.ecl-tabs{display:flex;gap:6px;padding:8px 12px;border-bottom:1px solid var(--border);overflow-x:auto;flex:none}
.ecl-tabs button{flex:none;border:1px solid var(--border);background:transparent;color:var(--text2);padding:6px 12px;border-radius:999px;font-size:13px;cursor:pointer;white-space:nowrap}
.ecl-tabs button.on{background:var(--accent);border-color:var(--accent);color:#fff}
.ecl-tabs small{opacity:.7;margin-left:4px}
.ecl-main{flex:1;display:flex;min-height:0}
.ecl-viewer{flex:1;position:relative;min-width:0;background:var(--bg)}
.ecl-paper{position:absolute;inset:10px;background:#fff;border-radius:10px;box-shadow:0 1px 3px rgba(0,0,0,.08);overflow:hidden;touch-action:none;cursor:grab}
.ecl-paper.drag{cursor:grabbing}.ecl-paper.adding{cursor:crosshair}
.ecl-paper svg{width:100%;height:100%;display:block}
.ecl-tools{position:absolute;right:20px;bottom:20px;display:flex;flex-direction:column;gap:6px;z-index:5}
.ecl-tools button{width:36px;height:36px;border-radius:9px;border:1px solid var(--border);background:var(--surface,#fff);color:var(--text);font-size:17px;cursor:pointer}
.ecl-crumb{position:absolute;left:20px;top:20px;z-index:5;background:var(--surface,#fff);border:1px solid var(--border);border-radius:9px;padding:5px 10px;font-size:13px;display:none}
.ecl-crumb a{color:var(--accent);cursor:pointer;font-weight:600}
.ecl-hint{position:absolute;left:50%;top:18px;transform:translateX(-50%);z-index:6;background:var(--accent);color:#fff;border-radius:9px;padding:6px 12px;font-size:13px;display:none}
.ecl-aside{width:410px;flex:none;border-left:1px solid var(--border);display:flex;flex-direction:column;min-height:0}
.ecl-ahead{padding:12px 14px 8px;border-bottom:1px solid var(--border)}
.ecl-ahead h3{margin:0;font-size:15px;display:flex;gap:8px;align-items:center}
.ecl-ahead p{margin:2px 0 0;color:var(--text3);font-size:12px}
.ecl-list{overflow:auto;flex:1}
.ecl-row{display:grid;grid-template-columns:auto 1fr auto;gap:10px;align-items:start;padding:8px 14px;border-bottom:1px solid var(--border);cursor:pointer}
.ecl-row:hover{background:var(--bg)}
.ecl-row.on{background:rgba(232,89,12,.12)}
.ecl-pos{min-width:28px;height:28px;border-radius:14px;border:1.5px solid var(--text2);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;color:var(--text2);padding:0 5px}
.ecl-pos.multi{font-size:10.5px;height:auto;min-height:28px;line-height:1.2;text-align:center;max-width:70px}
.ecl-row.on .ecl-pos{border-color:#e8590c;background:#e8590c;color:#fff}
.ecl-pos.none{border-style:dashed;opacity:.55}
.ecl-nm{font-weight:600;font-size:13.5px}
.ecl-en{color:var(--text3);font-size:12px}
.ecl-ref{font:12px ui-monospace,Menlo,Consolas,monospace;color:var(--text2);display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:3px}
.ecl-ref button,.ecl-mini{border:1px solid var(--border);background:transparent;color:var(--text2);border-radius:6px;font-size:11px;padding:1px 6px;cursor:pointer}
.ecl-right{text-align:right;font-size:12px;color:var(--text3);white-space:nowrap;padding-top:3px}
.ecl-stock{display:inline-block;margin-top:3px;font-size:11px;padding:1px 6px;border-radius:999px;background:rgba(22,163,74,.12);color:#15803d;font-weight:600}
.ecl-stock.bas{background:rgba(217,119,6,.14);color:#b45309}.ecl-stock.zero{background:rgba(220,38,38,.12);color:#b91c1c}
.ecl-tag{display:inline-block;font-size:11px;padding:1px 7px;border-radius:999px;background:var(--accent-soft,rgba(22,163,74,.12));color:var(--accent);margin:4px 4px 0 0;cursor:pointer;font-weight:600}
.ecl-tag.warn{background:rgba(232,89,12,.14);color:#c2410c;cursor:default}
.ecl-tag.btn{background:transparent;border:1px solid var(--border);color:var(--text2)}
.ecl-sect{padding:9px 14px 5px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--text3);font-weight:700;border-bottom:1px solid var(--border)}
.ecl-foot{padding:8px 14px;border-top:1px solid var(--border);font-size:11.5px;color:var(--text3)}
.ecl-tip{position:fixed;z-index:3000;pointer-events:none;background:var(--surface,#fff);color:var(--text);border:1px solid var(--border);border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.18);padding:9px 11px;max-width:300px;display:none;font-size:13px}
.ecl-seg{display:flex;border:1px solid var(--border);border-radius:8px;overflow:hidden}
.ecl-seg button{border:none;background:transparent;color:var(--text2);padding:6px 10px;font-size:12px;cursor:pointer}
.ecl-seg button.on{background:var(--accent);color:#fff}
.ecl-res{position:absolute;top:calc(100% + 4px);left:0;right:0;background:var(--surface,#fff);border:1px solid var(--border);border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.15);max-height:360px;overflow:auto;z-index:60;display:none}
.ecl-res div{padding:7px 11px;cursor:pointer;border-bottom:1px solid var(--border);font-size:13px}
.ecl-res div.on,.ecl-res div:hover{background:var(--bg)}
.ecl-edit-on .ecl-row .ecl-pen{display:inline-flex}
.ecl-pen{display:none}
#ecl-ov .hs{cursor:pointer}
#ecl-ov .ring{fill:transparent;stroke:transparent;stroke-width:1.6;pointer-events:all}
#ecl-ov .hs:hover .ring,#ecl-ov .hs.on .ring{fill:transparent;stroke:#e8590c;stroke-width:2.2}
#ecl-ov .lead{stroke:#e8590c;stroke-width:1.4;opacity:0;pointer-events:none}
#ecl-ov .dot{fill:#e8590c;opacity:0;pointer-events:none}
#ecl-ov .halo{fill:none;stroke:#e8590c;stroke-width:1.2;opacity:0;pointer-events:none}
#ecl-ov .lead.on{opacity:.95}#ecl-ov .dot.on{opacity:1}
@keyframes eclpulse{0%{r:3;opacity:.9}100%{r:16;opacity:0}}
#ecl-ov .halo.on{opacity:1;animation:eclpulse 1.2s ease-out infinite}
.ecl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px;align-items:stretch}
.ecl-grid>.ecl-card{min-width:0;box-sizing:border-box}
.ecl-card{border:1px solid var(--border);border-radius:12px;padding:14px;cursor:pointer;background:var(--surface,#fff)}
.ecl-card:hover{border-color:var(--accent)}
.ecl-card .ecl-photo{height:170px;margin:-14px -14px 10px;border-radius:12px 12px 0 0;background:#fff;display:flex;align-items:center;justify-content:center;overflow:hidden;border-bottom:1px solid var(--border);position:relative}
.ecl-card .ecl-photo img{max-width:100%;max-height:100%;object-fit:contain}
.ecl-card .ecl-photo.vide{color:var(--text3);font-size:40px}
.ecl-card .ecl-photo .ecl-phbtn{position:absolute;right:6px;bottom:6px;background:rgba(0,0,0,.55);color:#fff;border-radius:6px;padding:3px 7px;font-size:12px;opacity:0;transition:opacity .15s}
.ecl-card:hover .ecl-photo .ecl-phbtn{opacity:1}
.ecl-acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.ecl-act{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--border);background:var(--surface,#fff);color:var(--accent);border-radius:7px;font-size:12px;padding:3px 8px;cursor:pointer;text-decoration:none;white-space:nowrap}
.ecl-act:hover{background:rgba(46,124,246,.10)}
.ecl-act.pdf{color:#b42318}
.ecl-card b{font-size:15px}.ecl-card small{display:block;color:var(--text3);margin-top:3px}
@media (max-width:900px){.ecl-main{flex-direction:column}.ecl-viewer{height:55vh;flex:none}.ecl-aside{width:auto;border-left:none;border-top:1px solid var(--border);flex:1}.ecl-wrap{height:auto}}
`;
  document.head.appendChild(s);
}

// ── Point d'entrée (appelé par render() de app.js) ─────────────────
async function renderEclates(ttl, c, a){
  css();
  if (E.bcSuede === undefined) {
    E.bcSuede = false;
    if (!estDistrib()) { try { const r = await API.get('/eclates-bc-suede'); E.bcSuede = !!r.autorise; E.bcAdmin = !!r.admin; E.bcCfg = r.modeles || {}; } catch (_) { E.bcSuede = false; } }
  }
  if (!E.modeleId) return renderListe(ttl, c, a);
  try {
    if (!E.data || E.data.id !== E.modeleId) E.data = prepare(await API.get(`/eclates/${E.modeleId}`));
  } catch (err) { E.modeleId = null; E.data = null; return renderListe(ttl, c, a); }
  if (!E.vueId || !E.data.vues.find(v => v.id === E.vueId)) E.vueId = E.data.vues[0] && E.data.vues[0].id;
  renderViewer(ttl, c, a);
}
window.renderEclates = renderEclates;

// Lien vers la page du fauteuil sur le site web (vide = aucun lien)
async function modifierLien(id, actuel){
  const u = prompt(TR('Adresse de la page du fauteuil sur le site web (laisser vide pour retirer le lien) :'), actuel || 'https://eloflex.fr/produits/');
  if (u === null) return false;
  try { await API.put(`/eclates/${id}/lien`, { lien_web: u.trim() }); if (typeof toast === 'function') toast(TR('Lien enregistré'), 'ti-check', 'var(--success)'); return true; }
  catch (err) { if (typeof toast === 'function') toast('Erreur : ' + err.message, 'ti-alert-circle', 'var(--danger)'); return false; }
}

// Liens d'un modèle : page du site, notice d'utilisation, fiche technique
function modifierLiens(m, apres){
  showModal(`<div class="modal-header"><i class="ti ti-link" style="color:var(--accent)"></i><h2>${TR('Liens')} — ${e_(m.nom)}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-group"><label class="form-label"><i class="ti ti-world"></i> ${TR('Page du fauteuil sur le site')}</label><input class="form-input" id="ecl-l-web" placeholder="https://eloflex.fr/produits/…" value="${e_(m.lien_web || '')}"></div>
      <div class="form-group"><label class="form-label"><i class="ti ti-book"></i> ${TR('Notice d’utilisation (PDF)')}</label><input class="form-input" id="ecl-l-notice" placeholder="https://eloflex.fr/media/…pdf" value="${e_(m.lien_notice || '')}"></div>
      <div class="form-group"><label class="form-label"><i class="ti ti-file-description"></i> ${TR('Fiche technique (PDF)')}</label><input class="form-input" id="ecl-l-fiche" placeholder="https://eloflex.fr/media/…pdf" value="${e_(m.lien_fiche || '')}"></div>
      <div style="font-weight:700;font-size:13px;margin:14px 0 6px;color:var(--text2)">🇸🇪 eloflex.se <span style="font-weight:400;color:var(--text3)">(${TR('comptes en anglais / suédois')})</span></div>
      <div class="form-group"><label class="form-label"><i class="ti ti-world"></i> ${TR('Page du fauteuil sur le site')} (.se)</label><input class="form-input" id="ecl-l-web-se" placeholder="https://eloflex.se/produkter/…" value="${e_(m.lien_web_se || '')}"></div>
      <div class="form-group"><label class="form-label"><i class="ti ti-book"></i> ${TR('Notice d’utilisation (PDF)')} (.se)</label><input class="form-input" id="ecl-l-notice-se" placeholder="https://eloflex.se/media/…pdf" value="${e_(m.lien_notice_se || '')}"></div>
      <div class="form-group"><label class="form-label"><i class="ti ti-file-description"></i> ${TR('Fiche technique')} (.se)</label><input class="form-input" id="ecl-l-fiche-se" placeholder="https://eloflex.se/produkter/…/#tab1Panel1" value="${e_(m.lien_fiche_se || '')}"></div>
      <div style="font-size:12px;color:var(--text3)">${TR('Laisser un champ vide pour retirer le lien. Les documents sont sur')} <a href="https://eloflex.fr/info/ressources/" target="_blank" rel="noopener">eloflex.fr/info/ressources</a> · <a href="https://eloflex.se/info/resurser/" target="_blank" rel="noopener">eloflex.se/info/resurser</a>.</div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Annuler')}</button><button class="btn primary" id="ecl-l-ok"><i class="ti ti-check"></i> ${TR('Enregistrer')}</button></div>`);
  $('ecl-l-ok').onclick = async () => {
    try {
      const r = await API.put(`/eclates/${m.id}/lien`, { lien_web: $('ecl-l-web').value.trim(), lien_notice: $('ecl-l-notice').value.trim(), lien_fiche: $('ecl-l-fiche').value.trim(),
        lien_web_se: $('ecl-l-web-se').value.trim(), lien_notice_se: $('ecl-l-notice-se').value.trim(), lien_fiche_se: $('ecl-l-fiche-se').value.trim() });
      Object.assign(m, r); closeModal();
      if (typeof toast === 'function') toast(TR('Liens enregistrés'), 'ti-check', 'var(--success)');
      apres && apres(r);
    } catch (err) { if (typeof toast === 'function') toast('Erreur : ' + err.message, 'ti-alert-circle', 'var(--danger)'); }
  };
}

// Redimensionne une photo (côté max) et la renvoie en JPEG data-URL
function photoReduite(file, max){
  return new Promise((ok, ko) => {
    const fr = new FileReader();
    fr.onerror = () => ko(new Error(TR('Lecture du fichier impossible')));
    fr.onload = () => { const img = new Image(); img.onerror = () => ko(new Error(TR('Image illisible')));
      img.onload = () => { const k = Math.min(1, max / Math.max(img.width, img.height));
        const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
        const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
        ok(cv.toDataURL('image/jpeg', 0.85)); };
      img.src = fr.result; };
    fr.readAsDataURL(file);
  });
}

// ── Liste des modèles ──────────────────────────────────────────────
// Grille des modèles : toutes les cartes ont la même largeur sur toutes les lignes, et la grille occupe
// toute la largeur. Le nombre de colonnes est choisi pour répartir les modèles le plus également possible
// (ex. 16 modèles → 2 × 8 ; 17 modèles → 9 + 8, la dernière case de la 2ᵉ ligne restant vide).
const LARGEUR_MIN_CARTE = 200, ECART = 12;
function grilleEquilibree(g){
  if (!g) return;
  const placer = () => {
    const cartes = [...g.children].filter(x => x.classList.contains('ecl-card'));
    const n = cartes.length, W = g.clientWidth; if (!n || !W) return;
    const maxCols = Math.max(1, Math.floor((W + ECART) / (LARGEUR_MIN_CARTE + ECART)));
    const lignes = Math.ceil(n / maxCols);
    const cols = Math.ceil(n / lignes);
    g.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    cartes.forEach(c => { c.style.width = ''; });
  };
  placer();
  if (window.ResizeObserver) { if (g._ro) g._ro.disconnect(); g._ro = new ResizeObserver(() => placer()); g._ro.observe(g); }
  else window.addEventListener('resize', placer);
}
// Fiche « Caractéristiques » d'un modèle (ex. Eloflex L2, en attendant son éclaté)
function ficheCaracteristiques(m){
  let k = m.caracteristiques; if (typeof k === 'string') { try { k = JSON.parse(k); } catch (_) { k = null; } }
  if (!k) return;
  const src = k.source || lienM(m, 'lien_web') || m.lien_web_se || '';
  showModal(`<div class="modal-header"><i class="ti ti-wheelchair" style="color:var(--accent)"></i><h2>${e_(k.titre || m.nom)} — ${TR('caractéristiques')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div style="display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap">
        <img src="/api/eclates/${m.id}/photo?v=${encodeURIComponent(m.updated_at || '')}" alt="" style="width:220px;max-width:100%;border-radius:12px;background:#fff;object-fit:contain" onerror="this.remove()">
        <div style="flex:1;min-width:260px">
          ${k.description ? `<p style="font-size:14px;line-height:1.6;margin-top:0;white-space:pre-line">${e_(k.description)}</p>` : ''}
          ${(k.points || []).length ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin:8px 0">${k.points.map(x => `<span class="badge" style="background:var(--accent-soft,rgba(31,92,140,.1));color:var(--accent);font-size:12px"><i class="ti ti-check" style="font-size:12px"></i> ${e_(x)}</span>`).join('')}</div>` : ''}
        </div>
      </div>
      ${(k.notes || []).length ? `<div style="font-size:11.5px;color:var(--text3);margin-top:4px">${k.notes.map(e_).join(' · ')}</div>` : ''}
      ${(k.fonctions || []).length ? `<div style="margin-top:14px">${k.fonctions.map(f => `<div style="margin-bottom:9px"><b style="font-size:12.5px;text-transform:uppercase;letter-spacing:.03em;color:var(--accent)">${e_(f[0])}</b><div style="font-size:13px;color:var(--text2)">${e_(f[1])}</div></div>`).join('')}</div>` : ''}
      ${(k.specs || []).length ? `<div class="section-title" style="margin-top:14px"><i class="ti ti-list-details"></i>${TR('Spécifications techniques')}</div>
        <table style="width:100%;border-collapse:collapse;font-size:13.5px">${k.specs.map((r, i) => `<tr style="${i % 2 ? '' : 'background:var(--bg)'}"><td style="padding:6px 10px;color:var(--text2);width:42%">${e_(r[0])}</td><td style="padding:6px 10px;font-weight:600">${e_(r[1])}</td></tr>`).join('')}</table>` : ''}
      ${k.source_specs ? `<p style="font-size:12px;color:var(--text3);margin:8px 0 0">${e_(k.source_specs)}</p>` : ''}
      ${src ? `<p style="font-size:12px;color:var(--text3);margin-top:12px">${TR('Source')} : <a href="${e_(src)}" target="_blank" rel="noopener">${e_(src.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a></p>` : ''}
    </div>
    <div class="modal-footer"><button class="btn primary" onclick="closeModal()">${TR('Fermer')}</button></div>`);
  const md = document.querySelector('#modal-area .modal'); if (md) md.style.maxWidth = '820px';
}
async function renderListe(ttl, c, a){
  ttl.textContent = TR('Éclatés');
  const admin = typeof isAdmin === 'function' && isAdmin();
  a.innerHTML = `<div style="display:flex;gap:8px;align-items:center">
    <div style="position:relative"><input id="ecl-gsearch" class="search-bar" placeholder="${TR('Référence (tous modèles)…')}" style="max-width:260px"><div class="ecl-res" id="ecl-gres"></div></div>
    ${peutCommander() ? boutonPanier() : ''}
    ${SITE_SE() || estDistrib() ? '' : `<button class="btn" id="ecl-mail-tous" title="${TR('Envoyer par e-mail tous les éclatés en PDF')}"><i class="ti ti-mail-forward"></i> ${TR('Envoyer des éclatés par e-mail')}</button>`}
    ${admin ? `<label class="btn primary" style="cursor:pointer"><i class="ti ti-upload"></i> ${TR('Importer des éclatés')}<input type="file" id="ecl-import" accept=".json,application/json" multiple style="display:none"></label>` : ''}
  </div>`;
  const list = await API.get('/eclates');
  const edit = peutModifier();
  c.innerHTML = list.length ? `<div class="ecl-grid">${list.map(m => `<div class="ecl-card" data-id="${m.id}">
      <div class="ecl-photo"><img src="/api/eclates/${m.id}/photo?v=${encodeURIComponent(m.updated_at || '')}" alt="${e_(m.nom)}" loading="lazy" onerror="this.parentNode.classList.add('vide');this.replaceWith(Object.assign(document.createElement('i'),{className:'ti ti-wheelchair'}))">
        ${edit ? `<label class="ecl-phbtn" data-photo="${m.id}" title="${TR('Changer la photo')}"><i class="ti ti-camera"></i> ${TR('Photo')}<input type="file" accept="image/jpeg,image/png,image/webp" style="display:none"></label>` : ''}</div>
      <b><i class="ti ti-schema" style="color:var(--accent)"></i> ${e_(m.nom)}</b>
      <small>${m.ref_modele ? TR('Réf.') + ' ' + e_(m.ref_modele) + ' · ' : ''}${e_(m.date_doc || '')}</small>
      <small>${m.nb_vues ? `${m.nb_vues} ${TR('vues')} · ${m.nb_lignes} ${TR('lignes')}` : `<span style="color:#b45309;font-weight:600"><i class="ti ti-clock"></i> ${TR('Éclaté bientôt disponible')}</span>`}</small>
      <div class="ecl-acts">
        ${m.nb_vues ? `<span class="ecl-act pdf" data-pdf="${m.id}" title="${TR('Télécharger la fiche éclaté (PDF français ou anglais)')}"><i class="ti ti-file-type-pdf"></i> ${TR('PDF éclaté')}</span>` : ''}
        ${m.caracteristiques && !SITE_SE() ? `<span class="ecl-act ecl-carac" data-carac="${m.id}" style="color:var(--accent)" title="${TR('Caractéristiques techniques')}"><i class="ti ti-list-details"></i> ${TR('Caractéristiques')}</span>` : ''}
        ${lienM(m,'lien_web') ? `<a href="${e_(lienM(m,'lien_web'))}" target="_blank" rel="noopener" class="ecl-act ecl-web" title="${e_(lienM(m,'lien_web'))}"><i class="ti ti-world"></i> ${TR('Site web')}</a>` : ''}
        ${lienM(m,'lien_notice') ? `<a href="${e_(lienM(m,'lien_notice'))}" target="_blank" rel="noopener" class="ecl-act ecl-web" title="${e_(lienM(m,'lien_notice'))}"><i class="ti ti-book"></i> ${TR('Notice')}</a>` : ''}
        ${lienM(m,'lien_fiche') ? `<a href="${e_(lienM(m,'lien_fiche'))}" target="_blank" rel="noopener" class="ecl-act ecl-web" title="${e_(lienM(m,'lien_fiche'))}"><i class="ti ti-file-description"></i> ${TR('Fiche technique')}</a>` : ''}
        ${E.bcSuede ? `<span class="ecl-act" data-bcm="${m.id}" style="color:#1F5C8C" title="${TV('Ajouter à un bon de commande Suède')}"><i class="ti ti-truck-delivery"></i> ${TV('Commander ce fauteuil')}</span>${E.bcAdmin ? `<span class="ecl-act" data-bcl="${m.id}" style="color:var(--text3)" title="${TR('Régler l’article commandé (administrateur)')}"><i class="ti ti-settings"></i></span>` : ''}` : ''}
        ${edit ? `<span class="ecl-act" data-liens="${m.id}" style="color:var(--text2)" title="${TR('Modifier les liens (site, notice, fiche technique)')}"><i class="ti ti-link"></i> ${TR('Liens')}</span>` : ''}
      </div>
      ${admin ? `<small style="margin-top:8px"><span class="ecl-mini" data-del="${m.id}" data-nom="${e_(m.nom)}"><i class="ti ti-trash"></i> ${TR('Supprimer')}</span></small>` : ''}
    </div>`).join('')}</div>`
    : `<div class="empty"><i class="ti ti-schema"></i>${TR('Aucun éclaté importé pour le moment.')}${admin ? '<br>' + TR('Utilisez « Importer des éclatés » avec les fichiers .json fournis.') : ''}</div>`;
  c.querySelectorAll('.ecl-card').forEach(el => el.addEventListener('click', ev => {
    if (ev.target.closest('[data-del]') || ev.target.closest('[data-photo]') || ev.target.closest('[data-liens]') || ev.target.closest('[data-pdf]') || ev.target.closest('.ecl-web') || ev.target.closest('[data-carac]') || ev.target.closest('[data-bcm]') || ev.target.closest('[data-bcl]')) return;
    const mm = list.find(x => x.id === +el.dataset.id);
    if (mm && !mm.nb_vues) { if (SITE_SE() && lienM(mm, 'lien_web')) window.open(lienM(mm, 'lien_web'), '_blank', 'noopener'); else if (mm.caracteristiques && !SITE_SE()) ficheCaracteristiques(mm); else if (typeof toast === 'function') toast(TR('L’éclaté de ce modèle sera bientôt disponible.'), 'ti-clock'); return; }
    E.modeleId = +el.dataset.id; E.vueId = null; E.data = null; back = null; render();
  }));
  c.querySelectorAll('[data-del]').forEach(el => el.addEventListener('click', async ev => {
    ev.stopPropagation();
    if (!confirm(TR('Supprimer l’éclaté') + ' « ' + el.dataset.nom + ' » ?')) return;
    await API.delete(`/eclates/${el.dataset.del}`); render();
  }));
  c.querySelectorAll('[data-liens]').forEach(el => el.addEventListener('click', ev => {
    ev.stopPropagation();
    const m = list.find(x => x.id === +el.dataset.liens); if (m) modifierLiens(m, () => render());
  }));
  c.querySelectorAll('[data-bcm]').forEach(el => el.addEventListener('click', ev => {
    ev.stopPropagation(); const m = list.find(x => x.id === +el.dataset.bcm); if (m) bcSuedeFauteuil(m);
  }));
  c.querySelectorAll('[data-bcl]').forEach(el => el.addEventListener('click', ev => {
    ev.stopPropagation(); const m = list.find(x => x.id === +el.dataset.bcl); if (m) bcSuedeLienModele(m);
  }));
  c.querySelectorAll('[data-carac]').forEach(el => el.addEventListener('click', ev => {
    ev.stopPropagation(); const m = list.find(x => x.id === +el.dataset.carac); if (m) ficheCaracteristiques(m);
  }));
  c.querySelectorAll('[data-pdf]').forEach(el => el.addEventListener('click', async ev => {
    ev.stopPropagation();
    const old = el.innerHTML; el.innerHTML = '<i class="ti ti-loader-2"></i> ' + TR('Chargement…');
    try {
      E.data = prepare(await API.get(`/eclates/${el.dataset.pdf}`));
      E.vueId = E.data.vues[0] && E.data.vues[0].id;
      choisirPDF();
    } catch (err) { if (typeof toast === 'function') toast('Erreur : ' + err.message, 'ti-alert-circle', 'var(--danger)'); }
    el.innerHTML = old;
  }));
  c.querySelectorAll('[data-photo]').forEach(lb => {
    lb.addEventListener('click', ev => ev.stopPropagation());
    lb.querySelector('input').addEventListener('change', async ev => {
      const f = ev.target.files && ev.target.files[0]; if (!f) return;
      try {
        const data = await photoReduite(f, 900);
        await API.put(`/eclates/${lb.dataset.photo}/photo`, { photo: data });
        if (typeof toast === 'function') toast(TR('Photo enregistrée'), 'ti-check', 'var(--success)');
        render();
      } catch (err) { if (typeof toast === 'function') toast('Erreur : ' + err.message, 'ti-alert-circle', 'var(--danger)'); }
    });
  });
  grilleEquilibree(c.querySelector('.ecl-grid'));
  const inp = $('ecl-import'); if (inp) inp.addEventListener('change', () => importer(inp));
  if ($('ecl-mail-tous')) $('ecl-mail-tous').onclick = () => envoyerTousEclates(list);
  const gs = $('ecl-gsearch');
  gs.addEventListener('input', () => { clearTimeout(window._eclGS); window._eclGS = setTimeout(async () => {
    const q = gs.value.trim(), r = $('ecl-gres');
    if (normRef(q).length < 4){ r.style.display = 'none'; return; }
    const hits = await API.get(`/eclates/par-ref/${encodeURIComponent(q)}`);
    r.innerHTML = hits.length ? hits.map((h, i) => `<div data-i="${i}"><b>${e_(h.modele)}</b> · ${e_(h.nom_fr || h.nom_en || '')}<br><small>${TR('repère')} ${e_(h.pos || '–')}</small></div>`).join('')
      : `<div style="cursor:default"><small>${TR('Aucun résultat')}</small></div>`;
    r.style.display = 'block';
    r.querySelectorAll('[data-i]').forEach(d => d.addEventListener('mousedown', ev => { ev.preventDefault(); const h = hits[+d.dataset.i];
      E.modeleId = h.modele_id; E.vueId = h.vue_id; E.data = null; E._pendingSel = h.pos; render(); }));
  }, 250); });
  gs.addEventListener('blur', () => setTimeout(() => { const r = $('ecl-gres'); if (r) r.style.display = 'none'; }, 150));
}

async function importer(inp){
  const files = [...inp.files]; if (!files.length) return;
  let ok = 0, err = [];
  for (const f of files){
    try {
      const body = JSON.parse(await f.text());
      let r = await fetch('/api/eclates/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.status === 409){
        const j = await r.json();
        if (!confirm((j.message || 'Existe déjà') + '\n' + TR('Le remplacer ? (les modifications faites dans l’appli sur ce modèle seront perdues)'))) continue;
        body.remplacer = true;
        r = await fetch('/api/eclates/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      }
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.statusText);
      ok++; toast(`${f.name} : ${j.vues} vues, ${j.lignes} lignes`);
    } catch (x) { err.push(f.name + ' : ' + x.message); }
  }
  if (err.length) alert(TR('Erreurs :') + '\n' + err.join('\n'));
  toast(`${ok} ${TR('éclaté(s) importé(s)')}`, 'ti-check', 'var(--success)');
  render();
}

// ── Visionneuse ─────────────────────────────────────────────────────
function renderViewer(ttl, c, a){
  const d = E.data;
  ttl.textContent = TR('Éclaté') + ' — ' + d.nom;
  a.innerHTML = `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
    <button class="btn" id="ecl-back"><i class="ti ti-arrow-left"></i> ${T('back')}</button>
    <div style="position:relative"><input id="ecl-q" class="search-bar" placeholder="${T('search')}" autocomplete="off" style="width:260px"><div class="ecl-res" id="ecl-res"></div></div>
    <div class="ecl-seg"><button data-lg="fr" class="${L()==='fr'?'on':''}">FR</button><button data-lg="en" class="${L()==='en'?'on':''}">EN</button><button data-lg="sv" class="${L()==='sv'?'on':''}">SV</button></div>
    ${peutCommander() ? boutonPanier() : ''}
    ${E.bcSuede ? `<button class="btn" id="ecl-bcm" title="${TV('Ajouter à un bon de commande Suède')}"><i class="ti ti-truck-delivery"></i> ${TV('Commander ce fauteuil')}</button>${E.bcAdmin ? `<button class="btn" id="ecl-bcl" title="${TR('Régler l’article commandé (administrateur)')}"><i class="ti ti-settings"></i></button>` : ''}` : ''}
    <button class="btn primary" id="ecl-pdf"><i class="ti ti-file-type-pdf"></i> ${({fr:'Télécharger PDF',en:'Download PDF',sv:'Ladda ner PDF'})[L()]}</button>
    ${lienM(d,'lien_web') ? `<a class="btn" style="text-decoration:none" href="${e_(lienM(d,'lien_web'))}" target="_blank" rel="noopener" title="${e_(lienM(d,'lien_web'))}"><i class="ti ti-world"></i> ${({fr:'Site web',en:'Website',sv:'Webbplats'})[L()]}</a>` : ''}
    ${lienM(d,'lien_notice') ? `<a class="btn" style="text-decoration:none" href="${e_(lienM(d,'lien_notice'))}" target="_blank" rel="noopener" title="${e_(lienM(d,'lien_notice'))}"><i class="ti ti-book"></i> ${({fr:'Notice',en:'User manual',sv:'Bruksanvisning'})[L()]}</a>` : ''}
    ${lienM(d,'lien_fiche') ? `<a class="btn" style="text-decoration:none" href="${e_(lienM(d,'lien_fiche'))}" target="_blank" rel="noopener" title="${e_(lienM(d,'lien_fiche'))}"><i class="ti ti-file-description"></i> ${({fr:'Fiche technique',en:'Technical data',sv:'Tekniska specifikationer'})[L()]}</a>` : ''}
    ${E.edit ? `<button class="btn" id="ecl-lien"><i class="ti ti-link"></i> ${TR('Liens')}</button>` : ''}
    ${peutModifier() ? `<button class="btn ${E.edit ? 'primary' : ''}" id="ecl-edit"><i class="ti ti-pencil"></i> ${T('editOn')}</button>` : ''}
  </div>`;
  c.innerHTML = `<div class="ecl-wrap ${E.edit ? 'ecl-edit-on' : ''}">
    <div class="ecl-tabs" id="ecl-tabs"></div>
    <div class="ecl-main">
      <div class="ecl-viewer">
        <div class="ecl-paper" id="ecl-paper"></div>
        <div class="ecl-crumb" id="ecl-crumb"></div>
        <div class="ecl-hint" id="ecl-hint"></div>
        <div class="ecl-tools">
          ${E.edit ? `<button id="ecl-addb" title="${T('addBulle')}"><i class="ti ti-circle-plus"></i></button>` : ''}
          <button id="ecl-zin" title="Zoom +">+</button><button id="ecl-zout" title="Zoom −">−</button><button id="ecl-zfit" title="⤢">⤢</button>
        </div>
      </div>
      <aside class="ecl-aside">
        <div class="ecl-ahead"><h3><span id="ecl-vtitle"></span>${E.edit ? `<button class="ecl-mini" id="ecl-vedit" title="${T('editView')}"><i class="ti ti-pencil"></i></button>` : ''}</h3><p id="ecl-vsub"></p></div>
        <div class="ecl-list" id="ecl-list"></div>
        <div class="ecl-foot">${E.edit ? T('editFoot') : T('foot')}</div>
      </aside>
    </div>
  </div>`;
  if (!$('ecl-tip')){ const t = document.createElement('div'); t.id = 'ecl-tip'; t.className = 'ecl-tip'; document.body.appendChild(t); }
  $('ecl-back').onclick = () => { E.modeleId = null; E.data = null; back = null; render(); };
  a.querySelectorAll('[data-lg]').forEach(b => b.onclick = () => { E.lang = b.dataset.lg; renderViewer(ttl, c, a); });
  if ($('ecl-edit')) $('ecl-edit').onclick = () => { E.edit = !E.edit; addMode = null; renderViewer(ttl, c, a); };
  if ($('ecl-vedit')) $('ecl-vedit').onclick = editerVue;
  if ($('ecl-lien')) $('ecl-lien').onclick = () => modifierLiens(d, r => { Object.assign(d, r); renderViewer(ttl, c, a); });
  $('ecl-pdf').onclick = choisirPDF;
  if ($('ecl-bcm')) $('ecl-bcm').onclick = () => bcSuedeFauteuil(d);
  if ($('ecl-bcl')) $('ecl-bcl').onclick = () => bcSuedeLienModele(d);
  if ($('ecl-addb')) $('ecl-addb').onclick = () => { addMode = { step: 1 }; hint(TR('Cliquez à l’endroit de la nouvelle bulle (Échap pour annuler)')); $('ecl-paper').classList.add('adding'); };
  bindZoom(); bindSearch();
  const pend = E._pendingSel; E._pendingSel = null;
  show(E.vueId, pend || E.sel, !!pend);
}

function hint(txt){ const h = $('ecl-hint'); if (!h) return; h.textContent = txt || ''; h.style.display = txt ? 'block' : 'none'; }

function tabs(){
  $('ecl-tabs').innerHTML = E.data.vues.map(v => `<button data-v="${v.id}" class="${v.id === E.vueId ? 'on' : ''}">${e_(vname(v))}<small>${v.items.length + v.extras.length}</small></button>`).join('');
  $('ecl-tabs').querySelectorAll('button').forEach(b => b.onclick = () => { back = null; show(+b.dataset.v); });
}

async function pageSvg(page){
  const k = E.data.id + ':' + page;
  if (!E.svgCache[k]) E.svgCache[k] = await fetch(`/api/eclates/${E.data.id}/pages/${page}`).then(r => r.text());
  return E.svgCache[k];
}

async function show(vueId, selPos, zoom){
  E.vueId = vueId; E.sel = null; E.selN = [];
  const v = cur(); if (!v) return;
  tabs();
  const paper = $('ecl-paper');
  paper.innerHTML = '<div style="padding:30px;color:#888">…</div>';
  const txt = await pageSvg(v.page);
  if (E.vueId !== vueId || !$('ecl-paper')) return;
  paper.innerHTML = txt;
  svg = paper.querySelector('svg');
  if (!svg){ paper.innerHTML = '<div style="padding:30px">SVG ?</div>'; return; }
  svg.removeAttribute('width'); svg.removeAttribute('height');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const W = +E.data.largeur || 842, H = +E.data.hauteur || 596;
  const [x0, y0, x1, y1] = v.clip || [0, 0, W, H];
  fit = [x0, y0, x1 - x0, y1 - y0];
  const ns = 'http://www.w3.org/2000/svg';
  const g = document.createElementNS(ns, 'g');
  [[0,0,W,y0],[0,y1,W,H-y1],[0,y0,x0,y1-y0],[x1,y0,W-x1,y1-y0]].forEach(r => {
    if (r[2] <= 0 || r[3] <= 0) return;
    const m = document.createElementNS(ns, 'rect'); m.setAttribute('x', r[0]); m.setAttribute('y', r[1]); m.setAttribute('width', r[2]); m.setAttribute('height', r[3]); m.setAttribute('fill', '#fff'); g.appendChild(m);
  });
  svg.appendChild(g);
  drawOverlay();
  vb = fit.slice(); applyVB();
  $('ecl-vtitle').textContent = vname(v);
  $('ecl-vsub').textContent = (v.assembly_ref ? T('subasm') + v.assembly_ref + ' · ' : '') + v.reperes.filter(b => !b.deleted).length + ' ' + T('marks') + ' · ' + T('page') + ' ' + v.page + (v.ocr ? ' · ⚠ ' + T('ocr') : '');
  const cr = $('ecl-crumb');
  if (back){ cr.style.display = 'block'; cr.innerHTML = `<a id="ecl-bk">← ${e_(vname(back.v))}</a>`; $('ecl-bk').onclick = () => { const b = back; back = null; show(b.v.id, b.pos, true); }; }
  else cr.style.display = 'none';
  list();
  if (selPos) select(selPos, true, zoom !== false);
}

function drawOverlay(){
  const v = cur(); const ns = 'http://www.w3.org/2000/svg';
  svg.querySelectorAll('#ecl-fx,#ecl-ov').forEach(n => n.remove());
  // bulles corrigées / ajoutées / supprimées, dessinées par-dessus le schéma
  const fx = document.createElementNS(ns, 'g'); fx.setAttribute('id', 'ecl-fx'); let fh = '';
  v.reperes.forEach(b => {
    if (b.deleted){ fh += `<circle cx="${b.cx}" cy="${b.cy}" r="${b.r + 1}" fill="#fff"/>`; return; }
    if (!b.draw) return;
    if (b.newlead && b.px != null){ const dx = b.px - b.cx, dy = b.py - b.cy, Ln = Math.hypot(dx, dy) || 1;
      fh += `<line x1="${b.cx + dx / Ln * b.r}" y1="${b.cy + dy / Ln * b.r}" x2="${b.px}" y2="${b.py}" stroke="#000" stroke-width=".5"/><circle cx="${b.px}" cy="${b.py}" r=".9" fill="#000"/>`; }
    fh += `<circle cx="${b.cx}" cy="${b.cy}" r="${b.r + .6}" fill="#fff" stroke="#000" stroke-width=".5"/><text x="${b.cx}" y="${b.cy}" text-anchor="middle" dominant-baseline="central" font-family="'Century Gothic','Futura','Avenir','Segoe UI',sans-serif" font-size="${Math.max(7, b.r * 1.05)}" fill="#000">${e_(b.num)}</text>`;
  });
  fx.innerHTML = fh; svg.appendChild(fx);
  const ov = document.createElementNS(ns, 'g'); ov.setAttribute('id', 'ecl-ov');
  let h = '';
  v.reperes.forEach((b, k) => {
    if (b.deleted) return;
    const lead = b.px != null;
    let lx = b.cx, ly = b.cy;
    // Repère rectangulaire (étiquette « Page N » d'une vue d'ensemble) ou bulle ronde
    const rect = b.w && b.h;
    if (lead){ const dx = b.px - b.cx, dy = b.py - b.cy, Ln = Math.hypot(dx, dy) || 1;
      if (rect){ const k2 = Math.min(Math.abs(b.w / 2 / (dx || 1e-9)), Math.abs(b.h / 2 / (dy || 1e-9))); lx = b.cx + dx * k2; ly = b.cy + dy * k2; }
      else { lx = b.cx + dx / Ln * b.r; ly = b.cy + dy / Ln * b.r; } }
    h += `<g class="hs" data-k="${k}" data-num="${e_(b.num)}">${rect
      ? `<rect class="ring" x="${b.cx - b.w / 2 - 2.5}" y="${b.cy - b.h / 2 - 2.5}" width="${b.w + 5}" height="${b.h + 5}" rx="5"/>`
      : `<circle class="ring" cx="${b.cx}" cy="${b.cy}" r="${b.r + 2.5}"/>`}</g>`;
    if (lead) h += `<line class="lead" data-k="${k}" x1="${lx}" y1="${ly}" x2="${b.px}" y2="${b.py}"/><circle class="halo" data-k="${k}" cx="${b.px}" cy="${b.py}" r="4"/><circle class="dot" data-k="${k}" cx="${b.px}" cy="${b.py}" r="2.6"/>`;
  });
  ov.innerHTML = h; svg.appendChild(ov);
  ov.querySelectorAll('.hs').forEach(el => {
    el.addEventListener('mouseenter', ev => { hot(el.dataset.num, true); tipShow(el.dataset.num, ev); });
    el.addEventListener('mousemove', tipMove);
    el.addEventListener('mouseleave', () => { hot(el.dataset.num, false); tipHide(); });
    el.addEventListener('click', ev => { ev.stopPropagation(); if (E.edit) return editerBulle(+el.dataset.k);
      // Étiquette de renvoi (« Page 5 ») : on ouvre directement la vue correspondante
      const lien = cur().items.find(i => i.vue_cible && i.nums.includes(el.dataset.num));
      const vc = lien && E.data.vues.find(x => x.code === lien.vue_cible);
      if (vc) { back = { v: cur(), pos: E.sel }; return show(vc.id, null, true); }
      select(el.dataset.num, true); });
  });
}

function items(num){ return cur().items.filter(i => i.nums.includes(num)); }
function keyNums(key){ const its = cur().items.filter(i => i.pos === key); return its.length ? [...new Set(its.flatMap(i => i.nums))] : [key]; }

function stockBadge(it){
  if (!it.cat_id || L() !== 'fr' || it.cat_masque || it.cat_stock == null) return '';
  const s = +it.cat_stock || 0, al = +it.cat_stock_alerte || 0;
  return `<span class="ecl-stock ${s <= 0 ? 'zero' : (s <= al ? 'bas' : '')}">${T('stock')} ${s}</span>`;
}

function list(){
  const v = cur(); let h = '';
  const nums = new Set(v.reperes.filter(b => !b.deleted).map(b => b.num));
  const canCat = typeof canWrite === 'function' && canWrite('catalogue');
  const row = (it, isCable) => {
    const has = it.nums.some(n => nums.has(n));
    const sub = assemblyView(it.ref);
    const oth = (!isCable && !has) ? elsewhere(it.ref, v.id) : [];
    return `<div class="ecl-row" ${isCable ? '' : `data-num="${e_(it.pos)}" data-nums=" ${e_(it.nums.join(' '))} "`} data-id="${it.id}">
      <div class="ecl-pos ${isCable || !has ? 'none' : ''} ${String(it.pos || '').length > 3 ? 'multi' : ''}">${isCable ? '–' : e_(it.pos)}</div>
      <div><div class="ecl-nm">${e_(label(it))}</div>${(L() === 'fr' || L() === 'sv') && label(it) !== it.desc_en && it.desc_en ? `<div class="ecl-en">${e_(it.desc_en)}</div>` : ''}
        <div class="ecl-ref">${e_(it.ref || '')}${it.ref ? ` <button data-copy="${e_(it.ref)}">${T('copy')}</button>` : ''}
          ${it.cat_id && !it.cat_masque && !it.cat_fiche_masquee ? `<button data-fiche="${it.cat_id}">${T('fiche')}</button>` : ''}
          <button class="ecl-pen" data-edit="${it.id}" title="${T('edit')}"><i class="ti ti-pencil"></i></button></div>
        ${sub && sub.id !== v.id ? `<span class="ecl-tag" data-go="${sub.id}">${T('detail')}</span>` : ''}
        ${(() => { const vc = it.vue_cible && E.data.vues.find(x => x.code === it.vue_cible); return vc ? `<span class="ecl-tag" data-go="${vc.id}">${T('detail')}</span>` : ''; })()}
        ${oth.map(o => `<span class="ecl-tag" data-go="${o.v.id}" data-pos="${e_(o.pos)}">${e_(T('posOn')(o.pos, vname(o.v)))}</span>`).join('')}
        ${!isCable && !has && !oth.length ? `<span class="ecl-tag warn">${T('notMarked')}</span>` : ''}
        ${it.dup === 'dup' ? `<span class="ecl-tag warn">${T('dup')}</span>` : ''}
        ${it.horscat && L() === 'fr' && !it.cat_masque && !it.cat_fiche_masquee ? `<span class="ecl-tag warn">${T('horscat')}</span>${canCat ? ` <span class="ecl-tag btn" data-creer="${it.id}">+ ${T('creer')}</span>` : ''}` : ''}
        ${it.note ? `<span class="ecl-tag warn">${T('sold')}</span>` : ''}
      </div>
      <div class="ecl-right">${it.vue_cible ? '' : `${T('qty')} ${e_(it.qty || '—')}`}${it.cat_id && L() === 'fr' && !it.cat_masque && it.cat_prix_distrib != null ? `<br>${(+it.cat_prix_distrib || 0).toFixed(2)} € HT` : ''}${it.cat_prix_public != null && L() === 'fr' ? `<br><span title="${TR('Prix public conseillé TTC')}">${(+it.cat_prix_public).toFixed(2)} € TTC</span>` : ''}<br>${stockBadge(it)}${peutCommander() && !it.vue_cible && (it.ref || label(it)) ? `<br><button class="ecl-cmd" data-cmd="${it.id}" title="${TV('Ajouter à la demande de devis')}"><i class="ti ti-file-plus"></i> ${TV('Ajouter au devis')}</button>` : ''}${E.bcSuede && !it.vue_cible && (it.ref || label(it)) ? `<br><button class="ecl-cmd" data-bc="${it.id}" title="${TV('Ajouter à un bon de commande Suède')}"><i class="ti ti-truck-delivery"></i> ${TV('BC Suède')}</button>` : ''}</div>
    </div>`;
  };
  v.items.forEach(it => h += row(it, false));
  if (v.extras.length){ h += `<div class="ecl-sect">${T('cables')}</div>`; v.extras.forEach(it => h += row(it, true)); }
  if (E.edit) h += `<div style="padding:10px 14px"><button class="btn sm" id="ecl-addl"><i class="ti ti-plus"></i> ${T('addLine')}</button></div>`;
  const el = $('ecl-list'); el.innerHTML = h;
  el.querySelectorAll('.ecl-row[data-num]').forEach(r => {
    r.addEventListener('mouseenter', () => hot(r.dataset.num, true));
    r.addEventListener('mouseleave', () => hot(r.dataset.num, false));
    r.addEventListener('click', ev => { if (ev.target.closest('button,[data-go],[data-creer]')) return; select(r.dataset.num, true, true); });
  });
  el.querySelectorAll('[data-copy]').forEach(b => b.onclick = ev => { ev.stopPropagation(); navigator.clipboard && navigator.clipboard.writeText(b.dataset.copy).catch(() => {}); b.textContent = T('copied'); setTimeout(() => b.textContent = T('copy'), 1200); });
  el.querySelectorAll('[data-go]').forEach(t => t.onclick = ev => { ev.stopPropagation(); back = { v: cur(), pos: E.sel }; show(+t.dataset.go, t.dataset.pos || null, true); });
  el.querySelectorAll('[data-fiche]').forEach(b => b.onclick = ev => { ev.stopPropagation(); if (typeof modalPiece === 'function'){ E.data = null; modalPiece(+b.dataset.fiche); } });
  el.querySelectorAll('[data-edit]').forEach(b => b.onclick = ev => { ev.stopPropagation(); editerLigne(+b.dataset.edit); });
  el.querySelectorAll('[data-creer]').forEach(b => b.onclick = ev => { ev.stopPropagation(); creerArticle(+b.dataset.creer); });
  if ($('ecl-addl')) $('ecl-addl').onclick = () => editerLigne(null);
  el.querySelectorAll('[data-bc]').forEach(b => b.onclick = ev => {
    ev.stopPropagation();
    const it = v.items.concat(v.extras).find(x => x.id === +b.dataset.bc); if (!it) return;
    bcSuedePiece(it);
  });
  el.querySelectorAll('[data-cmd]').forEach(b => b.onclick = ev => {
    ev.stopPropagation();
    const it = v.items.concat(v.extras).find(x => x.id === +b.dataset.cmd); if (!it) return;
    panierAjouter(it); b.innerHTML = '<i class="ti ti-check"></i> ' + TV('Ajouté'); setTimeout(() => { b.innerHTML = '<i class="ti ti-file-plus"></i> ' + TV('Ajouter au devis'); }, 1300);
  });
}

function hot(key, on){
  if (!svg) return;
  const v = cur(), ns = keyNums(key);
  v.reperes.forEach((b, k) => { if (b.deleted || !ns.includes(b.num)) return; const keep = on || E.selN.includes(b.num);
    svg.querySelectorAll(`#ecl-ov [data-k="${k}"]`).forEach(el => { if (!el.classList.contains('halo')) el.classList.toggle('on', keep); }); });
  ns.forEach(n => $('ecl-list').querySelectorAll(`.ecl-row[data-nums~="${CSS.escape(n)}"]`).forEach(r => r.classList.toggle('on', on || r.dataset.nums.trim().split(' ').some(x => E.selN.includes(x)))));
}
function select(key, scroll, zoom){
  const v = cur(); if (!v || !svg) return;
  E.sel = key; E.selN = keyNums(key);
  svg.querySelectorAll('#ecl-ov .on').forEach(el => el.classList.remove('on'));
  $('ecl-list').querySelectorAll('.ecl-row.on').forEach(r => r.classList.remove('on'));
  hot(key, true);
  v.reperes.forEach((b, k) => svg.querySelectorAll(`#ecl-ov .halo[data-k="${k}"]`).forEach(el => el.classList.toggle('on', !b.deleted && E.selN.includes(b.num))));
  if (scroll){ const r = $('ecl-list').querySelector(`.ecl-row[data-num="${CSS.escape(key)}"]`) || $('ecl-list').querySelector(`.ecl-row[data-nums~="${CSS.escape(key)}"]`); r && r.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  if (zoom){
    const bs = v.reperes.filter(b => !b.deleted && E.selN.includes(b.num)); if (!bs.length) return;
    const xs = [], ys = []; bs.forEach(b => { xs.push(b.cx); ys.push(b.cy); if (b.px != null){ xs.push(b.px); ys.push(b.py); } });
    const mnx = Math.min(...xs), mxx = Math.max(...xs), mny = Math.min(...ys), mxy = Math.max(...ys);
    const w = Math.max(mxx - mnx + 80, fit[2] * .45), hg = Math.max(mxy - mny + 80, fit[3] * .45);
    animateTo([(mnx + mxx) / 2 - w / 2, (mny + mxy) / 2 - hg / 2, w, hg]);
  }
}

// ── Info-bulle ──────────────────────────────────────────────────────
function tipShow(num, ev){
  const its = items(num), t = $('ecl-tip');
  t.innerHTML = !its.length ? `<b>${TR('Repère')} ${e_(num)}</b><div class="ecl-en">${T('noLine')}</div>`
    : its.map(it => `<div style="margin-bottom:4px"><b>${e_(num)} · ${e_(label(it))}</b>${(L() === 'fr' || L() === 'sv') && it.desc_en && label(it) !== it.desc_en ? `<div class="ecl-en">${e_(it.desc_en)}</div>` : ''}${it.vue_cible ? `<div class="ecl-ref">${T('detail')}</div>` : `<div class="ecl-ref">${e_(it.ref || '')} · ${T('qty')} ${e_(it.qty || '—')} ${stockBadge(it)}</div>`}</div>`).join('');
  t.style.display = 'block'; tipMove(ev);
}
function tipMove(ev){ const t = $('ecl-tip'); if (!t) return; t.style.left = Math.min(ev.clientX + 16, innerWidth - t.offsetWidth - 10) + 'px'; t.style.top = Math.min(ev.clientY + 16, innerHeight - t.offsetHeight - 10) + 'px'; }
function tipHide(){ const t = $('ecl-tip'); if (t) t.style.display = 'none'; }

// ── Zoom / déplacement ─────────────────────────────────────────────
function applyVB(){ svg && vb && svg.setAttribute('viewBox', vb.map(n => n.toFixed(2)).join(' ')); }
function animateTo(t){ const s = vb.slice(), t0 = performance.now(); const step = now => { const k = Math.min(1, (now - t0) / 320), e = 1 - Math.pow(1 - k, 3); vb = s.map((x, i) => x + (t[i] - x) * e); applyVB(); if (k < 1) requestAnimationFrame(step); }; requestAnimationFrame(step); }
function toSvg(cx, cy){ const r = $('ecl-paper').getBoundingClientRect(); const sc = Math.max(vb[2] / r.width, vb[3] / r.height); const ox = (r.width * sc - vb[2]) / 2, oy = (r.height * sc - vb[3]) / 2; return [vb[0] - ox + (cx - r.left) * sc, vb[1] - oy + (cy - r.top) * sc]; }
function zoomAt(f, cx, cy){ if (!vb) return; const [sx, sy] = toSvg(cx, cy); const w = Math.min(Math.max(vb[2] * f, fit[2] / 10), fit[2] * 1.4), h = w * vb[3] / vb[2]; vb = [sx - (sx - vb[0]) * w / vb[2], sy - (sy - vb[1]) * h / vb[3], w, h]; applyVB(); }
function bindZoom(){
  const p = $('ecl-paper');
  p.addEventListener('wheel', ev => { ev.preventDefault(); zoomAt(ev.deltaY < 0 ? 0.85 : 1 / 0.85, ev.clientX, ev.clientY); }, { passive: false });
  let drag = null, pts = new Map(), pinch = null;
  p.addEventListener('pointerdown', ev => { pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
    if (pts.size === 1) drag = { x: ev.clientX, y: ev.clientY, vb: vb && vb.slice(), moved: false };
    else if (pts.size === 2){ const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), vb: vb.slice() }; drag = null; } });
  p.addEventListener('pointermove', ev => {
    if (!pts.has(ev.pointerId)) return; pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
    if (pinch && pts.size === 2){ const [a, b] = [...pts.values()]; vb = pinch.vb.slice(); zoomAt(pinch.d / Math.hypot(a[0] - b[0], a[1] - b[1]), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); return; }
    if (!drag || !drag.vb) return; const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4 && !drag.moved){ drag.moved = true; p.classList.add('drag'); p.setPointerCapture(ev.pointerId); }
    if (drag.moved){ const r = p.getBoundingClientRect(); const sc = Math.max(drag.vb[2] / r.width, drag.vb[3] / r.height); vb = [drag.vb[0] - dx * sc, drag.vb[1] - dy * sc, drag.vb[2], drag.vb[3]]; applyVB(); }
  });
  const up = ev => { const wasDrag = drag && drag.moved; pts.delete(ev.pointerId); if (pts.size < 2) pinch = null;
    if (pts.size === 0){ p.classList.remove('drag'); drag = null; }
    if (ev.type === 'pointerup' && addMode && !wasDrag && !ev.target.closest('#ecl-ov .hs')) clicAjout(ev); };
  p.addEventListener('pointerup', up); p.addEventListener('pointercancel', up);
  p.addEventListener('dblclick', ev => { if (!addMode) zoomAt(0.6, ev.clientX, ev.clientY); });
  $('ecl-zin').onclick = () => { const r = p.getBoundingClientRect(); zoomAt(0.7, r.left + r.width / 2, r.top + r.height / 2); };
  $('ecl-zout').onclick = () => { const r = p.getBoundingClientRect(); zoomAt(1 / 0.7, r.left + r.width / 2, r.top + r.height / 2); };
  $('ecl-zfit').onclick = () => animateTo(fit.slice());
}
document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && addMode){
  if (addMode.step === 2) finirAjout(null); else { addMode = null; hint(''); const p = $('ecl-paper'); p && p.classList.remove('adding'); } } });

// ── Recherche dans le modèle ───────────────────────────────────────
function bindSearch(){
  const q = $('ecl-q'), r = $('ecl-res'); let hits = [], hi = 0;
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  q.addEventListener('input', () => {
    const s = norm(q.value.trim());
    if (s.length < 2){ r.style.display = 'none'; return; }
    const terms = s.split(/\s+/); hits = [];
    E.data.vues.forEach(v => [...v.items, ...v.extras].forEach(it => {
      const hay = norm(it.fr + ' ' + (it.desc_en || '') + ' ' + (it.ref || '') + ' ' + (it.pos ? 'rep pos ' + it.pos : ''));
      if (terms.every(t => hay.includes(t))) hits.push({ v, it });
    }));
    hits = hits.slice(0, 40); hi = 0;
    r.innerHTML = hits.length ? hits.map((x, i) => `<div data-i="${i}" class="${i === 0 ? 'on' : ''}"><b>${e_(label(x.it))}</b><br><small>${e_(x.it.ref || '')} · ${e_(vname(x.v))}${x.it.pos ? ' · ' + T('posShort') + ' ' + e_(x.it.pos) : ''}</small></div>`).join('')
      : `<div style="cursor:default"><small>${T('none')}</small></div>`;
    r.style.display = 'block';
    r.querySelectorAll('[data-i]').forEach(d => d.onmousedown = ev => { ev.preventDefault(); go(hits[+d.dataset.i]); });
  });
  q.addEventListener('keydown', ev => {
    if (r.style.display !== 'block' || !hits.length) return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp'){ ev.preventDefault(); hi = (hi + (ev.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; r.querySelectorAll('[data-i]').forEach((d, i) => d.classList.toggle('on', i === hi)); }
    if (ev.key === 'Enter'){ ev.preventDefault(); go(hits[hi]); }
    if (ev.key === 'Escape') r.style.display = 'none';
  });
  q.addEventListener('blur', () => setTimeout(() => r.style.display = 'none', 150));
  const go = x => { r.style.display = 'none'; back = null; show(x.v.id, x.it.pos || null, true); };
}

// ── Édition ─────────────────────────────────────────────────────────
async function recharger(selPos){
  E.data = prepare(await API.get(`/eclates/${E.modeleId}`));
  show(E.vueId, selPos || E.sel, false);
}

function editerLigne(id){
  const v = cur(); const it = id ? [...v.items, ...v.extras].find(x => x.id === id) : null;
  showModal(`<div class="modal-header"><i class="ti ti-schema" style="font-size:19px;color:var(--accent)"></i><h2>${it ? TR('Modifier la ligne') : TR('Nouvelle ligne')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body"><div class="grid-2">
      <div class="form-group"><label class="form-label">${TR('Repère(s)')}</label><input class="form-input" id="el-pos" value="${e_(it ? it.pos || '' : '')}" placeholder="12 ou 1,2,3"></div>
      <div class="form-group"><label class="form-label">${TR('Quantité')}</label><input class="form-input" id="el-qty" value="${e_(it ? it.qty || '' : '1')}"></div>
      <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Référence')}</label><input class="form-input mono" id="el-ref" value="${e_(it ? it.ref || '' : '')}"></div>
      <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Désignation anglaise (document)')}</label><input class="form-input" id="el-en" value="${e_(it ? it.desc_en || '' : '')}"></div>
      <div class="form-group" style="grid-column:1/-1"><label class="form-label">${TR('Désignation française (laisser vide pour utiliser le catalogue)')}</label>
        <input class="form-input" id="el-fr" value="${e_(it ? it.desc_fr || '' : '')}" placeholder="${e_(it ? (it.cat_designation || it.desc_fr_auto || '') : '')}">
        ${it && it.cat_designation ? `<div style="font-size:12px;color:var(--text3);margin-top:4px">${TR('Catalogue')} : ${e_(it.cat_designation)}</div>` : ''}</div>
    </div>${it && it.modifie_par ? `<div style="font-size:12px;color:var(--text3)">${TR('Dernière modification')} : ${e_(it.modifie_par)}</div>` : ''}</div>
    <div class="modal-footer">
      ${it ? `<button class="btn danger" id="el-del"><i class="ti ti-trash"></i></button>` : ''}
      <button class="btn" onclick="closeModal()">${TR('Annuler')}</button>
      <button class="btn primary" id="el-ok"><i class="ti ti-check"></i>${TR('Enregistrer')}</button>
    </div>`);
  $('el-ok').onclick = async () => {
    const body = { pos: $('el-pos').value.trim(), qty: $('el-qty').value.trim(), ref: $('el-ref').value.trim(), desc_en: $('el-en').value.trim(), desc_fr: $('el-fr').value.trim() };
    try {
      if (it) await API.put(`/eclates/lignes/${it.id}`, body);
      else await API.post(`/eclates/vues/${v.id}/lignes`, body);
      closeModal(); toast(TR('Enregistré')); await recharger(body.pos || null);
    } catch (x) { alert(x.message); }
  };
  if ($('el-del')) $('el-del').onclick = async () => {
    if (!confirm(TR('Supprimer cette ligne ?'))) return;
    await API.delete(`/eclates/lignes/${it.id}`); closeModal(); await recharger();
  };
}

function editerVue(){
  const v = cur();
  showModal(`<div class="modal-header"><i class="ti ti-schema" style="font-size:19px;color:var(--accent)"></i><h2>${T('editView')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-group"><label class="form-label">${TR('Nom français (laisser vide pour utiliser le catalogue)')}</label><input class="form-input" id="ev-fr" value="${e_(v.nom_fr || '')}" placeholder="${e_(v.assembly_designation || '')}"></div>
      <div class="form-group"><label class="form-label">${TR('Nom anglais')}</label><input class="form-input" id="ev-en" value="${e_(v.nom_en || '')}"></div>
      <div class="form-group"><label class="form-label">${TR('Référence du sous-ensemble')}</label><input class="form-input mono" id="ev-ref" value="${e_(v.assembly_ref || '')}"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Annuler')}</button><button class="btn primary" id="ev-ok"><i class="ti ti-check"></i>${TR('Enregistrer')}</button></div>`);
  $('ev-ok').onclick = async () => {
    try { await API.put(`/eclates/vues/${v.id}`, { nom_fr: $('ev-fr').value.trim(), nom_en: $('ev-en').value.trim(), assembly_ref: $('ev-ref').value.trim() });
      closeModal(); toast(TR('Enregistré')); await recharger(); } catch (x) { alert(x.message); }
  };
}

async function sauverReperes(){
  const v = cur();
  await API.put(`/eclates/vues/${v.id}`, { reperes: v.reperes });
  drawOverlay(); list();
  $('ecl-vsub').textContent = (v.assembly_ref ? T('subasm') + v.assembly_ref + ' · ' : '') + v.reperes.filter(b => !b.deleted).length + ' ' + T('marks') + ' · ' + T('page') + ' ' + v.page;
}

async function editerBulle(k){
  const v = cur(), b = v.reperes[k];
  const n = prompt(TR('Numéro de la bulle (laisser vide pour la supprimer) :'), b.num);
  if (n === null) return;
  const val = n.trim();
  if (!val){ if (!confirm(TR('Supprimer cette bulle ?'))) return; if (b.added) v.reperes.splice(k, 1); else b.deleted = true; }
  else if (val !== b.num){ if (!b.orig) b.orig = b.num; b.num = val; b.draw = true; }
  try { await sauverReperes(); toast(TR('Bulle enregistrée')); } catch (x) { alert(x.message); }
}

async function clicAjout(ev){
  const [x, y] = toSvg(ev.clientX, ev.clientY);
  if (addMode.step === 1){
    const n = prompt(TR('Numéro de la nouvelle bulle :'), '');
    if (!n || !n.trim()){ addMode = null; hint(''); $('ecl-paper').classList.remove('adding'); return; }
    const r = (cur().reperes.find(b => !b.deleted) || { r: 10 }).r;
    addMode = { step: 2, b: { num: n.trim(), cx: +x.toFixed(1), cy: +y.toFixed(1), r, px: null, py: null, draw: true, added: true } };
    hint(TR('Cliquez maintenant sur la pièce pour tracer le trait (Échap = sans trait)'));
  } else if (addMode.step === 2){
    addMode.b.px = +x.toFixed(1); addMode.b.py = +y.toFixed(1); addMode.b.newlead = true;
    finirAjout(addMode.b);
  }
}
async function finirAjout(b){
  const bb = b || (addMode && addMode.b); addMode = null; hint(''); const p = $('ecl-paper'); p && p.classList.remove('adding');
  if (!bb) return;
  cur().reperes.push(bb);
  try { await sauverReperes(); toast(TR('Bulle ajoutée')); } catch (x) { alert(x.message); }
}

// Création d'un article manquant, pré-rempli depuis la ligne de l'éclaté
async function creerArticle(id){
  const v = cur(); const it = [...v.items, ...v.extras].find(x => x.id === id); if (!it) return;
  if (typeof modalPiece !== 'function') return;
  await modalPiece(null);
  const set = (k, val) => { const el = $(k); if (el) el.value = val; };
  set('f-ref', it.ref || ''); set('f-reffou', it.ref || ''); set('f-des', it.desc_fr || it.desc_fr_auto || it.desc_en || '');
  E.data = null;   // l'article créé sera relié au prochain affichage
}

// ══════════════════════════════════════════════════════════════════
// ── Export PDF de l'éclaté (FR ou EN) : dessin + nomenclature à jour ──
// ══════════════════════════════════════════════════════════════════
function choisirPDF(){
  const lg = L();
  showModal(`<div class="modal-header"><i class="ti ti-file-type-pdf" style="color:var(--accent)"></i><h2>${TR('Télécharger l’éclaté en PDF')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-group"><label class="form-label">${TR('Langue')}</label>
        <div style="display:flex;gap:16px;font-size:14px">
          <label><input type="radio" name="ecl-pl" value="fr" ${lg==='fr'?'checked':''}> Français</label>
          <label><input type="radio" name="ecl-pl" value="en" ${lg==='en'?'checked':''}> English</label>
          <label><input type="radio" name="ecl-pl" value="sv" ${lg==='sv'?'checked':''}> Svenska</label></div></div>
      <div class="form-group"><label class="form-label">${TR('Contenu')}</label>
        <div style="display:flex;flex-direction:column;gap:6px;font-size:14px">
          <label><input type="radio" name="ecl-ps" value="all" checked> ${TR('Toutes les vues du modèle')} (${E.data.vues.length})</label>
          <label><input type="radio" name="ecl-ps" value="cur"> ${TR('Vue affichée uniquement')} — ${e_(vname(cur()))}</label></div></div>
      <div id="ecl-pmsg" style="font-size:13px;color:var(--text2)"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Annuler')}</button>
      <button class="btn primary" id="ecl-pgo"><i class="ti ti-download"></i> ${TR('Télécharger')}</button></div>`);
  $('ecl-pgo').onclick = async () => {
    const lang = document.querySelector('input[name=ecl-pl]:checked').value;
    const all = document.querySelector('input[name=ecl-ps]:checked').value === 'all';
    const b = $('ecl-pgo'); b.disabled = true;
    try { await exporterPDF(lang, all ? E.data.vues : [cur()], (k, n) => { $('ecl-pmsg').textContent = TR('Préparation') + ` ${k}/${n}…`; }); closeModal(); }
    catch (err) { b.disabled = false; $('ecl-pmsg').innerHTML = '<span style="color:var(--danger)">Erreur : ' + e_(err.message) + '</span>'; }
  };
}
window.choisirPDF = choisirPDF;

// ── Envoi par e-mail de tous les éclatés (PDF français) ──
function envoyerTousEclates(list){
  const today = new Date().toLocaleDateString('fr-FR');
  showModal(`<div class="modal-header"><i class="ti ti-mail-forward" style="color:var(--accent)"></i><h2>${TR('Envoyer des éclatés par e-mail')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div class="form-group"><label class="form-label">${TR('Adresse e-mail du destinataire')} *</label>
        <input class="form-input" id="ecl-m-to" type="email" placeholder="contact@distributeur.fr" autocomplete="email"></div>
      <div class="form-group"><label class="form-label" style="display:flex;align-items:center;gap:10px">${TR('Fiches à joindre (PDF en français)')}
          <span style="margin-left:auto;font-weight:400;text-transform:none;letter-spacing:0">
            <a href="#" id="ecl-m-all" style="color:var(--accent)">${TR('Tout cocher')}</a> · <a href="#" id="ecl-m-none" style="color:var(--accent)">${TR('Tout décocher')}</a></span></label>
        <div id="ecl-m-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:4px 12px;max-height:220px;overflow:auto;border:1px solid var(--border);border-radius:8px;padding:8px 10px">
          ${list.map(m => `<label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer"><input type="checkbox" value="${m.id}" checked> ${e_(m.nom)} <span style="color:var(--text3);font-size:11px">(${m.nb_vues} ${TR('vues')})</span></label>`).join('')}
        </div></div>
      <div id="ecl-m-apercu" style="font-size:13px;color:var(--text2);background:var(--bg);border-radius:8px;padding:10px 12px;line-height:1.55"></div>
      <div style="font-size:12px;color:var(--text3);margin-top:8px"><i class="ti ti-paperclip"></i> <span id="ecl-m-nb"></span> · ${TR('copie à')} sav@eloflex.fr</div>
      <div id="ecl-m-msg" style="font-size:13px;margin-top:10px;min-height:18px"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Annuler')}</button>
      <button class="btn primary" id="ecl-m-go"><i class="ti ti-send"></i> ${TR('Envoyer')}</button></div>`);
  setTimeout(() => { const i = $('ecl-m-to'); if (i) i.focus(); }, 50);
  const coches = () => [...document.querySelectorAll('#ecl-m-list input:checked')].map(i => list.find(m => m.id === +i.value)).filter(Boolean);
  const majApercu = () => {
    const sel = coches(), tous = sel.length === list.length;
    const nb = sel.reduce((n, m) => n + (+m.nb_vues || 0), 0);
    $('ecl-m-nb').textContent = `${sel.length} ${TR('PDF sélectionné(s)')} — ${nb} ${TR('vues')}`;
    $('ecl-m-apercu').innerHTML = `Bonjour,<br>Suite à votre demande le ${today}, veuillez trouver ci-joint ${tous ? "l'ensemble de nos fiches « éclatées » de nos différents modèles Eloflex"
      : `${sel.length > 1 ? 'les fiches « éclatées » de nos modèles' : 'la fiche « éclatée » de notre modèle'} ${sel.map(m => e_(m.nom)).join(', ') || '…'}`}.<br><br>Restant à votre disposition.<br>Bien cordialement<br><i style="color:var(--text3)">+ signature SAV</i>`;
  };
  $('ecl-m-list').addEventListener('change', majApercu);
  $('ecl-m-to').addEventListener('input', () => { $('ecl-m-msg').innerHTML = ''; });
  $('ecl-m-all').onclick = ev => { ev.preventDefault(); document.querySelectorAll('#ecl-m-list input').forEach(i => i.checked = true); majApercu(); };
  $('ecl-m-none').onclick = ev => { ev.preventDefault(); document.querySelectorAll('#ecl-m-list input').forEach(i => i.checked = false); majApercu(); };
  majApercu();
  $('ecl-m-go').onclick = async () => {
    const to = $('ecl-m-to').value.trim(), msg = $('ecl-m-msg'), b = $('ecl-m-go');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { msg.innerHTML = '<span style="color:var(--danger)">' + TR('Adresse e-mail invalide') + '</span>'; return; }
    const sel = coches();
    if (!sel.length) { msg.innerHTML = '<span style="color:var(--danger)">' + TR('Cochez au moins une fiche') + '</span>'; return; }
    const tous = sel.length === list.length;
    b.disabled = true;
    const sauve = E.data, pdfs = [];
    try {
      for (let i = 0; i < sel.length; i++) {
        const m = sel[i];
        msg.innerHTML = `<i class="ti ti-loader-2"></i> ${TR('Préparation des PDF')} ${i + 1}/${sel.length} — ${e_(m.nom)}…`;
        E.data = prepare(await API.get(`/eclates/${m.id}`));
        if (!E.data.vues.length) continue;
        // Images allégées pour l'e-mail (taille des pièces jointes)
        pdfs.push(await exporterPDF('fr', E.data.vues, null, { base64: true, maxPx: 1700, q: 0.72 }));
      }
      // Plusieurs e-mails si les pièces jointes dépassent ~14 Mo (limite de l'envoi)
      const lots = [], MAX = 14 * 1024 * 1024 * 4 / 3; let cur = [], tot = 0;
      pdfs.forEach(p => { if (cur.length && tot + p.data.length > MAX) { lots.push(cur); cur = []; tot = 0; } cur.push(p); tot += p.data.length; });
      if (cur.length) lots.push(cur);
      for (let k = 0; k < lots.length; k++) {
        msg.innerHTML = `<i class="ti ti-loader-2"></i> ${TR('Envoi de l’e-mail')}${lots.length > 1 ? ` ${k + 1}/${lots.length}` : ''}…`;
        await API.post('/eclates/envoyer-mail', { email: to, pdfs: lots[k], partie: k + 1, parties: lots.length, tous, modeles: sel.map(m => m.nom) });
      }
      closeModal();
      if (typeof toast === 'function') toast(`${TR('Éclatés envoyés à')} ${to}${lots.length > 1 ? ` (${lots.length} ${TR('e-mails')})` : ''}`, 'ti-check', 'var(--success)');
    } catch (err) {
      b.disabled = false; msg.innerHTML = '<span style="color:var(--danger)">Erreur : ' + e_(err.message) + '</span>';
    } finally { E.data = sauve; }
  };
}

// Rend le dessin d'une vue (avec bulles corrigées) en image JPEG
async function imageVue(v, o){
  o = o || {};
  const W = +E.data.largeur || 842, H = +E.data.hauteur || 596;
  const [x0, y0, x1, y1] = v.clip || [0, 0, W, H];
  const doc = new DOMParser().parseFromString(await pageSvg(v.page), 'image/svg+xml');
  const sv = doc.documentElement;
  sv.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  sv.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
  const sc = Math.min(4, (o.maxPx || 2600) / (x1 - x0));
  const cw = Math.round((x1 - x0) * sc), ch = Math.round((y1 - y0) * sc);
  sv.setAttribute('width', cw); sv.setAttribute('height', ch);
  let fh = '';
  v.reperes.forEach(b => {
    if (b.deleted){ fh += `<circle cx="${b.cx}" cy="${b.cy}" r="${b.r + 1}" fill="#fff"/>`; return; }
    if (!b.draw) return;
    if (b.newlead && b.px != null){ const dx = b.px - b.cx, dy = b.py - b.cy, Ln = Math.hypot(dx, dy) || 1;
      fh += `<line x1="${b.cx + dx / Ln * b.r}" y1="${b.cy + dy / Ln * b.r}" x2="${b.px}" y2="${b.py}" stroke="#000" stroke-width=".5"/><circle cx="${b.px}" cy="${b.py}" r=".9" fill="#000"/>`; }
    fh += `<circle cx="${b.cx}" cy="${b.cy}" r="${b.r + .6}" fill="#fff" stroke="#000" stroke-width=".5"/><text x="${b.cx}" y="${b.cy}" text-anchor="middle" dominant-baseline="central" font-family="Arial,sans-serif" font-size="${Math.max(7, b.r * 1.05)}" fill="#000">${e_(b.num)}</text>`;
  });
  const g = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
  g.innerHTML = fh; sv.appendChild(g);
  const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(sv));
  const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error(TR('Dessin illisible') + ' (' + vname(v) + ')')); i.src = src; });
  const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch); ctx.drawImage(img, 0, 0, cw, ch);
  return { data: cv.toDataURL('image/jpeg', o.q || 0.9), w: cw, h: ch };
}

async function exporterPDF(lang, vues, prog, opts){
  opts = opts || {};
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('jsPDF indisponible');
  const fr = lang === 'fr', sv = lang === 'sv', d = E.data;
  const t = sv ? { pos: 'Pos.', ref: 'Artikelnummer', des: 'Benämning', qty: 'Antal', parts: 'Reservdelslista', cables: 'Kablar (utan position)',
                   ed: 'Utskriven', p: 'Sida', web: 'Webbplats', sub: 'Delenhet art.nr ', title: 'Sprängskiss', sold: 'säljs separat' }
          : fr ? { pos: 'Repère', ref: 'Référence', des: 'Désignation', qty: 'Qté', parts: 'Nomenclature', cables: 'Câbles (sans repère)',
                   ed: 'Édité le', p: 'Page', web: 'Site web', sub: 'Sous-ensemble réf. ', title: 'Vue éclatée', sold: 'vendu séparément' }
               : { pos: 'Item', ref: 'Part number', des: 'Description', qty: 'Qty', parts: 'Parts list', cables: 'Cables (no item number)',
                   ed: 'Printed on', p: 'Page', web: 'Website', sub: 'Sub-assembly ref. ', title: 'Exploded view', sold: 'sold separately' };
  const nomVue = v => fr ? v.label_fr : sv ? SV(v.label_en) : v.label_en;
  const desig = it => fr ? (it.fr || it.desc_en || '') : sv ? SV(it.desc_en || it.fr || '') : (it.desc_en || it.fr || '');
  const lienSite = fr ? d.lien_web : (d.lien_web_se || d.lien_web);
  const pdf = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const PW = 297, PH = 210, M = 10, BLEU = [31, 92, 140];
  const today = new Date().toLocaleDateString(fr ? 'fr-FR' : sv ? 'sv-SE' : 'en-GB');
  const entete = (titre, sous) => {
    pdf.setFillColor(...BLEU); pdf.rect(0, 0, PW, 15, 'F');
    pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(13);
    pdf.text(`${d.nom} — ${titre}`, M, 9.5);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.5);
    pdf.text([d.ref_modele ? (fr ? 'Réf. ' : sv ? 'Art.nr ' : 'Ref. ') + d.ref_modele : '', sous || ''].filter(Boolean).join('   ·   '), PW - M, 9.5, { align: 'right' });
    pdf.setTextColor(0, 0, 0);
  };
  const pied = () => {
    pdf.setFontSize(7.5); pdf.setTextColor(120, 120, 120);
    pdf.text(`Eloflex — ${t.title} ${d.nom}${d.date_doc ? ' (' + d.date_doc + ')' : ''} — ${t.ed} ${today}`, M, PH - 5);
    if (lienSite){ pdf.setTextColor(...BLEU); pdf.textWithLink(`${t.web} : ${lienSite}`, PW / 2 + 10, PH - 5, { url: lienSite }); }
    pdf.setTextColor(0, 0, 0);
  };
  let first = true;
  for (let k = 0; k < vues.length; k++){
    const v = vues[k]; prog && prog(k + 1, vues.length);
    const im = await imageVue(v, opts);
    if (!first) pdf.addPage(); first = false;
    const sous = v.assembly_ref ? t.sub + v.assembly_ref : '';
    entete(nomVue(v), sous);
    // dessin (gauche) + nomenclature (droite) si elle tient, sinon pages suivantes
    const rows = v.items.map(it => [it.pos || '', it.ref || '', desig(it) + (it.note && /separat|séparé/i.test(it.note) ? ' (' + t.sold + ')' : ''), it.qty != null ? String(it.qty) : '']);
    const cab = v.extras.map(it => ['', it.ref || '', desig(it), it.qty != null ? String(it.qty) : '']);
    const tableW = 112, top = 20, bas = PH - 10;
    const dw = PW - 2 * M - tableW - 6, dh = bas - top;
    const k2 = Math.min(dw / im.w, dh / im.h);
    pdf.addImage(im.data, 'JPEG', M + (dw - im.w * k2) / 2, top + (dh - im.h * k2) / 2, im.w * k2, im.h * k2);
    // tableau
    const cols = [{ w: 13, a: 'center' }, { w: 30 }, { w: 58 }, { w: 11, a: 'center' }];
    let x0 = PW - M - tableW, y = top;
    const ligneH = 4.6;
    const head = () => {
      pdf.setFillColor(...BLEU); pdf.rect(x0, y, tableW, 6, 'F');
      pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8);
      let cx = x0; [t.pos, t.ref, t.des, t.qty].forEach((h, i) => { pdf.text(h, cols[i].a === 'center' ? cx + cols[i].w / 2 : cx + 1.5, y + 4.1, { align: cols[i].a === 'center' ? 'center' : 'left' }); cx += cols[i].w; });
      pdf.setTextColor(0, 0, 0); pdf.setFont('helvetica', 'normal'); y += 6;
    };
    const nouvellePage = () => { pied(); pdf.addPage(); entete(nomVue(v) + ' — ' + t.parts, sous); x0 = M; y = top; head(); };
    head();
    const all = rows.concat(cab.length ? [['§', t.cables, '', '']] : [], cab);
    all.forEach((r, i) => {
      if (r[0] === '§'){
        if (y + 6 > bas) nouvellePage();
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8); pdf.text(r[1], x0 + 1.5, y + 4); pdf.setFont('helvetica', 'normal'); y += 6; return;
      }
      pdf.setFontSize(7.6);
      const lines = pdf.splitTextToSize(r[2], cols[2].w - 3);
      const h = Math.max(ligneH, lines.length * 3.3 + 1.4);
      if (y + h > bas) nouvellePage();
      if (i % 2) { pdf.setFillColor(242, 245, 248); pdf.rect(x0, y, tableW, h, 'F'); }
      let cx = x0;
      [r[0], r[1], lines, r[3]].forEach((val, j) => {
        if (cols[j].a === 'center') pdf.text(String(val), cx + cols[j].w / 2, y + 3.3, { align: 'center' });
        else pdf.text(val, cx + 1.5, y + 3.3);
        cx += cols[j].w;
      });
      pdf.setDrawColor(220, 225, 230); pdf.line(x0, y + h, x0 + tableW, y + h);
      y += h;
    });
    pied();
  }
  // numéros de page
  const n = pdf.getNumberOfPages();
  for (let i = 1; i <= n; i++){ pdf.setPage(i); pdf.setFontSize(7.5); pdf.setTextColor(120, 120, 120); pdf.text(`${t.p} ${i}/${n}`, PW - M, PH - 5, { align: 'right' }); }
  const propre = x => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
  const nomFic = (fr ? 'Eclate_' : sv ? 'Sprangskiss_' : 'Exploded_view_') + propre(d.nom) + (vues.length === 1 && E.data.vues.length > 1 ? '_' + propre(nomVue(vues[0])).slice(0, 40) : '') + '_' + lang.toUpperCase() + '.pdf';
  if (opts.base64) return { nom: nomFic, data: pdf.output('datauristring').split(',')[1] };
  pdf.save(nomFic);
}

// ══════════════════════════════════════════════════════════════════
// Demande de devis de pièces détachées (espace distributeur + équipe)
// ══════════════════════════════════════════════════════════════════
const estDistrib = () => typeof window.estDistributeur === 'function' && window.estDistributeur();
// Demande de devis : ouverte à tout utilisateur qui a accès aux éclatés (distributeurs, équipe, comptes étrangers)
// ── Bon de commande Suède depuis les éclatés (Brice, Frédéric, Lyes, Linnea, Olivier) ──
function bcSuedeFauteuil(m){
  const cfg = (E.bcCfg || {})[m.id] || {};
  bcSuedeChoisir({ catalogue_id: cfg.catalogue_id || null, reference: cfg.reference || m.ref_modele || '', designation: cfg.designation || m.nom || '',
    note: cfg.note || '', fauteuil: true });
}
// Administrateur : article commandé par « Commander ce fauteuil » (catalogue, référence, texte du bon, configuration par défaut)
async function bcSuedeLienModele(m){
  const cfg = (E.bcCfg || {})[m.id] || {};
  E._bclM = m; E._bclCat = cfg.catalogue_id || null;
  showModal(`<div class="modal-header"><h3><i class="ti ti-truck-delivery"></i>${TR('Commander ce fauteuil')} — ${e_(m.nom)}</h3><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div style="font-size:13px;color:var(--text2);margin-bottom:10px">${TR('Article ajouté au bon de commande Suède quand on clique sur « Commander ce fauteuil ». Réglage réservé à l’administrateur.')}</div>
      <div class="form-group" style="position:relative"><label class="form-label">${TR('Article du catalogue (facultatif)')}</label>
        <input class="form-input" id="bcl-q" placeholder="${TR('Rechercher par référence ou désignation…')}" autocomplete="off" oninput="bcSuedeLienCherche(this.value)">
        <div id="bcl-sug" style="position:absolute;left:0;right:0;top:100%;background:#fff;border:0.5px solid var(--border);border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.12);z-index:60;max-height:240px;overflow:auto;display:none"></div>
        <div id="bcl-cat" style="font-size:12.5px;margin-top:4px;color:var(--success)">${cfg.catalogue_id ? '<i class="ti ti-link"></i> ' + e_(cfg.reference) + ' — ' + TR('relié au catalogue') : ''}</div></div>
      <div class="form-group"><label class="form-label">${TR('Référence sur le bon')}</label><input class="form-input mono" id="bcl-ref" value="${e_(cfg.reference || m.ref_modele || '')}"></div>
      <div class="form-group"><label class="form-label">${TR('Désignation sur le bon (anglais de préférence)')}</label><input class="form-input" id="bcl-des" value="${e_(cfg.designation || m.nom || '')}"></div>
      <div class="form-group"><label class="form-label">${TR('Configuration proposée par défaut')}</label><input class="form-input" id="bcl-note" value="${e_(cfg.note || '')}" placeholder="e.g. black, joystick right"></div>
    </div>
    <div class="modal-footer"><button class="btn" onclick="closeModal()">${TR('Annuler')}</button><button class="btn primary" onclick="bcSuedeLienSauver()"><i class="ti ti-check"></i>${TR('Enregistrer')}</button></div>`);
}
let _bclCatalogue = null, _bclT = null;
function bcSuedeLienCherche(q){
  clearTimeout(_bclT);
  _bclT = setTimeout(async () => {
    const box = $('bcl-sug'); if (!box) return;
    q = String(q || '').trim().toLowerCase(); if (q.length < 2) { box.style.display = 'none'; return; }
    if (!_bclCatalogue) { try { _bclCatalogue = await API.get('/catalogue'); } catch (_) { _bclCatalogue = []; } }
    const n = x => String(x || '').toLowerCase(), qc = normRef(q);
    E._bclRes = _bclCatalogue.filter(c => n(c.ref).includes(q) || n(c.designation).includes(q) || n(c.ref_fournisseur).includes(q) || (qc && normRef(c.ref).includes(qc))).slice(0, 12);
    box.innerHTML = E._bclRes.length ? E._bclRes.map((c, i) => `<div onmousedown="event.preventDefault();bcSuedeLienChoix(${i})" style="padding:9px 12px;cursor:pointer;border-bottom:1px solid var(--border);font-size:13px"><b class="mono">${e_(c.ref)}</b> — ${e_(c.designation)}</div>`).join('')
      : `<div style="padding:8px 12px;font-size:13px;color:var(--text3)">${TR('Aucun résultat')}</div>`;
    box.style.display = '';
  }, 200);
}
function bcSuedeLienChoix(i){
  const c = (E._bclRes || [])[i]; if (!c) return;
  E._bclCat = c.id; $('bcl-ref').value = c.ref || ''; if (!$('bcl-des').value.trim() || $('bcl-des').value === (E._bclM && E._bclM.nom)) $('bcl-des').value = c.designation || '';
  $('bcl-cat').innerHTML = '<i class="ti ti-link"></i> ' + e_(c.ref) + ' — ' + TR('relié au catalogue');
  $('bcl-sug').style.display = 'none'; $('bcl-q').value = '';
}
async function bcSuedeLienSauver(){
  const m = E._bclM; if (!m) return;
  try {
    await API.put(`/eclates-bc-suede/modele/${m.id}`, { catalogue_id: E._bclCat, reference: $('bcl-ref').value.trim(), designation: $('bcl-des').value.trim(), note: $('bcl-note').value.trim() });
    const r = await API.get('/eclates-bc-suede'); E.bcCfg = r.modeles || {};
    closeModal(); if (typeof toast === 'function') toast(TR('Article de commande enregistré'), 'ti-check', 'var(--success)');
  } catch (err) { if (typeof toast === 'function') toast(err.message, 'ti-alert-circle', 'var(--danger)'); }
}
window.bcSuedeLienCherche = bcSuedeLienCherche;
window.bcSuedeLienChoix = bcSuedeLienChoix;
window.bcSuedeLienSauver = bcSuedeLienSauver;
function bcSuedePiece(it){
  bcSuedeChoisir({ catalogue_id: it.cat_id || null, reference: it.ref || '',
    designation: (it.cat_designation || it.fr || it.desc_en || label(it) || '') });
}
// Seuls les modèles L, F, P, D2 et R ont pantographe, protège-vêtements et kit feux de série
function bcAOptions(art){
  let r = String(art.reference || '').replace(/\s+/g, '').toUpperCase(); if (/^350006\d/.test(r)) r = '7' + r;
  if (/^7350006(080067|080685|080531|080616|086007)(-|$)/.test(r) || /^ESSAI-(L|F|P|D2|R)-\d{2}CM$/.test(r)) return true;
  const m = /mod[eè]le\s+([A-Z][0-9]?)\b/i.exec(art.designation || '') || /eloflex\s+([A-Z][0-9]?)\b/i.exec(art.designation || '');
  return !!m && ['L', 'F', 'P', 'D2', 'R'].includes(m[1].toUpperCase());
}
async function bcSuedeChoisir(art){
  let d;
  try { d = await API.get('/eclates-bc-suede'); } catch (err) { if (typeof toast === 'function') toast(err.message, 'ti-alert-circle', 'var(--danger)'); return; }
  if (!d.autorise) return;
  E._bcArt = art;
  const dernier = E._bcDernier && d.en_attente.some(x => x.id === E._bcDernier) ? E._bcDernier : '';
  const dFr = x => x ? new Date(x).toLocaleDateString('fr-FR') : '';
  const opt = (val, coche, html) => `<label style="display:flex;gap:10px;align-items:flex-start;padding:9px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:6px;cursor:pointer">
    <input type="radio" name="bc-cible" value="${val}" ${coche ? 'checked' : ''} style="margin-top:3px"><div style="flex:1;font-size:13.5px">${html}</div></label>`;
  showModal(`
    <div class="modal-header"><h3><i class="ti ti-truck-delivery"></i>${TV('Ajouter à un bon de commande Suède')}</h3>
      <button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      <div style="background:var(--bg);border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:14px">
        ${art.reference ? `<span class="mono" style="font-weight:700">${e_(art.reference)}</span> — ` : ''}<b>${e_(art.designation)}</b></div>
      <div style="display:grid;grid-template-columns:110px 1fr;gap:10px">
        <div class="form-group"><label class="form-label">${TV('Quantité')}</label><input class="form-input" type="number" min="1" max="999" id="bc-qte" value="1"></div>
        <div class="form-group"><label class="form-label">${TV('Configuration / options / accessoires (facultatif)')}</label>
          <input class="form-input" id="bc-note" value="${e_(art.note || '')}" placeholder="${art.fauteuil ? 'e.g. black, headrest, bag' : ''}"></div>
      </div>
      ${art.fauteuil && bcAOptions(art) ? `<div class="form-group"><label class="form-label">${TV('Accessoires de série')}</label>
        <div style="display:flex;flex-wrap:wrap;gap:6px 18px;font-size:13px">
          ${[['droit', 'Joystick mount swing-away right'], ['protections', 'Side guards'], ['feux', 'Direction and brakelight kit']].map(([k, l]) => `<label style="display:inline-flex;gap:5px;align-items:center;cursor:pointer"><input type="checkbox" id="bc-opt-${k}" checked> ${l}</label>`).join('')}
          <label style="display:inline-flex;gap:5px;align-items:center;cursor:pointer"><input type="checkbox" id="bc-opt-gauche"> <b style="color:#b42828">${TV('Gaucher')}</b> (IMPORTANT : LEFT HANDED)</label>
        </div></div>` : ''}
      ${opt('', !dernier, `<b><i class="ti ti-plus"></i> ${TV('Nouveau bon de commande')}</b> <span class="mono" style="color:var(--text3)">${e_(d.prochain_numero)}</span>
        <div style="font-size:12px;color:var(--text3)">${TV('livraison Paris par défaut, modifiable dans le bon')}</div>`)}
      <div style="font-size:12px;font-weight:600;color:var(--text2);text-transform:uppercase;margin:10px 0 6px">${TV('Bons en attente (non envoyés)')}</div>
      ${d.en_attente.length ? d.en_attente.map(b => opt(b.id, b.id === dernier, `<span class="mono" style="font-weight:700">${e_(b.numero_bc)}</span>
          <span class="badge" style="${b.etape === 'validee' ? 'background:#e6f0fb;color:#1F5C8C' : 'background:#eef0f3;color:#555'}">${TV(b.etape === 'validee' ? 'Validée' : 'Brouillon')}</span>
          ${b.reference_client ? `<span style="color:var(--text3)"> · ${TR('Réf.')} ${e_(b.reference_client)}</span>` : ''}
          <div style="font-size:12px;color:var(--text3)">${TV('Livrer à')} ${e_(b.livraison_nom || '—')} · ${b.nb_articles} ${TV('article(s)')} · ${e_(b.cree_par || '')} ${dFr(b.created_at)}</div>`)).join('')
        : `<div style="font-size:13px;color:var(--text3);padding:4px 0 8px">${TV('Aucun bon en attente.')}</div>`}
      <div id="bc-avert" style="display:none;font-size:12.5px;color:#9a5b00;margin-top:4px"><i class="ti ti-alert-triangle"></i> ${TV('Ce bon était validé : il repasse en brouillon et devra être revalidé.')}</div>
    </div>
    <div class="modal-footer">
      <button class="btn" onclick="closeModal()">${TV('Annuler')}</button>
      <button class="btn primary" id="bc-ok" onclick="bcSuedeValider()"><i class="ti ti-check"></i>${TV('Ajouter')}</button>
    </div>`);
  const majAvert = () => { const v = (document.querySelector('input[name=bc-cible]:checked') || {}).value; const b = d.en_attente.find(x => String(x.id) === v); $('bc-avert').style.display = b && b.etape === 'validee' ? '' : 'none'; };
  document.querySelectorAll('input[name=bc-cible]').forEach(r => r.addEventListener('change', majAvert)); majAvert();
  const q = $('bc-qte'); if (q) { q.focus(); q.select(); }
}
async function bcSuedeValider(){
  const art = E._bcArt; if (!art) return;
  const cible = (document.querySelector('input[name=bc-cible]:checked') || {}).value || '';
  const btn = $('bc-ok'); if (btn) btn.disabled = true;
  try {
    const r = await API.post('/eclates-bc-suede/ajouter', { commande_id: cible ? +cible : null, lignes: [{ catalogue_id: art.catalogue_id, reference: art.reference,
      designation: art.designation, note: ($('bc-note') || {}).value || '', options: $('bc-opt-droit') ? { droit: $('bc-opt-droit').checked, protections: $('bc-opt-protections').checked, feux: $('bc-opt-feux').checked, gauche: $('bc-opt-gauche').checked } : null, quantite: Math.max(1, parseInt(($('bc-qte') || {}).value) || 1) }] });
    E._bcDernier = r.id;
    const ouvrir = typeof hasAccess !== 'function' || hasAccess('commande-suede');
    showModal(`
      <div class="modal-header"><h3><i class="ti ti-circle-check" style="color:var(--success)"></i>${e_(art.reference || art.designation)} ${TV('ajouté au bon')} ${e_(r.numero_bc)}</h3>
        <button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
      ${r.revalider ? `<div class="modal-body"><div style="font-size:13px;color:#9a5b00"><i class="ti ti-alert-triangle"></i> ${TV('Ce bon était validé : il repasse en brouillon et devra être revalidé.')}</div></div>` : ''}
      <div class="modal-footer">
        <button class="btn" onclick="closeModal()">${TV('Continuer')}</button>
        ${ouvrir ? `<button class="btn primary" onclick="bcSuedeOuvrir(${r.id})"><i class="ti ti-arrow-right"></i>${TV('Ouvrir le bon de commande')}</button>` : ''}
      </div>`);
  } catch (err) { if (btn) btn.disabled = false; if (typeof toast === 'function') toast(err.message, 'ti-alert-circle', 'var(--danger)'); }
}
function bcSuedeOuvrir(id){
  if (typeof closeModal === 'function') closeModal();
  window._CSPO = Object.assign(window._CSPO || {}, { vue: 'edition', id, cs: null, modifie: false });
  if (typeof setView === 'function') setView('commande-suede', { garderPO: true });
}
window.bcSuedeValider = bcSuedeValider;
window.bcSuedeOuvrir = bcSuedeOuvrir;

function peutCommander(){
  if (estDistrib()) return true;
  if (typeof isAdmin === 'function' && isAdmin()) return true;
  return typeof hasAccess === 'function' ? hasAccess('eclates') : true;
}
const CLE_PANIER = () => 'ecl_panier_' + ((typeof CURRENT_USER !== 'undefined' && CURRENT_USER && (CURRENT_USER.distributeur ? 'd' + CURRENT_USER.distributeur.client_id : 'u' + CURRENT_USER.id)) || 'x');
function panierLire(){ try { return JSON.parse(localStorage.getItem(CLE_PANIER()) || '[]') || []; } catch (_) { return E._panier || []; } }
function panierEcrire(p){ E._panier = p; try { localStorage.setItem(CLE_PANIER(), JSON.stringify(p)); } catch (_) {} majBadgePanier(); }
function panierNb(){ return panierLire().reduce((s, l) => s + (parseInt(l.qte) || 0), 0); }
function boutonPanier(){ cssPanier(); const n = panierNb(); return `<button class="btn" id="ecl-panier" onclick="ouvrirPanier()" title="${TV('Demande de devis de pièces détachées')}"><i class="ti ti-file-invoice"></i> ${TV('Demande de devis')}<span class="ecl-pan-badge" id="ecl-pan-n" style="${n ? '' : 'display:none'}">${n}</span></button>`; }
function majBadgePanier(){ const b = $('ecl-pan-n'); if (!b) return; const n = panierNb(); b.textContent = n; b.style.display = n ? '' : 'none'; }
function panierAjouter(it){
  const p = panierLire();
  const cle = normRef(it.ref) || ('L' + it.id);
  const ex = p.find(l => l.cle === cle);
  if (ex) ex.qte = (parseInt(ex.qte) || 1) + 1;
  else p.push({ cle, ref: it.ref || '', designation: (L() === 'fr' ? (it.cat_designation || it.fr || it.desc_en) : (it.desc_en || label(it) || it.fr)) || '', modele: E.data ? E.data.nom : '',
    qte: 1, pu: (it.cat_id && it.cat_prix_distrib != null && !it.cat_masque) ? +it.cat_prix_distrib : null, tva: it.cat_tva != null ? +it.cat_tva : null });
  panierEcrire(p);
  if (typeof toast === 'function') toast((it.ref ? it.ref + ' — ' : '') + TV('ajouté à la demande de devis'), 'ti-file-plus');
}
const eurF = v => (Math.round((+v || 0) * 100) / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
function totaux(p){
  let ht = 0, tva = 0, surDevis = 0;
  p.forEach(l => { if (l.pu == null) { surDevis++; return; } const t = l.pu * (parseInt(l.qte) || 1); ht += t; tva += t * ((l.tva != null ? l.tva : 20) / 100); });
  return { ht, tva, ttc: ht + tva, surDevis };
}
async function ouvrirPanier(){
  const p = panierLire();
  let moi = {}; try { moi = await API.get('/espace/moi'); } catch (_) {}
  const c = moi.client || {};
  const adrFiche = [c.nom, c.adresse, c.adresse2, [c.cp, c.ville].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  E._moi = moi;
  const f = E._panForm = E._panForm || {};
  const v = (k, d) => e_(f[k] != null ? f[k] : (d || ''));
  // Coordonnées pré-remplies depuis la fiche du distributeur connecté (modifiables)
  const defCo = moi.interne ? { magasin: '', nom: moi.nom || '', mail: moi.email || '' } : {
    magasin: c.nom || '', nom: c.contact || '', adresse: [c.adresse, c.adresse2].filter(Boolean).join(', '), cp: c.cp || '', ville: c.ville || '',
    tel: c.tel || c.portable || '', mail: moi.email || String(c.email || '').split(/[,;\s]+/)[0] || '' };
  E._defCo = defCo;
  showModal(`<div class="modal-header"><i class="ti ti-file-invoice" style="color:var(--accent)"></i><h2>${TV('Demande de devis — pièces détachées')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
    <div class="modal-body">
      ${p.length ? '' : `<div style="font-size:13.5px;color:var(--text2);background:var(--bg);border-radius:10px;padding:12px 14px;margin-bottom:6px"><i class="ti ti-info-circle"></i> ${TV('Ouvrez un éclaté et cliquez sur « Ajouter au devis » à côté des pièces souhaitées. Vous pouvez aussi ajouter une pièce que vous ne trouvez pas, ou simplement décrire votre besoin dans « Informations complémentaires ».')}</div>`}
      <div id="ecl-pan-lignes"></div>
      <div style="margin-top:8px"><button class="btn sm" onclick="panierLigneLibre()"><i class="ti ti-plus"></i>${TV('Ajouter une pièce non trouvée dans les éclatés')}</button></div>
      <div class="form-group" style="margin-top:14px"><label class="form-label">${TV('Photos')}</label>
        <div style="font-size:12.5px;color:var(--text2);margin-bottom:6px">${TV('Photos de la pièce ou de la zone concernée (facultatif) : utile quand la pièce n’est pas vendue séparément ou difficile à identifier.')}</div>
        <div id="pan-photos" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center"></div>
        <input type="file" id="pan-photo-in" accept="image/*" multiple style="display:none" onchange="panierPhotosAjout(this.files); this.value=''">
      </div>
      <div class="form-group" style="margin-top:14px"><label class="form-label">${TV('Informations complémentaires')}</label>
        <textarea class="form-input" id="pan-com" rows="4" oninput="panierForm('com',this.value)" placeholder="${TV('Tout ce qui peut nous aider : n° de série du fauteuil, description d’une pièce introuvable, urgence, contraintes de livraison, question…')}">${v('com')}</textarea></div>
      <div class="form-group"><label class="form-label">${TV('Votre référence')}</label><input class="form-input" id="pan-ref" oninput="panierForm('ref',this.value)" value="${v('ref')}" placeholder="${TV('ex. n° de dossier patient, n° interne…')}"></div>
      <div class="form-label" style="font-weight:700;margin:6px 0 6px">${TV('Vos coordonnées')}</div>
      ${panierBlocCoord('', f, defCo)}
      <label style="display:flex;gap:8px;align-items:center;margin:12px 0 6px;font-weight:600;cursor:pointer"><input type="checkbox" id="pan-diff" ${f.diff ? 'checked' : ''} onchange="panierForm('diff',this.checked);document.getElementById('pan-livr').style.display=this.checked?'':'none'"> ${TV('Adresse de livraison différente')}</label>
      <div id="pan-livr" style="${f.diff ? '' : 'display:none'}"><div class="form-label" style="font-weight:700;margin:4px 0 6px">${TV('Adresse de livraison')}</div>${panierBlocCoord('l_', f, {})}</div>
      <div style="font-size:12px;color:var(--text3)">${p.some(l => l.pu != null) ? TV('Montants indicatifs, tarifs distributeur HT en vigueur, hors frais de port. Eloflex vous adresse le devis définitif (frais de port et délai compris).') : TV('Eloflex vous adresse le devis : prix, frais de port et délai de livraison.')}</div>
      <div id="pan-msg" style="font-size:13px;margin-top:6px;min-height:16px"></div>
    </div>
    <div class="modal-footer" style="flex-wrap:wrap">
      ${p.length ? `<button class="btn danger" style="margin-right:auto" onclick="viderPanier()"><i class="ti ti-trash"></i>${TV('Vider')}</button>` : ''}
      <button class="btn" onclick="closeModal()">${TV('Continuer mes recherches')}</button>
      <button class="btn" onclick="bonCommandePDF(false)"><i class="ti ti-file-type-pdf"></i>${TV('Télécharger le PDF')}</button>
      ${peutCommander() ? `<button class="btn primary" id="pan-envoyer" onclick="bonCommandePDF(true)"><i class="ti ti-send"></i>${TV('Envoyer la demande de devis à Eloflex')}</button>` : ''}
    </div>`);
  const m = document.querySelector('#modal-area .modal'); if (m) m.style.maxWidth = '900px';
  dessinerLignesPanier(); dessinerPhotosPanier();
}

// ── Photos jointes à la demande de devis (gardées en mémoire, réduites avant envoi) ──
const PHOTOS_MAX = 8, PHOTO_DIM = 1600;
function photosPanier(){ return E._panPhotos = E._panPhotos || []; }
function dessinerPhotosPanier(){
  const box = $('pan-photos'); if (!box) return;
  const ph = photosPanier();
  box.innerHTML = ph.map((f, i) => `<div style="position:relative;width:92px;height:92px;border-radius:10px;overflow:hidden;border:1px solid var(--border,#e5e7eb);background:var(--bg)">
      <img src="${f.data}" alt="" style="width:100%;height:100%;object-fit:cover">
      <button type="button" title="${TV('Retirer la photo')}" onclick="panierPhotoRetirer(${i})" style="position:absolute;top:4px;right:4px;width:24px;height:24px;border-radius:50%;border:none;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;font-size:14px;line-height:24px;padding:0">×</button></div>`).join('')
    + (ph.length < PHOTOS_MAX ? `<button type="button" class="btn sm" onclick="document.getElementById('pan-photo-in').click()"><i class="ti ti-camera-plus"></i>${TV('Ajouter des photos')}</button>` : '')
    + `<span style="font-size:12px;color:var(--text3)">${ph.length}/${PHOTOS_MAX}</span>`;
}
function reduirePhoto(file){
  return new Promise((ok, ko) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const k = Math.min(1, PHOTO_DIM / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h); cx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      ok({ nom: String(file.name || 'photo').replace(/\.[^.]+$/, '').replace(/[^\w\-]+/g, '_').slice(0, 40) + '.jpg', data: cv.toDataURL('image/jpeg', 0.82), w, h });
    };
    img.onerror = () => { URL.revokeObjectURL(url); ko(new Error(file.name)); };
    img.src = url;
  });
}
async function panierPhotosAjout(files){
  const ph = photosPanier(), mm = $('pan-msg');
  const liste = [...(files || [])].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|webp)$/i.test(f.name || ''));
  if (mm) mm.innerHTML = `<span style="color:var(--text2)">${TV('Préparation des photos…')}</span>`;
  const erreurs = [];
  for (const f of liste) {
    if (ph.length >= PHOTOS_MAX) { erreurs.push(`${PHOTOS_MAX} ${TV('photos maximum.')}`); break; }
    try { ph.push(await reduirePhoto(f)); } catch (e) { erreurs.push(`${TV('Impossible de lire cette image :')} ${e.message}`); }
  }
  if (mm) mm.innerHTML = erreurs.length ? `<span style="color:var(--danger)">${e_(erreurs.join(' · '))}</span>` : '';
  dessinerPhotosPanier();
}
function panierPhotoRetirer(i){ photosPanier().splice(i, 1); dessinerPhotosPanier(); }
const PAN_CO = [['magasin', 'Nom du magasin'], ['nom', 'Nom Prénom'], ['adresse', 'Adresse'], ['cp', 'CP'], ['ville', 'Ville'], ['tel', 'Téléphone'], ['mail', 'Mail']];
function panierBlocCoord(pre, f, def){
  const val = k => e_(f[pre + k] != null ? f[pre + k] : (def[k] || ''));
  const req = k => pre === '' || (k !== 'tel' && k !== 'mail');
  const ch = (k, lab, span, type) => `<div class="form-group" style="margin:0;grid-column:${span}"><label class="form-label">${TV(lab)}${req(k) ? ' *' : ''}</label><input class="form-input" type="${type || 'text'}" id="pan-${pre}${k}" oninput="panierForm('${pre}${k}',this.value);this.style.borderColor=''" value="${val(k)}"></div>`;
  return `<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 10px">${ch('magasin', 'Nom du magasin', '1/-1')}${ch('nom', 'Nom Prénom', '1/-1')}${ch('adresse', 'Adresse', '1/-1')}${ch('cp', 'CP', 'auto')}${ch('ville', 'Ville', 'span 2')}${ch('tel', 'Téléphone', 'auto', 'tel')}${ch('mail', 'Mail', 'span 2', 'email')}</div>`;
}
function panierCoord(pre){ const o = {}; PAN_CO.forEach(([k]) => { o[k] = String(($('pan-' + pre + k) || {}).value || '').trim(); }); return o; }
function panierCoordValide(){
  const co = panierCoord(''), diff = !!($('pan-diff') || {}).checked, li = panierCoord('l_');
  const manque = PAN_CO.map(([k]) => k).filter(k => !co[k]).map(k => 'pan-' + k);
  if (co.mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(co.mail)) manque.push('pan-mail');
  if (diff) ['magasin', 'nom', 'adresse', 'cp', 'ville'].filter(k => !li[k]).forEach(k => manque.push('pan-l_' + k));
  manque.forEach(id => { const el = $(id); if (el) el.style.borderColor = 'var(--danger)'; });
  if (manque.length) { const mm = $('pan-msg'); if (mm) mm.innerHTML = '<span style="color:var(--danger)">' + TV('Merci de compléter les champs obligatoires (en rouge).') + '</span>'; const el = $(manque[0]); if (el) el.focus(); return null; }
  return { co, diff, li };
}
const panierAdrTexte = o => [o.magasin, o.nom, o.adresse, [o.cp, o.ville].filter(Boolean).join(' '), o.tel ? 'Tél. ' + o.tel : '', o.mail].filter(Boolean).join('\n');
function panierForm(k, val){ (E._panForm = E._panForm || {})[k] = val; const mm = $('pan-msg'); if (mm) mm.innerHTML = ''; }
function panierLigneLibre(){
  const p = panierLire();
  p.push({ cle: 'LIBRE' + Date.now(), ref: '', designation: '', modele: '', qte: 1, pu: null, tva: null, libre: true });
  panierEcrire(p); dessinerLignesPanier();
  setTimeout(() => { const ins = document.querySelectorAll('#ecl-pan-tbl .pan-libre-des'); if (ins.length) ins[ins.length - 1].focus(); }, 50);
}
function panierLibre(i, k, val){ const p = panierLire(); if (!p[i]) return; p[i][k] = String(val || '').slice(0, k === 'ref' ? 60 : 250); panierEcrire(p); }
function dessinerLignesPanier(){
  const box = $('ecl-pan-lignes'); if (!box) return;
  const p = panierLire(); if (!p.length) { box.innerHTML = ''; return; }
  const t = totaux(p);
  box.innerHTML = `<div class="table-wrap"><table id="ecl-pan-tbl"><thead><tr><th>${TV('Référence')}</th><th>${TV('Désignation')}</th><th style="width:78px">${TV('Qté')}</th><th style="text-align:right">${TV('PU HT')}</th><th style="text-align:right">${TV('Total HT')}</th><th></th></tr></thead><tbody>
    ${p.map((l, i) => `${l.libre
      ? `<tr><td><input class="form-input mono" style="padding:4px 6px;font-size:12px;min-width:90px" placeholder="${TV('Réf. (si connue)')}" value="${e_(l.ref)}" onchange="panierLibre(${i},'ref',this.value)"></td><td><input class="form-input pan-libre-des" style="padding:4px 6px" placeholder="${TV('Description de la pièce, modèle du fauteuil…')}" value="${e_(l.designation)}" onchange="panierLibre(${i},'designation',this.value)"></td>`
      : `<tr><td class="mono" style="white-space:nowrap">${e_(l.ref || '—')}</td><td>${e_(l.designation)}${l.modele ? `<div style="font-size:11px;color:var(--text3)">${e_(l.modele)}</div>` : ''}</td>`}
      <td><input class="form-input" type="number" min="1" max="999" value="${parseInt(l.qte) || 1}" style="padding:4px 6px" onchange="panierQte(${i}, this.value)"></td>
      <td style="text-align:right;white-space:nowrap">${l.pu != null ? eurF(l.pu) : '<span style="color:var(--text3)">' + TV('sur devis') + '</span>'}</td>
      <td style="text-align:right;white-space:nowrap;font-weight:600">${l.pu != null ? eurF(l.pu * (parseInt(l.qte) || 1)) : '—'}</td>
      <td><button class="btn sm" title="${TV('Retirer')}" onclick="panierRetirer(${i})"><i class="ti ti-x"></i></button></td></tr>`).join('')}
    </tbody></table></div>
    ${p.every(l => l.pu == null) ? `<div style="text-align:right;font-size:13px;color:var(--text2);margin-top:8px"><i class="ti ti-info-circle"></i> ${TV('Les prix et les frais de port vous seront communiqués dans le devis Eloflex.')}</div>` : `
    <div style="display:flex;justify-content:flex-end;margin-top:8px"><table style="font-size:13.5px">
      <tr><td style="padding:2px 14px;color:var(--text2)">${TV('Total HT')}</td><td style="text-align:right;font-weight:700">${eurF(t.ht)}</td></tr>
      <tr><td style="padding:2px 14px;color:var(--text2)">${TV('TVA')}</td><td style="text-align:right">${eurF(t.tva)}</td></tr>
      <tr><td style="padding:2px 14px;color:var(--text2)">${TV('Total TTC')}</td><td style="text-align:right;font-weight:700">${eurF(t.ttc)}</td></tr>
      ${t.surDevis ? `<tr><td colspan="2" style="padding:2px 14px;font-size:12px;color:#b45309">${t.surDevis} ${TV('pièce(s) hors tarif : prix communiqué dans le devis')}</td></tr>` : ''}
      <tr><td colspan="2" style="padding:2px 14px;font-size:12px;color:var(--text3);text-align:right">${TV('Hors frais de port (ajoutés dans le devis)')}</td></tr>
    </table></div>`}`;
}
function panierQte(i, v){ const p = panierLire(); if (!p[i]) return; p[i].qte = Math.max(1, Math.min(999, parseInt(v) || 1)); panierEcrire(p); dessinerLignesPanier(); }
function panierRetirer(i){ const p = panierLire(); p.splice(i, 1); panierEcrire(p); dessinerLignesPanier(); }
function viderPanier(){ if (!confirm(TV('Vider la demande de devis ?'))) return; panierEcrire([]); E._panPhotos = []; ouvrirPanier(); }

async function bonCommandePDF(envoyer){
  const p = panierLire().filter(l => !l.libre || String(l.designation || l.ref || '').trim());
  const moi = E._moi || {}, c = moi.client || {};
  const coord = panierCoordValide(); if (!coord) return;
  const ref = ($('pan-ref') || {}).value || '', com = ($('pan-com') || {}).value || '';
  const adr = panierAdrTexte(coord.diff ? coord.li : coord.co);
  const photos = photosPanier().slice();
  if (!p.length && !com.trim() && !photos.length) { const mm = $('pan-msg'); if (mm) mm.innerHTML = '<span style="color:var(--danger)">' + TV('Ajoutez au moins une pièce, une photo ou décrivez votre besoin dans « Informations complémentaires ».') + '</span>'; return; }
  const distrib = coord.co.magasin || (moi.interne ? '' : (c.nom || ''));
  const now = new Date(), pad = n => String(n).padStart(2, '0');
  const numero = `DDV-WEB-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  // PDF en anglais pour une interface en anglais / suédois
  const EN = (typeof LANG !== 'undefined' && LANG !== 'fr') || L() !== 'fr';
  const PDF_EN = { 'DEMANDE DE DEVIS': 'QUOTE REQUEST', 'Pièces détachées Eloflex': 'Eloflex spare parts', 'Demande': 'Request', 'N°': 'No.',
    'Votre référence': 'Your reference', 'Demandeur': 'Requester', 'Distributeur': 'Dealer', 'Tél.': 'Phone', 'Adresse de livraison': 'Delivery address',
    'Référence': 'Part no.', 'Désignation': 'Description', 'Qté': 'Qty', 'PU HT': 'Unit price', 'Total HT': 'Total',
    'Aucune pièce sélectionnée : voir les informations complémentaires ci-dessous.': 'No part selected: see additional information below.',
    'sur devis': 'on quote', 'Prix, frais de port et délai communiqués dans le devis Eloflex.': 'Prices, shipping and lead time will be given in the Eloflex quote.',
    'Total HT indicatif': 'Indicative total excl. VAT', 'TVA': 'VAT', 'Total TTC indicatif': 'Indicative total incl. VAT',
    'Hors frais de port, ajoutés dans le devis Eloflex.': 'Excluding shipping, added in the Eloflex quote.',
    'pièce(s) hors tarif : prix communiqué dans le devis Eloflex.': 'part(s) without a listed price: price given in the Eloflex quote.',
    'Informations complémentaires': 'Additional information', 'Photos jointes': 'Attached photos',
    'Document non contractuel — tarifs distributeur HT indicatifs, hors frais de port — devis définitif établi par Eloflex.': 'Non-binding document — indicative dealer prices excl. VAT, excluding shipping — final quote issued by Eloflex.' };
  const P = t => (EN && PDF_EN[t]) || t;
  const { jsPDF } = window.jspdf; const doc = new jsPDF();
  const L0 = 15, R0 = 195, W0 = R0 - L0, BLEU = [31, 92, 140];
  let y = 18;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(...BLEU); doc.text(P('DEMANDE DE DEVIS'), L0, y);
  doc.setFontSize(10.5); doc.text(P('Pièces détachées Eloflex'), L0, y + 6);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(60, 60, 60);
  doc.text(['ELOFLEX France', '41 rue des Maraichers — 17140 LAGORD', 'sav@eloflex.fr — 09 67 66 51 29'], R0, y - 4, { align: 'right' });
  y += 14; doc.setDrawColor(...BLEU); doc.setLineWidth(0.5); doc.line(L0, y, R0, y); y += 7;
  doc.setTextColor(0, 0, 0); doc.setFontSize(9.5);
  const bloc = (x, titre, lignes) => { doc.setFont('helvetica', 'bold'); doc.text(titre, x, y); doc.setFont('helvetica', 'normal'); let yy = y + 5; lignes.filter(Boolean).forEach(t => { doc.splitTextToSize(String(t), 85).forEach(s => { doc.text(s, x, yy); yy += 4.5; }); }); return yy; };
  const y1 = bloc(L0, P('Demande'), [`${P('N°')} : ${numero}`, `Date : ${now.toLocaleDateString(EN ? 'en-GB' : 'fr-FR')}`, ref ? `${P('Votre référence')} : ${ref}` : null]);
  const y2 = bloc(110, moi.interne ? P('Demandeur') : P('Distributeur'), [coord.co.magasin, coord.co.nom, coord.co.adresse, [coord.co.cp, coord.co.ville].filter(Boolean).join(' '), coord.co.tel ? P('Tél.') + ' : ' + coord.co.tel : null, coord.co.mail ? 'E-mail : ' + coord.co.mail : null]);
  y = Math.max(y1, y2) + 3;
  if (adr.trim()) { const ya = bloc(L0, P('Adresse de livraison'), adr.split('\n')); y = ya + 3; }
  // Tableau
  const X = { ref: L0, des: L0 + 32, qte: L0 + 120, pu: L0 + 147, tot: R0 };
  const entete = () => { doc.setFillColor(...BLEU); doc.rect(L0, y - 4.5, W0, 7, 'F'); doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5);
    doc.text(P('Référence'), X.ref + 1.5, y); doc.text(P('Désignation'), X.des, y); doc.text(P('Qté'), X.qte, y, { align: 'right' }); doc.text(P('PU HT'), X.pu, y, { align: 'right' }); doc.text(P('Total HT'), X.tot - 1.5, y, { align: 'right' });
    doc.setTextColor(0, 0, 0); doc.setFont('helvetica', 'normal'); y += 7; };
  if (p.length) entete(); else { doc.setFont('helvetica', 'italic'); doc.setFontSize(9.5); doc.text(P('Aucune pièce sélectionnée : voir les informations complémentaires ci-dessous.'), L0, y); y += 6; }
  p.forEach((l, i) => {
    const des = doc.splitTextToSize(String(l.designation || '') + (l.modele ? ` (${l.modele})` : ''), 78);
    const h = Math.max(1, des.length) * 4.2 + 2.5;
    if (y + h > 265) { doc.addPage(); y = 20; entete(); }
    if (i % 2) { doc.setFillColor(245, 247, 250); doc.rect(L0, y - 4, W0, h, 'F'); }
    doc.setFontSize(8.5);
    doc.text(String(l.ref || '—'), X.ref + 1.5, y); doc.text(des, X.des, y);
    doc.text(String(parseInt(l.qte) || 1), X.qte, y, { align: 'right' });
    doc.text(l.pu != null ? eurF(l.pu).replace(/ | /g, ' ') : P('sur devis'), X.pu, y, { align: 'right' });
    doc.text(l.pu != null ? eurF(l.pu * (parseInt(l.qte) || 1)).replace(/ | /g, ' ') : '—', X.tot - 1.5, y, { align: 'right' });
    y += h;
  });
  const t = totaux(p), avecPrix = p.some(l => l.pu != null);
  if (y + 30 > 280) { doc.addPage(); y = 20; }
  if (!avecPrix) { doc.setFont('helvetica', 'italic'); doc.setFontSize(9); doc.setTextColor(90, 90, 90); doc.text(P('Prix, frais de port et délai communiqués dans le devis Eloflex.'), R0 - 1.5, y + 2, { align: 'right' }); doc.setTextColor(0, 0, 0); y += 8; }
  else {
  y += 3; doc.setDrawColor(200, 200, 200); doc.line(L0 + 100, y - 3, R0, y - 3);
  const lt = (k, v, b) => { doc.setFont('helvetica', b ? 'bold' : 'normal'); doc.setFontSize(b ? 10.5 : 9.5); doc.text(k, L0 + 140, y, { align: 'right' }); doc.text(v.replace(/ | /g, ' '), R0 - 1.5, y, { align: 'right' }); y += 5.5; };
  lt(P('Total HT indicatif'), eurF(t.ht), true); lt(P('TVA'), eurF(t.tva)); lt(P('Total TTC indicatif'), eurF(t.ttc), true);
  doc.setFont('helvetica', 'italic'); doc.setFontSize(8.5); doc.setTextColor(100, 100, 100); doc.text(P('Hors frais de port, ajoutés dans le devis Eloflex.'), R0 - 1.5, y, { align: 'right' }); doc.setTextColor(0, 0, 0); y += 5;
  if (t.surDevis) { doc.setFontSize(8.5); doc.setTextColor(180, 83, 9); doc.text(`${t.surDevis} ${P('pièce(s) hors tarif : prix communiqué dans le devis Eloflex.')}`, L0, y); doc.setTextColor(0, 0, 0); y += 6; }
  }
  if (com.trim()) { y += 2; doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.text(P('Informations complémentaires'), L0, y); y += 5; doc.setFont('helvetica', 'normal'); doc.splitTextToSize(com, W0).forEach(s => { if (y > 280) { doc.addPage(); y = 20; } doc.text(s, L0, y); y += 4.5; }); }
  if (photos.length) {
    // Photos : 2 par ligne, proportions conservées
    const CW = (W0 - 6) / 2, CH = 95;
    y += 4; if (y + 12 + CH > 282) { doc.addPage(); y = 20; }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.text(`${P('Photos jointes')} (${photos.length})`, L0, y); y += 4;
    photos.forEach((f, i) => {
      const col = i % 2;
      if (col === 0 && i > 0) y += CH + 6;
      if (col === 0 && y + CH > 282) { doc.addPage(); y = 20; }
      const k = Math.min(CW / f.w, CH / f.h), w = f.w * k, h = f.h * k;
      const x = L0 + col * (CW + 6) + (CW - w) / 2;
      try { doc.addImage(f.data, 'JPEG', x, y + (CH - h) / 2, w, h); } catch (_) {}
      doc.setDrawColor(220, 220, 220); doc.setLineWidth(0.2); doc.rect(L0 + col * (CW + 6), y, CW, CH);
    });
    y += CH + 4;
  }
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(130, 130, 130);
    doc.text(P('Document non contractuel — tarifs distributeur HT indicatifs, hors frais de port — devis définitif établi par Eloflex.'), L0, 289);
    doc.text(`${numero} — page ${i}/${n}`, R0, 293, { align: 'right' }); }
  const nomFic = (EN ? 'Quote_request_' : 'Demande_de_devis_') + numero + '.pdf';
  if (!envoyer) { doc.save(nomFic); return; }
  const btn = $('pan-envoyer'); if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader-2"></i> ' + TV('Envoi…'); }
  try {
    const data = doc.output('datauristring').split(',')[1];
    await API.post('/espace/bon-commande', { numero, reference: ref, adresse: adr, commentaire: com, distributeur: distrib, coordonnees: coord.co, livraison_differente: coord.diff,
      lignes: p.map(l => ({ ref: l.ref, designation: l.designation, modele: l.modele, qte: l.qte, pu: l.pu })), pdf: { nom: nomFic, data },
      photos: photos.map((f, i) => ({ nom: `${numero}_photo${i + 1}.jpg`, data: f.data.split(',')[1] })) });
    doc.save(nomFic);
    panierEcrire([]); E._panForm = {}; E._panPhotos = [];
    showModal(`<div class="modal-header"><i class="ti ti-circle-check" style="color:var(--success)"></i><h2>${TV('Demande de devis envoyée')}</h2><button class="btn sm" onclick="closeModal()"><i class="ti ti-x"></i></button></div>
      <div class="modal-body"><p style="font-size:14px;line-height:1.6">${TV('Merci ! Votre demande de devis')} <b>${e_(numero)}</b> ${TV('a bien été transmise à Eloflex. Vous en recevez une copie par e-mail et le PDF vient d’être téléchargé.')}</p>
      <p style="font-size:13px;color:var(--text2)">${TV('Notre équipe vous adresse très prochainement le devis, frais de port et délai de livraison compris.')}</p></div>
      <div class="modal-footer"><button class="btn primary" onclick="closeModal()">${TV('Fermer')}</button></div>`);
  } catch (e) {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="ti ti-send"></i> ' + TV('Envoyer la demande de devis à Eloflex'); }
    if (typeof toast === 'function') toast('Erreur : ' + e.message, 'ti-alert-circle', 'var(--danger)');
  }
}
// Reprise d'une demande de devis venant d'un fichier tarif HTML (#devis=… dans l'adresse, ou gardée par la page de connexion)
(function repriseDevisFichier(){
  let code = null;
  const m = /[#&]devis=([\w-]+)/.exec(location.hash || '');
  if (m) { code = m[1]; try { localStorage.setItem('eloflex_devis_import', code); } catch (_) {} try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {} }
  try { code = code || localStorage.getItem('eloflex_devis_import'); } catch (_) {}
  if (!code) return;
  let essais = 0;
  const t = setInterval(() => {
    if (++essais > 120) return clearInterval(t);
    if (typeof CURRENT_USER === 'undefined' || !CURRENT_USER || typeof window.eclPanierAjouter !== 'function') return;
    clearInterval(t);
    try { localStorage.removeItem('eloflex_devis_import'); } catch (_) {}
    let d = null;
    try { const b64 = code.replace(/-/g, '+').replace(/_/g, '/'); d = JSON.parse(decodeURIComponent(escape(atob(b64 + '==='.slice((b64.length + 3) % 4))))); } catch (_) {}
    const lignes = d && Array.isArray(d.lignes) ? d.lignes.slice(0, 100) : [];
    if (!lignes.length) return;
    if (typeof window.eclPeutCommander === 'function' && !window.eclPeutCommander()) return;
    const p = panierLire();
    lignes.forEach(l => { const ref = String(l.ref || '').slice(0, 60), qte = Math.max(1, Math.min(999, parseInt(l.qte) || 1));
      const cle = normRef(ref) || ('T' + Date.now() + Math.random()); const ex = p.find(x => x.cle === cle);
      if (ex) ex.qte = (parseInt(ex.qte) || 1) + qte;
      else p.push({ cle, ref, designation: String(l.designation || '').slice(0, 250), modele: String(l.modele || '').slice(0, 80), qte,
        pu: l.pu == null || l.pu === '' || !isFinite(+l.pu) ? null : +l.pu, tva: 5.5 }); });
    panierEcrire(p);
    if (d.empreinte) { const f = E._panForm = E._panForm || {}; if (!f.com) f.com = `Demande préparée dans le fichier tarif ${d.edition || ''} (empreinte ${String(d.empreinte).slice(0, 64)}).`; }
    if (typeof toast === 'function') toast(`${lignes.length} article(s) repris du fichier tarif`, 'ti-file-import');
    setTimeout(() => ouvrirPanier(), 400);
  }, 500);
})();
Object.assign(window, { ouvrirPanier, panierQte, panierRetirer, viderPanier, bonCommandePDF, panierForm, panierLigneLibre, panierLibre, panierPhotosAjout, panierPhotoRetirer });
// ── Utilisé par le Tarif distributeurs : ajouter une ligne à la demande de devis, ouvrir une pièce sur l'éclaté ──
window.eclPanierAjouter = (l) => {
  const p = panierLire(); const cle = normRef(l.ref) || ('T' + Date.now());
  const ex = p.find(x => x.cle === cle);
  if (ex) ex.qte = (parseInt(ex.qte) || 1) + (parseInt(l.qte) || 1);
  else p.push({ cle, ref: l.ref || '', designation: l.designation || '', modele: l.modele || '', qte: parseInt(l.qte) || 1,
    pu: l.pu == null || l.pu === '' ? null : +l.pu, tva: l.tva != null ? +l.tva : 5.5 });
  panierEcrire(p);
  if (typeof toast === 'function') toast((l.ref ? l.ref + ' — ' : '') + TV('ajouté à la demande de devis'), 'ti-file-plus');
  return panierNb();
};
window.eclPanierNb = () => panierNb();
window.eclPeutCommander = () => peutCommander();
window.eclOuvrir = (modeleId, vueId, pos) => {
  if (E.modeleId !== modeleId) E.data = null;
  E.modeleId = modeleId; E.vueId = vueId || null; E._pendingSel = pos ? String(pos) : null; E.edit = false;
  if (typeof setView === 'function') setView('eclates');
};
})();
