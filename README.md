# CARE — Personal Care Management Application

CARE helps you organise the personal care products you own (skincare, haircare, body care, oral care, and personal hygiene), inspect ingredients and product source evidence, and manage your personal shelf.

> **Important:** CARE does not use AI or machine learning for recommendations or safety judgments, and never treats catalogue data as a guarantee that a product is safe for you.

---

## Project Structure

- `frontend/` — React + TypeScript + Vite web interface
- `backend/` — Node.js + TypeScript + Express REST API
  - `src/routes/` — API endpoint definitions
  - `src/services/` — Business logic
  - `src/integrations/` — External service connectors (n8n, Supabase)
  - `src/middleware/` — Validation, authentication, and error handling
  - `src/types/` — Shared TypeScript types
  - `src/tests/` — Automated backend tests
- `supabase/migrations/` — SQL migrations for PostgreSQL tables and Row Level Security (added in Phase 2)

---

## Prerequisites

1. **Node.js** (v20 or newer recommended) and **npm**
2. **Git**

---

## Local Setup (Phase 1)

1. Copy `.env.example` to `.env` in the project root (`care/.env`):
   ```powershell
   Copy-Item .env.example .env
   ```
2. Install dependencies for both the backend and frontend:
   ```powershell
   npm --prefix backend install
   npm --prefix frontend install
   ```
3. Start the backend server (runs on `http://localhost:4000`):
   ```powershell
   npm run dev:backend
   ```
4. In a second terminal, start the frontend app (runs on `http://localhost:5173`):
   ```powershell
   npm run dev:frontend
   ```
5. Open `http://localhost:5173` in your browser. You should see the CARE interface and a green status confirming it is connected to the backend.

---

## Running Tests

```powershell
npm test
```
