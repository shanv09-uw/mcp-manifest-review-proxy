# Submission package verification

Checks were performed on December 13, 2026 (America/Los_Angeles), using Windows, Node 24.12.0 and npm. This is a curated copy of the project, initialized as a local Git repository. No remote repository was created and nothing was pushed.

| Check | Observed result |
| --- | --- |
| Fresh `npm ci` inside this folder | Passed: six packages installed; npm reported zero vulnerabilities. |
| `npm run build` | Passed using this folder's installed dependencies. |
| `npm test` | 23 passed, zero failed or skipped. Covers the retained active implementation tests. |
| `node evaluation/validate.mjs` | Passed: 60 pairs, 30/30 split, schema/evidence checks. |
| `npm --prefix evaluation test` | 11 passed, zero failed, one Python-dependent test skipped because this folder has no `.venv`. |
| `node evaluation/verify-evidence.mjs` | Passed: eight recorded detector runs, stress snapshot hashes, combination metrics and 25 archived evidence-file hashes. No inference. |
| Packaged `scripts/checkWolf.ts` | Passed using the previously installed external Python runtime/model through environment overrides. Before/after scores matched the frozen development record; approval remained manual. |
| Personal-path and credential-pattern inspection | No known personal workspace paths, Hugging Face/GitHub token patterns or private-key headers found in the publishable files. This is a scoped check, not a security audit. |

The optional model smoke check used development case MP-038, not held-out examples. It created and removed an isolated dashboard/database. No demo or dashboard service from these checks was left running.

## What has not been claimed

- A fresh Python dependency install and fresh model download have not been verified in this folder. The optional smoke check reused the existing local environment and model; download revisions are pinned for readers.
- The full historical prototype test suite is not included. Registry/dialog tests belong to removed code, not the active approval workflow.
- These tests do not establish universal IDE/OS compatibility, measured production proxy overhead, process sandboxing or complete MCP conformance.
- A GitHub URL, commit/release tag and source license have not been selected automatically.

## Packaging changes

Only active source, required fixtures, focused tests, reproducible evaluation scripts, current datasets and successful evidence runs were selected. Shared TypeScript types were reduced to those used by the active code. The optional readiness CLI, helper and its test were removed from the submission at the author’s request; the build and remaining 23 application tests passed afterward. Model lock paths are now relative; the adapter resolves them relative to `evaluation/`. Downloads use the saved immutable revision instead of selecting latest. The Python adapter test handles both Windows and POSIX virtual-environment paths. These packaging edits do not change model thresholds or approval policy.

Archived dataset and raw result files remain byte-for-byte unchanged. The new evaluation index explains historical report wording. Proposal drafts, report builders, personal IDE files, databases, weights, dependencies, failed runs and superseded datasets are not part of the submission.

## Publishing this folder

Create an empty GitHub repository, then run the following **inside this folder**, after reviewing the staged file list and choosing a source license if desired:

```sh
git status
git diff --cached --stat
git commit -m "Initial MCP Review submission"
git remote add origin YOUR_GITHUB_REPOSITORY_URL
git push -u origin main
```

Only the curated files are staged. Dependencies and generated build output used during local verification are ignored and are not pushed. Record the resulting commit or release tag in the final report. No Git identity or remote URL is guessed by the preparation process.
