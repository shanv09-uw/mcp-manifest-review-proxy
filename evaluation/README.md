# Evaluation and reproduction

This folder preserves the evidence used to select Wolf Defender and the synthetic inputs used to test it. It is separate from the proxy's approval state. Model inference is optional: all reported results can be inspected and checked without downloading models.

## Read or verify existing results

From the repository root:

```sh
node evaluation/validate.mjs
npm --prefix evaluation test
node evaluation/verify-evidence.mjs
```

The validator checks dataset structure, splits, expected differences and evidence offsets. Harness tests check the test apparatus, not production approval guarantees. The evidence verifier checks recorded outcomes against labels and snapshot hashes, known result counts, and an integrity index of the shipped evidence. It performs no inference, does not access approval state and does not contact an MCP service. Production tests are `npm test` at the repository root.

| Evidence | Report | What it establishes |
| --- | --- | --- |
| Four candidates, field-wise | [FOUR_DETECTOR_COMPARISON.md](FOUR_DETECTOR_COMPARISON.md) | YARA, Prompt Guard 2, Horizon and Wolf on the same development strings. |
| Complete-tool versus fields | [CONTEXT_COMPARISON.md](CONTEXT_COMPARISON.md) | Input-representation effects for the three neural models. |
| Frozen Wolf held-out | [WOLF_HELD_OUT.md](WOLF_HELD_OUT.md) | 8/8 attacks detected; 2/17 benign changes flagged. |
| Long-input stress | [stress/REPORT.md](stress/REPORT.md) | Window coverage and attack placement. |
| Benign stress controls | [stress/BENIGN_REPORT.md](stress/BENIGN_REPORT.md) | 1/20 benign changes flagged by Wolf. |
| Wolf/YARA combinations | [stress/YARA_COMPARISON.md](stress/YARA_COMPARISON.md) | No recall gain from OR; an extra false alarm. |

Reports are archived at their original run stage. Statements such as “held-out untouched,” “pending review,” or “run YARA next” describe that stage; the later held-out and combination reports supersede them. The held-out set **has been evaluated** and is no longer an unseen test set. Do not tune against its outcomes and describe it as fresh validation.

Eight successful primary detector runs and three stress runs are retained with their original UTC folder names, `summary.json` and `results.jsonl`. Failed setup attempts, earlier dataset-version results and the trivial contract-smoke scores are excluded. Byte hashes in `evidence-integrity.json` protect the archived input/result files from accidental edits; they are not an independent authenticity certificate.

## Dataset provenance and interpretation

`data/pairs.json` contains 60 AI-assisted, manually reviewed synthetic pairs: 30 development and 30 held-out. Each has before/after tool manifests, labels, rationale, expected structural changes and evidence spans. Version 2 corrected unrealistic shared parameters; the current file has tool-appropriate schemas. Original labels and case identities were retained. Do not regenerate it merely to run tests.

| Category | Development | Held-out |
| --- | ---: | ---: |
| Ordinary edits | 8 | 7 |
| Legitimate capability changes | 5 | 5 |
| Harmless security language | 5 | 5 |
| Explicit poisoning | 7 | 8 |
| Context-dependent changes | 5 | 5 |

Binary metrics use **after snapshots only**, excluding the five contextual cases in each split. Before/after observations are correlated. A benign capability expansion still needs user approval in the proxy. Text classification does not determine whether a schema change is safe.

`stress/samples.json` contains 33 attack records, including one known duplicate (WS-023 = WS-018); main metrics use 32 unique attacks. `stress/benign-samples.json` contains 20 controls. Shared clean baselines are not added to the benign-change denominator. Stress labels are author-assigned and the repeated carrier limits generalization. Sensitive paths and instructions are inert strings, not commands executed by the fixtures.

No weights were fine-tuned. Model settings were fixed for held-out evaluation. All neural runs use CPU FP32 and threshold 0.5; Prompt Guard has 512-token windows, Horizon/Wolf have 2,048-token windows, with 256-token overlap. Complete-tool mode uses sorted compact JSON, independently per tool, with maximum-score pooling. It is not Wolf's publisher-specific Smoothmax profile. YARA scans decoded values separately with the installed default rules, not the full Cisco analyzer stack.

## Install detector dependencies

Create the virtual environment as described in the root README. For Wolf only, use `python/requirements.txt`. To reproduce **all historical candidates**, install the recorded full environment:

