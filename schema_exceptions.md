# Schema exceptions and frontend workarounds

Audience: a code assistant building the **frontend** for the flooring-business project
(client "Anna Johnson" sells/installs flooring). The backend is Express + MySQL in `Backend/`
(`schema.sql` is the source of truth). This file lists every place the schema/API **deviates
from the original project description** and how the frontend should work around it.

If something here conflicts with `schema.sql`, `schema.sql` wins.

---

## 0. General conventions

- Auth: `POST /signin` returns `{ token, userId, role }` (`role` is `"admin"` for Anna, else `"client"`).
  Send `Authorization: Bearer <token>`. Tokens expire after 1 hour. `GET /me` restores the session.
- Routes: public (`/register`, `/signin`, `/products`, `/health`), client (`/client/...`),
  admin (`/admin/...`), plus `GET /photos/:id` (auth required). A client token gets 403 on `/admin`
  and vice versa. **Anna (admin) has no `Client` row, so she cannot submit requests or pay bills.**
- Errors are always `{ "error": "message" }` with 400 (validation), 401, 403, 404, 409 (illegal state transition).
- Dates come back as **strings** (`YYYY-MM-DD` or `YYYY-MM-DD HH:MM:SS`, server local time, no timezone).
  Send dates as `YYYY-MM-DD`. Do not run them through `new Date()` without handling timezone shifts.
- `DECIMAL` values come back as JSON **numbers**. `BOOLEAN` columns (`removal_required`, `is_active`) come back as `0`/`1`.
- The full credit card number is never returned. Profile gives `card_last4` only.

---

## 1. Negotiation: no separate negotiation table

**Spec:** negotiation between client and Anna (requests, quotes, counterproposals, responses) with
every message stored and nothing overwritten.

**Deviation:** there is no `Negotiation` table or free-form message thread. The negotiation is the
**chain of `Quote` versions** for a project (`UNIQUE(project_id, version_no)`):

| Who / what | Where it is stored |
|---|---|
| Client's original request (notes, budget, dates) | `ProjectRequest.notes`, `.budget`, `.preferred_start_date/.preferred_end_date`, `.created_at` |
| Anna's quote or reply to a counterproposal | A **new `Quote` row** (`created_by`, `quote_date`, `note`, items) |
| Client's answer to a quote version | Columns **on that same quote row**: `status`, `responded_at`, `response_note`, `counter_budget`, `counter_start_date`, `counter_end_date` |
| Anna rejecting the whole request | `ProjectRequest.status='rejected'` + `ProjectRequest.status_note` (reason required) |
| Client canceling the request | `ProjectRequest.status='canceled'` + `status_note`; also copied to the outstanding quote's `response_note` |

`Quote.status` meanings: `pending` (awaiting the client), `countered` (client sent a
counterproposal), `accepted`, `rejected` (client rejected), `canceled` (request canceled by client,
or withdrawn because Anna rejected the request), `superseded` (Anna issued a newer version).
`ProjectRequest.status`: `submitted`, `quoted`, `negotiating`, `accepted`, `rejected`, `canceled`.

**Consequences and workarounds**

- **One client response per quote version.** A client cannot send a second counterproposal or an
  extra note on the same version; the next move belongs to Anna (a new version). Disable the
  counter/accept/reject buttons unless the version is `status='pending'` **and** it is the latest
  version **and** the project status is `quoted`.
- **Anna cannot send a text-only reply.** Replying to a counterproposal means creating a full new
  quote (at least one line item). Offer a "Revise quote" form pre-filled from the previous version
  (reuse `GET /admin/projects/:id/quote-draft` for material lines).
- **No client message before the first quote.** Before any quote exists the client can only cancel.
- **Rendering a conversation timeline:** fetch `GET /client/projects/:id` (or `/admin/projects/:id`),
  sort `quotes` by `version_no`, and for each version emit up to two entries:
  1. Anna's entry: `quote_date`, author (`author_fname`/`author_lname`), `note`, totals, items.
  2. Client's entry (only if `responded_at` is set): `responded_at`, outcome from `status`
     (a `countered` version that is later `superseded` **still has** `responded_at`/`counter_*`
     filled in, so show it as a counterproposal when `counter_*` or `response_note` is present and
     `responded_at` is set), `response_note`, and `counter_budget` / `counter_start_date` / `counter_end_date`.
  Put the project's original request (notes, budget, dates) at the top of the timeline.
