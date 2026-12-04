import { uuid } from '../packages/shared/src/schemas.js';
import { signingKey } from '../apps/api/src/triggers/index.js';
const id = uuid.parse(process.argv[2]);
// Explicit administrator-only provisioning command, not normal logging or an API.
process.stdout.write(`${signingKey(id)}\n`);
