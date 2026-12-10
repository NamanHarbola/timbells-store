import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Search, Heart, ShoppingBag, Menu, X, ChevronRight, ChevronLeft,
  Sparkles, Send, Check, Clock, Package, Truck, CheckCircle2,
  MessageCircle, Star, ArrowRight,
  Plus, Minus, Trash2, Edit3, Eye, Lock, LogOut,
  Play, AlertCircle, Gift,
  Layers, Settings, Image as ImageIcon,
  LayoutDashboard, FolderHeart, Monitor, Tablet, Smartphone, Crop,
  ArrowUp, ArrowDown,
  Phone, Boxes,
  Save, RotateCcw, Camera, KeyRound, Database, Cloud,
  User, RefreshCw, AlertTriangle, MapPin
} from 'lucide-react';
import { CustomerAuthModal, CustomerAccountView } from './CustomerAccount.jsx';
import {
  ADMIN_EMAIL,
  isFirebaseAuthConfigured,
  isAdminUser,
  subscribeToAuth,
  firebaseSignIn,
  firebaseSignOut,
  firebaseResetPassword,
  firebaseChangePassword,
  pullPublicStore,
  pullAdminStore,
  pullCustomerAccountData,
  saveCustomerProfileToFirebase,
  createOrderInFirebase,
  createCustomEnquiryInFirebase,
  createReviewInFirebase,
  pushAdminStoreToFirebase
} from './firebase.js';

// Compatible Instagram Icon SVG (works across all lucide-react versions including v1+)
function InstagramIcon({ className = 'w-4 h-4' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
    </svg>
  );
}

// ============================================================================
// 1. PERMANENT INDEXEDDB + OPTIONAL FIREBASE CLOUD SYNC SERVICE
// ============================================================================

const DB_NAME = 'timbells_boutique_cms_db';
const DB_VERSION = 1;
const STORE_KV = 'cms_state';
const STORE_MEDIA = 'uploaded_media';

const DEFAULT_ADMIN_CREDS = {
  email: 'admin@timbells.in',
  password: 'timbells2026'
};

const StorageService = {
  openDB() {
    return new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !window.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_KV)) {
          db.createObjectStore(STORE_KV);
        }
        if (!db.objectStoreNames.contains(STORE_MEDIA)) {
          db.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },

  async getState(key, fallback) {
    try {
      const db = await this.openDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_KV, 'readonly');
        const store = tx.objectStore(STORE_KV);
        const req = store.get(key);
        req.onsuccess = () => {
          if (req.result !== undefined) resolve(req.result);
          else {
            try {
              const ls = localStorage.getItem(`timbells_v2_${key}`);
              resolve(ls ? JSON.parse(ls) : fallback);
            } catch {
              resolve(fallback);
            }
          }
        };
        req.onerror = () => resolve(fallback);
      });
    } catch {
      try {
        const ls = localStorage.getItem(`timbells_v2_${key}`);
        return ls ? JSON.parse(ls) : fallback;
      } catch {
        return fallback;
      }
    }
  },

  async setState(key, value) {
    try {
      const db = await this.openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_KV, 'readwrite');
        tx.objectStore(STORE_KV).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      try {
        localStorage.setItem(`timbells_v2_${key}`, JSON.stringify(value));
      } catch {}
    }
  },

  async saveMedia(mediaRecord) {
    try {
      const db = await this.openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_MEDIA, 'readwrite');
        tx.objectStore(STORE_MEDIA).put(mediaRecord);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {}
  },

  async getAllMedia() {
    try {
      const db = await this.openDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_MEDIA, 'readonly');
        const req = tx.objectStore(STORE_MEDIA).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  },

  async deleteMedia(id) {
    try {
      const db = await this.openDB();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE_MEDIA, 'readwrite');
        tx.objectStore(STORE_MEDIA).delete(id);
        tx.oncomplete = () => resolve();
      });
    } catch {}
  },

  async clearAllMedia() {
    try {
      const db = await this.openDB();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE_MEDIA, 'readwrite');
        tx.objectStore(STORE_MEDIA).clear();
        tx.oncomplete = () => resolve();
      });
    } catch {}
  }
};

// Firebase Realtime Database REST Sync Helper (Zero extra npm packages required!)
const CloudSyncService = {
  normalizeFirebaseUrl(rawUrl) {
    if (!rawUrl) return '';
    return rawUrl.trim().replace(/\/+$/, '');
  },

  formatFirebaseError(status) {
    if (status === 401 || status === 403) {
      return `Firebase Permission Denied (${status}). Open Firebase Console → Realtime Database → Rules and set ".read": true, ".write": true.`;
    }
    if (status === 404) {
      return 'Firebase Database URL not found (404). Verify your Realtime Database URL in Admin Settings.';
    }
    return `Firebase sync failed (HTTP ${status}). Check your Database URL & Rules.`;
  },

  async pushStoreToFirebase(firebaseDbUrl, payload, { replaceAll = false } = {}) {
    const base = this.normalizeFirebaseUrl(firebaseDbUrl);
    if (!base) return { ok: false, error: 'Missing Firebase Realtime Database URL' };
    const res = await fetch(`${base}/timbells_store.json`, {
      method: replaceAll ? 'PUT' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        updatedAt: new Date().toISOString()
      })
    });
    if (!res.ok) {
      throw new Error(this.formatFirebaseError(res.status));
    }
    return { ok: true };
  },

  async pullStoreFromFirebase(firebaseDbUrl) {
    const base = this.normalizeFirebaseUrl(firebaseDbUrl);
    if (!base) return { ok: false, status: 0, data: null, error: 'Missing Firebase Realtime Database URL' };
    try {
      const res = await fetch(`${base}/timbells_store.json`, { cache: 'no-store' });
      if (!res.ok) {
        return { ok: false, status: res.status, data: null, error: this.formatFirebaseError(res.status) };
      }
      const data = await res.json();
      return { ok: true, status: res.status, data, error: '' };
    } catch (err) {
      return { ok: false, status: 0, data: null, error: err?.message || 'Network error reaching Firebase' };
    }
  },

  async pushCustomerToFirebase(firebaseDbUrl, customer) {
    const base = this.normalizeFirebaseUrl(firebaseDbUrl);
    if (!base || !customer?.id) return { ok: false, error: 'Missing Firebase URL or customer ID' };
    const res = await fetch(`${base}/timbells_store/customers/${encodeURIComponent(customer.id)}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(customer)
    });
    if (!res.ok) {
      throw new Error(this.formatFirebaseError(res.status));
    }
    return { ok: true };
  },

  async appendArrayItemToFirebase(firebaseDbUrl, nodeKey, newItem, fallbackList = []) {
    const base = this.normalizeFirebaseUrl(firebaseDbUrl);
    if (!base) return { ok: false, error: 'Missing Firebase URL' };
    let existing = [];
    try {
      const getRes = await fetch(`${base}/timbells_store/${nodeKey}.json`, { cache: 'no-store' });
      if (getRes.ok) {
        const parsed = await getRes.json();
        if (Array.isArray(parsed)) existing = parsed;
      } else {
        existing = Array.isArray(fallbackList) ? fallbackList : [];
      }
    } catch {
      existing = Array.isArray(fallbackList) ? fallbackList : [];
    }
    const merged = [newItem, ...existing.filter((item) => item?.id !== newItem?.id)];
    const putRes = await fetch(`${base}/timbells_store/${nodeKey}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(merged)
    });
    if (!putRes.ok) {
      throw new Error(this.formatFirebaseError(putRes.status));
    }
    return { ok: true, data: merged };
  }
};

// Client-Side Image Compression & Interactive Crop Processor
async function processAndCompressImage(fileOrDataUrl, options = {}) {
  const {
    maxWidth = 1400,
    maxHeight = 1400,
    quality = 0.84,
    crop = null
  } = options;

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        let sx = 0;
        let sy = 0;
        let sWidth = img.naturalWidth;
        let sHeight = img.naturalHeight;

        if (crop) {
          const { zoom = 1, offsetX = 0, offsetY = 0, aspectRatio = null } = crop;
          if (aspectRatio && aspectRatio > 0) {
            const imgAspect = img.naturalWidth / img.naturalHeight;
            if (imgAspect > aspectRatio) {
              sHeight = img.naturalHeight;
              sWidth = sHeight * aspectRatio;
            } else {
              sWidth = img.naturalWidth;
              sHeight = sWidth / aspectRatio;
            }
          }
          sWidth = sWidth / zoom;
          sHeight = sHeight / zoom;

          const maxPanX = Math.max(0, (img.naturalWidth - sWidth) / 2);
          const maxPanY = Math.max(0, (img.naturalHeight - sHeight) / 2);

          sx = (img.naturalWidth - sWidth) / 2 - (offsetX / 100) * maxPanX;
          sy = (img.naturalHeight - sHeight) / 2 - (offsetY / 100) * maxPanY;

          sx = Math.max(0, Math.min(img.naturalWidth - sWidth, sx));
          sy = Math.max(0, Math.min(img.naturalHeight - sHeight, sy));
        }

        let targetW = sWidth;
        let targetH = sHeight;
        if (targetW > maxWidth || targetH > maxHeight) {
          const ratio = Math.min(maxWidth / targetW, maxHeight / targetH);
          targetW = Math.round(targetW * ratio);
          targetH = Math.round(targetH * ratio);
        }

        canvas.width = Math.max(1, Math.round(targetW));
        canvas.height = Math.max(1, Math.round(targetH));

        ctx.fillStyle = '#FFF9F2';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, canvas.width, canvas.height);

        let dataUrl = canvas.toDataURL('image/webp', quality);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        const approxKB = Math.round((dataUrl.length * 3) / 4 / 1024);
        resolve({
          dataUrl,
          width: canvas.width,
          height: canvas.height,
          sizeKB: approxKB
        });
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error('Could not read selected image file. Please choose a valid JPG, PNG, or WEBP image.'));

    if (typeof fileOrDataUrl === 'string') {
      img.src = fileOrDataUrl;
    } else {
      const reader = new FileReader();
      reader.onload = () => { img.src = reader.result; };
      reader.onerror = () => reject(new Error('Failed to read file from device.'));
      reader.readAsDataURL(fileOrDataUrl);
    }
  });
}

// ============================================================================
// 2. BRAND DEFAULTS & INITIAL DATA
// ============================================================================

const DEFAULT_WHATSAPP = '919870556951';
const DEFAULT_INSTAGRAM = 'https://www.instagram.com/tim.bells/';

const INITIAL_CATEGORIES = [
  {
    id: 'Crochet Keychains',
    title: 'Crochet Keychains',
    shortDesc: 'Pocket-sized blooms, berries & sweet charms for everyday keys.',
    image: 'https://images.unsplash.com/photo-1615486511484-92e172cc4fe0?auto=format&fit=crop&w=900&q=80',
    visible: true
  },
  {
    id: 'Bag Charms',
    title: 'Bag Charms',
    shortDesc: 'Whimsical plush teddies, bows & botanical tassels for your totes.',
    image: 'https://images.unsplash.com/photo-1584917865442-de89df76afd3?auto=format&fit=crop&w=900&q=80',
    visible: true
  },
  {
    id: 'Crochet Bouquets',
    title: 'Crochet Bouquets',
    shortDesc: 'Everlasting hand-crocheted tulips, roses & sunflowers that never wilt.',
    image: 'https://images.unsplash.com/photo-1526047932273-341f2a7631f9?auto=format&fit=crop&w=900&q=80',
    visible: true
  },
  {
    id: 'Mufflers & Scarves',
    title: 'Mufflers & Scarves',
    shortDesc: 'Cloud-soft winter wraps hand-stitched in cozy merino & cotton blends.',
    image: 'https://images.unsplash.com/photo-1520903920243-00d872a2d1c9?auto=format&fit=crop&w=900&q=80',
    visible: true
  },
  {
    id: 'Beanies & Winterwear',
    title: 'Beanies & Winterwear',
    shortDesc: 'Snug ribbed beanies, ear-warmers & vintage-inspired winter knits.',
    image: 'https://images.unsplash.com/photo-1576871337632-b9aef4c17ab9?auto=format&fit=crop&w=900&q=80',
    visible: true
  },
  {
    id: 'Crochet Bags',
    title: 'Crochet Bags',
    shortDesc: 'Heirloom daisy granny-square totes, market bags & evening pouches.',
    image: 'https://images.unsplash.com/photo-1590874103328-eac38a683ce7?auto=format&fit=crop&w=900&q=80',
    visible: true
  },
  {
    id: 'Flower Accessories',
    title: 'Flower Accessories',
    shortDesc: 'Delicate hair clips, botanical bookmarks & cottagecore brooches.',
    image: 'https://images.unsplash.com/photo-1490750967868-88aa4486c946?auto=format&fit=crop&w=900&q=80',
    visible: true
  },
  {
    id: 'Custom Creations',
    title: 'Custom Creations',
    shortDesc: 'Bespoke keepsakes crafted around your colours, names & memories.',
    image: 'https://images.unsplash.com/photo-1606760227091-3dd870d97f1d?auto=format&fit=crop&w=900&q=80',
    visible: true
  }
];

const INITIAL_PRODUCTS = [
  {
    id: 'prod-1',
    sku: 'TMB-KC-001',
    name: 'Pastel Daisy Crochet Keychain',
    category: 'Crochet Keychains',
    price: 299,
    originalPrice: 399,
    description: 'Hand-crocheted double-sided daisy bloom crafted with 100% combed cotton yarn and finished with an antique gold lobster clasp. Lightweight, durable, and cheerful.',
    images: [
      'https://images.unsplash.com/photo-1615486511484-92e172cc4fe0?auto=format&fit=crop&w=900&q=80',
      'https://images.unsplash.com/photo-1490750967868-88aa4486c946?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Warm Ivory', 'Blush Pink', 'Butter Yellow', 'Lavender Mist'],
    stock: 18,
    prepTime: '2–3 days',
    customisable: true,
    bestseller: true,
    featured: true,
    status: 'published',
    active: true,
    seoTitle: 'Handmade Pastel Daisy Crochet Keychain | Timbells by Aastha Sharma',
    seoDescription: 'Shop hand-crocheted pastel daisy keychains in soft cotton yarn. Personalised colours available across India.'
  },
  {
    id: 'prod-2',
    sku: 'TMB-BQ-002',
    name: 'Everlasting Pastel Tulip Bouquet (5 Stems)',
    category: 'Crochet Bouquets',
    price: 899,
    originalPrice: 1099,
    description: 'Five plump, hand-shaped tulips with bendable wire stems and delicate leaves, wrapped in Korean floral kraft paper with a satin bow.',
    images: [
      'https://images.unsplash.com/photo-1526047932273-341f2a7631f9?auto=format&fit=crop&w=900&q=80',
      'https://images.unsplash.com/photo-1563241527-3004b7be0ffd?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Blush Pink', 'Warm Ivory', 'Dusty Rose', 'Lavender Mist'],
    stock: 9,
    prepTime: '3–5 days',
    customisable: true,
    bestseller: true,
    featured: true,
    status: 'published',
    active: true,
    seoTitle: 'Handmade Pastel Tulip Crochet Bouquet | Timbells',
    seoDescription: 'Forever hand-crocheted tulip bouquet wrapped in boutique paper with custom gift note.'
  },
  {
    id: 'prod-3',
    sku: 'TMB-BC-003',
    name: 'Cozy Cocoa Teddy Bear Bag Charm',
    category: 'Bag Charms',
    price: 449,
    originalPrice: 549,
    description: 'Amigurumi pocket teddy wearing a tiny pastel scarf, complete with braided cotton strap to loop onto your favourite tote or backpack.',
    images: [
      'https://images.unsplash.com/photo-1584917865442-de89df76afd3?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Dark Cocoa', 'Warm Beige', 'Blush Pink'],
    stock: 12,
    prepTime: '2–4 days',
    customisable: true,
    bestseller: true,
    featured: true,
    status: 'published',
    active: true,
    seoTitle: 'Handmade Crochet Teddy Bag Charm | Timbells by Aastha Sharma',
    seoDescription: 'Cute amigurumi crochet teddy bear bag charm handcrafted in soft yarn.'
  },
  {
    id: 'prod-4',
    sku: 'TMB-BQ-004',
    name: 'Golden Hour Sunflower Bouquet (3 Stems)',
    category: 'Crochet Bouquets',
    price: 749,
    originalPrice: 899,
    description: 'Radiant hand-stitched sunflowers with textured chocolate centers and lush sage leaves—a forever dose of sunshine for birthdays and graduations.',
    images: [
      'https://images.unsplash.com/photo-1597848212624-a19eb35e2651?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Butter Yellow', 'Sage Green', 'Warm Ivory'],
    stock: 11,
    prepTime: '3–4 days',
    customisable: true,
    bestseller: true,
    featured: true,
    status: 'published',
    active: true,
    seoTitle: 'Handmade Crochet Sunflower Bouquet Online | Timbells',
    seoDescription: 'Bright everlasting handmade crochet sunflower bouquet wrapped with love.'
  },
  {
    id: 'prod-5',
    sku: 'TMB-MF-005',
    name: 'Cloud-Soft Ruffle Edge Crochet Muffler',
    category: 'Mufflers & Scarves',
    price: 1299,
    originalPrice: 1599,
    description: 'Generously draped winter muffler crocheted in feather-soft anti-pilling yarn with scalloped shell borders for effortless warmth.',
    images: [
      'https://images.unsplash.com/photo-1520903920243-00d872a2d1c9?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Warm Ivory', 'Dusty Rose', 'Sage Green', 'Warm Beige'],
    stock: 6,
    prepTime: '5–7 days',
    customisable: true,
    bestseller: true,
    featured: true,
    status: 'published',
    active: true,
    seoTitle: 'Handmade Ruffle Crochet Muffler & Scarf | Timbells',
    seoDescription: 'Cozy hand-crocheted winter muffler in pastel shades across India.'
  },
  {
    id: 'prod-6',
    sku: 'TMB-BN-006',
    name: 'Cottagecore Ribbed Slouchy Beanie',
    category: 'Beanies & Winterwear',
    price: 799,
    originalPrice: 949,
    description: 'Snug ribbed crochet beanie topped with a delicate detachable daisy appliqué. Breathable, stretchy, and gentle on hair.',
    images: [
      'https://images.unsplash.com/photo-1576871337632-b9aef4c17ab9?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Blush Pink', 'Warm Beige', 'Dark Cocoa', 'Sage Green'],
    stock: 8,
    prepTime: '3–5 days',
    customisable: true,
    bestseller: true,
    featured: true,
    status: 'published',
    active: true,
    seoTitle: 'Handmade Crochet Ribbed Beanie for Women | Timbells',
    seoDescription: 'Warm and aesthetic hand-crocheted winter beanie with floral detail.'
  },
  {
    id: 'prod-7',
    sku: 'TMB-BC-007',
    name: 'Wildflower & Strawberry Tote Charm',
    category: 'Bag Charms',
    price: 379,
    originalPrice: 459,
    description: 'Dainty hanging vine featuring plump crochet strawberries and miniature white blossoms to brighten everyday handbags.',
    images: [
      'https://images.unsplash.com/photo-1490750967868-88aa4486c946?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Dusty Rose', 'Sage Green', 'Warm Ivory'],
    stock: 15,
    prepTime: '2–3 days',
    customisable: true,
    bestseller: true,
    featured: true,
    status: 'published',
    active: true,
    seoTitle: 'Strawberry & Flower Crochet Bag Charm | Timbells',
    seoDescription: 'Handcrafted strawberry and wildflower bag charm accessory.'
  },
  {
    id: 'prod-8',
    sku: 'TMB-BG-008',
    name: 'Meadow Daisy Granny-Square Shoulder Bag',
    category: 'Crochet Bags',
    price: 1699,
    originalPrice: 1999,
    description: 'Sixteen hand-joined daisy granny squares lined with soft cotton fabric and sturdy braided straps for books, essentials, and café mornings.',
    images: [
      'https://images.unsplash.com/photo-1590874103328-eac38a683ce7?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Warm Ivory', 'Sage Green', 'Blush Pink'],
    stock: 5,
    prepTime: '6–8 days',
    customisable: true,
    bestseller: false,
    featured: true,
    status: 'published',
    active: true,
    seoTitle: 'Handmade Daisy Granny Square Crochet Tote Bag | Timbells',
    seoDescription: 'Lined hand-crocheted daisy granny square shoulder bag made to order.'
  },
  {
    id: 'prod-9',
    sku: 'TMB-FA-009',
    name: 'Forget-Me-Not Crochet Hair Clip Duo',
    category: 'Flower Accessories',
    price: 249,
    originalPrice: 299,
    description: 'Pair of fabric-wrapped alligator clips adorned with tiny five-petal forget-me-not blooms and pearl centers.',
    images: [
      'https://images.unsplash.com/photo-1490750967868-88aa4486c946?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Blush Pink', 'Lavender Mist', 'Butter Yellow'],
    stock: 22,
    prepTime: '1–2 days',
    customisable: true,
    bestseller: false,
    featured: false,
    status: 'published',
    active: true,
    seoTitle: 'Handmade Crochet Flower Hair Clips | Timbells',
    seoDescription: 'Delicate pastel crochet flower hair clips for women and girls.'
  },
  {
    id: 'prod-10',
    sku: 'TMB-KC-010',
    name: 'Mini Lavender Sprig & Heart Keyring',
    category: 'Crochet Keychains',
    price: 329,
    originalPrice: 399,
    description: 'A calming sprig of French lavender paired with a puffy crochet heart, lightly scented and gift-ready.',
    images: [
      'https://images.unsplash.com/photo-1615486511484-92e172cc4fe0?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Lavender Mist', 'Dusty Rose', 'Sage Green'],
    stock: 14,
    prepTime: '2–3 days',
    customisable: true,
    bestseller: false,
    featured: false,
    status: 'published',
    active: true,
    seoTitle: 'Crochet Lavender & Heart Keychain | Timbells',
    seoDescription: 'Handcrafted lavender sprig crochet keyring gift.'
  },
  {
    id: 'prod-11',
    sku: 'TMB-FA-011',
    name: 'Pressed-Look Crochet Rose Bookmark',
    category: 'Flower Accessories',
    price: 279,
    originalPrice: 349,
    description: 'Slender sage-green vine bookmark crowned with a dimensional dusty-rose bloom that peeks gracefully above your novel.',
    images: [
      'https://images.unsplash.com/photo-1526047932273-341f2a7631f9?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Dusty Rose', 'Blush Pink', 'Butter Yellow'],
    stock: 19,
    prepTime: '2 days',
    customisable: true,
    bestseller: false,
    featured: false,
    status: 'published',
    active: true,
    seoTitle: 'Handmade Crochet Rose Flower Bookmark | Timbells',
    seoDescription: 'Aesthetic hand-crocheted flower bookmark for book lovers.'
  },
  {
    id: 'prod-12',
    sku: 'TMB-CC-012',
    name: 'Signature Bespoke Celebration Bouquet (7–9 Stems)',
    category: 'Custom Creations',
    price: 2199,
    originalPrice: 2599,
    description: 'A lush, heirloom arrangement combining roses, lilies, tulips, lavender sprigs, and baby’s breath in your custom colour palette. Includes personalised keepsake tag.',
    images: [
      'https://images.unsplash.com/photo-1526047932273-341f2a7631f9?auto=format&fit=crop&w=900&q=80',
      'https://images.unsplash.com/photo-1597848212624-a19eb35e2651?auto=format&fit=crop&w=900&q=80'
    ],
    colors: ['Blush Pink', 'Warm Ivory', 'Dusty Rose', 'Sage Green', 'Lavender Mist'],
    stock: 4,
    prepTime: '7–10 days',
    customisable: true,
    bestseller: true,
    featured: true,
    status: 'published',
    active: true,
    seoTitle: 'Custom Handmade Crochet Flower Bouquet Gift | Timbells',
    seoDescription: 'Order a bespoke handmade crochet bouquet tailored to your occasion and colours.'
  }
];

const COLOR_SWATCHES = {
  'Warm Ivory': '#FFF9F2',
  'Blush Pink': '#F5DDE0',
  'Dusty Rose': '#C88F9B',
  'Sage Green': '#A8B5A0',
  'Warm Beige': '#E9DCCB',
  'Dark Cocoa': '#463832',
  'Butter Yellow': '#F6E29F',
  'Lavender Mist': '#D8CFE8'
};

const ORDER_STAGES = [
  'Order received',
  'Order confirmed',
  'Being handmade',
  'Ready to dispatch',
  'Shipped',
  'Delivered'
];

const INITIAL_ORDERS = [
  {
    id: 'TMB-1042',
    customerName: 'Ananya Verma',
    mobile: '+91 98112 34510',
    email: 'ananya.v@example.com',
    address: 'B-42, Greater Kailash Part 1',
    city: 'New Delhi',
    state: 'Delhi',
    pinCode: '110048',
    items: [
      { name: 'Everlasting Pastel Tulip Bouquet (5 Stems)', color: 'Blush Pink', qty: 1, price: 899 },
      { name: 'Pastel Daisy Crochet Keychain', color: 'Butter Yellow', qty: 1, price: 299 }
    ],
    total: 1198,
    status: 'Being handmade',
    trackingId: 'Pending dispatch',
    date: '2026-12-06',
    notes: 'Please include a birthday note for Riya!'
  },
  {
    id: 'TMB-1043',
    customerName: 'Meera Nair',
    mobile: '+91 99201 88421',
    email: 'meera.nair@example.com',
    address: '402 Palm Grove, Bandra West',
    city: 'Mumbai',
    state: 'Maharashtra',
    pinCode: '400050',
    items: [
      { name: 'Meadow Daisy Granny-Square Shoulder Bag', color: 'Warm Ivory', qty: 1, price: 1699 }
    ],
    total: 1699,
    status: 'Shipped',
    trackingId: 'DTDC-99481204IN',
    date: '2026-12-03',
    notes: ''
  }
];

const INITIAL_CUSTOM_ENQUIRIES = [
  {
    id: 'CST-209',
    customerName: 'Kavya Malhotra',
    whatsapp: '+91 98188 77210',
    email: 'kavya.m@example.com',
    productType: 'Custom flower bouquets',
    colors: 'Dusty Rose, Warm Ivory & Sage',
    quantity: '1 Bouquet (9 stems)',
    budget: '₹1,500 – ₹2,500',
    deliveryDate: '2026-12-20',
    description: 'Anniversary bouquet with 4 roses, 3 tulips, and 2 eucalyptus stems with initials K & R on a tag.',
    referenceImage: '',
    status: 'In Discussion',
    date: '2026-12-07'
  }
];

const INITIAL_INSTAGRAM_POSTS = [
  {
    id: 'ig-1',
    title: 'Packing a 7-stem Pastel Tulip Bouquet ♡',
    caption: 'Every petal shaped by hand and wrapped in crisp floral tissue for a birthday surprise.',
    thumbnail: 'https://images.unsplash.com/photo-1526047932273-341f2a7631f9?auto=format&fit=crop&w=800&q=80',
    reelUrl: 'https://www.instagram.com/tim.bells/',
    embedUrl: '',
    isReel: true,
    likes: '1.4k',
    featured: true,
    active: true
  },
  {
    id: 'ig-2',
    title: 'Stitching mini daisy keychains in morning sun',
    caption: '100% combed cotton yarn in butter yellow and warm ivory.',
    thumbnail: 'https://images.unsplash.com/photo-1615486511484-92e172cc4fe0?auto=format&fit=crop&w=800&q=80',
    reelUrl: 'https://www.instagram.com/tim.bells/',
    embedUrl: '',
    isReel: true,
    likes: '980',
    featured: true,
    active: true
  },
  {
    id: 'ig-3',
    title: 'Cozy cocoa teddy bag charms ready for adoption',
    caption: 'Which scarf colour would you pick for your little bear?',
    thumbnail: 'https://images.unsplash.com/photo-1584917865442-de89df76afd3?auto=format&fit=crop&w=800&q=80',
    reelUrl: 'https://www.instagram.com/tim.bells/',
    embedUrl: '',
    isReel: true,
    likes: '2.1k',
    featured: true,
    active: true
  },
  {
    id: 'ig-4',
    title: 'Golden hour sunflowers that never wilt',
    caption: 'Handmade with patience, wire-stemmed so you can style them in any vase.',
    thumbnail: 'https://images.unsplash.com/photo-1597848212624-a19eb35e2651?auto=format&fit=crop&w=800&q=80',
    reelUrl: 'https://www.instagram.com/tim.bells/',
    embedUrl: '',
    isReel: false,
    likes: '1.1k',
    featured: true,
    active: true
  },
  {
    id: 'ig-5',
    title: 'Behind the hook: fresh pastel yarn restock',
    caption: 'Soft blush, sage, and warm beige spools lined up for this week’s custom orders.',
    thumbnail: 'https://images.unsplash.com/photo-1606760227091-3dd870d97f1d?auto=format&fit=crop&w=800&q=80',
    reelUrl: 'https://www.instagram.com/tim.bells/',
    embedUrl: '',
    isReel: true,
    likes: '1.7k',
    featured: true,
    active: true
  },
  {
    id: 'ig-6',
    title: 'Granny square daisy tote assembly day',
    caption: 'Sixteen squares joined stitch by stitch into an everyday heirloom bag.',
    thumbnail: 'https://images.unsplash.com/photo-1590874103328-eac38a683ce7?auto=format&fit=crop&w=800&q=80',
    reelUrl: 'https://www.instagram.com/tim.bells/',
    embedUrl: '',
    isReel: true,
    likes: '1.3k',
    featured: true,
    active: true
  }
];

const INITIAL_REVIEWS = [
  {
    id: 'rev-1',
    productId: 'prod-2',
    productName: 'Everlasting Pastel Tulip Bouquet (5 Stems)',
    customerName: 'Sneha Kapoor',
    rating: 5,
    comment: 'Gifted the pastel tulip bouquet to my sister and she literally teared up! The neatness of every stitch and the packaging felt like an international boutique.',
    date: '2026-11-28',
    approved: true
  },
  {
    id: 'rev-2',
    productId: 'prod-3',
    productName: 'Cozy Cocoa Teddy Bear Bag Charm',
    customerName: 'Ritika Joshi',
    rating: 5,
    comment: 'My teddy charm has been on my college tote for three months and still looks brand new. So soft and adorable!',
    date: '2026-12-01',
    approved: true
  }
];

