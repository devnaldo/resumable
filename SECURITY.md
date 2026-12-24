# Security policy

Resumable V1 targets local development and single-host self-hosting. Review the deployment assumptions,
credential boundaries, and residual risks before exposing a host to a network.
[Threat model](docs/engineering/THREAT_MODEL.md) · [Deployment reference](docs/engineering/DEPLOYMENT_REFERENCE.md)

## Reporting a vulnerability

Submit a confidential report through GitHub's private vulnerability reporting form. Keep
vulnerability details, access tokens, and private workflow data out of public issues and pull
requests. [Report a vulnerability](https://github.com/devnaldo/resumable/security/advisories/new)

Include the affected commit or version, a description of the impact, the minimum conditions needed
to reproduce the problem, and any relevant sanitized evidence. Identify whether the deployment
uses the stock loopback package, a custom proxy, or a separate network setup. Use disposable data
when checking a report.

## Scope

Report findings against the latest release candidate or `main` and identify any older version
affected. The owner will establish supported release lines and disclosure timelines before a public
release. The security audit records verified behavior and justified deferrals.
[Final security audit](docs/engineering/FINAL_SECURITY_AUDIT.md)
