'use strict';

window.RymAuth = (() => {
  const USERS_KEY = 'rymspace.users.v1';
  const SESSION_KEY = 'rymspace.session.v1';

  let currentUser = null;
  const listeners = [];

  function _loadUsers() {
    try {
      const raw = localStorage.getItem(USERS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function _saveUsers(users) {
    localStorage.setItem(USERS_KEY, JSON.stringify(users));
  }

  function _findByEmail(users, email) {
    const norm = String(email || '').trim().toLowerCase();
    return Object.values(users).find(u => u.email === norm) || null;
  }

  function _weakHash(str) {
    let h = 0;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
    }
    return 'h' + (h >>> 0).toString(36) + s.length;
  }

  function _uid() {
    return 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function _publicUser(rec) {
    if (!rec) return null;
    return {
      uid: rec.uid,
      email: rec.email,
      displayName: rec.displayName || rec.email.split('@')[0],
      primaryInstrument: rec.primaryInstrument || 'piano',
      musicStyle: rec.musicStyle || '',
      createdAt: rec.createdAt,
    };
  }

  function _notify() {
    for (const cb of listeners) {
      try { cb(currentUser); } catch (err) { console.error('rhythm space: auth listener error', err); }
    }
  }

  function _restoreSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return;
      const { uid } = JSON.parse(raw);
      const rec = _loadUsers()[uid];
      currentUser = rec ? _publicUser(rec) : null;
      if (!rec) localStorage.removeItem(SESSION_KEY);
    } catch (_) {
      currentUser = null;
    }
  }

  function onAuthStateChanged(cb) {
    listeners.push(cb);
    try { cb(currentUser); } catch (err) { console.error('rhythm space: auth listener error', err); }
    return () => {
      const i = listeners.indexOf(cb);
      if (i !== -1) listeners.splice(i, 1);
    };
  }

  function getCurrentUser() {
    return currentUser;
  }

  async function signUp(email, password, displayName, primaryInstrument) {
    const norm = String(email || '').trim().toLowerCase();
    if (!norm || !norm.includes('@')) throw new Error('Enter a valid email address.');
    if (!password || password.length < 6) throw new Error('Password must be at least 6 characters.');

    const users = _loadUsers();
    if (_findByEmail(users, norm)) throw new Error('An account with that email already exists.');

    const uid = _uid();
    const rec = {
      uid,
      email: norm,
      passHash: _weakHash(password),
      displayName: (displayName || '').trim() || norm.split('@')[0],
      primaryInstrument: primaryInstrument || 'piano',
      createdAt: Date.now(),
    };
    users[uid] = rec;
    _saveUsers(users);

    localStorage.setItem(SESSION_KEY, JSON.stringify({ uid }));
    currentUser = _publicUser(rec);
    _notify();
    return currentUser;
  }

  function updatePrimaryInstrument(primaryInstrument) {
    if (!currentUser || !primaryInstrument) return;
    const users = _loadUsers();
    if (!users[currentUser.uid]) return;
    users[currentUser.uid].primaryInstrument = primaryInstrument;
    _saveUsers(users);
    currentUser = _publicUser(users[currentUser.uid]);
    _notify();
  }

  function updateProfile(updates) {
    if (!currentUser) throw new Error('You must be signed in.');
    const users = _loadUsers();
    const rec = users[currentUser.uid];
    if (!rec) throw new Error('Account record not found.');

    if (updates.displayName !== undefined) {
      rec.displayName = String(updates.displayName || '').trim() || rec.email.split('@')[0];
    }
    if (updates.primaryInstrument !== undefined) {
      rec.primaryInstrument = updates.primaryInstrument;
    }
    if (updates.musicStyle !== undefined) {
      rec.musicStyle = String(updates.musicStyle || '').trim();
    }
    _saveUsers(users);
    currentUser = _publicUser(rec);
    _notify();
    return currentUser;
  }

  async function changePassword(currentPassword, newPassword) {
    if (!currentUser) throw new Error('You must be signed in.');
    if (!newPassword || newPassword.length < 6) {
      throw new Error('New password must be at least 6 characters.');
    }
    const users = _loadUsers();
    const rec = users[currentUser.uid];
    if (!rec) throw new Error('Account record not found.');
    if (rec.passHash !== _weakHash(currentPassword)) {
      throw new Error('Current password does not match.');
    }
    rec.passHash = _weakHash(newPassword);
    _saveUsers(users);
    return true;
  }

  async function signIn(email, password) {
    const rec = _findByEmail(_loadUsers(), email);
    if (!rec || rec.passHash !== _weakHash(password)) {
      throw new Error('Incorrect email or password.');
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify({ uid: rec.uid }));
    currentUser = _publicUser(rec);
    _notify();
    return currentUser;
  }

  function signOut() {
    localStorage.removeItem(SESSION_KEY);
    currentUser = null;
    _notify();
  }

  _restoreSession();

  return {
    onAuthStateChanged,
    getCurrentUser,
    signUp,
    signIn,
    signOut,
    updatePrimaryInstrument,
    updateProfile,
    changePassword,
    get currentUser() { return currentUser; },
  };
})();
