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
  getDocs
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
    if (snap.exists()) callback({ uid, ...snap.data() });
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
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((p) => (p.expiresAt || (p.createdAt + ttlMs)) > now);
      callback(items);
    },
    (err) => console.error("Pings listener error:", err)
  );
}

export async function createLivePing({ uid, busLine, busLabel, stopName, lat, lng, historyEntry, ttlMs = 30 * 60 * 1000 }) {
  assertReady();
  const now = Date.now();
  await addDoc(collection(db, "pings"), {
    busLine,
    busLabel,
    stopName,
    lat,
    lng,
    reporterUid: uid,
    confirmedBy: [uid],
    confirmedCount: 1,
    createdAt: now,
    expiresAt: now + ttlMs
  });

  await updateDoc(doc(db, "users", uid), {
    pendingPoints: increment(10),
    lastPingAt: now,
    history: arrayUnion(historyEntry)
  });
}

export async function confirmLivePing({ ping, uid, historyEntry }) {
  assertReady();
  const now = Date.now();

  await updateDoc(doc(db, "pings", ping.id), {
    confirmedCount: increment(1),
    confirmedBy: arrayUnion(uid)
  });

  // Confirmer earns +2 pts immediately
  await updateDoc(doc(db, "users", uid), {
    points: increment(2),
    confirmedReports: increment(1),
    lastPingAt: now,
    history: arrayUnion(historyEntry)
  });

  // First confirmation unlocks the original reporter's +10 pending pts
  if (ping.confirmedCount === 1 && ping.reporterUid && ping.reporterUid !== uid) {
    try {
      await updateDoc(doc(db, "users", ping.reporterUid), {
        points: increment(10),
        pendingPoints: increment(-10),
        confirmedReports: increment(1)
      });
    } catch (err) {
      console.warn("Could not credit original reporter:", err);
    }
  }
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
      callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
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
    // Promote candidate to live verified stop
    await updateDoc(doc(db, "stop_candidates", matchDoc.id), {
      voters: updatedVoters,
      suggestedName: finalName,
      promoted: true
    });

    await addDoc(collection(db, "community_stops"), {
      name: finalName,
      lat: matchDoc.lat,
      lng: matchDoc.lng,
      lines: [busLine],
      contributors: updatedVoters,
      community: true,
      createdAt: Date.now()
    });

    // Credit +1 pt to all 3 unique contributors
    await Promise.all(
      updatedVoters.map((voterUid) =>
        updateDoc(doc(db, "users", voterUid), {
          points: increment(1),
          ...(voterUid === uid
            ? {
                history: arrayUnion({
                  busLabel: `New Stop · Bus ${busLine}`,
                  stopName: finalName,
                  status: "Verified (+1 pt)",
                  createdAt: Date.now()
                })
              }
            : {})
        }).catch(() => {})
      )
    );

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
