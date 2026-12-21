
<div align="center">

# Wastoria API
### Smart Waste Management · Server

**The secure workflow engine behind collection, payment, and recovery.**

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-43853D?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5-222222?logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-7-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![Deploy](https://img.shields.io/badge/Deploy-Vercel-111111?logo=vercel&logoColor=white)](https://vercel.com/)

*One API for a complete, auditable waste collection journey.*

</div>

---

## What this service does

The Wastoria API coordinates work between customers, operators, administrators, and external services. It authenticates accounts, validates and stores collection records, calculates fees, verifies payments, and exposes real database-backed dashboard data.

```mermaid
flowchart LR
    Customer[Customer] -->|Request and payment| API[Wastoria Express API]
    Operator[Operator] -->|Schedule, collect, recycle| API
    Admin[Administrator] -->|Manage and assign| API
    API --> Auth[Better Auth and JWT]
    API --> DB[(MongoDB<br/>smart-waste-management)]
    API --> Stripe[Stripe]
    API --> Gemini[Gemini]
    API --> Cloudinary[Cloudinary]
```

## Business workflow

```mermaid
sequenceDiagram
    participant C as Customer
    participant A as Admin
    participant O as Operator
    participant API as API and MongoDB
    participant P as Stripe

    C->>API: Submit categories, estimates, area and pickup details
    API->>API: Save request, price snapshot and estimated fee
    A->>API: Review, approve or reject; assign operator
    O->>API: Confirm schedule and record actual weights
    API->>API: Calculate final fee
    C->>API: Start card payment
    API->>P: Create Checkout session
    P-->>API: Signed webhook or verified session
    API->>API: Save transaction and set payment PAID
    O->>API: Record recycling and complete processing
    API-->>C: Expose request and recycling updates
```

### Request lifecycle

```text
REQUESTED → APPROVED → SCHEDULED → COLLECTED
          → AWAITING_PAYMENT → PAID → COMPLETED
```

Alternative request states: `REJECTED` and `CANCELLED`.

Payment has its own status: `UNPAID`, `PENDING`, `PAID`, or `FAILED`. The API keeps request state and payment state separate, verifies Stripe payments on the server, and prevents duplicate successful transactions.

## Capabilities

- **Auth and access:** Better Auth email/password, optional Google OAuth, MongoDB sessions, JWT issuance, role checks, and resource ownership enforcement.
- **Collection:** Service-area and active-category validation, saved unit-price snapshots, estimated/final fee calculation, scheduling, actual weights, and proof/notes.
- **Administration:** Operator accounts, customer listing, category lifecycle, service areas, request review, assignment, and rejection reasons.
- **Recycling:** Category-level recyclable and non-recyclable quantities, recycling records, and completion workflow.
- **Payments:** Stripe Checkout and webhook verification, transaction history, retry support, and cash-payment recording.
- **Analytics:** Dashboard totals and trends derived from MongoDB records, including requests, revenue, waste, status, area, and recycling.
- **AI assistant:** Gemini-backed general recycling guidance; it does not invent platform records or statistics.
- **Uploads and notifications:** Validated image uploads and user-associated in-app notifications.

## Technology and entry points

| Concern | Implementation |
| --- | --- |
| Runtime | Node.js, ES modules |
| HTTP | Express 5 |
| Database | MongoDB; Better Auth adapter and platform records use `smart-waste-management` |
| Auth | Better Auth, Better Auth JWT plugin, `jose` verification |
| Validation/uploads | Zod and Multer |
| Integrations | Stripe, Google Gemini, Cloudinary |
| Entry point | `index.js` |
| Vercel routing | `vercel.json` sends API paths to `index.js` |

## Run locally

### Requirements

- Node.js 20+
- npm
- MongoDB connection string

### Install, configure, start

```bash
npm install
npm run dev
```

Create a server-side `.env` in this repository:

```env
PORT=5000
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>/?retryWrites=true&w=majority
BETTER_AUTH_SECRET=<long-random-secret-at-least-32-characters>
BETTER_AUTH_URL=http://localhost:5000

FRONTEND_URL=http://localhost:3000
# Optional comma-separated additional origins:
FRONTEND_ORIGINS=

# Optional Google OAuth:
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

# Optional Stripe card checkout and webhook verification:
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=

# Optional recycling assistant:
GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite

# Optional Cloudinary; use the URL or all three individual credentials:
CLOUDINARY_URL=
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
```

The client should run at `http://localhost:3000`; its Next.js rewrite forwards `/api/auth/*` to this server.

> Keep `.env` out of Git. Never put server secrets in a `NEXT_PUBLIC_*` variable or the client repository.

## HTTP API map

Protected endpoints require a valid Better Auth JWT. The server also checks the required role and, where applicable, that the signed-in user owns or is assigned to the requested resource.

### Public, auth, and integrations

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | Service information |
| `GET` | `/api/health` | Health check |
| `*` | `/api/auth/*` | Better Auth routes |
| `GET` | `/api/categories` | Active public categories |
| `GET` | `/api/category-images/:id` | Category image |
| `POST` | `/api/ai/assistant` | Gemini recycling assistant |
| `POST` | `/api/payments/stripe/webhook` | Verified Stripe events |

### Customer — `/api/customer`

| Method | Path |
| --- | --- |
| `GET` | `/service-areas` |
| `POST`, `GET` | `/collection-requests` |
| `GET` | `/collection-requests/:id` |
| `POST` | `/collection-requests/:id/cancel` |
| `GET` | `/payments` |
| `POST` | `/payments/cash`, `/payments/checkout`, `/payments/verify` |
| `GET` | `/dashboard/overview` |

### Operator — `/api/operator`

| Method | Path |
| --- | --- |
| `GET` | `/dashboard/overview` |
| `GET` | `/requests`, `/requests/:id` |
| `PATCH` | `/requests/:id/schedule` |
| `POST` | `/requests/:id/start` |
| `POST` | `/requests/:id/confirm-final-fee` |
| `PATCH` | `/requests/:id/confirm-cash-payment` |
| `GET` | `/recycling` |
| `POST` | `/recycling/:id`, `/recycling/:id/complete` |

### Admin — `/api/admin`

| Resource | Routes |
| --- | --- |
| Dashboard | `GET /dashboard/overview` |
| Requests | `GET /requests`, `GET /requests/:id`, `PATCH /requests/:id/approve`, `/assign`, `/reject`, `/cancel` |
| Customers | `GET /customers` |
| Operators | `GET /operators`, `POST /operators`, `GET /operators/:id`, `PUT /operators/:id`, `PATCH /operators/:id/status`, `DELETE /operators/:id` |
| Areas | `GET /areas`, `POST /areas`, `PUT /areas/:id`, `PATCH /areas/:id/status`, `DELETE /areas/:id` |
| Categories | `GET /categories`, `POST /categories`, `PUT /categories/:id`, `DELETE /categories/:id` |

### Notifications and identity

- `GET /api/notifications`
- `PATCH /api/notifications/:id/read`
- `GET /api/private/me`

## Environment ownership

| Variable | Where | Notes |
| --- | --- | --- |
| `MONGODB_URI` | Server | MongoDB Atlas or compatible URI |
| `BETTER_AUTH_SECRET` | Server | Long, random signing/encryption secret |
| `BETTER_AUTH_URL` | Server | Auth server base URL and JWT issuer |
| `FRONTEND_URL` | Server | Client origin allowed for CORS and OAuth return |
| `FRONTEND_ORIGINS` | Server, optional | Extra comma-separated client origins |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Server | Google OAuth credentials |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Server | Checkout and signed webhook verification |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Server | Assistant provider and model |
| `CLOUDINARY_*` | Server | Optional image hosting |
| `NEXT_PUBLIC_API_URL` | Client | API origin used by Next.js rewrite and API client |

For production, register `<FRONTEND_URL>/api/auth/callback/google` as the Google OAuth authorized redirect URI. The browser calls the client-origin proxy; the server keeps provider credentials private.

## Deploy on Vercel

1. Configure the server project's environment variables.
2. Deploy the Express project; confirm `/api/health` responds with `{"status":"ok"}`.
3. Set the client project's `NEXT_PUBLIC_API_URL` to this API origin.
4. Set the server's `FRONTEND_URL` to the deployed client origin and add preview origins if needed.
5. Register the production Google callback URI in Google Cloud Console.
6. Redeploy both projects after environment or routing changes.

## Local commands

```bash
npm run dev      # Node watch mode
npm run build    # Configured TypeScript compiler
npm start        # Start index.js
```

There is no automated test suite configured in this repository yet.

---

<div align="center">

**Wastoria API** · Trusted identity. Traceable collection. Verified payment.

</div>
