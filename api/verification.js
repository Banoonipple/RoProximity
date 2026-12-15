// Official verification badge status.
//
// Friends API responses no longer include hasVerifiedBadge, so status is retrieved
// independently through the batch users endpoint (POST users.roblox.com/v1/users),
// whose records include `hasVerifiedBadge`. This is the blue verified badge only —
// it is unrelated to ID verification, Premium, experience badges or admin status.

export function createVerificationApi({ users }) {
  /**
   * @returns Map(id -> {verified: true|false|null, checkedAt, profile})
   *   verified === null means the response did not contain a usable hasVerifiedBadge.
   */
  async function checkVerification(ids, ctx = {}) {
    const profiles = await users.getUsersByIds(ids, ctx);
    const out = new Map();
    for (const [id, p] of profiles) {
      out.set(id, { verified: p.missing ? false : p.verified, checkedAt: p.checkedAt, profile: p });
    }
    return out;
  }

  return { checkVerification };
}
