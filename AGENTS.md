# Digital Skills Wallet

React 19 + Vite + Tailwind CSS v4 front end (`src/`), Express + MongoDB + Hyperledger Fabric back end (`server/`). One installation serves many schools, run by Kanavoogle.

## Development

`pnpm dev:full` runs the API (port 4000) and the Vite dev server (`$PORT`, default 8443, which proxies `/api`). See README.md for the database and blockchain.

- `src/main.tsx` mounts `src/App.tsx` and imports `src/index.css`
- `src/App.tsx` - page switching and the signed-in shell
- `src/index.css` - Tailwind import (`@import 'tailwindcss';`) and global fonts; keep `@import` statements first
- `index.html` - page shell: title, meta tags, `#root`
- `public/` - static files copied as-is (favicon)
- `vite.config.ts` - React and Tailwind plugins, the `@` alias for `src`, the `/api` proxy
- `.mise.toml` - Node.js and pnpm versions

Use Tailwind utility classes in JSX; there is no Tailwind or PostCSS config file. Format with oxfmt (`pnpm format`).

## Server side (database and blockchain)

The repository also has a Node.js back end. **Nothing in `src/` may import from these folders.** They hold database passwords and signing keys.

- `server/`: Express API (`server/index.ts`, routes in `server/api/`), MongoDB models (`server/db/`), Hyperledger Fabric client (`server/ledger/`). See `server/README.md`.
- `mongodb/`: self-hosted MongoDB (Docker Compose). See `mongodb/README.md`.
- `fabric/`: Hyperledger Fabric network and the `skillcoin` chaincode. See `fabric/README.md`.

One install serves many schools. Each school has its own database and Kanavoogle staff live in a separate platform database (`server/db/tenant.ts`). Models are tenant-scoped and throw outside a tenant: request handlers get one from the session; scripts and background jobs must use `withTenant(...)` or `forEachSchool(...)`. Never add a query that bypasses this, and run `pnpm test:isolation` after changing sessions, models or routes. The `kanavoogle` role reaches `/api/platform/*` and, with the `X-School` header that `src/lib/api.ts` adds after **Open school**, a school's admin routes.

Users sign in (`src/lib/auth.tsx`); pages and who may open them are listed in `src/lib/pages.ts` (`canOpen` gives Kanavoogle the admin pages only while a school is open), and the current page is kept in the URL hash (`#/digital-wallet`). Screens load data with `useApiData(path, sampleData)` from `src/lib/api.ts` and must render `<PageStatus>` from `src/components/ui.tsx` until `ready` is true. Changes go through `apiSend()`, which adds the CSRF header. Sample data is shown only in the development **design preview**, which the sign-in page offers when the API isn't running (`pnpm dev` alone); production builds never show it. When changing a screen, keep its sample data in the same shape as the API response. `vite.config.ts` proxies `/api` to the API server (`pnpm api`, port 4000).

AI features (`server/ai/`, routes in `server/api/ai.ts`) use the shared patterns in `src/components/ui.tsx`: `AiBadge` (provenance: real AI vs the amber "Offline demo · not real AI"), `AgentTimeline` (the agents' live steps) and `AiSuggestion` (a suggestion the teacher accepts or ignores). Violet is the one AI accent and AI buttons start with ✦. Check `useAiStatus()` (`src/lib/ai.ts`) and disable AI buttons with `AI_OFF_MESSAGE` as the tooltip when the mode is `off`. AI output is never saved or shown to students without a teacher's action.

Charts use the shared components in `src/components/charts.tsx` (skill bullet bars with level bands and a class-average tick, level distribution, heatmap cells, trend line). Keep the four levels (Beginning <50, Developing 50–74, Proficient 75–89, Advanced 90+), a finding as the chart title, printed values, and "Not assessed yet" instead of 0.

- `deploy/`: production Docker image, Compose file with Caddy (HTTPS) and backups. See `deploy/README.md`.
