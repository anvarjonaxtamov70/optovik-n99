// Node runtime for the reviewed GitHub workflow. No filesystem trust root or Google key.
import {createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes} from 'node:crypto';
import {fiscalDigest} from './production-fiscal-import.mjs';
import {inspectHostInput, mintFiscalCredential, verifyHostLease} from './production-fiscal-host.mjs';
import {fiscalEvidenceNames} from './production-fiscal-packet.mjs';
import {verifyFinalWindow} from './final-fiscal-window.mjs';
import {reconcileReaderAttempt} from './production-fiscal-reader-reconciliation.mjs';
import {fiscalClaimLimit, fiscalPacketLimit, fiscalPrincipals, fiscalWifEndpoint, hex} from './production-fiscal-cloud-policy.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ok = (value, reason = 'fiscal-cloud-refused') => {if (!value) throw Error(reason);};
const validToken = token => typeof token === 'string' && token.length > 0 && token.length <= 16384 && !/\s/.test(token);

function encryptionKey(key, purpose, intentSha256) {
 ok(Buffer.isBuffer(key) && key.length === 32 && hex(intentSha256, 64), 'fiscal-cloud-key');
 return Buffer.from(hkdfSync('sha256', key, Buffer.from(intentSha256, 'hex'), 'N99-FISCAL-CLOUD-V1/' + purpose, 32));
}

function seal(bytes, key, purpose, intentSha256) {
 const nonce = randomBytes(12);
 const derived = encryptionKey(key, purpose, intentSha256);
 try {
  const cipher = createCipheriv('aes-256-gcm', derived, nonce);
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
 } finally {derived.fill(0);}
}

function unseal(bytes, key, purpose, intentSha256) {
 ok(Buffer.isBuffer(bytes) && bytes.length > 28, 'fiscal-cloud-envelope');
 const derived = encryptionKey(key, purpose, intentSha256);
 try {
  const cipher = createDecipheriv('aes-256-gcm', derived, bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
 } finally {derived.fill(0);}
}

function finalWindow(input, trust, preview) {
 if (input.intent.governance !== 'single-owner-v2' || input.intent.operation !== 'apply') return null;
 return verifyFinalWindow(JSON.parse(trust.evidenceDocuments.maintenancePlan), {intent:input.intent, ...preview});
}

export function sealCloudFiscalPacket({bundle, lease, envelope, key, evidenceDocuments, trust, now = Date.now()}) {
 const {intent} = bundle;
 const preview = inspectHostInput({...bundle, envelope, key}, {commit:intent.commit, trustedKeys:trust.trustedKeys, evidenceDocuments, governance:trust.governance}, now);
 const window = finalWindow(bundle, {evidenceDocuments}, preview);
 const grant = verifyHostLease(lease, {intent, trustedKeys:trust.trustedKeys, operator:trust.operator, now, governance:trust.governance});
 const intentSha256 = fiscalDigest(intent);
 const evidence = Object.fromEntries(fiscalEvidenceNames.map(name => [name, evidenceDocuments[name].toString('base64')]));
 const plaintext = Buffer.from(JSON.stringify({bundle, lease, envelope:envelope.toString('base64'), evidence}));
 ok(plaintext.length + 28 <= fiscalPacketLimit, 'fiscal-cloud-packet-size');
 const bytes = seal(plaintext, key, 'packet', intentSha256);
 plaintext.fill(0);
 const {batchId, operation, commit} = intent;
 return {intentSha256, bytes, meta:{batchId, operation, commit, ...(window ? {windowId:window.windowId} : {}), ...(trust.governance==='single-owner-v2'?{governance:trust.governance}:{}), leaseSha256:fiscalDigest(grant), packetSha256:hash(bytes), expiresAt:grant.expiresAt}};
}

function openCloudFiscalPacket(bytes, key, intentSha256) {
 const plaintext = unseal(bytes, key, 'packet', intentSha256);
 const {bundle, lease, envelope, evidence} = JSON.parse(plaintext);
 plaintext.fill(0);
 ok(fiscalDigest(bundle.intent) === intentSha256, 'fiscal-cloud-intent');
 return {
  input:{...bundle, envelope:Buffer.from(envelope, 'base64'), key}, lease,
  evidenceDocuments:Object.fromEntries(fiscalEvidenceNames.map(name => [name, Buffer.from(evidence[name], 'base64')])),
 };
}

export async function requestGitHubFiscalIdentity(audience, {env = process.env, fetcher = fetch} = {}) {
 const endpoint = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
 const token = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
 ok(endpoint.protocol === 'https:' && endpoint.hostname.endsWith('.actions.githubusercontent.com') &&
    endpoint.port === '' && !endpoint.username && !endpoint.password && validToken(token), 'fiscal-github-identity');
 endpoint.searchParams.set('audience', audience);
 const result = await fetcher(endpoint, {redirect:'error', signal:AbortSignal.timeout(5000), headers:{Authorization:'Bearer ' + token}});
 ok(result.ok, 'fiscal-github-identity-denied');
 const data = await result.json();
 ok(validToken(data.value), 'fiscal-github-identity-response');
 return data.value;
}

export function createFiscalWifCredentials({projectNumber, identity, fetcher = fetch, clock = Date.now}) {
 return async function credential({role, principal, intentSha256, deadline}) {
  const {audience, oidcAudience, serviceAccount} = fiscalWifEndpoint(role, projectNumber);
  ok(principal === serviceAccount && hex(intentSha256,64) && Number.isSafeInteger(deadline) &&
     deadline > clock() && deadline - clock() <= 60000, 'fiscal-wif-scope');
  const assertion = await identity(oidcAudience);
  ok(validToken(assertion) && deadline > clock(), 'fiscal-wif-identity');
  const exchanged = await fetcher('https://sts.googleapis.com/v1/token', {
   method:'POST', redirect:'error', signal:AbortSignal.timeout(Math.min(8000, deadline - clock())),
   headers:{'Content-Type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({
    audience, grant_type:'urn:ietf:params:oauth:grant-type:token-exchange',
    requested_token_type:'urn:ietf:params:oauth:token-type:access_token',
    subject_token_type:'urn:ietf:params:oauth:token-type:jwt',
    scope:'https://www.googleapis.com/auth/cloud-platform', subject_token:assertion,
   }),
  });
  ok(exchanged.ok, 'fiscal-wif-denied');
  const data = await exchanged.json();
  ok(validToken(data.access_token) && data.token_type === 'Bearer' && Number.isSafeInteger(data.expires_in) &&
     data.expires_in > 0 && data.expires_in <= 3600, 'fiscal-wif-response');
  return mintFiscalCredential({role, principal, intentSha256, deadline, sourceToken:data.access_token, fetcher, clock});
 };
}

