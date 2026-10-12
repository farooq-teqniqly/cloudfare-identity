# CloudfareIdentity conventions

Baseline conventions (imported below) come from farooq-teqniqly/claude-templates;
update the template first, then re-sync the copy.

@CLAUDE-baseline.md

## What this is

CloudFare Identity achieves access to many applications from a single login.

## Project-specific rules

### Back-end API's

Use Cloudfare D1 for database storage.

### Deployment

Deployment of back-end is via Cloudfare worker.
See [Trainfree](https://github.com/farooq-teqniqly/trainfree) as a pattern to follow.
