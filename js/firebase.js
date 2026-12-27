import { decideReport } from "./rewards.mjs";
import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  addDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  arrayUnion,
  arrayRemove,
  increment,
  getDocs,
  writeBatch,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";



// =========================================================================

export const isFirebaseConfigured =
  Boolean(firebaseConfig.apiKey) && !firebaseConfig.apiKey.startsWith("PASTE_");

let app = null;
let auth = null;
let db = null;
let googleProvider = null;

if (isFirebaseConfigured) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  googleProvider = new GoogleAuthProvider();
}

function assertReady() {
  if (!isFirebaseConfigured) {
    throw new Error("Paste your Firebase config into js/firebase.js first.");
  }
}

// ==================== AUTH ====================
export function watchAuth(callback) {
  if (!isFirebaseConfigured) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}

export async function signInGoogle() {
  assertReady();
  const res = await signInWithPopup(auth, googleProvider);
  await ensureUserProfile(res.user);
  return res.user;
}

export async function signInEmail(email, password) {
  assertReady();
  const res = await signInWithEmailAndPassword(auth, email, password);
  await ensureUserProfile(res.user);
  return res.user;
}

export async function signUpEmail(name, email, password) {
  assertReady();
  const res = await createUserWithEmailAndPassword(auth, email, password);
  if (name) {
    await updateProfile(res.user, { displayName: name });
  }
  await ensureUserProfile(res.user, name);
  return res.user;
}

export async function logoutUser() {
  if (!isFirebaseConfigured) return;
  await signOut(auth);
}

// ==================== USER PROFILE ====================
export async function ensureUserProfile(fbUser, overrideName = "") {
  if (!fbUser || !db) return null;
  const ref = doc(db, "users", fbUser.uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    const profile = {
      uid: fbUser.uid,
      name: overrideName || fbUser.displayName || fbUser.email?.split("@")[0] || "Imperia Rider",
      email: fbUser.email || "",
      homeStop: "",
      usualBus: "",
      emergencyContact: "",
      points: 0,
      pendingPoints: 0,
      confirmedReports: 0,
      lastPingAt: 0,
      history: [],
      createdAt: Date.now()
    };
    await setDoc(ref, profile);
    return profile;
  }
  return snap.data();
}

export function watchUserProfile(uid, callback) {
  if (!isFirebaseConfigured || !uid) return () => {};
  return onSnapshot(doc(db, "users", uid), (snap) => {
    if (snap.exists()) callback({ ...snap.data(), uid });
  });
}

export async function saveUserProfile(uid, updates) {
  assertReady();
  await updateDoc(doc(db, "users", uid), updates);
}

// ==================== LIVE ALERTS ("FOUND HIM") ====================
export function watchActivePings(ttlMs, callback) {
  if (!isFirebaseConfigured) {
    callback([]);
    return () => {};
  }
  const cutoff = Date.now() - ttlMs;
  const q = query(
    collection(db, "pings"),
    where("createdAt", ">", cutoff),
    orderBy("createdAt", "desc"),
    limit(60)
  );
  return onSnapshot(
    q,
    (snap) => {
      const now = Date.now();
      const items = snap.docs
        .map((d) => ({ ...d.data(), id: d.id }))
        .filter((p) => (p.expiresAt || (p.createdAt + ttlMs)) > now);
      callback(items);
    },
    (err) => console.error("Pings listener error:", err)
  );
}

function reviewRefs(id) {
  return {
    review: doc(db, "reportReviews", id),
    ping: doc(db, "pings", id),
    audit: doc(db, "reviewAudit", id)
  };
}

function addCooldown(batch, uid, id) {
  batch.set(doc(db, "alertLocks", uid), { reportId: id, at: serverTimestamp() });
}

export async function createLivePing({ uid, busLine, busLabel, stopName, lat, lng, ttlMs }) {
  assertReady();
  const now = Date.now();
  const ping = doc(collection(db, "pings"));
  const batch = writeBatch(db);
  batch.set(ping, {
    busLine, busLabel, stopName, lat, lng, reporterUid: uid,
    confirmedBy: [uid], confirmedCount: 1, createdAt: now, expiresAt: now + ttlMs
  });
  batch.set(reviewRefs(ping.id).review, {
    busLine, stopName, members: [uid], status: "pending", submittedAt: serverTimestamp()
  });
  addCooldown(batch, uid, ping.id);
  await batch.commit();
}

export async function confirmLivePing({ ping, uid }) {
  assertReady();
  const refs = reviewRefs(ping.id);
  const batch = writeBatch(db);
  batch.update(refs.ping, { confirmedCount: increment(1), confirmedBy: arrayUnion(uid) });
  batch.update(refs.review, { members: arrayUnion(uid) });
  addCooldown(batch, uid, ping.id);
  await batch.commit();
}

