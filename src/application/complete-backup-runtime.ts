import {
  CompleteBackupRestoreInProgressError,
  RestoreRestartRequiredError,
} from "../core/errors.js";

export type CompleteBackupRuntimeState = "accepting" | "preparing" | "restart-required";

/**
 * Process-lifetime cutover authority for one service graph.
 *
 * Request admission closes synchronously before asynchronous runtime drains begin.
 * Ordinary storage writes remain available to already-accepted cleanup until
 * sealWrites() establishes the final synchronous restore transaction boundary.
 */
export class CompleteBackupRuntimeBarrier {
  private state: CompleteBackupRuntimeState = "accepting";
  private writesSealed = false;

  get currentState(): CompleteBackupRuntimeState {
    return this.state;
  }

  get restartRequired(): boolean {
    return this.state === "restart-required";
  }

  assertRequestAvailable(): void {
    if (this.state === "restart-required") throw new RestoreRestartRequiredError();
    if (this.state === "preparing") throw new CompleteBackupRestoreInProgressError();
  }

  assertStorageAccessAvailable(): void {
    if (this.state === "restart-required") throw new RestoreRestartRequiredError();
  }

  assertStorageWriteAvailable(): void {
    this.assertStorageAccessAvailable();
    if (this.writesSealed) throw new CompleteBackupRestoreInProgressError();
  }

  beginRestore(): void {
    this.assertRequestAvailable();
    this.state = "preparing";
    this.writesSealed = false;
  }

  sealWrites(): void {
    if (this.state !== "preparing") {
      throw new Error("Complete backup restore preparation is not active");
    }
    this.writesSealed = true;
  }

  commitRestore(): void {
    if (this.state !== "preparing" || !this.writesSealed) {
      throw new Error("Complete backup restore cannot commit before writes are sealed");
    }
    this.state = "restart-required";
  }

  cancelRestore(): void {
    if (this.state !== "preparing") return;
    this.state = "accepting";
    this.writesSealed = false;
  }

  /** Leave a partially quiesced runtime fail-closed when recovery itself fails. */
  failClosed(): void {
    this.state = "restart-required";
    this.writesSealed = true;
  }
}
