# Veiligheid
Laatste check: 2026-12-12, commit 6a3a58c + branch dashboard-add-treatments (team voegt treatments toe via het dashboard), scope diff

Diff-check 2026-12-12: nieuwe settings-sectie `added_treatments` en twee routes onder `/api/dashboard` (achter de bestaande Bearer-check): `GET /added-treatments/candidates` (alleen-lezen uit Mindbody) en `POST /added-treatments/check` (vraagt ook het edit-wachtwoord, constant-time vergeleken; boekt, stuurt en rekent niets). Alles wat het team invult gaat door de server-validator (prijs €1 tot €1000 in hele euro, WhatsApp-limieten, geen bestaande treatment overschrijven, eerst-betalen vereist een kamer). Een concept is voor gasten niet te checken of te boeken (ook niet tijdens de check). Bedragen komen nog steeds uit PRICE_MAP. Scanner: alleen de bekende uitzonderingen.

| Cat | Status | Open |
|---|---|---|
| A Geheimen | ok | Geen geheimen in de code; alles via env-vars. |
| B Data-toegang | ok | Agent-tools die afspraken wijzigen controleren eigenaarschap server-side. |
| C Auth | ok | Webhook-verificatie constant-time. |
| D Input/output | ok | Widget escapet alle tekst; SQL geparametriseerd. |
| E Infra | oranje | Een paar moderate dependency-meldingen (zie open punten). |

## Open punten
- [E9] Moderate meldingen in `qs` (via express) en `uuid` (via node-cron 3). Op te lossen met een express-update en node-cron 4 (major). Wie: Claude, bij de volgende onderhoudsronde.
- [E2] HTTPS en HSTS worden door de hosting-proxy afgedwongen, niet door de app. Wie: Samuel, check in de proxy-config.
- [E11] Webchat heeft rate limits per minuut en per dag per IP, geen captcha. Voldoende zolang er geen misbruik is.

## Bewuste uitzonderingen
- [D9] De teksten "What the bot should know" en "Not for" van toegevoegde treatments gaan letterlijk de systeemprompt in. Alleen teamleden met het edit-wachtwoord kunnen ze schrijven, net als FAQ en promoties; ze kunnen geen geld of boekingen sturen, want die guards zitten in code.
- [B7] "Go live" vereist server-side geen geslaagde check (de wizard wel). Bewust: de validator bewaakt wat gevaarlijk is, de check is een gemakshulp.
- [C5] `Math.random` in `public/widget.js` is alleen een fallback-id als de server onbereikbaar is; de server accepteert uitsluitend door hemzelf uitgegeven sessie-id's.
- [D3] `innerHTML` in `public/widget.js`: alle dynamische tekst gaat door `escHtml`/`escAttr`.
- [D7] Regexen in `src/agents/reply-guards.js` draaien op modeloutput van beperkte lengte, niet op vrije gebruikersinvoer.
- [E3] `trust proxy` staat op 1 hop: de app draait achter precies een eigen reverse proxy.
