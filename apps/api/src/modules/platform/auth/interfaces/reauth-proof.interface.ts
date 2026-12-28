/** Exactly one of the two: the password, or a new ID token from the account's provider. */
export interface ReauthProof {
  password?: string;
  idToken?: string;
}
