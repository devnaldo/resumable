# Operation 01 executive summary

Resumable is a self-hosted runtime for multi-step AI jobs that records progress in PostgreSQL and gives developers a way to inspect, pause and recover execution. Its best initial user is a backend or platform developer running bounded AI jobs that can spend money, wait for a reviewer, or outlive a worker process.

Start with a document review workflow. Submit structured input, run a model, hold the result for review, then hand an approved result back to the caller. The strongest differentiator is how execution history, budget reservations, human decisions and uncertainty stay attached to the run. When an external outcome is uncertain, the system preserves the evidence for operator review.

The packaged review deployment supported workflow authoring and publication, version-pinned runs, transform fan-in, approvals, recorded replay, SDK live monitoring, CLI validation/publication/status and isolated API credentials. Simulated budgets rejected an unaffordable call and reconciled successful calls. The fresh workspace could not invoke the configured Gemini adapter. Live provider requests and live reservations stayed at zero. [Functional validation](03_FUNCTIONAL_VALIDATION.md)

The biggest product weakness is the route from installation to a real first result. The first workflow requires JSON, provider setup lives outside the application, and the UI puts raw diagnostic data ahead of operator decisions. At phone width global navigation disappears, important pages overflow, and a revoked key appears active. [UX audit](04_UI_UX_AUDIT.md)

Use Overview, Workflows, Runs and Approvals for daily work. Group Providers, API keys and workspace settings as administration, with provider status visible at workflow and run entry points. Move Playground and the PR Risk tour to a separate public site. Keep PR risk as an optional template and keep the GitHub executor, fixtures and run inspection available in their respective product or engineering contexts. [Redesign](05_APPLICATION_REDESIGN_SPEC.md) · [Website plan](06_PUBLIC_WEBSITE_PLAN.md)

**GitHub publication.** Hold the current history pending owner disposition of the revoked synthetic credential artifact and verification of confidential reporting. Release as a scoped source RC after that review and remote CI evidence. **Product launch.** Hold until first-run onboarding and operational claims are verified through a real credential path and clean install. **Demo website.** A static guide can be prepared independently. An interactive public sandbox needs separate isolation and abuse tests. [Readiness](08_LAUNCH_READINESS.md)

## Next five actions

1. Clear GitHub publication hygiene and validate confidential vulnerability intake and remote CI.
2. Make the first template-to-run path reliable from fresh installation and verify one bounded real provider workflow.
3. Fix responsive navigation, run information hierarchy and revoked-key presentation.
4. Design a secure provider setup path with workspace scope and actionable diagnostics.
5. Ship a separate docs and demo experience, keeping public simulation isolated from private executions.

The detailed [product explanation](01_PRODUCT_UNDERSTANDING.md), [positioning](02_PRODUCT_PITCH.md), and [prioritized backlog](07_PRODUCT_IMPROVEMENT_BACKLOG.md) expand the evidence and proposed scope.
