# AfriPay Localization

## Supported Languages

| Code | Language | Native Name | Status |
|------|----------|-------------|--------|
| en   | English | English | ✅ Complete |
| sw   | Swahili | Kiswahili | ✅ Complete |
| fr   | French | Français | ✅ Complete |
| ha   | Hausa | Hausa | ✅ Complete |
| yo   | Yoruba | Yorùbá | ✅ Complete |
| pt   | Portuguese | Português | ✅ Complete (native-speaker review pending for `__TODO__` strings) |
| am   | Amharic | አማርኛ | ✅ Complete (native-speaker review pending for `__TODO__` strings) |

## Adding a New Language

1. **Create the locale directory and translation file:**
   ```bash
   cd frontend
   npm run i18n:stub pt "Português"
   ```

2. **Translate all keys** in `<locale>/translation.json`
   - Replace all English text with translated text
   - Preserve all interpolation variables like `{{count}}`, `{{seconds}}`, etc.
   - Keep the same JSON structure
   - DO NOT translate keys (left side of `:`) — only values (right side)

3. **Import the locale** in `src/i18n.js`

4. **Check translation parity:**
   ```bash
   npm run i18n:check
   ```

## Portuguese & Amharic Locales

**Status:** Complete — 100% key coverage for both locales.

Both `pt/translation.json` and `am/translation.json` now contain translations for every key in
`en/translation.json`. Interpolation variables (e.g. `{{amount}}`) are validated to match the
English source by `scripts/check-i18n-keys.js`.

### Native-speaker reviewers

| Locale | Reviewer | Scope |
|--------|----------|-------|
| pt | Portuguese reviewer (Lusophone markets: Mozambique, Angola, Guinea-Bissau, Cabo Verde) | Full `pt/translation.json` review |
| am | Amharic reviewer (Ethiopia) | Full `am/translation.json` review |

> Reviewer names should be filled in here when the review sign-off is recorded.

### `__TODO__` sidecar convention

Strings that are still awaiting native-speaker review are copied from English and listed in a
sidecar file next to the locale, e.g. `pt/translation.todo.json` / `am/translation.todo.json`.
Each entry maps a key path to `"__TODO__"`:

```json
{
  "settings.privacy.title": "__TODO__"
}
```

- The sidecar is **not** loaded at runtime; it only marks keys pending review.
- Once a reviewer approves a string, translate it in `translation.json` and remove it from the sidecar.
- New `en` keys must be added to every locale (or listed in the sidecar) in the same change.

### Amharic font

Amharic uses the Ge'ez (Ethiopic) script. **Noto Sans Ethiopic** (SIL Open Font License) is
self-hosted under `src/assets/fonts/` — no third-party font CDN is used, for privacy and offline
PWA support. It is subset to the Ethiopic Unicode ranges, declared with `font-display: swap` and
`unicode-range`, and only downloaded when the active language is `am`. The service worker
precaches it for offline use when `am` is selected.

### Next Steps:
- Record native-speaker review sign-off for `pt` and `am`
- Test responsive layouts at 360px for Portuguese text expansion
- Test Amharic rendering on Android Chrome (no tofu boxes)

## CI Integration

The CI pipeline runs `npm run i18n:check` (`scripts/check-i18n-keys.js`), which:

- Reports per-locale key coverage (percentage of `en` keys present) and lists missing keys
- Fails if any locale drops below the coverage threshold (**95%**)
- Validates that interpolation variables (`{{...}}`) match across locales
- Flags unused keys in `en` that are not referenced in `src/`
