// Rebuilds the browser-test database from empty, then starts the API on it.
import { execSync } from 'node:child_process';
import { ROOT } from './env.mjs';

execSync('npm --workspace @saddlio/api run db:test-setup', { cwd: ROOT, stdio: 'inherit' });
execSync('npm --workspace @saddlio/api run start', { cwd: ROOT, stdio: 'inherit' });
