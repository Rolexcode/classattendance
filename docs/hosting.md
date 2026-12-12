# Hosting and provider decision

## Recommended prototype setup

- **Frontend:** Vercel (Git-connected deployment; Cloudflare Pages was evaluated).
- **Database:** Supabase PostgreSQL Free for development and controlled pilots.
- **Trusted server operations:** Supabase Edge Functions.
- **Repository:** GitHub, with SQL migrations committed alongside the application.

This avoids Firebase and keeps the data model in standard PostgreSQL.

## Why a database is still required

Attendance is not merely a message that disappears after delivery. Lecturers need durable records they can revisit, search and export. The server also needs a trusted source of truth for session state and duplicate prevention.

The data footprint is small because the product stores text, timestamps and limited location metadata rather than media files. We should measure actual row and index sizes during testing rather than provision a large database in advance.

## Current free-tier facts to re-check before launch

- Supabase Free currently includes 500 MB database size, 5 GB egress and 500,000 Edge Function invocations. Free projects can pause after one week of inactivity; automatic backups are not included.
- Cloudflare Pages Free currently allows 500 builds per month and 20,000 files per site. Pages Functions count against Workers usage limits.
- Vercel's Hobby terms describe the plan as for personal, non-commercial use. Since this product is intended for adoption by universities, do not assume Hobby is the right long-term production plan.

## Production warning

A free tier is useful for building and a controlled pilot, but it is not a production reliability commitment. Before a university-wide rollout, budget for a database plan with backups, monitoring, restore capability and support. Keep database migrations portable so Supabase can be replaced by another PostgreSQL provider without redesigning the application.

## Sources

- Supabase pricing: https://supabase.com/pricing
- Cloudflare Pages limits: https://developers.cloudflare.com/pages/platform/limits/
- Cloudflare D1 limits and pricing (evaluated, not selected for the first prototype): https://developers.cloudflare.com/d1/platform/limits/ and https://developers.cloudflare.com/d1/platform/pricing/
- Vercel terms: https://vercel.com/legal/terms
