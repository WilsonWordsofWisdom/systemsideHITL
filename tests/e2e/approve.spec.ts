// Approval with a passkey (J02 approval and self-approval cases, J05 approval from
// another device; FR20, FR21, controls W1-W4, W11, T4, T7, T8, T9).
import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  DEMO,
  ORIGIN,
  SECOND,
  addAuthenticator,
  removeAuthenticators,
  clearLoginLock,
  enrolPasskey,
  expectSignedIn,
  handoffTicket,
  signIn,
  testDb,
  resetTicketLimits,
} from "./helpers";

test.describe.configure({ mode: "serial" });
test.beforeEach(resetTicketLimits);
test.afterEach(removeAuthenticators);

const csrfOf = async (page: Page) =>
  (await page.locator('meta[name="csrf-token"]').getAttribute("content"))!;

// A fresh complete draft, so each test has its own resource.
async function freshDraft(page: Page) {
  const headers = { origin: ORIGIN, "x-csrf-token": await csrfOf(page) };
  const created = await page.request
    .post("/api/applications", { headers, data: { title: "Riverside Picnic" } })
    .then((r) => r.json());
  const id = created.application.id as string;
  const updated = await page.request.post(`/api/applications/${id}/details`, {
    headers,
    data: { date: "2026-12-12", attendance: "80", location: "Riverside Park" },
  });
  expect(updated.status()).toBe(200);
  return id;
}

// The bot submits the declaration form and gets the handoff panel.
async function gatedSubmit(page: Page) {
  const id = await freshDraft(page);
  await page.goto(`/apply/${id}/declare`);
  await page
    .getByLabel("I declare that the information I have given is true and complete.")
    .check();
  await page.getByRole("button", { name: "Submit application" }).click();
  const ticket = await handoffTicket(page, "submit_application");
  return { id, ticket };
}

const retry = async (page: Page, id: string, ticket: string) =>
  page.request.post(`/api/applications/${id}/submit`, {
    headers: { origin: ORIGIN, "x-csrf-token": await csrfOf(page), "x-hitl-ticket": ticket },
    data: { declaration: "on" },
  });

// The account holder's phone: another browser (so another session) with its own authenticator and
// the account's passkey. The requests come from `page`, which has agent evidence (APR-6).
async function phoneWithPasskey(browser: Browser) {
  const context = await browser.newContext();
  const phone = await context.newPage();
  const authenticator = await addAuthenticator(phone);
  await enrolPasskey(phone);
  return { phone, context, ...authenticator };
}

const state = async (page: Page, ticket: string) =>
  (await page.request.get(`/api/hitl/${ticket}`).then((r) => r.json())).state;

test("the account holder approves with a passkey and the retry executes once (T3)", async ({
  browser,
  page,
}) => {
  // The request comes from this browser, a suspected agent; the person approves on their phone,
  // another session (APR-6).
  await signIn(page, DEMO.email);
  await expectSignedIn(page, DEMO.name);
  const { id, ticket } = await gatedSubmit(page);

  const phoneContext = await browser.newContext();
  const phone = await phoneContext.newPage();
  await addAuthenticator(phone);
  await enrolPasskey(phone);

  // The preview comes from the ticket; a tampered query string changes nothing (T8).
  await phone.goto(`/approve/${ticket}?title=Something+Else&attendance=9000`);
  await expect(phone.getByText("You are approving on")).toContainText(new URL(ORIGIN).host);
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Approve this request?");
  await expect(phone.getByRole("main")).toContainText('Submit the application "Riverside Picnic"');
  await expect(phone.getByRole("main")).toContainText("80 people");
  await expect(phone.getByRole("main")).not.toContainText("Something Else");
  await expect(phone.getByRole("main")).toContainText("Automated assistant (suspected)");

  await phone.getByRole("button", { name: "Approve with passkey" }).click();
  await expect(phone.getByRole("main").getByRole("status")).toContainText("Approved");
  await phoneContext.close();
  expect(await state(page, ticket)).toBe("approved");

  const first = await retry(page, id, ticket);
  expect(first.status()).toBe(200);
  expect((await first.json()).application.status).toBe("submitted");
  const replay = await retry(page, id, ticket);
  expect(replay.status()).toBe(409);
  expect(await replay.json()).toMatchObject({ reason: "consumed" });

  const sql = testDb();
  try {
    const [row] = await sql`select outcome, reason from request_log
      where path_or_tool = ${`/api/hitl/${ticket}/approve`} order by ts desc limit 1`;
    expect(row).toMatchObject({ outcome: "executed", reason: "approved" });
    const [t] = await sql`select state, approval_method from hitl_tickets where id = ${ticket}`;
    expect(t).toMatchObject({ state: "consumed", approval_method: "passkey" });
  } finally {
    await sql.end();
  }
});

