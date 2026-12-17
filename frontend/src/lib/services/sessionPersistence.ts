/**
 * Session Persistence Service
 *
 * Provides IndexedDB-based persistence for scan workflow sessions.
 * Enables crash recovery by storing workflow state that survives page reloads.
 *
 * Key design decisions:
 * - Uses IndexedDB (via idb library) for storage > 5MB limit of localStorage
 * - One session per verified Homebox identity and collection
 * - TTL-based cleanup: expired sessions are removed when accessed after 7 days
 * - Storage operations are called by the workflow's autosave and explicit checkpoints
 */

import { browser } from '$app/environment';
import { t } from '$lib/i18n/index.svelte';
import { openDB, type IDBPDatabase } from 'idb';
import type { StoredSession } from './serialize';
import { createLogger } from '$lib/utils/logger';
import { authStore } from '$lib/stores/auth.svelte';
import { collectionStore } from '$lib/stores/collection.svelte';

const log = createLogger({ prefix: 'SessionPersistence' });

// =============================================================================
// CONSTANTS
// =============================================================================

const DB_NAME = 'hbc-scan-recovery';
const DB_VERSION = 2;
const STORE_NAME = 'sessions';

export interface SessionScope {
	contextId: string;
	groupId: string;
}

export function captureSessionScope(): SessionScope | null {
	// Reconnection must reconcile old in-memory work before a new scope can persist it.
	if (
		authStore.phase === 'initializing' ||
		authStore.phase === 'connecting' ||
		authStore.phase === 'connection_error' ||
		!collectionStore.ready
	) {
		return null;
	}
	const context = authStore.contextId;
	const group = collectionStore.selectedId;
	return context && group ? { contextId: context, groupId: group } : null;
}

function sessionKey(scope: SessionScope): string {
	return `${scope.contextId}:${scope.groupId}`;
}

/** Session TTL in milliseconds (7 days) */
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Check if a session has exceeded its TTL.
 * @param session - The session to check
 * @returns true if expired, false otherwise
 */
function hasUnconfirmedWrites(session: StoredSession): boolean {
	// Uncertain writes and retained photo recovery are not disposable TTL cache.
	const submission = session.submission;
	return (
		!!submission &&
		(Object.values(submission.itemStatuses ?? {}).some(
			(status) => status === 'creating' || status === 'partial_success'
		) ||
			// A surviving known-ID checkpoint is recovery evidence, even if its stored
			// status claims success. Receipt consistency is checked during restore.
			// Only the live fully verified workflow or explicit discard may clear it.
			Object.keys(submission.createdItemIds ?? {}).length > 0 ||
			Object.values(submission.photoAttempts ?? {}).some((attempts) =>
				attempts.some((attempt) => attempt.state !== 'verified')
			))
	);
}

function hasDraftContent(session: StoredSession): boolean {
	return (
		session.status !== 'complete' &&
		session.status !== 'idle' &&
		!!(
			session.images?.length ||
			session.detectedItems?.length ||
			session.confirmedItems?.length ||
			session.activeReviewDraft ||
			session.removedItems?.length
		)
	);
}

function isSessionExpired(session: StoredSession): boolean {
	if (hasUnconfirmedWrites(session)) return false;
	const age = Date.now() - session.createdAt;
	return age > SESSION_TTL_MS;
}

// =============================================================================
// DATABASE INITIALIZATION
// =============================================================================

let dbPromise: Promise<IDBPDatabase> | null = null;

/**
 * Get or create the IndexedDB database connection.
 * Uses lazy initialization pattern.
 */
function getDb(): Promise<IDBPDatabase> {
	if (!browser) {
		return Promise.reject(new Error('IndexedDB not available in SSR'));
	}

	if (!dbPromise) {
		dbPromise = openDB(DB_NAME, DB_VERSION, {
			upgrade(db, oldVersion) {
				log.info(`Upgrading database from version ${oldVersion} to ${DB_VERSION}`);
				// Keep context-free records quarantined under their old key.
				if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
			},
			blocked() {
				log.warn('Database upgrade blocked by another tab');
			},
			blocking() {
				log.warn('This tab is blocking a database upgrade');
			},
		});
	}

	return dbPromise;
}

// =============================================================================
// SESSION SUMMARY (for recovery UI)
// =============================================================================

export interface SessionSummary {
	id: string;
	hasUnconfirmedWrites?: boolean;
	/** Age of session in human-readable format (e.g., "2 hours ago") */
	ageText: string;
	/** Number of captured images */
	imageCount: number;
	itemCount: number;
	/** Location name if set */
	locationName: string | null;
	/** Current workflow status */
	status: string;
	/** Number of confirmed items (if in review/confirm stage) */
	confirmedCount: number;
}

/**
 * Format a timestamp as a human-readable relative time.
 */
function formatAge(timestamp: number): string {
	const now = Date.now();
	const diffMs = now - timestamp;
	const diffMins = Math.floor(diffMs / (1000 * 60));
	const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
	const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

	if (diffMins < 1) return t('just now');
	if (diffMins < 60)
		return t(diffMins === 1 ? '{count} minute ago' : '{count} minutes ago', { count: diffMins });
	if (diffHours < 24)
		return t(diffHours === 1 ? '{count} hour ago' : '{count} hours ago', { count: diffHours });
	return t(diffDays === 1 ? '{count} day ago' : '{count} days ago', { count: diffDays });
}