- **Telling who rejected a request:** project `rejected` with its latest quote `rejected` = the
  client rejected the quote. Project `rejected` with no quotes or only `canceled` quotes = Anna
  rejected it. In both cases show `status_note` as the reason.
- **A rejected or canceled project is final.** There is no re-open; the client submits a new request.
- Accepting a quote ends negotiation immediately and creates the order (section 5).

---

## 2. Quotes: totals vs. line items

**Spec:** quote has estimated material cost, labor cost, other charges/discounts, total, proposed
installation window, optional note, plus line items.

**Deviation:** the three cost columns are **derived roll-ups** computed by the server, not entered:

- `material_cost` = line items of type `material` + `underlayment`
- `labor_cost` = `removal` + `labor` + `trim` + `stairs`
- `other_charges` = `delivery` + `other` + `discount` (discounts are stored as **negative** amounts)
- `total_price` = sum of the three; it cannot be negative.

**Workarounds**

- The quote form should collect line items only, not the three totals. Show the roll-ups from the response.
- Material lines are priced by the server: `quantity = room.area_sqft × (1 + waste_percent/100)`;
  products priced per box/carton/case are billed in **whole boxes** (`billable_units` is rounded up using
  `coverage_per_box`). Always display `quantity` (area incl. waste), `billable_units`, `unit_price`, `amount`.
- Waste is a **per-line** `waste_percent` (0 to 100) with an optional `default_waste_percent` for the whole
  quote. The spec's 500 sq ft at 10% → 550 sq ft example holds.
- For `material` items send `{ item_type:'material', room_id, waste_percent?, material_id?, unit_price? }`
  (`material_id`/`unit_price` let Anna substitute product or price per quote). For other types send
  `amount` **or** `quantity` + `unit_price`. Do not send a negative amount; use `item_type:'discount'`.
- A quote needs at least one item and a `proposed_start_date` (end date optional).

---

## 3. Project request details

- **Rooms:** each room has exactly **one** product (`material_id`, must be an active catalog product).
  `length`/`width` are optional; **if both are sent the server computes `area_sqft = length × width`
  and ignores any `area_sqft` sent**. Otherwise `area_sqft` is required. `ProjectRequest.total_area` is
  the stored sum of room areas (do not compute it client-side).
- `current_floor` and `installation_preference` are **free text**, not enums. Offer a dropdown of the
  spec's examples (straight, diagonal tile, herringbone, other) plus a text fallback.
- `service_address` defaults to the client's registered address when omitted.
- A request is submitted with `POST /client/projects` including all rooms (at least one). Rooms cannot be
  edited afterwards.
- **Photos** are not in the JSON body. After creating the project, upload with
  `POST /client/projects/:id/photos` as `multipart/form-data`, field name `photos`.
  Limits: 5 photos **per project in total** (enforced by the API, not the database), 5 MB each,
  JPEG/PNG/WebP/GIF only. Files live on disk; the DB stores metadata.
- **Viewing photos:** `GET /photos/:id` requires the `Authorization` header, so `<img src>` will 401.
  Fetch with the token and convert to a blob URL. Photo objects in project detail carry `photo_id` and `url`.

---

## 4. Product catalog

**Spec:** Anna maintains products (add/edit/remove).

**Deviation:** products are **never deleted**; removal sets `is_active = 0` so historical rooms,
quotes and orders keep valid references.

- UI: label the action "Deactivate"/"Hide". Restore with `POST /admin/products/update { material_id, is_active:true }`.
- `GET /products` (public) and `GET /products/:id` return **active products only**. Anna lists inactive
  ones with `GET /admin/products?include_inactive=true`.
- Do not call `GET /products/:id` for historical items; use `product_name`/`product_type` already
  included in project, quote, and order responses.
- Required: `name` (unique), `type` (category), `unit_price`. `pricing_unit` defaults to `sq ft`.
  `coverage_per_box`, brand, material, color, dimensions, description are optional.

