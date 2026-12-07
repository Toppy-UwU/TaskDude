# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 1.0.x | ✅ |

## Reporting a vulnerability

Please **do not open a public issue** for security problems.
Report privately to the maintainer (use the repository's private vulnerability reporting, e.g. GitHub
"Report a vulnerability", if enabled), and include steps to reproduce, the affected version, and impact.
You can expect an acknowledgement within 7 days.

## Deployment guidance

TaskDude is designed for **one person on a trusted network**. Before exposing it to the internet:

1. **Put an identity-aware proxy in front of it** (for example Cloudflare Access, Authelia, authentik) so
   unauthenticated traffic never reaches the app. Enable MFA there.
2. **Known issue (1.0.0):** behind a reverse proxy or Cloudflare Tunnel, every request appears to come from the
   proxy's IP. The 5-attempt login lockout then applies to *everyone at once*: it slows attackers less and lets one
   attacker lock you out. Rely on the proxy's own rate limiting until trusted client-IP handling lands.
3. Set a long random `TASKDUDE_PASSWORD` and `TASKDUDE_COOKIE_SECURE=1` when served over HTTPS.
4. Keep the host, Docker and the image up to date; back up the `/data` volume.
5. Do **not** store secrets in TaskDude. The "Credential reference" field is for a pointer to your vault, and
   the database is not encrypted at rest.

## Scope notes

The project has been tested with automated API and browser tests, including XSS, CSRF and upload-abuse cases,
but has **not had an independent penetration test**.
