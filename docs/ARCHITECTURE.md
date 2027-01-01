# Arhitectura MAGNET

Trei părți, fără pas de construire (build) și fără biblioteci externe în pagini:

```text
Paginile (HTML + module JS)  ──►  Worker magnet-sales-api  ──►  D1 (baza de date)
GitHub → Cloudflare                       │  ▲
                                          ▼  │ doar citire
                             Telegram, sms.md │ CloudShop
```

- **Paginile** sunt fișiere statice. Adresa: `https://magnet-compare.igdigori.workers.dev/`. Adresa veche, `igodig.github.io/compare`, arată mesajul „Ne-am mutat”.
- **Worker-ul** `magnet-sales-api` verifică cine întreabă, citește și scrie în D1. Din CloudShop **doar citește** (GET).
- **D1** păstrează vânzările copiate din CloudShop și datele proprii: rapoarte Z, reparații, taxe, grafic, setări, comenzi.

## Paginile

| Dosar | Pagina | Cine intră |
|---|---|---|
| `index.html`, `src/app.js` | Comparatorul de sticle | public |
| `src/plan.mjs` | Plan (`?plan=1`) | parolă |
| `echipa/` | Control: „De făcut azi” și modulele | PIN sau parolă |
| `vanzari/` | Vânzări: câte un modul pentru fiecare tab (`today`, `team`, `plan`, `settings`), iar rapoartele în `reports/` | parolă |
| `rapoarte-z/` | Raport Z | PIN (azi și 2 zile înapoi) sau parolă (tot) |
| `salariu/` | Salariul consultantului | PIN (doar propriul salariu) |
| `reparatii/`, `reparatii/status/` | Tickete; statusul pentru client | PIN; public cu ticket și telefon |
| `servicii/` | Prețuri reparații | public; costul piesei: parolă |
| `stocuri/` | Comandă, mutări, minime | parolă |
| `sfaturi/` | Sfaturi de vânzare | PIN sau parolă |
| `taxe/` | Termene și plăți | parolă |

Codul comun stă în `assets/js/` (`common.mjs`: cereri, mesaje de eroare, formatare; `login.mjs`, `pin-input.mjs`: intrarea; `store-hours.mjs`: programul) și în `assets/css/` (`base.css`, `team.css`, `login.css`, `glass.css`). O pagină nouă le folosește pe acestea, nu face copii.

## Worker-ul (`worker/`)

| Fișier | Rol |
|---|---|
| `worker.js` | intrarea: adresele permise, parola, harta `?action=` → modul |
| `core.js` | răspunsuri, date, structura bazei, setări, Telegram, formatare |
| `auth.js` | parola, PIN-urile, blocarea după 5 încercări greșite (o oră, pe adresă IP) |
| `staff.js` | echipa și graficul |
| `salary.js` | calculul salariilor, pagina Salariu, statul de plată |
| `cloudshop.js` | clientul CloudShop (doar citire) |
| `sales.js` | importul vânzărilor în D1 și rapoartele |
| `messages.js` | mesajele Telegram despre vânzări |
| `settings.js` | setările administratorului |
| `cron.js` | lucrările programate |
| `control.js`, `z.js`, `repairs.js`, `stock.js`, `tips.js`, `taxes.js` | câte un modul al aplicației |

O acțiune nouă se adaugă în `worker.js`: în `OPEN` dacă își verifică singură PIN-ul, în `ADMIN` dacă cere parola. Testul „without the password no dashboard action answers” trebuie completat cu numele ei.

### Lucrări programate (ora UTC, setate în Cloudflare)

| Cron | Ce face |
|---|---|
| `* * * * *` | vânzările de azi (8:00–22:00, ora locală); la 21:00 amintește de Raport Z |
| `0 * * * *` | vânzările de ieri, stocul; amintiri pentru taxe (9:00–17:00) |
| `0 1 * * *` | toată luna, iar în primele 3 zile și luna trecută |
| `0 17 * * *`, `0 18 * * *` | rezumatul zilei la 20:00, ora locală (vara / iarna) |

### Setări și secrete (numai în Cloudflare, niciodată în cod)

Secrete: `CLOUDSHOP_API_TOKEN`, `DASHBOARD_ACCESS_KEY` (parola de administrator), `TELEGRAM_BOT_TOKEN`, `SMS_MD_TOKEN`. Opțional `REPAIR_SECRET` (cheia codurilor de deblocare; fără el se folosește parola, deci **schimbarea parolei face codurile salvate de necitit**).
Variabile: `SMS_MD_SENDER`, `TAXES_ENABLED`. Legături: `DB` (D1), `AI`.

## Baza de date

- `worker/migrations/0001_sales.sql` creează tabelele de vânzări.
- Celelalte tabele sunt create de modulul lor, prin `ensureStructure` (din `core.js`): la pornire se verifică o singură dată ce există și se creează doar ce lipsește. Pentru o coloană nouă: `ALTER TABLE` în funcția `create…Tables` și `tabel.coloană` în lista ei.
- Numele, procentele și sumele salariale stau numai în D1 (`app_settings`: `staff`, `salary_rules`, `salary_bonus`).
- PIN-urile sunt salvate ca amprente (SHA-256), iar codurile de deblocare ale clienților sunt criptate (AES-GCM).
- Refacere după o greșeală: D1 Time Travel, `npx wrangler d1 time-travel restore <baza> --timestamp=…`.

## Publicare

Un push în `main` pornește verificările și publică paginile. Dacă s-a schimbat ceva în `worker/`, se publică și Worker-ul, **doar dacă trec toate testele**. Când o pagină are nevoie de o funcție nouă din Worker, se publică întâi Worker-ul.

Înainte de orice push: `npm run check`.
