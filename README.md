# MAGNET

Aplicația magazinelor MAGNET 1 și MAGNET 2:

- **pentru clienți:** comparatorul de sticle, prețurile la reparații, statusul unei reparații;
- **pentru echipă:** Control, Raport Z, Reparații, Sfaturi, Salariu;
- **pentru administrator:** Vânzări, Plan, Stocuri, Taxe, salarii și grafic.

Adresa: [magnet-compare.igdigori.workers.dev](https://magnet-compare.igdigori.workers.dev/)

## Pentru dezvoltare

Nu există pas de construire. Uneltele de verificare se instalează o dată, cu `npm ci` (Node 22 și Python 3).

```bash
python3 -m http.server 8000   # pornește paginile local
npm run versions              # după orice schimbare în CSS sau JS
npm run format                # aranjează codul
npm run check                 # tot ce verifică și GitHub; obligatoriu înainte de push
```

| Document | Despre |
|---|---|
| [Arhitectura](docs/ARCHITECTURE.md) | paginile, Worker-ul, baza de date, publicarea |
| [Regulile de compatibilitate](docs/COMPATIBILITY.md) | cum se potrivesc sticlele |
| [Ghid de contribuție](CONTRIBUTING.md) | reguli de cod, modele noi |

---

# Comparatorul de sticle

Instrument web pentru ateliere de reparații telefoane. Caută un model și vezi telefoane care pot folosi aceeași sticlă, potriviri probabile și recomandarea de protecție pentru ecrane curbate sau pliabile.

Comparatorul este static. `index.html` este un shell mic; codul, catalogul și imaginile sunt fișiere separate. Catalogul se încarcă la pornire, sursele la deschiderea fișei, iar imaginile pe măsură ce intră în ecran. Fontul Manrope este găzduit local, iar GitHub Actions limitează fotografiile individuale la 600 KB.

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
├── index.html                      # Punctul de intrare
├── src/
│   ├── app.js                      # Interfața și logica aplicației
│   ├── plan.mjs                    # Plan, numai pentru administrator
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

Pentru o copie într-un singur fișier HTML: `python3 scripts/build_standalone.py` (generează `index-complet.html`).

## Actualizare și publicare

Adaugă modelul verificat în `data/models.json` cu un ID stabil nou (`m_` și 12 cifre hexazecimale). Relațiile din câmpurile `10`, `13` și grupele `g` folosesc ID-uri stabile. Înregistrează în `data/phone-images.json` numai imagini cu telefonul văzut din față; redimensionează-le pentru interfață și păstrează fișierele locale sub 600 KB. Decupajele pentru fotografiile compozite se salvează în `assets/phones/front/`. GitHub Actions verifică dimensiunea imaginilor, iar fișierele se publică direct, fără construire.

Scanarea lunară compară sursele oficiale, GSMArena și cataloagele Orange Moldova, Moldcell și Darwin, apoi deschide un pull request cu modele-candidat. Magazinele locale indică disponibilitatea și relevanța pe piața Moldovei; ele nu sunt surse de dimensiuni sau de confirmare a compatibilității. Candidații nu apar pe site înainte de verificarea pieței exacte, dimensiunilor, camerei, formei ecranului și fotografiei. Auditul săptămânal verifică imaginile Oppo și OnePlus Global.

Pentru ca workflow-ul să deschidă pull request-uri, repository-ul trebuie să permită GitHub Actions să creeze pull request-uri în **Settings → Actions → General**.
