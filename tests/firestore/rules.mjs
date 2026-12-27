import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, updateDoc, writeBatch, runTransaction,
  serverTimestamp, arrayUnion, increment, collection, query, where } from "firebase/firestore";
import { decideReport } from "../../js/rewards.mjs";

let env;
const dbFor = uid => env.authenticatedContext(uid).firestore();
const refs = (db, id) => ({
  review: doc(db,"reportReviews",id), audit: doc(db,"reviewAudit",id), ping: doc(db,"pings",id)
});
before(async () => {
  env = await initializeTestEnvironment({
    projectId:"demo-susnpc",
    firestore:{rules:readFileSync(new URL("../../firestore.rules",import.meta.url),"utf8")}
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    for (const id of ["moderator","second","self"]) {
      await setDoc(doc(db,"rewardAdmins",id),{enabled:true});
    }
  });
});
after(async () => env?.cleanup());

function submit(uid,id) {
  const db=dbFor(uid), batch=writeBatch(db), {ping,review}=refs(db,id);
  const fields={busLine:"12",stopName:"Piazza Dante"};
  const now=Date.now();
  batch.set(ping,{...fields, busLabel:"12 · Andora",lat:43.89,lng:8.03,
    reporterUid:uid,confirmedBy:[uid],confirmedCount:1,createdAt:now,expiresAt:now+1800000});
  batch.set(review,{...fields, members:[uid],status:"pending",submittedAt:serverTimestamp()});
  batch.set(doc(db,"alertLocks",uid),{reportId:id,at:serverTimestamp()});
  return batch.commit();
}
function confirm(uid,id) {
  const db=dbFor(uid), batch=writeBatch(db), {ping,review}=refs(db,id);
  batch.update(ping,{confirmedBy:arrayUnion(uid),confirmedCount:increment(1)});
  batch.update(review,{members:arrayUnion(uid)});
  batch.set(doc(db,"alertLocks",uid),{reportId:id,at:serverTimestamp()});
  return batch.commit();
}
function reviewAs(uid,id,status,actor=uid) {
  const db=dbFor(uid);
  return runTransaction(db,tx=>decideReport(tx,refs(db,id),actor,status,serverTimestamp()));
}

test("user may edit a profile but cannot grant admin, edit points or mint a receipt", async () => {
  const db=dbFor("profile"), user=doc(db,"users","profile");
  await assertSucceeds(setDoc(user,{uid:"profile",points:0,pendingPoints:0,confirmedReports:0,lastPingAt:0,history:[]}));
  await assertSucceeds(updateDoc(user,{name:"Local rider"}));
  await assertFails(updateDoc(user,{points:10}));
  await assertFails(setDoc(doc(db,"rewardAdmins","profile"),{enabled:true}));
  await assertFails(setDoc(refs(db,"fake").review,{members:["profile"],status:"approved"}));
});

test("reports, confirmations, cooldown, private history and admin-only decisions", async () => {
  await assertSucceeds(submit("rider","one"));
  await assertFails(submit("rider","two"));
  await assertSucceeds(confirm("peer","one"));
  await assertFails(confirm("peer","one"));
  const db=dbFor("rider"), admin=dbFor("moderator");
  const mine = await assertSucceeds(getDocs(query(collection(db,"reportReviews"),where("members","array-contains","rider"))));
  assert.deepEqual(mine.docs[0].data().members,["rider","peer"]);
  await assertFails(getDoc(refs(dbFor("outsider"),"one").review));
  await assertFails(getDocs(query(collection(db,"reportReviews"),where("status","==","pending"))));
  await assertSucceeds(getDocs(query(collection(admin,"reportReviews"),where("status","==","pending"))));
  await assertFails(updateDoc(refs(db,"one").review,{status:"approved",reviewedAt:serverTimestamp()}));
  await assertFails(reviewAs("outsider","one","approved"));
  await assertSucceeds(reviewAs("moderator","one","approved"));
  await assertFails(confirm("late","one"));
  assert.equal((await getDoc(refs(db,"one").review)).data().status,"approved");
  assert.equal((await getDoc(refs(admin,"one").audit)).data().reviewer,"moderator");
  await assertFails(getDoc(refs(db,"one").audit));
  await assertFails(updateDoc(refs(admin,"one").review,{status:"rejected"}));
});

test("admin cannot approve their own report even if the UI is bypassed",async()=>{
  await submit("self","own");
  const db=dbFor("self"), {review,audit}=refs(db,"own");
  const batch=writeBatch(db);
  batch.update(review,{status:"approved",reviewedAt:serverTimestamp()});
  batch.set(audit,{reviewer:"self",status:"approved",reviewedAt:serverTimestamp()});
  await assertFails(batch.commit());
  await assertSucceeds(reviewAs("second","own","rejected"));
  assert.equal((await getDoc(refs(db,"own").ping)).exists(),false);
  assert.equal((await getDoc(review)).data().status,"rejected");
});

test("two admins racing to decide produce a single final decision",async()=>{
  await submit("racing","race");
  const results=await Promise.allSettled([reviewAs("second","race","approved"),reviewAs("moderator","race","rejected")]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  const {audit,review}=refs(dbFor("moderator"),"race");
  assert.equal((await getDoc(audit)).data().status,(await getDoc(review)).data().status);
});

test("confirmation cannot be added twice, even after the time lock clears",async()=>{
  await submit("once","distinct");
  await confirm("witness","distinct");
  await env.withSecurityRulesDisabled(async context => {
    const {deleteDoc} = await import("firebase/firestore");
    await deleteDoc(doc(context.firestore(),"alertLocks","witness"));
  });
  await assertFails(confirm("witness","distinct"));
  await assertSucceeds(reviewAs("moderator","distinct","approved"));
  const data=(await getDoc(refs(dbFor("witness"),"distinct").review)).data();
  assert.deepEqual(data.members,["once","witness"]);
});

test("a verified stop requires three contributors and one linked receipt",async()=>{
  const a=dbFor("voterA"), b=dbFor("voterB"), c=dbFor("voterC");
  const place={busLine:"22",lat:43.9,lng:8.03,suggestedName:"Piazza"};
  await setDoc(doc(a,"stop_candidates","stop"),{...place,voters:["voterA"],promoted:false});
  await assertFails(setDoc(doc(a,"community_stops","stop"),{rewardVersion:1,contributors:["voterA"]}));
  await updateDoc(doc(b,"stop_candidates","stop"),{voters:arrayUnion("voterB")});
  const contributors=["voterA","voterB","voterC"];
  const batch=writeBatch(c);
  batch.update(doc(c,"stop_candidates","stop"),{promoted:true,voters:contributors});
  batch.set(doc(c,"community_stops","stop"),{lines:["22"],lat:43.9,lng:8.03,name:"Piazza",rewardVersion:1,contributors});
  await assertSucceeds(batch.commit());
  await assertFails(updateDoc(doc(a,"community_stops","stop"),{contributors:["voterA"]}));
});