// =============================================================================
// PUBLIC API
// =============================================================================

/**
 * Check if there's a recoverable session available.
 * Fast check for recovery UI - doesn't load the full session.
 */
export async function hasRecoverableSession(scope = captureSessionScope()): Promise<boolean> {
	if (!browser) return false;
	if (!scope) return false;

	try {
		const db = await getDb();
		const key = sessionKey(scope);
		const session = await db.get(STORE_NAME, key);

		if (!session) return false;

		// Check TTL expiration
		if (isSessionExpired(session)) {
			log.info('Session expired (TTL), clearing');
			await clear(scope, session.id);
			return false;
		}

		return hasUnconfirmedWrites(session) || hasDraftContent(session);
	} catch (error) {
		log.warn('Error checking for recoverable session:', error);
		return false;
	}
}

/**
 * Get a summary of the stored session for the recovery UI.
 */
export async function getSessionSummary(
	scope = captureSessionScope()
): Promise<SessionSummary | null> {
	if (!browser) return null;
	if (!scope) return null;

	try {
		const db = await getDb();
		const key = sessionKey(scope);
		const session: StoredSession | undefined = await db.get(STORE_NAME, key);

		if (!session) return null;

		return {
			id: session.id,
			ageText: formatAge(session.updatedAt),
			imageCount:
				session.images?.reduce(
					(count, image) => count + 1 + (image.additionalDataUrls?.length ?? 0),
					0
				) ?? 0,
			itemCount: session.detectedItems?.length || session.images?.length || 0,
			locationName: session.locationName,
			status: session.status,
			confirmedCount: session.confirmedItems?.length ?? 0,
			hasUnconfirmedWrites: hasUnconfirmedWrites(session),
		};
	} catch (error) {
		log.warn('Error getting session summary:', error);
		return null;
	}
}

/**
 * Load the stored session.
 * Returns null if no session exists, session is expired, or data is corrupted.
 */
export async function load(scope = captureSessionScope()): Promise<StoredSession | null> {
	if (!browser) return null;
	if (!scope) return null;

	try {
		const db = await getDb();
		const key = sessionKey(scope);
		const session: StoredSession | undefined = await db.get(STORE_NAME, key);

		if (!session) {
			log.debug('No stored session found');
			return null;
		}

		// Check TTL expiration
		if (isSessionExpired(session)) {
			const ageDays = Math.floor((Date.now() - session.createdAt) / (1000 * 60 * 60 * 24));
			log.info(`Session expired (${ageDays} days old), clearing`);
			await clear(scope, session.id);
			return null;
		}

		// Basic validation
		if (!session.id || typeof session.status !== 'string') {
			log.warn('Session data appears corrupted; retaining for explicit discard');
			return null;
		}

		log.info(`Loaded session: status=${session.status}, images=${session.images?.length ?? 0}`);
		return session;
	} catch (error) {
		log.error('Error loading session; retained for explicit recovery/discard:', error);
		return null;
	}
}

/**
 * Save the current session state.
 * Overwrites the existing session for the supplied identity and collection.
 */
export async function save(
	session: StoredSession,
	scope = captureSessionScope()
): Promise<boolean> {
	if (!browser) {
		return false;
	}
	if (!scope) {
		log.warn('Refusing to persist a scan without a verified context and collection');
		return false;
	}

	try {
		const db = await getDb();
		const key = sessionKey(scope);

		// Update the updatedAt timestamp
		session.updatedAt = Date.now();

		const tx = db.transaction(STORE_NAME, 'readwrite');
		const previous: StoredSession | undefined = await tx.store.get(key);
		// Recheck inside the write transaction: an older tab may have missed the recovery banner.
		if (
			previous &&
			previous.id !== session.id &&
			(hasUnconfirmedWrites(previous) || (!isSessionExpired(previous) && hasDraftContent(previous)))
		) {
			await tx.done;
			log.warn('Existing draft must be resumed or explicitly discarded before a new scan');
			return false;
		}
		await tx.store.put(session, key);
		await tx.done;
		log.debug(`Saved session: status=${session.status}, images=${session.images?.length ?? 0}`);
		return true;
	} catch (error) {
		// Extract meaningful error info for logging (avoids minified stack traces)
		const errorMessage = error instanceof Error ? error.message : String(error);
		const errorName = error instanceof Error ? error.name : 'Unknown';
		log.error(`Error saving session: [${errorName}] ${errorMessage}`);
		// Don't throw - persistence failures shouldn't break the workflow
		return false;
	}
}

/**
 * Clear the stored session.
 * Called on successful submission, logout, "start fresh", etc.
 */
export async function clear(scope: SessionScope, expectedId: string): Promise<void> {
	if (!browser) return;
	if (!scope) return;

	try {
		const db = await getDb();
		const key = sessionKey(scope);
		const tx = db.transaction(STORE_NAME, 'readwrite');
		const stored: StoredSession | undefined = await tx.store.get(key);
		// A failed autosave in a second tab must not let its discard clear the first tab's work.
		if (stored && stored.id === expectedId) await tx.store.delete(key);
		await tx.done;
	} catch (error) {
		log.warn('Error clearing session:', error);
		// Don't throw - cleanup failures are non-critical
	}
}
