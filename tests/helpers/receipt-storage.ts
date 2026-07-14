import type {
  OperationReceiptAuthorityRow,
  OperationReceiptRow,
} from "../../src/storage/interface.js";

/** Minimal durable-receipt storage used by application-boundary unit tests. */
export function createReceiptStorage() {
  const receipts = new Map<string, OperationReceiptRow>();
  let authority: OperationReceiptAuthorityRow = {
    scope: "task-mutations",
    prunedThroughIssuedAt: 0,
    updatedAt: new Date(0).toISOString(),
  };
  const key = (operation: string, identity: string) => `${operation}\0${identity}`;
  return {
    runInTransaction: <T>(execute: () => T): T => execute(),
    listOperationReceipts: (): OperationReceiptRow[] =>
      [...receipts.values()].sort(
        (left, right) =>
          left.issuedAt - right.issuedAt ||
          left.operation.localeCompare(right.operation) ||
          left.identity.localeCompare(right.identity),
      ),
    getOperationReceipt: (operation: string, identity: string) =>
      receipts.get(key(operation, identity)),
    insertOperationReceipt: (receipt: OperationReceiptRow) => {
      receipts.set(key(receipt.operation, receipt.identity), { ...receipt });
      return { changes: 1 };
    },
    updateOperationReceipt: (
      operation: string,
      identity: string,
      changes: Partial<OperationReceiptRow>,
    ) => {
      const existing = receipts.get(key(operation, identity));
      if (!existing) return { changes: 0 };
      receipts.set(key(operation, identity), { ...existing, ...changes });
      return { changes: 1 };
    },
    deleteOperationReceipt: (operation: string, identity: string) => ({
      changes: receipts.delete(key(operation, identity)) ? 1 : 0,
    }),
    deleteOperationReceipts: (identities: Array<{ operation: string; identity: string }>) => {
      let changes = 0;
      for (const identity of identities) {
        if (receipts.delete(key(identity.operation, identity.identity))) changes += 1;
      }
      return { changes };
    },
    getOperationReceiptAuthority: () => ({ ...authority }),
    setOperationReceiptAuthority: (next: OperationReceiptAuthorityRow) => {
      authority = { ...next };
    },
  };
}