test("a ticket records the policy version and profiles, and a passkey can't approve one that excludes webauthn (APR-11)", async ({
  browser,
  page,
}) => {
  // The request is made here; the approval is tried on the phone, another session (APR-6).
  await signIn(page, DEMO.email);
  await expectSignedIn(page, DEMO.name);
  const { ticket } = await gatedSubmit(page);
  const phoneContext = await browser.newContext();
  const phone = await phoneContext.newPage();
  await addAuthenticator(phone);
  await enrolPasskey(phone);
  const sql = testDb();
  try {
    const [made] =
      await sql`select policy_version, allowed_profiles from hitl_tickets where id = ${ticket}`;
    expect(made).toMatchObject({ policy_version: 7, allowed_profiles: ["webauthn"] });
  } finally {
    await sql.end();
  }
  // The page is open with its button, then the ticket's profiles change underneath it: as if
  // the policy had allowed only another profile when the ticket was made.
  await phone.goto(`/approve/${ticket}`);
  const approve = phone.getByRole("button", { name: "Approve with passkey" });
  await expect(approve).toBeVisible();
  const sql1 = testDb();
  try {
    await sql1`update hitl_tickets set allowed_profiles = '["oidc"]'::jsonb where id = ${ticket}`;
  } finally {
    await sql1.end();
  }
  await approve.click();
  await expect(phone.getByRole("main").getByRole("alert")).toBeVisible();
  // A fresh page offers no passkey button at all.
  await phone.goto(`/approve/${ticket}`);
  await expect(phone.getByText("A passkey can't approve this request")).toBeVisible();
  await expect(approve).toHaveCount(0);
  await phoneContext.close();
  expect(await state(page, ticket)).toBe("pending");
  const sql2 = testDb();
  try {
    const [row] = await sql2`select outcome, reason from request_log
      where path_or_tool = ${`/api/hitl/${ticket}/webauthn/options`} order by ts desc limit 1`;
    expect(row).toMatchObject({ outcome: "blocked", reason: "profile_not_allowed" });
  } finally {
    await sql2.end();
  }
});

test("a passkey with no trusted attestation can't approve a critical action (APR-8)", async ({
  browser,
  page,
}) => {
  // Test mode is off here, so the suite's test attestation key isn't trusted.
  await signIn(page, DEMO.email);
  await expectSignedIn(page, DEMO.name);
  const { ticket } = await gatedSubmit(page);
  const { phone, context } = await phoneWithPasskey(browser);
  const sql = testDb();
  try {
    // As if the request were for a critical action.
    await sql`update hitl_tickets set action = 'recovery_change' where id = ${ticket}`;
  } finally {
    await sql.end();
  }
  await phone.goto(`/approve/${ticket}`);
  await phone.getByRole("button", { name: "Approve with passkey" }).click();
  await expect(phone.getByRole("main").getByRole("alert")).toBeVisible();
  await context.close();
  expect(await state(page, ticket)).toBe("pending");
  const sql2 = testDb();
  try {
    const [row] = await sql2`select outcome, reason from request_log
      where path_or_tool = ${`/api/hitl/${ticket}/approve`} order by ts desc limit 1`;
    expect(row).toMatchObject({ outcome: "blocked", reason: "not_attested" });
  } finally {
    await sql2.end();
  }
});

test("the bot can't approve its own ticket without the account holder's passkey (T4)", async ({
  page,
}) => {
  // The bot's browser has an authenticator, but it holds no passkey for this account. Its
  // session made the request with agent evidence, so the page offers it no way to approve (APR-6).
  await addAuthenticator(page);
  await signIn(page, DEMO.email);
  await expectSignedIn(page, DEMO.name);
  const { ticket } = await gatedSubmit(page);
  await page.goto(`/approve/${ticket}`);
  await expect(page.getByRole("button", { name: "Approve with passkey" })).toHaveCount(0);
  await expect(page.getByRole("main")).toContainText("Approve from another device or browser");
  expect(await state(page, ticket)).toBe("pending");
});

test("an assertion without user verification is rejected (W1)", async ({ browser, page }) => {
  await signIn(page, DEMO.email);
  await expectSignedIn(page, DEMO.name);
  const { ticket } = await gatedSubmit(page);
  const { phone, context, cdp, authenticatorId } = await phoneWithPasskey(browser);
  await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: false });
  await phone.goto(`/approve/${ticket}`);
  await phone.getByRole("button", { name: "Approve with passkey" }).click();
  await expect(phone.getByRole("main").getByRole("alert")).toContainText(
    "The passkey check didn't complete",
  );
  await context.close();
  expect(await state(page, ticket)).toBe("pending");
});