const INITIAL_SITE_CONFIG = {
  brandName: 'TIMBELLS',
  brandSubtitle: 'BY AASTHA SHARMA',
  logoImage: '',
  footerLogoImage: '',
  whatsappNumber: '919870556951',
  whatsappDisplay: '+91 9870556951',
  instagramUrl: 'https://www.instagram.com/tim.bells/',
  instagramHandle: '@tim.bells',
  contactEmail: 'hello@timbells.in',
  studioLocation: 'Delhi NCR, India • Shipping Pan-India',
  currency: 'INR',

  announcementEnabled: true,
  announcementBg: '#463832',
  announcementText: '#FFF9F2',
  announcements: [
    'Handmade with love, just for you ♡',
    'Custom crochet orders now open!',
    'Every stitch tells a story.'
  ],

  heroEnabled: true,
  heroHeadline: 'Little Things,\nHandmade with Love.',
  heroSubheading: 'Thoughtfully crocheted, beautifully made, and created to bring a little happiness into your everyday.',
  heroPrimaryBtnText: 'Explore Collection',
  heroPrimaryBtnDest: 'shop',
  heroSecondaryBtnText: 'Create Something Custom',
  heroSecondaryBtnDest: 'custom',
  heroImage: 'https://images.unsplash.com/photo-1526047932273-341f2a7631f9?auto=format&fit=crop&w=1200&q=85',
  heroMobileImage: 'https://images.unsplash.com/photo-1526047932273-341f2a7631f9?auto=format&fit=crop&w=800&q=85',
  heroImagePosition: 'center center',
  heroHeight: 'medium',

  categoriesEnabled: true,
  categoriesHeading: 'Crafted for Every Little Moment',
  categoriesSubheading: 'From pocket-sized daisy charms to forever bouquets that never fade, explore each handmade chapter.',

  featuredSectionEnabled: true,
  featuredSectionHeading: 'Timbells Bestsellers',
  featuredProductCount: 8,

  storyEnabled: true,
  storyHeadline: 'Not Just Crochet. A Little Piece of Love.',
  storyBody: 'At Timbells, every creation begins with a little yarn, a lot of patience, and endless love. Each piece is thoughtfully handmade by Aastha, making every creation special, personal, and one of a kind.',
  storyBtnText: 'Read Aastha’s Full Story',
  storyImage: 'https://images.unsplash.com/photo-1606760227091-3dd870d97f1d?auto=format&fit=crop&w=1000&q=85',

  instagramEnabled: true,
  instagramHeading: 'Little Moments from Instagram ♡',
  instagramSubheading: 'Behind every stitch is a little story. Follow along!',

  promoBanners: [
    {
      id: 'banner-1',
      enabled: true,
      heading: 'Festive & Birthday Bouquet Pre-Orders',
      text: 'Add a complimentary handwritten keepsake card & satin ribbon wrap on every bouquet order.',
      buttonText: 'Shop Forever Bouquets',
      destination: 'Crochet Bouquets',
      image: 'https://images.unsplash.com/photo-1563241527-3004b7be0ffd?auto=format&fit=crop&w=1200&q=80'
    }
  ],

  footerDescription: 'Slow-crafted crochet bouquets, keepsake charms, and cozy heirloom accessories handmade stitch-by-stitch in India.',
  shippingFlatFee: 79,
  freeShippingThreshold: 999,
  defaultPrepNote: '2–5 business days handcrafted preparation',
  privacyPolicy: 'Timbells by Aastha Sharma respects your privacy. Customer names, phone numbers, and delivery addresses collected during checkout or custom order enquiries are used solely to handcraft and ship your orders and communicate via WhatsApp or email.',
  termsPolicy: 'Every creation is 100% handmade to order. Slight variations in flower petal curvature, yarn dye lots, or stitch tension are natural hallmarks of authentic hand-crocheted artistry.',
  shippingPolicy: 'Ready-to-ship items dispatch within 2–3 business days. Made-to-order bouquets and custom creations take 3–8 days depending on complexity. Orders are shipped across India via trusted courier partners.',
  returnPolicy: 'Orders may be cancelled within 12 hours of placement before yarn work begins. Because custom and personalised items are handcrafted uniquely for you, returns are accepted only in the rare event of transit damage reported within 24 hours of delivery.',
  seoDefaultTitle: 'Timbells by Aastha Sharma | Handmade Crochet Gifts & Accessories',
  seoDefaultDescription: 'Shop handmade crochet bouquets, keychains, bag charms, mufflers & custom crochet gifts crafted with love by Aastha Sharma.',

  firebaseDatabaseUrl: 'https://timbells-store-default-rtdb.asia-southeast1.firebasedatabase.app/',
  autoCloudSync: true
};

const buildWhatsAppUrl = (message, phone = DEFAULT_WHATSAPP) => {
  const cleanPhone = String(phone || DEFAULT_WHATSAPP).replace(/\D/g, '') || DEFAULT_WHATSAPP;
  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
};

const formatINR = (num) => {
  return `₹${Number(num || 0).toLocaleString('en-IN')}`;
};

// ============================================================================
// 3. REUSABLE DEVICE IMAGE UPLOADER WITH CROP, REPOSITION & COMPRESSION
// ============================================================================

