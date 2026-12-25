# StoreFlow AI — Multi-MCP Store Management System

A Node.js & Express store management hub powered by multiple **Model Context Protocol (MCP)** servers, **Gemini Vision** invoice parsing, and **Oracle Autonomous AI Database** (via ORDS OAuth 2.0).

Includes separate **Manager** and **Associate** views, human-in-the-loop approvals, multi-channel alerts (**Email, Slack, WhatsApp**), and a live horizontal status tracker.

---

## Features

- **Multi-MCP Architecture**
  - `mcp/inventory.js` — live SKU stock lookups and availability checks (`available → after`)
  - `mcp/invoices.js` — invoice PDF/image ingestion parsed with **Gemini Vision** (`@google/genai`)
  - `mcp/approvals.js` — human-in-the-loop approval creation and state transitions
- **Oracle Autonomous AI Database over ORDS OAuth 2.0** — connects via `client_credentials` token flow with no physical wallet file required
- **Role-Based Views**
  - **Manager View** — review pending requests, inspect invoice details, and approve/reject updates
  - **Associate View** — submit stock requests, upload invoices, and track progress on a live train-style horizontal stepper (`Submitted → Alerts Sent → Manager Review → Approved/Rejected → Oracle DB`) with auto-polling
- **Multi-Channel Notifications**
  - Email via **Nodemailer** (Gmail App Password)
  - Slack via **Incoming Webhooks**
  - WhatsApp via **Twilio Sandbox**

---

## Project Structure

```text
storeflow-mcp-hub/
├── mcp/
│   ├── inventory.js       # Inventory & SKU MCP server
│   ├── invoices.js        # Invoice parsing MCP server
│   └── approvals.js       # Approval workflow MCP server
├── public/
│   ├── index.html         # Manager & Associate dashboard UI
│   └── table_ddl.sql      # Oracle DB table definitions (sf_users, sf_inventory, sf_invoices, sf_approval_requests)
├── db.js                  # Oracle ORDS OAuth 2.0 client
├── notify.js              # Email, Slack & WhatsApp alert dispatcher
├── orchestrator.js        # Multi-MCP coordinator
├── seed.js                # Sample inventory, invoice & request seeder
├── server.js              # Express API server
├── .env                   # Local secrets (do NOT commit)
├── .gitignore
└── package.json
```

---

## Prerequisites

- **Node.js** (v18+ recommended)
- **Oracle Autonomous AI Database** with **ORDS AutoREST** enabled on your tables
- **Google Gemini API key**
- *(Optional)* Gmail App Password, Slack Incoming Webhook URL, and Twilio Sandbox credentials for alerts

---

## Setup & Run

### 1. Clone the repository
```bash
git clone https://github.com/Sudiptaban1995/storeflow-mcp-hub.git
cd storeflow-mcp-hub
```

### 2. Install dependencies
```bash
npm install
```
*(On Windows PowerShell, if script execution is blocked, run `npm.cmd install` or enable `RemoteSigned` for CurrentUser.)*

### 3. Configure `.env`
Create a `.env` file in the project root with your credentials (never commit `.env` to Git):

```env
PORT=3000

# Oracle Autonomous AI DB (ORDS OAuth 2.0 - no trailing /oauth/token)
ORDS_BASE_URL=https://<your-adb-host>/ords/admin
ORDS_CLIENT_ID=<your-ords-client-id>
ORDS_CLIENT_SECRET=<your-ords-client-secret>

# Gemini AI
GEMINI_API_KEY=<your-gemini-api-key>

# Email (Nodemailer / Gmail App Password)
SMTP_USER=<your-email@gmail.com>
SMTP_PASS=<your-16-char-app-password>
MANAGER_EMAIL=<manager-email@example.com>

# Slack Incoming Webhook
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...

# WhatsApp (Twilio Sandbox - optional)
TWILIO_SID=<your-twilio-sid>
TWILIO_TOKEN=<your-twilio-token>
TWILIO_WHATSAPP_FROM=whatsapp:+14155238886
MANAGER_WHATSAPP_TO=whatsapp:+91<number>

# App Security & Public URL (for approval links in Email/Slack/WhatsApp)
JWT_SECRET=<random-long-secret>
APP_BASE_URL=https://<your-service>.onrender.com
```

### 4. Set up Oracle tables & sample data
1. Run `public/table_ddl.sql` in Oracle Database Actions (SQL Worksheet) to create:
   - `sf_users`
   - `sf_inventory`
   - `sf_invoices`
   - `sf_approval_requests`
2. Enable ORDS AutoREST on those tables.
3. Optionally run `node seed.js` to insert sample SKUs, invoices, and an approval request.

### 5. Start the server
```bash
node server.js
```

Open `http://localhost:3000` in your browser (or check live DB connectivity at `http://localhost:3000/api/inventory`).

---

## Deploy to Render (Run 24/7 from Mobile)

1. Push your latest commits (including `render.yaml` and `"start": "node server.js"` in `package.json`) to GitHub.
2. On [Render](https://render.com), click **New +** -> **Blueprint** (or **Web Service**), connect `Sudiptaban1995/storeflow-mcp-hub`, and select branch `main`.
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Health Check Path: `/health`
3. Add your environment variables in Render (**Environment** tab):
   - Required: `ORDS_BASE_URL`, `ORDS_CLIENT_ID`, `ORDS_CLIENT_SECRET`, `GEMINI_API_KEY`, `JWT_SECRET`
   - Optional alerts: `SMTP_USER`, `SMTP_PASS`, `MANAGER_EMAIL`, `SLACK_WEBHOOK_URL`, `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_WHATSAPP_FROM`, `MANAGER_WHATSAPP_TO`
   - Optional: `APP_BASE_URL` (Render's `RENDER_EXTERNAL_URL` is used automatically if `APP_BASE_URL` is omitted)
4. Once live, open `https://<your-service>.onrender.com` on your mobile browser (you can also tap **Add to Home Screen** on iOS/Android for an app-like experience).

---

## Demo Logins

| Role | Email | Password |
| :--- | :--- | :--- |
| **Manager** | `manager@store.com` | `manager123` |
| **Associate** | `associate@store.com` | `associate123` |

---

## Key API Endpoints

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `POST` | `/api/login` | Sign in as Manager or Associate |
| `GET` | `/api/inventory` | Fetch live inventory items from Oracle DB |
| `GET` | `/api/requests` | List approval requests for tracker/queue |
| `POST` | `/api/statement` | Submit natural-language store request |
| `POST` | `/api/upload-invoice` | Upload invoice PDF/image for Gemini Vision parsing |
| `POST` | `/api/approvals/:token/approve` | Approve a pending request and update Oracle DB |
| `POST` | `/api/approvals/:token/reject` | Reject a pending request |

---

## Security Notes

- Always keep `.env` in `.gitignore` and never commit API keys, database secrets, or webhook URLs.
- Rotate any credentials immediately if they are ever exposed in screenshots, logs, or commits.
- Replace the demo login credentials with `sf_users` bcrypt-backed authentication before any production deployment.
