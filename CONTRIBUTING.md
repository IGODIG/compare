# Ghid de contribuție

## Reguli de cod

- Fără secrete, parole, PIN-uri, nume sau procente ale angajaților în cod. Ele stau în Cloudflare și în D1.
- CloudShop se citește, nu se modifică niciodată.
- Ce există deja în `assets/js/` și `assets/css/` se refolosește; nu se copiază în pagini.
- Orice text din afară (client, CloudShop, utilizator) trece prin `esc()` înainte de a ajunge în HTML.
- O regulă nouă vine cu test, inclusiv pentru cazul în care accesul trebuie refuzat.
- Textele din interfață sunt în română, cu diacritice, de cel puțin 12 px.

## Adăugarea unui model

Înainte să apară în site, verifică numele și piața Global/Europa, diagonala și dimensiunile corpului, forma decupajului, curbura ecranului, fotografia și sursele.

Fiecare rând din `data/models.json` are un ID stabil în câmpul `19`, de forma `m_` urmat de 12 caractere hexazecimale. Generează-l o singură dată și păstrează-l la editările viitoare. Relațiile din câmpurile `10` și `13`, grupele `g` și manifestele imaginilor folosesc acest ID, nu poziția telefonului în listă.

Pentru o fotografie locală, folosește imagine frontală, redimensioneaz-o pentru interfață și păstreaz-o sub 600 KB. Salveaz-o în `assets/phones/front/` și adaugă o intrare cu ID-ul modelului, numele fișierului și URL-ul sursei în `data/phone-images.json`. Pachetele principale de imagini din `assets/image-bundles/` nu trebuie reordonate sau renumerotate fără actualizarea ID-urilor de imagine din câmpul `7`.

Fonturile locale din `assets/fonts/` sunt Manrope sub licența SIL Open Font License. Dacă le înlocuiești, păstrează licența și actualizează preload-urile din `index.html` și încorporarea din `scripts/build_standalone.py`.

## Verificări

Înainte de fiecare push: `npm run check`. Rulează regulile de cod, formatarea, versiunile fișierelor, datele, imaginile și toate testele.

Testele folosesc aceleași funcții din `src/matching.mjs` ca pagina și verifică pragurile, camera, curbura și ordinea rezultatelor.

Pornește pagina cu un server local (`python -m http.server 8000`), apoi deschide `http://localhost:8000`. Pentru un singur fișier HTML, rulează `python scripts/build_standalone.py`; acesta generează `index-complet.html`.

## Modele descoperite automat

Scanarea lunară compară catalogul GSMArena, sursele oficiale și cataloagele Orange Moldova, Moldcell și Darwin. Magazinele locale sunt folosite doar pentru a identifica modele relevante și regiunea de vânzare; nu confirmă dimensiuni sau compatibilitatea sticlei. Pull request-ul automat este doar o coadă de verificare. Candidații nu intră în site până când datele și sursele tehnice nu sunt verificate.
