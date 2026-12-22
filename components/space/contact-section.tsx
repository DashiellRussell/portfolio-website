"use client"

import { useState } from "react"
import { ArrowRight, Check } from "lucide-react"
import { ZoneSection } from "./zone-section"
import { Reveal } from "./scroll"

/**
 * Contact: a short form plus public profiles. No email address or phone
 * number on the page: the form posts to /api/contact, which emails me
 * through Resend and sends the visitor a confirmation.
 */
export function ContactSection() {
  const empty = { name: "", email: "", org: "", subject: "", message: "", website: "" }
  const [form, setForm] = useState(empty)
  // invalid fields just turn red; `error` is only for a failed send
  const [bad, setBad] = useState({ name: false, email: false })
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle")

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }))
    if (k === "name" || k === "email") setBad((b) => ({ ...b, [k]: false }))
    // a new message starts: the button goes back from the tick to the arrow
    setStatus((st) => (st === "sent" ? "idle" : st))
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (status === "sending") return
    const invalid = { name: !form.name.trim(), email: !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email) }
    setBad(invalid)
    if (invalid.name || invalid.email) return
    setError(null)
    setStatus("sending")
    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.error || "Couldn't send right now.")
      setStatus("sent")
      setForm(empty)
    } catch (err) {
      setStatus("idle")
      setError(err instanceof Error ? err.message : "Couldn't send right now.")
    }
  }

  const field = "w-full border bg-transparent px-4 py-3 outline-none transition-colors focus:border-[var(--accent)]"
  const fieldStyle = { borderColor: "var(--border-strong)" }
  const badStyle = { borderColor: "#ff5a4a", boxShadow: "0 0 0 1px #ff5a4a inset" }

  return (
    <ZoneSection zone="ground" id="contact" className="border-t" style={{ borderColor: "var(--border)" }}>
      <div className="container-page grid gap-16 py-[var(--section-y)] lg:grid-cols-[1fr_1.2fr]">
        <Reveal>
          <p className="label label-accent mb-5">Contact</p>
          <h2 className="headline mb-8 max-w-md">Let&apos;s talk.</h2>
          <p className="mb-10 max-w-md leading-relaxed text-[var(--muted-foreground)]">
            Spacecraft electronics, avionics, robotics, embedded systems. Tell me what you are working on and I&apos;ll get back to you by email.
          </p>

          <dl className="grid gap-6">
            <div>
              <dt className="label mb-2">LinkedIn</dt>
              <dd>
                <a href="https://www.linkedin.com/in/dashiell-russell-9973482a1" target="_blank" rel="noopener noreferrer" className="hover:text-[var(--accent)]">
                  Dashiell Russell
                </a>
              </dd>
            </div>
            <div>
              <dt className="label mb-2">Based in</dt>
              <dd>San Francisco, USA</dd>
            </div>
            <div>
              <dt className="label mb-2">Résumé</dt>
              <dd>
                <a href="/Dashiell Russell - Resume.pdf" target="_blank" rel="noopener noreferrer" className="hover:text-[var(--accent)]">
                  Download PDF
                </a>
              </dd>
            </div>
          </dl>
        </Reveal>

        <Reveal delay={0.08}>
          <form onSubmit={submit} noValidate className="grid gap-5">
            <div className="grid gap-5 sm:grid-cols-2">
              <label className="grid gap-2">
                <span className="label">Name</span>
                <input className={field} style={bad.name ? badStyle : fieldStyle} aria-invalid={bad.name} value={form.name} onChange={set("name")} autoComplete="name" />
              </label>
              <label className="grid gap-2">
                <span className="label">Email</span>
                <input className={field} style={bad.email ? badStyle : fieldStyle} aria-invalid={bad.email} type="email" value={form.email} onChange={set("email")} autoComplete="email" />
              </label>
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              <label className="grid gap-2">
                <span className="label">Organisation (optional)</span>
                <input className={field} style={fieldStyle} value={form.org} onChange={set("org")} autoComplete="organization" />
              </label>
              <label className="grid gap-2">
                <span className="label">Subject (optional)</span>
                <input className={field} style={fieldStyle} value={form.subject} onChange={set("subject")} />
              </label>
            </div>
            <label className="grid gap-2">
              <span className="label">Message (optional)</span>
              <textarea className={`${field} min-h-40 resize-y`} style={fieldStyle} value={form.message} onChange={set("message")} />
            </label>

            {/* honeypot: hidden from people and screen readers, irresistible to bots */}
            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              value={form.website}
              onChange={set("website")}
              style={{ position: "absolute", left: "-10000px", width: 1, height: 1, opacity: 0 }}
            />

            {error ? <p className="label" style={{ color: "#ff7a6a" }} role="alert">{error}</p> : null}
            {status === "sent" ? (
              <p className="label" style={{ color: "var(--zone-ground)" }} role="status">
                Sent. Check your inbox for a confirmation; I&apos;ll get back to you soon.
              </p>
            ) : null}

            <div>
              <button
                type="submit"
                disabled={status === "sending"}
                aria-busy={status === "sending"}
                className="group inline-flex min-w-[15rem] items-center justify-between gap-3 px-7 py-4 transition-[transform,box-shadow,opacity] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-[0_8px_28px_-6px_var(--accent)] focus-visible:-translate-y-0.5 focus-visible:shadow-[0_8px_28px_-6px_var(--accent)] active:translate-y-0 active:shadow-none disabled:cursor-wait disabled:translate-y-0 disabled:opacity-80 disabled:shadow-none motion-reduce:transition-none motion-reduce:hover:translate-y-0"
                style={{ background: "var(--foreground)", color: "var(--background)" }}
              >
                <span className="label" style={{ color: "inherit" }}>
                  {status === "sending" ? "Sending…" : status === "sent" ? "Sent" : "Send message"}
                </span>
                {/* one slot, three icons crossfading: arrow, spinner while sending, tick once sent */}
                <span className="relative h-4 w-4" aria-hidden="true">
                  <ArrowRight
                    className={`absolute inset-0 h-4 w-4 transition-all duration-200 group-hover:translate-x-1.5 motion-reduce:transition-none ${
                      status === "idle" ? "scale-100 opacity-100" : "scale-50 opacity-0"
                    }`}
                  />
                  <span
                    className={`absolute inset-0 rounded-full border-2 border-current border-t-transparent transition-opacity duration-200 motion-reduce:animate-none ${
                      status === "sending" ? "animate-spin opacity-100" : "opacity-0"
                    }`}
                  />
                  <Check
                    className={`absolute inset-0 h-4 w-4 transition-all duration-200 motion-reduce:transition-none ${
                      status === "sent" ? "scale-100 opacity-100" : "scale-50 opacity-0"
                    }`}
                  />
                </span>
              </button>
            </div>
          </form>
        </Reveal>
      </div>
    </ZoneSection>
  )
}
