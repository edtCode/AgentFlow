import argon2 from 'argon2';
import { z } from 'zod';
import { db } from '../packages/database/src/index.js';

async function main() {
  const email = z
    .string()
    .email()
    .max(254)
    .transform((v) => v.toLowerCase())
    .parse(process.env.PROVISION_EMAIL);
  const password = z
    .string()
    .min(12)
    .max(128)
    .parse(process.env.PROVISION_PASSWORD);
  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  await db.user.create({ data: { email, passwordHash } });
  console.log('Account created.');
}
void main()
  .catch(() => {
    console.error('Account provisioning failed.');
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
