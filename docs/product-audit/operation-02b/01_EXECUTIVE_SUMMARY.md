# Operation 02B · Independent acceptance

**Verdict: suitable for a desktop developer preview. Hold a self-hosted product launch.**
The packaged application serves the visual builder, shared drafts, publication, and run
inspection used in this audit. Browser interaction and persisted outcomes were checked on
port 18082 with new synthetic accounts. The original deployment on port 8080 was outside
the test scope. The packaged image was identified through its scoped Compose services and
verified editor behavior. A byte-for-byte comparison with a fresh repository build was
outside acceptance scope.

A complete two-model article workflow was created, published, and run without writing JSON.
The flow proved real data mapping into the recorded second model request, approval and
rejection, terminal output, replay and equivalent import/export hashes. The browser also
verified pinned historical versions, the bundled PR fixture, token and call limits, and
SDK/CLI compatibility. Simulated responses and provider activity were kept in the test stack.

The business agent configured and ran, but the default simulator issued zero tool calls and
produced a placeholder report. Multi-step calculator behavior and real Gemini/OpenAI inference
require separate acceptance. The agent result, budget use and build scope are described in the
[workflow report](03_WORKFLOW_EXECUTION_REPORT.md).

The most consequential product defects are an intermittently hidden canvas after draft reload,
revoked keys shown as active, misleading owner-only controls for members, and missing mobile
navigation. Prioritize a focused reliability operation covering those defects and deterministic
agent/tool demonstrations before broadening the product. [Bugs and usability](04_BUG_AND_USABILITY_REPORT.md)

## First-use experience

The main flow had seven major steps: register and create a workspace, create a workflow, define
the input and configure nodes, connect and map data, save and publish, start and approve the
run, and inspect its output. The headed script took 44.9 seconds including additional negative
and round-trip verification. This is an automation measurement with 300 ms action delay.
It is not a measure of a first-time user's speed or a usability study.

The simulated path needed no terminal commands after installation and no manual JSON. The main
discovery friction was separating dependency edges from data mappings, recognizing the simulated
provider's capabilities, and locating run evidence among raw payloads. The automation used
known labels and does not establish how quickly an unassisted user would discover them.

[Feature matrix](02_FEATURE_VERIFICATION_MATRIX.md) · [Readiness by deployment target](05_PRODUCT_READINESS.md) ·
[Screenshots and headed recordings](06_SCREENSHOT_INDEX.md)

Two independently signed-in browser sessions demonstrated that the second editor cannot overwrite a
newer saved draft and can reload the shared copy. A simulated connection reset after server-side
publication demonstrated safe retry with exactly one persisted version. A real SIGKILL of the
isolated worker during an admitted fixture execution produced an expired lease and a successful
second attempt. An approval recorded with the worker stopped continued after restart.

## Coverage

Of 55 feature scenarios, 53 were exercised. The matrix records 35 PASS, 17 PARTIAL, 1 FAIL,
1 BLOCKED, and 1 NOT SUPPORTED. The two headed demonstrations passed in about 1.1 minutes.
The supplemental H/B pair passed in 14.5 seconds, the successful replay follow-up pair
passed in 12.7 seconds, and the two-session and publication retry test passed in 6.7 seconds.
The fast article reload failure is retained as a product finding despite a passing retry.

No application source was modified. The acceptance reports, screenshots, and recordings
are local additions. The isolated worker was left running after recovery.
