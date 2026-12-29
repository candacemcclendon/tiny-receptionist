# Tiny Receptionist test site

A private site for testing the Claude brain. It sends no real texts, emails or calls.

| File | What it is |
| --- | --- |
| packs.js | Trade settings: plumbing, HVAC, and a salon as an example |
| safety.js | The fixed safety messages. A qualified person must approve them before real customers |
| engine.js | The shared rules: statuses, holds, fees, approvals, backup, follow-up, activity log |
| brain.js | The job description Claude reads, and the tools it can ask for |
| conversations.js | The 60 test conversations |
| worker.js, page.html | The site |
| wrangler.jsonc, package.json | Cloudflare settings |
| engine.test.mjs | 29 checks of the rules. Run with: node --test |

Secrets to add in Cloudflare: ANTHROPIC_API_KEY and INVITE_CODES (separate codes with commas, 8 or more characters each).
Each code gets its own separate business. Never put a key in these files.
DAILY_LIMIT in wrangler.jsonc caps messages and tests per code each day.
