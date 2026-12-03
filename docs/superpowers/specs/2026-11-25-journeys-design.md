# Journeys in de bot — ontwerp

Status: concept voor Sam (2026-11-25). Nog niets gebouwd.

## Waarom

Renessence (Robin, Femke) wil vaste **journeys** verkopen: twee of drie behandelingen in een vaste volgorde, die naadloos op elkaar aansluiten. Het team wil ze actief inzetten en op de website zetten zodra de bot ze kan boeken. De bot kan nu wel tot 3 losse behandelingen in één bestelling zetten, maar het model kiest dan zelf de tijden en niets bewaakt de volgorde of de wachttijd. Een gast kan dan om 10:00 sauna en om 17:00 float krijgen. Dat mag bij een journey nooit.

## Wat we bouwen (eerste versie)

| Journey | Variant | Stappen (in deze volgorde) |
|---|---|---|
| DEEP RESET — The Ultimate Recovery Journey | volledig | Hyperbaric Oxygen Hydroxy → Infrared Sauna → Float |
| | kort | Infrared Sauna → Float |
| RADIANCE — The Ultimate Glow Journey | volledig | Hyperbaric Oxygen Hydroxy → Red Light Therapy → Lymphatic Drainage Massage |
| | kort | Hyperbaric Oxygen Hydroxy → Red Light Therapy → Hydrowave |

**Doelen**
- De bot biedt alleen complete journeys aan waarin elke stap echt vrij is en tussen twee stappen **minimaal 15 en maximaal 45 minuten** zit (Femke). Die grens zit in de code, niet alleen in de prompt.
- Eén bevestiging, één betaallink voor de hele journey. **Alle journeys worden vooraf betaald** (Sam).
- Werkt op WhatsApp en in de webchat.

**Geen doel (nu)**
- TOGETHER (duo-journey): later. Een duo-massage kan de bot nu niet boeken (gaat naar welcome@). Tot die tijd verwijst de bot TOGETHER door naar het team.
- Journeys voor meerdere personen.
- Zelf samengestelde combinaties. Die blijven via het bestaande winkelmandje lopen (max 3, zoals nu).

**Mag nooit gebeuren (anti-doelen)**
- Een journey met een wachttijd onder 15 of boven 45 minuten.
- Geld ontvangen zonder dat alle stappen geboekt zijn, zonder dat het team het weet.
- Een journey aanbieden zonder vastgestelde prijs.

## Aanpak

Overwogen:
1. **Alleen prompt-instructies**: het model zoekt zelf aansluitende tijden met de bestaande `check_availability`. Goedkoop, maar het model rekent tijden en dat ging eerder al mis (zie de "back-to-back"-regels in `system-prompt.js`). Valt af.
2. **Journeys als bestaand winkelmandje met extra controle**: stap voor stap boeken, server weigert een stap die niet aansluit. Gast kan halverwege vastlopen (stap 3 heeft geen plek meer) terwijl stap 1 al vastligt. Valt af.
3. **Gekozen: de server zoekt complete schema's.** Een nieuwe tool haalt per stap de vrije tijden op en zoekt in code alle volledige schema's die passen. De gast kiest één compleet schema, bevestigt één keer en betaalt één link. Pas na betaling wordt alles in Mindbody geboekt, volgens het bestaande pay-first-model (`pay-first.service.js`).

## Hoe het werkt

**1. Definities — `src/config/journeys.js`.** Per journey en variant: naam, stappen (welk sessietype per stap), prijs in centen, en een startdatum (patroon van `offering.js`). Een journey zonder prijs wordt niet aangeboden. Ook de grenzen `MIN_GAP_MINUTES = 15` en `MAX_GAP_MINUTES = 45`. De prijs komt van het team; `PRICE_MAP` blijft de bron voor losse behandelingen en de journeyprijs staat alleen hier (met een test die dat vastpint, zoals `catalog-prices.test.js`).

**2. Tijden zoeken — tool `find_journey_times(journey, variant, date)`.**
- Haalt per stap de vrije tijden op via dezelfde route als `check_availability` (slot-grids, weekendgrenzen, kamers, pay-first-holds en de minimale voorlooptijd van pay-first voor de eerste stap).
- Wachttijd = start van de volgende stap − (start van de vorige stap + `BOOKING_BLOCK_MINUTES` van die stap, of de kamerblok-tijd voor therapeutbehandelingen). Alleen 15–45 minuten telt.
- Zoekt alle geldige reeksen, sorteert op vroegste start en dan op minste totale wachttijd, en geeft er maximaal 3 die verspreid over de dag liggen.
- Bewaart de aangeboden schema's in de gesprekstoestand (zoals `offeredSlots`, ook in de DB) zodat alleen een echt aangeboden schema geboekt kan worden.
- Niets op die dag: zegt dat eerlijk en zoekt de eerstvolgende dag met een schema (zelfde aanpak als nu bij een volle dag).

