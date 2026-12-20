# DRepTalk

Read [CONTRIBUTING.md](CONTRIBUTING.md) for repository checks and branch conventions.

## CoSponsor

For work on refundable governance deposits, start with the [CoSponsor agent handoff](cosponsor/AGENTS.md). It maps the validator, transaction builder, UI, indexer and standalone recovery tool to their tests.

Use the disposable local Cardano ledger for development. After `npm ci` and `npm run cosponsor:setup`, run `npm run test:cosponsor:local`. The wallet pilot is disabled by default and restricted to Preprod. Local testing requires no public signing, deployment or credentials.
