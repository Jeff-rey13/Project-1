import { hash, verify } from '@node-rs/argon2'

const ARGON2ID = 2
const OPTIONS = { algorithm: ARGON2ID, memoryCost: 19456, timeCost: 2, parallelism: 1 }

export const hashPassword = password => hash(password, OPTIONS)

// Compared against when the account does not exist, so a miss costs the same
// time as a wrong password and does not reveal which emails are registered.
let dummy
export async function verifyPassword(stored, password) {
  if (!stored) {
    dummy ??= await hashPassword('not-a-real-password-' + Math.random())
    await verify(dummy, password).catch(() => false)
    return false
  }
  return verify(stored, password).catch(() => false)
}