**3. Boeken bij bevestiging — tool `book_journey(schema)`.** (Sam koos optie A, 2026-11-25.)
- Vereist de Confirm-tik (`confirm_booking`) en een schema dat echt is aangeboden; anders weigert de server.
- **Kamerstappen** (Oxygen, sauna, Float, Red Light, Hydrowave) worden direct bij de Confirm-tik in Mindbody geboekt, als onbetaald, via het bestaande book-then-pay-pad.
- **Therapeutstap** (alleen de Lymphatic Drainage bij RADIANCE volledig) blijft pay-first: een pay-first-rij (`awaiting_payment`) plus hold, pas in Mindbody na betaling (besluit van oktober 2026: geen "No Show" bij therapeuten).
- Lukt een kamerstap bij het boeken niet (net weg): de al geboekte stappen van díe journey worden direct weer geannuleerd en de bot biedt nieuwe schema's aan. Er is dan nog niets betaald.
- Eén journey-rij boven de stappen, en één Stripe-link (31 min) met één regel: journeynaam en prijs.

**4. Na betaling.** De Stripe-webhook herkent de journey: kamerstappen worden als betaald gemarkeerd, de therapeutstap wordt in Mindbody geboekt. Elke stap krijgt een notitie "onderdeel van journey RADIANCE, betaald via Stripe". De gast krijgt één bevestiging met het hele schema.
- Lukt de therapeutstap niet: de kamerstappen blijven staan, de journey krijgt status `paid_unbooked`, het team krijgt fout-log, "needs reply" en een e-mail (bestaande pay-first-regel), en de gast hoort eerlijk dat het team contact opneemt. Nooit opnieuw laten betalen; een onduidelijke Mindbody-uitkomst wordt beslist door Mindbody te lezen, nooit door opnieuw te boeken.
- Dubbele webhook boekt niets dubbel (de journey-rij is de waarheid).
- Niet op tijd betaald: `expire-bookings` geeft de kamerstappen vrij, de massage-hold vervalt, de gast hoort het. Altijd de hele journey tegelijk.

**5. Annuleren.** Een journey annuleer je in zijn geheel: de bestaande `cancel_appointments` met `confirm_cancel`-tik annuleert alle stappen samen; geld terug volgt dezelfde regels als bij een betaalde losse boeking.

**6. Prompt.** Een korte sectie "Journeys" in het statische deel van `system-prompt.js` (niets dynamisch vóór `## Session`): wat de journeys zijn, dat de bot altijd `find_journey_times` gebruikt en nooit zelf tijden combineert, en dat TOGETHER naar het team gaat. De journeys komen ook in het keuzemenu.

## Keuzes die ik zelf maakte (graag nakijken)
- Wachttijd gemeten vanaf het einde van het hele kamerblok van de vorige stap (inclusief omkleden/douchen) tot de journey-tijd van de volgende stap. Eén constante, dus makkelijk aan te passen als Femke het anders bedoelt.
- Bij mislukte stap na betaling blijven de geboekte stappen staan en beslist het team (andere tijd of geld terug), in plaats van automatisch alles te annuleren. De team-mail noemt de journeyprijs én de losse prijs per stap uit `PRICE_MAP`, zodat het team een deelrestitutie kan bepalen.
- Een journey heeft één eigen prijs, niet de optelsom. In de DB krijgt elke stap een aandeel naar rato van de losse prijzen (zodat bestaande per-boeking-logica blijft kloppen).
- Annuleren: alles of niets, met de bestaande 24-uursregel gerekend vanaf de **eerste** stap.
- Journeys vallen buiten de €150-teamgrens en de max-3-regel van het winkelmandje. Wil een gast er een losse behandeling bij, dan is dat een aparte bestelling.
- Webchat: geen pushbericht na betaling (bestaat daar niet). De betaalpagina keert terug naar de chat en de bot toont de status zodra de gast schrijft, net als bij pay-first nu.

## Wat de code nu nog niet kan (uit de bouwer-check)
- Pay-first is nu één rij per Stripe-sessie. Eén link voor 2–3 stappen, een journey-rij erboven, stappen op volgorde boeken en een dubbele webhook over meerdere rijen afvangen is nieuw werk (nieuwe kolommen in `booking_events` / `database.js`).
- Holds werken alleen binnen de bot en alleen voor therapeutbehandelingen. De website boekt rechtstreeks in Mindbody. Zie de open vraag hieronder.

## Besluit: plekken vasthouden tijdens het betalen (Sam, 2026-11-25)
Gekozen **A**: kamerstappen bij bevestiging boeken, massage pas na betaling. Zo kan een websiteboeker tijdens het betalen geen kamerstap wegkapen; DEEP RESET en RADIANCE kort hebben dat risico helemaal niet. Afgewezen: **B** (alles na betaling, kans op "betaald, niet geboekt") en alles inclusief massage bij bevestiging (brengt de "No Show" bij therapeuten terug).

## Wat het team nog moet aanleveren
- Prijs per journey en variant.
- Welke variant per stap: Oxygen **30 of 60 min** en zittend/liggend; Infrared Sauna **klein of groot**; Lymphatic Drainage **60 of 80 min**.
- Vanaf welke datum de bot ze aanbiedt.

## Testen
Unit-tests voor het zoeken (wachttijd precies 15 en 45 telt mee, 14 en 46 niet; volgorde; weekendgrenzen; geen schema → volgende dag), voor `book_journey` (zonder Confirm of met niet-aangeboden schema geweigerd), en voor de webhook (alles geboekt; één stap mislukt → `paid_unbooked` + team-alert; dubbele webhook boekt niet twee keer). Daarna één echte test via de webchat met boeken en annuleren (`booking-smoke-test`).
