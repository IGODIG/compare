# Magnet — sticle compatibile

Instrument web pentru ateliere de reparații telefoane. Caută un model și vezi telefoane care pot folosi aceeași sticlă, potriviri probabile și recomandarea de protecție pentru ecrane curbate sau pliabile.

Proiectul conține catalogul public COMPARE și modulele operaționale MAGNET. Build-ul pentru test este publicat ca Cloudflare Worker Static Assets; publicarea LIVE rămâne separată și nu este declanșată de ramura de test. Catalogul se încarcă la pornire, sursele la deschiderea fișei, iar imaginile pe măsură ce intră în ecran. Fontul Manrope este găzduit local, iar GitHub Actions limitează fotografiile individuale la 600 KB.

## Cum se calculează potrivirile

- **Confirmat după dimensiuni:** corpul diferă cu maximum ±0,5 mm la lungime și lățime, ambele ecrane sunt plate și au aceeași categorie de decupaj frontal: cameră pe ecran sau picătură.
- **Probabil:** diagonala diferă cu maximum 0,1″, lungimea corpului cu maximum 2 mm și lățimea cu maximum 1 mm; camera trebuie să fie de același tip. Sticla trebuie probată fizic.
- **Curbat sau pliabil:** site-ul recomandă folie hydrogel. La modelele pliabile, folia interioară trebuie verificată după recomandarea producătorului.
- Perechile confirmate din surse și testele salvate se păstrează separat. Voturile de probă se salvează în browserul local.
- Rezultatele prioritizează Samsung, apoi Xiaomi; în fiecare grup, modelele apropiate după dimensiuni apar primele.
- Candidatele afișează diferența de lungime și lățime și forma decupajului camerei față de modelul căutat. Favoritele și modelele deschise recent se salvează local în browser.

Detalii: [Regulile de compatibilitate](docs/COMPATIBILITY.md).

## Structura repository-ului

```text
.
├── index.html                      # Punctul de intrare pentru GitHub Pages
├── src/
│   ├── app.js                      # Interfața și logica aplicației
│   ├── matching.mjs                # Reguli de potrivire, folosite și în teste
│   ├── model-identity.mjs          # Linkuri și voturi cu ID-uri stabile
│   └── search.mjs                  # Normalizarea și scorarea căutării
├── assets/
│   ├── css/styles.css              # Stilurile site-ului
│   ├── favicon.svg                 # Iconița site-ului
│   ├── brands/                     # Sigle de brand
│   ├── fonts/                      # Manrope local (OFL)
│   ├── image-bundles/              # Pachete de imagini încărcate la cerere
│   └── phones/front/               # Fotografii frontale locale
├── data/
│   ├── models.json                 # Catalogul de telefoane și relațiile stabile
│   ├── compatibility-evidence.json # Dovezi încărcate la deschiderea unei fișe
│   ├── image-fallbacks.json        # Imagini alternative indexate după ID
│   ├── model-codes.json            # Coduri de model căutabile
│   ├── phone-images.json           # Imagini frontale și sursele lor
│   └── new-model-candidates.json   # Candidați încă neverificați
├── docs/                           # Reguli și documentație
├── scripts/                        # Validare, audit și actualizarea catalogului
├── tests/                           # Teste pentru potrivire și sortare
└── .github/workflows/              # Verificări și scanări automate
```

Modelele se leagă între ele prin ID-uri stabile, nu prin poziția rândului în listă. Astfel, inserarea sau reordonarea modelelor nu mută perechile compatibile și mapările imaginilor.

## Dezvoltare și verificare

Pornește un server local din rădăcina repository-ului:

```bash
python -m http.server 8000
```

Accesează `http://localhost:8000`. Verificările proiectului:

```bash
python scripts/validate_project.py
python scripts/check_image_budget.py
node --test tests/matching.test.mjs
python scripts/build_standalone.py
```

Pentru o copie HTML autonomă, rulează `python scripts/build_standalone.py`. Aceasta generează `index-complet.html`; fișierul principal pentru GitHub Pages rămâne modular și mic.

## Actualizare și publicare

Adaugă modelul verificat în `data/models.json` cu un ID stabil nou (`m_` și 12 cifre hexazecimale). Relațiile din câmpurile `10`, `13` și grupele `g` folosesc ID-uri stabile. Înregistrează în `data/phone-images.json` numai imagini cu telefonul văzut din față; redimensionează-le pentru interfață și păstrează fișierele locale sub 600 KB. Decupajele pentru fotografiile compozite se salvează în `assets/phones/front/`. GitHub Actions verifică dimensiunea imaginilor, iar GitHub Pages servește direct fișierele statice.

Scanarea lunară compară sursele oficiale, GSMArena și cataloagele Orange Moldova, Moldcell și Darwin, apoi deschide un pull request cu modele-candidat. Magazinele locale indică disponibilitatea și relevanța pe piața Moldovei; ele nu sunt surse de dimensiuni sau de confirmare a compatibilității. Candidații nu apar pe site înainte de verificarea pieței exacte, dimensiunilor, camerei, formei ecranului și fotografiei. Auditul săptămânal verifică imaginile Oppo și OnePlus Global.

Pentru ca workflow-ul să deschidă pull request-uri, repository-ul trebuie să permită GitHub Actions să creeze pull request-uri în **Settings → Actions → General**.

Mai multe instrucțiuni: [CONTRIBUTING.md](CONTRIBUTING.md) și [ghidul de contribuție](CONTRIBUTING.md).

## Aplicația PWA

COMPARE poate fi instalată ca aplicație pe Android și iOS din browser. PWA folosește `manifest.webmanifest` și `sw.js`; domeniul de publicare rămâne GitHub Pages.

- Android: deschide site-ul în Chrome și alege **Instalează aplicația** sau **Adaugă la ecranul principal**.
- iPhone/iPad: deschide site-ul în Safari, apasă **Share** și apoi **Add to Home Screen**.
- Service Worker păstrează shell-ul aplicației și resursele statice în cache.
- Fișierele JSON sunt actualizate din rețea; ultima versiune încărcată cu succes rămâne disponibilă ca fallback offline.
- Prima încărcare a catalogului și a imaginilor necesită internet. Nu toate funcțiile și paginile administrative sunt garantate offline.
- Pentru a invalida cache-ul după o schimbare majoră, incrementează `CACHE_VERSION` în `sw.js`.

PWA se publică în același director `/compare/`; nu muta `sw.js` în altă cale fără să actualizezi și scope-ul de înregistrare.
