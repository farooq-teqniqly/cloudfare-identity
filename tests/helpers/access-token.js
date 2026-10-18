const encoder = new TextEncoder();

/**
 * Encodes bytes or text as unpadded base64url.
 *
 * @param {Uint8Array | string} input - The bytes or text to encode.
 * @returns {string} The base64url text.
 */
export function base64url(input) {
  const bytes = typeof input === "string" ? encoder.encode(input) : input;
  return Buffer.from(bytes).toString("base64url");
}

/**
 * Creates an RSA signer that mints Access-style RS256 tokens and exposes its public JWK.
 *
 * @param {string} [kid] - The key id placed in the JWK and token headers.
 * @returns {Promise<{ jwk: object, sign: (claims: object, header?: object) => Promise<string> }>}
 *   The signer.
 */
export async function createAccessSigner(kid = "key-1") {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid, alg: "RS256" };

  async function sign(claims, header = {}) {
    const signingInput = `${base64url(JSON.stringify({ alg: "RS256", kid, ...header }))}.${base64url(
      JSON.stringify(claims),
    )}`;
    const signature = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, encoder.encode(signingInput)),
    );
    return `${signingInput}.${base64url(signature)}`;
  }

  return { jwk, sign };
}
