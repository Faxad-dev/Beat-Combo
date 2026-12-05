import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import type { RepeatMode } from '../shared/protocol.ts';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import {
  ensureUserProfileAndPrivateInfo,
  fetchSavedRooms,
  fetchSavedTracks,
  removeSavedRoom,
  removeSavedTrack,
  updateCloudUserPreferences,
  upsertSavedRoom,
  upsertSavedTrack,
  type CloudSavedRoom,
  type CloudSavedTrack,
  type CloudUserProfile,
} from '../lib/firestoreSyncBeat.ts';

interface FirebaseContextValue {
  authReady: boolean;
  user: User | null;
  profile: CloudUserProfile | null;
  savedRooms: CloudSavedRoom[];
  savedTracks: CloudSavedTrack[];
  loadingData: boolean;
  authBusy: boolean;
  authError: string | null;
  asyncError: Error | null;
  clearAuthError: () => void;
  signInWithGoogle: () => Promise<void>;
  signOutUser: () => Promise<void>;
  savePreferences: (updates: {
    displayName?: string;
    manualOffsetMs?: number;
    defaultVolume?: number;
    preferredPartyMode?: boolean;
  }) => Promise<void>;
  saveRoomBookmark: (input: {
    roomCode: string;
    label: string;
    lastRole: 'host' | 'guest';
    guestsCanControlPlayback: boolean;
    guestsCanAddSongs: boolean;
    partyMode: boolean;
    repeatMode: RepeatMode;
  }) => Promise<void>;
  deleteRoomBookmark: (docId: string) => Promise<void>;
  saveTrackBookmark: (input: {
    trackId: string;
    title: string;
    artist: string;
    album: string;
    durationSec: number;
    roomCode: string;
    hasLyrics: boolean;
  }) => Promise<void>;
  deleteTrackBookmark: (docId: string) => Promise<void>;
}

const FirebaseAuthContext = createContext<FirebaseContextValue | null>(null);

export const FirebaseAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<CloudUserProfile | null>(null);
  const [savedRooms, setSavedRooms] = useState<CloudSavedRoom[]>([]);
  const [savedTracks, setSavedTracks] = useState<CloudSavedTrack[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [asyncError, setAsyncError] = useState<Error | null>(null);

  // Propagate async Firestore permission errors to ErrorBoundary
  if (asyncError) {
    throw asyncError;
  }

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setProfile(null);
      setSavedRooms([]);
      setSavedTracks([]);
      return;
    }
    if (!user.emailVerified) {
      setAuthError('Please verify your Google account email before syncing cloud preferences.');
      return;
    }

    let cancelled = false;
    setLoadingData(true);

    (async () => {
      try {
        let localName = '';
        let localOffset = 0;
        let localVol = 0.9;
        try {
          localName = localStorage.getItem('syncbeat_display_name') || '';
          localOffset = Number(localStorage.getItem('syncbeat_manual_offset_ms') || '0') || 0;
          localVol = Number(localStorage.getItem('syncbeat_volume') || '0.9') || 0.9;
        } catch {
          // ignore localStorage access failures
        }

        const loadedProfile = await ensureUserProfileAndPrivateInfo(user, {
          displayName: localName || user.displayName || 'Listener',
          manualOffsetMs: localOffset,
          defaultVolume: localVol,
        });
        const [rooms, tracks] = await Promise.all([
          fetchSavedRooms(user.uid),
          fetchSavedTracks(user.uid),
        ]);
        if (cancelled) return;
        setProfile(loadedProfile);
        setSavedRooms(rooms);
        setSavedTracks(tracks);
      } catch (err) {
        if (!cancelled) {
          setAsyncError(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        if (!cancelled) {
          setLoadingData(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError(null);
      } else {
        setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
      }
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    setAuthError(null);
    try {
      await signOut(auth);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-out failed.');
    }
  }, []);

  const savePreferences = useCallback(
    async (updates: {
      displayName?: string;
      manualOffsetMs?: number;
      defaultVolume?: number;
      preferredPartyMode?: boolean;
    }) => {
      if (!user || !user.emailVerified) return;
      try {
        await ensureUserProfileAndPrivateInfo(user);
        await updateCloudUserPreferences(user.uid, updates);
        setProfile((prev) =>
          prev
            ? {
                ...prev,
                displayName: updates.displayName ?? prev.displayName,
                manualOffsetMs: updates.manualOffsetMs ?? prev.manualOffsetMs,
                defaultVolume: updates.defaultVolume ?? prev.defaultVolume,
                preferredPartyMode: updates.preferredPartyMode ?? prev.preferredPartyMode,
                updatedAtMs: Date.now(),
              }
            : prev
        );
      } catch (err) {
        setAsyncError(err instanceof Error ? err : new Error(String(err)));
      }
    },
    [user]
  );

  const saveRoomBookmark = useCallback(
    async (input: {
      roomCode: string;
      label: string;
      lastRole: 'host' | 'guest';
      guestsCanControlPlayback: boolean;
      guestsCanAddSongs: boolean;
      partyMode: boolean;
      repeatMode: RepeatMode;
    }) => {
      if (!user || !user.emailVerified) return;
      try {
        await ensureUserProfileAndPrivateInfo(user);
        const saved = await upsertSavedRoom(user.uid, input);
        setSavedRooms((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)].slice(0, 25));
      } catch (err) {
        setAsyncError(err instanceof Error ? err : new Error(String(err)));
      }
    },
    [user]
  );

  const deleteRoomBookmark = useCallback(
    async (docId: string) => {
      if (!user || !user.emailVerified) return;
      try {
        await removeSavedRoom(user.uid, docId);
        setSavedRooms((prev) => prev.filter((r) => r.id !== docId));
      } catch (err) {
        setAsyncError(err instanceof Error ? err : new Error(String(err)));
      }
    },
    [user]
  );

  const saveTrackBookmark = useCallback(
    async (input: {
      trackId: string;
      title: string;
      artist: string;
      album: string;
      durationSec: number;
      roomCode: string;
      hasLyrics: boolean;
    }) => {
      if (!user || !user.emailVerified) return;
      try {
        await ensureUserProfileAndPrivateInfo(user);
        const saved = await upsertSavedTrack(user.uid, input);
        setSavedTracks((prev) => [saved, ...prev.filter((t) => t.id !== saved.id)].slice(0, 25));
      } catch (err) {
        setAsyncError(err instanceof Error ? err : new Error(String(err)));
      }
    },
    [user]
  );

  const deleteTrackBookmark = useCallback(
    async (docId: string) => {
      if (!user || !user.emailVerified) return;
      try {
        await removeSavedTrack(user.uid, docId);
        setSavedTracks((prev) => prev.filter((t) => t.id !== docId));
      } catch (err) {
        setAsyncError(err instanceof Error ? err : new Error(String(err)));
      }
    },
    [user]
  );

  return (
    <FirebaseAuthContext.Provider
      value={{
        authReady,
        user,
        profile,
        savedRooms,
        savedTracks,
        loadingData,
        authBusy,
        authError,
        asyncError,
        clearAuthError: () => setAuthError(null),
        signInWithGoogle,
        signOutUser,
        savePreferences,
        saveRoomBookmark,
        deleteRoomBookmark,
        saveTrackBookmark,
        deleteTrackBookmark,
      }}
    >
      {children}
    </FirebaseAuthContext.Provider>
  );
};

export function useFirebaseAuth(): FirebaseContextValue {
  const ctx = useContext(FirebaseAuthContext);
  if (!ctx) {
    throw new Error('useFirebaseAuth must be used inside FirebaseAuthProvider');
  }
  return ctx;
}
