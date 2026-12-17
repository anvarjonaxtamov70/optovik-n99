// Review-only alternative anchor host; public fetch remains 404.
import original from './production-drain-anchor-host.mjs';
export {BackupReviewAnchor as N99DrainAnchor} from './production-drain-backup-review.mjs';
export default original;
