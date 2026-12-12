import {execFileSync} from 'node:child_process';
import {createFiscalOperator} from '../backend/production-fiscal-operator.mjs';
import {fiscalRepo, fiscalRunScope, hex} from '../backend/production-fiscal-cloud-policy.mjs';
import {createFiscalControlClient, createFiscalWifCredentials, fiscalControlOrigin, loadFiscalActionsOperation,
 reconcileFiscalActionsAttempt, requestGitHubFiscalIdentity} from '../backend/production-fiscal-cloud-runtime.mjs';

let key;
try {
 const [mode, ...extra] = process.argv.slice(2);
 const env = process.env, commit = env.GITHUB_SHA;
 const intentSha256 = fiscalRunScope(mode, env.GITHUB_REF);
 if (!intentSha256 || extra.length || !hex(commit, 40) || env.GITHUB_ACTIONS !== 'true' ||
     env.GITHUB_REPOSITORY !== fiscalRepo || env.GITHUB_EVENT_NAME !== 'push' ||
     env.N99_FISCAL_ACTIONS_ENABLED !== 'enabled' ||
     execFileSync('git', ['rev-parse','HEAD'], {encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim() !== commit) {
  throw Error('fiscal-actions-context');
 }
 const encodedKey = env.N99_FISCAL_SNAPSHOT_KEY;
 if (!/^[A-Za-z0-9+/]{43}=$/.test(encodedKey ?? '')) throw Error('fiscal-actions-key');
 key = Buffer.from(encodedKey, 'base64');
 if (key.length !== 32 || key.toString('base64') !== encodedKey) throw Error('fiscal-actions-key');
 delete env.N99_FISCAL_SNAPSHOT_KEY;

 const origin = fiscalControlOrigin(env.N99_FISCAL_CONTROL_ORIGIN);
 const token = await requestGitHubFiscalIdentity(origin);
 const control = createFiscalControlClient({origin, token, intentSha256});
 const credentials = createFiscalWifCredentials({
  projectNumber:env.N99_FISCAL_PROJECT_NUMBER, identity:requestGitHubFiscalIdentity,
 });
 const governance=env.N99_FISCAL_GOVERNANCE||'independent';
 if(!['independent','single-owner-v2'].includes(governance))throw Error('fiscal-actions-governance');
 const args = {control, credentials, key, intentSha256, commit, governance};
 if (mode === 'execute') {
  const {runtime, input} = await loadFiscalActionsOperation(args);
  const result = await createFiscalOperator(runtime)(input);
  console.log(JSON.stringify(input.intent.governance === 'single-owner-v2' && input.intent.operation === 'apply'
   ? {...result, maintenance:'HELD', automaticRetryAllowed:false} : result));
  if (result.status !== 'COMMIT_VERIFIED') process.exitCode = 2;
 } else {
  const result = await reconcileFiscalActionsAttempt(args);
  console.log(JSON.stringify(result));
  if (result.status !== 'COMMIT_VERIFIED') process.exitCode = 2;
 }
} catch {
 console.error('FISCAL ACTIONS STOP — keep the original journal and reconcile before any further operation');
 process.exitCode = 1;
} finally {key?.fill(0);}
