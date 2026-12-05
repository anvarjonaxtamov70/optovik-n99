/** Dormant cash-only release mode. The planned ingress is not deployed by this code. */
export const PRODUCTION_BUSINESS_ORIGIN='https://optovik-n99-business-gateway.anvarjonaxtamov.workers.dev';
export function productionBackendEnabled(backend:string|undefined,environment:string|undefined,project:string|undefined,emulator:string|undefined,approval:string|undefined,origin:string|undefined):boolean{
 if(backend!=='firestore-production')return false;
 if(environment!=='production'||project!=='optovikn99'||emulator||approval!=='enabled'||origin!==PRODUCTION_BUSINESS_ORIGIN)throw Error('Production backend configuration refused');
 return true;
}

/** Public merchant ID is not a secret. No real payment option without an explicit native production build. */
export function productionPaymeMerchantId(production:boolean,platform:string,flag:string|undefined,merchant:string|undefined):string|null{
 if(!production||(platform!=='ios'&&platform!=='android')||flag!=='enabled')return null;
 if(typeof merchant!=='string'||!/^[a-fA-F0-9]{24}$/.test(merchant))throw Error('Production payment configuration refused');
 return merchant;
}
