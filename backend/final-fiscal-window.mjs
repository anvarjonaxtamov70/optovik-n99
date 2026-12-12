// The signed maintenance evidence binds private source receipts to the exact import.
// Authenticity and continuous enforcement of the external writer freeze are operator duties.
import {createHash} from 'node:crypto';
import {hex, fiscalProject} from './production-fiscal-cloud-policy.mjs';

export const windowProofNames = Object.freeze([
 'writerInventory', 'maintenancePlan', 'freezeReadback', 'drainReadback', 'recoveryVerification', 'authRestoreScope'
]);
export const cleanupProofNames = Object.freeze([
 'maintenanceReadback', 'executionDisabled', 'writerWifDisabled', 'impersonationRemoved',
 'effectiveAccessWithdrawn', 'issuanceInventory', 'archiveVerification'
]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const time = value => Number.isSafeInteger(value) && value > 0;
const requireFact = (value, name) => { if (!value) throw Error('final-fiscal-' + name); };

function proofHashes(proofs, names) {
 requireFact(proofs && Object.keys(proofs).length === names.length &&
  names.every(name => hex(proofs[name], 64)), 'proofs');
}

// Used at packaging, offline verification and by the protected execution job.
export function verifyFinalWindow(window, {intent, products, plannedChanges}) {
 requireFact(intent?.version === 2 && intent.governance === 'single-owner-v2' && intent.riskAccepted === true &&
  intent.project === fiscalProject && intent.operation === 'apply' && products === 5 &&
  Number.isInteger(plannedChanges) && plannedChanges >= 1 && plannedChanges <= products, 'scope');
 verifyDrainedWindow(window, intent, intent.issuedAt);
 requireFact(window.snapshotSha256 === intent.backupSha256 && window.fullBackupSha256 !== window.snapshotSha256, 'window-binding');
 requireFact(time(window.snapshotStartedAt) && time(window.snapshotCompletedAt) &&
  window.drainedAt <= window.snapshotStartedAt && window.snapshotStartedAt <= window.snapshotCompletedAt &&
  window.snapshotCompletedAt <= intent.issuedAt, 'capture-order');
 return {windowId:window.windowId, authRestore:window.authRestore};
}

export function verifyDrainedWindow(window, {batchId, commit}, now) {
 requireFact(window?.format === 'n99-final-window-v1' && window.project === fiscalProject &&
  hex(batchId,32) && hex(commit,40) && window.batchId === batchId && window.commit === commit &&
  hex(window.windowId,32) && hex(window.fullBackupSha256,64), 'window-binding');
 requireFact([window.frozenAt, window.drainedAt, window.backupStartedAt, window.backupCompletedAt].every(time) &&
  window.frozenAt <= window.drainedAt && window.inFlight === 0 && window.drainedAt <= window.backupStartedAt &&
  window.backupStartedAt <= window.backupCompletedAt && window.backupCompletedAt <= now, 'capture-order');
 requireFact(window.allWritersFrozen === true && window.holdUntilCloseout === true &&
  window.fullBackupVerified === true && window.keyHeldSeparately === true, 'freeze-or-backup');
 requireFact(typeof window.authRequiredForRecovery === 'boolean' && (window.authRestore === 'separately-verified' ||
  (window.authRestore === 'unverified-outside-approved-fiscal-scope' && !window.authRequiredForRecovery)), 'auth-restore-scope');
 proofHashes(window.proofs, windowProofNames);
}

export async function verifyPrivateArtifacts(references, readArtifact) {
 for (const [name, expected] of Object.entries(references)) {
  const bytes = await readArtifact(name);
  requireFact(Buffer.isBuffer(bytes) && bytes.length > 0 && hash(bytes) === expected, 'artifact-' + name);
 }
}

export function verifyCleanupReceipt(receipt, {intentSha256, batchId, windowId, writerExpiresAt, now}) {
 const allowed = ['format','project','intentSha256','batchId','windowId','latestWriterExpiresAt','verifiedAt',
  'freezeStillHeld','executionDisabled','writerWifDisabled','impersonationRemoved','iamPropagationVerified',
  'issuanceInventoryComplete','packetAndClaimArchived','proofs'];
 requireFact(receipt && Object.keys(receipt).length === allowed.length && allowed.every(k => Object.hasOwn(receipt,k)), 'cleanup-fields');
 requireFact(receipt?.format === 'n99-final-cleanup-v1' && receipt.project === fiscalProject &&
  receipt.intentSha256 === intentSha256 && receipt.batchId === batchId && receipt.windowId === windowId &&
  hex(windowId, 32) && hex(batchId, 32) && hex(intentSha256, 64), 'cleanup-binding');
 requireFact(time(writerExpiresAt) && time(receipt.latestWriterExpiresAt) &&
  receipt.latestWriterExpiresAt >= writerExpiresAt && time(receipt.verifiedAt) &&
  receipt.latestWriterExpiresAt <= receipt.verifiedAt && receipt.verifiedAt <= now, 'writer-expiry');
 requireFact(receipt.freezeStillHeld === true && receipt.executionDisabled === true &&
  receipt.writerWifDisabled === true && receipt.impersonationRemoved === true &&
  receipt.iamPropagationVerified === true && receipt.issuanceInventoryComplete === true &&
  receipt.packetAndClaimArchived === true, 'credential-cleanup');
 proofHashes(receipt.proofs, cleanupProofNames);
}
