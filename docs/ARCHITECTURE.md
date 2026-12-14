# Architecture and operating limits

The IDE starts a stdio proxy per configured server. The proxy forwards to either a child process or a Streamable HTTP endpoint. A loopback approval service owns the SQLite baseline store and serves the browser UI. Wolf is an optional Python worker launched by that service.

## Approval path

1. Collect the full paginated tool list and validate its basic shape.
2. Normalize tool/key order, retaining strings and schema-array ordering.
3. Compare the SHA-256 fingerprint under the server configuration identity.
4. Reuse an exact approved baseline, or create a review and withhold discovery while awaiting a bounded user decision.
5. Before a call, check the approved tool name and current service authorization. HTTP calls also recollect the manifest first.

Quarantine retains the earlier approved baseline. Notifications invalidate current access. Superseded and expired decisions cannot approve new content. The approval and advisory paths are independent.

## Implementation map

| File | Responsibility |
| --- | --- |
| `src/relay.ts` | Discovery collection, JSON-RPC correlation and call enforcement. |
| `src/httpTransport.ts` | HTTP/SSE handling, session metadata and transport failures. |
| `src/approvalTypes.ts`, `src/fingerprint.ts` | Configuration identity, manifest validation, hashing and structural comparison. |
| `src/approvalStore.ts`, `src/approvalClient.ts` | SQLite decisions, sessions and proxy-to-service requests. |
| `src/dashboard.ts` | Loopback APIs, browser authority and service lifecycle. |
| `src/antigravity.ts` | Configuration preview; never writes IDE configuration files. |
| `src/wolfAdvisor.ts`, `python/wolf_advisory.py` | Bounded local scan jobs and result validation. |
| `web/` | Review UI, differences and readable advisory evidence. |

## Bounds and trade-offs

| Component | Bound / behavior |
| --- | --- |
| Manifest collection | 100 pages, 5,000 tools, 2 MiB; ordinary RPC timeout 15 seconds; collection deadline checked between pages. |
| Pending review | Approximately two minutes; an IDE may time out sooner and need reconnection. |
| Wolf queue | One active worker, eight queued distinct manifests. |
| Wolf input | 100 tools, 128 KiB, 32,768 tokens, 64 windows; exceeding a limit is not a clean result. |
| Inference | CPU, 2,048-token windows, 256-token overlap, max score, threshold 0.5. |
| Worker/cache | Fresh process for uncached scans; 60-second timeout; up to 128 completed results per dashboard session. |
| Cache identity | Manifest plus local worker/runtime/model-file metadata; not cryptographic authentication of weights. |

The service uses separate browser/proxy credentials, Host/Origin checks and inert text rendering. Activity records names and outcomes, not tool arguments or response bodies. Manifest history can itself contain sensitive text and has no automatic snapshot deletion policy.

The system does not provide full argument-schema validation, sandboxing, hidden-behavior verification, complete protocol conformance or universal IDE compatibility. Classifier analysis is independent per tool and window, not joint reasoning across sibling tools. Display-only wording hints must not be read as Wolf's rationale. These are deliberate scope boundaries or known limits, not properties established by a high model score.
