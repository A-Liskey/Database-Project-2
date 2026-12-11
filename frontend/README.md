# Anna's Flooring — Database-connected frontend

This is a static, responsive frontend for the Express + MySQL/MariaDB flooring application described in the supplied project specification. It is designed to be served by Apache/XAMPP while the Node/Express API runs separately.

## Files
- `index.html` — sign-in, registration, and application shell
- `styles.css` — responsive interface styles
- `app.js` — API integration and client/admin workflows

## Install under XAMPP
1. Extract this folder into:
   `C:\xampp\htdocs\DSE_6100_Project_2\Project2\frontend`
2. Confirm Apache is running in XAMPP.
3. Start your existing Node backend on port `5050`.
4. Open:
   `http://localhost/DSE_6100_Project_2/Project2/frontend/`

The frontend calls `http://localhost:5050` by default. It does not connect directly to MySQL; all database access goes through your Express API.

## API and schema expectations
This frontend follows the uploaded API guide:
- Public: `POST /register`, `POST /signin`, `GET /me`, `GET /products`
- Client: `/client/projects`, `/client/history/quotes`, `/client/orders`, `/client/bills`
- Admin: `/admin/products`, `/admin/projects`, `/admin/orders`, `/admin/bills`, `/admin/reports`
- Photos: `GET /photos/:id` and project photo upload.

The frontend uses the documented endpoint paths and actions, including:
- `POST /client/projects`
- `POST /client/projects/:id/photos` (multipart field `photos`)
- `GET /client/projects/:id` and `/admin/projects/:id`
- `GET /client/history/quotes`
- `POST /client/quotes/:id/accept`, `/reject`, `/counter`
- `POST /admin/projects/:id/quotes`, `/reject`
- `POST /admin/orders/:id/start`, `/complete`, and `/admin/orders/:id/bill`
- `POST /client/bills/:id/dispute`, `/pay`
- `POST /admin/bills/:id/revise` and `/respond`
- `GET /admin/reports/:path`

Some action paths and payload names are based on the route patterns documented in the requirements guide. If your actual backend uses a different route or payload property, update the endpoint in `app.js` to match the implementation. The backend's `Backend/` source was not included with this frontend request, so I could not verify each route against running server code.

## If your API is on a different port
Edit the first line of `app.js`:
```js
const API_BASE = "http://localhost:5050";
```
Or set it in the browser console:
```js
localStorage.setItem("anna_api_base", "http://localhost:5050");
location.reload();
```

## CORS / Apache
Your Express API must allow requests from the Apache frontend origin, e.g. `http://localhost`. The backend should handle CORS and the `Authorization: Bearer <token>` header. Do not add a second conflicting CORS middleware if one is already configured.

## Important business rules implemented in the UI
- Anna's admin account is seeded by the backend; clients self-register.
- Rooms are submitted with a new project and are not edited after submission.
- Each room has one active catalog product.
- Admins can review project details and photos, reject requests with a reason, or approve them by sending a quote. A client must accept the quote before an installation order is created.
- Quotes start with room material estimates and allow the admin to add labor and other charges; totals are computed by the server.
- Quote totals are server-computed from quote line items.
- Quote negotiation uses quote versions; client responses are limited to the latest pending version.
- Accepting a quote creates the installation order.
- Clients cannot cancel accepted orders or dispute orders.
- Orders are completed by Anna with actual quantity for every material line.
- Bills are generated only for completed orders.
- Bill disputes are note-only; Anna creates a new bill version to explain or adjust charges.
- Payments are simulated and use the card on file; no card details are sent to the pay endpoint.
- Product deactivation preserves historical references.
- Reports use the supplied report paths and definitions.

## Security note
The supplied schema stores credit card numbers as plain text. This is not safe for real customer payment data. Use fake card numbers for this coursework demonstration only, and never deploy this design for real payments. Rotate any JWT secret that has been exposed in shared project material.
