# Approved architecture

Keep schema-version 1 and the existing runtime. Editor state owns a JSON definition and separate canvas positions. React Flow projects these values. Shared engine validation remains canonical. Use session-only draft operations, expected revision and expected head checks, and durable publication receipts.

Canvas measurements are renderer state. The projection retains them across updates and uses
them to fit the viewport. Drafts, version hashes, and undo history use the existing definition
and position data. Duplicate and rename are atomic document operations, so every dependent
reference is valid within the same revision.
