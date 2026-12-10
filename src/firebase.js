import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  updatePassword,
  onAuthStateChanged
} from 'firebase/auth';
import {
  getDatabase,
  ref,
  get,
  set,
  update,
  query,
  orderByChild,
  equalTo
} from 'firebase/database';

const env = import.meta.env || {};

export const ADMIN_EMAIL = (env.VITE_ADMIN_EMAIL || 'admin@timbells.in').trim().toLowerCase();

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || 'timbells-store.firebaseapp.com',
  databaseURL: env.VITE_FIREBASE_DATABASE_URL || 'https://timbells-store-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: env.VITE_FIREBASE_PROJECT_ID || 'timbells-store',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || 'timbells-store.firebasestorage.app',
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: env.VITE_FIREBASE_APP_ID || ''
};

export function isFirebaseAuthConfigured() {
  return Boolean(firebaseConfig.apiKey && firebaseConfig.databaseURL);
}

let appInstance = null;
let authInstance = null;
let dbInstance = null;

function ensureFirebase() {
  if (!isFirebaseAuthConfigured()) return { app: null, auth: null, db: null };
  if (!appInstance) {
    appInstance = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
    authInstance = getAuth(appInstance);
    dbInstance = getDatabase(appInstance);
  }
  return { app: appInstance, auth: authInstance, db: dbInstance };
}

export function isAdminUser(user) {
  return Boolean(user?.email && user.email.trim().toLowerCase() === ADMIN_EMAIL);
}

export function subscribeToAuth(callback) {
  const { auth } = ensureFirebase();
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}

export async function firebaseSignIn(email, password) {
  const { auth } = ensureFirebase();
  if (!auth) {
    throw new Error('Firebase Web API Key is not configured yet. Add VITE_FIREBASE_API_KEY in .env / Netlify.');
  }
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function firebaseSignUpCustomer({ name, email, phone, password }) {
  const { auth, db } = ensureFirebase();
  if (!auth || !db) {
    throw new Error('Firebase Web API Key is not configured yet. Add VITE_FIREBASE_API_KEY in .env / Netlify.');
  }
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  const user = cred.user;
  const profile = {
    id: user.uid,
    uid: user.uid,
    name: name.trim(),
    email: email.trim().toLowerCase(),
    phone: phone.trim(),
    addresses: [],
    createdAt: new Date().toISOString()
  };
  await set(ref(db, `timbells_store/customers/${user.uid}`), profile);
  return { user, profile };
}

export async function firebaseSignOut() {
  const { auth } = ensureFirebase();
  if (auth) await signOut(auth);
}

export async function firebaseResetPassword(email) {
  const { auth } = ensureFirebase();
  if (!auth) throw new Error('Firebase Auth is not configured.');
  await sendPasswordResetEmail(auth, email.trim());
}

export async function firebaseChangePassword(newPassword) {
  const { auth } = ensureFirebase();
  if (!auth?.currentUser) throw new Error('Please sign in again before changing your password.');
  await updatePassword(auth.currentUser, newPassword);
}

// Convert Firebase object maps OR arrays cleanly into sorted arrays
function mapOrArrayToArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.filter(Boolean);
  if (typeof val === 'object') {
    return Object.values(val).filter(Boolean);
  }
  return [];
}

function arrayToIdMap(arr = []) {
  const map = {};
  (arr || []).forEach((item) => {
    if (item && item.id) {
      map[item.id] = item;
    }
  });
  return map;
}

export async function pullPublicStore() {
  const { db } = ensureFirebase();
  if (!db) return { ok: false, error: 'Firebase Web Config missing (VITE_FIREBASE_API_KEY).' };
  const keys = ['products', 'categories', 'instagramPosts', 'reviews', 'publishedConfig'];
  const snaps = await Promise.all(keys.map((k) => get(ref(db, `timbells_store/${k}`))));
  const hasAnyData = snaps.some((s) => s.val() !== null && s.val() !== undefined);
  const result = {};
  if (hasAnyData) {
    // Firebase RTDB deletes empty arrays ([]) when saved, so if the store is initialized
    // in Firebase, missing list nodes mean "intentionally empty" ([]), not "use demo defaults".
    result.products = mapOrArrayToArray(snaps[0].val());
    if (snaps[1].val() !== null && snaps[1].val() !== undefined) {
      result.categories = mapOrArrayToArray(snaps[1].val());
    }
    result.instagramPosts = mapOrArrayToArray(snaps[2].val());
    result.reviews = mapOrArrayToArray(snaps[3].val());
    if (snaps[4].val() !== null && snaps[4].val() !== undefined) {
      result.publishedConfig = snaps[4].val();
    }
  }
  return { ok: true, data: result };
}

