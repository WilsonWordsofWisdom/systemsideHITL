"use client";

import { startRegistration } from "@simplewebauthn/browser";
import { useRouter } from "next/navigation";
import { useState } from "react";

const REASONS: Record<string, string> = {
  enrolment_closed: "Adding passkeys is turned off.",
  signin_not_fresh: "For your security, sign in again before adding a passkey.",
  code_required: "Enter the enrolment code you were given.",
  gated_action_required: "Adding another passkey needs approval with one you already have.",
  code_invalid: "That enrolment code isn't valid. Check it, or ask for a new one.",
  code_locked: "Too many wrong codes. Wait 10 minutes, then try again.",
};

export function EnrolButton({
  csrf,
  disabled,
  needsCode,
}: {
  csrf: string;
  disabled: boolean;
  needsCode: boolean;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  // A second passkey waits for approval with an existing one (APR-9): the registration is kept
  // here, and sent again with the ticket once the person has approved.
  const [pending, setPending] = useState<{
    ticketId: string;
    link: string;
    body: { challenge_id: string; response: unknown };
  } | null>(null);

  async function finish() {
    if (!pending) return;
    setMessage(null);
    setBusy(true);
    try {
      const res = await fetch("/api/passkeys/add", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
          "hitl-ticket": pending.ticketId,
        },
        body: JSON.stringify(pending.body),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok) {
        setPending(null);
        setMessage({
          tone: "success",
          text: "Passkey added. It can approve requests after its waiting period.",
        });
        router.refresh();
      } else if (out.reason === "not_approved") {
        setMessage({ tone: "error", text: "Not approved yet. Approve it on the approval page." });
      } else {
        setPending(null);
        setMessage({ tone: "error", text: "The passkey wasn't added. Start again." });
      }
    } catch {
      setMessage({ tone: "error", text: "The passkey wasn't added. Try again." });
    } finally {
      setBusy(false);
    }
  }

  async function enrol() {
    setMessage(null);
    setBusy(true);
    const post = (url: string, body?: unknown) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrf },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    try {
      const start = await post(
        "/api/passkeys/register/options",
        needsCode ? { enrolment_code: code } : {},
      );
      const startBody = await start.json();
      if (!start.ok) {
        setMessage({ tone: "error", text: REASONS[startBody.error] ?? "Something went wrong." });
        return;
      }
      const response = await startRegistration({ optionsJSON: startBody.options });
      const body = { challenge_id: startBody.challenge_id, response };
      if (!needsCode) {
        // Not the first passkey: the add is a gated action (APR-9).
        const add = await post("/api/passkeys/add", body);
        const out = await add.json().catch(() => ({}));
        if (out.status === "requires_human_approval") {
          setPending({ ticketId: out.ticket_id, link: out.continue_url, body });
          setMessage({
            tone: "success",
            text: "Approve this on the approval page with a passkey you already have, then come back and finish.",
          });
        } else {
          setMessage({
            tone: "error",
            text:
              REASONS[out.error] ?? out.message_for_user ?? "The passkey wasn't added. Try again.",
          });
        }
        return;
      }
      const stored = await post("/api/passkeys/register/verify", body);
      if (!stored.ok) {
        const storedBody = await stored.json().catch(() => ({}));
        setMessage({
          tone: "error",
          text: REASONS[storedBody.error] ?? "The passkey wasn't added. Try again.",
        });
        return;
      }
      setMessage({ tone: "success", text: "Passkey added." });
      router.refresh();
    } catch {
      setMessage({ tone: "error", text: "The passkey wasn't added. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6">
      {needsCode && (
        <div className="mb-4 max-w-sm">
          <label htmlFor="enrolment-code" className="mb-1 block text-sm font-medium">
            Enrolment code
          </label>
          <p id="enrolment-code-help" className="mb-2 text-sm text-on-surface-variant">
            You need a one-time code from the service administrator to add a passkey without signing
            in with one.
          </p>
          <input
            id="enrolment-code"
            aria-describedby="enrolment-code-help"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            disabled={disabled}
            className="h-14 w-full rounded border border-outline bg-white px-4 font-mono uppercase"
          />
        </div>
      )}
      <button
        type="button"
        onClick={enrol}
        disabled={disabled || busy}
        className="h-10 rounded-full bg-primary px-6 text-sm font-medium text-on-primary disabled:bg-[#e1e4e4] disabled:text-[#5f6769]"
      >
        Add a passkey
      </button>
      {pending && (
        <div className="mt-4 flex flex-wrap items-center gap-4">
          <a
            href={pending.link}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-medium text-primary underline"
          >
            Open the approval page
          </a>
          <button
            type="button"
            onClick={finish}
            disabled={busy}
            className="h-10 rounded-full border border-outline px-6 text-sm font-medium"
          >
            Finish adding
          </button>
        </div>
      )}
      {message && (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className={`mt-3 rounded-xl px-4 py-3 text-sm ${
            message.tone === "error"
              ? "bg-error-container text-on-error-container"
              : "bg-success-container text-on-success-container"
          }`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
