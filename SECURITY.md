# Veiligheid
Laatste check: 2026-12-29, branch prenatal-guidelines (nieuwe weekregels voor de Prenatal Massage), scope diff

Diff-check 2026-12-29: alleen vaste tekst in de systeemprompt, de knowledge base en de Mindbody-kopie `services.json`, plus een test. Geen nieuwe routes, tools, tabellen, geheimen of dependencies, en geen gast- of modelinvoer in de prompt. Scanner: alleen de bekende uitzonderingen en open punten. Regressietest: `tests/prenatal-guidelines.test.js`.

Diff-check 2026-12-23 (review PR #15, twee punten gefixt): (1) een annulering claimt eerst de Mindbody-verkoop van een betaalde journey, zodat er daarna geen verkoop meer kan starten; loopt de verkoop op dat moment, dan wordt er niets geannuleerd. (2) Staat de journey al als verkoop in Mindbody, dan zegt de tegoed-mail en de reden in het dashboard dat het team eerst een teruggekomen sessie moet weghalen, zodat de gast niet dubbel gecompenseerd wordt. Tests in `tests/journey-cancel.test.js`.

Diff-check 2026-12-21: na een Stripe-betaling van een journey boekt de bot één verkoop in Mindbody (`/sale/checkoutshoppingcart`, eigen betaalmethode uit `MINDBODY_ONLINE_PAYMENT_METHOD_ID`; uit zolang die niet gezet is). Bedragen, klant en afspraken komen uitsluitend uit de eigen database (journey-rij en stappen) en PRICE_MAP, nooit uit gast- of modelinvoer; er gaat geen geld naar of van de gast. De verkoop gebeurt hooguit één keer (compare-and-swap op `journey_bookings.mindbody_sale`), wordt nooit opnieuw geprobeerd bij een onduidelijk antwoord (dan mail aan het team), en alleen als elke stap geboekt en betaald is en de bedragen precies optellen. Scanner: alleen de bekende uitzonderingen.

Diff-check 2026-12-21 (overname-tekst): de vaste tekst die de pauzeknop naar de gast stuurt is vervangen (Fabiana). Alleen een constante string, geen input van gasten of het model, geen nieuwe routes of data. De herkenning van de oude tekst blijft, zodat oude chats goed gelezen worden. Scanner: alleen de bekende uitzonderingen. Regressietest: `tests/fabiana-takeover-notice.test.js`.

Diff-check 2026-12-21: sauna-tip bij een massage, geboekt als verborgen combinatie `saunamassage` (sauna altijd eerst, normale prijs). Nieuwe LLM-tool-argumenten zijn server-side begrensd (D2/D9): `variant` werkt alleen als hij in de vaste config staat (anders `journey_not_available`), `massage_time` moet exact HH:MM zijn en filtert alleen tijden die Mindbody zelf teruggaf, `addon_led` telt alleen bij `=== true` en voegt een vaste notitietekst toe. Boeken blijft achter de bestaande Confirm-tik en alleen een eerder aangeboden schema; het bedrag komt uit PRICE_MAP, nooit van het model. Geen nieuwe routes, tabellen of geheimen. Scanner: alleen de bekende uitzonderingen. Regressietest: `tests/sauna-before-massage.test.js`.

Diff-check 2026-12-16: `GET /api/dashboard/bookings` (achter de bestaande Bearer-check) geeft per regel de naam en totaalprijs van de combinatie mee (LEFT JOIN op journey_bookings) en kent `kind=journey|single`. De SQL wordt alleen uit vaste stukken opgebouwd; alle waarden gaan als $n-parameter mee en `kind` is een whitelist (scanner-hit D1 op regel 129 is daarom geen lek; `tests/dashboard-journey-bookings.test.js` pint dit). Geen nieuwe data voor gasten zichtbaar.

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

## Diff-check journeys (2026-12-01)
Nieuwe agent-tools find_journey_times en book_journey, journey.service (Stripe paid/expired), tabel journey_bookings.
- [D1] gefixt: `updateJourneyIfStatus` zet alleen kolommen uit een vaste lijst; een onbekende sleutel wordt geweigerd zonder query (tests/journey-expiry.test.js).
- [D2/D9] gefixt: de datum van het model in find_journey_times moet een echte dag zijn, van vandaag tot 90 dagen vooruit; anders gaat er niets naar Mindbody (tests/find-journey-times.test.js).
- [D9] book_journey boekt alleen een schema dat de server zelf heeft aangeboden, en alleen na een echte Confirm-tik.
- [B4] annuleren van een journey breidt alleen uit naar stappen van de eigen journey van de afzender, na de bestaande eigendomscheck.
- [E10] journey-betalingen worden alleen verwerkt na de Stripe-signaturecheck; de journey wordt gevonden via de eigen sessie-id in de database.
- [E11/D9] gefixt na de automatische review: per gast maximaal één onbetaalde journey tegelijk (elke journey houdt kamers vast tot betaling); bij een DB-fout wordt geweigerd (tests/journey-booking.test.js).

## Diff-check combinatiebehandelingen (2026-12-03)
Annuleren per behandeling met tegoed, naam, upsell, 2 personen, live vanaf 15 december. Scanner: niets nieuws in de diff (alleen bekende punten E2/E3/E9/D3/D7 hierboven).
- [B4] annuleren van een betaalde journey breidt niet meer uit: alleen de ids die de gast noemt, en die gaan nog steeds door de eigendomscheck.
- [D9] het tegoedbedrag komt uit de betaalde rij in de database, nooit van het model; alleen behandelingen met status paid en meer dan 24 uur vooruit tellen.
- [D3] de nieuwe tegoedmail aan het team escapet elke waarde (escapeHtml).
- Mislukt de tegoedmail, dan komt er een review-melding (credit_request_failed), zodat het tegoed niet stil verdwijnt.
- [B4/D9] gefixt na de automatische review: annuleren wordt geweigerd zolang de betaling van een journey verwerkt wordt (paying), en bij paid_unbooked/needs_review gaat het naar het team; zo kan status of tegoed niet uit de pas lopen (tests/journey-cancel.test.js).
- 2026-12-03 diff-check keuzevraag (alleen deze / combinatie): alleen prompttekst en een knop-decode, geen nieuwe tools of data; scanner niets nieuws.
- 2026-12-03 diff-check dag-vraag: find_journey_times zoekt pas als de gast zelf een dag noemde (regex op de eigen tekst van de gast, decoder-hints tellen niet mee); geen nieuwe data of routes.