---

## 5. Orders

- An order is created automatically by `POST /client/quotes/:id/accept` (one order per accepted quote).
  There is no separate "create order" endpoint.
- Only **material** line items become `OrderItem` rows (per room): `area_sqft`, `expected_quantity`
  (includes waste), `unit_price` (effective price per quantity unit), `actual_quantity` (null until completion).
  Non-material charges (labor, delivery, etc.) are only on the quote.
- Status flow (Anna only): `scheduled` → `in progress` (`/admin/orders/:id/start`) → `completed`
  (`/admin/orders/:id/complete`), or `canceled`. **Clients cannot cancel an order** after accepting.
- Completing an order **requires `actual_quantity` for every order item** in a single call; there is no
  partial save. Build the completion form from `order.items`.
- `actual_install_date` / `completion_date` default to today if omitted; `completion_notes` is optional.

---

## 6. Billing: no bill event table

**Spec:** every bill version and every bill-related response is stored; client may pay or dispute with
a note; Anna may explain, adjust, discount/credit, or revise.

**Deviation:** there is no `BillEvent` log. Everything hangs off **`BillVersion`** rows
(`UNIQUE(bill_id, version_no)`); `Bill.current_version` points to the latest.

| Action | Stored as |
|---|---|
| Anna generates the bill | `Bill` + `BillVersion` v1 (`created_by`, `created_at`, `note`) |
| Anna revises (adjusts / credits / discounts) | New `BillVersion` + new `BillItem` rows; bill status → `open` |
| Client disputes | `dispute_note` + `disputed_at` **on the version being disputed**; bill status → `disputed` |
| Anna explains a charge without changing it | New `BillVersion` with the **same items and total** and her explanation in `note`; bill status → `open` |
| Client pays | `Payment` row (`bill_version_id`, `amount`, `paid_at`) and `Bill.status='paid'`, `Bill.paid_at` |

**Consequences and workarounds**

- **One dispute per bill version.** After disputing, the client cannot add to the dispute; Anna must
  respond (new version) before they can dispute again. Hide the dispute button when the latest
  version already has `dispute_note`.
- **Anna's "respond" endpoint only works while the bill is `disputed`** (409 otherwise). To change a bill
  that is not disputed use "revise". Both create a new version.
