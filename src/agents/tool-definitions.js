/**
 * Tool definitions for the Renessence AI Agent.
 * These are the OpenAI function-calling tool schemas.
 */

const { SAUNA_MASSAGE_VARIANTS } = require('../config/journeys');

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'find_journey_times',
      description: 'Find complete schedules for a JOURNEY (fixed sequence of treatments booked and paid as one order). The server combines the times so every step is free and the wait between steps is 15–45 minutes. ALWAYS use this for a journey — never chain check_availability results yourself. Returns up to 3 itineraries (id + step times) to show the customer, or the next day that has one.',
      parameters: {
        type: 'object',
        properties: {
          journey_id: { type: 'string', enum: ['recover', 'radiance', 'saunamassage'], description: 'Which journey. saunamassage = the sauna-before-massage tip (only after the customer tapped "Add sauna first").' },
          variant: { type: 'string', enum: ['full', 'short', ...SAUNA_MASSAGE_VARIANTS], description: 'recover/radiance: full = the complete journey; short = the shorter version. saunamassage: "ir" (Infrared) or "fin" (Finnish) + the massage session type id, e.g. "ir31", "fin37".' },
          date: { type: 'string', description: 'Day to search, YYYY-MM-DD.' },
          oxygen: { type: 'string', enum: ['lying', 'seated'], description: 'Hyperbaric Oxygen Hydroxy position the customer chose. Required for journeys that start with Oxygen; ask the customer first.' },
          therapist_id: { type: 'number', description: 'ONLY when the customer asked for (or picked) a specific massage therapist: their staff id. Otherwise leave it out — a free therapist is booked automatically.' },
          massage_time: { type: 'string', description: 'saunamassage only: the massage time HH:MM the customer already chose (from the massage slot). The server keeps that time and finds a sauna before it.' },
        },
        required: ['journey_id', 'variant', 'date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_journey',
      description: 'Book a journey the customer chose from find_journey_times, AFTER they tapped Confirm on the journey summary. Books every step together and creates ONE payment link for the journey price (always paid upfront). Only pass an itinerary id that find_journey_times returned.',
      parameters: {
        type: 'object',
        properties: {
          itinerary_id: { type: 'string', description: 'The itinerary id exactly as returned by find_journey_times (e.g. "jrn_radiance_full_seated_20261204_1000_1050_1140").' },
          client_name: { type: 'string', description: 'Customer full name.' },
          client_email: { type: 'string', description: 'Customer email, only as typed by the customer or already known.' },
          client_phone: { type: 'string', description: 'Web chat only: a phone number the visitor typed.' },
          addon_led: { type: 'boolean', description: 'true when the customer chose the LED Light Face Therapy add-on for the massage (paid at reception).' },
        },
        required: ['itinerary_id', 'client_name', 'client_email'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_availability',
      description: 'Check available booking slots for a treatment. Call this when the user wants to book and has indicated a date or time preference.',
      parameters: {
        type: 'object',
        properties: {
          session_type_ids: {
            type: 'array',
            items: { type: 'integer' },
            description: 'Mindbody session type ID(s) for the treatment. Use all IDs for that treatment from the service catalog.',
          },
          start_date: { type: 'string', description: 'Start date YYYY-MM-DD, looked up in the Session calendar.' },
          end_date: { type: 'string', description: 'End date YYYY-MM-DD. Same as start_date for a single day.' },
          // Melanie, 23 Nov 2026: she asked for "Saturday" and the model checked a
          // Wednesday. With her weekday the server can refuse a date that is another day.
          weekday: { type: 'string', enum: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'], description: 'The weekday the customer named, in English, whenever they named one ("Saturday", "zaterdag", "next Friday"). The server checks it against the date and refuses the call when the date falls on another weekday. Leave it out only when the customer gave no weekday ("today", "tomorrow", "25 November").' },
          part_of_day: { type: 'string', enum: ['morning', 'afternoon', 'evening'], description: 'Pass this whenever the customer asks for a specific part of the day (morning <12:00, afternoon 12:00–17:00, evening ≥17:00). Without it the result is capped at the first 10 (earliest) times, so an afternoon/evening request would wrongly show only morning slots.' },
        },
        required: ['session_type_ids', 'start_date', 'end_date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lookup_client',
      description: 'Check whether this customer is already known (their Mindbody profile, or what they gave at an earlier booking). Call it when the customer has picked a time, before the confirmation summary; the result says whether you still need to ask for their name and/or email address.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_appointment',
      description: 'Book an appointment after the customer has confirmed. Requires session type, datetime, and client details. For massages, facials, Stress & Muscle Release for Men, Nervous System Reset and Let It Go this does NOT book yet: it creates a payment link, and the appointment is booked automatically once the customer has paid (result payFirst: true).',
      parameters: {
        type: 'object',
        properties: {
          session_type_id: { type: 'integer', description: 'Mindbody session type ID' },
          start_date_time: { type: 'string', description: 'The dateTime of a slot returned by check_availability in this conversation, copied VERBATIM (e.g. 2026-05-01T09:00:00). Never construct or re-derive this from words like "today"/"this morning" — a datetime that was never offered is rejected (slot_not_offered).' },
          staff_id: { type: 'integer', description: 'Staff ID from the slot (0 if unknown)' },
          client_name: { type: 'string', description: 'Full name (first and last name) of the person this booking is FOR, as the customer gave it; never make up a surname. Needed for new customers, and ALWAYS for a booking for another person in the chat (a friend/partner) — each person gets their own booking.' },
          client_email: { type: 'string', description: 'Email address of the person this booking is FOR, copied exactly as the customer typed it in this chat. Leave it out only when lookup_client said email_on_file — the server then uses the address on file. NEVER invent, guess or complete an address: an address the customer did not type is rejected (email_required) and nothing is booked. Needed for new customers, when lookup_client said needs_email, and ALWAYS for another person in the chat.' },
          notes: { type: 'string', description: 'Optional notes to add to the appointment, e.g. add-on requests.' },
          client_phone: { type: 'string', description: 'Customer phone number — required for web chat sessions where phone is not known from WhatsApp. Only a number the visitor typed in this chat; never make one up.' },
          replace_pending_payment: { type: 'boolean', description: 'Only after the result open_checkout_exists, when the customer wants the NEW time to REPLACE their unpaid earlier one.' },
          keep_pending_payment: { type: 'boolean', description: 'Only after the result open_checkout_exists, when the customer wants BOTH (the earlier unpaid one stays open).' },
        },
        required: ['session_type_id', 'start_date_time'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_payment',
      description: 'Settle the journey after pay-on-location bookings ("That\'s all"): the server decides whether anything must be paid online and returns a payment link or nothing_to_pay. NOT used for massages, facials, Stress & Muscle Release for Men, Nervous System Reset or Let It Go — their link comes from book_appointment itself. You do NOT pass the bookings; just call it.',
      parameters: {
        type: 'object',
        properties: {
          customer_email: { type: 'string', description: 'Only an address the customer typed in this chat (used as the Stripe receipt address); leave it out otherwise — the server uses the address on file. Never invent one.' },
          customer_name:  { type: 'string', description: 'Customer name if known.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_appointments',
      description: "Look up the customer's appointments in our booking system. The result is a server-built, complete list for the profile it names: tell the customer only what is in it. ALWAYS call this before cancel_appointments to obtain the real numeric appointment IDs — never guess or invent them.",
      parameters: {
        type: 'object',
        properties: {
          client_phone: { type: 'string', description: 'Customer phone number — fallback if not found by WhatsApp number.' },
          client_email: { type: 'string', description: 'Customer email — fallback lookup.' },
          client_name: { type: 'string', description: 'Customer full name — last-resort lookup if phone and email fail.' },
          customer_expects: { type: 'string', description: "What the CUSTOMER says they have booked or asks you to confirm, in their own words (e.g. 'tomorrow two lymphatic drainage followed by two facials for me and my husband'). Pass \"\" when they only ask what they have booked, or want to cancel or reschedule. Never fill this from the lookup result." },
          expected_date: { type: 'string', description: 'The day they mean, YYYY-MM-DD (see Today/Tomorrow in the Session section). Omit if they named no day.' },
          expected_count: { type: 'integer', description: 'How many treatments they expect on that day in total, every person counted (a massage and a facial each for two people = 4). Omit if unsure.' },
          expected_other_people: { type: 'boolean', description: 'true when what they describe includes anyone besides themselves.' },
        },
        required: ['customer_expects'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_appointments',
      description: 'Cancel one or more appointments. IMPORTANT: You MUST call get_appointments first to retrieve the real numeric appointment IDs. Never invent, guess, or reuse IDs from memory — always get them fresh from get_appointments.',
      parameters: {
        type: 'object',
        properties: {
          appointment_ids: {
            type: 'array',
            items: { type: 'integer' },
            description: 'Real appointment IDs from the get_appointments tool result. Never invent or guess these numbers.',
          },
          is_reschedule: {
            type: 'boolean',
            description: 'Set true when cancelling as part of a reschedule for the same treatment — suppresses the refund flow.',
          },
          is_within_24h: {
            type: 'boolean',
            description: 'Only a hint: the server works out on its own clock whether the appointment is within 24 hours (no refund within 24h per policy). Set true when isWithin24h was true for this appointment.',
          },
          service_name: {
            type: 'string',
            description: 'Name of the treatment being cancelled (from get_appointments result). Used for the team notification email.',
          },
          date_time: {
            type: 'string',
            description: 'Human-readable date and time of the appointment being cancelled, copied from the get_appointments result: "<dateLabel> at 14:35". Used for the team notification email.',
          },
        },
        required: ['appointment_ids'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_class_schedule',
      description: 'Get upcoming group class sessions (Vinyasa Flow, Pilates, etc.). Use this instead of check_availability when the customer wants to book a studio class.',
      parameters: {
        type: 'object',
        properties: {
          session_type_ids: {
            type: 'array',
            items: { type: 'integer' },
            description: 'Session type IDs for the class (e.g. [83] for Studio Classes).',
          },
          start_date: { type: 'string', description: 'Start date YYYY-MM-DD' },
          end_date: { type: 'string', description: 'End date YYYY-MM-DD' },
        },
        required: ['session_type_ids', 'start_date', 'end_date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_class',
      description: 'Enrol a customer into a group class. Use this instead of book_appointment for studio classes.',
      parameters: {
        type: 'object',
        properties: {
          class_id: { type: 'integer', description: 'Mindbody ClassId from check_class_schedule result.' },
          session_type_id: { type: 'integer', description: 'Session type ID (e.g. 83).' },
          class_name: { type: 'string', description: 'Human-readable class name (e.g. "Vinyasa Flow").' },
          class_date_time: { type: 'string', description: 'ISO datetime of the class, e.g. 2026-05-01T09:00:00.' },
          client_name: { type: 'string', description: 'Full name (first and last name), as the customer gave it; never make up a surname. Only needed for new customers.' },
          client_email: { type: 'string', description: 'Email address, copied exactly as the customer typed it in this chat. Leave it out only when lookup_client said email_on_file — the server then uses the address on file. NEVER invent, guess or complete an address: an address the customer did not type is rejected (email_required) and nothing is booked. Needed for new customers and when lookup_client said needs_email.' },
          client_phone: { type: 'string', description: 'Website chat only: the phone number the visitor typed in this chat, if any. Never make one up.' },
        },
        required: ['class_id', 'session_type_id', 'class_name', 'class_date_time'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'request_human_handoff',
      description: 'Escalate to a human team member when the customer needs help the bot cannot provide. This flags the chat and emails the team at once. On WhatsApp no email address is needed — the team answers in this chat. Only in the website chat: ask for the customer email first (the team cannot answer there).',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Why the customer needs human help.' },
          customer_email: { type: 'string', description: 'Only an address the customer typed in this chat; leave it out otherwise. Never invent one.' },
        },
        required: ['reason'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'forward_reschedule_request',
      description: "Forward a reschedule request to the Renessence team by email. Use when a customer wants to reschedule / move / change the date or time of an existing appointment. The bot does NOT reschedule itself. First state the reschedule policy, then collect the desired new date and the treatment (appointment type), then call this once. On WhatsApp no email address is needed; only in the website chat ask for it first. Do NOT call cancel_appointments or book_appointment for a reschedule.",
      parameters: {
        type: 'object',
        properties: {
          new_date: { type: 'string', description: 'The new date/time the customer would like, e.g. "<weekday> <day> <month>, afternoon" — with the date looked up in the Session calendar.' },
          treatment: { type: 'string', description: 'The treatment / appointment type to reschedule.' },
          customer_email: { type: 'string', description: 'Only an address the customer typed in this chat; leave it out otherwise. Never invent one.' },
          customer_name: { type: 'string', description: 'Customer name if known.' },
          current_appointment: { type: 'string', description: 'Any detail the customer gave about the current appointment being moved, e.g. "Float this Saturday at 15:00". Optional.' },
        },
        required: ['new_date', 'treatment'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_gift_card',
      description: "Check whether a gift-card number the customer gave is from Renessence's OLD (pre-migration) system, which no longer works for online payment. ALWAYS call this the moment a customer provides a gift-card number they want to use, BEFORE collecting anything else. Returns { is_old_system }. If is_old_system is true, follow the old-gift-card flow in the instructions.",
      parameters: {
        type: 'object',
        properties: {
          gift_card_number: { type: 'string', description: 'The gift-card number exactly as the customer typed it (spaces/dashes are fine — they are ignored).' },
        },
        required: ['gift_card_number'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'forward_gift_card_request',
      description: "Forward a gift-card booking request to the Renessence team by email. Use when a customer wants to pay with a gift card / cadeaubon. The bot does NOT book gift-card requests itself — the team handles them. For a normal gift card, collect the gift card number, which treatment they want, and which day. For an OLD-system gift card (check_gift_card returned is_old_system), collect the gift card number, their email, the appointment date, and the appointment type, and set old_system: true. Ask one at a time if needed, then call this once. Do NOT call book_appointment or send_payment for a gift-card booking.",
      parameters: {
        type: 'object',
        properties: {
          gift_card_number: { type: 'string', description: 'The gift card / cadeaubon number the customer provided.' },
          treatment: { type: 'string', description: 'The treatment / appointment type the customer wants.' },
          preferred_day: { type: 'string', description: 'The day (and time if given), e.g. "<weekday> <day> <month>, afternoon" — with the date looked up in the Session calendar.' },
          customer_name: { type: 'string', description: 'Customer name if known.' },
          customer_email: { type: 'string', description: 'Only an address the customer typed in this chat; leave it out otherwise. Never invent one.' },
          old_system: { type: 'boolean', description: 'Set true when check_gift_card reported is_old_system — flags the email as an old card needing manual transfer.' },
        },
        required: ['gift_card_number', 'treatment', 'preferred_day'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'respond',
      description: 'Send the final response to the customer. ALWAYS call this to end your turn — never output plain text.',
      parameters: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'The message text to send.' },
          ui_type: {
            type: 'string',
            enum: ['none', 'buttons', 'list', 'cta_button'],
            description: 'Type of interactive WhatsApp element to attach.',
          },
          buttons: {
            type: 'array',
            description: 'For ui_type "buttons". Max 3. Title max 20 chars.',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
              },
            },
          },
          list_button_label: { type: 'string', description: 'For ui_type "list". The button label (e.g. "View times").' },
          list_sections: {
            type: 'array',
            description: 'For ui_type "list". Max 10 rows total. Row title max 24 chars, description max 72 chars.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                rows: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      title: { type: 'string' },
                      description: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
          cta_label: { type: 'string', description: 'For ui_type "cta_button". Button label.' },
          cta_url: { type: 'string', description: 'For ui_type "cta_button". The URL.' },
          detected_language: {
            type: 'string',
            enum: ['en', 'nl'],
            description: 'The language of this conversation.',
          },
        },
        required: ['message', 'ui_type'],
      },
    },
  },
];

module.exports = { TOOLS };
