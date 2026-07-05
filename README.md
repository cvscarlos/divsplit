<p align="center">
  <a href="https://divsplit.tovo.app/">
    <img src="public/og-banner.png" alt="DivSplit — split group expenses offline, no accounts, no spreadsheets" width="820" />
  </a>
</p>

<p align="center">
  <strong>Split shared expenses with your group — offline, no account, no spreadsheets.</strong>
</p>

<p align="center">
  <a href="https://divsplit.tovo.app/">Live app</a> ·
  <a href="https://divsplit.tovo.app/privacy">Privacy</a> ·
  <a href="https://divsplit.tovo.app/terms">Terms</a>
</p>

---

**DivSplit** is an offline-first, privacy-first group expense splitter for trips, dinners, and shared houses. Create an event, add expenses, and it instantly works out who owes what — settling up with the fewest possible transfers. Everything runs on your device; there are no sign-ups, no email, and no personal data.

## Features

- **Offline-first** — works with no connection; data lives in your browser (IndexedDB) and syncs both ways when you're online.
- **No accounts** — open a link, pick your name, and you're in. Share a private link with the group.
- **Smart settle-up** — minimises the number of transfers to clear everyone's balance, with an optional cash "holder" and pre-paid pot.
- **Reversible history** — every change anyone makes is versioned and logged, so no one can quietly rewrite the bill.
- **Bilingual** — English and Brazilian Portuguese.
- **Installable PWA** — add it to your home screen and use it like a native app.

## Tech stack

React 19 · Vite · TypeScript · Tailwind CSS v4 · shadcn/ui · localforage/IndexedDB · vite-plugin-pwa · Vercel serverless functions (Mongoose + MongoDB Atlas) for optional cross-device sync.

## Local development

```bash
npm install
npm run dev        # Vite dev server
npm run vercel     # run with the serverless API (vercel dev)
```

Other useful scripts:

```bash
npm test           # run the test suite (vitest)
npm run lint       # eslint --fix
npm run typecheck  # tsc for app + api
npm run build      # production build
```

## Privacy

DivSplit stores your data on your device. Event links are private — anyone with a link can view and edit that event — so they're kept out of search engines (see `public/robots.txt`). See the [Privacy Policy](https://divsplit.tovo.app/privacy) for details.