export function watchRewards(uid, { onRecords, onLock, onQueue, onError }) {
  assertReady();
  const reviews = collection(db, "reportReviews");
  const mine = query(reviews, where("members", "array-contains", uid));
  const rows = snap => snap.docs.map(d => ({ ...d.data(), id: d.id }));
  let stopQueue;
  const stops = [
    onSnapshot(mine, snap => onRecords(rows(snap)), onError),
    onSnapshot(doc(db, "alertLocks", uid), snap => onLock(snap.data()?.at?.toMillis() || 0), onError),
    onSnapshot(doc(db, "rewardAdmins", uid), snap => {
      stopQueue?.();
      onQueue(null);
      if (snap.data()?.enabled !== true) return;
      stopQueue = onSnapshot(query(reviews, where("status", "==", "pending")),
        pending => onQueue(rows(pending)), onError);
    }, onError)
  ];
  return () => {
    stops.forEach(stop => stop());
    stopQueue?.();
  };
}

export async function reviewReport(id, status) {
  assertReady();
  const reviewer = auth.currentUser?.uid;
  if (!reviewer) throw new Error("Sign in to review reports.");
  return runTransaction(db, tx => decideReport(tx, reviewRefs(id), reviewer, status, serverTimestamp()));
}

// ==================== COMMUNITY POSTS ====================
export function watchCommunityPosts(callback) {
  if (!isFirebaseConfigured) {
    callback([]);
    return () => {};
  }
  const q = query(collection(db, "community_posts"), orderBy("createdAt", "desc"), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      callback(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    },
    (err) => console.error("Community listener error:", err)
  );
}

export async function createCommunityPost({ uid, author, type, text }) {
  assertReady();
  await addDoc(collection(db, "community_posts"), {
    authorUid: uid,
    author,
    type,
    text,
    upvotes: 1,
    upvotedBy: [uid],
    createdAt: Date.now()
  });
}

export async function togglePostUpvote(postId, uid, alreadyUpvoted) {
  assertReady();
  await updateDoc(doc(db, "community_posts", postId), {
    upvotes: increment(alreadyUpvoted ? -1 : 1),
    upvotedBy: alreadyUpvoted ? arrayRemove(uid) : arrayUnion(uid)
  });
}

// ==================== 3-USER CROWD-SOURCED BUS STOPS ====================
export function watchCommunityStops(callback) {
  if (!isFirebaseConfigured) {
    callback([]);
    return () => {};
  }
  return onSnapshot(
    collection(db, "community_stops"),
    (snap) => {
      callback(snap.docs.map((d) => ({ id: d.id, ...d.data(), community: true })));
    },
    (err) => console.error("Community stops error:", err)
  );
}

export async function voteForUnmappedStop({
  uid,
  busLine,
  lat,
  lng,
  suggestedName,
  clusterRadiusM,
  requiredVotes,
  distFn
}) {
  assertReady();

  // Check active candidates for this bus line
  const q = query(
    collection(db, "stop_candidates"),
    where("busLine", "==", busLine),
    where("promoted", "==", false)
  );
  const snap = await getDocs(q);

  let matchDoc = null;
  for (const d of snap.docs) {
    const data = d.data();
    if (distFn(data.lat, data.lng, lat, lng) <= clusterRadiusM) {
      matchDoc = { id: d.id, ...data };
      break;
    }
  }

  if (!matchDoc) {
    await addDoc(collection(db, "stop_candidates"), {
      busLine,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      suggestedName,
      voters: [uid],
      promoted: false,
      createdAt: Date.now()
    });
    await updateDoc(doc(db, "users", uid), {
      history: arrayUnion({
        busLabel: `Stop Vote · Bus ${busLine}`,
        stopName: suggestedName,
        status: `1/${requiredVotes} confirmed`,
        createdAt: Date.now()
      })
    });
    return { status: "voted", count: 1 };
  }

  const existingVoters = matchDoc.voters || [];
  if (existingVoters.includes(uid)) {
    return { status: "duplicate", count: existingVoters.length };
  }

  const updatedVoters = [...existingVoters, uid];
  const finalName = suggestedName || matchDoc.suggestedName || `Stop (${busLine})`;

  if (updatedVoters.length >= requiredVotes) {
    // A verified stop is itself the receipt for each contributor's +1.
    // Using the candidate ID prevents duplicate credits from concurrent votes.
    const batch = writeBatch(db);
    batch.update(doc(db, "stop_candidates", matchDoc.id), {
      voters: updatedVoters, suggestedName: finalName, promoted: true
    });
    batch.set(doc(db, "community_stops", matchDoc.id), {
      name: finalName,
      lat: matchDoc.lat,
      lng: matchDoc.lng,
      lines: [busLine],
      contributors: updatedVoters,
      community: true,
      rewardVersion: 1,
      createdAt: Date.now()
    });
    await batch.commit();

    return { status: "promoted", name: finalName, count: updatedVoters.length };
  }

  await updateDoc(doc(db, "stop_candidates", matchDoc.id), {
    voters: arrayUnion(uid),
    suggestedName: finalName
  });

  await updateDoc(doc(db, "users", uid), {
    history: arrayUnion({
      busLabel: `Stop Vote · Bus ${busLine}`,
      stopName: finalName,
      status: `${updatedVoters.length}/${requiredVotes} confirmed`,
      createdAt: Date.now()
    })
  });

  return { status: "voted", count: updatedVoters.length };
}
