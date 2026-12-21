# Audit proofs

Run everything from the repository root after `npm ci` and `npm run cosponsor:setup`, on Node 26 with `NODE_OPTIONS=--no-experimental-webstorage`. Call tools from `node_modules/.bin`, not through `npx`. No proof needs a public network.

Test files are stored with a `.txt` suffix, so that the type check, lint and test suites skip them. Copy one to the folder named below without the suffix, run it, then delete it.

| File | Cards | Copy to | Run |
| --- | --- | --- | --- |
| `run-ledger.sh`, `ledger.diff` | CS-002, CS-003, CS-005 | stays here | `bash cosponsor/audit/proofs/run-ledger.sh results.json` |
| `contract-guards.mjs` | CS-001, CS-002 | stays here | `node cosponsor/audit/proofs/contract-guards.mjs` |
| `code-guards.mjs` | CS-006, and the checks of batch 2 | stays here | `node cosponsor/audit/proofs/code-guards.mjs [file:line ...]` |
| `e-opening.test.ts.txt` | CS-007, CS-008 | `src/lib/cosponsor/audit-e/` | `vitest run src/lib/cosponsor/audit-e/e-opening.test.ts` |
| `audit-h-sync.workers.test.ts.txt` | CS-011 | `src/lib/cosponsor/` | `vitest run src/lib/cosponsor/audit-h-sync.workers.test.ts` |
| `audit-h-storage.workers.test.ts.txt` | CS-012 | `src/lib/cosponsor/` | `vitest run src/lib/cosponsor/audit-h-storage.workers.test.ts` |
| `audit-h.workers.test.ts.txt` | CS-013 | `src/pages/api/cosponsor/__tests__/` | `vitest run src/pages/api/cosponsor/__tests__/audit-h.workers.test.ts` |
| `cs-014-layout.sh` | CS-014 | stays here | `bash cosponsor/audit/proofs/cs-014-layout.sh` |
| `auditF-l11.dom.test.tsx.txt` | CS-020 | `src/components/cosponsor/` | `vitest run src/components/cosponsor/auditF-l11.dom.test.tsx` |
| `auditF.dom.test.tsx.txt` | CS-021, CS-023 | `src/components/cosponsor/` | `vitest run src/components/cosponsor/auditF.dom.test.tsx` |
| `display-mutants.mjs` | CS-024 | stays here | `TESTS=<test file> node cosponsor/audit/proofs/display-mutants.mjs`. Its new preview rows exist only after batch 2 |
| `audit-f-browser.mjs` | CS-020 to CS-022 | the root of a scratch copy, after `npm run build` | `node audit-f-browser.mjs`. Written for a scratch copy: it writes screenshots to `../shots` and its record to `../proofs` |

The proofs show the problem at the commit named in each card. They pass there because they assert the faulty behaviour. Each card's patch carries the tests that fail before the fix and pass after it.
