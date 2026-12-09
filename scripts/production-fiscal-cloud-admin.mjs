// Independent administrator's client. No deploy, IAM mutation, signing or Firestore access.
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {readPrivateHostFile} from '../backend/production-fiscal-host.mjs';
import {fiscalEvidenceNames} from '../backend/production-fiscal-packet.mjs';
import {fiscalClaimLimit, fiscalPacketLimit, fiscalWifPolicy, hex} from '../backend/production-fiscal-cloud-policy.mjs';
import {createFiscalControlClient, openFiscalCloudArchive, readFiscalControlBytes, sealCloudFiscalPacket} from '../backend/production-fiscal-cloud-runtime.mjs';

async function adminToken() {
 if (process.stdin.isTTY) throw Error('fiscal-admin-stdin');
 let raw = '';
 for await (const chunk of process.stdin) {
  raw += chunk.toString('utf8');
  if (raw.length > 128) throw Error('fiscal-admin-token');
 }
 const token = raw.trim();
 if (!hex(token, 64)) throw Error('fiscal-admin-token');
 return token;
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fileJson = async (path, limit) => JSON.parse(await readPrivateHostFile(path, limit));
let key;
try {
 const [mode, ...args] = process.argv.slice(2);
 if (mode === 'wif-plan' && (args.length === 5 || args.length === 6 && args[5]==='single-owner-v2')) {
  console.log(JSON.stringify({reader:fiscalWifPolicy('reader', ...args), writer:fiscalWifPolicy('writer', ...args)}, null, 2));
 } else if (mode === 'stage' && args.length === 7) {
  const [origin, bundlePath, leasePath, evidenceDir, envelopePath, keyPath, trustPath] = args;
  process.umask(0o077);
  const evidenceDocuments = Object.fromEntries(await Promise.all(fiscalEvidenceNames.map(async name =>
   [name, await readPrivateHostFile(join(evidenceDir, name + '.bin'), 2 * 1024 * 1024)])));
  key = await readPrivateHostFile(keyPath, 32);
  const {bytes, meta, intentSha256} = sealCloudFiscalPacket({
   bundle:await fileJson(bundlePath, 2 * 1024 * 1024), lease:await fileJson(leasePath, 65536),
   envelope:await readPrivateHostFile(envelopePath, 8 * 1024 * 1024 + 64), key,
   trust:await fileJson(trustPath, 65536), evidenceDocuments,
  });
  const control = createFiscalControlClient({origin, token:await adminToken(), intentSha256});
  const response = await control('stage', {method:'POST', body:bytes, headers:{'N99-Fiscal-Meta':JSON.stringify(meta)}, timeout:30000});
  if (response.status !== 201) throw Error('fiscal-admin-stage');
  console.log(JSON.stringify({intentSha256, packetSha256:meta.packetSha256}));
 } else if (mode === 'revoke' && args.length === 2) {
  const [origin, intentSha256] = args;
  const control = createFiscalControlClient({origin, token:await adminToken(), intentSha256});
  if ((await control('revoke', {method:'POST'})).status !== 204) throw Error('fiscal-admin-revoke');
  console.log(JSON.stringify({intentSha256, revoked:true}));
 } else if (mode === 'archive' && args.length === 3) {
  const [origin, intentSha256, outputDir] = args;
  process.umask(0o077);
  const control = createFiscalControlClient({origin, token:await adminToken(), intentSha256});
  const packetResponse = await control('packet', {timeout:30000});
  const packet = await readFiscalControlBytes(packetResponse, fiscalPacketLimit);
  const packetSha256 = packetResponse.headers.get('N99-Packet-Sha256');
  if (hash(packet) !== packetSha256) throw Error('fiscal-admin-archive');
  const original = await control('original');
  const claim = original.status === 404 ? null : await readFiscalControlBytes(original, fiscalClaimLimit);
  const claimSha256 = original.headers.get('N99-Claim-Sha256');
  if (claim && !hex(claimSha256, 64)) throw Error('fiscal-admin-archive');
  const result = await control('result');
  const outcome = result.status === 404 ? null : await readFiscalControlBytes(result, 4096);
  if (outcome && !claim) throw Error('fiscal-admin-archive-changed');
  const manifest = {intentSha256, packetSha256, claimSha256,
   encryptedClaimSha256:claim && hash(claim), outcomeSha256:outcome && hash(outcome)};
  await mkdir(outputDir, {mode:0o700});
  const save = (name, bytes) => writeFile(join(outputDir, name), bytes, {flag:'wx', mode:0o600});
  await save('packet.bin', packet);
  if (claim) await save('claim.bin', claim);
  if (outcome) await save('outcome.json', outcome);
  await save('manifest.json', JSON.stringify(manifest));
  console.log(JSON.stringify(manifest));
 } else if (mode === 'open-archive' && args.length === 3) {
  const [directory, keyPath, outputDir] = args;
  process.umask(0o077);
  key = await readPrivateHostFile(keyPath, 32);
  const {envelope, claimBytes, claimSha256} = openFiscalCloudArchive({
   manifest:await fileJson(join(directory, 'manifest.json'), 4096), key,
   packet:await readPrivateHostFile(join(directory, 'packet.bin'), fiscalPacketLimit),
   claim:await readPrivateHostFile(join(directory, 'claim.bin'), fiscalClaimLimit),
  });
  await mkdir(outputDir, {mode:0o700});
  await writeFile(join(outputDir, 'claim.json'), claimBytes, {flag:'wx', mode:0o600});
  await writeFile(join(outputDir, 'snapshot.bin'), envelope, {flag:'wx', mode:0o600});
  console.log(JSON.stringify({claimSha256}));
 } else throw Error('fiscal-admin-usage');
} catch {
 console.error('FISCAL CONTROL STOP — inspect authorization, scope and private files');
 process.exitCode = 1;
} finally {key?.fill(0);}
