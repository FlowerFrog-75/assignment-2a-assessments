# figma-make-app

React + Vite + Tailwind CSS project running inside Figma Make.

## Development Server

A Vite development server is **already running** on `$PORT` (default 8443). You don't need to start it manually.

- Preview URL: The user can access the running app through the preview panel
- Hot reload: Changes to source files are reflected immediately

## Project Structure

This is the canonical project structure. Start with task-relevant files below. Only follow imports or inspect other files when required, when a documented path is missing, or when the repository contradicts this guide.

- `src/main.tsx` - React entrypoint; imports `src/index.css` and mounts `src/App.tsx` into the `#root` element
- `src/App.tsx` - Primary application component and the usual starting point for UI work
- `src/index.css` - Global CSS entrypoint and Tailwind CSS v4 import
- `index.html` - Vite HTML shell containing the `#root` element and loading `src/main.tsx`
- `package.json` - Project dependencies and the Vite build, development, preview, and formatting scripts
- `vite.config.ts` - Vite configuration with React, Tailwind CSS v4, and Figma Make plugins plus the `@` alias for `src`
- `.mise.toml` - Toolchain versions for Node.js and pnpm

## Dependencies

- Runtime: React 19 and React DOM 19
- Styling: Tailwind CSS v4 with the `@tailwindcss/vite` plugin
- Build tooling: Vite 8, TypeScript 5.7, and `@vitejs/plugin-react`
- Formatting: oxfmt

## Styling

This project uses **Tailwind CSS v4** through the `@tailwindcss/vite` plugin configured in `vite.config.ts`. `src/index.css` imports Tailwind with `@import 'tailwindcss';`. Use Tailwind utility classes directly in JSX and put global CSS or Tailwind v4 theme customization in `src/index.css`. This scaffold does not need a Tailwind config file or PostCSS config.

`src/main.tsx` imports `src/index.css`, so global font wiring belongs in `src/index.css`. Keep CSS `@import` statements first, then add any `@font-face` rules and font-family defaults there.

## Server side (database and blockchain)

The repository also has a Node.js back end. **Nothing in `src/` may import from these folders.** They hold database passwords and signing keys.

- `server/`: Express API (`server/index.ts`, routes in `server/api/`), MongoDB models (`server/db/`), Hyperledger Fabric client (`server/ledger/`). See `server/README.md`.
- `mongodb/`: self-hosted MongoDB (Docker Compose). See `mongodb/README.md`.
- `fabric/`: Hyperledger Fabric network and the `skillcoin` chaincode. See `fabric/README.md`.

One install serves many schools. Each school has its own database and Kanavoogle staff live in a separate platform database (`server/db/tenant.ts`). Models are tenant-scoped and throw outside a tenant: request handlers get one from the session; scripts and background jobs must use `withTenant(...)` or `forEachSchool(...)`. Never add a query that bypasses this, and run `pnpm test:isolation` after changing sessions, models or routes. The `kanavoogle` role reaches `/api/platform/*` and, with the `X-School` header that `src/lib/api.ts` adds after **Open school**, a school's admin routes.

Users sign in (`src/lib/auth.tsx`); pages and who may open them are listed in `src/lib/pages.ts` (`canOpen` gives Kanavoogle the admin pages only while a school is open), and the current page is kept in the URL hash (`#/digital-wallet`). Screens load data with `useApiData(path, sampleData)` from `src/lib/api.ts` and must render `<PageStatus>` from `src/components/ui.tsx` until `ready` is true. Changes go through `apiSend()`, which adds the CSRF header. Sample data is shown only in the development **design preview**, which the sign-in page offers when the API isn't running (as in the Figma Make preview); production builds never show it. When changing a screen, keep its sample data in the same shape as the API response. `vite.config.ts` proxies `/api` to the API server (`pnpm api`, port 4000).

AI features (`server/ai/`, routes in `server/api/ai.ts`) use the shared patterns in `src/components/ui.tsx`: `AiBadge` (provenance: real AI vs the amber "Offline demo · not real AI"), `AgentTimeline` (the agents' live steps) and `AiSuggestion` (a suggestion the teacher accepts or ignores). Violet is the one AI accent and AI buttons start with ✦. Check `useAiStatus()` (`src/lib/ai.ts`) and disable AI buttons with `AI_OFF_MESSAGE` as the tooltip when the mode is `off`. AI output is never saved or shown to students without a teacher's action.

Charts use the shared components in `src/components/charts.tsx` (skill bullet bars with level bands and a class-average tick, level distribution, heatmap cells, trend line). Keep the four levels (Beginning <50, Developing 50–74, Proficient 75–89, Advanced 90+), a finding as the chart title, printed values, and "Not assessed yet" instead of 0.

- `deploy/`: production Docker image, Compose file with Caddy (HTTPS) and backups. See `deploy/README.md`.
