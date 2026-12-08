import { DATABASE_URL } from '$app/env/private';
import { createDb } from './factory';

if (!DATABASE_URL) throw new Error('DATABASE_URL is not set');

const { db, client } = createDb(DATABASE_URL);

export { db, client };
