#!/usr/bin/env bash
# Prints the env vars to paste into Vercel after you fill values.
cat <<'EOF'
# Paste into Vercel → hustledesk → Settings → Environment Variables
# Then Redeploy.

# --- Required for cloud auth + short share links ---
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_ANON_KEY=eyJ...anon...
VITE_PUBLIC_APP_URL=https://hustledesk-khaki.vercel.app
# Optional: extra origins allowed to call /api cross-origin (comma-separated).
# Same-origin calls from the app itself need nothing here.
ALLOWED_ORIGINS=

SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJ...service_role...
PUBLIC_APP_URL=https://hustledesk-khaki.vercel.app

# --- Optional: email invoices ---
RESEND_API_KEY=re_...
EMAIL_FROM=HustleDesk <onboarding@resend.dev>
# Optional per-user limits (defaults 20/hour, 100/day)
EMAIL_RATE_LIMIT_PER_HOUR=20
EMAIL_RATE_LIMIT_PER_DAY=100

# --- Optional: M-Pesa STK Pro billing ---
MPESA_ENV=sandbox
MPESA_CONSUMER_KEY=
MPESA_CONSUMER_SECRET=
MPESA_PASSKEY=
MPESA_SHORTCODE=174379
PRO_PRICE_KES=799
# Required for STK: random secret appended to the callback URL (openssl rand -hex 32)
MPESA_CALLBACK_SECRET=
EOF
