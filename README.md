# ShipFluence schedule import

**Campaigns as code.** Keep your social campaigns in git as `schedule.json` files — posts for
Facebook, Instagram and LinkedIn, with their images next to them — and this action imports them
into [ShipFluence](https://www.shipfluence.eu), which publishes them at the planned times.

- Pull request → **dry run**: the schedule is validated (format, platform rules, images), nothing is stored.
- Merge to `main` → **import**: the campaigns that changed are created or updated.
- Imports are **idempotent**: the file is the truth for its campaign. Edit a post and push again;
  remove a post and its unsent deliveries are cancelled; posts already published are never touched.
- **Brand profile**: `shipfluence/brand.json` points at the brand's guideline files, logo and colours;
  when it or a file it names changes, the brand in ShipFluence is updated, so drafts and agents
  write in the brand's voice.

## Usage

`.github/workflows/shipfluence.yml`:

```yaml
name: ShipFluence

on:
  push:
    branches: [main]
    paths: ["shipfluence/**", "brand/guidelines/**"] # plus the folders brand.json names
  pull_request:
    paths: ["shipfluence/**", "brand/guidelines/**"]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  import:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # so changed-only can compare with the base commit
      - uses: TheVoco/shipfluence-action@v1
        with:
          changed-only: ${{ github.event_name != 'workflow_dispatch' }}
          token: ${{ secrets.SHIPFLUENCE_TOKEN }}
          dry-run: ${{ github.event_name == 'pull_request' }}
```

Then add the repository secret **`SHIPFLUENCE_TOKEN`** (GitHub → Settings → Secrets and variables →
Actions) with a token from ShipFluence → the brand → Repository. A token can import campaigns and
sync the brand profile, nothing else; use one per repository, limited to its brand.

### Inputs

| Input | Default | |
| --- | --- | --- |
| `token` | — | API token (`sf_…`). Required, except that a dry run without one (pull requests from forks) is skipped instead of failing. |
| `schedules` | `shipfluence/campaigns/*/schedule.json` | Files or glob patterns, one per line or comma-separated. Without it, `brand/campaigns/*/schedule.json` (the v1.0 layout) is found too. |
| `changed-only` | `false` | Only schedules whose folder changed in this push / pull request. Needs `fetch-depth: 0`. |
| `dry-run` | `false` | Validate only. |
| `brand` | — | Brand slug for every schedule and the profile (overrides the files' `"brand"`). |
| `brand-profile` | `shipfluence/brand.json` | The brand profile to sync first; skipped when the file doesn't exist, `none` turns it off. With `changed-only`, sent only when it or a file it names changed. |
| `api-url` | `https://www.shipfluence.eu` | |

### Outputs

`schedules` (JSON array of files processed), `imported`, `failed`, `campaign-id` (when exactly one
schedule was imported), `profile` (`updated`, `unchanged`, `valid` on a dry run, `skipped` or
`failed`). A run summary is added to the job.

## The brand profile

```json
{
  "brand": "acme-coffee",
  "guidelines": ["brand/guidelines/identity.md", "brand/guidelines/voice.md"],
  "logo": "brand/kit/logo/icon-1024.png",
  "palette": { "background": "#0B0B0F", "foreground": "#FFFFFF", "accent": "#FF5500", "accentText": "#0B0B0F" },
  "language": "en",
  "timeZone": "Europe/Berlin",
  "website": "https://acme.example"
}
```

Every field is optional. Paths are **from the repository root**. The guideline files (Markdown or
text: identity, voice, words to avoid, facts the brand can prove) are joined, at most 60,000
characters in all; the logo is PNG, JPEG, WebP or SVG, at most 2 MB. The fields it sets become
read-only in ShipFluence while the repository manages them. A missing path fails the run, so moving
a file without updating brand.json is caught on the pull request. Reference:
<https://www.shipfluence.eu/docs/github-action#the-brand-profile>.

## The schedule format

One file = one campaign for one brand:

```json
{
  "version": 1,
  "brand": "acme-coffee",
  "status": "draft",
  "campaign": { "key": "2027-01-launch", "name": "January launch", "timezone": "Europe/Berlin" },
  "posts": [
    {
      "key": "teaser",
      "title": "Teaser",
      "deliveries": [
        { "platform": "instagram", "at": "2027-01-04T12:30", "format": "image", "text": "Something warm is coming.", "media": ["posts/teaser/portrait.png"], "alt": ["A steaming cup on a frosty windowsill."] },
        { "platform": "linkedin", "at": "2027-01-05T09:00", "format": "image", "text": "…", "media": ["posts/teaser/landscape.png"] }
      ]
    }
  ]
}
```

- Full format: <https://www.shipfluence.eu/llms-full.txt> · JSON Schema: <https://www.shipfluence.eu/schedule.schema.json>
- `"status": "draft"` imports for review in the app; `"scheduled"` publishes at the given times.

## Writing schedules with a coding agent

ShipFluence's docs are written for coding agents too: point Claude Code, Cursor or Copilot at
<https://www.shipfluence.eu/llms.txt>, or copy the ready-made setup prompt from ShipFluence →
the brand → Repository. Full guide: <https://www.shipfluence.eu/docs/github-action>.

## Run it locally

```bash
INPUT_TOKEN=sf_… "INPUT_DRY-RUN=true" node src/main.mjs shipfluence/campaigns/2027-01-launch/schedule.json
```

(Node 22+. `env "INPUT_DRY-RUN=true" …` in shells that don't allow `-` in variable names.)

## Development

No dependencies, no build step: `src/main.mjs` runs as-is on GitHub's `node24` runtime.
`npm test` runs the unit tests. Releases: tag `v1.x.y` and move the `v1` tag (see
`.github/workflows/release.yml`).

## License

MIT