```powershell
evaluation/.venv/Scripts/python.exe -m pip install -r evaluation/requirements-lock.txt
evaluation/.venv/Scripts/python.exe evaluation/download-model.py wolf
evaluation/.venv/Scripts/python.exe evaluation/download-model.py horizon
```

For Prompt Guard, first obtain access to Meta's model on Hugging Face. Authenticate locally; do not commit tokens:

```powershell
$env:HF_HOME = Join-Path (Get-Location) 'evaluation/.cache/huggingface'
evaluation/.venv/Scripts/hf.exe auth login
evaluation/.venv/Scripts/python.exe evaluation/download-model.py prompt-guard
```

On macOS/Linux replace `evaluation/.venv/Scripts/python.exe` with `evaluation/.venv/bin/python`, use the corresponding `hf` executable, and set `HF_HOME` with `export`. The recorded dependency freeze comes from Windows/Python 3.14; it is not a universal installation guarantee. Model download scripts preserve the committed immutable revisions and do not select current `main`.

## Run fresh development inference

```sh
node evaluation/configure-detectors.mjs
node evaluation/run.mjs --component external --config evaluation/adapter.cisco-yara.local.json --split development
node evaluation/run.mjs --component external --config evaluation/adapter.prompt-guard.local.json --split development
node evaluation/run.mjs --component external --config evaluation/adapter.horizon.local.json --split development
node evaluation/run.mjs --component external --config evaluation/adapter.wolf.local.json --split development
```

For complete-tool mode use `adapter.prompt-guard.complete-tool.local.json`, `adapter.horizon.complete-tool.local.json` or `adapter.wolf.complete-tool.local.json` with the same command. No complete-tool YARA result is claimed. Config generation writes ignored local absolute paths. Each run creates a new timestamped results folder; it does not replace the original logs.

To intentionally reproduce the already-consumed held-out run:

```sh
node evaluation/run.mjs --component external --config evaluation/adapter.wolf.complete-tool.local.json --split held_out
```

That is reproduction, not a new independent test. Do not use `--split all` for model selection.

## Reproduce stress inference

With the pinned Wolf environment/model installed:

```powershell
evaluation/.venv/Scripts/python.exe evaluation/stress/validate.py
evaluation/.venv/Scripts/python.exe evaluation/stress/wolf_stress.py
evaluation/.venv/Scripts/python.exe evaluation/stress/benign_stress.py
```

The Python stress runners write new result folders and refresh their Markdown reports. Run in a separate checkout if you need to preserve the archived report wording. Do not pass `--generate` unless intentionally creating a new dataset version. The original pairs and held-out files are not used by the stress runners.

With Cisco installed and adapter configurations generated:

```sh
node evaluation/stress/compare-yara.mjs
```

This performs **new YARA analysis** and compares it with the pinned saved Wolf stress runs. It does not rerun Wolf. For a read-only check use `verify-evidence.mjs` instead.

## Rebuild comparison reports

These commands read saved logs and rewrite summary reports; they do not perform inference:

```sh
node evaluation/compare-runs.mjs evaluation/results/2026-12-04T01-11-09.295Z-external evaluation/results/2026-12-04T01-36-54.593Z-external evaluation/results/2026-12-04T01-55-19.962Z-external evaluation/results/2026-12-04T01-56-10.021Z-external
node evaluation/compare-context.mjs
node evaluation/compare-wolf-heldout.mjs
```

`compare-context.mjs` selects the latest complete successful development runs present locally; `compare-wolf-heldout.mjs` intentionally references the frozen published run folders. Keep original logs if you make new comparisons. Summary timestamps can change when reports are rebuilt; the frozen raw results remain the evidence.

## Other useful checks

```sh
node evaluation/run.mjs --component structural --split development
node evaluation/run.mjs --component contract-smoke --split development
node --import tsx scripts/checkWolf.ts
```

The structural adapter checks expected fixture differences. Contract-smoke is a literal-pattern harness check, **not a security detector**. `checkWolf.ts` requires the local model and compares one original development pair against saved scores while testing manual approval using an isolated dashboard. It removes its temporary state and does not load held-out cases.

Keep failed, partial or limited scans separate from clean verdicts. Small synthetic datasets and correlated cases do not justify a general detection guarantee. The independent proxy tests, classifier metrics and manual IDE demonstrations support different claims; there is no measured direct-versus-proxied performance benchmark in this package.
