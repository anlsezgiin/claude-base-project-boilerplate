---
paths:
  - "apps/mobile/**"
---

# Mobile rules (Expo)

- Latest stable Expo SDK, TypeScript strict, Expo Router. Add packages with `npx expo install`, so versions match the SDK.
- Structure: `app/` holds routes only. Screens and logic live in `features/<name>/`. Shared parts live in `components/`, `lib/` and `theme/`.
- Colors, spacing and type come from `theme/`, which follows `design/DESIGN.md`. No raw hex values in components.
- Every screen handles loading, empty, error and offline.
- API calls go through one client in `lib/api/`. Branch on `error.code`, never on `error.message`. Types follow the API's Swagger.
- Session tokens live in `expo-secure-store`, never in AsyncStorage. Nothing secret goes into the app: `EXPO_PUBLIC_*` values are readable by everyone.
- Ask for a permission when the user needs the feature, not at start.
- Accessibility: labels on icon buttons, touch targets of 44 pt or more, text that grows with the system size, reduced motion.
- User-facing text goes through the translation files, never inline.
- Do not commit `ios/` and `android/` unless the task says so.
- Error tracking: `@sentry/react-native`, set up with the app and off without a DSN. No personal data, no screenshots, no session replay.
- Cloud builds, store uploads and over-the-air updates are for humans.
