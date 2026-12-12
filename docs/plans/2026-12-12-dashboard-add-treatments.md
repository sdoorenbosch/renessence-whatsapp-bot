# Plan: the team adds treatments from the dashboard

Mock: https://claude.ai/artifact/FqB2FeifG83MirpnsZ1wG4 (approved by Sam, 2026-12-12).

## Goal

A team member picks a Mindbody session type that the bot doesn't offer yet, sets how
the bot offers it, lets the bot check it against live Mindbody, and puts it live (now or
from a date). No developer, no redeploy.

## Decisions (defaults, Sam can overrule)

- Anyone with a dashboard login can put a treatment live (same as every Bot content tab).
- Rooms are prefilled from where Mindbody booked that session type recently; the team can change them.
- The optional test booking (book + cancel a real appointment) is NOT in v1: the check is a
  read-only availability run plus validation. A later version can add it.
- Built-in treatments (the ones in code) stay as they are; only treatments added in the
  dashboard live in the new section.

## Bot (`renessence-whatsapp-bot`)

1. **Settings section `added_treatments`** `{ items: [...] }`, validated like the others. One item:
   `id` (Mindbody session type), `mindbodyName`, `name` (≤24), `note`, `priceCents`,
   `minutes` (treatment), `blockMinutes` (Mindbody's own length), `menu`
   (`group` | `row` | `massages` | `facials`), `groupName` (for `group`, default "Beauty"),
   `payment` (`first` | `desk`), `rooms` (resource ids), `times` (`therapist` | `fixed`) +
   `fixedTimes`, `days`, `about`, `notFor`, `live`, `paused`.
   An id that is a built-in treatment is refused; the first WhatsApp list stays ≤10 rows.
2. **`src/services/added-treatments.service.js`**: on every settings change, register every
   item in the maps the booking code reads (PRICE_MAP, SERVICE_NAMES, RESOURCE_MAP,
   SERVICE_SLOT_TIMES, SERVICE_DURATIONS, BOOKING_BLOCK_MINUTES, FIXED_GRID_SERVICES,
   PAY_FIRST_SERVICES + names + ROOM_BLOCK_MINUTES, PAY_ONLINE_SERVICES) and remove the ones
   that were taken out. Drafts are registered too, so the check can run, but guests can't
   see or book them: `settings.pausedTreatment()` reports a draft as not available.
3. **Catalog + prompt**: live items join the menu (their own row, a group row such as
   "Beauty", or under Massages/Facials) and get a short "Treatments added by the team"
   section with what the bot should know. Paused and day rules work as for built-in ones.
4. **Routes** (Bearer token, like the rest of `/api/dashboard`):
   - `GET /added-treatments/candidates`: Mindbody session types not in the bot, with
     length, price (Mindbody pricing option), description, therapists and the rooms they
     were booked in (last 90 days). Cached 10 minutes.
   - `POST /added-treatments/check`: runs availability for the next 14 days for one item
     (draft or live) with the bot's own slot code, plus price/WhatsApp/room checks. Books nothing.
   - Saving and scheduling use the existing `POST /settings` (section `added_treatments`).
5. Tests: validator, registration and removal, draft not bookable, menu placement,
   check route with mocked Mindbody.

## Dashboard (`renessence-dashboard`)

- Treatments tab: a list of added treatments (status Draft / Live / Paused / From <date>)
  and an "Add treatment" button opening the four-step wizard from the mock.
- Step 3 calls the check route; step 4 saves the section (now or `effectiveFrom`).
- "Next" on step 3 only after a passed check.

## Release

Both repos on their own branch; merge and redeploy only on Sam's word. Veiligheidscheck
on both diffs before that.
