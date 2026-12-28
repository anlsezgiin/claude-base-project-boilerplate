---
paths:
  - "apps/web/**"
  - "apps/admin/**"
---

# Web and admin rules

- Latest stable framework version, TypeScript strict. The PM and the user pick the stack in the first task. Both apps use the same one.
- Colors, spacing and type are CSS variables that follow `design/DESIGN.md`. No raw hex values in components.
- API calls go through one client. Branch on `error.code`, never on `error.message`. Types follow the API's Swagger.
- Session tokens live in `httpOnly`, `Secure`, `SameSite` cookies, never in localStorage. Values that reach the browser are public.
- **Account deletion**: `GET /users/me` tells which proof to ask for (`hasPassword`, `provider`). For Google and Apple start a new sign-in right before the call. Is `provider` `apple`? Then send a new Apple `authorizationCode` too. Wait up to 20 s, and on 204 end the local session.
- Every page handles loading, empty and error. Forms show the error next to the field and keep what the user typed.
- Accessibility: real buttons and links, visible focus, labels, contrast of 4.5:1 or more, works by keyboard.
- **Web:** every public page has a title, description, share image and one `h1`. Images have a size and a modern format. Watch the page weight.
- **Admin:** the API checks the role on every route. Hiding a button is not protection. Dangerous actions ask first and name what will change. Long lists are paged on the server.
- Error tracking: the official Sentry package for the framework, set up with the app and off without a DSN. No personal data, no session replay.
- Analytics and cookies start only after consent where the law asks for it.
- Deploys are for humans.