- **Revise sends the complete adjustment list**, not a delta: the new version is
  `quote_total` line (added automatically from the order's agreed price) + the adjustment lines you send.
  Pre-fill the form from the latest version's items (skip the `quote_total` item).
- Adjustment item types: `additional_material`, `subfloor_repair`, `additional_labor`, `upgrade`, `discount`,
  `credit`, `other`. `discount`/`credit` are stored negative. Bill total cannot go below 0.
- **A bill can only be generated for a `completed` order, once per order** (`UNIQUE`). A canceled order
  can never be billed.
- **Timeline rendering:** `GET /client/bills/:id` returns `versions[]` (each with `items`, `note`,
  `created_at`, author name, `dispute_note`, `disputed_at`) and `payments[]`. Render per version: Anna's
  entry (`created_at`, `note`, items/total), then, if `dispute_note` is set, the client's dispute
  (`disputed_at`, `dispute_note`); finally the payment (if any). The bill's `status` is `open`,
  `disputed`, or `paid`; "remains under dispute" = `disputed` with no newer version from Anna.
- **The bill date is the original generation time (`Bill.created_at`)**; revisions do **not** reset it.
  Overdue/late logic (dashboard queries 8 to 10) uses this date, so show it prominently and also show each
  version's own `created_at`.
- A client **may pay while a bill is disputed** (this pays the current version in full).

### Payment is simulated and slightly simplified

- `POST /client/bills/:id/pay` takes **no card details**; it uses the card on file. No real processing.
- **`Payment` does not store the card used.** If a client changes their card after paying, the profile's
  `card_last4` will not match what was charged. Do not present profile `card_last4` as a receipt detail;
  show payment `amount` and `paid_at` only.
- Payments are always the full current-version amount; there are no partial payments. One payment per
  bill is enforced by the API (bill status), not by a DB constraint.
- The credit card is stored as plain text in `Client.credit_card` (as the spec demands a card per client).
  Registration only checks 13 to 19 digits (no Luhn check). Never log it or echo it back.

---

## 7. Demo-date override (for dashboard demos)

Dashboard queries 8 to 10 depend on bills being 7+ days old or paid within 24 hours, which is
impractical to show live. When the server runs with `ALLOW_DEMO_DATES=true`, these optional JSON fields
accept back-dated timestamps (`YYYY-MM-DD` or `YYYY-MM-DD HH:MM[:SS]`):

| Endpoint | Field | Effect |
|---|---|---|
| `POST /admin/projects/:id/quotes` | `quote_date` | Quote version timestamp |
| `POST /client/quotes/:id/accept` | `accepted_at` | Stored in `Quote.responded_at` (this is the "accepted date" used by dashboard query 3) |
| `POST /admin/orders/:id/bill` | `bill_date` | `Bill.created_at` and v1 `created_at` |
| `POST /client/bills/:id/pay` | `paid_at` | `Payment.paid_at`, `Bill.paid_at` (must not be before the bill date) |

Workaround: add a clearly-labeled "Demo mode" date input to those four forms, hidden unless a config flag
is on. Without the server flag, sending these fields returns 400. Never send them in normal flows.

---

## 8. Dashboard queries: interpretations

All are `GET /admin/reports/<path>` returning `{ query, title, data: [...] }`; `GET /admin/reports`
lists them. Query 3 takes `?year=2026&month=3` (defaults to the current month). SQL text is in `sql.txt`.

| # | Path | Interpretation to display/explain |
|---|---|---|
| 1 | `best-customers` | Completed orders whose bill is paid; total = sum of `Payment.amount`; sorted by total desc |
| 2 | `window-shoppers` | 3 or more requests and **no** quote ever accepted |
| 3 | `monthly-sales` | Accepted quotes whose **accepted date (`Quote.responded_at`)** falls in that month |
| 4 | `inactive-clients` | Registered clients with zero requests |
| 5 | `largest-projects` | Completed orders with max total room area (sum of order items; ties all shown) |
| 6 | `popular-materials` | Installed sq ft per product from **completed** orders; products never installed show `0` |
| 7 | `material-cost-analysis` | Completed orders, per product, where actual quantity is at least 110% of estimated |
| 8 | `overdue-bills` | Not paid and bill date older than 7 days |
| 9 | `problem-customers` | 2 or more overdue bills and none paid within 7 days after becoming overdue (i.e. within 14 days of the bill date) |
| 10 | `excellent-customers` | At least one paid bill, every bill paid within 24 h, no unpaid bill older than 24 h; avg payment time in **minutes** (`avg_payment_minutes`) |

Notes: Query 6 uses **room area** (`OrderItem.area_sqft`) as "installed square footage", not
`actual_quantity` (which includes waste). Query 5 also uses room area. Query 7 uses the quantities
including waste on both sides. Show these definitions as help text on the dashboard.

---

## 9. Rules enforced only in the API (not by the database)

The frontend should respect these to avoid 409/400 responses:

- Max 5 photos per project.
- Legal status transitions (quote actions only while `pending` on the latest version; project cancel/reject
  only while `submitted`/`quoted`/`negotiating`; order start only from `scheduled`; complete from
  `scheduled`/`in progress`; no editing of paid bills).
- One dispute per bill version; respond only while `disputed`.
- Bill only for completed orders, one per order, one payment per bill.
- Quote totals/roll-ups and `ProjectRequest.total_area` are server-computed; never trust client-side math
  for stored values (use it only for previews).

---

## 10. Accounts

- Registration (`POST /register`) is **client-only** and requires email, first/last name, address, phone,
  credit card, and password (8 to 200 characters). Returns `client_id`. Duplicate email → 409.
- Anna's account is **not** self-registered; it is seeded from `ADMIN_EMAIL`/`ADMIN_PASSWORD` in the
  backend `.env`. Existing admins can promote a user via `POST /admin/addAdmin { user_id }`.
- Route the UI by `role` from `/signin` (`/admin/...` screens for admin, `/client/...` for client).