function DeviceImageUploader({
  label = 'Upload Image from Device',
  helperText = 'Tap to choose from phone gallery / laptop, or drag & drop (JPG, PNG, WEBP, AVIF)',
  value = '',
  onChange,
  multiple = false,
  aspectPreset = 'free',
  onMediaSaved
}) {
  const fileInputRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [cropState, setCropState] = useState(null);

  const aspectMap = {
    free: null,
    square: 1,
    portrait: 4 / 5,
    hero: 16 / 9
  };

  const handleFilesSelected = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) {
      setError('Please select a valid image file (JPG, PNG, WEBP, or AVIF).');
      return;
    }

    setError('');
    setUploading(true);
    setProgress(18);

    try {
      const processedUrls = [];
      for (let i = 0; i < files.length; i++) {
        setProgress(Math.min(85, 25 + Math.round(((i + 0.5) / files.length) * 60)));
        const result = await processAndCompressImage(files[i], {
          maxWidth: 1400,
          maxHeight: 1400,
          quality: 0.85
        });
        processedUrls.push(result.dataUrl);

        const mediaRecord = {
          id: `media-${Date.now()}-${i}`,
          name: files[i].name,
          dataUrl: result.dataUrl,
          sizeKB: result.sizeKB,
          width: result.width,
          height: result.height,
          createdAt: new Date().toISOString().slice(0, 10)
        };
        await StorageService.saveMedia(mediaRecord);
        if (onMediaSaved) onMediaSaved(mediaRecord);
      }

      setProgress(100);

      if (multiple) {
        const currentArr = Array.isArray(value) ? value : value ? [value] : [];
        onChange([...currentArr, ...processedUrls]);
      } else {
        onChange(processedUrls[0]);
      }
    } catch (err) {
      setError(err?.message || 'Image upload failed. Please try another photo.');
    } finally {
      setTimeout(() => {
        setUploading(false);
        setProgress(0);
      }, 350);
    }
  };

  const applyCrop = async () => {
    if (!cropState) return;
    setUploading(true);
    try {
      const cropped = await processAndCompressImage(cropState.src, {
        maxWidth: 1400,
        maxHeight: 1400,
        quality: 0.86,
        crop: {
          zoom: cropState.zoom,
          offsetX: cropState.offsetX,
          offsetY: cropState.offsetY,
          aspectRatio: cropState.aspect
        }
      });

      if (multiple && Array.isArray(value)) {
        const next = [...value];
        next[cropState.targetIdx] = cropped.dataUrl;
        onChange(next);
      } else {
        onChange(cropped.dataUrl);
      }
      setCropState(null);
    } catch {
      setError('Could not crop image.');
    } finally {
      setUploading(false);
    }
  };

  const imagesList = multiple
    ? Array.isArray(value) ? value : value ? [value] : []
    : value ? [value] : [];

  return (
    <div className="space-y-3">
      {label && (
        <label className="block text-xs font-semibold uppercase tracking-wider text-[#463832]">
          {label}
        </label>
      )}

      <div
        onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          handleFilesSelected(e.dataTransfer.files);
        }}
        onClick={() => fileInputRef.current?.click()}
        className={`cursor-pointer rounded-2xl border-2 border-dashed p-5 text-center transition-all ${
          isDragging
            ? 'border-[#C88F9B] bg-[#F5DDE0]/40 scale-[1.01]'
            : 'border-[#C88F9B]/60 bg-[#FFF9F2] hover:bg-[#F5DDE0]/25'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/jpg,image/png,image/webp,image/avif,image/*"
          multiple={multiple}
          onChange={(e) => {
            handleFilesSelected(e.target.files);
            e.target.value = '';
          }}
          className="hidden"
        />

        <div className="w-11 h-11 rounded-full bg-[#F5DDE0]/80 text-[#463832] mx-auto flex items-center justify-center mb-2">
          <Camera className="w-5 h-5 text-[#C88F9B]" />
        </div>
        <p className="text-xs sm:text-sm font-semibold text-[#463832]">
          {multiple ? 'Choose Photos from Device / Gallery' : imagesList.length > 0 ? 'Replace Photo from Device' : 'Choose Photo from Device / Gallery'}
        </p>
        <p className="text-[11px] text-[#463832]/65 mt-1">{helperText}</p>
      </div>

      {uploading && (
        <div className="space-y-1">
          <div className="flex justify-between text-[11px] font-semibold text-[#C88F9B]">
            <span>Optimising & saving image permanently...</span>
            <span>{progress}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-[#E9DCCB] overflow-hidden">
            <div className="h-full bg-[#C88F9B] transition-all duration-200" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {imagesList.length > 0 && (
        <div className={`grid gap-3 ${multiple ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-1'}`}>
          {imagesList.map((src, idx) => (
            <div key={`${idx}-${src.slice(0, 24)}`} className="group relative rounded-2xl overflow-hidden border border-[#E9DCCB] bg-white shadow-xs">
              <div className="aspect-[4/3] bg-[#E9DCCB]/25">
                <img src={src} alt={`Preview ${idx + 1}`} className="w-full h-full object-cover" />
              </div>

              {multiple && idx === 0 && (
                <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[#463832] text-[#FFF9F2] text-[10px] font-semibold">
                  Cover
                </span>
              )}

              <div className="p-2 bg-white flex flex-wrap items-center justify-between gap-1.5 border-t border-[#E9DCCB]/60">
                <button
                  type="button"
                  onClick={() =>
                    setCropState({
                      src,
                      targetIdx: idx,
                      zoom: 1,
                      offsetX: 0,
                      offsetY: 0,
                      aspect: aspectMap[aspectPreset] ?? null
                    })
                  }
                  className="px-2.5 py-1 rounded-full bg-[#FFF9F2] hover:bg-[#F5DDE0]/60 border border-[#E9DCCB] text-[11px] font-semibold flex items-center gap-1"
                >
                  <Crop className="w-3 h-3 text-[#C88F9B]" /> Crop
                </button>

                {multiple && imagesList.length > 1 && (
                  <div className="flex items-center gap-1">
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = [...imagesList];
                          [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                          onChange(next);
                        }}
                        className="p-1 rounded-full hover:bg-[#F5DDE0]/50"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {idx < imagesList.length - 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = [...imagesList];
                          [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                          onChange(next);
                        }}
                        className="p-1 rounded-full hover:bg-[#F5DDE0]/50"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    if (multiple) onChange(imagesList.filter((_, i) => i !== idx));
                    else onChange('');
                  }}
                  className="px-2.5 py-1 rounded-full bg-red-50 hover:bg-red-100 text-red-600 text-[11px] font-semibold flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" /> Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {cropState && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-[#463832]/65 backdrop-blur-xs" onClick={() => setCropState(null)} />
          <div className="relative bg-[#FFF9F2] w-full max-w-lg rounded-3xl border border-[#E9DCCB] p-6 z-10 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h4 className="font-serif-editorial text-2xl font-semibold">Crop & Reposition Photo</h4>
              <button type="button" onClick={() => setCropState(null)} className="p-1.5 rounded-full hover:bg-[#F5DDE0]/50">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              {[
                { label: 'Original / Free', val: null },
                { label: '1:1 Square', val: 1 },
                { label: '4:5 Product', val: 4 / 5 },
                { label: '16:9 Banner', val: 16 / 9 }
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setCropState({ ...cropState, aspect: preset.val })}
                  className={`px-3 py-1.5 rounded-full font-semibold border ${
                    cropState.aspect === preset.val
                      ? 'bg-[#463832] text-[#FFF9F2] border-[#463832]'
                      : 'bg-white border-[#E9DCCB]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="w-full h-64 rounded-2xl overflow-hidden bg-[#463832]/10 border border-[#E9DCCB] flex items-center justify-center relative">
              <img
                src={cropState.src}
                alt="Crop preview"
                style={{
                  transform: `scale(${cropState.zoom}) translate(${cropState.offsetX * 0.4}%, ${cropState.offsetY * 0.4}%)`,
                  aspectRatio: cropState.aspect ? `${cropState.aspect}` : 'auto'
                }}
                className="max-h-full max-w-full object-cover transition-transform duration-100 rounded-lg shadow-sm"
              />
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="flex justify-between font-semibold mb-1">
                  <span>Zoom ({cropState.zoom.toFixed(1)}x)</span>
                </div>
                <input
                  type="range"
                  min="1"
                  max="2.5"
                  step="0.05"
                  value={cropState.zoom}
                  onChange={(e) => setCropState({ ...cropState, zoom: Number(e.target.value) })}
                  className="w-full accent-[#C88F9B]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className="font-semibold block mb-1">Horizontal Position</span>
                  <input
                    type="range"
                    min="-100"
                    max="100"
                    value={cropState.offsetX}
                    onChange={(e) => setCropState({ ...cropState, offsetX: Number(e.target.value) })}
                    className="w-full accent-[#C88F9B]"
                  />
                </div>
                <div>
                  <span className="font-semibold block mb-1">Vertical Position</span>
                  <input
                    type="range"
                    min="-100"
                    max="100"
                    value={cropState.offsetY}
                    onChange={(e) => setCropState({ ...cropState, offsetY: Number(e.target.value) })}
                    className="w-full accent-[#C88F9B]"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCropState(null)} className="px-5 py-2.5 rounded-full border border-[#E9DCCB] text-xs font-semibold">
                Cancel
              </button>
              <button type="button" onClick={applyCrop} className="px-6 py-2.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold">
                Apply & Save Crop
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 4. MAIN APPLICATION COMPONENT (INDEXEDDB + FIREBASE CLOUD SYNC)
// ============================================================================

export default function App() {
  const [hydrated, setHydrated] = useState(false);

  const [products, setProducts] = useState(INITIAL_PRODUCTS);
  const [categories, setCategories] = useState(INITIAL_CATEGORIES);
  const [orders, setOrders] = useState(INITIAL_ORDERS);
  const [customEnquiries, setCustomEnquiries] = useState(INITIAL_CUSTOM_ENQUIRIES);
  const [instagramPosts, setInstagramPosts] = useState(INITIAL_INSTAGRAM_POSTS);
  const [reviews, setReviews] = useState(INITIAL_REVIEWS);
  const [publishedConfig, setPublishedConfig] = useState(INITIAL_SITE_CONFIG);
  const [draftConfig, setDraftConfig] = useState(INITIAL_SITE_CONFIG);
  const [mediaLibrary, setMediaLibrary] = useState([]);
  const [adminCredentials, setAdminCredentials] = useState(DEFAULT_ADMIN_CREDS);
  const [customers, setCustomers] = useState({});
  const [currentCustomerId, setCurrentCustomerId] = useState(null);
  const [cloudSyncStatus, setCloudSyncStatus] = useState('local');
  const [cloudSyncError, setCloudSyncError] = useState('');
  const skipAutoSyncRef = useRef(true);

  const [cart, setCart] = useState([]);
  const [wishlist, setWishlist] = useState(['prod-2', 'prod-3']);
  const [recentlyViewed, setRecentlyViewed] = useState(['prod-1', 'prod-2', 'prod-4']);

  const applyCloudSnapshot = (cloudData) => {
    if (!cloudData || typeof cloudData !== 'object') return;
    skipAutoSyncRef.current = true;
    if (Array.isArray(cloudData.products)) setProducts(cloudData.products);
    if (Array.isArray(cloudData.categories)) setCategories(cloudData.categories);
    if (Array.isArray(cloudData.orders)) setOrders(cloudData.orders);
    if (Array.isArray(cloudData.customEnquiries)) setCustomEnquiries(cloudData.customEnquiries);
    if (Array.isArray(cloudData.instagramPosts)) setInstagramPosts(cloudData.instagramPosts);
    if (Array.isArray(cloudData.reviews)) setReviews(cloudData.reviews);
    if (cloudData.customers && typeof cloudData.customers === 'object') {
      setCustomers(cloudData.customers);
    }
    if (cloudData.publishedConfig) {
      const cloudCfg = { ...INITIAL_SITE_CONFIG, ...cloudData.publishedConfig };
      setPublishedConfig(cloudCfg);
      setDraftConfig(cloudCfg);
    }
    if (cloudData.adminCredentials?.email && cloudData.adminCredentials?.password) {
      setAdminCredentials(cloudData.adminCredentials);
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      const [
        savedProducts,
        savedCategories,
        savedOrders,
        savedCustom,
        savedIg,
        savedReviews,
        savedPublished,
        savedDraft,
        savedCart,
        savedWishlist,
        savedMedia,
        savedAdminCreds,
        savedCustomers,
        savedCustomerId
      ] = await Promise.all([
        StorageService.getState('products', INITIAL_PRODUCTS),
        StorageService.getState('categories', INITIAL_CATEGORIES),
        StorageService.getState('orders', INITIAL_ORDERS),
        StorageService.getState('customEnquiries', INITIAL_CUSTOM_ENQUIRIES),
        StorageService.getState('instagramPosts', INITIAL_INSTAGRAM_POSTS),
        StorageService.getState('reviews', INITIAL_REVIEWS),
        StorageService.getState('publishedConfig', INITIAL_SITE_CONFIG),
        StorageService.getState('draftConfig', null),
        StorageService.getState('cart', []),
        StorageService.getState('wishlist', ['prod-2', 'prod-3']),
        StorageService.getAllMedia(),
        StorageService.getState('adminCredentials', DEFAULT_ADMIN_CREDS),
        StorageService.getState('customers', {}),
        StorageService.getState('currentCustomerId', null)
      ]);

      if (!active) return;

      const mergedPublished = { ...INITIAL_SITE_CONFIG, ...savedPublished };
      if (!mergedPublished.firebaseDatabaseUrl) {
        mergedPublished.firebaseDatabaseUrl = INITIAL_SITE_CONFIG.firebaseDatabaseUrl;
      }
      setProducts(savedProducts);
      setCategories(savedCategories);
      setOrders(savedOrders);
      setCustomEnquiries(savedCustom);
      setInstagramPosts(savedIg);
      setReviews(savedReviews);
      setPublishedConfig(mergedPublished);
      setDraftConfig(savedDraft ? { ...INITIAL_SITE_CONFIG, ...savedDraft } : mergedPublished);
      setCart(savedCart);
      setWishlist(savedWishlist);
      setMediaLibrary(savedMedia);
      setAdminCredentials(savedAdminCreds || DEFAULT_ADMIN_CREDS);
      setCustomers(savedCustomers || {});
      setCurrentCustomerId(savedCustomerId || null);

      if (isFirebaseAuthConfigured()) {
        setCloudSyncStatus('syncing');
        try {
          const pullResult = await pullPublicStore();
          if (active) {
            if (pullResult.ok && pullResult.data && Object.keys(pullResult.data).length > 0) {
              applyCloudSnapshot(pullResult.data);
              setCloudSyncStatus('synced');
              setCloudSyncError('');
            } else {
              setCloudSyncStatus('empty');
              setCloudSyncError('Firebase is connected, but no store data has been pushed yet.');
            }
          }
        } catch (err) {
          if (active) {
            setCloudSyncStatus('error');
            setCloudSyncError(err?.message || 'Unable to reach Firebase Realtime Database.');
          }
        }
      } else if (mergedPublished.firebaseDatabaseUrl) {
        setCloudSyncStatus('syncing');
        const pullResult = await CloudSyncService.pullStoreFromFirebase(mergedPublished.firebaseDatabaseUrl);
        if (active) {
          if (!pullResult.ok) {
            setCloudSyncStatus('error');
            setCloudSyncError(pullResult.error || 'Unable to reach Firebase Realtime Database.');
          } else if (pullResult.data) {
            applyCloudSnapshot(pullResult.data);
            setCloudSyncStatus('synced');
            setCloudSyncError('');
          } else {
            setCloudSyncStatus('empty');
            setCloudSyncError('Firebase is connected, but no store data has been pushed yet.');
          }
        }
      }

      setHydrated(true);
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => { if (hydrated) StorageService.setState('products', products); }, [products, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('categories', categories); }, [categories, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('orders', orders); }, [orders, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('customEnquiries', customEnquiries); }, [customEnquiries, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('instagramPosts', instagramPosts); }, [instagramPosts, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('reviews', reviews); }, [reviews, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('publishedConfig', publishedConfig); }, [publishedConfig, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('draftConfig', draftConfig); }, [draftConfig, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('cart', cart); }, [cart, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('wishlist', wishlist); }, [wishlist, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('adminCredentials', adminCredentials); }, [adminCredentials, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('customers', customers); }, [customers, hydrated]);
  useEffect(() => { if (hydrated) StorageService.setState('currentCustomerId', currentCustomerId); }, [currentCustomerId, hydrated]);

  const syncNowToCloud = async (overrideData = {}, { full = false } = {}) => {
    if (isFirebaseAuthConfigured()) {
      try {
        setCloudSyncStatus('syncing');
        setCloudSyncError('');
        const hasOverrides = Object.keys(overrideData).length > 0;
        const payload = (full || !hasOverrides)
          ? {
              products: overrideData.products ?? products,
              categories: overrideData.categories ?? categories,
              orders: overrideData.orders ?? orders,
              customEnquiries: overrideData.customEnquiries ?? customEnquiries,
              instagramPosts: overrideData.instagramPosts ?? instagramPosts,
              reviews: overrideData.reviews ?? reviews,
              publishedConfig: overrideData.publishedConfig ?? publishedConfig
            }
          : overrideData;
        await pushAdminStoreToFirebase(payload);
        setCloudSyncStatus('synced');
        return { ok: true };
      } catch (err) {
        setCloudSyncStatus('error');
        setCloudSyncError(err.message);
        return { ok: false, error: err.message };
      }
    }

    const dbUrl = overrideData.publishedConfig?.firebaseDatabaseUrl ?? publishedConfig.firebaseDatabaseUrl;
    if (!dbUrl) return { ok: false, error: 'Add your Firebase Realtime Database URL in Website Settings first.' };
    try {
      setCloudSyncStatus('syncing');
      setCloudSyncError('');
      const hasOverrides = Object.keys(overrideData).length > 0;
      const payload = (full || !hasOverrides)
        ? {
            products: overrideData.products ?? products,
            categories: overrideData.categories ?? categories,
            orders: overrideData.orders ?? orders,
            customEnquiries: overrideData.customEnquiries ?? customEnquiries,
            instagramPosts: overrideData.instagramPosts ?? instagramPosts,
            reviews: overrideData.reviews ?? reviews,
            publishedConfig: overrideData.publishedConfig ?? publishedConfig,
            adminCredentials: overrideData.adminCredentials ?? adminCredentials,
            customers: overrideData.customers ?? customers
          }
        : overrideData;
      await CloudSyncService.pushStoreToFirebase(dbUrl, payload, { replaceAll: full });
      setCloudSyncStatus('synced');
      return { ok: true };
    } catch (err) {
      setCloudSyncStatus('error');
      setCloudSyncError(err.message);
      return { ok: false, error: err.message };
    }
  };

  const pullLatestFromCloud = async (customUrl) => {
    if (isFirebaseAuthConfigured()) {
      setCloudSyncStatus('syncing');
      try {
        const pubRes = await pullPublicStore();
        let hasData = Boolean(pubRes.data && Object.keys(pubRes.data).length > 0);
        if (hasData) applyCloudSnapshot(pubRes.data);
        if (isAdminAuthenticated) {
          const admRes = await pullAdminStore();
          if (admRes.ok) {
            skipAutoSyncRef.current = true;
            setOrders(admRes.orders || []);
            setCustomEnquiries(admRes.customEnquiries || []);
            if (admRes.customers) setCustomers(admRes.customers);
            hasData = true;
          }
        }
        setCloudSyncStatus(hasData ? 'synced' : 'empty');
        setCloudSyncError(hasData ? '' : 'Firebase is connected, but no store data has been pushed yet.');
        return { ok: true, hasData };
      } catch (err) {
        setCloudSyncStatus('error');
        setCloudSyncError(err.message);
        return { ok: false, error: err.message };
      }
    }

    const dbUrl = customUrl || publishedConfig.firebaseDatabaseUrl;
    if (!dbUrl) return { ok: false, error: 'Missing Firebase Realtime Database URL.' };
    setCloudSyncStatus('syncing');
    const pullResult = await CloudSyncService.pullStoreFromFirebase(dbUrl);
    if (!pullResult.ok) {
      setCloudSyncStatus('error');
      setCloudSyncError(pullResult.error);
      return { ok: false, error: pullResult.error };
    }
    if (pullResult.data) {
      applyCloudSnapshot(pullResult.data);
      setCloudSyncStatus('synced');
      setCloudSyncError('');
      return { ok: true, hasData: true };
    }
    setCloudSyncStatus('empty');
    setCloudSyncError('Firebase is connected, but no store data has been pushed yet.');
    return { ok: true, hasData: false };
  };

  const handleResetStoreData = async (mode = 'clear-samples') => {
    if (mode === 'clear-samples') {
      setProducts([]);
      setOrders([]);
      setCustomEnquiries([]);
      setReviews([]);
      setInstagramPosts([]);
      setCart([]);
      setWishlist([]);
      await StorageService.clearAllMedia();
      setMediaLibrary([]);
      if (publishedConfig.firebaseDatabaseUrl || isFirebaseAuthConfigured()) {
        await syncNowToCloud({
          products: [],
          orders: [],
          customEnquiries: [],
          reviews: [],
          instagramPosts: [],
          publishedConfig
        });
      }
      triggerFlowerToast('All sample data cleared! Your boutique is now a clean slate ♡');
    } else if (mode === 'restore-defaults') {
      setProducts(INITIAL_PRODUCTS);
      setCategories(INITIAL_CATEGORIES);
      setOrders(INITIAL_ORDERS);
      setCustomEnquiries(INITIAL_CUSTOM_ENQUIRIES);
      setInstagramPosts(INITIAL_INSTAGRAM_POSTS);
      setReviews(INITIAL_REVIEWS);
      setPublishedConfig(INITIAL_SITE_CONFIG);
      setDraftConfig(INITIAL_SITE_CONFIG);
      triggerFlowerToast('Demo store data restored ♡');
    }
  };

  const [activePage, setActivePage] = useState('home');
  const [selectedProductId, setSelectedProductId] = useState(null);
  const [quickViewProduct, setQuickViewProduct] = useState(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [wishlistDrawerOpen, setWishlistDrawerOpen] = useState(false);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [checkoutModalOpen, setCheckoutModalOpen] = useState(false);
  const [activeReelModal, setActiveReelModal] = useState(null);
  const [policyModal, setPolicyModal] = useState(null);
  const [flowerToast, setFlowerToast] = useState(null);

  const [announcementIdx, setAnnouncementIdx] = useState(0);
  useEffect(() => {
    if (!publishedConfig.announcements?.length) return;
    const interval = setInterval(() => {
      setAnnouncementIdx((prev) => (prev + 1) % publishedConfig.announcements.length);
    }, 3600);
    return () => clearInterval(interval);
  }, [publishedConfig.announcements]);

  const [shopSearch, setShopSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedColor, setSelectedColor] = useState('All');
  const [maxPriceFilter, setMaxPriceFilter] = useState(3000);
  const [onlyInStock, setOnlyInStock] = useState(false);
  const [onlyCustomisable, setOnlyCustomisable] = useState(false);
  const [sortBy, setSortBy] = useState('featured');

  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState(() => {
    try { return sessionStorage.getItem('timbells_admin_auth') === 'true'; } catch { return false; }
  });
  const [customerAuthModal, setCustomerAuthModal] = useState(null);
  const [trackOrderPrefill, setTrackOrderPrefill] = useState('');

  const currentCustomer = useMemo(
    () => (currentCustomerId && customers ? customers[currentCustomerId] || null : null),
    [currentCustomerId, customers]
  );

  // Automatic debounced cloud sync whenever an authenticated Admin modifies store data
  useEffect(() => {
    if (!hydrated || !isAdminAuthenticated || !publishedConfig.firebaseDatabaseUrl) return;
    if (publishedConfig.autoCloudSync === false) return;
    if (skipAutoSyncRef.current) {
      skipAutoSyncRef.current = false;
      return;
    }
    const timer = setTimeout(() => {
      syncNowToCloud({
        products,
        categories,
        orders,
        customEnquiries,
        instagramPosts,
        reviews,
        publishedConfig,
        adminCredentials
      });
    }, 800);
    return () => clearTimeout(timer);
  }, [
    hydrated,
    isAdminAuthenticated,
    products,
    categories,
    orders,
    customEnquiries,
    instagramPosts,
    reviews,
    publishedConfig,
    adminCredentials
  ]);

  useEffect(() => {
    if (!isFirebaseAuthConfigured()) return;
    const unsub = subscribeToAuth(async (user) => {
      if (!user) {
        setCurrentCustomerId(null);
        setIsAdminAuthenticated(false);
        return;
      }
      if (isAdminUser(user)) {
        setIsAdminAuthenticated(true);
        try {
          const adm = await pullAdminStore();
          if (adm.ok) {
            skipAutoSyncRef.current = true;
            setOrders(adm.orders || []);
            setCustomEnquiries(adm.customEnquiries || []);
            if (adm.customers) setCustomers(adm.customers);
          }
        } catch (err) {
          console.warn('Admin data load failed:', err);
        }
      } else {
        setIsAdminAuthenticated(false);
        try {
          const { profile, orders: custOrders, customEnquiries: custEnquiries } = await pullCustomerAccountData(user.uid);
          const resolvedProfile = profile || {
            id: user.uid,
            uid: user.uid,
            name: user.displayName || user.email?.split('@')[0] || 'Customer',
            email: user.email || '',
            phone: '',
            addresses: []
          };
          setCustomers((prev) => ({ ...prev, [user.uid]: resolvedProfile }));
          setCurrentCustomerId(user.uid);
          if (custOrders?.length) {
            setOrders((prev) => {
              const byId = new Map(prev.map((o) => [o.id, o]));
              custOrders.forEach((o) => byId.set(o.id, o));
              return Array.from(byId.values());
            });
          }
          if (custEnquiries?.length) {
            setCustomEnquiries((prev) => {
              const byId = new Map(prev.map((e) => [e.id, e]));
              custEnquiries.forEach((e) => byId.set(e.id, e));
              return Array.from(byId.values());
            });
          }
        } catch (err) {
          console.warn('Customer profile load failed:', err);
        }
      }
    });
    return () => unsub();
  }, []);

  const handleRegisterCustomer = async (newCustomer) => {
    const nextCustomers = { ...customers, [newCustomer.id]: newCustomer };
    setCustomers(nextCustomers);
    setCurrentCustomerId(newCustomer.id);
    if (!isFirebaseAuthConfigured() && publishedConfig.firebaseDatabaseUrl) {
      try {
        await CloudSyncService.pushCustomerToFirebase(publishedConfig.firebaseDatabaseUrl, newCustomer);
      } catch (err) {
        console.warn('Customer cloud sync failed:', err);
      }
    }
  };

  const handleUpdateCustomer = async (updatedCustomer) => {
    const nextCustomers = { ...customers, [updatedCustomer.id]: updatedCustomer };
    setCustomers(nextCustomers);
    if (isFirebaseAuthConfigured() && updatedCustomer.uid) {
      try {
        await saveCustomerProfileToFirebase(updatedCustomer.uid, updatedCustomer);
      } catch (err) {
        console.warn('Customer update cloud sync failed:', err);
      }
    } else if (publishedConfig.firebaseDatabaseUrl) {
      try {
        await CloudSyncService.pushCustomerToFirebase(publishedConfig.firebaseDatabaseUrl, updatedCustomer);
      } catch (err) {
        console.warn('Customer update cloud sync failed:', err);
      }
    }
  };

  const handleCustomerLogout = async () => {
    if (isFirebaseAuthConfigured()) {
      await firebaseSignOut();
    }
    setCurrentCustomerId(null);
    triggerFlowerToast('Signed out of your account');
  };

  const triggerFlowerToast = (text) => {
    setFlowerToast({ id: Date.now(), text });
    setTimeout(() => {
      setFlowerToast((prev) => (prev && Date.now() - prev.id >= 2600 ? null : prev));
    }, 2800);
  };

  const navigateTo = (page, options = {}) => {
    if (options.category) setSelectedCategory(options.category);
    if (options.productId) {
      setSelectedProductId(options.productId);
      setRecentlyViewed((prev) => [options.productId, ...prev.filter((id) => id !== options.productId)].slice(0, 6));
    }
    setActivePage(page);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const addToCart = (product, { color, qty = 1, customNote = '' } = {}) => {
    const chosenColor = color || product.colors?.[0] || 'Standard';
    setCart((prev) => {
      const existingIdx = prev.findIndex(
        (item) => item.productId === product.id && item.color === chosenColor && item.customNote === customNote
      );
      if (existingIdx > -1) {
        const updated = [...prev];
        updated[existingIdx].qty += qty;
        return updated;
      }
      return [
        ...prev,
        {
          key: `${product.id}-${chosenColor}-${Date.now()}`,
          productId: product.id,
          name: product.name,
          price: product.price,
          image: product.images?.[0],
          color: chosenColor,
          qty,
          customNote
        }
      ];
    });
    triggerFlowerToast(`Added "${product.name}" to your bag ♡`);
  };

  const updateCartQty = (key, delta) => {
    setCart((prev) =>
      prev
        .map((item) => (item.key === key ? { ...item, qty: item.qty + delta } : item))
        .filter((item) => item.qty > 0)
    );
  };

  const removeFromCart = (key) => {
    setCart((prev) => prev.filter((item) => item.key !== key));
  };

  const toggleWishlist = (productId, productName = 'Item') => {
    setWishlist((prev) => {
      const exists = prev.includes(productId);
      if (exists) {
        triggerFlowerToast('Removed from wishlist');
        return prev.filter((id) => id !== productId);
      } else {
        triggerFlowerToast(`Saved "${productName}" to wishlist ♡`);
        return [...prev, productId];
      }
    });
  };

  const cartCount = useMemo(() => cart.reduce((sum, item) => sum + item.qty, 0), [cart]);
  const cartSubtotal = useMemo(() => cart.reduce((sum, item) => sum + item.price * item.qty, 0), [cart]);
  const shippingCost = cartSubtotal === 0 || cartSubtotal >= publishedConfig.freeShippingThreshold
    ? 0
    : Number(publishedConfig.shippingFlatFee || 0);
  const cartTotal = cartSubtotal + shippingCost;

  const publicProducts = useMemo(
    () => products.filter((p) => p.active !== false && p.status !== 'draft'),
    [products]
  );

  const visibleCategories = useMemo(
    () => categories.filter((c) => c.visible !== false),
    [categories]
  );

  const filteredProducts = useMemo(() => {
    return publicProducts
      .filter((p) => {
        if (selectedCategory !== 'All' && p.category !== selectedCategory) return false;
        if (selectedColor !== 'All' && !p.colors?.includes(selectedColor)) return false;
        if (p.price > maxPriceFilter) return false;
        if (onlyInStock && p.stock <= 0) return false;
        if (onlyCustomisable && !p.customisable) return false;
        if (shopSearch.trim()) {
          const q = shopSearch.toLowerCase();
          if (
            !p.name.toLowerCase().includes(q) &&
            !p.category.toLowerCase().includes(q) &&
            !p.description.toLowerCase().includes(q)
          ) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'price-asc') return a.price - b.price;
        if (sortBy === 'price-desc') return b.price - a.price;
        if (sortBy === 'newest') return b.id.localeCompare(a.id);
        return (b.featured ? 1 : 0) - (a.featured ? 1 : 0);
      });
  }, [publicProducts, selectedCategory, selectedColor, maxPriceFilter, onlyInStock, onlyCustomisable, shopSearch, sortBy]);

  useEffect(() => {
    document.title = publishedConfig.seoDefaultTitle || 'Timbells by Aastha Sharma | Handmade Crochet Gifts & Accessories';
  }, [publishedConfig.seoDefaultTitle]);

  return (
    <div
      className="min-h-screen flex flex-col selection:bg-[#F5DDE0] selection:text-[#463832] pb-16 lg:pb-0"
      style={{
        backgroundColor: '#FFF9F2',
        color: '#463832',
        fontFamily: "'DM Sans', sans-serif"
      }}
    >
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;0,700;1,500;1,600&family=DM+Sans:ital,wght@0,400;0,500;0,700;1,400&family=Playfair+Display:ital,wght@0,500;0,600;1,500&display=swap');
        .font-serif-editorial { font-family: 'Cormorant Garamond', 'Playfair Display', Georgia, serif; }
        .font-sans-clean { font-family: 'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif; }
        @keyframes floatSlow {
          0%, 100% { transform: translateY(0px) rotate(0deg); }
          50% { transform: translateY(-8px) rotate(6deg); }
        }
        @keyframes flowerPop {
          0% { transform: translateY(16px) scale(0.92); opacity: 0; }
          15% { transform: translateY(0px) scale(1); opacity: 1; }
          85% { transform: translateY(0px) scale(1); opacity: 1; }
          100% { transform: translateY(-10px) scale(0.96); opacity: 0; }
        }
        .animate-float-slow { animation: floatSlow 5.5s ease-in-out infinite; }
        .animate-flower-toast { animation: flowerPop 2.8s cubic-bezier(0.22, 1, 0.36, 1) forwards; }
      `}</style>

      {/* A. CONFIGURABLE ANNOUNCEMENT BAR */}
      {publishedConfig.announcementEnabled !== false && publishedConfig.announcements?.length > 0 && (
        <div
          style={{
            backgroundColor: publishedConfig.announcementBg || '#463832',
            color: publishedConfig.announcementText || '#FFF9F2'
          }}
          className="text-xs sm:text-[13px] py-2 px-4 text-center tracking-wide relative z-50 transition-colors"
        >
          <div className="max-w-7xl mx-auto flex items-center justify-center gap-2">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#F5DDE0]" />
            <p className="font-medium">
              {publishedConfig.announcements[announcementIdx % publishedConfig.announcements.length]}
            </p>
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#F5DDE0]" />
          </div>
        </div>
      )}

      {/* B. STICKY NAVIGATION BAR */}
      <header className="sticky top-0 z-40 bg-[#FFF9F2]/95 backdrop-blur-md border-b border-[#E9DCCB]/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-20 flex items-center justify-between gap-4">
          <button
            onClick={() => setMobileMenuOpen(true)}
            className="lg:hidden p-2.5 rounded-full hover:bg-[#F5DDE0]/50 text-[#463832] transition"
            aria-label="Open menu"
          >
            <Menu className="w-5 h-5" />
          </button>

          <button
            onClick={() => navigateTo('home')}
            className="flex items-center gap-3 text-center lg:text-left group focus:outline-none"
          >
            {publishedConfig.logoImage && (
              <img
                src={publishedConfig.logoImage}
                alt={publishedConfig.brandName}
                className="h-10 w-10 rounded-full object-cover border border-[#E9DCCB]"
              />
            )}
            <div className="flex flex-col items-center lg:items-start">
              <span className="font-serif-editorial text-2xl sm:text-3xl font-semibold tracking-[0.14em] text-[#463832] group-hover:text-[#C88F9B] transition-colors leading-none">
                {publishedConfig.brandName || 'TIMBELLS'}
              </span>
              <span className="text-[9px] sm:text-[10px] tracking-[0.26em] text-[#C88F9B] font-semibold mt-1 uppercase">
                {publishedConfig.brandSubtitle || 'BY AASTHA SHARMA'}
              </span>
            </div>
          </button>

          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-[#463832]/90">
            {[
              { id: 'home', label: 'Home' },
              { id: 'shop', label: 'Shop' },
              { id: 'custom', label: 'Custom Orders' },
              { id: 'track', label: 'Track Order' },
              { id: 'story', label: 'Our Story' },
              { id: 'admin', label: 'Admin Studio' }
            ].map((link) => {
              const isActive = activePage === link.id;
              return (
                <button
                  key={link.id}
                  onClick={() => navigateTo(link.id)}
                  className={`relative py-1 transition-colors hover:text-[#C88F9B] ${
                    isActive ? 'text-[#C88F9B] font-semibold' : ''
                  }`}
                >
                  {link.label}
                  {link.id === 'admin' && (
                    <span className="ml-1.5 px-2 py-0.5 text-[10px] rounded-full bg-[#463832] text-[#FFF9F2]">
                      CMS
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-1.5 sm:gap-2.5">
            <button
              onClick={() => setSearchModalOpen(true)}
              className="p-2.5 rounded-full hover:bg-[#F5DDE0]/50 text-[#463832] transition"
              aria-label="Search"
            >
              <Search className="w-5 h-5" />
            </button>

            <button
              onClick={() => currentCustomer ? navigateTo('account') : setCustomerAuthModal({ mode: 'login' })}
              className="px-2.5 sm:px-3 py-2 rounded-full hover:bg-[#F5DDE0]/50 text-[#463832] transition flex items-center gap-1.5 text-xs font-semibold"
              aria-label="My Account"
            >
              <User className="w-4 h-4 sm:w-5 sm:h-5" />
              <span className="hidden md:inline">
                {currentCustomer ? currentCustomer.name.split(' ')[0] : 'Sign In'}
              </span>
            </button>

            <button
              onClick={() => setWishlistDrawerOpen(true)}
              className="relative p-2.5 rounded-full hover:bg-[#F5DDE0]/50 text-[#463832] transition"
              aria-label="Wishlist"
            >
              <Heart className="w-5 h-5" />
              {wishlist.length > 0 && (
                <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-[#C88F9B] text-white text-[10px] font-bold flex items-center justify-center">
                  {wishlist.length}
                </span>
              )}
            </button>

            <button
              onClick={() => setCartDrawerOpen(true)}
              className="relative p-2.5 rounded-full bg-[#F5DDE0]/60 hover:bg-[#F5DDE0] text-[#463832] transition flex items-center gap-1.5"
              aria-label="Shopping bag"
            >
              <ShoppingBag className="w-5 h-5" />
              {cartCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-[#463832] text-[#FFF9F2] text-[10px] font-bold leading-none">
                  {cartCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Flower Toast */}
      {flowerToast && (
        <div
          key={flowerToast.id}
          className="fixed bottom-24 right-5 z-50 animate-flower-toast bg-[#463832] text-[#FFF9F2] px-4 py-3 rounded-2xl shadow-xl border border-[#C88F9B]/40 flex items-center gap-3 max-w-xs"
        >
          <Sparkles className="w-5 h-5 text-[#F5DDE0] shrink-0" />
          <span className="text-xs sm:text-sm font-medium leading-snug">{String(flowerToast.text || '')}</span>
        </div>
      )}

      {/* Desktop Floating WhatsApp Concierge */}
      <a
        href={buildWhatsAppUrl("Hi Aastha! ♡ I'm browsing Timbells by Aastha Sharma and would love to enquire about a handmade crochet creation.", publishedConfig.whatsappNumber)}
        target="_blank"
        rel="noopener noreferrer"
        className="hidden lg:flex fixed bottom-5 right-5 z-40 group items-center gap-2.5 bg-[#463832] hover:bg-[#2f2521] text-[#FFF9F2] pl-3.5 pr-4 py-3 rounded-full shadow-lg border border-[#C88F9B]/40 transition-all"
      >
        <span className="w-8 h-8 rounded-full bg-[#A8B5A0] text-[#463832] flex items-center justify-center group-hover:scale-110 transition-transform">
          <MessageCircle className="w-4 h-4 fill-current" />
        </span>
        <div className="flex flex-col text-left">
          <span className="text-[11px] uppercase tracking-wider text-[#F5DDE0] leading-none">WhatsApp Concierge</span>
          <span className="text-xs font-medium mt-0.5">Order / Custom Chat</span>
        </div>
      </a>

      {/* Sticky Mobile Bottom Thumb-Bar */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[#FFF9F2]/95 backdrop-blur-md border-t border-[#E9DCCB] px-2 py-2 grid grid-cols-5 gap-1 text-[10px] font-semibold">
        <button onClick={() => navigateTo('home')} className={`flex flex-col items-center py-1 rounded-xl ${activePage === 'home' ? 'text-[#C88F9B]' : 'text-[#463832]'}`}>
          <Sparkles className="w-4 h-4 mb-0.5" /> Home
        </button>
        <button onClick={() => navigateTo('shop', { category: 'All' })} className={`flex flex-col items-center py-1 rounded-xl ${activePage === 'shop' ? 'text-[#C88F9B]' : 'text-[#463832]'}`}>
          <Layers className="w-4 h-4 mb-0.5" /> Shop
        </button>
        <button onClick={() => navigateTo('custom')} className={`flex flex-col items-center py-1 rounded-xl ${activePage === 'custom' ? 'text-[#C88F9B]' : 'text-[#463832]'}`}>
          <Gift className="w-4 h-4 mb-0.5" /> Custom
        </button>
        <button onClick={() => setCartDrawerOpen(true)} className="relative flex flex-col items-center py-1 rounded-xl text-[#463832]">
          <ShoppingBag className="w-4 h-4 mb-0.5" /> Bag ({cartCount})
        </button>
        <button onClick={() => navigateTo('admin')} className={`flex flex-col items-center py-1 rounded-xl ${activePage === 'admin' ? 'text-[#C88F9B]' : 'text-[#463832]'}`}>
          <Settings className="w-4 h-4 mb-0.5" /> Admin
        </button>
      </div>

      {/* MAIN VIEW ROUTER */}
      <main className="flex-1">
        {activePage === 'home' && (
          <HomeView
            siteConfig={publishedConfig}
            categories={visibleCategories}
            products={publicProducts}
            instagramPosts={instagramPosts.filter((p) => p.active !== false)}
            reviews={reviews.filter((r) => r.approved)}
            wishlist={wishlist}
            onToggleWishlist={toggleWishlist}
            onAddToCart={addToCart}
            onQuickView={setQuickViewProduct}
            onOpenProduct={(id) => navigateTo('product', { productId: id })}
            onNavigate={navigateTo}
            onOpenReel={setActiveReelModal}
            onSubmitCustomOrder={async (enquiry) => {
              const updated = [enquiry, ...customEnquiries];
              setCustomEnquiries(updated);
              if (isFirebaseAuthConfigured()) {
                try { await createCustomEnquiryInFirebase(enquiry); } catch (err) { console.warn(err); }
              } else if (publishedConfig.firebaseDatabaseUrl) {
                syncNowToCloud({ customEnquiries: updated });
              }
            }}
            onSubmitReview={async (newRev) => {
              const updated = [newRev, ...reviews];
              setReviews(updated);
              if (isFirebaseAuthConfigured()) {
                try { await createReviewInFirebase(newRev); } catch (err) { console.warn(err); }
              } else if (publishedConfig.firebaseDatabaseUrl) {
                syncNowToCloud({ reviews: updated });
              }
              triggerFlowerToast('Thank you! Your review has been sent for approval ♡');
            }}
            currentCustomer={currentCustomer}
            onOpenAuthModal={(mode = 'login') => setCustomerAuthModal({ mode })}
            onTrackQuote={(quoteId) => {
              setTrackOrderPrefill(quoteId);
              navigateTo('track');
            }}
            onTriggerToast={triggerFlowerToast}
          />
        )}

        {activePage === 'shop' && (
          <ShopView
            categories={visibleCategories}
            products={filteredProducts}
            allCount={publicProducts.length}
            selectedCategory={selectedCategory}
            setSelectedCategory={setSelectedCategory}
            selectedColor={selectedColor}
            setSelectedColor={setSelectedColor}
            maxPriceFilter={maxPriceFilter}
            setMaxPriceFilter={setMaxPriceFilter}
            onlyInStock={onlyInStock}
            setOnlyInStock={setOnlyInStock}
            onlyCustomisable={onlyCustomisable}
            setOnlyCustomisable={setOnlyCustomisable}
            sortBy={sortBy}
            setSortBy={setSortBy}
            shopSearch={shopSearch}
            setShopSearch={setShopSearch}
            wishlist={wishlist}
            onToggleWishlist={toggleWishlist}
            onAddToCart={addToCart}
            onQuickView={setQuickViewProduct}
            onOpenProduct={(id) => navigateTo('product', { productId: id })}
          />
        )}

        {activePage === 'product' && (
          <ProductDetailView
            product={products.find((p) => p.id === selectedProductId) || publicProducts[0]}
            allProducts={publicProducts}
            reviews={reviews.filter((r) => r.approved)}
            recentlyViewedIds={recentlyViewed}
            wishlist={wishlist}
            whatsappNumber={publishedConfig.whatsappNumber}
            onToggleWishlist={toggleWishlist}
            onAddToCart={addToCart}
            onOpenProduct={(id) => navigateTo('product', { productId: id })}
            onNavigate={navigateTo}
            onSubmitReview={async (newRev) => {
              const updated = [newRev, ...reviews];
              setReviews(updated);
              if (isFirebaseAuthConfigured()) {
                try { await createReviewInFirebase(newRev); } catch (err) { console.warn(err); }
              } else if (publishedConfig.firebaseDatabaseUrl) {
                syncNowToCloud({ reviews: updated });
              }
              triggerFlowerToast('Thank you! Your review has been sent for approval ♡');
            }}
          />
        )}

        {activePage === 'custom' && (
          <div className="py-10 sm:py-16">
            <CustomOrderSection
              whatsappNumber={publishedConfig.whatsappNumber}
              whatsappDisplay={publishedConfig.whatsappDisplay}
              currentCustomer={currentCustomer}
              onOpenAuthModal={(mode = 'login') => setCustomerAuthModal({ mode })}
              onTrackQuote={(quoteId) => {
                setTrackOrderPrefill(quoteId);
                navigateTo('track');
              }}
              onSubmitCustomOrder={async (enquiry) => {
                const updated = [enquiry, ...customEnquiries];
                setCustomEnquiries(updated);
                if (isFirebaseAuthConfigured()) {
                  try { await createCustomEnquiryInFirebase(enquiry); } catch (err) { console.warn(err); }
                } else if (publishedConfig.firebaseDatabaseUrl) {
                  syncNowToCloud({ customEnquiries: updated });
                }
              }}
              onTriggerToast={triggerFlowerToast}
            />
          </div>
        )}

        {activePage === 'track' && (
          <OrderTrackingView
            orders={orders}
            customEnquiries={customEnquiries}
            whatsappDisplay={publishedConfig.whatsappDisplay}
            initialQuery={trackOrderPrefill}
          />
        )}

        {activePage === 'account' && (
          <CustomerAccountView
            currentCustomer={currentCustomer}
            orders={orders}
            customEnquiries={customEnquiries}
            onOpenAuthModal={(mode = 'login') => setCustomerAuthModal({ mode })}
            onUpdateCustomer={handleUpdateCustomer}
            onLogout={handleCustomerLogout}
            onTrackOrder={(orderId) => {
              setTrackOrderPrefill(orderId);
              navigateTo('track');
            }}
            onNavigate={navigateTo}
            onTriggerToast={triggerFlowerToast}
          />
        )}

        {activePage === 'story' && (
          <BrandStoryPageView siteConfig={publishedConfig} onNavigate={navigateTo} />
        )}

        {activePage === 'admin' && (
          <AdminControlCenter
            isAuthenticated={isAdminAuthenticated}
            adminCredentials={adminCredentials}
            setAdminCredentials={setAdminCredentials}
            onLogin={() => {
              setIsAdminAuthenticated(true);
              try { sessionStorage.setItem('timbells_admin_auth', 'true'); } catch {}
              triggerFlowerToast('Welcome to Timbells Studio Control Panel ♡');
            }}
            onLogout={async () => {
              if (isFirebaseAuthConfigured()) {
                await firebaseSignOut();
              }
              setIsAdminAuthenticated(false);
              try { sessionStorage.removeItem('timbells_admin_auth'); } catch {}
            }}
            products={products}
            setProducts={setProducts}
            categories={categories}
            setCategories={setCategories}
            orders={orders}
            setOrders={setOrders}
            customEnquiries={customEnquiries}
            setCustomEnquiries={setCustomEnquiries}
            instagramPosts={instagramPosts}
            setInstagramPosts={setInstagramPosts}
            reviews={reviews}
            setReviews={setReviews}
            publishedConfig={publishedConfig}
            setPublishedConfig={setPublishedConfig}
            draftConfig={draftConfig}
            setDraftConfig={setDraftConfig}
            mediaLibrary={mediaLibrary}
            setMediaLibrary={setMediaLibrary}
            cloudSyncStatus={cloudSyncStatus}
            cloudSyncError={cloudSyncError}
            onSyncCloud={syncNowToCloud}
            onPullCloud={pullLatestFromCloud}
            onResetStoreData={handleResetStoreData}
            onTriggerToast={triggerFlowerToast}
          />
        )}
      </main>

      {/* CONFIGURABLE FOOTER */}
      <footer className="bg-[#463832] text-[#FFF9F2] pt-16 pb-12 mt-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-10 pb-12 border-b border-[#FFF9F2]/15">
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                {(publishedConfig.footerLogoImage || publishedConfig.logoImage) && (
                  <img
                    src={publishedConfig.footerLogoImage || publishedConfig.logoImage}
                    alt={publishedConfig.brandName}
                    className="w-11 h-11 rounded-full object-cover border border-[#F5DDE0]/40"
                  />
                )}
                <div>
                  <h3 className="font-serif-editorial text-3xl tracking-[0.14em] text-[#FFF9F2]">
                    {publishedConfig.brandName || 'TIMBELLS'}
                  </h3>
                  <p className="text-[10px] tracking-[0.26em] text-[#F5DDE0] uppercase mt-1">
                    {publishedConfig.brandSubtitle || 'BY AASTHA SHARMA'}
                  </p>
                </div>
              </div>
              <p className="text-sm text-[#E9DCCB]/90 leading-relaxed">
                {publishedConfig.footerDescription}
              </p>
              <div className="flex items-center gap-3 pt-2">
                <a
                  href={publishedConfig.instagramUrl || DEFAULT_INSTAGRAM}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-2.5 rounded-full bg-[#FFF9F2]/10 hover:bg-[#C88F9B] text-[#FFF9F2] transition"
                  aria-label="Instagram"
                >
                  <InstagramIcon className="w-4 h-4" />
                </a>
                <a
                  href={buildWhatsAppUrl("Hi Timbells! ♡ I'd love to place an order.", publishedConfig.whatsappNumber)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-2.5 rounded-full bg-[#FFF9F2]/10 hover:bg-[#A8B5A0] hover:text-[#463832] text-[#FFF9F2] transition"
                  aria-label="WhatsApp"
                >
                  <MessageCircle className="w-4 h-4" />
                </a>
              </div>
            </div>

            <div>
              <h4 className="font-serif-editorial text-xl text-[#F5DDE0] mb-4">Explore Boutique</h4>
              <ul className="space-y-2.5 text-sm text-[#E9DCCB]">
                <li><button onClick={() => navigateTo('home')} className="hover:text-white transition">Home</button></li>
                <li><button onClick={() => navigateTo('shop', { category: 'All' })} className="hover:text-white transition">Shop All Creations</button></li>
                <li><button onClick={() => navigateTo('custom')} className="hover:text-white transition">Custom Order Studio</button></li>
                <li><button onClick={() => navigateTo('account')} className="hover:text-white transition">My Account & Orders</button></li>
                <li><button onClick={() => navigateTo('track')} className="hover:text-white transition">Track Your Order</button></li>
                <li><button onClick={() => navigateTo('story')} className="hover:text-white transition">Our Handmade Story</button></li>
                <li><button onClick={() => navigateTo('admin')} className="hover:text-white transition">Admin Control Panel</button></li>
              </ul>
            </div>

            <div>
              <h4 className="font-serif-editorial text-xl text-[#F5DDE0] mb-4">Handmade Collections</h4>
              <ul className="space-y-2.5 text-sm text-[#E9DCCB]">
                {visibleCategories.slice(0, 6).map((cat) => (
                  <li key={cat.id}>
                    <button onClick={() => navigateTo('shop', { category: cat.id })} className="hover:text-white transition">
                      {cat.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <h4 className="font-serif-editorial text-xl text-[#F5DDE0] mb-4">Customer Care</h4>
              <ul className="space-y-2.5 text-sm text-[#E9DCCB]">
                <li>WhatsApp: <a href={buildWhatsAppUrl('Hi Aastha!', publishedConfig.whatsappNumber)} target="_blank" rel="noopener noreferrer" className="underline hover:text-white">{publishedConfig.whatsappDisplay}</a></li>
                <li>Instagram: <a href={publishedConfig.instagramUrl} target="_blank" rel="noopener noreferrer" className="underline hover:text-white">{publishedConfig.instagramHandle}</a></li>
                <li>Email: {publishedConfig.contactEmail}</li>
                <li>{publishedConfig.studioLocation}</li>
                <li className="pt-2 border-t border-[#FFF9F2]/10 flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                  <button onClick={() => setPolicyModal('privacy')} className="hover:text-white underline">Privacy Policy</button>
                  <button onClick={() => setPolicyModal('terms')} className="hover:text-white underline">Terms</button>
                  <button onClick={() => setPolicyModal('shipping')} className="hover:text-white underline">Shipping</button>
                  <button onClick={() => setPolicyModal('returns')} className="hover:text-white underline">Returns</button>
                </li>
              </ul>
            </div>
          </div>

          <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#E9DCCB]/75">
            <p>© {new Date().getFullYear()} {publishedConfig.brandName} {publishedConfig.brandSubtitle}. Every stitch made with love in India ♡</p>
            <p>Manage products, passwords & cloud sync anytime from Admin Studio.</p>
          </div>
        </div>
      </footer>

      {/* Mobile Menu Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div className="fixed inset-0 bg-[#463832]/40 backdrop-blur-xs" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative w-80 max-w-[85vw] bg-[#FFF9F2] h-full shadow-2xl p-6 flex flex-col justify-between z-10">
            <div>
              <div className="flex items-center justify-between pb-6 border-b border-[#E9DCCB]">
                <div>
                  <span className="font-serif-editorial text-2xl tracking-[0.14em] font-semibold">{publishedConfig.brandName}</span>
                  <p className="text-[9px] tracking-[0.24em] text-[#C88F9B] uppercase">{publishedConfig.brandSubtitle}</p>
                </div>
                <button onClick={() => setMobileMenuOpen(false)} className="p-2 rounded-full hover:bg-[#F5DDE0]/50">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="mt-6 flex flex-col space-y-2.5 text-base font-medium">
                {[
                  { id: 'home', label: 'Home' },
                  { id: 'shop', label: 'Shop All Creations' },
                  { id: 'custom', label: 'Custom Order Studio ♡' },
                  { id: 'account', label: currentCustomer ? `My Account (${currentCustomer.name.split(' ')[0]})` : 'Customer Sign In / Up' },
                  { id: 'track', label: 'Track Your Order' },
                  { id: 'story', label: 'Our Story' },
                  { id: 'admin', label: 'Admin Studio CMS' }
                ].map((item) => (
                  <button
                    key={item.id}
                    onClick={() => navigateTo(item.id)}
                    className="text-left py-2.5 px-3 rounded-xl hover:bg-[#F5DDE0]/40 transition flex items-center justify-between"
                  >
                    <span>{item.label}</span>
                    <ChevronRight className="w-4 h-4 text-[#C88F9B]" />
                  </button>
                ))}
              </nav>
            </div>
            <div className="pt-6 border-t border-[#E9DCCB] space-y-3">
              <a
                href={buildWhatsAppUrl('Hi Aastha! ♡', publishedConfig.whatsappNumber)}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-sm font-medium flex items-center justify-center gap-2"
              >
                <MessageCircle className="w-4 h-4" />
                <span>Chat on WhatsApp</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Search, QuickView, Wishlist, Cart, Checkout, Reel, Policy Modals */}
      {searchModalOpen && (
        <SearchModal
          products={publicProducts}
          onClose={() => setSearchModalOpen(false)}
          onSelectProduct={(id) => { setSearchModalOpen(false); navigateTo('product', { productId: id }); }}
          onSelectCategory={(cat) => { setSearchModalOpen(false); navigateTo('shop', { category: cat }); }}
        />
      )}

      {quickViewProduct && (
        <QuickViewModal
          product={quickViewProduct}
          isWishlisted={wishlist.includes(quickViewProduct.id)}
          onToggleWishlist={() => toggleWishlist(quickViewProduct.id, quickViewProduct.name)}
          onAddToCart={(opts) => { addToCart(quickViewProduct, opts); setQuickViewProduct(null); }}
          onViewFullDetails={() => { const id = quickViewProduct.id; setQuickViewProduct(null); navigateTo('product', { productId: id }); }}
          onClose={() => setQuickViewProduct(null)}
        />
      )}

      {wishlistDrawerOpen && (
        <WishlistDrawer
          products={publicProducts.filter((p) => wishlist.includes(p.id))}
          onClose={() => setWishlistDrawerOpen(false)}
          onRemove={(id) => toggleWishlist(id)}
          onMoveToCart={(product) => { addToCart(product); setWishlistDrawerOpen(false); setCartDrawerOpen(true); }}
        />
      )}

      {cartDrawerOpen && (
        <CartDrawer
          cart={cart}
          subtotal={cartSubtotal}
          shipping={shippingCost}
          total={cartTotal}
          freeThreshold={publishedConfig.freeShippingThreshold}
          onClose={() => setCartDrawerOpen(false)}
          onUpdateQty={updateCartQty}
          onRemove={removeFromCart}
          onProceedToCheckout={() => { setCartDrawerOpen(false); setCheckoutModalOpen(true); }}
        />
      )}

      {checkoutModalOpen && (
        <CheckoutModal
          cart={cart}
          subtotal={cartSubtotal}
          shipping={shippingCost}
          total={cartTotal}
          whatsappNumber={publishedConfig.whatsappNumber}
          whatsappDisplay={publishedConfig.whatsappDisplay}
          currentCustomer={currentCustomer}
          onOpenAuthModal={(mode = 'login') => setCustomerAuthModal({ mode })}
          onSaveCustomerAddress={async (addr) => {
            if (!currentCustomer) return;
            const existing = currentCustomer.addresses || [];
            const alreadySaved = existing.some(
              (a) => a.address?.toLowerCase() === addr.address?.toLowerCase() && a.pinCode === addr.pinCode
            );
            if (!alreadySaved) {
              const newAddr = {
                id: `addr-${Date.now()}`,
                label: existing.length === 0 ? 'Home' : `Address ${existing.length + 1}`,
                fullName: addr.customerName,
                phone: addr.mobile,
                address: addr.address,
                city: addr.city,
                state: addr.state,
                pinCode: addr.pinCode,
                isDefault: existing.length === 0
              };
              await handleUpdateCustomer({ ...currentCustomer, addresses: [...existing, newAddr] });
            }
          }}
          onClose={() => setCheckoutModalOpen(false)}
          onOrderPlaced={async (newOrder) => {
            const orderWithUid = {
              ...newOrder,
              customerUid: currentCustomer?.uid || null
            };
            const updated = [orderWithUid, ...orders];
            setOrders(updated);
            setCart([]);
            if (isFirebaseAuthConfigured()) {
              try {
                await createOrderInFirebase(orderWithUid);
              } catch (err) {
                console.warn('Order cloud sync failed:', err);
              }
            } else if (publishedConfig.firebaseDatabaseUrl) {
              try {
                const res = await CloudSyncService.appendArrayItemToFirebase(
                  publishedConfig.firebaseDatabaseUrl,
                  'orders',
                  orderWithUid,
                  updated
                );
                if (res?.data) setOrders(res.data);
              } catch (err) {
                console.warn('Order cloud sync failed:', err);
              }
            }
          }}
          onTrackOrder={(orderId) => {
            setCheckoutModalOpen(false);
            if (orderId) setTrackOrderPrefill(orderId);
            navigateTo('track');
          }}
        />
      )}

      {customerAuthModal && (
        <CustomerAuthModal
          initialMode={customerAuthModal.mode || 'login'}
          customers={customers}
          onClose={() => setCustomerAuthModal(null)}
          onLoginSuccess={(cust) => setCurrentCustomerId(cust.id)}
          onRegisterCustomer={handleRegisterCustomer}
          onTriggerToast={triggerFlowerToast}
        />
      )}

      {activeReelModal && (
        <InstagramReelModal
          post={activeReelModal}
          instagramUrl={publishedConfig.instagramUrl}
          instagramHandle={publishedConfig.instagramHandle}
          onClose={() => setActiveReelModal(null)}
        />
      )}

      {policyModal && (
        <PolicyModal policyKey={policyModal} siteConfig={publishedConfig} onClose={() => setPolicyModal(null)} />
      )}
    </div>
  );
}

function AutoPlayReelCard({ post, isPreviewMode, onOpenReel }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !post.videoUrl || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.4) {
            el.play().catch(() => {});
          } else {
            el.pause();
          }
        });
      },
      { threshold: [0, 0.4, 0.8] }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [post.videoUrl]);

  return (
    <div
      onClick={() => !isPreviewMode && onOpenReel(post)}
      className="group relative aspect-[4/5] rounded-3xl overflow-hidden bg-[#E9DCCB] border border-[#E9DCCB] cursor-pointer shadow-xs hover:shadow-xl transition-all"
    >
      {post.videoUrl ? (
        <video
          ref={videoRef}
          src={post.videoUrl}
          poster={post.thumbnail || undefined}
          muted
          loop
          playsInline
          preload="metadata"
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
        />
      ) : (
        <img
          src={post.thumbnail}
          alt={post.title}
          loading="lazy"
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
        />
      )}
      <div className="absolute top-3.5 right-3.5 w-9 h-9 rounded-full bg-[#463832]/75 backdrop-blur-xs text-white flex items-center justify-center">
        {post.isReel ? <Play className="w-4 h-4 fill-current ml-0.5" /> : <InstagramIcon className="w-4 h-4" />}
      </div>
      <div className="absolute inset-0 bg-gradient-to-t from-[#463832]/85 via-[#463832]/25 to-transparent opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity p-4 sm:p-6 flex flex-col justify-end text-[#FFF9F2]">
        <span className="text-[11px] uppercase tracking-widest text-[#F5DDE0] font-semibold">
          {post.videoUrl ? 'Playing Muted' : post.isReel ? 'Watch Reel Preview' : 'Studio Moment'} • ♡ {post.likes}
        </span>
        <p className="font-serif-editorial text-lg sm:text-xl leading-snug mt-1">{post.title}</p>
      </div>
    </div>
  );
}

// ============================================================================
// 5. HOMEPAGE VIEW (DYNAMICALLY DRIVEN BY PUBLISHED HOMEPAGE EDITOR CONFIG)
// ============================================================================

function HomeView({
  siteConfig,
  categories,
  products,
  instagramPosts,
  reviews,
  wishlist,
  onToggleWishlist,
  onAddToCart,
  onQuickView,
  onOpenProduct,
  onNavigate,
  onOpenReel,
  onSubmitCustomOrder,
  onSubmitReview,
  currentCustomer = null,
  onOpenAuthModal,
  onTrackQuote,
  onTriggerToast,
  isPreviewMode = false
}) {
  const currentCustomerName = currentCustomer?.name || '';
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterSubscribed, setNewsletterSubscribed] = useState(false);
  const [showReviewForm, setShowReviewForm] = useState(false);
  const [homeRevName, setHomeRevName] = useState(currentCustomerName);
  const [homeRevRating, setHomeRevRating] = useState(5);
  const [homeRevComment, setHomeRevComment] = useState('');
  const [homeRevProductId, setHomeRevProductId] = useState('');

  useEffect(() => {
    if (currentCustomerName && !homeRevName) setHomeRevName(currentCustomerName);
  }, [currentCustomerName]);

  const featuredProducts = useMemo(() => {
    const count = Number(siteConfig.featuredProductCount || 8);
    const flagged = products.filter((p) => p.bestseller || p.featured);
    return (flagged.length > 0 ? flagged : products).slice(0, count);
  }, [products, siteConfig.featuredProductCount]);

  const activeBanners = useMemo(
    () => (siteConfig.promoBanners || []).filter((b) => b.enabled !== false),
    [siteConfig.promoBanners]
  );

  const heroAspectClass =
    siteConfig.heroHeight === 'compact'
      ? 'aspect-[4/3.4]'
      : siteConfig.heroHeight === 'tall'
      ? 'aspect-[4/5.2]'
      : 'aspect-[4/4.4]';

  const handleNavigate = (dest, opts) => {
    if (isPreviewMode) return;
    onNavigate(dest, opts);
  };

  return (
    <div>
      {/* C. DYNAMIC HERO SECTION (DESKTOP + SEPARATE MOBILE HERO IMAGE) */}
      {siteConfig.heroEnabled !== false && (
        <section className="relative overflow-hidden pt-8 pb-16 sm:pt-14 sm:pb-24 px-4 sm:px-6 lg:px-8">
          <div className="absolute -top-24 -left-24 w-96 h-96 rounded-full bg-[#F5DDE0]/45 blur-3xl pointer-events-none" />
          <div className="absolute top-1/2 -right-24 w-96 h-96 rounded-full bg-[#A8B5A0]/25 blur-3xl pointer-events-none" />

          <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center relative">
            <div className="lg:col-span-6 space-y-6 text-center lg:text-left">
              <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#F5DDE0]/70 border border-[#C88F9B]/30 text-xs font-medium tracking-wider uppercase text-[#463832]">
                <Sparkles className="w-3.5 h-3.5 text-[#C88F9B]" />
                <span>Slow-Made Handmade Crochet Boutique</span>
              </div>

              <h1 className="font-serif-editorial text-4xl sm:text-6xl lg:text-[64px] font-semibold leading-[1.08] text-[#463832] whitespace-pre-line">
                {siteConfig.heroHeadline}
              </h1>

              <p className="text-base sm:text-lg text-[#463832]/80 max-w-xl mx-auto lg:mx-0 leading-relaxed">
                {siteConfig.heroSubheading}
              </p>

              <div className="flex flex-col sm:flex-row items-center justify-center lg:justify-start gap-4 pt-2">
                <button
                  onClick={() => handleNavigate(siteConfig.heroPrimaryBtnDest || 'shop', { category: 'All' })}
                  className="w-full sm:w-auto px-8 py-4 rounded-full bg-[#463832] hover:bg-[#2f2521] text-[#FFF9F2] text-xs sm:text-sm font-semibold tracking-[0.14em] uppercase shadow-md transition-all flex items-center justify-center gap-2"
                >
                  <span>{siteConfig.heroPrimaryBtnText || 'Explore Collection'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                <button
                  onClick={() => {
                    if (isPreviewMode) return;
                    if (siteConfig.heroSecondaryBtnDest === 'custom') {
                      document.getElementById('custom-order-studio')?.scrollIntoView({ behavior: 'smooth' });
                    } else {
                      handleNavigate(siteConfig.heroSecondaryBtnDest || 'custom');
                    }
                  }}
                  className="w-full sm:w-auto px-8 py-4 rounded-full bg-[#F5DDE0]/70 hover:bg-[#F5DDE0] border border-[#C88F9B]/50 text-[#463832] text-xs sm:text-sm font-semibold tracking-[0.14em] uppercase transition-all"
                >
                  {siteConfig.heroSecondaryBtnText || 'Create Something Custom'}
                </button>
              </div>
            </div>

            <div className="lg:col-span-6 relative">
              <div className="relative mx-auto max-w-lg lg:max-w-none">
                <div className={`rounded-t-[160px] rounded-b-[40px] overflow-hidden border-8 border-white shadow-2xl bg-[#E9DCCB] ${heroAspectClass}`}>
                  <img
                    src={siteConfig.heroImage}
                    alt={siteConfig.heroHeadline}
                    style={{ objectPosition: siteConfig.heroImagePosition || 'center center' }}
                    className="hidden md:block w-full h-full object-cover hover:scale-105 transition-transform duration-700"
                  />
                  <img
                    src={siteConfig.heroMobileImage || siteConfig.heroImage}
                    alt={siteConfig.heroHeadline}
                    style={{ objectPosition: siteConfig.heroImagePosition || 'center center' }}
                    className="md:hidden w-full h-full object-cover"
                  />
                </div>

                <div className="hidden sm:flex absolute -top-5 -left-5 w-16 h-16 rounded-full bg-[#FFF9F2] shadow-lg border border-[#E9DCCB] items-center justify-center animate-float-slow">
                  <CrochetFlowerAccent size={36} />
                </div>

                <div className="absolute -bottom-5 right-4 sm:right-8 bg-[#FFF9F2]/95 backdrop-blur-md px-5 py-3.5 rounded-2xl shadow-lg border border-[#E9DCCB] max-w-[230px]">
                  <p className="font-serif-editorial italic text-lg text-[#463832] leading-tight">
                    “Every stitch holds warmth & patience.”
                  </p>
                  <p className="text-[11px] uppercase tracking-widest text-[#C88F9B] font-semibold mt-1">
                    — Aastha Sharma
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* PROMOTIONAL BANNERS */}
      {activeBanners.length > 0 && (
        <section className="px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto my-6 space-y-6">
          {activeBanners.map((banner) => (
            <div
              key={banner.id}
              className="relative rounded-[32px] overflow-hidden border border-[#C88F9B]/35 bg-[#F5DDE0]/40 grid grid-cols-1 md:grid-cols-12 items-center shadow-xs"
            >
              <div className="md:col-span-7 p-6 sm:p-10 space-y-3">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/85 text-[11px] font-semibold uppercase tracking-wider text-[#C88F9B]">
                  <Sparkles className="w-3 h-3" /> Boutique Spotlight
                </span>
                <h3 className="font-serif-editorial text-2xl sm:text-4xl font-semibold text-[#463832]">
                  {banner.heading}
                </h3>
                <p className="text-sm text-[#463832]/80 leading-relaxed max-w-xl">
                  {banner.text}
                </p>
                {banner.buttonText && (
                  <div className="pt-2">
                    <button
                      onClick={() => handleNavigate('shop', { category: banner.destination || 'All' })}
                      className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest hover:bg-[#2f2521] transition"
                    >
                      {banner.buttonText}
                    </button>
                  </div>
                )}
              </div>
              {banner.image && (
                <div className="md:col-span-5 h-56 md:h-full">
                  <img src={banner.image} alt={banner.heading} className="w-full h-full object-cover" />
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      <CrochetStitchDivider />

      {/* D. FEATURED CATEGORIES */}
      {siteConfig.categoriesEnabled !== false && categories.length > 0 && (
        <section id="featured-categories" className="py-12 sm:py-16 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <span className="text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">Curated Collections</span>
            <h2 className="font-serif-editorial text-3xl sm:text-5xl font-semibold mt-2 text-[#463832]">
              {siteConfig.categoriesHeading || 'Crafted for Every Little Moment'}
            </h2>
            <p className="text-sm sm:text-base text-[#463832]/75 mt-3">
              {siteConfig.categoriesSubheading}
            </p>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
            {categories.map((cat) => (
              <div
                key={cat.id}
                onClick={() => handleNavigate('shop', { category: cat.id })}
                className="group cursor-pointer bg-white/80 rounded-3xl overflow-hidden border border-[#E9DCCB]/80 shadow-xs hover:shadow-xl transition-all duration-300 flex flex-col"
              >
                <div className="aspect-[4/3] overflow-hidden bg-[#E9DCCB]/40 relative">
                  <img
                    src={cat.image}
                    alt={cat.title}
                    loading="lazy"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                  />
                </div>
                <div className="p-5 flex-1 flex flex-col justify-between">
                  <div>
                    <h3 className="font-serif-editorial text-2xl font-semibold text-[#463832] group-hover:text-[#C88F9B] transition-colors">
                      {cat.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-[#463832]/75 mt-1.5 leading-relaxed">
                      {cat.shortDesc}
                    </p>
                  </div>
                  <div className="pt-4 mt-2 flex items-center text-xs font-semibold uppercase tracking-wider text-[#C88F9B] group-hover:translate-x-1 transition-transform">
                    <span>Explore</span>
                    <ChevronRight className="w-4 h-4 ml-1" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* E. FEATURED / BESTSELLERS PRODUCT GRID */}
      {siteConfig.featuredSectionEnabled !== false && (
        <section className="py-14 sm:py-20 px-4 sm:px-6 lg:px-8 bg-[#F5DDE0]/25 border-y border-[#E9DCCB]/60">
          <div className="max-w-7xl mx-auto">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
              <div>
                <span className="text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">Most Loved by You</span>
                <h2 className="font-serif-editorial text-3xl sm:text-5xl font-semibold mt-1 text-[#463832]">
                  {siteConfig.featuredSectionHeading || 'Timbells Bestsellers'}
                </h2>
              </div>
              <button
                onClick={() => handleNavigate('shop', { category: 'All' })}
                className="self-start md:self-auto px-6 py-3 rounded-full border border-[#463832] text-xs font-semibold uppercase tracking-widest hover:bg-[#463832] hover:text-[#FFF9F2] transition"
              >
                View All Creations ({products.length})
              </button>
            </div>

            {featuredProducts.length === 0 ? (
              <div className="bg-white/90 rounded-3xl border border-[#E9DCCB] p-10 text-center space-y-3">
                <CrochetFlowerAccent size={36} className="mx-auto" />
                <h3 className="font-serif-editorial text-2xl font-semibold">Fresh Creations Coming Soon ♡</h3>
                <p className="text-xs sm:text-sm text-[#463832]/75 max-w-md mx-auto">
                  Add your first handmade crochet creations in <strong>Admin Studio → Manage Products</strong>, or request a custom creation below!
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
                {featuredProducts.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    isWishlisted={wishlist.includes(product.id)}
                    onToggleWishlist={() => !isPreviewMode && onToggleWishlist(product.id, product.name)}
                    onAddToCart={() => !isPreviewMode && onAddToCart(product)}
                    onQuickView={() => !isPreviewMode && onQuickView(product)}
                    onOpenProduct={() => !isPreviewMode && onOpenProduct(product.id)}
                  />
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* F. ABOUT US / BRAND STORY SECTION */}
      {siteConfig.storyEnabled !== false && (
        <section className="py-16 sm:py-24 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
          <div className="bg-white/80 rounded-[36px] border border-[#E9DCCB] p-6 sm:p-12 lg:p-16 shadow-sm grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-5">
              <div className="rounded-[28px] overflow-hidden aspect-[4/4.3] shadow-lg border-4 border-[#FFF9F2]">
                <img
                  src={siteConfig.storyImage}
                  alt="Hands crocheting soft pastel yarn at Timbells studio"
                  loading="lazy"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
            <div className="lg:col-span-7 space-y-6">
              <div className="inline-flex items-center gap-2 text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">
                <CrochetFlowerAccent size={20} />
                <span>Behind The Hook</span>
              </div>
              <h2 className="font-serif-editorial text-3xl sm:text-5xl font-semibold text-[#463832] leading-tight">
                {siteConfig.storyHeadline}
              </h2>
              <p className="text-base sm:text-lg text-[#463832]/85 leading-relaxed">
                {siteConfig.storyBody}
              </p>
              <div className="pt-2 flex flex-wrap gap-4">
                <button
                  onClick={() => handleNavigate('story')}
                  className="px-7 py-3.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest hover:bg-[#2f2521] transition"
                >
                  {siteConfig.storyBtnText || 'Read Aastha’s Full Story'}
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* G. CUSTOM ORDER STUDIO SECTION */}
      {!isPreviewMode && (
        <div id="custom-order-studio">
          <CustomOrderSection
            whatsappNumber={siteConfig.whatsappNumber}
            whatsappDisplay={siteConfig.whatsappDisplay}
            currentCustomer={currentCustomer}
            onOpenAuthModal={onOpenAuthModal}
            onTrackQuote={onTrackQuote}
            onSubmitCustomOrder={onSubmitCustomOrder}
            onTriggerToast={onTriggerToast}
          />
        </div>
      )}

      {/* H. INSTAGRAM REELS & MOMENTS SHOWCASE */}
      {siteConfig.instagramEnabled !== false && (
        <section className="py-16 sm:py-24 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <span className="text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">
              {siteConfig.instagramHandle || '@tim.bells'}
            </span>
            <h2 className="font-serif-editorial text-3xl sm:text-5xl font-semibold mt-2 text-[#463832]">
              {siteConfig.instagramHeading || 'Little Moments from Instagram ♡'}
            </h2>
            <p className="text-sm sm:text-base text-[#463832]/75 mt-2">
              {siteConfig.instagramSubheading || 'Behind every stitch is a little story. Follow along!'}
            </p>
          </div>

          {instagramPosts.length > 0 && (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-4 sm:gap-6">
              {instagramPosts.slice(0, 6).map((post) => (
                <AutoPlayReelCard
                  key={post.id}
                  post={post}
                  isPreviewMode={isPreviewMode}
                  onOpenReel={onOpenReel}
                />
              ))}
            </div>
          )}

          <div className="text-center mt-10">
            <a
              href={siteConfig.instagramUrl || DEFAULT_INSTAGRAM}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-3 px-8 py-4 rounded-full bg-[#463832] hover:bg-[#2f2521] text-[#FFF9F2] text-xs sm:text-sm font-semibold uppercase tracking-[0.14em] shadow-md transition"
            >
              <InstagramIcon className="w-4 h-4 text-[#F5DDE0]" />
              <span>Follow Our Little World on Instagram</span>
            </a>
          </div>
        </section>
      )}

      {/* I. REVIEWS & NEWSLETTER */}
      {!isPreviewMode && (
        <section className="py-16 px-4 sm:px-6 lg:px-8 bg-[#E9DCCB]/35 border-t border-[#E9DCCB]">
          <div className="max-w-7xl mx-auto space-y-16">
            <div>
              <div className="text-center max-w-xl mx-auto mb-8 space-y-3">
                <span className="text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">Kind Words</span>
                <h2 className="font-serif-editorial text-3xl sm:text-4xl font-semibold">
                  Notes from Happy Hearts
                </h2>
                {onSubmitReview && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowReviewForm((prev) => !prev)}
                      className="px-6 py-2.5 rounded-full bg-[#463832] hover:bg-[#2f2521] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-xs transition inline-flex items-center gap-1.5"
                    >
                      <Star className="w-3.5 h-3.5 text-[#F5DDE0]" />
                      <span>{showReviewForm ? 'Close Review Form' : 'Write a Review'}</span>
                    </button>
                  </div>
                )}
              </div>

              {showReviewForm && onSubmitReview && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!homeRevName.trim() || !homeRevComment.trim()) return;
                    const chosenProduct = products.find((p) => p.id === homeRevProductId);
                    onSubmitReview({
                      id: `rev-${Date.now()}`,
                      productId: chosenProduct ? chosenProduct.id : 'general',
                      productName: chosenProduct ? chosenProduct.name : 'Timbells Boutique',
                      customerName: homeRevName.trim(),
                      rating: homeRevRating,
                      comment: homeRevComment.trim(),
                      date: new Date().toISOString().slice(0, 10),
                      approved: false
                    });
                    setHomeRevComment('');
                    setShowReviewForm(false);
                  }}
                  className="max-w-xl mx-auto mb-10 bg-[#FFF9F2] p-6 sm:p-8 rounded-3xl border border-[#E9DCCB] space-y-4 shadow-sm"
                >
                  <h3 className="font-serif-editorial text-2xl font-semibold">Share Your Experience ♡</h3>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button key={star} type="button" onClick={() => setHomeRevRating(star)} className="p-1">
                        <Star className={`w-5 h-5 ${star <= homeRevRating ? 'text-[#C88F9B] fill-current' : 'text-[#E9DCCB]'}`} />
                      </button>
                    ))}
                    <span className="text-xs text-[#463832]/70 ml-2">{homeRevRating}/5 Stars</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm">
                    <input
                      required
                      value={homeRevName}
                      onChange={(e) => setHomeRevName(e.target.value)}
                      placeholder="Your Name *"
                      className="px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]"
                    />
                    <select
                      value={homeRevProductId}
                      onChange={(e) => setHomeRevProductId(e.target.value)}
                      className="px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]"
                    >
                      <option value="">General Store Experience</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                  <textarea
                    required
                    rows={3}
                    value={homeRevComment}
                    onChange={(e) => setHomeRevComment(e.target.value)}
                    placeholder="What did you love about your handmade piece?"
                    className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-xs sm:text-sm"
                  />
                  <button type="submit" className="px-7 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest">
                    Submit Review
                  </button>
                </form>
              )}

              {reviews.length === 0 ? (
                <div className="max-w-xl mx-auto bg-[#FFF9F2] p-8 rounded-3xl border border-[#E9DCCB] text-center text-xs sm:text-sm text-[#463832]/75">
                  No reviews published yet — be the first to share a kind word about Timbells ♡
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {reviews.slice(0, 4).map((rev) => (
                    <div key={rev.id} className="bg-[#FFF9F2] p-6 sm:p-8 rounded-3xl border border-[#E9DCCB] shadow-xs">
                      <div className="flex items-center gap-1 text-[#C88F9B] mb-3">
                        {Array.from({ length: rev.rating }).map((_, idx) => (
                          <Star key={idx} className="w-4 h-4 fill-current" />
                        ))}
                      </div>
                      <p className="font-serif-editorial italic text-xl text-[#463832] leading-relaxed">
                        “{rev.comment}”
                      </p>
                      <div className="mt-4 pt-4 border-t border-[#E9DCCB]/70 flex items-center justify-between text-xs">
                        <span className="font-semibold text-[#463832]">{rev.customerName}</span>
                        <span className="text-[#C88F9B]">{rev.productName}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              <div className="bg-[#F5DDE0]/55 rounded-3xl p-8 sm:p-10 border border-[#C88F9B]/30 flex flex-col justify-between">
                <div className="space-y-4">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/80 text-xs font-semibold text-[#463832]">
                    <Gift className="w-3.5 h-3.5 text-[#C88F9B]" /> Thoughtful Gifting
                  </span>
                  <h3 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[#463832]">
                    Send a Keepsake That Never Fades
                  </h3>
                  <p className="text-sm sm:text-base text-[#463832]/80 leading-relaxed">
                    Add a handwritten gift note at checkout and we’ll wrap every order in boutique ribbon & tissue.
                  </p>
                </div>
                <div className="pt-6">
                  <button
                    onClick={() => handleNavigate('shop', { category: 'Crochet Bouquets' })}
                    className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest"
                  >
                    Explore Gift Bouquets
                  </button>
                </div>
              </div>

              <div className="bg-[#FFF9F2] rounded-3xl p-8 sm:p-10 border border-[#E9DCCB] flex flex-col justify-between">
                <div className="space-y-3">
                  <span className="text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">Timbells Postcards</span>
                  <h3 className="font-serif-editorial text-3xl sm:text-4xl font-semibold text-[#463832]">
                    Letters, Little Creations & Lots of Love.
                  </h3>
                  <p className="text-sm text-[#463832]/75">
                    Be the first to know when limited seasonal drops open and receive gentle studio notes.
                  </p>
                </div>
                {newsletterSubscribed ? (
                  <div className="mt-6 p-4 rounded-2xl bg-[#A8B5A0]/25 border border-[#A8B5A0] text-sm font-medium flex items-center gap-2">
                    <CheckCircle2 className="w-5 h-5" />
                    <span>You’re on the list! Thank you for joining our cozy corner ♡</span>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!newsletterEmail.includes('@')) return;
                      setNewsletterSubscribed(true);
                      setNewsletterEmail('');
                      onTriggerToast('Welcome to the Timbells letter club ♡');
                    }}
                    className="mt-6 flex flex-col sm:flex-row gap-3"
                  >
                    <input
                      type="email"
                      required
                      value={newsletterEmail}
                      onChange={(e) => setNewsletterEmail(e.target.value)}
                      placeholder="Enter your email address..."
                      className="flex-1 px-5 py-3.5 rounded-full bg-white border border-[#E9DCCB] text-sm focus:outline-none focus:border-[#C88F9B]"
                    />
                    <button
                      type="submit"
                      className="px-7 py-3.5 rounded-full bg-[#C88F9B] hover:bg-[#b57b88] text-white text-xs font-semibold uppercase tracking-widest"
                    >
                      Subscribe
                    </button>
                  </form>
                )}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

// ============================================================================
// 6. SHOP VIEW & REUSABLE PRODUCT COMPONENTS
// ============================================================================

function ShopView({
  categories,
  products,
  allCount,
  selectedCategory,
  setSelectedCategory,
  selectedColor,
  setSelectedColor,
  maxPriceFilter,
  setMaxPriceFilter,
  onlyInStock,
  setOnlyInStock,
  onlyCustomisable,
  setOnlyCustomisable,
  sortBy,
  setSortBy,
  shopSearch,
  setShopSearch,
  wishlist,
  onToggleWishlist,
  onAddToCart,
  onQuickView,
  onOpenProduct
}) {
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
      <div className="text-center max-w-2xl mx-auto mb-10">
        <span className="text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">Handmade Catalogue</span>
        <h1 className="font-serif-editorial text-4xl sm:text-5xl font-semibold mt-2 text-[#463832]">
          {selectedCategory === 'All' ? 'All Handmade Creations' : selectedCategory}
        </h1>
        <p className="text-xs sm:text-sm text-[#463832]/75 mt-2">
          Showing {products.length} of {allCount} handcrafted designs
        </p>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-3 mb-6">
        <button
          onClick={() => setSelectedCategory('All')}
          className={`px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap transition ${
            selectedCategory === 'All'
              ? 'bg-[#463832] text-[#FFF9F2]'
              : 'bg-white border border-[#E9DCCB] text-[#463832] hover:border-[#C88F9B]'
          }`}
        >
          All Creations
        </button>
        {categories.map((cat) => (
          <button
            key={cat.id}
            onClick={() => setSelectedCategory(cat.id)}
            className={`px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap transition ${
              selectedCategory === cat.id
                ? 'bg-[#463832] text-[#FFF9F2]'
                : 'bg-white border border-[#E9DCCB] text-[#463832] hover:border-[#C88F9B]'
            }`}
          >
            {cat.title}
          </button>
        ))}
      </div>

      <div className="bg-white/85 rounded-3xl border border-[#E9DCCB] p-4 mb-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-center text-xs">
        <div className="relative">
          <Search className="w-4 h-4 text-[#C88F9B] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={shopSearch}
            onChange={(e) => setShopSearch(e.target.value)}
            placeholder="Search flowers, bags, charms..."
            className="w-full pl-9 pr-3 py-2.5 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] focus:outline-none focus:border-[#C88F9B]"
          />
        </div>

        <select
          value={selectedColor}
          onChange={(e) => setSelectedColor(e.target.value)}
          className="px-4 py-2.5 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] font-medium"
        >
          <option value="All">All Yarn Colours</option>
          {Object.keys(COLOR_SWATCHES).map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>

        <div className="px-3">
          <div className="flex justify-between font-semibold mb-1">
            <span>Max Price</span>
            <span className="text-[#C88F9B]">{formatINR(maxPriceFilter)}</span>
          </div>
          <input
            type="range"
            min="250"
            max="3000"
            step="50"
            value={maxPriceFilter}
            onChange={(e) => setMaxPriceFilter(Number(e.target.value))}
            className="w-full accent-[#C88F9B]"
          />
        </div>

        <div className="flex flex-wrap gap-3 px-2">
          <label className="flex items-center gap-1.5 font-medium cursor-pointer">
            <input type="checkbox" checked={onlyInStock} onChange={(e) => setOnlyInStock(e.target.checked)} className="accent-[#C88F9B]" />
            <span>In Stock</span>
          </label>
          <label className="flex items-center gap-1.5 font-medium cursor-pointer">
            <input type="checkbox" checked={onlyCustomisable} onChange={(e) => setOnlyCustomisable(e.target.checked)} className="accent-[#C88F9B]" />
            <span>Customisable</span>
          </label>
        </div>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          className="px-4 py-2.5 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] font-medium"
        >
          <option value="featured">Sort: Featured</option>
          <option value="newest">Sort: Newest Arrivals</option>
          <option value="price-asc">Price: Low to High</option>
          <option value="price-desc">Price: High to Low</option>
        </select>
      </div>

      {products.length === 0 ? (
        <div className="bg-white rounded-3xl border border-[#E9DCCB] p-12 text-center space-y-4">
          <CrochetFlowerAccent size={40} className="mx-auto" />
          <h3 className="font-serif-editorial text-2xl font-semibold">No creations matched those filters</h3>
          <p className="text-xs sm:text-sm text-[#463832]/75 max-w-md mx-auto">
            Try resetting your colour or price filters, or request a custom handmade piece tailored to your exact idea.
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedCategory('All');
              setSelectedColor('All');
              setMaxPriceFilter(3000);
              setOnlyInStock(false);
              setOnlyCustomisable(false);
              setShopSearch('');
            }}
            className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
          {products.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              isWishlisted={wishlist.includes(product.id)}
              onToggleWishlist={() => onToggleWishlist(product.id, product.name)}
              onAddToCart={() => onAddToCart(product)}
              onQuickView={() => onQuickView(product)}
              onOpenProduct={() => onOpenProduct(product.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function CrochetFlowerAccent({ size = 28, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
      <circle cx="24" cy="11" r="7" fill="#F5DDE0" stroke="#C88F9B" strokeWidth="1.5" />
      <circle cx="36" cy="20" r="7" fill="#F5DDE0" stroke="#C88F9B" strokeWidth="1.5" />
      <circle cx="31" cy="34" r="7" fill="#F5DDE0" stroke="#C88F9B" strokeWidth="1.5" />
      <circle cx="17" cy="34" r="7" fill="#F5DDE0" stroke="#C88F9B" strokeWidth="1.5" />
      <circle cx="12" cy="20" r="7" fill="#F5DDE0" stroke="#C88F9B" strokeWidth="1.5" />
      <circle cx="24" cy="24" r="6" fill="#E9DCCB" stroke="#463832" strokeWidth="1.5" />
    </svg>
  );
}

function CrochetStitchDivider() {
  return (
    <div className="max-w-4xl mx-auto px-6 py-4 flex items-center justify-center gap-3 opacity-65" aria-hidden="true">
      <div className="h-px flex-1 border-b border-dashed border-[#C88F9B]" />
      <CrochetFlowerAccent size={22} />
      <div className="h-px flex-1 border-b border-dashed border-[#C88F9B]" />
    </div>
  );
}

function ProductCard({ product, isWishlisted, onToggleWishlist, onAddToCart, onQuickView, onOpenProduct }) {
  const discountPct =
    product.originalPrice && product.originalPrice > product.price
      ? Math.round(((product.originalPrice - product.price) / product.originalPrice) * 100)
      : 0;

  return (
    <div className="group bg-white rounded-2xl sm:rounded-3xl border border-[#E9DCCB]/90 overflow-hidden shadow-xs hover:shadow-xl transition-all duration-300 flex flex-col">
      <div className="relative aspect-square sm:aspect-[4/4.6] bg-[#E9DCCB]/30 overflow-hidden">
        <img
          src={product.images?.[0]}
          alt={product.name}
          loading="lazy"
          onClick={onOpenProduct}
          className="w-full h-full object-cover cursor-pointer group-hover:scale-105 transition-transform duration-500"
        />

        <div className="absolute top-2 left-2 sm:top-3 sm:left-3 flex flex-col gap-1">
          {product.customisable && (
            <span className="px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full bg-[#FFF9F2]/95 backdrop-blur-xs text-[#463832] text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider border border-[#E9DCCB]">
              Customisable ♡
            </span>
          )}
          {discountPct > 0 && (
            <span className="px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full bg-[#C88F9B] text-white text-[9px] sm:text-[10px] font-bold w-fit">
              {discountPct}% OFF
            </span>
          )}
        </div>

        <div className="absolute top-2 right-2 sm:top-3 sm:right-3 flex flex-col gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onToggleWishlist(); }}
            className={`w-7 h-7 sm:w-9 sm:h-9 rounded-full backdrop-blur-xs flex items-center justify-center shadow-xs transition ${
              isWishlisted ? 'bg-[#C88F9B] text-white' : 'bg-[#FFF9F2]/90 text-[#463832] hover:bg-[#F5DDE0]'
            }`}
            aria-label="Toggle wishlist"
          >
            <Heart className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${isWishlisted ? 'fill-current' : ''}`} />
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onQuickView(); }}
            className="w-7 h-7 sm:w-9 sm:h-9 rounded-full bg-[#FFF9F2]/90 hover:bg-[#F5DDE0] text-[#463832] backdrop-blur-xs flex items-center justify-center shadow-xs transition"
            aria-label="Quick view"
          >
            <Eye className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>
        </div>
      </div>

      <div className="p-3 sm:p-5 flex-1 flex flex-col justify-between space-y-2.5 sm:space-y-3">
        <div>
          <span className="text-[9px] sm:text-[10px] uppercase tracking-widest text-[#C88F9B] font-semibold line-clamp-1">
            {product.category}
          </span>
          <h3
            onClick={onOpenProduct}
            className="font-serif-editorial text-base sm:text-2xl font-semibold text-[#463832] hover:text-[#C88F9B] transition-colors cursor-pointer leading-snug mt-0.5 line-clamp-2"
          >
            {product.name}
          </h3>

          {product.colors?.length > 0 && (
            <div className="flex items-center gap-1 sm:gap-1.5 mt-1.5 sm:mt-2">
              {product.colors.slice(0, 5).map((col) => (
                <span
                  key={col}
                  title={col}
                  style={{ backgroundColor: COLOR_SWATCHES[col] || '#E9DCCB' }}
                  className="w-3 h-3 sm:w-3.5 sm:h-3.5 rounded-full border border-[#463832]/25"
                />
              ))}
            </div>
          )}
        </div>

        <div className="pt-2 border-t border-[#E9DCCB]/60 flex items-center justify-between gap-1.5 sm:gap-2">
          <div className="min-w-0">
            <span className="text-sm sm:text-base font-bold text-[#463832]">{formatINR(product.price)}</span>
            {product.originalPrice && product.originalPrice > product.price && (
              <span className="ml-1 text-[10px] sm:text-xs line-through text-[#463832]/45">
                {formatINR(product.originalPrice)}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onAddToCart}
            disabled={product.stock <= 0}
            className="px-2.5 py-1.5 sm:px-4 sm:py-2 rounded-full bg-[#463832] hover:bg-[#2f2521] disabled:opacity-40 text-[#FFF9F2] text-[11px] sm:text-xs font-semibold transition flex items-center gap-1 shrink-0"
          >
            <ShoppingBag className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
            <span>{product.stock > 0 ? 'Add' : 'Sold'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 7. PRODUCT DETAIL, CUSTOM ORDER, TRACKING, STORY & MODALS
// ============================================================================

function ProductDetailView({
  product,
  allProducts,
  reviews,
  recentlyViewedIds,
  wishlist,
  whatsappNumber,
  onToggleWishlist,
  onAddToCart,
  onOpenProduct,
  onNavigate,
  onSubmitReview
}) {
  const [selectedImgIdx, setSelectedImgIdx] = useState(0);
  const [selectedColor, setSelectedColor] = useState(product?.colors?.[0] || 'Blush Pink');
  const [qty, setQty] = useState(1);
  const [customNote, setCustomNote] = useState('');
  const [revName, setRevName] = useState('');
  const [revRating, setRevRating] = useState(5);
  const [revComment, setRevComment] = useState('');

  useEffect(() => {
    setSelectedImgIdx(0);
    setSelectedColor(product?.colors?.[0] || 'Blush Pink');
    setQty(1);
    setCustomNote('');
  }, [product?.id]);

  if (!product) return null;

  const productReviews = reviews.filter((r) => r.productId === product.id);
  const related = allProducts.filter((p) => p.category === product.category && p.id !== product.id).slice(0, 4);
  const recentItems = recentlyViewedIds
    .map((id) => allProducts.find((p) => p.id === id))
    .filter((p) => p && p.id !== product.id)
    .slice(0, 4);

  const whatsappDirectMsg = `Hi Aastha! ♡ I'd love to order:\n• Product: ${product.name} (${product.sku})\n• Colour: ${selectedColor}\n• Quantity: ${qty}\n• Price: ${formatINR(product.price * qty)}${customNote ? `\n• Personalisation: ${customNote}` : ''}`;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-14 space-y-12 sm:space-y-16">
      <div className="flex items-center gap-2 text-xs text-[#463832]/70">
        <button onClick={() => onNavigate('home')} className="hover:text-[#C88F9B]">Home</button>
        <ChevronRight className="w-3.5 h-3.5" />
        <button onClick={() => onNavigate('shop', { category: product.category })} className="hover:text-[#C88F9B]">
          {product.category}
        </button>
        <ChevronRight className="w-3.5 h-3.5" />
        <span className="font-semibold text-[#463832] truncate">{product.name}</span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-start">
        <div className="lg:col-span-6 space-y-3 sm:space-y-4">
          <div className="max-w-xs sm:max-w-md lg:max-w-none mx-auto aspect-[4/3.6] sm:aspect-[4/4.3] rounded-3xl sm:rounded-[32px] overflow-hidden bg-white border border-[#E9DCCB] shadow-sm">
            <img src={product.images?.[selectedImgIdx] || product.images?.[0]} alt={product.name} className="w-full h-full object-cover" />
          </div>
          {product.images?.length > 1 && (
            <div className="flex justify-center lg:justify-start gap-2.5 sm:gap-3 overflow-x-auto">
              {product.images.map((img, i) => (
                <button
                  key={i}
                  onClick={() => setSelectedImgIdx(i)}
                  className={`w-16 h-16 sm:w-20 sm:h-20 rounded-2xl overflow-hidden border-2 shrink-0 ${
                    selectedImgIdx === i ? 'border-[#C88F9B]' : 'border-[#E9DCCB]'
                  }`}
                >
                  <img src={img} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-6 space-y-6">
          <div>
            <span className="text-xs uppercase tracking-[0.2em] text-[#C88F9B] font-semibold">
              {product.category} • SKU {product.sku}
            </span>
            <h1 className="font-serif-editorial text-3xl sm:text-5xl font-semibold text-[#463832] mt-1 leading-tight">
              {product.name}
            </h1>
            <div className="flex items-baseline gap-3 mt-3">
              <span className="text-2xl sm:text-3xl font-bold text-[#463832]">{formatINR(product.price)}</span>
              {product.originalPrice && product.originalPrice > product.price && (
                <span className="text-base line-through text-[#463832]/45">{formatINR(product.originalPrice)}</span>
              )}
              <span className="text-xs px-2.5 py-1 rounded-full bg-[#A8B5A0]/30 font-semibold">
                {product.stock > 0 ? `${product.stock} available` : 'Made to order'}
              </span>
            </div>
          </div>

          <p className="text-sm sm:text-base text-[#463832]/85 leading-relaxed">{product.description}</p>

          {product.colors?.length > 0 && (
            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wider block">
                Yarn Colour: <span className="text-[#C88F9B]">{selectedColor}</span>
              </label>
              <div className="flex flex-wrap gap-2">
                {product.colors.map((col) => (
                  <button
                    key={col}
                    type="button"
                    onClick={() => setSelectedColor(col)}
                    className={`px-3.5 py-2 rounded-full text-xs font-medium flex items-center gap-2 border transition ${
                      selectedColor === col
                        ? 'border-[#463832] bg-[#463832] text-[#FFF9F2]'
                        : 'border-[#E9DCCB] bg-white text-[#463832]'
                    }`}
                  >
                    <span style={{ backgroundColor: COLOR_SWATCHES[col] || '#E9DCCB' }} className="w-3.5 h-3.5 rounded-full border border-black/15" />
                    <span>{col}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {product.customisable && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider block">
                Personalisation / Gift Tag Note (Optional)
              </label>
              <input
                type="text"
                value={customNote}
                onChange={(e) => setCustomNote(e.target.value)}
                placeholder="Add initials, custom colour request, or handwritten card message..."
                className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-4 pt-2">
            <div className="flex items-center bg-white border border-[#E9DCCB] rounded-full px-3 py-2">
              <button onClick={() => setQty(Math.max(1, qty - 1))} className="p-1"><Minus className="w-4 h-4" /></button>
              <span className="px-4 text-sm font-bold">{qty}</span>
              <button onClick={() => setQty(qty + 1)} className="p-1"><Plus className="w-4 h-4" /></button>
            </div>

            <button
              onClick={() => onAddToCart(product, { color: selectedColor, qty, customNote })}
              className="flex-1 min-w-[180px] py-4 px-6 rounded-full bg-[#463832] hover:bg-[#2f2521] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md transition flex items-center justify-center gap-2"
            >
              <ShoppingBag className="w-4 h-4" />
              <span>Add to Shopping Bag</span>
            </button>

            <button
              onClick={() => onToggleWishlist(product.id, product.name)}
              className={`p-4 rounded-full border transition ${
                wishlist.includes(product.id)
                  ? 'bg-[#C88F9B] text-white border-[#C88F9B]'
                  : 'bg-white border-[#E9DCCB] text-[#463832]'
              }`}
              aria-label="Save to wishlist"
            >
              <Heart className={`w-5 h-5 ${wishlist.includes(product.id) ? 'fill-current' : ''}`} />
            </button>
          </div>

          <a
            href={buildWhatsAppUrl(whatsappDirectMsg, whatsappNumber)}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full py-3.5 px-6 rounded-full bg-[#A8B5A0]/35 hover:bg-[#A8B5A0]/55 border border-[#A8B5A0] text-[#463832] text-xs font-semibold uppercase tracking-widest flex items-center justify-center gap-2 transition"
          >
            <MessageCircle className="w-4 h-4" />
            <span>Order Directly via WhatsApp</span>
          </a>

          <div className="p-4 rounded-2xl bg-white/80 border border-[#E9DCCB] grid grid-cols-2 gap-3 text-xs">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#C88F9B]" />
              <span>Prep time: <strong>{product.prepTime}</strong></span>
            </div>
            <div className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-[#C88F9B]" />
              <span>Pan-India tracked delivery</span>
            </div>
          </div>
        </div>
      </div>

      {/* Customer Reviews */}
      <div className="bg-white/85 rounded-3xl border border-[#E9DCCB] p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-7 space-y-4">
          <h3 className="font-serif-editorial text-3xl font-semibold">Customer Love ({productReviews.length})</h3>
          {productReviews.length === 0 ? (
            <p className="text-sm text-[#463832]/70">Be the first to share a note about this handmade creation ♡</p>
          ) : (
            productReviews.map((r) => (
              <div key={r.id} className="p-4 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]">
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-bold">{r.customerName}</span>
                  <span className="text-[#C88F9B]">{'★'.repeat(r.rating)}</span>
                </div>
                <p className="text-sm text-[#463832]/85">{r.comment}</p>
              </div>
            ))
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!revName.trim() || !revComment.trim()) return;
            onSubmitReview({
              id: `rev-${Date.now()}`,
              productId: product.id,
              productName: product.name,
              customerName: revName,
              rating: revRating,
              comment: revComment,
              date: new Date().toISOString().slice(0, 10),
              approved: false
            });
            setRevName('');
            setRevComment('');
          }}
          className="lg:col-span-5 space-y-3 text-xs bg-[#FFF9F2] p-5 rounded-2xl border border-[#E9DCCB]"
        >
          <h4 className="font-serif-editorial text-2xl font-semibold">Write a Review</h4>
          <input required value={revName} onChange={(e) => setRevName(e.target.value)} placeholder="Your Name" className="w-full px-4 py-2.5 rounded-xl bg-white border border-[#E9DCCB]" />
          <select value={revRating} onChange={(e) => setRevRating(Number(e.target.value))} className="w-full px-4 py-2.5 rounded-xl bg-white border border-[#E9DCCB]">
            <option value={5}>5 ★ — Loved every stitch</option>
            <option value={4}>4 ★ — Very sweet</option>
            <option value={3}>3 ★ — Good</option>
          </select>
          <textarea required rows={3} value={revComment} onChange={(e) => setRevComment(e.target.value)} placeholder="Share your experience..." className="w-full px-4 py-2.5 rounded-xl bg-white border border-[#E9DCCB]" />
          <button type="submit" className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] font-semibold uppercase tracking-widest">
            Submit Review
          </button>
        </form>
      </div>

      {related.length > 0 && (
        <div className="space-y-6">
          <h3 className="font-serif-editorial text-3xl font-semibold">More from {product.category}</h3>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
            {related.map((item) => (
              <ProductCard
                key={item.id}
                product={item}
                isWishlisted={wishlist.includes(item.id)}
                onToggleWishlist={() => onToggleWishlist(item.id, item.name)}
                onAddToCart={() => onAddToCart(item)}
                onQuickView={() => onOpenProduct(item.id)}
                onOpenProduct={() => onOpenProduct(item.id)}
              />
            ))}
          </div>
        </div>
      )}

      {recentItems.length > 0 && (
        <div className="space-y-6">
          <h3 className="font-serif-editorial text-3xl font-semibold">Recently Viewed</h3>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
            {recentItems.map((item) => (
              <ProductCard
                key={item.id}
                product={item}
                isWishlisted={wishlist.includes(item.id)}
                onToggleWishlist={() => onToggleWishlist(item.id, item.name)}
                onAddToCart={() => onAddToCart(item)}
                onQuickView={() => onOpenProduct(item.id)}
                onOpenProduct={() => onOpenProduct(item.id)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CustomOrderSection({
  whatsappNumber,
  whatsappDisplay,
  currentCustomer = null,
  onOpenAuthModal,
  onTrackQuote,
  onSubmitCustomOrder,
  onTriggerToast
}) {
  const [form, setForm] = useState({
    customerName: currentCustomer?.name || '',
    whatsapp: currentCustomer?.phone || '',
    email: currentCustomer?.email || '',
    productType: 'Custom flower bouquets',
    colors: '',
    quantity: '1',
    budget: '₹500 – ₹1,500',
    deliveryDate: '',
    description: '',
    referenceImage: ''
  });
  const [submittedConfirmation, setSubmittedConfirmation] = useState(null);

  useEffect(() => {
    if (currentCustomer) {
      setForm((prev) => ({
        ...prev,
        customerName: prev.customerName || currentCustomer.name || '',
        whatsapp: prev.whatsapp || currentCustomer.phone || '',
        email: prev.email || currentCustomer.email || ''
      }));
    }
  }, [currentCustomer]);

  const customTypes = [
    'Custom flower bouquets',
    'Personalised keychains',
    'Custom bag charms',
    'Custom mufflers',
    'Custom beanies',
    'Personalised gifts',
    'Custom crochet toys',
    'Something completely unique'
  ];

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!currentCustomer) {
      onTriggerToast('Please Sign In or Create an Account to save & track your custom quote ♡');
      if (onOpenAuthModal) onOpenAuthModal('signup');
      return;
    }
    if (!form.customerName.trim() || !form.whatsapp.trim() || !form.description.trim()) {
      onTriggerToast('Please fill in your name, WhatsApp number, and idea details.');
      return;
    }

    const enquiryId = `CST-${Math.floor(210 + Math.random() * 780)}`;
    const record = {
      id: enquiryId,
      customerUid: currentCustomer?.uid || null,
      customerId: currentCustomer?.id || null,
      ...form,
      status: 'New Enquiry',
      date: new Date().toISOString().slice(0, 10)
    };
    onSubmitCustomOrder(record);

    const waText = [
      `Hi Aastha! ♡ I'd love to request a Custom Crochet Order on Timbells:`,
      `• Ref ID: ${enquiryId}`,
      `• Name: ${form.customerName}`,
      `• WhatsApp: ${form.whatsapp}`,
      form.email ? `• Email: ${form.email}` : null,
      `• Creation Type: ${form.productType}`,
      `• Preferred Colours: ${form.colors || 'Open to suggestions'}`,
      `• Quantity: ${form.quantity}`,
      `• Budget Range: ${form.budget}`,
      form.deliveryDate ? `• Needed By: ${form.deliveryDate}` : null,
      `• Idea Details: ${form.description}`,
      form.referenceImage ? `• (Reference photo uploaded in studio form)` : null
    ]
      .filter(Boolean)
      .join('\n');

    const waUrl = buildWhatsAppUrl(waText, whatsappNumber);
    setSubmittedConfirmation({ id: enquiryId, waUrl });
    onTriggerToast('Custom request prepared! Opening WhatsApp ♡');
    window.open(waUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <section className="py-14 sm:py-20 px-4 sm:px-6 lg:px-8 max-w-6xl mx-auto">
      <div className="bg-gradient-to-br from-[#F5DDE0]/45 via-[#FFF9F2] to-[#E9DCCB]/45 rounded-[36px] border border-[#C88F9B]/35 p-6 sm:p-12 shadow-sm">
        <div className="text-center max-w-2xl mx-auto mb-10">
          <span className="text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">Bespoke Studio</span>
          <h2 className="font-serif-editorial text-3xl sm:text-5xl font-semibold mt-2 text-[#463832]">
            Dream It. We’ll Crochet It.
          </h2>
          <p className="text-sm sm:text-base text-[#463832]/80 mt-2">
            Have something special in mind? Tell us your idea, and let’s turn it into something handmade.
          </p>
        </div>

        <div className="flex flex-wrap justify-center gap-2 mb-8">
          {customTypes.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setForm({ ...form, productType: t })}
              className={`px-4 py-2 rounded-full text-xs font-semibold transition ${
                form.productType === t
                  ? 'bg-[#463832] text-[#FFF9F2]'
                  : 'bg-white/90 border border-[#E9DCCB] text-[#463832] hover:border-[#C88F9B]'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        {submittedConfirmation ? (
          <div className="bg-white rounded-3xl border border-[#E9DCCB] p-8 text-center max-w-lg mx-auto space-y-4">
            <CheckCircle2 className="w-12 h-12 text-[#A8B5A0] mx-auto" />
            <h3 className="font-serif-editorial text-3xl font-semibold">Enquiry {submittedConfirmation.id} Ready!</h3>
            <p className="text-sm text-[#463832]/80">
              Your custom order brief has been saved and formatted for Aastha on WhatsApp ({whatsappDisplay}).
            </p>
            <div className="flex flex-wrap justify-center gap-3 pt-2">
              <a
                href={submittedConfirmation.waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest inline-flex items-center gap-2"
              >
                <MessageCircle className="w-4 h-4" /> Open WhatsApp Chat
              </a>
              {onTrackQuote && (
                <button
                  type="button"
                  onClick={() => onTrackQuote(submittedConfirmation.id)}
                  className="px-5 py-3 rounded-full border border-[#463832] text-xs font-semibold uppercase tracking-widest"
                >
                  Track Quote Status
                </button>
              )}
              <button
                type="button"
                onClick={() => setSubmittedConfirmation(null)}
                className="px-5 py-3 rounded-full border border-[#E9DCCB] text-xs font-semibold"
              >
                Send Another Idea
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {!currentCustomer && (
              <div className="p-4 rounded-2xl bg-white border border-[#C88F9B]/40 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5 text-[#463832]">
                  <User className="w-4 h-4 text-[#C88F9B] shrink-0" />
                  <span><strong>Sign in or create an account</strong> to send a custom quote and track its live status in your profile.</span>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenAuthModal && onOpenAuthModal('login')}
                    className="px-4 py-2 rounded-full border border-[#463832] font-semibold"
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAuthModal && onOpenAuthModal('signup')}
                    className="px-4 py-2 rounded-full bg-[#463832] text-[#FFF9F2] font-semibold"
                  >
                    Sign Up
                  </button>
                </div>
              </div>
            )}
            <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs sm:text-sm">
            <div>
              <label className="font-semibold block mb-1">Your Name *</label>
              <input required value={form.customerName} onChange={(e) => setForm({ ...form, customerName: e.target.value })} placeholder="e.g. Riya Sharma" className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
            </div>
            <div>
              <label className="font-semibold block mb-1">WhatsApp Number *</label>
              <input required value={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.value })} placeholder="+91 98XXXXXXXX" className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
            </div>
            <div>
              <label className="font-semibold block mb-1">Email (Optional)</label>
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="you@example.com" className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
            </div>
            <div>
              <label className="font-semibold block mb-1">Preferred Colours</label>
              <input value={form.colors} onChange={(e) => setForm({ ...form, colors: e.target.value })} placeholder="e.g. Blush pink, warm ivory & sage" className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
            </div>
            <div>
              <label className="font-semibold block mb-1">Quantity</label>
              <input value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} placeholder="1" className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
            </div>
            <div>
              <label className="font-semibold block mb-1">Budget Range</label>
              <select value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]">
                <option>Under ₹500</option>
                <option>₹500 – ₹1,500</option>
                <option>₹1,500 – ₹2,500</option>
                <option>₹2,500+</option>
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="font-semibold block mb-1">Required Delivery Date (Optional)</label>
              <input type="date" value={form.deliveryDate} onChange={(e) => setForm({ ...form, deliveryDate: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
            </div>
            <div className="md:col-span-2">
              <label className="font-semibold block mb-1">Describe Your Custom Idea *</label>
              <textarea required rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Tell Aastha about flower types, character details, gift occasion, or initials..." className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
            </div>
            <div className="md:col-span-2">
              <DeviceImageUploader
                label="Upload Inspiration / Reference Photo from Device (Optional)"
                helperText="Select a sketch or photo from your phone or laptop"
                value={form.referenceImage}
                onChange={(img) => setForm({ ...form, referenceImage: img })}
              />
            </div>
            <div className="md:col-span-2 pt-2 text-center">
              <button type="submit" className="w-full sm:w-auto px-10 py-4 rounded-full bg-[#463832] hover:bg-[#2f2521] text-[#FFF9F2] text-xs sm:text-sm font-semibold uppercase tracking-[0.14em] shadow-md inline-flex items-center justify-center gap-2 transition">
                <Send className="w-4 h-4 text-[#F5DDE0]" />
                <span>{currentCustomer ? 'Send Custom Idea via WhatsApp' : 'Sign In / Up to Send Custom Quote'}</span>
              </button>
            </div>
          </form>
          </div>
        )}
      </div>
    </section>
  );
}

const CUSTOM_QUOTE_STAGES = [
  'New Enquiry',
  'In Discussion',
  'Quote Sent',
  'Confirmed & Crafting',
  'Completed'
];

function OrderTrackingView({ orders, customEnquiries = [], whatsappDisplay, initialQuery = '' }) {
  const [queryId, setQueryId] = useState(initialQuery || 'TMB-1042');
  useEffect(() => {
    if (initialQuery) setQueryId(initialQuery);
  }, [initialQuery]);

  const q = queryId.trim().toLowerCase();
  const foundOrder = q
    ? orders.find((o) => o.id?.toLowerCase() === q || (o.mobile && o.mobile.includes(queryId.trim())))
    : null;
  const foundQuote = !foundOrder && q
    ? customEnquiries.find((e) => e.id?.toLowerCase() === q || (e.whatsapp && e.whatsapp.includes(queryId.trim())))
    : null;

  const currentStageIdx = foundOrder ? ORDER_STAGES.indexOf(foundOrder.status) : -1;
  const currentQuoteStageIdx = foundQuote ? CUSTOM_QUOTE_STAGES.indexOf(foundQuote.status) : -1;

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12 sm:py-16 space-y-8">
      <div className="text-center space-y-2">
        <span className="text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">Live Stitch Progress</span>
        <h1 className="font-serif-editorial text-4xl sm:text-5xl font-semibold">Track Your Order or Custom Quote</h1>
        <p className="text-xs sm:text-sm text-[#463832]/75">
          Enter your Order ID (e.g. TMB-1042), Custom Quote ID (e.g. CST-209), or mobile number.
        </p>
      </div>

      <div className="flex gap-2 max-w-md mx-auto">
        <input
          value={queryId}
          onChange={(e) => setQueryId(e.target.value)}
          placeholder="Order ID (TMB-...) or Quote ID (CST-...)"
          className="flex-1 px-5 py-3.5 rounded-full bg-white border border-[#E9DCCB] text-sm"
        />
      </div>

      {foundOrder ? (
        <div className="bg-white rounded-[32px] border border-[#E9DCCB] p-6 sm:p-8 space-y-6 shadow-xs">
          <div className="flex flex-wrap justify-between gap-2 pb-4 border-b border-[#E9DCCB]">
            <div>
              <span className="text-xs text-[#C88F9B] font-bold">ORDER {foundOrder.id}</span>
              <h3 className="font-serif-editorial text-2xl font-semibold">{foundOrder.customerName}</h3>
              <p className="text-xs text-[#463832]/70">{foundOrder.city}, {foundOrder.state}</p>
            </div>
            <div className="text-right text-xs">
              <p className="font-bold text-sm">{formatINR(foundOrder.total)}</p>
              <p className="text-[#463832]/70">Tracking: {foundOrder.trackingId || 'Preparing'}</p>
            </div>
          </div>

          <div className="space-y-3">
            {ORDER_STAGES.map((stage, idx) => {
              const done = currentStageIdx >= idx;
              return (
                <div key={stage} className="flex items-center gap-3">
                  <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${done ? 'bg-[#463832] text-[#FFF9F2]' : 'bg-[#E9DCCB]/50 text-[#463832]/50'}`}>
                    {done ? <Check className="w-4 h-4" /> : idx + 1}
                  </div>
                  <span className={`text-sm ${done ? 'font-semibold text-[#463832]' : 'text-[#463832]/50'}`}>
                    {stage}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : foundQuote ? (
        <div className="bg-white rounded-[32px] border border-[#E9DCCB] p-6 sm:p-8 space-y-6 shadow-xs">
          <div className="flex flex-wrap justify-between gap-2 pb-4 border-b border-[#E9DCCB]">
            <div>
              <span className="text-xs text-[#C88F9B] font-bold">CUSTOM QUOTE {foundQuote.id}</span>
              <h3 className="font-serif-editorial text-2xl font-semibold">{foundQuote.productType}</h3>
              <p className="text-xs text-[#463832]/70">
                {foundQuote.customerName} • Colours: {foundQuote.colors || 'Open'}
              </p>
            </div>
            <div className="text-right text-xs">
              <p className="font-bold text-sm">{foundQuote.budget}</p>
              <p className="text-[#463832]/70">Status: {foundQuote.status}</p>
            </div>
          </div>

          <p className="text-xs sm:text-sm bg-[#FFF9F2] p-4 rounded-2xl border border-[#E9DCCB]">
            {foundQuote.description}
          </p>

          <div className="space-y-3">
            {CUSTOM_QUOTE_STAGES.map((stage, idx) => {
              const done = currentQuoteStageIdx >= idx;
              return (
                <div key={stage} className="flex items-center gap-3">
                  <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${done ? 'bg-[#463832] text-[#FFF9F2]' : 'bg-[#E9DCCB]/50 text-[#463832]/50'}`}>
                    {done ? <Check className="w-4 h-4" /> : idx + 1}
                  </div>
                  <span className={`text-sm ${done ? 'font-semibold text-[#463832]' : 'text-[#463832]/50'}`}>
                    {stage}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="text-center p-8 bg-white rounded-3xl border border-[#E9DCCB] text-sm text-[#463832]/75">
          No order or custom quote matched “{queryId}”. Need help? Message Aastha at {whatsappDisplay}.
        </div>
      )}
    </div>
  );
}

function BrandStoryPageView({ siteConfig, onNavigate }) {
  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 sm:py-20 space-y-12">
      <div className="text-center max-w-2xl mx-auto space-y-3">
        <CrochetFlowerAccent size={36} className="mx-auto" />
        <span className="text-xs uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">Our Handmade Philosophy</span>
        <h1 className="font-serif-editorial text-4xl sm:text-6xl font-semibold leading-tight">
          {siteConfig.storyHeadline}
        </h1>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-10 items-center bg-white rounded-[36px] border border-[#E9DCCB] p-6 sm:p-12">
        <img src={siteConfig.storyImage} alt="Timbells studio crochet craft" className="w-full aspect-[4/4.3] object-cover rounded-3xl shadow-md" />
        <div className="space-y-5 text-sm sm:text-base text-[#463832]/85 leading-relaxed">
          <p>{siteConfig.storyBody}</p>
          <p>
            Unlike factory-made accessories, crochet cannot be replicated by machines—every single loop, petal, and teddy ear is formed one stitch at a time by human hands.
          </p>
          <div className="pt-2 flex flex-wrap gap-3">
            <button onClick={() => onNavigate('shop', { category: 'All' })} className="px-7 py-3.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest">
              Explore Creations
            </button>
            <button onClick={() => onNavigate('custom')} className="px-7 py-3.5 rounded-full bg-[#F5DDE0] text-[#463832] text-xs font-semibold uppercase tracking-widest">
              Request Custom Piece
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function SearchModal({ products, onClose, onSelectProduct }) {
  const [q, setQ] = useState('');
  const matches = useMemo(() => {
    if (!q.trim()) return products.slice(0, 5);
    const term = q.toLowerCase();
    return products.filter((p) => p.name.toLowerCase().includes(term) || p.category.toLowerCase().includes(term));
  }, [q, products]);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-16 p-4">
      <div className="fixed inset-0 bg-[#463832]/50 backdrop-blur-xs" onClick={onClose} />
      <div className="relative bg-[#FFF9F2] w-full max-w-xl rounded-3xl border border-[#E9DCCB] p-6 z-10 space-y-4 shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[#E9DCCB] pb-3">
          <Search className="w-5 h-5 text-[#C88F9B]" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tulip bouquets, keychains, mufflers..." className="flex-1 bg-transparent text-sm focus:outline-none" />
          <button onClick={onClose}><X className="w-5 h-5" /></button>
        </div>

        <div className="space-y-2 max-h-80 overflow-y-auto">
          {matches.map((p) => (
            <button key={p.id} onClick={() => onSelectProduct(p.id)} className="w-full p-2.5 rounded-2xl hover:bg-white flex items-center justify-between text-left transition">
              <div className="flex items-center gap-3">
                <img src={p.images?.[0]} alt="" className="w-12 h-12 rounded-xl object-cover" />
                <div>
                  <p className="text-sm font-semibold">{p.name}</p>
                  <p className="text-xs text-[#C88F9B]">{p.category}</p>
                </div>
              </div>
              <span className="text-xs font-bold">{formatINR(p.price)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function QuickViewModal({ product, isWishlisted, onToggleWishlist, onAddToCart, onViewFullDetails, onClose }) {
  const [color, setColor] = useState(product.colors?.[0] || 'Standard');
  const [qty] = useState(1);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#463832]/50 backdrop-blur-xs" onClick={onClose} />
      <div className="relative bg-[#FFF9F2] w-full max-w-2xl rounded-[32px] border border-[#E9DCCB] p-6 z-10 grid grid-cols-1 sm:grid-cols-2 gap-6 shadow-2xl">
        <img src={product.images?.[0]} alt={product.name} className="w-full aspect-square rounded-2xl object-cover" />
        <div className="flex flex-col justify-between space-y-4">
          <div>
            <div className="flex justify-between items-start">
              <span className="text-[11px] uppercase tracking-widest text-[#C88F9B] font-semibold">{product.category}</span>
              <button onClick={onClose}><X className="w-5 h-5" /></button>
            </div>
            <h3 className="font-serif-editorial text-2xl font-semibold mt-1">{product.name}</h3>
            <p className="text-lg font-bold mt-1">{formatINR(product.price)}</p>
            <p className="text-xs text-[#463832]/80 mt-2 line-clamp-3">{product.description}</p>

            {product.colors?.length > 0 && (
              <div className="mt-3">
                <span className="text-[11px] font-semibold block mb-1">Colour: {color}</span>
                <div className="flex flex-wrap gap-1.5">
                  {product.colors.map((c) => (
                    <button key={c} onClick={() => setColor(c)} className={`px-2.5 py-1 rounded-full text-[11px] border ${color === c ? 'bg-[#463832] text-[#FFF9F2] border-[#463832]' : 'bg-white border-[#E9DCCB]'}`}>
                      {c}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex gap-2">
              <button onClick={() => onAddToCart({ color, qty })} className="flex-1 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-wider">
                Add to Bag
              </button>
              <button onClick={onToggleWishlist} className={`p-3 rounded-full border ${isWishlisted ? 'bg-[#C88F9B] text-white' : 'bg-white border-[#E9DCCB]'}`}>
                <Heart className="w-4 h-4" />
              </button>
            </div>
            <button onClick={onViewFullDetails} className="w-full py-2 text-xs font-semibold text-[#C88F9B] underline">
              View Full Product Details & Reviews
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function WishlistDrawer({ products, onClose, onRemove, onMoveToCart }) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-[#463832]/45 backdrop-blur-xs" onClick={onClose} />
      <div className="relative w-96 max-w-[92vw] bg-[#FFF9F2] h-full p-6 z-10 flex flex-col justify-between shadow-2xl">
        <div className="flex items-center justify-between pb-4 border-b border-[#E9DCCB]">
          <h3 className="font-serif-editorial text-2xl font-semibold">Saved Favourites ({products.length})</h3>
          <button onClick={onClose}><X className="w-5 h-5" /></button>
        </div>

        <div className="flex-1 overflow-y-auto py-4 space-y-3">
          {products.length === 0 ? (
            <p className="text-sm text-[#463832]/70 text-center py-12">Your wishlist is waiting for its first handmade treasure ♡</p>
          ) : (
            products.map((p) => (
              <div key={p.id} className="bg-white p-3 rounded-2xl border border-[#E9DCCB] flex items-center gap-3">
                <img src={p.images?.[0]} alt="" className="w-16 h-16 rounded-xl object-cover" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold truncate">{p.name}</p>
                  <p className="text-xs font-bold text-[#C88F9B]">{formatINR(p.price)}</p>
                  <div className="flex gap-2 mt-1.5">
                    <button onClick={() => onMoveToCart(p)} className="px-3 py-1 rounded-full bg-[#463832] text-[#FFF9F2] text-[11px] font-semibold">
                      Move to Bag
                    </button>
                    <button onClick={() => onRemove(p.id)} className="text-[11px] text-red-600">Remove</button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function CartDrawer({ cart, subtotal, shipping, total, freeThreshold, onClose, onUpdateQty, onRemove, onProceedToCheckout }) {
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-[#463832]/45 backdrop-blur-xs" onClick={onClose} />
      <div className="relative w-96 max-w-[92vw] bg-[#FFF9F2] h-full p-6 z-10 flex flex-col justify-between shadow-2xl">
        <div>
          <div className="flex items-center justify-between pb-4 border-b border-[#E9DCCB]">
            <h3 className="font-serif-editorial text-2xl font-semibold">Shopping Bag</h3>
            <button onClick={onClose}><X className="w-5 h-5" /></button>
          </div>
          {subtotal > 0 && subtotal < freeThreshold && (
            <p className="text-[11px] bg-[#F5DDE0]/60 px-3 py-2 rounded-xl mt-3 text-center">
              Add <strong>{formatINR(freeThreshold - subtotal)}</strong> more for complimentary shipping ♡
            </p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto py-4 space-y-3">
          {cart.length === 0 ? (
            <p className="text-sm text-[#463832]/70 text-center py-12">Your shopping bag is currently empty.</p>
          ) : (
            cart.map((item) => (
              <div key={item.key} className="bg-white p-3.5 rounded-2xl border border-[#E9DCCB] flex gap-3">
                <img src={item.image} alt="" className="w-16 h-16 rounded-xl object-cover shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold truncate">{item.name}</p>
                  <p className="text-[11px] text-[#463832]/70">{item.color}</p>
                  {item.customNote && <p className="text-[11px] text-[#C88F9B] italic">Note: {item.customNote}</p>}
                  <div className="flex items-center justify-between mt-2">
                    <div className="flex items-center border border-[#E9DCCB] rounded-full px-2 py-0.5 text-xs">
                      <button onClick={() => onUpdateQty(item.key, -1)} className="px-1">-</button>
                      <span className="px-2 font-bold">{item.qty}</span>
                      <button onClick={() => onUpdateQty(item.key, 1)} className="px-1">+</button>
                    </div>
                    <span className="text-xs font-bold">{formatINR(item.price * item.qty)}</span>
                    <button onClick={() => onRemove(item.key)} className="text-red-500"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {cart.length > 0 && (
          <div className="pt-4 border-t border-[#E9DCCB] space-y-3 text-xs">
            <div className="flex justify-between"><span>Subtotal</span><span>{formatINR(subtotal)}</span></div>
            <div className="flex justify-between"><span>Shipping</span><span>{shipping === 0 ? 'FREE' : formatINR(shipping)}</span></div>
            <div className="flex justify-between text-base font-bold pt-1 border-t border-[#E9DCCB]">
              <span>Total</span><span>{formatINR(total)}</span>
            </div>
            <button onClick={onProceedToCheckout} className="w-full py-4 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md">
              Proceed to Checkout
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function CheckoutModal({
  cart,
  subtotal,
  shipping,
  total,
  whatsappNumber,
  whatsappDisplay,
  currentCustomer,
  onOpenAuthModal,
  onSaveCustomerAddress,
  onClose,
  onOrderPlaced,
  onTrackOrder
}) {
  const defaultAddr = currentCustomer?.addresses?.find((a) => a.isDefault) || currentCustomer?.addresses?.[0] || null;
  const [form, setForm] = useState({
    customerName: defaultAddr?.fullName || currentCustomer?.name || '',
    mobile: defaultAddr?.phone || currentCustomer?.phone || '',
    email: currentCustomer?.email || '',
    address: defaultAddr?.address || '',
    city: defaultAddr?.city || '',
    state: defaultAddr?.state || '',
    pinCode: defaultAddr?.pinCode || '',
    notes: ''
  });
  const [saveAddrToProfile, setSaveAddrToProfile] = useState(true);
  const [placedOrder, setPlacedOrder] = useState(null);

  useEffect(() => {
    if (currentCustomer && !form.customerName && !form.address) {
      const addr = currentCustomer.addresses?.find((a) => a.isDefault) || currentCustomer.addresses?.[0];
      setForm((prev) => ({
        ...prev,
        customerName: addr?.fullName || currentCustomer.name || prev.customerName,
        mobile: addr?.phone || currentCustomer.phone || prev.mobile,
        email: currentCustomer.email || prev.email,
        address: addr?.address || prev.address,
        city: addr?.city || prev.city,
        state: addr?.state || prev.state,
        pinCode: addr?.pinCode || prev.pinCode
      }));
    }
  }, [currentCustomer]);

  const handleCheckout = async (e) => {
    e.preventDefault();
    const orderId = `TMB-${Math.floor(1044 + Math.random() * 8900)}`;
    const newOrder = {
      id: orderId,
      customerId: currentCustomer?.id || null,
      ...form,
      items: cart.map((c) => ({ name: c.name, color: c.color, qty: c.qty, price: c.price })),
      total,
      status: 'Order received',
      trackingId: 'Pending preparation',
      date: new Date().toISOString().slice(0, 10)
    };
    if (currentCustomer && saveAddrToProfile && onSaveCustomerAddress) {
      await onSaveCustomerAddress(form);
    }
    onOrderPlaced(newOrder);

    const itemsSummary = cart
      .map((c) => `• ${c.name} (${c.color}) ×${c.qty} — ${formatINR(c.price * c.qty)}${c.customNote ? ` [Note: ${c.customNote}]` : ''}`)
      .join('\n');

    const waMessage = [
      `Hi Aastha! ♡ New Order from Timbells Website:`,
      `• Order ID: ${orderId}`,
      `• Name: ${form.customerName}`,
      `• Phone: ${form.mobile}`,
      `• Address: ${form.address}, ${form.city}, ${form.state} - ${form.pinCode}`,
      `\nItems:\n${itemsSummary}`,
      `\nSubtotal: ${formatINR(subtotal)} | Shipping: ${shipping === 0 ? 'FREE' : formatINR(shipping)}`,
      `Total Payable: ${formatINR(total)}`,
      form.notes ? `Gift / Order Note: ${form.notes}` : null
    ]
      .filter(Boolean)
      .join('\n');

    const waUrl = buildWhatsAppUrl(waMessage, whatsappNumber);
    setPlacedOrder({ orderId, waUrl });
    window.open(waUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#463832]/55 backdrop-blur-xs" onClick={onClose} />
      <div className="relative bg-[#FFF9F2] w-full max-w-xl rounded-[32px] border border-[#E9DCCB] p-6 sm:p-8 z-10 max-h-[90vh] overflow-y-auto space-y-5 shadow-2xl">
        <div className="flex items-center justify-between pb-3 border-b border-[#E9DCCB]">
          <h3 className="font-serif-editorial text-3xl font-semibold">Complete Your Order</h3>
          <button onClick={onClose}><X className="w-5 h-5" /></button>
        </div>

        {placedOrder ? (
          <div className="text-center py-6 space-y-4">
            <CheckCircle2 className="w-12 h-12 text-[#A8B5A0] mx-auto" />
            <h4 className="font-serif-editorial text-3xl font-semibold">Order {placedOrder.orderId} Recorded!</h4>
            <p className="text-xs sm:text-sm text-[#463832]/80">
              Your order details have been forwarded to Aastha on WhatsApp ({whatsappDisplay}) to confirm payment & crafting schedule.
            </p>
            <div className="flex flex-wrap justify-center gap-3 pt-2">
              <a href={placedOrder.waUrl} target="_blank" rel="noopener noreferrer" className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest">
                Open WhatsApp Confirmation
              </a>
              <button onClick={() => onTrackOrder(placedOrder.orderId)} className="px-6 py-3 rounded-full border border-[#463832] text-xs font-semibold uppercase tracking-widest">
                Track Order Status
              </button>
            </div>
          </div>
        ) : !currentCustomer ? (
          <div className="py-6 text-center space-y-5">
            <div className="w-14 h-14 rounded-full bg-[#F5DDE0] text-[#463832] mx-auto flex items-center justify-center">
              <User className="w-6 h-6 text-[#C88F9B]" />
            </div>
            <div className="space-y-2 max-w-sm mx-auto">
              <h4 className="font-serif-editorial text-2xl font-semibold">Sign In to Complete Order</h4>
              <p className="text-xs sm:text-sm text-[#463832]/75">
                Create a free account or sign in so your delivery address, WhatsApp order, and live tracking are saved to your profile.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => onOpenAuthModal && onOpenAuthModal('login')}
                className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md"
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => onOpenAuthModal && onOpenAuthModal('signup')}
                className="px-6 py-3 rounded-full bg-[#F5DDE0] text-[#463832] text-xs font-semibold uppercase tracking-widest"
              >
                Create Account
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCheckout} className="space-y-3 text-xs sm:text-sm">
            <div className="p-3.5 rounded-2xl bg-[#F5DDE0]/40 border border-[#E9DCCB] space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#463832]">Signed in as {currentCustomer.name}</span>
                <span className="text-[11px] text-[#C88F9B] font-semibold">Order will save to your profile</span>
              </div>
              {currentCustomer.addresses?.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {currentCustomer.addresses.map((addr) => (
                    <button
                      key={addr.id}
                      type="button"
                      onClick={() => setForm((prev) => ({
                        ...prev,
                        customerName: addr.fullName || prev.customerName,
                        mobile: addr.phone || prev.mobile,
                        address: addr.address,
                        city: addr.city,
                        state: addr.state,
                        pinCode: addr.pinCode
                      }))}
                      className="px-3 py-1 rounded-full bg-white border border-[#E9DCCB] hover:border-[#463832] text-[11px] font-semibold"
                    >
                      Use {addr.label} ({addr.city})
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input required placeholder="Full Name *" value={form.customerName} onChange={(e) => setForm({ ...form, customerName: e.target.value })} className="px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
              <input required placeholder="Mobile / WhatsApp Number *" value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} className="px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
              <input type="email" placeholder="Email Address" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="sm:col-span-2 px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
              <input required placeholder="Complete Delivery Address *" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="sm:col-span-2 px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
              <input required placeholder="City *" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} className="px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
              <input required placeholder="State *" value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} className="px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
              <input required placeholder="PIN Code *" value={form.pinCode} onChange={(e) => setForm({ ...form, pinCode: e.target.value })} className="px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
              <input placeholder="Gift Card Message / Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]" />
            </div>

            {currentCustomer && (
              <label className="flex items-center gap-2 text-xs text-[#463832]/80 pt-1">
                <input
                  type="checkbox"
                  checked={saveAddrToProfile}
                  onChange={(e) => setSaveAddrToProfile(e.target.checked)}
                />
                <span>Save this delivery address to my profile for future orders</span>
              </label>
            )}

            <div className="p-4 rounded-2xl bg-white border border-[#E9DCCB] flex justify-between items-center font-bold">
              <span>Order Total ({cart.reduce((s, i) => s + i.qty, 0)} items)</span>
              <span className="text-lg">{formatINR(total)}</span>
            </div>

            <button type="submit" className="w-full py-4 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md flex items-center justify-center gap-2">
              <MessageCircle className="w-4 h-4" />
              <span>Place Order via WhatsApp</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

function InstagramReelModal({ post, instagramUrl, instagramHandle, onClose }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#463832]/65 backdrop-blur-xs" onClick={onClose} />
      <div className="relative bg-[#FFF9F2] w-full max-w-md rounded-[32px] border border-[#E9DCCB] overflow-hidden z-10 shadow-2xl">
        <div className="relative aspect-[4/5] bg-black">
          {post.videoUrl ? (
            <video src={post.videoUrl} poster={post.thumbnail || undefined} controls autoPlay loop playsInline className="w-full h-full object-cover" />
          ) : (
            <img src={post.thumbnail} alt={post.title} className="w-full h-full object-cover" />
          )}
          <button onClick={onClose} className="absolute top-4 right-4 w-9 h-9 rounded-full bg-[#463832]/80 text-white flex items-center justify-center">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-6 space-y-3">
          <span className="text-xs font-semibold text-[#C88F9B]">{instagramHandle} • ♡ {post.likes}</span>
          <h4 className="font-serif-editorial text-2xl font-semibold">{post.title}</h4>
          <p className="text-xs text-[#463832]/80">{post.caption}</p>
          <a href={post.reelUrl || instagramUrl} target="_blank" rel="noopener noreferrer" className="w-full py-3.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest flex items-center justify-center gap-2 mt-2">
            <InstagramIcon className="w-4 h-4" />
            <span>Watch Original on Instagram</span>
          </a>
        </div>
      </div>
    </div>
  );
}

function PolicyModal({ policyKey, siteConfig, onClose }) {
  const content = {
    privacy: { title: 'Privacy Policy', body: siteConfig.privacyPolicy },
    terms: { title: 'Terms & Conditions', body: siteConfig.termsPolicy },
    shipping: { title: 'Shipping & Preparation Policy', body: siteConfig.shippingPolicy },
    returns: { title: 'Return & Cancellation Policy', body: siteConfig.returnPolicy }
  }[policyKey];

  if (!content) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#463832]/50 backdrop-blur-xs" onClick={onClose} />
      <div className="relative bg-[#FFF9F2] w-full max-w-lg rounded-3xl border border-[#E9DCCB] p-6 sm:p-8 z-10 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-serif-editorial text-3xl font-semibold">{content.title}</h3>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-[#F5DDE0]/50"><X className="w-4 h-4" /></button>
        </div>
        <p className="text-sm text-[#463832]/85 leading-relaxed">{content.body}</p>
      </div>
    </div>
  );
}

// ============================================================================
// 12. 12-SECTION VISUAL ADMIN CONTROL CENTER (WITH PASSWORD & RESET TOOLS)
// ============================================================================

const ADMIN_SECTIONS = [
  { id: 'overview', label: '1. Dashboard Overview', short: 'Overview' },
  { id: 'products', label: '2. Manage Products', short: 'Products' },
  { id: 'categories', label: '3. Manage Categories', short: 'Categories' },
  { id: 'homepage', label: '4. Homepage Editor + Preview', short: 'Homepage' },
  { id: 'banners', label: '5. Banner & Image Manager', short: 'Banners & Media' },
  { id: 'instagram', label: '6. Instagram Reels', short: 'Instagram' },
  { id: 'custom', label: '7. Custom Orders', short: 'Custom Orders' },
  { id: 'orders', label: '8. Customer Orders', short: 'Orders' },
  { id: 'reviews', label: '9. Reviews', short: 'Reviews' },
  { id: 'inventory', label: '10. Inventory', short: 'Inventory' },
  { id: 'settings', label: '11. Settings, Security & Cloud', short: 'Settings' },
  { id: 'contact', label: '12. Contact & Social Links', short: 'Contact & Social' }
];

function AdminControlCenter({
  isAuthenticated,
  adminCredentials,
  setAdminCredentials,
  onLogin,
  onLogout,
  products,
  setProducts,
  categories,
  setCategories,
  orders,
  setOrders,
  customEnquiries,
  setCustomEnquiries,
  instagramPosts,
  setInstagramPosts,
  reviews,
  setReviews,
  publishedConfig,
  setPublishedConfig,
  draftConfig,
  setDraftConfig,
  mediaLibrary,
  setMediaLibrary,
  cloudSyncStatus,
  cloudSyncError,
  onSyncCloud,
  onPullCloud,
  onResetStoreData,
  onTriggerToast
}) {
  const [emailInput, setEmailInput] = useState('');
  const [passInput, setPassInput] = useState('');
  const [loginError, setLoginError] = useState('');

  const [newAdminEmail, setNewAdminEmail] = useState(adminCredentials?.email || DEFAULT_ADMIN_CREDS.email);
  const [newAdminPass, setNewAdminPass] = useState('');
  const [confirmAdminPass, setConfirmAdminPass] = useState('');
  const [resetConfirmMode, setResetConfirmMode] = useState(null);

  useEffect(() => {
    if (adminCredentials?.email) setNewAdminEmail(adminCredentials.email);
  }, [adminCredentials?.email]);

  const [activeSection, setActiveSection] = useState('overview');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [productSearch, setProductSearch] = useState('');
  const [productCatFilter, setProductCatFilter] = useState('All');
  const [selectedProdIds, setSelectedProdIds] = useState([]);
  const [editingProduct, setEditingProduct] = useState(null);

  const [editingCategory, setEditingCategory] = useState(null);

  const [previewDevice, setPreviewDevice] = useState('desktop');
  const [editorAccordion, setEditorAccordion] = useState('hero');
  const [publishConfirmOpen, setPublishConfirmOpen] = useState(false);

  const [newIg, setNewIg] = useState({ title: '', caption: '', thumbnail: '', videoUrl: '', reelUrl: DEFAULT_INSTAGRAM, embedUrl: '', isReel: true });
  const [editingIg, setEditingIg] = useState(null);

  const renderSectionIcon = (id, className = 'w-4 h-4 shrink-0') => {
    switch (id) {
      case 'overview': return <LayoutDashboard className={className} />;
      case 'products': return <Package className={className} />;
      case 'categories': return <FolderHeart className={className} />;
      case 'homepage': return <Monitor className={className} />;
      case 'banners': return <ImageIcon className={className} />;
      case 'instagram': return <InstagramIcon className={className} />;
      case 'custom': return <Sparkles className={className} />;
      case 'orders': return <ShoppingBag className={className} />;
      case 'reviews': return <Star className={className} />;
      case 'inventory': return <Boxes className={className} />;
      case 'settings': return <Settings className={className} />;
      case 'contact': return <Phone className={className} />;
      default: return <Sparkles className={className} />;
    }
  };

  const hasUnpublishedDraft = useMemo(() => {
    return JSON.stringify(draftConfig) !== JSON.stringify(publishedConfig);
  }, [draftConfig, publishedConfig]);

  const isDefaultCredentialsActive =
    adminCredentials?.email === DEFAULT_ADMIN_CREDS.email &&
    adminCredentials?.password === DEFAULT_ADMIN_CREDS.password;

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setLoginError('');
    if (isFirebaseAuthConfigured()) {
      try {
        const user = await firebaseSignIn(emailInput.trim(), passInput);
        if (!isAdminUser(user)) {
          await firebaseSignOut();
          setLoginError(`Signed in, but "${user.email}" is not authorized as Admin (${ADMIN_EMAIL}).`);
          return;
        }
        setPassInput('');
        onLogin();
      } catch (err) {
        setLoginError(err?.message || 'Incorrect Admin Email or Password.');
      }
      return;
    }

    const expectedEmail = (adminCredentials?.email || DEFAULT_ADMIN_CREDS.email).trim().toLowerCase();
    const expectedPass = adminCredentials?.password || DEFAULT_ADMIN_CREDS.password;
    if (emailInput.trim().toLowerCase() === expectedEmail && passInput === expectedPass) {
      setPassInput('');
      onLogin();
    } else {
      setLoginError('Incorrect Admin Email or Password.');
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 sm:py-24">
        <div className="bg-white rounded-[32px] border border-[#E9DCCB] p-8 shadow-lg space-y-6">
          <div className="text-center space-y-2">
            <div className="w-14 h-14 rounded-full bg-[#F5DDE0] text-[#463832] mx-auto flex items-center justify-center">
              <Lock className="w-6 h-6 text-[#C88F9B]" />
            </div>
            <h1 className="font-serif-editorial text-3xl font-semibold">Timbells Studio Admin</h1>
            <p className="text-xs text-[#463832]/75">Sign in with your Admin ID & Password</p>
          </div>

          {isFirebaseAuthConfigured() ? (
            <div className="p-4 rounded-2xl bg-[#A8B5A0]/20 border border-[#A8B5A0] text-xs space-y-1">
              <p className="font-semibold text-[#463832]">Firebase Authentication Active</p>
              <p className="text-[#463832]/80">Sign in with your authorized Admin account ({ADMIN_EMAIL}).</p>
            </div>
          ) : isDefaultCredentialsActive && (
            <div className="p-4 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB] text-xs space-y-1">
              <p className="font-semibold text-[#C88F9B]">Default Starter Login (Add VITE_FIREBASE_API_KEY for Production):</p>
              <p>Email: <code className="font-mono font-bold">admin@timbells.in</code></p>
              <p>Password: <code className="font-mono font-bold">timbells2026</code></p>
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <input
              type="email"
              required
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder="Admin Email"
              className="w-full px-4 py-3.5 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB] text-sm"
            />
            <input
              type="password"
              required
              value={passInput}
              onChange={(e) => setPassInput(e.target.value)}
              placeholder="Password"
              className="w-full px-4 py-3.5 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB] text-sm"
            />
            {loginError && <p className="text-xs text-red-600">{loginError}</p>}
            <button
              type="submit"
              className="w-full py-4 rounded-full bg-[#463832] hover:bg-[#2f2521] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md transition"
            >
              Open Control Panel
            </button>
          </form>
        </div>
      </div>
    );
  }

  const currentSectionMeta = ADMIN_SECTIONS.find((s) => s.id === activeSection) || ADMIN_SECTIONS[0];

  const handleMediaSaved = (rec) => {
    setMediaLibrary((prev) => [rec, ...prev]);
  };

  return (
    <div className="max-w-[1440px] mx-auto px-3 sm:px-6 py-6 sm:py-8">
      <div className="bg-white rounded-3xl border border-[#E9DCCB] p-4 sm:p-5 mb-6 flex flex-wrap items-center justify-between gap-3 shadow-xs">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setMobileSidebarOpen(true)}
            className="lg:hidden p-2.5 rounded-2xl bg-[#F5DDE0]/60 text-[#463832]"
            aria-label="Open Admin Menu"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] uppercase tracking-widest text-[#C88F9B] font-bold">Visual Control Panel</span>
              {publishedConfig.firebaseDatabaseUrl ? (
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                  cloudSyncStatus === 'error'
                    ? 'bg-red-100 text-red-700'
                    : cloudSyncStatus === 'empty'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-[#A8B5A0]/35 text-[#463832]'
                }`}>
                  ● Firebase Cloud: {
                    cloudSyncStatus === 'syncing'
                      ? 'Syncing...'
                      : cloudSyncStatus === 'error'
                        ? 'Sync Error (Local Only!)'
                        : cloudSyncStatus === 'empty'
                          ? 'Needs Initial Push'
                          : 'Synced Live'
                  }
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full bg-[#E9DCCB]/70 text-[#463832] text-[10px] font-semibold">
                  Browser Storage Active
                </span>
              )}
              {hasUnpublishedDraft && (
                <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">
                  Unsaved Draft
                </span>
              )}
            </div>
            <h1 className="font-serif-editorial text-2xl sm:text-3xl font-semibold text-[#463832]">
              {currentSectionMeta.label}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {publishedConfig.firebaseDatabaseUrl && (
            <button
              onClick={async () => {
                const res = await onSyncCloud();
                if (res.ok) onTriggerToast('Synced live to Firebase Cloud ♡');
                else onTriggerToast(res.error || 'Sync failed');
              }}
              className="px-4 py-2.5 rounded-full bg-[#A8B5A0]/35 hover:bg-[#A8B5A0]/55 text-[#463832] text-xs font-semibold flex items-center gap-1.5"
            >
              <Cloud className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sync Cloud</span>
            </button>
          )}
          <button
            onClick={() => setActiveSection('homepage')}
            className="px-4 py-2.5 rounded-full bg-[#F5DDE0]/70 hover:bg-[#F5DDE0] text-[#463832] text-xs font-semibold flex items-center gap-1.5"
          >
            <Eye className="w-3.5 h-3.5 text-[#C88F9B]" />
            <span className="hidden sm:inline">Live Preview</span>
          </button>
          <button
            onClick={onLogout}
            className="px-4 py-2.5 rounded-full border border-[#E9DCCB] hover:bg-red-50 text-xs font-semibold flex items-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Lock</span>
          </button>
        </div>
      </div>

      {(cloudSyncStatus === 'error' || cloudSyncStatus === 'empty') && (
        <div className={`mb-6 p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3 text-xs ${
          cloudSyncStatus === 'error'
            ? 'bg-red-50 border-red-200 text-red-800'
            : 'bg-amber-50 border-amber-200 text-amber-900'
        }`}>
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {cloudSyncStatus === 'error'
                  ? 'Cloud Database Sync Blocked — Changes are only saving on this browser!'
                  : 'Firebase Database is empty — Push your store data once so other browsers & devices see it.'}
              </p>
              {cloudSyncError && <p className="mt-0.5 opacity-90">{cloudSyncError}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={async () => {
              const res = await onSyncCloud({}, { full: true });
              if (res.ok) onTriggerToast('All store data pushed to Firebase Cloud ♡');
              else onTriggerToast(res.error || 'Firebase sync failed');
            }}
            className="px-4 py-2 rounded-full bg-[#463832] text-[#FFF9F2] font-semibold shrink-0"
          >
            Push All Data to Cloud
          </button>
        </div>
      )}

      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-[#463832]/45 backdrop-blur-xs" onClick={() => setMobileSidebarOpen(false)} />
          <div className="relative w-72 max-w-[85vw] bg-[#FFF9F2] h-full p-5 overflow-y-auto z-10 shadow-2xl space-y-2">
            <div className="flex items-center justify-between pb-4 border-b border-[#E9DCCB] mb-3">
              <span className="font-serif-editorial text-2xl font-semibold">Studio Sections</span>
              <button onClick={() => setMobileSidebarOpen(false)} className="p-2 rounded-full hover:bg-[#F5DDE0]/50">
                <X className="w-5 h-5" />
              </button>
            </div>
            {ADMIN_SECTIONS.map((sec) => {
              const active = activeSection === sec.id;
              return (
                <button
                  key={sec.id}
                  onClick={() => { setActiveSection(sec.id); setMobileSidebarOpen(false); }}
                  className={`w-full text-left px-4 py-3 rounded-2xl text-xs font-semibold flex items-center gap-3 transition ${
                    active ? 'bg-[#463832] text-[#FFF9F2]' : 'hover:bg-[#F5DDE0]/45 text-[#463832]'
                  }`}
                >
                  {renderSectionIcon(sec.id, 'w-4 h-4 shrink-0')}
                  <span>{sec.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="hidden lg:block lg:col-span-3 bg-white rounded-3xl border border-[#E9DCCB] p-4 space-y-1.5 sticky top-24">
          {ADMIN_SECTIONS.map((sec) => {
            const active = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                onClick={() => setActiveSection(sec.id)}
                className={`w-full text-left px-4 py-3 rounded-2xl text-xs font-semibold flex items-center gap-3 transition ${
                  active
                    ? 'bg-[#463832] text-[#FFF9F2] shadow-xs'
                    : 'hover:bg-[#FFF9F2] text-[#463832]/85'
                }`}
              >
                {renderSectionIcon(sec.id, `w-4 h-4 shrink-0 ${active ? 'text-[#F5DDE0]' : 'text-[#C88F9B]'}`)}
                <span className="truncate">{sec.label}</span>
              </button>
            );
          })}
        </aside>

        <div className="lg:col-span-9 space-y-6">
          {activeSection === 'overview' && (
            <div className="space-y-6">
              {isDefaultCredentialsActive && (
                <div className="p-4 sm:p-5 rounded-3xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-bold text-amber-900">Before Going Live: Set Your Private Admin Password & Clear Sample Data</p>
                    <p className="text-amber-800 mt-0.5">You are currently using the starter login password and sample demonstration products.</p>
                  </div>
                  <button
                    onClick={() => setActiveSection('settings')}
                    className="px-4 py-2.5 rounded-full bg-[#463832] text-[#FFF9F2] font-semibold"
                  >
                    Configure Security & Reset →
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { label: '+ Add Product', desc: 'Upload from phone gallery', action: () => { setActiveSection('products'); setEditingProduct({ id: `prod-${Date.now()}`, sku: `TMB-${Math.floor(100 + Math.random() * 900)}`, name: '', category: categories[0]?.id || 'Crochet Bouquets', price: 499, originalPrice: 599, description: '', images: [], colors: ['Blush Pink', 'Warm Ivory'], stock: 10, prepTime: '3–4 days', customisable: true, bestseller: true, featured: true, status: 'published', active: true, seoTitle: '', seoDescription: '' }); } },
                  { label: 'Edit Homepage', desc: 'Hero, text & live preview', action: () => setActiveSection('homepage') },
                  { label: 'Firebase Cloud', desc: 'Connect live backend', action: () => setActiveSection('settings') },
                  { label: 'Change Password', desc: 'Admin ID & reset data', action: () => setActiveSection('settings') }
                ].map((tile) => (
                  <button
                    key={tile.label}
                    onClick={tile.action}
                    className="p-4 sm:p-5 rounded-3xl bg-gradient-to-br from-[#F5DDE0]/55 to-white border border-[#C88F9B]/35 text-left hover:shadow-md transition"
                  >
                    <p className="font-serif-editorial text-xl sm:text-2xl font-semibold text-[#463832]">{tile.label}</p>
                    <p className="text-[11px] text-[#463832]/70 mt-1">{tile.desc}</p>
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                {[
                  { label: 'Total Orders', value: orders.length },
                  { label: 'Pending Orders', value: orders.filter((o) => o.status !== 'Delivered').length },
                  { label: 'Live Products', value: products.filter((p) => p.status !== 'draft').length },
                  { label: 'Custom Enquiries', value: customEnquiries.length },
                  { label: 'Saved Media', value: mediaLibrary.length }
                ].map((stat) => (
                  <div key={stat.label} className="bg-white p-4 rounded-2xl border border-[#E9DCCB]">
                    <span className="text-[11px] text-[#463832]/70">{stat.label}</span>
                    <p className="font-serif-editorial text-3xl font-semibold mt-1">{stat.value}</p>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="bg-white p-6 rounded-3xl border border-[#E9DCCB] space-y-3">
                  <div className="flex justify-between items-center">
                    <h3 className="font-serif-editorial text-2xl font-semibold">Recent Orders</h3>
                    <button onClick={() => setActiveSection('orders')} className="text-xs font-semibold text-[#C88F9B] underline">Manage All</button>
                  </div>
                  {orders.length === 0 ? (
                    <p className="text-xs text-[#463832]/65 py-4">No orders yet. New customer orders will appear here.</p>
                  ) : (
                    orders.slice(0, 3).map((o) => (
                      <div key={o.id} className="p-3.5 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB] flex justify-between items-center text-xs">
                        <div>
                          <p className="font-bold">{o.id} • {o.customerName}</p>
                          <p className="text-[#463832]/70">{formatINR(o.total)} • {o.city}</p>
                        </div>
                        <span className="px-2.5 py-1 rounded-full bg-[#F5DDE0] font-semibold">{o.status}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="bg-white p-6 rounded-3xl border border-[#E9DCCB] space-y-3">
                  <div className="flex justify-between items-center">
                    <h3 className="font-serif-editorial text-2xl font-semibold">Custom Enquiries</h3>
                    <button onClick={() => setActiveSection('custom')} className="text-xs font-semibold text-[#C88F9B] underline">View All</button>
                  </div>
                  {customEnquiries.length === 0 ? (
                    <p className="text-xs text-[#463832]/65 py-4">No custom enquiries yet.</p>
                  ) : (
                    customEnquiries.slice(0, 3).map((c) => (
                      <div key={c.id} className="p-3.5 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB] flex justify-between items-center text-xs">
                        <div>
                          <p className="font-bold">{c.customerName} — {c.productType}</p>
                          <p className="text-[#463832]/70">{c.colors} • {c.budget}</p>
                        </div>
                        <span className="px-2.5 py-1 rounded-full bg-[#A8B5A0]/30 font-semibold">{c.status}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {activeSection === 'products' && (
            <div className="space-y-5">
              <div className="bg-white p-4 sm:p-5 rounded-3xl border border-[#E9DCCB] flex flex-col sm:flex-row gap-3 justify-between">
                <div className="flex flex-1 gap-2">
                  <input
                    type="text"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Search products..."
                    className="flex-1 px-4 py-2.5 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] text-xs"
                  />
                  <select
                    value={productCatFilter}
                    onChange={(e) => setProductCatFilter(e.target.value)}
                    className="px-3.5 py-2.5 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] text-xs"
                  >
                    <option value="All">All Categories</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                  </select>
                </div>

                <button
                  onClick={() =>
                    setEditingProduct({
                      id: `prod-${Date.now()}`,
                      sku: `TMB-${Math.floor(100 + Math.random() * 900)}`,
                      name: '',
                      category: categories[0]?.id || 'Crochet Bouquets',
                      price: 499,
                      originalPrice: 599,
                      description: '',
                      images: [],
                      colors: ['Blush Pink', 'Warm Ivory'],
                      stock: 10,
                      prepTime: '3–4 days',
                      customisable: true,
                      bestseller: false,
                      featured: true,
                      status: 'published',
                      active: true,
                      seoTitle: '',
                      seoDescription: ''
                    })
                  }
                  className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest flex items-center justify-center gap-2 shadow-sm"
                >
                  <Plus className="w-4 h-4" /> Add New Creation
                </button>
              </div>

              {selectedProdIds.length > 0 && (
                <div className="bg-[#463832] text-[#FFF9F2] px-5 py-3 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-xs">
                  <span>{selectedProdIds.length} creations selected</span>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => {
                        const updated = products.map((p) => selectedProdIds.includes(p.id) ? { ...p, status: 'published', active: true } : p);
                        setProducts(updated);
                        setSelectedProdIds([]);
                        onTriggerToast('Selected products published ♡');
                      }}
                      className="px-3 py-1.5 rounded-full bg-[#A8B5A0] text-[#463832] font-semibold"
                    >
                      Publish Selected
                    </button>
                    <button
                      onClick={() => {
                        const updated = products.filter((p) => !selectedProdIds.includes(p.id));
                        setProducts(updated);
                        setSelectedProdIds([]);
                        onTriggerToast('Selected products deleted');
                      }}
                      className="px-3 py-1.5 rounded-full bg-red-500 text-white font-semibold"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              )}

              {products.length === 0 ? (
                <div className="bg-white p-10 rounded-3xl border border-[#E9DCCB] text-center space-y-3">
                  <CrochetFlowerAccent size={36} className="mx-auto" />
                  <h3 className="font-serif-editorial text-2xl font-semibold">No products in your catalogue yet</h3>
                  <p className="text-xs text-[#463832]/75">Tap “Add New Creation” above to upload photos directly from your phone or laptop!</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {products
                    .filter((p) => (productCatFilter === 'All' || p.category === productCatFilter))
                    .filter((p) => !productSearch || p.name.toLowerCase().includes(productSearch.toLowerCase()))
                    .map((p) => {
                      const checked = selectedProdIds.includes(p.id);
                      return (
                        <div key={p.id} className="bg-white p-4 rounded-3xl border border-[#E9DCCB] flex flex-col justify-between gap-3">
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedProdIds((prev) =>
                                  checked ? prev.filter((id) => id !== p.id) : [...prev, p.id]
                                )
                              }
                              className="mt-1.5 rounded accent-[#C88F9B]"
                            />
                            <img
                              src={p.images?.[0] || 'https://images.unsplash.com/photo-1615486511484-92e172cc4fe0?auto=format&fit=crop&w=300&q=60'}
                              alt={p.name}
                              className="w-20 h-20 rounded-2xl object-cover shrink-0 border border-[#E9DCCB]"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[10px] uppercase font-bold text-[#C88F9B]">{p.category}</span>
                                {p.status === 'draft' ? (
                                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">Draft</span>
                                ) : (
                                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#A8B5A0]/30 text-[#463832] font-semibold">Published</span>
                                )}
                              </div>
                              <h4 className="font-serif-editorial text-xl font-semibold truncate mt-0.5">{p.name}</h4>
                              <p className="text-xs font-bold mt-0.5">
                                {formatINR(p.price)}{' '}
                                {p.originalPrice && <span className="line-through font-normal text-[#463832]/50">{formatINR(p.originalPrice)}</span>}
                                {' '}• Stock: {p.stock}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#E9DCCB]/60 text-xs">
                            <button
                              onClick={() => setEditingProduct(p)}
                              className="px-3.5 py-2 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] font-semibold flex items-center gap-1 hover:border-[#C88F9B]"
                            >
                              <Edit3 className="w-3.5 h-3.5 text-[#C88F9B]" /> Edit & Photos
                            </button>
                            <button
                              onClick={() => {
                                const copy = {
                                  ...p,
                                  id: `prod-${Date.now()}`,
                                  name: `${p.name} (Copy)`,
                                  sku: `${p.sku}-CP`
                                };
                                setProducts((prev) => [copy, ...prev]);
                                onTriggerToast('Product duplicated ♡');
                              }}
                              className="px-3 py-2 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] font-semibold"
                            >
                              Duplicate
                            </button>
                            <button
                              onClick={() => {
                                setProducts((prev) => prev.filter((item) => item.id !== p.id));
                                onTriggerToast('Product removed');
                              }}
                              className="px-3 py-2 rounded-full bg-red-50 text-red-600 font-semibold"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}

              {editingProduct && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
                  <div className="fixed inset-0 bg-[#463832]/55 backdrop-blur-xs" onClick={() => setEditingProduct(null)} />
                  <div className="relative bg-[#FFF9F2] w-full max-w-2xl rounded-[32px] border border-[#E9DCCB] p-5 sm:p-7 z-10 max-h-[92vh] overflow-y-auto space-y-5 shadow-2xl">
                    <div className="flex items-center justify-between pb-3 border-b border-[#E9DCCB]">
                      <h3 className="font-serif-editorial text-3xl font-semibold">
                        {editingProduct.name ? 'Edit Creation' : 'Add New Creation'}
                      </h3>
                      <button onClick={() => setEditingProduct(null)} className="p-2 rounded-full hover:bg-[#F5DDE0]/50">
                        <X className="w-5 h-5" />
                      </button>
                    </div>

                    <DeviceImageUploader
                      label="Product Photos (Upload from Phone Gallery or Laptop)"
                      helperText="Select one or multiple photos. First photo is your main product cover."
                      multiple={true}
                      aspectPreset="portrait"
                      value={editingProduct.images || []}
                      onChange={(imgs) => setEditingProduct({ ...editingProduct, images: imgs })}
                      onMediaSaved={handleMediaSaved}
                    />

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                      <div className="sm:col-span-2">
                        <label className="font-semibold block mb-1">Product Name *</label>
                        <input
                          required
                          value={editingProduct.name}
                          onChange={(e) => setEditingProduct({ ...editingProduct, name: e.target.value })}
                          placeholder="e.g. Blush Rose Crochet Bouquet"
                          className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm"
                        />
                      </div>

                      <div>
                        <label className="font-semibold block mb-1">Category</label>
                        <select
                          value={editingProduct.category}
                          onChange={(e) => setEditingProduct({ ...editingProduct, category: e.target.value })}
                          className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm"
                        >
                          {categories.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                        </select>
                      </div>

                      <div>
                        <label className="font-semibold block mb-1">Preparation Time</label>
                        <input
                          value={editingProduct.prepTime}
                          onChange={(e) => setEditingProduct({ ...editingProduct, prepTime: e.target.value })}
                          placeholder="e.g. 3–5 days"
                          className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm"
                        />
                      </div>

                      <div>
                        <label className="font-semibold block mb-1">Selling Price (INR) *</label>
                        <input
                          type="number"
                          value={editingProduct.price}
                          onChange={(e) => setEditingProduct({ ...editingProduct, price: Number(e.target.value) })}
                          className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm"
                        />
                      </div>

                      <div>
                        <label className="font-semibold block mb-1">Original Price (Optional)</label>
                        <input
                          type="number"
                          value={editingProduct.originalPrice || ''}
                          onChange={(e) => setEditingProduct({ ...editingProduct, originalPrice: e.target.value ? Number(e.target.value) : null })}
                          className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm"
                        />
                      </div>

                      <div>
                        <label className="font-semibold block mb-1">Stock Quantity</label>
                        <input
                          type="number"
                          value={editingProduct.stock}
                          onChange={(e) => setEditingProduct({ ...editingProduct, stock: Number(e.target.value) })}
                          className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm"
                        />
                      </div>

                      <div>
                        <label className="font-semibold block mb-1">Available Yarn Colours</label>
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {Object.keys(COLOR_SWATCHES).map((col) => {
                            const active = editingProduct.colors?.includes(col);
                            return (
                              <button
                                key={col}
                                type="button"
                                onClick={() => {
                                  const curr = editingProduct.colors || [];
                                  setEditingProduct({
                                    ...editingProduct,
                                    colors: active ? curr.filter((c) => c !== col) : [...curr, col]
                                  });
                                }}
                                className={`px-2.5 py-1 rounded-full text-[11px] border ${
                                  active ? 'bg-[#463832] text-[#FFF9F2] border-[#463832]' : 'bg-white border-[#E9DCCB]'
                                }`}
                              >
                                {col}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="sm:col-span-2">
                        <label className="font-semibold block mb-1">Product Story & Description</label>
                        <textarea
                          rows={3}
                          value={editingProduct.description}
                          onChange={(e) => setEditingProduct({ ...editingProduct, description: e.target.value })}
                          placeholder="Describe yarn quality, dimensions, and gifting details..."
                          className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm"
                        />
                      </div>

                      <div className="sm:col-span-2 flex flex-wrap gap-4 pt-1">
                        <label className="flex items-center gap-2 font-semibold cursor-pointer">
                          <input type="checkbox" checked={editingProduct.customisable} onChange={(e) => setEditingProduct({ ...editingProduct, customisable: e.target.checked })} className="accent-[#C88F9B]" />
                          <span>Customisable</span>
                        </label>
                        <label className="flex items-center gap-2 font-semibold cursor-pointer">
                          <input type="checkbox" checked={editingProduct.bestseller} onChange={(e) => setEditingProduct({ ...editingProduct, bestseller: e.target.checked })} className="accent-[#C88F9B]" />
                          <span>Show in Bestsellers</span>
                        </label>
                        <label className="flex items-center gap-2 font-semibold cursor-pointer">
                          <input type="checkbox" checked={editingProduct.featured} onChange={(e) => setEditingProduct({ ...editingProduct, featured: e.target.checked })} className="accent-[#C88F9B]" />
                          <span>Featured Creation</span>
                        </label>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row justify-end gap-2.5 pt-4 border-t border-[#E9DCCB]">
                      <button
                        type="button"
                        onClick={() => {
                          if (!editingProduct.name.trim()) return;
                          const draftProd = {
                            ...editingProduct,
                            images: editingProduct.images?.length ? editingProduct.images : ['https://images.unsplash.com/photo-1615486511484-92e172cc4fe0?auto=format&fit=crop&w=900&q=80'],
                            status: 'draft',
                            active: false
                          };
                          const updated = products.some((i) => i.id === draftProd.id)
                            ? products.map((i) => (i.id === draftProd.id ? draftProd : i))
                            : [draftProd, ...products];
                          setProducts(updated);
                          setEditingProduct(null);
                          onTriggerToast('Saved as Draft (hidden from store)');
                        }}
                        className="px-5 py-3 rounded-full border border-[#463832] text-xs font-semibold uppercase tracking-wider"
                      >
                        Save as Draft
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!editingProduct.name.trim()) return;
                          const pubProd = {
                            ...editingProduct,
                            images: editingProduct.images?.length ? editingProduct.images : ['https://images.unsplash.com/photo-1615486511484-92e172cc4fe0?auto=format&fit=crop&w=900&q=80'],
                            status: 'published',
                            active: true
                          };
                          const updated = products.some((i) => i.id === pubProd.id)
                            ? products.map((i) => (i.id === pubProd.id ? pubProd : i))
                            : [pubProd, ...products];
                          setProducts(updated);
                          setEditingProduct(null);
                          if (publishedConfig.firebaseDatabaseUrl) {
                            await onSyncCloud({ products: updated });
                          }
                          onTriggerToast('Product published live to boutique ♡');
                        }}
                        className="px-7 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-wider shadow-md"
                      >
                        Publish Product ♡
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeSection === 'categories' && (
            <div className="space-y-5">
              <div className="flex flex-wrap justify-between items-center gap-3 bg-white p-5 rounded-3xl border border-[#E9DCCB]">
                <div>
                  <h3 className="font-serif-editorial text-2xl font-semibold">Boutique Collections</h3>
                  <p className="text-xs text-[#463832]/70">Upload cover photos from your device, reorder, or toggle visibility.</p>
                </div>
                <button
                  onClick={() =>
                    setEditingCategory({
                      id: `Category-${Date.now()}`,
                      title: '',
                      shortDesc: '',
                      image: '',
                      visible: true,
                      isNew: true
                    })
                  }
                  className="px-5 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" /> New Category
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {categories.map((cat, idx) => (
                  <div key={cat.id} className="bg-white p-4 rounded-3xl border border-[#E9DCCB] flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <img src={cat.image} alt={cat.title} className="w-16 h-16 rounded-2xl object-cover shrink-0 border border-[#E9DCCB]" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h4 className="font-serif-editorial text-xl font-semibold truncate">{cat.title}</h4>
                          {cat.visible === false && <span className="text-[10px] px-2 py-0.5 rounded-full bg-gray-200">Hidden</span>}
                        </div>
                        <p className="text-xs text-[#463832]/70 line-clamp-1">{cat.shortDesc}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        disabled={idx === 0}
                        onClick={() => {
                          const next = [...categories];
                          [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                          setCategories(next);
                        }}
                        className="p-2 rounded-full hover:bg-[#FFF9F2] disabled:opacity-30"
                      >
                        <ArrowUp className="w-4 h-4" />
                      </button>
                      <button
                        disabled={idx === categories.length - 1}
                        onClick={() => {
                          const next = [...categories];
                          [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                          setCategories(next);
                        }}
                        className="p-2 rounded-full hover:bg-[#FFF9F2] disabled:opacity-30"
                      >
                        <ArrowDown className="w-4 h-4" />
                      </button>
                      <button onClick={() => setEditingCategory(cat)} className="px-3 py-1.5 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] text-xs font-semibold">
                        Edit
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {editingCategory && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                  <div className="fixed inset-0 bg-[#463832]/50 backdrop-blur-xs" onClick={() => setEditingCategory(null)} />
                  <div className="relative bg-[#FFF9F2] w-full max-w-lg rounded-3xl border border-[#E9DCCB] p-6 z-10 max-h-[90vh] overflow-y-auto space-y-4">
                    <h3 className="font-serif-editorial text-2xl font-semibold">Edit Collection</h3>
                    <DeviceImageUploader
                      label="Category Cover Photo"
                      value={editingCategory.image}
                      onChange={(img) => setEditingCategory({ ...editingCategory, image: img })}
                      onMediaSaved={handleMediaSaved}
                    />
                    <input placeholder="Category Name" value={editingCategory.title} onChange={(e) => setEditingCategory({ ...editingCategory, title: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm" />
                    <textarea rows={2} placeholder="Short Description" value={editingCategory.shortDesc} onChange={(e) => setEditingCategory({ ...editingCategory, shortDesc: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB] text-sm" />
                    <label className="flex items-center gap-2 text-xs font-semibold">
                      <input type="checkbox" checked={editingCategory.visible !== false} onChange={(e) => setEditingCategory({ ...editingCategory, visible: e.target.checked })} />
                      <span>Show category on storefront</span>
                    </label>
                    <div className="flex justify-between pt-2">
                      {!editingCategory.isNew ? (
                        <button type="button" onClick={() => { setCategories((prev) => prev.filter((c) => c.id !== editingCategory.id)); setEditingCategory(null); onTriggerToast('Category removed'); }} className="px-4 py-2 rounded-full bg-red-50 text-red-600 text-xs font-semibold">
                          Delete
                        </button>
                      ) : <span />}
                      <div className="flex gap-2">
                        <button type="button" onClick={() => setEditingCategory(null)} className="px-4 py-2 rounded-full border border-[#E9DCCB] text-xs">Cancel</button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!editingCategory.title.trim()) return;
                            const cleanCat = {
                              id: editingCategory.isNew ? editingCategory.title : editingCategory.id,
                              title: editingCategory.title,
                              shortDesc: editingCategory.shortDesc,
                              image: editingCategory.image || INITIAL_CATEGORIES[0].image,
                              visible: editingCategory.visible !== false
                            };
                            const updated = editingCategory.isNew
                              ? [...categories, cleanCat]
                              : categories.map((c) => (c.id === editingCategory.id ? cleanCat : c));
                            setCategories(updated);
                            setEditingCategory(null);
                            if (publishedConfig.firebaseDatabaseUrl) await onSyncCloud({ categories: updated });
                            onTriggerToast('Category saved ♡');
                          }}
                          className="px-6 py-2 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold"
                        >
                          Save Category
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeSection === 'homepage' && (
            <div className="space-y-5">
              <div className="bg-white p-4 sm:p-5 rounded-3xl border border-[#C88F9B]/45 flex flex-wrap items-center justify-between gap-3 shadow-xs">
                <div>
                  <span className="text-[11px] uppercase tracking-widest font-bold text-[#C88F9B]">
                    {hasUnpublishedDraft ? '● Editing Draft (Not Live Yet)' : '✓ Live & Published'}
                  </span>
                  <p className="text-xs text-[#463832]/75">
                    Preview your edits across Desktop, Tablet & Mobile before publishing publicly.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => {
                      setDraftConfig(publishedConfig);
                      onTriggerToast('Draft reset to live published version');
                    }}
                    disabled={!hasUnpublishedDraft}
                    className="px-4 py-2.5 rounded-full border border-[#E9DCCB] text-xs font-semibold disabled:opacity-40 flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Discard Changes
                  </button>

                  <button
                    onClick={() => {
                      StorageService.setState('draftConfig', draftConfig);
                      onTriggerToast('Homepage draft saved safely ♡');
                    }}
                    className="px-4 py-2.5 rounded-full bg-[#F5DDE0] text-[#463832] text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Save className="w-3.5 h-3.5" /> Save Draft
                  </button>

                  <button
                    onClick={() => setPublishConfirmOpen(true)}
                    className="px-6 py-2.5 rounded-full bg-[#463832] hover:bg-[#2f2521] text-[#FFF9F2] text-xs font-semibold uppercase tracking-wider shadow-md flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4 text-[#A8B5A0]" /> Publish Changes
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                <div className="xl:col-span-5 space-y-3">
                  {[
                    { id: 'hero', label: 'Hero Banner (Desktop & Mobile Photos)' },
                    { id: 'announcement', label: 'Announcement Bar & Colours' },
                    { id: 'categories', label: 'Featured Categories Section' },
                    { id: 'featured', label: 'Featured Bestsellers Section' },
                    { id: 'about', label: 'About Us / Aastha’s Story' },
                    { id: 'instagram', label: 'Instagram Showcase Section' },
                    { id: 'banners', label: 'Promotional Banners' },
                    { id: 'footer', label: 'Footer & Brand Description' }
                  ].map((acc) => {
                    const isOpen = editorAccordion === acc.id;
                    return (
                      <div key={acc.id} className="bg-white rounded-3xl border border-[#E9DCCB] overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setEditorAccordion(isOpen ? '' : acc.id)}
                          className="w-full px-5 py-4 text-left flex items-center justify-between font-serif-editorial text-xl font-semibold hover:bg-[#FFF9F2]"
                        >
                          <span>{acc.label}</span>
                          <ChevronRight className={`w-4 h-4 text-[#C88F9B] transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                        </button>

                        {isOpen && (
                          <div className="p-5 pt-2 border-t border-[#E9DCCB]/60 space-y-4 text-xs">
                            {acc.id === 'hero' && (
                              <>
                                <label className="flex items-center gap-2 font-semibold">
                                  <input type="checkbox" checked={draftConfig.heroEnabled !== false} onChange={(e) => setDraftConfig({ ...draftConfig, heroEnabled: e.target.checked })} />
                                  <span>Show Hero Section</span>
                                </label>
                                <DeviceImageUploader label="Desktop & Laptop Hero Image" aspectPreset="portrait" value={draftConfig.heroImage} onChange={(img) => setDraftConfig({ ...draftConfig, heroImage: img })} onMediaSaved={handleMediaSaved} />
                                <DeviceImageUploader label="Mobile Phone Hero Image (Optimised for Phones)" aspectPreset="portrait" value={draftConfig.heroMobileImage} onChange={(img) => setDraftConfig({ ...draftConfig, heroMobileImage: img })} onMediaSaved={handleMediaSaved} />
                                <div>
                                  <label className="font-semibold block mb-1">Hero Heading</label>
                                  <textarea rows={2} value={draftConfig.heroHeadline} onChange={(e) => setDraftConfig({ ...draftConfig, heroHeadline: e.target.value })} className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                                </div>
                                <div>
                                  <label className="font-semibold block mb-1">Hero Subtitle</label>
                                  <textarea rows={2} value={draftConfig.heroSubheading} onChange={(e) => setDraftConfig({ ...draftConfig, heroSubheading: e.target.value })} className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <label className="font-semibold block mb-1">Primary Button Text</label>
                                    <input value={draftConfig.heroPrimaryBtnText} onChange={(e) => setDraftConfig({ ...draftConfig, heroPrimaryBtnText: e.target.value })} className="w-full px-3 py-2 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                                  </div>
                                  <div>
                                    <label className="font-semibold block mb-1">Primary Destination</label>
                                    <select value={draftConfig.heroPrimaryBtnDest} onChange={(e) => setDraftConfig({ ...draftConfig, heroPrimaryBtnDest: e.target.value })} className="w-full px-3 py-2 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]">
                                      <option value="shop">Shop Catalogue</option>
                                      <option value="custom">Custom Order Studio</option>
                                      <option value="story">Our Story</option>
                                    </select>
                                  </div>
                                </div>
                              </>
                            )}

                            {acc.id === 'announcement' && (
                              <>
                                <label className="flex items-center gap-2 font-semibold">
                                  <input type="checkbox" checked={draftConfig.announcementEnabled !== false} onChange={(e) => setDraftConfig({ ...draftConfig, announcementEnabled: e.target.checked })} />
                                  <span>Enable Top Announcement Bar</span>
                                </label>
                                <div>
                                  <label className="font-semibold block mb-1">Rotating Messages (One per line)</label>
                                  <textarea rows={3} value={(draftConfig.announcements || []).join('\n')} onChange={(e) => setDraftConfig({ ...draftConfig, announcements: e.target.value.split('\n').filter(Boolean) })} className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                  <div>
                                    <label className="font-semibold block mb-1">Background Colour</label>
                                    <input type="color" value={draftConfig.announcementBg || '#463832'} onChange={(e) => setDraftConfig({ ...draftConfig, announcementBg: e.target.value })} className="w-full h-10 rounded-xl cursor-pointer" />
                                  </div>
                                  <div>
                                    <label className="font-semibold block mb-1">Text Colour</label>
                                    <input type="color" value={draftConfig.announcementText || '#FFF9F2'} onChange={(e) => setDraftConfig({ ...draftConfig, announcementText: e.target.value })} className="w-full h-10 rounded-xl cursor-pointer" />
                                  </div>
                                </div>
                              </>
                            )}

                            {acc.id === 'categories' && (
                              <>
                                <label className="flex items-center gap-2 font-semibold">
                                  <input type="checkbox" checked={draftConfig.categoriesEnabled !== false} onChange={(e) => setDraftConfig({ ...draftConfig, categoriesEnabled: e.target.checked })} />
                                  <span>Show Featured Categories Section</span>
                                </label>
                                <input value={draftConfig.categoriesHeading} onChange={(e) => setDraftConfig({ ...draftConfig, categoriesHeading: e.target.value })} placeholder="Section Heading" className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                                <textarea rows={2} value={draftConfig.categoriesSubheading} onChange={(e) => setDraftConfig({ ...draftConfig, categoriesSubheading: e.target.value })} placeholder="Section Subtitle" className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                              </>
                            )}

                            {acc.id === 'featured' && (
                              <>
                                <label className="flex items-center gap-2 font-semibold">
                                  <input type="checkbox" checked={draftConfig.featuredSectionEnabled !== false} onChange={(e) => setDraftConfig({ ...draftConfig, featuredSectionEnabled: e.target.checked })} />
                                  <span>Show Bestsellers Section</span>
                                </label>
                                <input value={draftConfig.featuredSectionHeading} onChange={(e) => setDraftConfig({ ...draftConfig, featuredSectionHeading: e.target.value })} placeholder="Section Heading" className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                                <div>
                                  <label className="font-semibold block mb-1">Number of Products Displayed ({draftConfig.featuredProductCount})</label>
                                  <input type="range" min="4" max="12" step="2" value={draftConfig.featuredProductCount} onChange={(e) => setDraftConfig({ ...draftConfig, featuredProductCount: Number(e.target.value) })} className="w-full accent-[#C88F9B]" />
                                </div>
                              </>
                            )}

                            {acc.id === 'about' && (
                              <>
                                <label className="flex items-center gap-2 font-semibold">
                                  <input type="checkbox" checked={draftConfig.storyEnabled !== false} onChange={(e) => setDraftConfig({ ...draftConfig, storyEnabled: e.target.checked })} />
                                  <span>Show About Us / Brand Story Section</span>
                                </label>
                                <DeviceImageUploader label="Studio / Crocheting Hands Photo" value={draftConfig.storyImage} onChange={(img) => setDraftConfig({ ...draftConfig, storyImage: img })} onMediaSaved={handleMediaSaved} />
                                <input value={draftConfig.storyHeadline} onChange={(e) => setDraftConfig({ ...draftConfig, storyHeadline: e.target.value })} className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                                <textarea rows={3} value={draftConfig.storyBody} onChange={(e) => setDraftConfig({ ...draftConfig, storyBody: e.target.value })} className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                              </>
                            )}

                            {acc.id === 'instagram' && (
                              <>
                                <label className="flex items-center gap-2 font-semibold">
                                  <input type="checkbox" checked={draftConfig.instagramEnabled !== false} onChange={(e) => setDraftConfig({ ...draftConfig, instagramEnabled: e.target.checked })} />
                                  <span>Show Instagram Moments Section</span>
                                </label>
                                <input value={draftConfig.instagramHeading} onChange={(e) => setDraftConfig({ ...draftConfig, instagramHeading: e.target.value })} className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                                <input value={draftConfig.instagramSubheading} onChange={(e) => setDraftConfig({ ...draftConfig, instagramSubheading: e.target.value })} className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                              </>
                            )}

                            {acc.id === 'banners' && (
                              <div className="space-y-4">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDraftConfig({
                                      ...draftConfig,
                                      promoBanners: [
                                        ...(draftConfig.promoBanners || []),
                                        {
                                          id: `banner-${Date.now()}`,
                                          enabled: true,
                                          heading: 'New Handmade Drop ♡',
                                          text: 'Explore fresh pastel creations handcrafted by Aastha.',
                                          buttonText: 'Shop Now',
                                          destination: 'All',
                                          image: ''
                                        }
                                      ]
                                    })
                                  }
                                  className="w-full py-2.5 rounded-full bg-[#463832] text-[#FFF9F2] font-semibold"
                                >
                                  + Add Promotional Banner
                                </button>
                                {(draftConfig.promoBanners || []).map((b, bIdx) => (
                                  <div key={b.id} className="p-3.5 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB] space-y-2.5">
                                    <div className="flex justify-between items-center">
                                      <label className="flex items-center gap-1.5 font-semibold">
                                        <input
                                          type="checkbox"
                                          checked={b.enabled !== false}
                                          onChange={(e) => {
                                            const next = [...draftConfig.promoBanners];
                                            next[bIdx] = { ...b, enabled: e.target.checked };
                                            setDraftConfig({ ...draftConfig, promoBanners: next });
                                          }}
                                        />
                                        <span>Banner #{bIdx + 1} Active</span>
                                      </label>
                                      <button
                                        type="button"
                                        onClick={() => setDraftConfig({ ...draftConfig, promoBanners: draftConfig.promoBanners.filter((_, i) => i !== bIdx) })}
                                        className="text-red-600 font-semibold"
                                      >
                                        Remove
                                      </button>
                                    </div>
                                    <DeviceImageUploader
                                      label="Banner Image"
                                      aspectPreset="hero"
                                      value={b.image}
                                      onChange={(img) => {
                                        const next = [...draftConfig.promoBanners];
                                        next[bIdx] = { ...b, image: img };
                                        setDraftConfig({ ...draftConfig, promoBanners: next });
                                      }}
                                      onMediaSaved={handleMediaSaved}
                                    />
                                    <input placeholder="Banner Heading" value={b.heading} onChange={(e) => { const next = [...draftConfig.promoBanners]; next[bIdx] = { ...b, heading: e.target.value }; setDraftConfig({ ...draftConfig, promoBanners: next }); }} className="w-full px-3 py-2 rounded-xl bg-white border border-[#E9DCCB]" />
                                    <input placeholder="Promotional Text" value={b.text} onChange={(e) => { const next = [...draftConfig.promoBanners]; next[bIdx] = { ...b, text: e.target.value }; setDraftConfig({ ...draftConfig, promoBanners: next }); }} className="w-full px-3 py-2 rounded-xl bg-white border border-[#E9DCCB]" />
                                  </div>
                                ))}
                              </div>
                            )}

                            {acc.id === 'footer' && (
                              <>
                                <DeviceImageUploader label="Footer Brand Logo (Optional)" aspectPreset="square" value={draftConfig.footerLogoImage} onChange={(img) => setDraftConfig({ ...draftConfig, footerLogoImage: img })} onMediaSaved={handleMediaSaved} />
                                <textarea rows={3} value={draftConfig.footerDescription} onChange={(e) => setDraftConfig({ ...draftConfig, footerDescription: e.target.value })} className="w-full px-3.5 py-2.5 rounded-xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Live Preview Frame */}
                <div className="xl:col-span-7 bg-white rounded-3xl border border-[#E9DCCB] p-4 sm:p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E9DCCB]">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#463832]">
                      Live Interactive Website Preview
                    </span>
                    <div className="flex items-center gap-1.5 bg-[#FFF9F2] p-1 rounded-full border border-[#E9DCCB]">
                      {[
                        { id: 'desktop', label: 'Desktop' },
                        { id: 'tablet', label: 'Tablet' },
                        { id: 'mobile', label: 'Mobile' }
                      ].map((dev) => (
                        <button
                          key={dev.id}
                          type="button"
                          onClick={() => setPreviewDevice(dev.id)}
                          className={`px-3 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1.5 transition ${
                            previewDevice === dev.id ? 'bg-[#463832] text-[#FFF9F2]' : 'text-[#463832]'
                          }`}
                        >
                          {dev.id === 'desktop' && <Monitor className="w-3.5 h-3.5" />}
                          {dev.id === 'tablet' && <Tablet className="w-3.5 h-3.5" />}
                          {dev.id === 'mobile' && <Smartphone className="w-3.5 h-3.5" />}
                          <span>{dev.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="bg-[#E9DCCB]/35 p-3 sm:p-4 rounded-2xl overflow-x-auto flex justify-center">
                    <div
                      style={{
                        width: previewDevice === 'mobile' ? '375px' : previewDevice === 'tablet' ? '700px' : '100%',
                        backgroundColor: '#FFF9F2'
                      }}
                      className="rounded-2xl border-2 border-[#463832]/20 shadow-xl overflow-hidden transition-all duration-300 max-h-[760px] overflow-y-auto"
                    >
                      {draftConfig.announcementEnabled !== false && draftConfig.announcements?.length > 0 && (
                        <div style={{ backgroundColor: draftConfig.announcementBg, color: draftConfig.announcementText }} className="text-[11px] py-1.5 px-3 text-center font-medium">
                          {draftConfig.announcements[0]}
                        </div>
                      )}

                      <div className="px-4 py-3 border-b border-[#E9DCCB] flex items-center justify-between bg-[#FFF9F2]">
                        <div className="flex items-center gap-2">
                          {draftConfig.logoImage && <img src={draftConfig.logoImage} alt="" className="w-7 h-7 rounded-full object-cover" />}
                          <div>
                            <p className="font-serif-editorial text-lg font-semibold leading-none">{draftConfig.brandName}</p>
                            <p className="text-[8px] tracking-widest text-[#C88F9B]">{draftConfig.brandSubtitle}</p>
                          </div>
                        </div>
                        <span className="text-[10px] px-2.5 py-1 rounded-full bg-[#F5DDE0]/60 font-semibold">
                          {previewDevice.toUpperCase()} VIEW
                        </span>
                      </div>

                      {draftConfig.heroEnabled !== false && (
                        <div className={`p-5 grid gap-5 items-center ${previewDevice === 'desktop' ? 'grid-cols-2' : 'grid-cols-1 text-center'}`}>
                          <div className="space-y-3">
                            <h2 className="font-serif-editorial text-3xl font-semibold leading-tight whitespace-pre-line">
                              {draftConfig.heroHeadline}
                            </h2>
                            <p className="text-xs text-[#463832]/80">{draftConfig.heroSubheading}</p>
                            <span className="inline-block px-5 py-2.5 rounded-full bg-[#463832] text-[#FFF9F2] text-[10px] font-semibold uppercase tracking-widest">
                              {draftConfig.heroPrimaryBtnText}
                            </span>
                          </div>
                          <div className="rounded-t-[90px] rounded-b-2xl overflow-hidden border-4 border-white shadow-md aspect-[4/4.2] max-w-[260px] mx-auto w-full">
                            <img
                              src={previewDevice === 'mobile' ? (draftConfig.heroMobileImage || draftConfig.heroImage) : draftConfig.heroImage}
                              alt="Hero preview"
                              style={{ objectPosition: draftConfig.heroImagePosition }}
                              className="w-full h-full object-cover"
                            />
                          </div>
                        </div>
                      )}

                      {draftConfig.categoriesEnabled !== false && (
                        <div className="p-4 space-y-2">
                          <h3 className="font-serif-editorial text-xl font-semibold text-center">{draftConfig.categoriesHeading}</h3>
                          <div className={`grid gap-2 ${previewDevice === 'mobile' ? 'grid-cols-2' : 'grid-cols-4'}`}>
                            {categories.filter((c) => c.visible !== false).slice(0, 4).map((c) => (
                              <div key={c.id} className="bg-white rounded-xl overflow-hidden border border-[#E9DCCB]">
                                <img src={c.image} alt="" className="w-full h-16 object-cover" />
                                <p className="p-1.5 text-[10px] font-semibold truncate">{c.title}</p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {publishConfirmOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                  <div className="fixed inset-0 bg-[#463832]/50 backdrop-blur-xs" onClick={() => setPublishConfirmOpen(false)} />
                  <div className="relative bg-[#FFF9F2] w-full max-w-md rounded-3xl border border-[#E9DCCB] p-6 z-10 text-center space-y-4 shadow-2xl">
                    <CrochetFlowerAccent size={38} className="mx-auto" />
                    <h4 className="font-serif-editorial text-3xl font-semibold">Publish Homepage Changes?</h4>
                    <p className="text-xs sm:text-sm text-[#463832]/80 leading-relaxed">
                      Your updated hero photos, headings, banners, and sections will immediately go live for all visitors.
                    </p>
                    <div className="flex gap-3 justify-center pt-2">
                      <button onClick={() => setPublishConfirmOpen(false)} className="px-5 py-2.5 rounded-full border border-[#E9DCCB] text-xs font-semibold">
                        Keep Editing
                      </button>
                      <button
                        onClick={async () => {
                          setPublishedConfig(draftConfig);
                          setPublishConfirmOpen(false);
                          if (draftConfig.firebaseDatabaseUrl) {
                            await onSyncCloud({ publishedConfig: draftConfig });
                          }
                          onTriggerToast('Homepage published live to Timbells ♡');
                        }}
                        className="px-6 py-2.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-wider"
                      >
                        Confirm & Publish
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeSection === 'banners' && (
            <div className="space-y-6">
              <div className="bg-white p-6 rounded-3xl border border-[#E9DCCB] space-y-4">
                <h3 className="font-serif-editorial text-2xl font-semibold">Upload Photos to Studio Library</h3>
                <p className="text-xs text-[#463832]/75">
                  Upload photos directly from your phone gallery or computer. Everything is compressed and stored permanently.
                </p>
                <DeviceImageUploader
                  label="Add Photos to Media Library"
                  multiple={true}
                  onChange={() => onTriggerToast('Photos saved to Studio Media Library ♡')}
                  onMediaSaved={handleMediaSaved}
                />
              </div>

              <div className="bg-white p-6 rounded-3xl border border-[#E9DCCB] space-y-4">
                <h3 className="font-serif-editorial text-2xl font-semibold">Uploaded Studio Media ({mediaLibrary.length})</h3>
                {mediaLibrary.length === 0 ? (
                  <p className="text-xs text-[#463832]/70 py-6 text-center">
                    No custom device photos uploaded yet. Use the uploader above to add photos from your phone or laptop!
                  </p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    {mediaLibrary.map((m) => (
                      <div key={m.id} className="rounded-2xl border border-[#E9DCCB] overflow-hidden bg-[#FFF9F2]">
                        <img src={m.dataUrl} alt={m.name} className="w-full h-32 object-cover" />
                        <div className="p-2.5 text-[11px] space-y-1.5">
                          <p className="font-semibold truncate">{m.name}</p>
                          <p className="text-[#463832]/60">{m.sizeKB} KB • {m.createdAt}</p>
                          <div className="flex gap-1.5 pt-1">
                            <button
                              onClick={() => {
                                const updatedCfg = { ...publishedConfig, heroImage: m.dataUrl };
                                setDraftConfig(updatedCfg);
                                setPublishedConfig(updatedCfg);
                                onTriggerToast('Set as Hero Image ♡');
                              }}
                              className="flex-1 py-1 rounded-full bg-[#463832] text-[#FFF9F2] text-[10px] font-semibold"
                            >
                              Set Hero
                            </button>
                            <button
                              onClick={async () => {
                                await StorageService.deleteMedia(m.id);
                                setMediaLibrary((prev) => prev.filter((item) => item.id !== m.id));
                              }}
                              className="px-2 py-1 rounded-full bg-red-50 text-red-600 text-[10px]"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeSection === 'instagram' && (
            <div className="space-y-6">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newIg.title || !newIg.thumbnail) {
                    onTriggerToast('Please add a Reel title and upload a cover photo from your device');
                    return;
                  }
                  const updated = [
                    { id: `ig-${Date.now()}`, ...newIg, featured: true, active: true, likes: 'New' },
                    ...instagramPosts
                  ];
                  setInstagramPosts(updated);
                  setNewIg({ title: '', caption: '', thumbnail: '', videoUrl: '', reelUrl: publishedConfig.instagramUrl || DEFAULT_INSTAGRAM, embedUrl: '', isReel: true });
                  if (publishedConfig.firebaseDatabaseUrl) await onSyncCloud({ instagramPosts: updated });
                  onTriggerToast('Instagram Reel published to homepage ♡');
                }}
                className="bg-white p-6 rounded-3xl border border-[#E9DCCB] space-y-4 text-xs"
              >
                <h3 className="font-serif-editorial text-2xl font-semibold">Add Instagram Reel / Post</h3>
                <DeviceImageUploader label="Upload Reel Cover Thumbnail from Device *" aspectPreset="portrait" value={newIg.thumbnail} onChange={(img) => setNewIg({ ...newIg, thumbnail: img })} onMediaSaved={handleMediaSaved} />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input required placeholder="Reel Title *" value={newIg.title} onChange={(e) => setNewIg({ ...newIg, title: e.target.value })} className="px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  <input placeholder="Instagram Reel Link (https://www.instagram.com/reel/...)" value={newIg.reelUrl} onChange={(e) => setNewIg({ ...newIg, reelUrl: e.target.value })} className="px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  <input placeholder="Direct MP4 Video URL for Muted Scroll Autoplay (e.g. /videos/reel1.mp4)" value={newIg.videoUrl} onChange={(e) => setNewIg({ ...newIg, videoUrl: e.target.value })} className="sm:col-span-2 px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  <input placeholder="Short Story Caption" value={newIg.caption} onChange={(e) => setNewIg({ ...newIg, caption: e.target.value })} className="sm:col-span-2 px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                </div>
                <button type="submit" className="px-7 py-3.5 rounded-full bg-[#463832] text-[#FFF9F2] font-semibold uppercase tracking-widest">
                  Publish Reel to Homepage
                </button>
              </form>

              {editingIg && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!editingIg.title?.trim()) {
                      onTriggerToast('Please enter a Reel title');
                      return;
                    }
                    const updated = instagramPosts.map((item) => (item.id === editingIg.id ? editingIg : item));
                    setInstagramPosts(updated);
                    setEditingIg(null);
                    if (publishedConfig.firebaseDatabaseUrl || isFirebaseAuthConfigured()) {
                      await onSyncCloud({ instagramPosts: updated });
                    }
                    onTriggerToast('Reel updated & synced ♡');
                  }}
                  className="bg-white p-6 rounded-3xl border-2 border-[#C88F9B] space-y-4 text-xs shadow-sm"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="font-serif-editorial text-2xl font-semibold">Edit Reel / Post</h3>
                    <button type="button" onClick={() => setEditingIg(null)} className="p-1.5 rounded-full hover:bg-[#FFF9F2]">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <DeviceImageUploader
                    label="Reel Cover Thumbnail"
                    aspectPreset="portrait"
                    value={editingIg.thumbnail || ''}
                    onChange={(img) => setEditingIg({ ...editingIg, thumbnail: img })}
                    onMediaSaved={handleMediaSaved}
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="font-semibold block mb-1">Reel Title *</label>
                      <input
                        required
                        value={editingIg.title || ''}
                        onChange={(e) => setEditingIg({ ...editingIg, title: e.target.value })}
                        placeholder="Reel Title *"
                        className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                      />
                    </div>
                    <div>
                      <label className="font-semibold block mb-1">Instagram Reel Link</label>
                      <input
                        value={editingIg.reelUrl || ''}
                        onChange={(e) => setEditingIg({ ...editingIg, reelUrl: e.target.value })}
                        placeholder="https://www.instagram.com/reel/..."
                        className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="font-semibold block mb-1">Direct MP4 Video URL (Muted Scroll Autoplay)</label>
                      <input
                        value={editingIg.videoUrl || ''}
                        onChange={(e) => setEditingIg({ ...editingIg, videoUrl: e.target.value })}
                        placeholder="/videos/reel1.mp4 or https://.../video.mp4"
                        className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                      />
                    </div>
                    <div>
                      <label className="font-semibold block mb-1">Likes Label</label>
                      <input
                        value={editingIg.likes || ''}
                        onChange={(e) => setEditingIg({ ...editingIg, likes: e.target.value })}
                        placeholder="e.g. 1.4k"
                        className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                      />
                    </div>
                    <div className="flex items-end pb-2">
                      <label className="flex items-center gap-2 font-semibold">
                        <input
                          type="checkbox"
                          checked={editingIg.isReel !== false}
                          onChange={(e) => setEditingIg({ ...editingIg, isReel: e.target.checked })}
                        />
                        <span>Show as Reel (Play badge)</span>
                      </label>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="font-semibold block mb-1">Short Story Caption</label>
                      <input
                        value={editingIg.caption || ''}
                        onChange={(e) => setEditingIg({ ...editingIg, caption: e.target.value })}
                        placeholder="Short Story Caption"
                        className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" className="px-7 py-3 rounded-full bg-[#463832] text-[#FFF9F2] font-semibold uppercase tracking-widest">
                      Save Reel Changes
                    </button>
                    <button type="button" onClick={() => setEditingIg(null)} className="px-5 py-3 rounded-full border border-[#E9DCCB] font-semibold">
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {instagramPosts.map((post, idx) => (
                  <div key={post.id} className="bg-white p-4 rounded-2xl border border-[#E9DCCB] space-y-3">
                    {post.videoUrl ? (
                      <video src={post.videoUrl} poster={post.thumbnail || undefined} muted loop playsInline className="w-full h-40 rounded-xl object-cover" />
                    ) : (
                      <img src={post.thumbnail} alt="" className="w-full h-40 rounded-xl object-cover" />
                    )}
                    <p className="text-xs font-semibold line-clamp-1">{post.title}</p>
                    <div className="flex items-center justify-between pt-1">
                      <div className="flex gap-1">
                        <button disabled={idx === 0} onClick={() => { const next = [...instagramPosts]; [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]; setInstagramPosts(next); }} className="p-1.5 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] disabled:opacity-30">
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button disabled={idx === instagramPosts.length - 1} onClick={() => { const next = [...instagramPosts]; [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]]; setInstagramPosts(next); }} className="p-1.5 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] disabled:opacity-30">
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <button onClick={() => setEditingIg({ ...post })} className="text-xs text-[#463832] font-semibold hover:underline">
                          Edit
                        </button>
                        <button onClick={() => setInstagramPosts((prev) => prev.filter((item) => item.id !== post.id))} className="text-xs text-red-600 font-semibold">
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeSection === 'custom' && (
            <div className="space-y-4">
              {customEnquiries.length === 0 ? (
                <div className="bg-white p-10 rounded-3xl border border-[#E9DCCB] text-center text-xs text-[#463832]/75">
                  No custom order requests yet. Customer custom briefs submitted on the website will appear here.
                </div>
              ) : (
                customEnquiries.map((enq) => (
                  <div key={enq.id} className="bg-white p-6 rounded-3xl border border-[#E9DCCB] space-y-3">
                    <div className="flex flex-wrap justify-between gap-3">
                      <div>
                        <span className="text-xs font-bold text-[#C88F9B]">{enq.id}</span>
                        <h4 className="font-serif-editorial text-2xl font-semibold">{enq.customerName} — {enq.productType}</h4>
                        <p className="text-xs text-[#463832]/75">
                          Colours: {enq.colors} • Qty: {enq.quantity} • Budget: {enq.budget} • Delivery: {enq.deliveryDate}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={enq.status}
                          onChange={(e) => {
                            const s = e.target.value;
                            setCustomEnquiries((prev) => prev.map((item) => (item.id === enq.id ? { ...item, status: s } : item)));
                          }}
                          className="px-3.5 py-2 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] text-xs font-semibold"
                        >
                          <option>New Enquiry</option>
                          <option>In Discussion</option>
                          <option>Quote Sent</option>
                          <option>Confirmed & Crafting</option>
                          <option>Completed</option>
                        </select>
                        <a
                          href={`https://wa.me/${enq.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi ${enq.customerName}! ♡ Following up on your custom Timbells request (${enq.id}) for ${enq.productType}.`)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-4 py-2 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <MessageCircle className="w-3.5 h-3.5" /> Reply on WhatsApp
                        </a>
                      </div>
                    </div>
                    <p className="text-sm bg-[#FFF9F2] p-3.5 rounded-2xl border border-[#E9DCCB]">{enq.description}</p>
                    {enq.referenceImage && (
                      <img src={enq.referenceImage} alt="Customer reference" className="w-24 h-24 rounded-2xl object-cover border border-[#E9DCCB]" />
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {activeSection === 'orders' && (
            <div className="space-y-4">
              {orders.length === 0 ? (
                <div className="bg-white p-10 rounded-3xl border border-[#E9DCCB] text-center text-xs text-[#463832]/75">
                  No customer orders yet.
                </div>
              ) : (
                orders.map((ord) => (
                  <div key={ord.id} className="bg-white p-5 rounded-3xl border border-[#E9DCCB] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <span className="font-bold text-base">{ord.id}</span> • <span className="text-sm">{ord.customerName} ({ord.mobile})</span>
                        <p className="text-xs text-[#463832]/70">{ord.address}, {ord.city}, {ord.state} - {ord.pinCode}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={ord.status}
                          onChange={(e) => {
                            const nextStatus = e.target.value;
                            setOrders((prev) => prev.map((o) => (o.id === ord.id ? { ...o, status: nextStatus } : o)));
                            onTriggerToast(`Order ${ord.id} updated to "${nextStatus}"`);
                          }}
                          className="px-3.5 py-2 rounded-full bg-[#FFF9F2] border border-[#C88F9B] text-xs font-semibold"
                        >
                          {ORDER_STAGES.map((st) => <option key={st} value={st}>{st}</option>)}
                          <option value="Cancelled">Cancelled</option>
                        </select>
                        <input
                          type="text"
                          placeholder="Courier Tracking ID"
                          value={ord.trackingId || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setOrders((prev) => prev.map((o) => (o.id === ord.id ? { ...o, trackingId: val } : o)));
                          }}
                          className="px-3 py-2 rounded-full bg-[#FFF9F2] border border-[#E9DCCB] text-xs w-40"
                        />
                      </div>
                    </div>
                    <div className="text-xs bg-[#FFF9F2] p-3.5 rounded-2xl flex flex-wrap justify-between gap-2">
                      <span>{ord.items.map((i) => `${i.name} (${i.color}) ×${i.qty}`).join(', ')}</span>
                      <span className="font-bold">Total: {formatINR(ord.total)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeSection === 'reviews' && (
            <div className="space-y-4">
              {reviews.length === 0 ? (
                <div className="bg-white p-10 rounded-3xl border border-[#E9DCCB] text-center text-xs text-[#463832]/75">
                  No customer reviews submitted yet.
                </div>
              ) : (
                reviews.map((rev) => (
                  <div key={rev.id} className="bg-white p-5 rounded-3xl border border-[#E9DCCB] flex flex-wrap items-center justify-between gap-4">
                    <div className="max-w-xl">
                      <span className="text-xs font-bold text-[#C88F9B]">{rev.productName}</span>
                      <p className="text-sm font-semibold">{rev.customerName} ({rev.rating}/5 ★)</p>
                      <p className="text-xs text-[#463832]/80 mt-1">“{rev.comment}”</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => {
                          setReviews((prev) => prev.map((r) => (r.id === rev.id ? { ...r, approved: !r.approved } : r)));
                          onTriggerToast(rev.approved ? 'Review hidden' : 'Review published live ♡');
                        }}
                        className={`px-4 py-2 rounded-full text-xs font-semibold ${
                          rev.approved ? 'bg-[#A8B5A0]/35 text-[#463832]' : 'bg-[#463832] text-[#FFF9F2]'
                        }`}
                      >
                        {rev.approved ? 'Published ✓' : 'Approve & Publish'}
                      </button>
                      <button onClick={() => setReviews((prev) => prev.filter((r) => r.id !== rev.id))} className="px-3 py-2 rounded-full bg-red-50 text-red-600 text-xs">
                        Delete
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeSection === 'inventory' && (
            <div className="bg-white p-5 sm:p-6 rounded-3xl border border-[#E9DCCB] space-y-4">
              <div className="flex justify-between items-center">
                <h3 className="font-serif-editorial text-2xl font-semibold">Quick Stock & Price Manager</h3>
                <span className="text-xs text-[#463832]/70">Tap + / - to update stock instantly</span>
              </div>
              <div className="divide-y divide-[#E9DCCB]/60">
                {products.map((p) => (
                  <div key={p.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <img src={p.images?.[0]} alt="" className="w-12 h-12 rounded-xl object-cover shrink-0" />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">{p.name}</p>
                        <p className="text-xs text-[#463832]/65">{p.sku} • {formatINR(p.price)}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      {p.stock <= 5 && (
                        <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">
                          Low Stock
                        </span>
                      )}
                      <div className="flex items-center bg-[#FFF9F2] border border-[#E9DCCB] rounded-full px-2 py-1">
                        <button onClick={() => setProducts((prev) => prev.map((item) => (item.id === p.id ? { ...item, stock: Math.max(0, item.stock - 1) } : item)))} className="p-1.5">
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="px-3 text-xs font-bold">{p.stock}</span>
                        <button onClick={() => setProducts((prev) => prev.map((item) => (item.id === p.id ? { ...item, stock: item.stock + 1 } : item)))} className="p-1.5">
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeSection === 'settings' && (
            <div className="space-y-6 max-w-3xl">
              {/* CHANGE ADMIN EMAIL & PASSWORD */}
              <div className="bg-white p-6 sm:p-8 rounded-3xl border border-[#E9DCCB] space-y-4">
                <div className="flex items-center gap-2.5">
                  <KeyRound className="w-5 h-5 text-[#C88F9B]" />
                  <h3 className="font-serif-editorial text-2xl sm:text-3xl font-semibold">Admin Login ID & Password</h3>
                </div>
                <p className="text-xs text-[#463832]/75">
                  Change your studio login email and password before publishing your site online.
                </p>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newAdminEmail.includes('@')) {
                      onTriggerToast('Please enter a valid admin email address');
                      return;
                    }
                    if (newAdminPass.length < 6) {
                      onTriggerToast('New password must be at least 6 characters long');
                      return;
                    }
                    if (newAdminPass !== confirmAdminPass) {
                      onTriggerToast('Passwords do not match — please re-enter');
                      return;
                    }
                    if (isFirebaseAuthConfigured()) {
                      try {
                        await firebaseChangePassword(newAdminPass);
                        setNewAdminPass('');
                        setConfirmAdminPass('');
                        onTriggerToast('Admin password updated securely in Firebase Auth ♡');
                      } catch (err) {
                        onTriggerToast(err?.message || 'Sign out & back in before changing password.');
                      }
                      return;
                    }
                    const nextCreds = { email: newAdminEmail.trim(), password: newAdminPass };
                    setAdminCredentials(nextCreds);
                    setNewAdminPass('');
                    setConfirmAdminPass('');
                    if (publishedConfig.firebaseDatabaseUrl) {
                      const res = await onSyncCloud({ adminCredentials: nextCreds });
                      if (res.ok) {
                        onTriggerToast('Admin ID & Password updated & synced to Cloud ♡');
                      } else {
                        onTriggerToast(`Saved locally, but Cloud sync failed: ${res.error}`);
                      }
                    } else {
                      onTriggerToast('Admin ID & Password updated locally ♡');
                    }
                  }}
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs"
                >
                  <div className="sm:col-span-2">
                    <label className="font-semibold block mb-1">Admin Login Email</label>
                    <input
                      type="email"
                      required
                      value={newAdminEmail}
                      onChange={(e) => setNewAdminEmail(e.target.value)}
                      className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                    />
                  </div>
                  <div>
                    <label className="font-semibold block mb-1">New Password (min 6 chars)</label>
                    <input
                      type="password"
                      required
                      value={newAdminPass}
                      onChange={(e) => setNewAdminPass(e.target.value)}
                      placeholder="Enter new password"
                      className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                    />
                  </div>
                  <div>
                    <label className="font-semibold block mb-1">Confirm New Password</label>
                    <input
                      type="password"
                      required
                      value={confirmAdminPass}
                      onChange={(e) => setConfirmAdminPass(e.target.value)}
                      placeholder="Confirm password"
                      className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                    />
                  </div>
                  <div className="sm:col-span-2 pt-1">
                    <button type="submit" className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] font-semibold uppercase tracking-widest">
                      Update Admin Login Credentials
                    </button>
                  </div>
                </form>
              </div>

              {/* CONNECT FREE FIREBASE CLOUD BACKEND */}
              <div className="bg-white p-6 sm:p-8 rounded-3xl border border-[#E9DCCB] space-y-4">
                <div className="flex items-center gap-2.5">
                  <Cloud className="w-5 h-5 text-[#C88F9B]" />
                  <h3 className="font-serif-editorial text-2xl sm:text-3xl font-semibold">Live Firebase Cloud Backend</h3>
                </div>
                <p className="text-xs text-[#463832]/80 leading-relaxed">
                  Paste your free <strong>Firebase Realtime Database URL</strong> (e.g. <code className="font-mono bg-[#FFF9F2] px-1.5 py-0.5 rounded">https://timbells-store-default-rtdb.firebaseio.com</code>) so any product, price, or photo you upload on your phone syncs live to all customers worldwide!
                </p>
                <div className="space-y-3 text-xs">
                  <input
                    type="url"
                    placeholder="https://your-project-default-rtdb.firebaseio.com"
                    value={draftConfig.firebaseDatabaseUrl || ''}
                    onChange={(e) => setDraftConfig({ ...draftConfig, firebaseDatabaseUrl: e.target.value })}
                    className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB] font-mono"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        const updatedCfg = { ...publishedConfig, firebaseDatabaseUrl: draftConfig.firebaseDatabaseUrl };
                        setPublishedConfig(updatedCfg);
                        const res = await onSyncCloud({ publishedConfig: updatedCfg }, { full: true });
                        if (res.ok) onTriggerToast('Connected & synced all store data to Firebase Cloud ♡');
                        else onTriggerToast(res.error || 'Saved URL — check Firebase rules to sync');
                      }}
                      className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] font-semibold uppercase tracking-widest"
                    >
                      Save &amp; Push All to Firebase
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await onPullCloud(draftConfig.firebaseDatabaseUrl);
                        if (res.ok && res.hasData) onTriggerToast('Pulled latest store data from Firebase ♡');
                        else if (res.ok) onTriggerToast('Firebase is reachable, but empty. Click Push All to initialize.');
                        else onTriggerToast(res.error || 'Failed to pull from Firebase');
                      }}
                      className="px-5 py-3 rounded-full border border-[#463832] text-[#463832] font-semibold uppercase tracking-widest flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Pull Latest from Cloud</span>
                    </button>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB] text-[11px] text-[#463832]/85 space-y-1">
                    <p className="font-bold">Required Firebase Realtime Database Rules (if you see 401/403 Sync Error):</p>
                    <pre className="font-mono bg-white p-2 rounded-xl border border-[#E9DCCB] overflow-x-auto">{`{ "rules": { ".read": true, ".write": true } }`}</pre>
                  </div>
                </div>
              </div>

              {/* RESET / CLEAR ALL SAMPLE DATA */}
              <div className="bg-white p-6 sm:p-8 rounded-3xl border border-red-200 space-y-4">
                <div className="flex items-center gap-2.5">
                  <Database className="w-5 h-5 text-red-500" />
                  <h3 className="font-serif-editorial text-2xl sm:text-3xl font-semibold">Clear Sample Data & Reset Store</h3>
                </div>
                <p className="text-xs text-[#463832]/80 leading-relaxed">
                  Ready to launch your real store? Clear all sample products, demo orders, demo reviews, and sample Instagram posts in one click while keeping your categories, logo, and settings intact.
                </p>
                <div className="flex flex-wrap gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => setResetConfirmMode('clear-samples')}
                    className="px-5 py-3 rounded-full bg-red-600 hover:bg-red-700 text-white font-semibold uppercase tracking-wider"
                  >
                    Clear All Sample Data (Start Fresh)
                  </button>
                  <button
                    type="button"
                    onClick={() => setResetConfirmMode('restore-defaults')}
                    className="px-5 py-3 rounded-full border border-[#E9DCCB] hover:bg-[#FFF9F2] font-semibold"
                  >
                    Restore Sample Demo Data
                  </button>
                </div>
              </div>

              {/* BRAND LOGO, SHIPPING & POLICIES */}
              <div className="bg-white p-6 sm:p-8 rounded-3xl border border-[#E9DCCB] space-y-6">
                <h3 className="font-serif-editorial text-2xl sm:text-3xl font-semibold">Brand Logo, Shipping & Policies</h3>

                <DeviceImageUploader
                  label="Upload Brand Logo from Device"
                  aspectPreset="square"
                  value={draftConfig.logoImage}
                  onChange={(img) => {
                    setDraftConfig({ ...draftConfig, logoImage: img });
                    setPublishedConfig({ ...publishedConfig, logoImage: img });
                  }}
                  onMediaSaved={handleMediaSaved}
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div>
                    <label className="font-semibold block mb-1">Brand Name</label>
                    <input value={draftConfig.brandName} onChange={(e) => setDraftConfig({ ...draftConfig, brandName: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  </div>
                  <div>
                    <label className="font-semibold block mb-1">Brand Subtitle</label>
                    <input value={draftConfig.brandSubtitle} onChange={(e) => setDraftConfig({ ...draftConfig, brandSubtitle: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  </div>
                  <div>
                    <label className="font-semibold block mb-1">Flat Shipping Charge (INR)</label>
                    <input type="number" value={draftConfig.shippingFlatFee} onChange={(e) => setDraftConfig({ ...draftConfig, shippingFlatFee: Number(e.target.value) })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  </div>
                  <div>
                    <label className="font-semibold block mb-1">Free Shipping Above (INR)</label>
                    <input type="number" value={draftConfig.freeShippingThreshold} onChange={(e) => setDraftConfig({ ...draftConfig, freeShippingThreshold: Number(e.target.value) })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="font-semibold block mb-1">SEO Default Page Title</label>
                    <input value={draftConfig.seoDefaultTitle} onChange={(e) => setDraftConfig({ ...draftConfig, seoDefaultTitle: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="font-semibold block mb-1">Shipping & Preparation Policy</label>
                    <textarea rows={2} value={draftConfig.shippingPolicy} onChange={(e) => setDraftConfig({ ...draftConfig, shippingPolicy: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="font-semibold block mb-1">Return & Cancellation Policy</label>
                    <textarea rows={2} value={draftConfig.returnPolicy} onChange={(e) => setDraftConfig({ ...draftConfig, returnPolicy: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                  </div>
                </div>

                <button
                  onClick={async () => {
                    setPublishedConfig(draftConfig);
                    if (draftConfig.firebaseDatabaseUrl) await onSyncCloud({ publishedConfig: draftConfig });
                    onTriggerToast('All website settings saved & published ♡');
                  }}
                  className="px-8 py-3.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md"
                >
                  Save & Apply Website Settings
                </button>
              </div>

              {resetConfirmMode && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                  <div className="fixed inset-0 bg-[#463832]/55 backdrop-blur-xs" onClick={() => setResetConfirmMode(null)} />
                  <div className="relative bg-[#FFF9F2] w-full max-w-md rounded-3xl border border-[#E9DCCB] p-6 z-10 text-center space-y-4 shadow-2xl">
                    <AlertCircle className="w-10 h-10 text-red-500 mx-auto" />
                    <h4 className="font-serif-editorial text-2xl font-semibold">
                      {resetConfirmMode === 'clear-samples' ? 'Clear All Sample Data?' : 'Restore Sample Demo Data?'}
                    </h4>
                    <p className="text-xs text-[#463832]/80 leading-relaxed">
                      {resetConfirmMode === 'clear-samples'
                        ? 'This will remove all demo products, sample orders, sample enquiries, and sample reviews so you can add your own real creations.'
                        : 'This will restore the 12 sample crochet products and demo store content.'}
                    </p>
                    <div className="flex justify-center gap-3 pt-2">
                      <button onClick={() => setResetConfirmMode(null)} className="px-5 py-2.5 rounded-full border border-[#E9DCCB] text-xs font-semibold">
                        Cancel
                      </button>
                      <button
                        onClick={async () => {
                          const mode = resetConfirmMode;
                          setResetConfirmMode(null);
                          await onResetStoreData(mode);
                        }}
                        className="px-6 py-2.5 rounded-full bg-red-600 text-white text-xs font-semibold uppercase tracking-wider"
                      >
                        Yes, Proceed
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeSection === 'contact' && (
            <div className="bg-white p-6 sm:p-8 rounded-3xl border border-[#E9DCCB] space-y-5 max-w-2xl">
              <h3 className="font-serif-editorial text-3xl font-semibold">Contact & Social Channels</h3>
              <div className="space-y-4 text-xs">
                <div>
                  <label className="font-semibold block mb-1">WhatsApp Ordering Number (Digits with Country Code)</label>
                  <input value={draftConfig.whatsappNumber} onChange={(e) => setDraftConfig({ ...draftConfig, whatsappNumber: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                </div>
                <div>
                  <label className="font-semibold block mb-1">WhatsApp Display Number</label>
                  <input value={draftConfig.whatsappDisplay} onChange={(e) => setDraftConfig({ ...draftConfig, whatsappDisplay: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                </div>
                <div>
                  <label className="font-semibold block mb-1">Instagram Profile URL</label>
                  <input value={draftConfig.instagramUrl} onChange={(e) => setDraftConfig({ ...draftConfig, instagramUrl: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                </div>
                <div>
                  <label className="font-semibold block mb-1">Instagram Handle</label>
                  <input value={draftConfig.instagramHandle} onChange={(e) => setDraftConfig({ ...draftConfig, instagramHandle: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                </div>
                <div>
                  <label className="font-semibold block mb-1">Contact Email</label>
                  <input value={draftConfig.contactEmail} onChange={(e) => setDraftConfig({ ...draftConfig, contactEmail: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                </div>
                <div>
                  <label className="font-semibold block mb-1">Studio Location & Shipping Coverage</label>
                  <input value={draftConfig.studioLocation} onChange={(e) => setDraftConfig({ ...draftConfig, studioLocation: e.target.value })} className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]" />
                </div>
              </div>

              <button
                onClick={async () => {
                  setPublishedConfig(draftConfig);
                  if (draftConfig.firebaseDatabaseUrl) await onSyncCloud({ publishedConfig: draftConfig });
                  onTriggerToast('Contact & social links updated live ♡');
                }}
                className="px-8 py-3.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md"
              >
                Publish Contact Details
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}