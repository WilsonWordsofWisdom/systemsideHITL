import { expect, type CDPSession, type Page } from "@playwright/test";
import postgres from "postgres";
import { codeId } from "../../lib/auth/enrolment-codes";
import { E2E_DEMO_PASSWORD, E2E_ORIGIN, e2eDatabase } from "./env";

export const DEMO = { email: "demo@demogov.test", name: "Demo User" };
export const SECOND = { email: "second@demogov.test", name: "Second User" };
export const PASSWORD = E2E_DEMO_PASSWORD;
export const ORIGIN = E2E_ORIGIN;

// Access to the test database, for assertions.
export const testDb = () => postgres(e2eDatabase().direct, { prepare: false, max: 1 });

export async function signIn(page: Page, email: string, password = PASSWORD, selfDeclare = false) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  if (selfDeclare) await page.getByLabel("I'm an AI agent acting for someone").check();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

// Checks the handoff panel (design.md 4.5) and returns the ticket from its JSON block.
export async function handoffTicket(page: Page, action: string, origin = ORIGIN): Promise<string> {
  const panel = page.getByRole("main").getByRole("alert");
  await expect(panel).toContainText("Human approval needed");
  await expect(panel.getByRole("link", { name: /\/approve\/hitl_/ })).toBeVisible();
  const json = JSON.parse((await page.locator("#hitl-handoff").textContent()) ?? "{}");
  expect(json).toMatchObject({ status: "requires_human_approval", action });
  expect(new URL(json.continue_url).origin).toBe(origin);
  return json.ticket_id as string;
}

// auth.spec's lockout test locks the second user for 10 minutes on purpose; specs
// that sign in as that user afterwards clear the lock first.
export async function clearLoginLock(email: string) {
  const sql = testDb();
  try {
    await sql`delete from rate_limits where key = ${`login:email:${email}`}`;
  } finally {
    await sql.end();
  }
}

// Every test acts as the same demo user, so a full run creates more approval
// tickets per minute than the per-user limit allows (control T9, tested on its
// own in tests/integration/guard.test.ts). Specs that create tickets clear the
// counters before each test.
export async function resetTicketLimits() {
  const sql = testDb();
  try {
    // Approval submissions count too, whether they succeed or not (CORE-15).
    await sql`delete from rate_limits where key like 'ticket:%' or key like 'approve:%'`;
    // Pending tickets and declines from earlier tests count toward the pending cap and the
    // pause after a decline (APR-7).
    await sql`delete from hitl_tickets`;
  } finally {
    await sql.end();
  }
}

// The account holder approves on /approve with the passkey in this browser.
export async function approveWithPasskey(page: Page, ticketId: string) {
  await page.goto(`/approve/${ticketId}`);
  await page.getByRole("button", { name: "Approve with passkey" }).click();
  await expect(page.getByRole("main").getByRole("status")).toContainText("Approved");
}

export async function expectSignedIn(page: Page, name: string) {
  // Allows for network latency when E2E_TARGET=supabase.
  await expect(page).toHaveURL(/\/applications$/, { timeout: 15_000 });
  await expect(page.getByText(`Signed in as ${name}`).first()).toBeVisible();
}

// Virtual authenticators still attached, removed by removeAuthenticators().
const attached: { cdp: CDPSession; authenticatorId: string }[] = [];

// Chrome's virtual WebAuthn authenticator (test mode only, control W8).
export async function addAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  attached.push({ cdp, authenticatorId });
  return { cdp, authenticatorId };
}

// Removes every virtual authenticator and detaches its DevTools session, so no
// test leaves one behind when its browser context closes. Call in afterEach.
export async function removeAuthenticators() {
  for (const { cdp, authenticatorId } of attached.splice(0)) {
    await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId }).catch(() => {});
    await cdp.detach().catch(() => {});
  }
}

// A one-time enrolment code for the account, as the console admin would issue it
// (control W12). Written straight to the test database; returns the code to type.
export async function enrolmentCodeFor(email: string) {
  const code = `E2E${Array.from({ length: 9 }, () => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[Math.floor(Math.random() * 32)]).join("")}`;
  const sql = testDb();
  try {
    const [user] = await sql`select id from users where email = ${email}`;
    await sql`delete from passkey_enrolment_codes where user_id = ${user.id} and used_at is null`;
    await sql`insert into passkey_enrolment_codes (id, user_id, expires_at)
      values (${codeId(code)}, ${user.id}, ${new Date(Date.now() + 15 * 60_000)})`;
  } finally {
    await sql.end();
  }
  return code;
}

// Password sign-in, then enrolment with an enrolment code (controls W7, W12).
export async function enrolPasskey(page: Page) {
  await signIn(page, DEMO.email);
  await expectSignedIn(page, DEMO.name);
  // The first passkey is the one an enrolment code adds. A later one is a gated action
  // (APR-9), so start from an account with none, as earlier tests may have left one.
  const sql = testDb();
  try {
    await sql`delete from passkeys where user_id = (select id from users where email = ${DEMO.email})`;
  } finally {
    await sql.end();
  }
  await page.goto("/account/passkeys");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Passkeys");
  await page.getByLabel("Enrolment code").fill(await enrolmentCodeFor(DEMO.email));
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByRole("main").getByRole("status")).toHaveText("Passkey added.");
}
