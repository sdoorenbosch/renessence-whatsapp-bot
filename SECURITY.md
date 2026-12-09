# Veiligheid
Laatste check: 2026-12-09, branch model-gpt-6.1-terra (basis 4d19bfc), scope diff

Diff: overstap naar gpt-6.1-terra (`src/config/model-params.js`, agent-call, heartbeat, vertaling). Geen nieuwe routes, tools, geheimen of data-toegang. Scanner-meldingen liggen allemaal buiten de diff en staan hieronder als uitzondering of open punt.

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
- [D1] `src/data/database.js` regels 821 en 1004: kolomnamen worden tegen `^[a-z][a-z0-9_]*$` gecheckt (audit 25 nov); alle waarden gaan als `$n`-parameter.
- [C5] `Math.random` in `public/widget.js` is alleen een fallback-id als de server onbereikbaar is; de server accepteert uitsluitend door hemzelf uitgegeven sessie-id's.
- [D3] `innerHTML` in `public/widget.js`: alle dynamische tekst gaat door `escHtml`/`escAttr`.
- [D7] Regexen in `src/agents/reply-guards.js` draaien op modeloutput van beperkte lengte, niet op vrije gebruikersinvoer.
- [E3] `trust proxy` staat op 1 hop: de app draait achter precies een eigen reverse proxy.
