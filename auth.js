/**
 * auth.js — Spotify PKCE OAuth flow
 *
 * Exports:
 *   initiateLogin()       → redirects to Spotify auth
 *   handleCallback()      → exchanges code for tokens, returns true if handled
 *   getAccessToken()      → returns valid token (refreshes if needed)
 *   isAuthenticated()     → quick sync check (token exists)
 *   logout()              → clears localStorage
 */

const CLIENT_ID = import.meta.env.VITE_SPOTIFY_CLIENT_ID;
const REDIRECT_URI = 'http://127.0.0.1:5173';
const SCOPES = 'user-read-currently-playing user-read-playback-state';

const TOKEN_KEY = 'sp_access_token';
const REFRESH_KEY = 'sp_refresh_token';
const EXPIRY_KEY = 'sp_token_expiry'; // unix ms
const VERIFIER_KEY = 'sp_code_verifier';

// ─── PKCE helpers ────────────────────────────────────────────────────────────

function generateRandomString(length) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return Array.from(array, (b) => chars[b % chars.length]).join('');
}

async function sha256(plain) {
  const encoder = new TextEncoder();
  const data = encoder.encode(plain);
  return crypto.subtle.digest('SHA-256', data);
}

function base64URLEncode(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

async function generateChallenge(verifier) {
  const hash = await sha256(verifier);
  return base64URLEncode(hash);
}

// ─── Token storage helpers ────────────────────────────────────────────────────

function saveTokens(accessToken, refreshToken, expiresIn) {
  localStorage.setItem(TOKEN_KEY, accessToken);
  localStorage.setItem(REFRESH_KEY, refreshToken);
  // subtract 60s buffer so we refresh before actual expiry
  localStorage.setItem(EXPIRY_KEY, String(Date.now() + (expiresIn - 60) * 1000));
}

function clearTokens() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(EXPIRY_KEY);
  localStorage.removeItem(VERIFIER_KEY);
}

function isTokenExpired() {
  const expiry = localStorage.getItem(EXPIRY_KEY);
  if (!expiry) return true;
  return Date.now() >= parseInt(expiry, 10);
}

// ─── Public API ───────────────────────────────────────────────────────────────

export async function initiateLogin() {
  const verifier = generateRandomString(64);
  const challenge = await generateChallenge(verifier);

  localStorage.setItem(VERIFIER_KEY, verifier);

  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: SCOPES,
  });

  window.location.href = `https://accounts.spotify.com/authorize?${params}`;
}

/**
 * Call on page load. If the URL has ?code=, exchange it for tokens.
 * Returns true if a callback was handled (page should now show authenticated UI).
 */
export async function handleCallback() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const error = params.get('error');

  if (error) {
    console.error('Spotify auth error:', error);
    clearTokens();
    // Clean URL
    window.history.replaceState({}, '', '/');
    return false;
  }

  if (!code) return false;

  const verifier = localStorage.getItem(VERIFIER_KEY);
  if (!verifier) {
    console.error('No PKCE verifier found in localStorage');
    window.history.replaceState({}, '', '/');
    return false;
  }

  try {
    const response = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      }),
    });

    if (!response.ok) {
      const err = await response.json();
      throw new Error(err.error_description || 'Token exchange failed');
    }

    const data = await response.json();
    saveTokens(data.access_token, data.refresh_token, data.expires_in);
    localStorage.removeItem(VERIFIER_KEY);

    // Remove code from URL without reloading
    window.history.replaceState({}, '', '/');
    return true;
  } catch (err) {
    console.error('Token exchange error:', err);
    clearTokens();
    window.history.replaceState({}, '', '/');
    return false;
  }
}

/**
 * Returns a valid access token. Refreshes automatically if expired.
 * Returns null if not authenticated.
 */
export async function getAccessToken() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return null;

  if (!isTokenExpired()) return token;

  // Attempt refresh
  const refreshToken = localStorage.getItem(REFRESH_KEY);
  if (!refreshToken) {
    clearTokens();
    return null;
  }

  try {
    const response = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });

    if (!response.ok) {
      clearTokens();
      return null;
    }

    const data = await response.json();
    // Spotify may or may not return a new refresh token
    saveTokens(
      data.access_token,
      data.refresh_token || refreshToken,
      data.expires_in
    );
    return data.access_token;
  } catch (err) {
    console.error('Token refresh error:', err);
    return null;
  }
}

export function isAuthenticated() {
  return !!localStorage.getItem(TOKEN_KEY);
}

export function logout() {
  clearTokens();
}
