const MODEL_ID = /^m_[a-f0-9]{12}$/;

export const phoneHash = (uid) => `#phone/${uid}`;

export function modelIndexFromHash(hash, uidIndex) {
  if (hash.startsWith('#phone/')) {
    const uid = hash.slice('#phone/'.length);
    return MODEL_ID.test(uid) ? uidIndex.get(uid) : undefined;
  }
  // Read previously shared links such as #m49 and upgrade them on the next open.
  return /^#m\d+$/.test(hash) ? Number(hash.slice(2)) : undefined;
}

export function migrateStoredVotes(votes, models, uidIndex) {
  if (!Array.isArray(votes)) return [];
  return votes
    .map((vote) => {
      const a = Number.isInteger(vote?.a) ? models[vote.a]?.[19] : vote?.a;
      const b = Number.isInteger(vote?.b) ? models[vote.b]?.[19] : vote?.b;
      return { ...vote, a, b };
    })
    .filter(
      (vote) =>
        MODEL_ID.test(vote.a) &&
        MODEL_ID.test(vote.b) &&
        vote.a !== vote.b &&
        uidIndex.has(vote.a) &&
        uidIndex.has(vote.b)
    );
}