export function fiscalControlOrigin(value) {
 const url = new URL(value);
 ok(url.protocol === 'https:' && url.origin === value && !url.port, 'fiscal-control-origin');
 return url.origin;
}

export function createFiscalControlClient({origin, token, intentSha256, fetcher = fetch}) {
 origin = fiscalControlOrigin(origin);
 ok(validToken(token) && hex(intentSha256, 64), 'fiscal-control-client');
 return async (action, {method = 'GET', body, headers = {}, timeout = 8000} = {}) => {
  const response = await fetcher(`${origin}/${action}/${intentSha256}`, {
   method, body, redirect:'error', signal:AbortSignal.timeout(timeout),
   headers:{...headers, Authorization:'Bearer ' + token},
  });
  return response;
 };
}

export async function readFiscalControlBytes(response, limit) {
 ok(response.ok && response.body, 'fiscal-control-response');
 const reader = response.body.getReader(), chunks = [];
 let size = 0;
 try {
  for (;;) {
   const {done, value} = await reader.read();
   if (done) break;
   size += value.length;
   ok(size <= limit, 'fiscal-control-response-size');
   chunks.push(value);
  }
 } finally {
  if (size > limit) await reader.cancel();
  reader.releaseLock();
 }
 ok(size > 0, 'fiscal-control-response');
 return Buffer.concat(chunks, size);
}

async function getPacket(control, key, intentSha256, expectedSha256) {
 const response = await control('packet', {timeout:30000});
 const digest = response.headers.get('N99-Packet-Sha256');
 const bytes = await readFiscalControlBytes(response, fiscalPacketLimit);
 ok(hash(bytes) === digest && (expectedSha256 === undefined || expectedSha256 === digest), 'fiscal-cloud-packet-digest');
 return openCloudFiscalPacket(bytes, key, intentSha256);
}

