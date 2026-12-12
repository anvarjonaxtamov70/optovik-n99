import { EmailAuthProvider, linkWithCredential, reauthenticateWithCredential, verifyBeforeUpdateEmail, reload, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { auth, app, readServerJson, productionBackend } from '../lib/firebase';
import { usesFirestoreBackend } from '../lib/orderBackend';
import { candidateHasOrders } from '../lib/candidateData';
import { IS_WEB } from '../lib/platform';
import { readLocalStrict } from '../lib/storage';
import { accountStore, replaceCustomerProfile, clearCustomerProfile, signInCustomerWithoutGuest } from './account';
import { resetDeliveryDraft } from './delivery';
import { withCustomerIdentityChange } from './orders';
import { maySwitchGuest, maySignOutCustomer, validAccountEmail, validAccountPassword, validEmailCorrection, neutralPasswordReset, customerIdentityAvailable } from '../domain/customerIdentity';

export const customerIdentityEnabled=customerIdentityAvailable(IS_WEB,process.env.EXPO_PUBLIC_N99_ENV,app.options.projectId,productionBackend);
function assertEnabled(){if(!customerIdentityEnabled)throw new Error('Unavailable');}
function requireCredentials(email:string,password:string){
  if(!validAccountEmail(email)||!validAccountPassword(password))throw new Error('Invalid credentials');
}
function publishIdentity(){
  const user=auth.currentUser;
  if(!user)return;
  accountStore.set(s=>s.uid===user.uid?{...s,anonymous:user.isAnonymous,email:user.email,emailVerified:user.emailVerified}:s);
}
export async function linkCustomerEmail(email:string,password:string){
  assertEnabled();requireCredentials(email,password);
  return withCustomerIdentityChange(async()=>{
    const user=auth.currentUser;
    if(!user?.isAnonymous)throw new Error('Guest required');
    const uid=user.uid;
    const result=await linkWithCredential(user,EmailAuthProvider.credential(email.trim(),password));
    if(result.user.uid!==uid||auth.currentUser?.uid!==uid)throw new Error('Account changed');
    publishIdentity();
    // Linking is already committed; a failed verification email must not claim link failure.
    try{await sendEmailVerification(result.user);return true;}catch{return false;}
  });
}
export async function signInCustomerEmail(email:string,password:string){
  assertEnabled();requireCredentials(email,password);
  return withCustomerIdentityChange(async()=>{
    const user=auth.currentUser;
    if(!user){
      const uid=await signInCustomerWithoutGuest(email,password);
      resetDeliveryDraft();
      await replaceCustomerProfile(uid);
      publishIdentity();
      return;
    }
    if(!user.isAnonymous)throw new Error('Guest required');
    const uid=user.uid;
    const pending=await readLocalStrict(`pendingOrder:${uid}`);
    const orders=usesFirestoreBackend?(await candidateHasOrders(uid)?{exists:true}:null):await readServerJson(`orders/${uid}`,uid);
    if(!maySwitchGuest(pending,orders))throw Object.assign(new Error('Guest history must be preserved'),{code:'guest-history'});
    if(auth.currentUser?.uid!==uid)throw new Error('Account changed');
    // Failed credentials must not erase the current guest profile.
    const result=await signInWithEmailAndPassword(auth,email.trim(),password);
    resetDeliveryDraft();
    await replaceCustomerProfile(result.user.uid);
    publishIdentity();
  });
}
/** Keep the existing UID and order history. Firebase only replaces the address after the new mailbox is verified. */
export async function requestCustomerEmailCorrection(newEmail:string,password:string){
 assertEnabled();
 return withCustomerIdentityChange(async()=>{
  const user=auth.currentUser;
  if(!user||user.isAnonymous||!user.email||!validEmailCorrection(user.email,newEmail)||!validAccountPassword(password))throw new Error('Invalid correction');
  const uid=user.uid;
  await reauthenticateWithCredential(user,EmailAuthProvider.credential(user.email,password));
  if(auth.currentUser?.uid!==uid)throw new Error('Account changed');
  await verifyBeforeUpdateEmail(user,newEmail.trim());
  if(auth.currentUser?.uid!==uid)throw new Error('Account changed');
 });
}
export async function resendCustomerVerification(){
  assertEnabled();
  const user=auth.currentUser;
  if(!user||user.isAnonymous||!user.email)throw new Error('Account required');
  await sendEmailVerification(user);
}
export async function refreshCustomerVerification(){
  assertEnabled();
  const user=auth.currentUser;
  if(!user||user.isAnonymous)throw new Error('Account required');
  await reload(user);
  if(auth.currentUser?.uid!==user.uid)throw new Error('Account changed');
  publishIdentity();
  await user.getIdToken(true);
  if(auth.currentUser?.uid!==user.uid)throw new Error('Account changed');
  return user.emailVerified;
}
export async function resetCustomerPassword(email:string){
  assertEnabled();
  if(!validAccountEmail(email))throw new Error('Invalid email');
  try{await sendPasswordResetEmail(auth,email.trim());}catch(error){if(!neutralPasswordReset(error))throw error;}
}

export async function signOutCustomer(){
  assertEnabled();
  return withCustomerIdentityChange(async()=>{
    const user=auth.currentUser;
    if(!user||user.isAnonymous)throw new Error('Account required');
    const uid=user.uid;
    await reload(user);
    publishIdentity();
    if(auth.currentUser?.uid!==uid)throw new Error('Account changed');
    if(!maySignOutCustomer(user.emailVerified,await readLocalStrict(`pendingOrder:${uid}`)))throw Object.assign(new Error('Resolve account before signout'),{code:'signout-blocked'});
    await clearCustomerProfile();
    try{await signOut(auth);}catch(error){if(auth.currentUser?.uid===uid)await replaceCustomerProfile(uid);throw error;}
    // Existing auth observer creates a new anonymous customer. No account is deleted.
  });
}
