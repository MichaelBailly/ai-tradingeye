import type { DrawingPersistence } from './editing.ts';

/**
 * Isolated placeholder Drawing persistence for desktop Stage 3a (#123) before
 * desktop Drawing IPC commands are implemented in #124. Prevents accidental
 * HTTP calls to `/api/drawings` while keeping Drawing loading independently coordinated.
 */
export function createUnportedDrawingPersistence(): DrawingPersistence {
	return {
		load() {
			return Promise.resolve([]);
		},
		create() {
			return Promise.reject(new Error('Desktop drawing persistence is not enabled yet.'));
		},
		update() {
			return Promise.reject(new Error('Desktop drawing persistence is not enabled yet.'));
		},
		delete() {
			return Promise.reject(new Error('Desktop drawing persistence is not enabled yet.'));
		}
	};
}
