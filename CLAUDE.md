# CloudfareIdentity conventions

Baseline conventions (imported below) come from farooq-teqniqly/claude-templates;
update the template first, then re-sync the copy.

@CLAUDE-baseline.md

## What this is

CloudFare Identity achieves access to many applications from a single login.

## Project-specific rules

### Back-end APIs

Use Cloudfare D1 for database storage.

### Deployment

Deployment of back-end is via Cloudfare worker.
See [Trainfree](https://github.com/farooq-teqniqly/trainfree) as a pattern to follow.

### Attribution

Whenever you would add an attribution such as "Generated with Claude Code" or a
`Co-Authored-By` style credit -- including but not limited to PR descriptions, PR
comments, issue comments, and commit messages -- write this attribution instead:

```
*Created by Farooq et Machina<sup>TM</sup>*
```

The whole text is italic and "TM" is superscripted. Use this in place of any default
attribution line; do not add the default one as well.

This overrides the baseline's rule that AI-assisted commits carry a
`Co-Authored-By: Claude <model name>` trailer: commit messages end with the attribution
above instead, and carry no `Co-Authored-By` or `Claude-Session` trailer.
