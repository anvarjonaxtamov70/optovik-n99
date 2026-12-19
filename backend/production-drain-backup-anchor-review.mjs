// Review-only: keep the original anchor HTTP handler, subclass the original class.
import {N99DrainAnchor as OriginalAnchor} from './production-drain-anchor-host.mjs';
import {createBackupAnchor} from './production-drain-backup-review.mjs';
export * from './production-drain-anchor-host.mjs';
export const N99DrainAnchor=createBackupAnchor(OriginalAnchor);
export {default} from './production-drain-anchor-host.mjs';