export async function pullAdminStore() {
  const { db } = ensureFirebase();
  if (!db) return { ok: false, error: 'Firebase not configured.' };
  const [ordersSnap, enqSnap, custSnap] = await Promise.all([
    get(ref(db, 'timbells_store/orders')),
    get(ref(db, 'timbells_store/customEnquiries')),
    get(ref(db, 'timbells_store/customers'))
  ]);
  const orders = mapOrArrayToArray(ordersSnap.val()).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const customEnquiries = mapOrArrayToArray(enqSnap.val()).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const customers = custSnap.val() || {};
  return { ok: true, orders, customEnquiries, customers };
}

export async function pullCustomerAccountData(uid) {
  const { db } = ensureFirebase();
  if (!db || !uid) return { profile: null, orders: [], customEnquiries: [] };
  const [profileRes, ordersRes, enquiriesRes] = await Promise.allSettled([
    get(ref(db, `timbells_store/customers/${uid}`)),
    get(query(ref(db, 'timbells_store/orders'), orderByChild('customerUid'), equalTo(uid))),
    get(query(ref(db, 'timbells_store/customEnquiries'), orderByChild('customerUid'), equalTo(uid)))
  ]);
  const profile = profileRes.status === 'fulfilled' ? (profileRes.value.val() || null) : null;
  const orders = ordersRes.status === 'fulfilled'
    ? mapOrArrayToArray(ordersRes.value.val()).sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    : [];
  const customEnquiries = enquiriesRes.status === 'fulfilled'
    ? mapOrArrayToArray(enquiriesRes.value.val()).sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    : [];
  return { profile, orders, customEnquiries };
}

export async function saveCustomerProfileToFirebase(uid, profile) {
  const { db } = ensureFirebase();
  if (!db || !uid) throw new Error('Firebase not configured.');
  await set(ref(db, `timbells_store/customers/${uid}`), profile);
}

export async function createOrderInFirebase(order) {
  const { db } = ensureFirebase();
  if (!db || !order?.id) return { ok: false };
  await set(ref(db, `timbells_store/orders/${order.id}`), order);
  return { ok: true };
}

export async function createCustomEnquiryInFirebase(enquiry) {
  const { db } = ensureFirebase();
  if (!db || !enquiry?.id) return { ok: false };
  await set(ref(db, `timbells_store/customEnquiries/${enquiry.id}`), enquiry);
  return { ok: true };
}

export async function createReviewInFirebase(review) {
  const { db } = ensureFirebase();
  if (!db || !review?.id) return { ok: false };
  await set(ref(db, `timbells_store/reviews/${review.id}`), review);
  return { ok: true };
}

export async function pushAdminStoreToFirebase({
  products,
  categories,
  orders,
  customEnquiries,
  instagramPosts,
  reviews,
  publishedConfig
}) {
  const { db } = ensureFirebase();
  if (!db) throw new Error('Firebase Web Config missing (VITE_FIREBASE_API_KEY).');
  const payload = {};
  if (products !== undefined) payload.products = products;
  if (categories !== undefined) payload.categories = categories;
  if (instagramPosts !== undefined) payload.instagramPosts = instagramPosts;
  if (publishedConfig !== undefined) payload.publishedConfig = publishedConfig;
  if (orders !== undefined) payload.orders = arrayToIdMap(orders);
  if (customEnquiries !== undefined) payload.customEnquiries = arrayToIdMap(customEnquiries);
  if (reviews !== undefined) payload.reviews = arrayToIdMap(reviews);
  payload.updatedAt = new Date().toISOString();

  await update(ref(db, 'timbells_store'), payload);
  return { ok: true };
}
