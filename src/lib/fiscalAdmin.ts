import { push, ref } from 'firebase/database';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { db } from '../lib/firebase';
import { candidateRequest, fiscalTestBuild } from '../lib/orderBackend';
import { parsePendingBatch, type Batch } from '../domain/fiscalAdmin';
export * from '../domain/fiscalAdmin';

export function fiscalId(){const key=push(ref(db,'fiscal-local-id')).key;if(!key)throw Error('ID unavailable');return key;}
type Route='role'|'list'|'get'|'history'|'mutate'|'preview'|'apply'|'manager'|'role-target'|'role-change';
export function fiscalRequest<T>(route:Route,body:unknown,uid:string){
 if(!fiscalTestBuild)throw Error('Fiscal test disabled');
 return candidateRequest<T>(`/v1/admin/fiscal/${route}`,body,uid);
}
const key=(uid:string)=>'n99:fiscal:pending:v1:'+uid;
// Only synthetic selections. Never auto-submit recovered requests.
export async function savePendingBatch(uid:string,batch:Batch){await AsyncStorage.setItem(key(uid),JSON.stringify(batch));}
export async function clearPendingBatch(uid:string){await AsyncStorage.removeItem(key(uid));}
export async function loadPendingBatch(uid:string):Promise<Batch|null>{
 const raw=await AsyncStorage.getItem(key(uid));if(raw===null)return null;
 return parsePendingBatch(raw);
}
