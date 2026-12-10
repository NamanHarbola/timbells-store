import React, { useState, useEffect } from 'react';
import {
  User, MapPin, ShoppingBag, LogOut, Plus, Trash2, Edit3, X, Package, Sparkles
} from 'lucide-react';
import {
  isFirebaseAuthConfigured,
  firebaseSignIn,
  firebaseSignUpCustomer,
  firebaseResetPassword,
  firebaseChangePassword
} from './firebase.js';

export async function hashCustomerPassword(password) {
  const text = String(password || '');
  if (typeof window !== 'undefined' && window.crypto?.subtle) {
    const buf = await window.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`timbells_cust_salt_${text}`)
    );
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return `plain_${btoa(unescape(encodeURIComponent(text)))}`;
}

const formatINR = (num) => `₹${Number(num || 0).toLocaleString('en-IN')}`;

export function CustomerAuthModal({
  initialMode = 'login',
  customers = {},
  onClose,
  onLoginSuccess,
  onRegisterCustomer,
  onTriggerToast
}) {
  const [mode, setMode] = useState(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const firebaseReady = isFirebaseAuthConfigured();
  const customerList = Object.values(customers || {});

  const handleForgotPassword = async () => {
    setError('');
    setInfoMsg('');
    if (!email.trim().includes('@')) {
      setError('Enter your email address above first, then click Forgot Password.');
      return;
    }
    if (!firebaseReady) {
      setError('Password reset emails require Firebase Authentication to be configured.');
      return;
    }
    try {
      await firebaseResetPassword(email);
      setInfoMsg(`Password reset link sent to ${email.trim()}. Check your inbox/spam.`);
    } catch (err) {
      setError(err?.message || 'Could not send reset email.');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setInfoMsg('');
    setSubmitting(true);

    try {
      const cleanEmail = email.trim().toLowerCase();
      if (mode === 'login') {
        if (firebaseReady) {
          const user = await firebaseSignIn(cleanEmail, password);
          onLoginSuccess({
            id: user.uid,
            uid: user.uid,
            email: user.email,
            name: user.displayName || cleanEmail.split('@')[0]
          });
          onTriggerToast('Welcome back ♡');
          onClose();
        } else {
          const identifier = cleanEmail;
          const identifierDigits = email.replace(/\D/g, '').slice(-10);
          const match = customerList.find((c) => {
            const emailMatch = c.email?.toLowerCase() === identifier;
            const phoneDigits = (c.phone || '').replace(/\D/g, '').slice(-10);
            const phoneMatch = identifierDigits.length >= 10 && phoneDigits === identifierDigits;
            return emailMatch || phoneMatch;
          });

          if (!match) {
            setError('No account found with that email or phone number.');
            setSubmitting(false);
            return;
          }
          const hashed = await hashCustomerPassword(password);
          if (match.passwordHash !== hashed) {
            setError('Incorrect password. Please try again.');
            setSubmitting(false);
            return;
          }
          onLoginSuccess(match);
          onTriggerToast(`Welcome back, ${match.name.split(' ')[0]} ♡`);
          onClose();
        }
      } else {
        if (!name.trim()) {
          setError('Please enter your full name.');
          setSubmitting(false);
          return;
        }
        if (!cleanEmail.includes('@')) {
          setError('Please enter a valid email address.');
          setSubmitting(false);
          return;
        }
        if (phone.replace(/\D/g, '').length < 10) {
          setError('Please enter a valid 10-digit mobile / WhatsApp number.');
          setSubmitting(false);
          return;
        }
        if (password.length < 6) {
          setError('Password must be at least 6 characters long.');
          setSubmitting(false);
          return;
        }
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          setSubmitting(false);
          return;
        }

        if (firebaseReady) {
          const { profile } = await firebaseSignUpCustomer({
            name: name.trim(),
            email: cleanEmail,
            phone: phone.trim(),
            password
          });
          await onRegisterCustomer(profile);
          onTriggerToast(`Welcome to Timbells, ${profile.name.split(' ')[0]} ♡`);
          onClose();
        } else {
          const existing = customerList.find((c) => c.email?.toLowerCase() === cleanEmail);
          if (existing) {
            setError('An account with this email already exists. Please sign in.');
            setSubmitting(false);
            return;
          }
          const passwordHash = await hashCustomerPassword(password);
          const newCustomer = {
            id: `cust-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
            name: name.trim(),
            email: cleanEmail,
            phone: phone.trim(),
            passwordHash,
            addresses: [],
            createdAt: new Date().toISOString()
          };
          await onRegisterCustomer(newCustomer);
          onTriggerToast(`Welcome to Timbells, ${newCustomer.name.split(' ')[0]} ♡`);
          onClose();
        }
      }
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/email-already-in-use') {
        setError('An account with this email already exists. Please sign in.');
      } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        setError('Invalid email or password. Please try again.');
      } else {
        setError(err?.message || 'Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-[#463832]/55 backdrop-blur-xs" onClick={onClose} />
      <div className="relative bg-[#FFF9F2] w-full max-w-md rounded-[32px] border border-[#E9DCCB] p-6 sm:p-8 z-10 max-h-[92vh] overflow-y-auto shadow-2xl space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-full bg-[#F5DDE0] flex items-center justify-center text-[#463832]">
              <User className="w-5 h-5 text-[#C88F9B]" />
            </div>
            <div>
              <h3 className="font-serif-editorial text-2xl font-semibold text-[#463832]">
                {mode === 'login' ? 'Welcome Back' : 'Create Account'}
              </h3>
              <p className="text-[11px] text-[#463832]/70">
                Save addresses, track orders &amp; speed up checkout
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-[#F5DDE0]/50">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-2 p-1 rounded-full bg-[#E9DCCB]/45 text-xs font-semibold">
          <button
            type="button"
            onClick={() => { setMode('login'); setError(''); setInfoMsg(''); }}
            className={`py-2.5 rounded-full transition ${mode === 'login' ? 'bg-[#463832] text-[#FFF9F2] shadow-xs' : 'text-[#463832]'}`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => { setMode('signup'); setError(''); setInfoMsg(''); }}
            className={`py-2.5 rounded-full transition ${mode === 'signup' ? 'bg-[#463832] text-[#FFF9F2] shadow-xs' : 'text-[#463832]'}`}
          >
            Sign Up
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 text-xs sm:text-sm">
          {mode === 'signup' && (
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Full Name *"
              className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]"
            />
          )}

          <input
            required
            type={mode === 'login' && !firebaseReady ? 'text' : 'email'}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={mode === 'login' && !firebaseReady ? 'Email or Mobile Number *' : 'Email Address *'}
            className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]"
          />

          {mode === 'signup' && (
            <input
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Mobile / WhatsApp Number *"
              className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]"
            />
          )}

          <input
            required
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={mode === 'signup' ? 'Password (min 6 chars) *' : 'Password *'}
            className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]"
          />

          {mode === 'signup' && (
            <input
              required
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Confirm Password *"
              className="w-full px-4 py-3 rounded-2xl bg-white border border-[#E9DCCB]"
            />
          )}

          {mode === 'login' && (
            <div className="text-right">
              <button
                type="button"
                onClick={handleForgotPassword}
                className="text-xs font-semibold text-[#C88F9B] hover:underline"
              >
                Forgot password?
              </button>
            </div>
          )}

          {infoMsg && (
            <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 rounded-xl">
              {infoMsg}
            </p>
          )}

          {error && (
            <p className="text-xs text-red-600 bg-red-50 border border-red-200 px-3.5 py-2.5 rounded-xl">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3.5 rounded-full bg-[#463832] hover:bg-[#2f2521] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md transition disabled:opacity-50"
          >
            {submitting
              ? 'Please wait...'
              : mode === 'login'
                ? 'Sign In to My Account'
                : 'Create My Timbells Account'}
          </button>
        </form>
      </div>
    </div>
  );
}

export function CustomerAccountView({
  currentCustomer,
  orders = [],
  customEnquiries = [],
  onOpenAuthModal,
  onUpdateCustomer,
  onLogout,
  onTrackOrder,
  onNavigate,
  onTriggerToast
}) {
  const [activeTab, setActiveTab] = useState('orders');

  const [profileForm, setProfileForm] = useState({
    name: currentCustomer?.name || '',
    email: currentCustomer?.email || '',
    phone: currentCustomer?.phone || ''
  });
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');

  const [showAddrForm, setShowAddrForm] = useState(false);
  const [editingAddrId, setEditingAddrId] = useState(null);
  const [addrForm, setAddrForm] = useState({
    label: 'Home',
    fullName: currentCustomer?.name || '',
    phone: currentCustomer?.phone || '',
    address: '',
    city: '',
    state: '',
    pinCode: '',
    isDefault: true
  });

  useEffect(() => {
    if (currentCustomer) {
      setProfileForm({
        name: currentCustomer.name || '',
        email: currentCustomer.email || '',
        phone: currentCustomer.phone || ''
      });
    }
  }, [currentCustomer]);

  if (!currentCustomer) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 sm:py-24">
        <div className="bg-white rounded-[32px] border border-[#E9DCCB] p-8 sm:p-10 text-center space-y-5 shadow-xs">
          <div className="w-16 h-16 rounded-full bg-[#F5DDE0] text-[#463832] mx-auto flex items-center justify-center">
            <User className="w-7 h-7 text-[#C88F9B]" />
          </div>
          <div className="space-y-2">
            <span className="text-[11px] uppercase tracking-[0.22em] text-[#C88F9B] font-semibold">
              Timbells Customer Club
            </span>
            <h1 className="font-serif-editorial text-3xl sm:text-4xl font-semibold">
              Your Personal Crochet Corner
            </h1>
            <p className="text-xs sm:text-sm text-[#463832]/75 max-w-md mx-auto leading-relaxed">
              Sign in or create an account to save your delivery addresses, view your past handmade orders, and check out in seconds.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <button
              onClick={() => onOpenAuthModal('login')}
              className="px-7 py-3.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md"
            >
              Sign In
            </button>
            <button
              onClick={() => onOpenAuthModal('signup')}
              className="px-7 py-3.5 rounded-full bg-[#F5DDE0] text-[#463832] text-xs font-semibold uppercase tracking-widest"
            >
              Create Account
            </button>
          </div>
        </div>
      </div>
    );
  }

  const custPhoneDigits = (currentCustomer.phone || '').replace(/\D/g, '').slice(-10);
  const myOrders = orders.filter((o) => {
    if (o.customerUid && currentCustomer.uid && o.customerUid === currentCustomer.uid) return true;
    if (o.customerId && o.customerId === currentCustomer.id) return true;
    if (o.email && currentCustomer.email && o.email.toLowerCase() === currentCustomer.email.toLowerCase()) return true;
    const orderDigits = (o.mobile || '').replace(/\D/g, '').slice(-10);
    if (custPhoneDigits.length >= 10 && orderDigits === custPhoneDigits) return true;
    return false;
  });

  const myEnquiries = customEnquiries.filter((e) => {
    if (e.customerUid && currentCustomer.uid && e.customerUid === currentCustomer.uid) return true;
    if (e.customerId && e.customerId === currentCustomer.id) return true;
    if (e.email && currentCustomer.email && e.email.toLowerCase() === currentCustomer.email.toLowerCase()) return true;
    const enqDigits = (e.whatsapp || '').replace(/\D/g, '').slice(-10);
    if (custPhoneDigits.length >= 10 && enqDigits === custPhoneDigits) return true;
    return false;
  });

  const addresses = currentCustomer.addresses || [];

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    try {
      let nextHash = currentCustomer.passwordHash;
      if (newPass) {
        if (newPass.length < 6) {
          onTriggerToast('New password must be at least 6 characters');
          return;
        }
        if (newPass !== confirmPass) {
          onTriggerToast('Passwords do not match');
          return;
        }
        if (isFirebaseAuthConfigured()) {
          await firebaseChangePassword(newPass);
        } else {
          nextHash = await hashCustomerPassword(newPass);
        }
      }

      await onUpdateCustomer({
        ...currentCustomer,
        name: profileForm.name.trim(),
        email: profileForm.email.trim().toLowerCase(),
        phone: profileForm.phone.trim(),
        ...(nextHash ? { passwordHash: nextHash } : {})
      });
      setNewPass('');
      setConfirmPass('');
      onTriggerToast('Profile updated ♡');
    } catch (err) {
      onTriggerToast(err?.message || 'Could not update profile');
    }
  };

  const handleSaveAddress = async (e) => {
    e.preventDefault();
    const id = editingAddrId || `addr-${Date.now()}`;
    const nextAddr = { ...addrForm, id };
    let updatedList;
    if (editingAddrId) {
      updatedList = addresses.map((a) => (a.id === editingAddrId ? nextAddr : a));
    } else {
      updatedList = [...addresses, nextAddr];
    }
    if (nextAddr.isDefault || updatedList.length === 1) {
      updatedList = updatedList.map((a) => ({ ...a, isDefault: a.id === id }));
    }

    await onUpdateCustomer({ ...currentCustomer, addresses: updatedList });
    setShowAddrForm(false);
    setEditingAddrId(null);
    setAddrForm({
      label: 'Home',
      fullName: currentCustomer.name || '',
      phone: currentCustomer.phone || '',
      address: '',
      city: '',
      state: '',
      pinCode: '',
      isDefault: false
    });
    onTriggerToast('Delivery address saved ♡');
  };

  const handleDeleteAddress = async (id) => {
    const filtered = addresses.filter((a) => a.id !== id);
    if (filtered.length > 0 && !filtered.some((a) => a.isDefault)) {
      filtered[0] = { ...filtered[0], isDefault: true };
    }
    await onUpdateCustomer({ ...currentCustomer, addresses: filtered });
    onTriggerToast('Address removed');
  };

  const handleSetDefaultAddress = async (id) => {
    const updated = addresses.map((a) => ({ ...a, isDefault: a.id === id }));
    await onUpdateCustomer({ ...currentCustomer, addresses: updated });
    onTriggerToast('Default address updated ♡');
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-8">
      <div className="bg-white rounded-[32px] border border-[#E9DCCB] p-6 sm:p-8 flex flex-wrap items-center justify-between gap-4 shadow-xs">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-full bg-[#F5DDE0] text-[#463832] flex items-center justify-center font-serif-editorial text-2xl font-bold">
            {currentCustomer.name?.charAt(0)?.toUpperCase() || 'T'}
          </div>
          <div>
            <span className="text-[11px] uppercase tracking-[0.2em] text-[#C88F9B] font-semibold">My Account</span>
            <h1 className="font-serif-editorial text-2xl sm:text-3xl font-semibold">{currentCustomer.name}</h1>
            <p className="text-xs text-[#463832]/75">
              {currentCustomer.email} {currentCustomer.phone ? `• ${currentCustomer.phone}` : ''}
            </p>
          </div>
        </div>
        <button
          onClick={onLogout}
          className="px-4 py-2.5 rounded-full border border-[#E9DCCB] hover:bg-[#F5DDE0]/40 text-xs font-semibold flex items-center gap-1.5"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {[
          { id: 'orders', label: `My Orders (${myOrders.length})`, icon: Package },
          { id: 'quotes', label: `Custom Quotes (${myEnquiries.length})`, icon: Sparkles },
          { id: 'addresses', label: `Saved Addresses (${addresses.length})`, icon: MapPin },
          { id: 'profile', label: 'Profile & Password', icon: User }
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-5 py-2.5 rounded-full text-xs font-semibold flex items-center gap-2 transition ${
                active
                  ? 'bg-[#463832] text-[#FFF9F2] shadow-xs'
                  : 'bg-white border border-[#E9DCCB] text-[#463832] hover:bg-[#F5DDE0]/40'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeTab === 'orders' && (
        <div className="space-y-4">
          {myOrders.length === 0 ? (
            <div className="bg-white rounded-3xl border border-[#E9DCCB] p-10 text-center space-y-4">
              <ShoppingBag className="w-10 h-10 text-[#C88F9B] mx-auto" />
              <h3 className="font-serif-editorial text-2xl font-semibold">No orders placed yet</h3>
              <p className="text-xs text-[#463832]/75">
                Any orders you place while signed in will appear right here.
              </p>
              <button
                onClick={() => onNavigate('shop', { category: 'All' })}
                className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest"
              >
                Explore Handmade Pieces
              </button>
            </div>
          ) : (
            myOrders.map((ord) => (
              <div key={ord.id} className="bg-white rounded-3xl border border-[#E9DCCB] p-5 sm:p-6 space-y-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E9DCCB]">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm">{ord.id}</span>
                      <span className="px-2.5 py-0.5 rounded-full bg-[#F5DDE0] text-[#463832] text-[11px] font-semibold">
                        {ord.status}
                      </span>
                    </div>
                    <p className="text-xs text-[#463832]/65 mt-0.5">Placed on {ord.date}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-bold text-base">{formatINR(ord.total)}</p>
                    <p className="text-[11px] text-[#463832]/70">Tracking: {ord.trackingId || 'Preparing'}</p>
                  </div>
                </div>
                <div className="space-y-1.5 text-xs">
                  {(ord.items || []).map((item, i) => (
                    <div key={i} className="flex justify-between">
                      <span>{item.name} ({item.color}) ×{item.qty}</span>
                      <span className="font-semibold">{formatINR(item.price * item.qty)}</span>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs">
                  <span className="text-[#463832]/70">
                    Deliver to: {ord.address}, {ord.city}, {ord.state} - {ord.pinCode}
                  </span>
                  <button
                    onClick={() => onTrackOrder(ord.id)}
                    className="px-4 py-2 rounded-full border border-[#463832] font-semibold hover:bg-[#463832] hover:text-[#FFF9F2] transition"
                  >
                    Live Stitch Progress
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {activeTab === 'quotes' && (
        <div className="space-y-4">
          {myEnquiries.length === 0 ? (
            <div className="bg-white rounded-3xl border border-[#E9DCCB] p-10 text-center space-y-4">
              <Sparkles className="w-10 h-10 text-[#C88F9B] mx-auto" />
              <h3 className="font-serif-editorial text-2xl font-semibold">No custom quotes yet</h3>
              <p className="text-xs text-[#463832]/75">
                Any custom crochet ideas you send via WhatsApp will appear here with live studio status updates.
              </p>
              <button
                onClick={() => onNavigate('custom')}
                className="px-6 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest"
              >
                Request Custom Piece
              </button>
            </div>
          ) : (
            myEnquiries.map((enq) => (
              <div key={enq.id} className="bg-white rounded-3xl border border-[#E9DCCB] p-5 sm:p-6 space-y-3 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E9DCCB]">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm">{enq.id}</span>
                      <span className="px-2.5 py-0.5 rounded-full bg-[#F5DDE0] text-[#463832] text-[11px] font-semibold">
                        {enq.status || 'New Enquiry'}
                      </span>
                    </div>
                    <h3 className="font-serif-editorial text-xl font-semibold mt-1">{enq.productType}</h3>
                    <p className="text-xs text-[#463832]/65">Submitted on {enq.date}</p>
                  </div>
                  <div className="text-right text-xs">
                    <p className="font-semibold">{enq.budget}</p>
                    <p className="text-[#463832]/70">Qty: {enq.quantity || '1'}</p>
                  </div>
                </div>
                <p className="text-xs sm:text-sm text-[#463832]/85 bg-[#FFF9F2] p-3.5 rounded-2xl border border-[#E9DCCB]">
                  {enq.description}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                  <span className="text-[#463832]/70">
                    Colours: {enq.colors || 'Open to suggestions'}{enq.deliveryDate ? ` • Needed by ${enq.deliveryDate}` : ''}
                  </span>
                  <button
                    onClick={() => onTrackOrder(enq.id)}
                    className="px-4 py-2 rounded-full border border-[#463832] font-semibold hover:bg-[#463832] hover:text-[#FFF9F2] transition"
                  >
                    Track Quote Status
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {activeTab === 'addresses' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-serif-editorial text-2xl font-semibold">Saved Delivery Addresses</h2>
            <button
              onClick={() => {
                setEditingAddrId(null);
                setAddrForm({
                  label: 'Home',
                  fullName: currentCustomer.name || '',
                  phone: currentCustomer.phone || '',
                  address: '',
                  city: '',
                  state: '',
                  pinCode: '',
                  isDefault: addresses.length === 0
                });
                setShowAddrForm(true);
              }}
              className="px-4 py-2.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>Add Address</span>
            </button>
          </div>

          {showAddrForm && (
            <form onSubmit={handleSaveAddress} className="bg-white rounded-3xl border border-[#E9DCCB] p-6 space-y-3 text-xs sm:text-sm">
              <h3 className="font-serif-editorial text-xl font-semibold">
                {editingAddrId ? 'Edit Address' : 'New Delivery Address'}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  required
                  value={addrForm.label}
                  onChange={(e) => setAddrForm({ ...addrForm, label: e.target.value })}
                  placeholder="Label (e.g. Home, Work, Sister's Place) *"
                  className="px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                />
                <input
                  required
                  value={addrForm.fullName}
                  onChange={(e) => setAddrForm({ ...addrForm, fullName: e.target.value })}
                  placeholder="Recipient Full Name *"
                  className="px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                />
                <input
                  required
                  value={addrForm.phone}
                  onChange={(e) => setAddrForm({ ...addrForm, phone: e.target.value })}
                  placeholder="Recipient Phone *"
                  className="px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                />
                <input
                  required
                  value={addrForm.pinCode}
                  onChange={(e) => setAddrForm({ ...addrForm, pinCode: e.target.value })}
                  placeholder="PIN Code *"
                  className="px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                />
                <input
                  required
                  value={addrForm.address}
                  onChange={(e) => setAddrForm({ ...addrForm, address: e.target.value })}
                  placeholder="House / Flat / Street Address *"
                  className="sm:col-span-2 px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                />
                <input
                  required
                  value={addrForm.city}
                  onChange={(e) => setAddrForm({ ...addrForm, city: e.target.value })}
                  placeholder="City *"
                  className="px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                />
                <input
                  required
                  value={addrForm.state}
                  onChange={(e) => setAddrForm({ ...addrForm, state: e.target.value })}
                  placeholder="State *"
                  className="px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
                />
              </div>
              <label className="flex items-center gap-2 text-xs pt-1">
                <input
                  type="checkbox"
                  checked={addrForm.isDefault}
                  onChange={(e) => setAddrForm({ ...addrForm, isDefault: e.target.checked })}
                />
                <span>Set as default delivery address</span>
              </label>
              <div className="flex gap-2 pt-2">
                <button type="submit" className="px-6 py-2.5 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold">
                  Save Address
                </button>
                <button
                  type="button"
                  onClick={() => { setShowAddrForm(false); setEditingAddrId(null); }}
                  className="px-5 py-2.5 rounded-full border border-[#E9DCCB] text-xs font-semibold"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {addresses.length === 0 && !showAddrForm ? (
            <div className="bg-white rounded-3xl border border-[#E9DCCB] p-8 text-center text-xs text-[#463832]/75">
              No saved addresses yet. Add one for 1-click checkout!
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {addresses.map((addr) => (
                <div key={addr.id} className="bg-white rounded-3xl border border-[#E9DCCB] p-5 space-y-2 relative shadow-xs">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-[#F5DDE0] text-[#463832] text-[11px] font-bold">
                        {addr.label}
                      </span>
                      {addr.isDefault && (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#A8B5A0]/35 text-[#463832] text-[10px] font-bold">
                          Default
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => {
                          setEditingAddrId(addr.id);
                          setAddrForm(addr);
                          setShowAddrForm(true);
                        }}
                        className="p-1.5 rounded-full hover:bg-[#FFF9F2]"
                        title="Edit"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleDeleteAddress(addr.id)}
                        className="p-1.5 rounded-full hover:bg-red-50 text-red-600"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="font-semibold text-sm">{addr.fullName} • {addr.phone}</p>
                  <p className="text-xs text-[#463832]/80">
                    {addr.address}, {addr.city}, {addr.state} - {addr.pinCode}
                  </p>
                  {!addr.isDefault && (
                    <button
                      onClick={() => handleSetDefaultAddress(addr.id)}
                      className="text-[11px] font-semibold text-[#C88F9B] hover:underline pt-1"
                    >
                      Set as Default
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'profile' && (
        <form onSubmit={handleSaveProfile} className="bg-white rounded-3xl border border-[#E9DCCB] p-6 sm:p-8 max-w-2xl space-y-4 text-xs sm:text-sm">
          <h2 className="font-serif-editorial text-2xl font-semibold">Profile &amp; Security</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="text-xs font-semibold block mb-1">Full Name</label>
              <input
                required
                value={profileForm.name}
                onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
                className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1">Email Address</label>
              <input
                required
                disabled={isFirebaseAuthConfigured()}
                type="email"
                value={profileForm.email}
                onChange={(e) => setProfileForm({ ...profileForm, email: e.target.value })}
                className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB] disabled:opacity-60"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1">Mobile / WhatsApp</label>
              <input
                required
                value={profileForm.phone}
                onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1">New Password (optional)</label>
              <input
                type="password"
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                placeholder="Leave blank to keep current"
                className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1">Confirm New Password</label>
              <input
                type="password"
                value={confirmPass}
                onChange={(e) => setConfirmPass(e.target.value)}
                placeholder="Confirm new password"
                className="w-full px-4 py-3 rounded-2xl bg-[#FFF9F2] border border-[#E9DCCB]"
              />
            </div>
          </div>
          <button
            type="submit"
            className="px-7 py-3 rounded-full bg-[#463832] text-[#FFF9F2] text-xs font-semibold uppercase tracking-widest shadow-md"
          >
            Save Profile Changes
          </button>
        </form>
      )}
    </div>
  );
}
