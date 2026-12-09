# Junban glossary

**Profile**: The private home of one workspace and its local access configuration. Opening another profile means opening different tasks; connecting another device to the same owner does not.

**Owner**: The running process responsible for a profile. A hosted server, desktop shell or temporary automation session can be the owner, but never two at once.

**Operator**: The person administering a workspace. A scoped automation credential gives an assistant only its explicitly granted access, not the operator’s authority.

**Operation ID**: The identity of a particular requested change, reused when retrying the same input. It is not the identity of the task being changed or of one HTTP attempt.

**Receipt**: The recorded outcome of an operation. An exact retry can recover that outcome without repeating the change.

**Revision**: The ordered workspace position of a committed change. Two clients can see it at different times. Compare revisions within one **event epoch**, the identity of the current change history, not across a restore.

**Civil date**: A calendar day, such as a task due on Tuesday, with no instant or UTC offset. A reminder for a specific moment has different semantics.

**Task export**: Portable task data for inspection or import. A **backup** preserves a workspace for replacement by restore, not for merging into another workspace.

**Capability**: An operation a plugin requests permission to perform. A **grant** is the operator's approval of a particular permission and scope. Trusting the **publisher** identifies whose packages the operator accepts; it does not grant those permissions or enable a plugin.
