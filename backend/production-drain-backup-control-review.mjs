// Review-only alternative host. No deployment/configuration authorization.
import original from './production-drain-private-control.mjs';
import {BACKUP_PATH,BackupReviewJournal,privateBackupControl} from './production-drain-backup-review.mjs';
export {BackupReviewJournal as N99DrainJournal};
export default {fetch(req,env){
 if(new URL(req.url).pathname===BACKUP_PATH)return privateBackupControl(req,env);
 return original.fetch(req,env);
}};
