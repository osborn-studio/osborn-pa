// Second-user design §3.1 / invariant I2: the database never guesses a user.
// Every server writer states the row owner explicitly; a missing identity is a
// caller bug and fails closed instead of silently landing on a column default
// (P0-a3 instruments those defaults, P0-h removes them). Resolution of WHO the
// user is stays with lib/auth/resolve-user.js (P0-b); this only refuses "nobody".

/**
 * @param {unknown} userId resolved user id (uuid string)
 * @param {string} writer name of the writer, for the error message
 * @returns {string} the same user id
 * @throws {Error & { code: "USER_REQUIRED", statusCode: 401 }}
 */
export function requireUserId(userId, writer) {
  if (typeof userId === "string" && userId.trim()) return userId;
  const err = new Error(`${writer}: user_id is required`);
  err.code = "USER_REQUIRED";
  err.statusCode = 401;
  throw err;
}
