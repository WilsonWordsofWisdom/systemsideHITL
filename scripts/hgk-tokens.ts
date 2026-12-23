// Mints the bearer tokens the conformance suite's token tests read from the environment
// (kit config: tokens.*_env). Dev and test use only: it writes to the database named by
// DIRECT_DATABASE_URL and signs with SESSION_SECRET, and prints `export` lines to eval.
//
//   eval "$(npx tsx scripts/hgk-tokens.ts)"
//
// HGK_TOKEN_VALID: a real token for the primary account, from the OAuth code flow.
// HGK_TOKEN_OTHER_ACTOR: the same, for a second client (the prototype's actor is the client).
// HGK_TOKEN_FOREIGN: signed with this service's key but issued for another audience.
import { randomBytes } from "node:crypto";
import { SignJWT } from "jose";
import { eq } from "drizzle-orm";
import { users } from "../lib/db/schema";

async function main() {
  const { directDatabaseUrl } = await import("../lib/db/urls");
  const { createDb } = await import("../lib/db/client");
  const { registerClient } = await import("../lib/oauth/clients");
  const { issueCode, pkceS256, redeemCode } = await import("../lib/oauth/grants");
  const { oauthUrls } = await import("../lib/oauth/metadata");
  const { hmacBase64Url } = await import("../lib/auth/crypto");
  const url = directDatabaseUrl();
  const origin = process.env.APP_ORIGIN;
  const secret = process.env.SESSION_SECRET;
  const email = process.env.HGK_TOKEN_USER ?? "demo@demogov.test";
  if (!url || !origin || !secret)
    throw new Error("DIRECT_DATABASE_URL, APP_ORIGIN and SESSION_SECRET are required");
  const { db, close } = createDb(url);
  try {
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (!user) throw new Error(`No account ${email}`);
    const u = oauthUrls(origin);
    const keys = { secret, issuer: u.issuer, resource: u.resource };
    const callback = "http://127.0.0.1:9/callback";
    const tokenFor = async (name: string) => {
      const client = await registerClient(db, { client_name: name, redirect_uris: [callback] });
      const verifier = randomBytes(32).toString("base64url");
      const code = await issueCode(db, {
        clientId: client.client_id,
        userId: user.id,
        redirectUri: callback,
        codeChallenge: pkceS256(verifier),
        scope: "mcp",
        resource: u.resource,
      });
      const r = await redeemCode(
        db,
        {
          code,
          clientId: client.client_id,
          redirectUri: callback,
          codeVerifier: verifier,
          resource: u.resource,
        },
        keys,
      );
      if (!r.ok) throw new Error(`token for ${name}: ${r.error}`);
      return r.accessToken;
    };
    const valid = await tokenFor("HGK suite agent");
    const other = await tokenFor("HGK suite other agent");
    // Same key and issuer, another audience: only the audience check can refuse it.
    const foreign = await foreignToken(secret, u.issuer, user.id, hmacBase64Url);
    console.log(`export HGK_TOKEN_VALID='${valid}'`);
    console.log(`export HGK_TOKEN_OTHER_ACTOR='${other}'`);
    console.log(`export HGK_TOKEN_FOREIGN='${foreign}'`);
  } finally {
    await close();
  }
}

async function foreignToken(
  secret: string,
  issuer: string,
  userId: string,
  hmacBase64Url: (secret: string, data: string) => string,
) {
  // The same derivation lib/oauth/grants.ts uses for its access-token key.
  const key = new TextEncoder().encode(hmacBase64Url(secret, "oauth-access-token-signing-v1"));
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ scope: "mcp", client_id: "mcp_foreign", act: { sub: "mcp_foreign" } })
    .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
    .setIssuer(issuer)
    .setSubject(userId)
    .setAudience("https://another-service.example/mcp")
    .setJti(randomBytes(8).toString("hex"))
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
