// Shared scope for the Cloudflare control Worker, GitHub job and Google WIF policy.
export const fiscalProject = 'optovikn99';
export const fiscalRepo = 'anvarjonaxtamov70/optovik-n99';
export const githubIssuer = 'https://token.actions.githubusercontent.com';
const repoId = '1445511995';
const ownerId = '274799966';
const workflow = fiscalRepo + '/.github/workflows/fiscal-operator.yml@';
const refPattern = {
 execute: '^refs/tags/n99-fiscal-execute-[a-f0-9]{64}$',
 readback: '^refs/tags/n99-fiscal-readback-[a-f0-9]{64}$',
};
const environment = {execute:'n99-fiscal-execute', readback:'n99-fiscal-readback'};

export const hex = (value, length) => typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
export const fiscalPrincipals = Object.freeze({
 reader:`n99-fiscal-reader@${fiscalProject}.iam.gserviceaccount.com`,
 writer:`n99-fiscal-operator@${fiscalProject}.iam.gserviceaccount.com`,
});
export const fiscalPacketLimit = 42 * 1024 * 1024;
export const fiscalClaimLimit = 256 * 1024;
const subject = mode => `repo:${fiscalRepo}:environment:${environment[mode]}`;

export function fiscalRunScope(mode, ref) {
 if (!Object.hasOwn(refPattern, mode) || typeof ref !== 'string' || !new RegExp(refPattern[mode]).test(ref)) return null;
 return ref.slice(-64);
}

export function fiscalGitHubRun(claims, {commit, audience, now}) {
 if (!hex(commit, 40) || typeof audience !== 'string' || claims?.aud !== audience ||
     claims.iss !== githubIssuer || claims.repository !== fiscalRepo || claims.repository_id !== repoId ||
     claims.repository_owner_id !== ownerId || claims.event_name !== 'push' || claims.ref_type !== 'tag' ||
     claims.runner_environment !== 'github-hosted' || claims.sha !== commit || claims.workflow_sha !== commit ||
     claims.workflow_ref !== workflow + claims.ref ||
     typeof claims.run_id !== 'string' || !/^\d{1,20}$/.test(claims.run_id) ||
     typeof claims.run_attempt !== 'string' || !/^\d{1,10}$/.test(claims.run_attempt) ||
     ![claims.iat, claims.nbf, claims.exp, now].every(Number.isSafeInteger) ||
     claims.iat > now + 10 || claims.nbf > now || claims.exp <= now ||
     claims.exp <= claims.iat || claims.exp - claims.iat > 600) return null;

 const mode = claims.environment === environment.execute ? 'execute' : 'readback';
 const intentSha256 = fiscalRunScope(mode, claims.ref);
 if (!intentSha256 || claims.environment !== environment[mode] || claims.sub !== subject(mode)) return null;
 return {mode, intentSha256, run:claims.run_id + '/' + claims.run_attempt};
}

export function fiscalWifPolicy(role, projectNumber, commit, intentSha256) {
 if (!Object.hasOwn(fiscalPrincipals, role) || typeof projectNumber !== 'string' ||
     !/^\d{6,20}$/.test(projectNumber) || !hex(commit, 40) ||
     (role === 'writer' && !hex(intentSha256, 64))) throw Error('fiscal-wif-policy');
 const poolId = 'n99-fiscal-' + role;
 const pool = `projects/${projectNumber}/locations/global/workloadIdentityPools/${poolId}`;
 const audience = '//iam.googleapis.com/' + pool + '/providers/github';
 const oidcAudience = 'https:' + audience;
 const modes = role === 'reader' ? ['execute', 'readback'] : ['execute'];
 const modeConditions = modes.map(mode => {
  const ref = role === 'writer'
   ? `assertion.ref == 'refs/tags/n99-fiscal-execute-${intentSha256}'`
   : `assertion.ref.matches('${refPattern[mode]}')`;
  return `(assertion.environment == '${environment[mode]}' && assertion.sub == '${subject(mode)}' && ${ref})`;
 });
 const attributeCondition = [
  `assertion.repository_id == '${repoId}'`,
  `assertion.repository_owner_id == '${ownerId}'`,
  `assertion.repository == '${fiscalRepo}'`,
  "assertion.event_name == 'push'",
  "assertion.ref_type == 'tag'",
  "assertion.runner_environment == 'github-hosted'",
  `assertion.sha == '${commit}'`,
  `assertion.workflow_sha == '${commit}'`,
  `assertion.workflow_ref == '${workflow}' + assertion.ref`,
  '(' + modeConditions.join(' || ') + ')',
 ].join(' && ');
 return {
  poolId, providerId:'github', audience, oidcAudience, serviceAccount:fiscalPrincipals[role],
  issuerUri:githubIssuer, attributeMapping:{'google.subject':'assertion.sub'}, attributeCondition,
  members:modes.map(mode => `principal://iam.googleapis.com/${pool}/subject/${subject(mode)}`),
 };
}
