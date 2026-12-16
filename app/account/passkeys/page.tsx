import { desc, eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth/current";
import { notices, passkeys } from "@/lib/db/schema";
import { getDb } from "@/lib/db/server";
import { passkeyEnrolmentOpen } from "@/lib/flags";
import { EnrolButton } from "./enrol-button";

// Passkey setup, the approver "2FA" (FR6, FR7; design.md 4.3).
export default async function PasskeysPage() {
  const { user, csrf } = await requireSession();
  const rows = await getDb()
    .select({
      id: passkeys.id,
      createdAt: passkeys.createdAt,
      usableFrom: passkeys.usableFrom,
    })
    .from(passkeys)
    .where(eq(passkeys.userId, user.id))
    .orderBy(desc(passkeys.createdAt));
  const recent = await getDb()
    .select({ id: notices.id, text: notices.text, createdAt: notices.createdAt })
    .from(notices)
    .where(eq(notices.userId, user.id))
    .orderBy(desc(notices.createdAt))
    .limit(5);
  const open = passkeyEnrolmentOpen();
  // The first passkey needs an enrolment code (APR-5). Another is added through a gated action
  // that an existing passkey approves (APR-9).
  const needsCode = rows.length === 0;
  const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });

  return (
    <>
      <h1 className="mb-4 text-[28px] leading-9">Passkeys</h1>
      <p className="mb-6">
        A passkey lets you approve important steps, such as submitting a declaration or paying, with
        your fingerprint, face or device PIN. Automated assistants can&apos;t use it.
      </p>

      {!open && (
        <div
          role="status"
          className="mb-6 rounded-xl bg-info-container px-6 py-4 text-on-info-container"
        >
          <h2 className="font-medium">Adding passkeys is turned off</h2>
          <p className="text-sm">
            New passkeys can&apos;t be added during test runs. Passkeys you already have still work.
          </p>
        </div>
      )}

      <section
        aria-labelledby="your-passkeys"
        className="rounded-xl border border-outline-variant bg-white p-6"
      >
        <h2 id="your-passkeys" className="mb-2 font-medium">
          Your passkeys
        </h2>
        {rows.length === 0 ? (
          <p className="text-on-surface-variant">You haven&apos;t added a passkey yet.</p>
        ) : (
          <ul>
            {rows.map((p, i) => (
              <li
                key={p.id}
                className="flex justify-between border-b border-outline-variant py-3 last:border-0"
              >
                <span>Passkey {rows.length - i}</span>
                <span className="text-sm text-on-surface-variant">
                  Added {date.format(p.createdAt)}
                  {p.usableFrom && p.usableFrom > new Date()
                    ? `, can approve from ${date.format(p.usableFrom)}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <EnrolButton csrf={csrf} disabled={!open} needsCode={needsCode} />

      {recent.length > 0 && (
        <section aria-labelledby="passkey-notices" className="mt-8">
          <h2 id="passkey-notices" className="mb-2 font-medium">
            Recent changes
          </h2>
          <ul className="text-sm text-on-surface-variant">
            {recent.map((n) => (
              <li key={n.id} className="border-b border-outline-variant py-2 last:border-0">
                {n.text}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
