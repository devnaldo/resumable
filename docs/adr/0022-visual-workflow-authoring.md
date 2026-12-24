# ADR 0022 — Visual workflow authoring

Status: accepted for Operation 02.

The executable definition is the canonical authoring state. Deriving React Flow elements avoids
synchronizing independent graph and JSON representations. Layout positions are separately stored
and do not affect definition hashes.

A shared draft gives members reload recovery and workspace handoff. Private branches and live
co-editing would require separate ownership and merge semantics. Session-only routes keep draft
contents outside legacy API key grants. Revision comparisons protect against concurrent writes.

Publication acquires the existing workflow lock before allocating a version. It checks the
observed head and draft revision, then saves the immutable definition, layout snapshot, and
updated draft baseline together. The workflow and draft revision identify a completed
publication even if its response was lost. Existing CLI/API publication and workers retain
their prior contracts.
