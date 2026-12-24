# Product readiness

| Target                           | Verdict                      | Practical release gate                                                                                                                                                                                                                                                         |
| -------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local developer preview          | Ready with known limitations | Desktop users can author and execute a useful simulated workflow. Document canvas reload workaround only after confirming it and explain what the simulated provider returns.                                                                                                  |
| Public GitHub source release     | Conditional                  | Resolve the prior audit's publication-history review and private vulnerability intake, verify CI on the intended public revision, and document the scope and known defects.                                                                                                    |
| Self-hosted product launch       | Hold                         | Make canvas restore and mobile navigation reliable, fix API key and permission presentation, verify provider setup and failure messages, and prove intended live provider capabilities in a separately authorized test. Rehearse installation and migration from a clean host. |
| Public interactive demonstration | Conditional                  | Recorded or static demonstrations can use the fixture scenarios now. An interactive backend needs per-user isolation and bounded usage before exposure.                                                                                                                        |
| Future hosted deployment         | Hold                         | Establish hosted credential handling, operating controls, capacity and isolation evidence. Single-host fixture runs do not exercise these conditions.                                                                                                                          |

Prioritize predictable editor recovery and clear key state, then improve fixture guidance and
provider setup. The smallest useful public release is a documented desktop source preview with
simulated workflows and clearly stated limits. Treat a self-hosted launch and a public
interactive service as separate release decisions.