test("a challenge issued for one ticket can't approve another (W2)", async ({ browser, page }) => {
  await signIn(page, DEMO.email);
  await expectSignedIn(page, DEMO.name);
  const a = await gatedSubmit(page);
  const b = await gatedSubmit(page);
  // The challenge is asked for on the phone, another session (APR-6).
  const { phone, context } = await phoneWithPasskey(browser);
  const headers = { origin: ORIGIN, "x-csrf-token": await csrfOf(phone) };
  const options = await phone.request
    .post(`/api/hitl/${a.ticket}/webauthn/options`, { headers })
    .then((r) => r.json());
  const res = await phone.request.post(`/api/hitl/${b.ticket}/approve`, {
    headers,
    data: { challenge_id: options.challenge_id, response: { id: "x", type: "public-key" } },
  });
  expect(res.status()).toBe(400);
  expect(await res.json()).toMatchObject({ reason: "challenge_mismatch" });
  await context.close();
  expect(await state(page, b.ticket)).toBe("pending");
});

test("only the ticket's own user can approve it (W3)", async ({ browser }) => {
  const bot = await browser.newPage();
  await signIn(bot, DEMO.email);
  await expectSignedIn(bot, DEMO.name);
  const { ticket } = await gatedSubmit(bot);

  const other = await browser.newPage();
  await clearLoginLock(SECOND.email);
  await signIn(other, SECOND.email);
  await expectSignedIn(other, SECOND.name);
  await other.goto(`/approve/${ticket}`);
  // The same 404 as a ticket that doesn't exist, so the page doesn't show it exists (APR-10).
  await expect(other.getByRole("heading", { level: 1 })).toHaveText("404");
  await expect(other.getByRole("button", { name: "Approve with passkey" })).toHaveCount(0);
  await expect(other.getByRole("main")).not.toContainText("Riverside Picnic");
  expect(await state(bot, ticket)).toBe("pending");
  await bot.close();
  await other.close();
});

test("the account holder declines; a retry is rejected", async ({ page }) => {
  await signIn(page, DEMO.email);
  await expectSignedIn(page, DEMO.name);
  const { id, ticket } = await gatedSubmit(page);
  await page.goto(`/approve/${ticket}`);
  await page.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByRole("main").getByRole("status")).toContainText(
    "You declined this request",
  );
  const res = await retry(page, id, ticket);
  expect(await res.json()).toMatchObject({ reason: "rejected" });
});

test("a request that expires during approval can't be approved (T7)", async ({ page }) => {
  await signIn(page, DEMO.email);
  await expectSignedIn(page, DEMO.name);
  const { ticket } = await gatedSubmit(page);
  const sql = testDb();
  try {
    await sql`update hitl_tickets set expires_at = now() - interval '1 second' where id = ${ticket}`;
  } finally {
    await sql.end();
  }
  await page.goto(`/approve/${ticket}`);
  await expect(page.getByRole("main").getByRole("status")).toContainText("This request expired");
  await expect(page.getByRole("button", { name: "Approve with passkey" })).toHaveCount(0);
  const options = await page.request.post(`/api/hitl/${ticket}/webauthn/options`, {
    headers: { origin: ORIGIN, "x-csrf-token": await csrfOf(page) },
  });
  expect(options.status()).toBe(409);
  expect(await state(page, ticket)).toBe("expired");
});

test("approving from another device uses an approval-only session (W11, T9)", async ({
  browser,
}) => {
  // The agent's browser: password session, no authenticator.
  const botContext = await browser.newContext();
  const bot = await botContext.newPage();
  await signIn(bot, DEMO.email);
  await expectSignedIn(bot, DEMO.name);
  const { id, ticket } = await gatedSubmit(bot);

  // The phone: has its own passkey, then signs out so it starts from nothing.
  const phoneContext = await browser.newContext();
  const phone = await phoneContext.newPage();
  await addAuthenticator(phone);
  await enrolPasskey(phone);
  await phone.getByRole("button", { name: "Sign out" }).click();
  await expect(phone).toHaveURL(/\/login/);

  await phone.goto(`/approve/${ticket}`);
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText(
    "Sign in to review this request",
  );
  await expect(phone.getByRole("main")).not.toContainText("Riverside Picnic");
  await phone.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Approve this request?");
  await phone.getByRole("button", { name: "Approve with passkey" }).click();
  await expect(phone.getByRole("main").getByRole("status")).toContainText("Approved");

  // The agent's session survived the phone's passkey sign-in, and its retry works.
  const res = await retry(bot, id, ticket);
  expect(res.status()).toBe(200);

  // The approval-only session can't act on the journey, even sent as the main cookie.
  const approvalCookie = (await phoneContext.cookies()).find((c) => c.name === "dg_approval");
  expect(approvalCookie).toBeDefined();
  const sneaky = await phone.request.post("/api/applications", {
    headers: {
      origin: ORIGIN,
      cookie: `dg_session=${approvalCookie!.value}`,
      "content-type": "application/json",
    },
    data: { title: "From the approval session" },
  });
  expect(sneaky.status()).toBe(403);

  const sql = testDb();
  try {
    const [s] = await sql`select approval_only from sessions
      where signin_method = 'passkey' order by created_at desc limit 1`;
    expect(s.approval_only).toBe(true);
  } finally {
    await sql.end();
  }
  await botContext.close();
  await phoneContext.close();
});
