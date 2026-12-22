# Heimdall principles

Heimdall helps one person see what needs attention across a private fleet, investigate what happened and understand the work their coding agents did.

1. **Keep it useful on one System.** A person can start with Vitals alone. Any provisioner can add records. Capturing agent Sessions is a separate choice. Keep the cost of running Heimdall small enough to monitor a laptop alongside its everyday work.

2. **Observe the fleet without managing it.** Show the operator what changed and where to look. Leave decisions about what to install, restart or repair to the operator and their provisioner. The operator can change what the Hub itself holds, such as a silence or a pairing. Those changes affect Hub state only and never operate a System.

3. **Say what the evidence supports.** Show how old a reading is and what’s missing. A quiet Collector may be asleep. A Session that overlaps a load spike may be unrelated. When some requests lack prices, the priced subtotal is a lower bound on estimated list-price cost.

4. **Protect the operator’s attention.** Interrupt only for problems that need action now. A recovered failure belongs in history even when there’s nothing left to fix.

5. **Keep past work open to new questions.** Preserve the evidence needed to revisit a Session after its Harness has pruned the original. A better parser should improve what we can learn about earlier work.

6. **Keep investigation fast.** A dashboard page, an insight query or a Hub command that takes a second or more to read at fleet scale is a defect. Measure new reads against a representative archive.

See the [architecture boundaries](architecture.md) and [glossary](glossary.md).
