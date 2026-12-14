# Veiligheid
Laatste check: 2026-12-14, scope diff (cadeaubon direct afschrijven) en 2026-12-09 (boeken met cadeaubon) op basis van de repo-check van 2026-11-25 (commit 428dc50)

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
- [B/D9] Een cadeaubon is een toonderbewijs: wie het nummer kent, kan ermee boeken, en bij een no-show gaat het bedrag van die bon af. Met `GIFT_CARD_AUTO_REDEEM=on` gaat het bedrag er zelfs meteen bij het boeken af. Dat was online al zo; de bot vraagt het saldo niet hardop en het team krijgt bij elke boeking het telefoonnummer erbij. Wie: Samuel/team, beslissen of dit acceptabel is.

## Bewuste uitzonderingen
- [C5] `Math.random` in `public/widget.js` is alleen een fallback-id als de server onbereikbaar is; de server accepteert uitsluitend door hemzelf uitgegeven sessie-id's.
- [D3] `innerHTML` in `public/widget.js`: alle dynamische tekst gaat door `escHtml`/`escAttr`.
- [D7] Regexen in `src/agents/reply-guards.js` draaien op modeloutput van beperkte lengte, niet op vrije gebruikersinvoer.
- [E3] `trust proxy` staat op 1 hop: de app draait achter precies een eigen reverse proxy.
- [D1] `updateBookingEvent` en `updateBookingByStripeSession` zetten kolomnamen in de SQL, maar elke naam moet een gewone identifier zijn (anders een fout) en de sleutels komen uit de code, niet van gebruikers.

## Diff-check boeken met cadeaubon (2026-12-09)
Nieuw: check_gift_card vraagt het saldo op in Mindbody (alleen lezen), book_appointment kan met pay_with_gift_card boeken zonder online betaling, kolom booking_events.gift_card_hash. Scanner: niets nieuws in de diff (alleen bekende punten hierboven).
- [D9] Het saldo komt uit Mindbody, nooit van het model of de gast; book_appointment boekt alleen met een kaart die de server zelf in dit gesprek voor deze behandeling heeft gecheckt, en leest het saldo vlak voor het boeken opnieuw.
- [D9] Wat al op dezelfde kaart geboekt staat en nog niet is afgeschreven telt mee (gift_card_hash); bij een DB-fout wordt geweigerd. Zonder opgeslagen rij wordt de afspraak teruggedraaid.
- [E11/D9] Nummers raden: max 3 verschillende kaarten en 10 checks per gesprek per dag, max 100 checks per uur in totaal; het model en de gast krijgen nooit het saldo te zien, alleen "dekt deze behandeling ja/nee". Saldo 0 telt als "weet niet" (Mindbody geeft 0 bij een onbekend nummer). De tellers staan in het geheugen en beginnen opnieuw na een herstart.
- [D9] De voorwaarden (no-show en annuleren binnen 24 uur worden van de bon afgeschreven) zet de server zelf in de bevestiging; boeken mag alleen als die bevestiging vóór de Confirm-tik verstuurd is.
- [D3] De nieuwe teammail escapet elke waarde; het kaartnummer in de Mindbody-notitie bestaat alleen uit letters en cijfers (genormaliseerd).
- [D9] gefixt na de automatische review: twee boekingen tegelijk op dezelfde kaart. Na het opnieuw lezen van het saldo houdt de server het bedrag direct vast (in hetzelfde stap, zonder wachten ertussen), tot de boekingsrij er is; daarna telt het vastgehouden bedrag nog mee voor elke check die al liep vóór de rij er was (tweede review, tests/gift-card-booking.test.js). Geldt binnen één server; de bot draait als één container.
- [D9] gefixt na de automatische review: een te late annulering blijft als `gift_card_owed` 14 dagen meetellen op de kaart, en een boeking telt tot 3 dagen na de afspraakdatum. Zo kan het saldo niet opnieuw geboekt worden voordat de balie heeft afgeschreven. Gevolg: kort na een bezoek gaat een nieuwe boeking met dezelfde kaart soms naar het team.
- [D9/E11] gefixt na de automatische review: leeg, onbekend en te laag geven nu exact hetzelfde antwoord, zodat de bot niet laat zien welke nummers echte bonnen zijn. Per IP tellen kan de tool niet zien; de webchat heeft al limieten per IP (E11).

## Diff-check cadeaubon direct afschrijven (2026-12-14)
Scanner (`--deps`): geen nieuwe meldingen in de diff; alleen de bekende uitzonderingen en open punten hierboven.
- [B/D9] Waardediefstal gedicht (automatische review): de eerste versie gaf bij op tijd annuleren het bedrag automatisch terug als tegoed op het account van wie aan het chatten is. Met andermans bonnummer kon je zo diens bon omzetten in eigen tegoed. Nu doet het team dat, na een check of de gast de eigenaar van de bon is. Test: "in time: nothing is returned automatically".
- [D2] Betalen met de bon gebeurt maximaal één keer: bij een 5xx of time-out geen nieuwe poging (dubbel afschrijven), maar een melding aan het team (`gift_card_sale_unknown`). Tests in `tests/mindbody-gift-card-sale.test.js`.
- [B] Alleen de prijsoptie "1x" tegen exact onze prijs wordt gekocht, nooit een 3-pack of de €0 ClassPass-optie.
- Standaard uit (`GIFT_CARD_AUTO_REDEEM` niet `on`): eerst testen met een echte bon. Aanzetten in Coolify vraagt Samuels go.