export async function loadFiscalActionsOperation({control, credentials, key, intentSha256, commit, governance='independent', clock = Date.now}) {
 const load = async () => JSON.parse(await readFiscalControlBytes(await control('lease'), 65536));
 const {meta, trust:pin} = await load();
 ok(meta.commit === commit, 'fiscal-cloud-commit');
 const {input, lease, evidenceDocuments} = await getPacket(control, key, intentSha256, meta.packetSha256);
 const {intent} = input;
 const trust = {commit, trustedKeys:pin.trustedKeys, evidenceDocuments, governance:pin.governance};
 ok((meta.governance??'independent')===governance&&(pin.governance??'independent')===governance,'fiscal-cloud-governance');
 const preview = inspectHostInput(input, trust, clock());
 const window = finalWindow(input, trust, preview);
 ok(window?.windowId === meta.windowId, 'final-fiscal-window-binding');
 const grant = verifyHostLease(lease, {intent, trustedKeys:trust.trustedKeys, operator:pin.operator, now:clock(), governance:pin.governance});
 const grantDigest = fiscalDigest(grant);
 ok(meta.batchId === intent.batchId && meta.operation === intent.operation &&
    meta.leaseSha256 === grantDigest && meta.expiresAt === grant.expiresAt, 'fiscal-cloud-lease-binding');
 const controlDigest = fiscalDigest({meta, trust:pin});
 let claimed = false;
 const current = async () => {
  const latest = await load();
  ok(fiscalDigest(latest) === controlDigest && clock() < grant.expiresAt, 'fiscal-cloud-lease-revoked');
 };
 const runtime = {
  async loadTrust(digest) {
   ok(digest === intentSha256);
   return trust;
  },
  async authorize(request) {
   ok(request.intentSha256 === intentSha256 && fiscalDigest(request.intent) === intentSha256);
   await current();
   return structuredClone(grant);
  },
  async confirmCurrent(request) {
   try {
    ok(request.intentSha256 === intentSha256 && fiscalDigest(request.grant) === grantDigest);
    await current();
    return true;
   } catch {return false;}
  },
  async credential(request) {
   ok(request.intentSha256 === intentSha256 && request.deadline <= grant.expiresAt &&
      (request.role === 'reader' || request.role === 'writer' && claimed), 'fiscal-cloud-credential-claim');
   await current();
   if (!window || request.role !== 'writer') return credentials(request);
   // Journal BEFORE contacting the issuer. Lost mint/receipt responses leave the freeze held.
   ok((await control('minting', {method:'POST'})).status === 201, 'final-fiscal-minting-journal');
   const issued = await credentials(request);
   ok(issued?.principal === request.principal && issued.intentSha256 === intentSha256 &&
      Number.isSafeInteger(issued.expiresAt) && issued.expiresAt >= request.deadline, 'final-fiscal-mint-binding');
   ok((await control('issued', {method:'POST', body:JSON.stringify({expiresAt:issued.expiresAt})})).status === 201,
      'final-fiscal-issuance-journal');
   return issued;
  },
  async claimAttempt(request) {
   ok(request.intentSha256 === intentSha256 && request.batchId === intent.batchId && request.operation === intent.operation);
   const bytes = Buffer.from(JSON.stringify(request));
   const body = seal(bytes, key, 'claim', intentSha256);
   ok(body.length <= fiscalClaimLimit, 'fiscal-cloud-claim-size');
   const response = await control('claim', {method:'POST', body, headers:{'N99-Claim-Sha256':hash(bytes)}});
   if (response.status === 409) return false;
   ok(response.status === 201, 'fiscal-cloud-claim');
   claimed = true;
   return true;
  },
  async recordOutcome(record) {
   const response = await control('outcome', {method:'POST', body:JSON.stringify(record)});
   ok(response.status === 201, 'fiscal-cloud-outcome');
  },
 };
 return {input, runtime};
}

function openCloudClaim(ciphertext, expectedClaimSha256, key, intentSha256) {
 const claimBytes = unseal(ciphertext, key, 'claim', intentSha256);
 ok(hash(claimBytes) === expectedClaimSha256 && JSON.parse(claimBytes).intentSha256 === intentSha256, 'fiscal-cloud-claim-digest');
 return claimBytes;
}

// Independently retained ciphertext remains usable if the live namespace is lost.
export function openFiscalCloudArchive({manifest, packet, claim, key}) {
 const {intentSha256, packetSha256, claimSha256, encryptedClaimSha256} = manifest;
 ok(hash(packet) === packetSha256 && hash(claim) === encryptedClaimSha256, 'fiscal-cloud-archive-digest');
 const {input} = openCloudFiscalPacket(packet, key, intentSha256);
 const claimBytes = openCloudClaim(claim, claimSha256, key, intentSha256);
 return {envelope:input.envelope, claimBytes, claimSha256};
}

export async function reconcileFiscalActionsAttempt({control, credentials, key, intentSha256, governance='independent', clock = Date.now, fetcher = fetch}) {
 const response = await control('original');
 const expectedClaimSha256 = response.headers.get('N99-Claim-Sha256');
 const ciphertext = await readFiscalControlBytes(response, fiscalClaimLimit);
 const claimBytes = openCloudClaim(ciphertext, expectedClaimSha256, key, intentSha256);
 const {input} = await getPacket(control, key, intentSha256);
 ok((input.intent.governance??'independent')===governance&&(JSON.parse(claimBytes).request.authorization.governance??'independent')===governance,'fiscal-cloud-governance');
 const final = input.intent.governance === 'single-owner-v2' && input.intent.operation === 'apply';
 // Incident reconciliation remains available before closeout. Only an observation
 // STARTED after cleanup and expiry can release the maintenance hold.
 let closeoutRead = false;
 if (final) {
  const permit = await control('readpermit', {method:'POST'});
  ok([201,409].includes(permit.status), 'final-fiscal-read-permit');
  closeoutRead = permit.status === 201;
 }
 const deadline = clock() + 45000;
 const reader = await credentials({role:'reader', principal:fiscalPrincipals.reader, intentSha256, deadline});
 ok(reader?.principal === fiscalPrincipals.reader && reader.intentSha256 === intentSha256 &&
    reader.expiresAt >= deadline, 'fiscal-cloud-reader-binding');
 const result = await reconcileReaderAttempt({claimBytes, expectedClaimSha256, envelope:input.envelope, key, token:reader.token, deadline, clock, fetcher});
 if (closeoutRead) {
  ok((await control('observed', {method:'POST', body:JSON.stringify({status:result.status, claimSha256:expectedClaimSha256})})).status === 201,
     'final-fiscal-readback-journal');
 }
 return final ? {...result, maintenance:'HELD', closeoutRead} : result;
}
