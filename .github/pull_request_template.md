## Summary

<!-- Describe what changed and why. Keep it concise. -->

## Verification

- [ ] `npm test`
- [ ] `CHROMIUM_BIN=<path-to-chromium> npm run test:ui` (if UI or client code changed)

## Checklist

- [ ] No credentials, tokens, passcodes, private domains, `.env`, or `wrangler.local.toml` contents are included in code, diffs, logs, or screenshots.
- [ ] No private T3 thread, project, or user data is included.
- [ ] Changes stay scoped and do not include unrequested deployment or secret configuration.
