/** Dormant cash-only release mode. The planned ingress is not deployed by this code. */
export const PRODUCTION_BUSINESS_ORIGIN='https://optovik-n99-business-gateway.anvarjonaxtamov.workers.dev';
export function productionBackendEnabled(backend:string|undefined,environment:string|undefined,project:string|undefined,emulator:string|undefined,approval:string|undefined,origin:string|undefined):boolean{
 if(backend!=='firestore-production')return false;
 if(environment!=='production'||project!=='optovikn99'||emulator||approval!=='enabled'||origin!==PRODUCTION_BUSINESS_ORIGIN)throw Error('Production backend configuration refused');
 return true;
}
