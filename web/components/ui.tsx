// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Small building blocks from the approved design (ticket 02). */
import { useState, type ReactNode } from "react";

/** The yt-mcp mark and name. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="text-text flex items-center gap-2.5">
      <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" className="text-accent">
        <circle cx="7" cy="14" r="4" fill="none" stroke="currentColor" strokeWidth="2.5" />
        <path d="M11 14h6M17 14l5-6M17 14l5 6M17 14h6" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" fill="none" />
      </svg>
      <span className="font-display text-xl font-bold">yt-mcp</span>
    </span>
  );
}

/** A white panel with a border. */
export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`bg-panel border-line flex flex-col gap-4 rounded-2xl border p-6 ${className}`}>{children}</section>;
}

/** The tones a pill or notice can take. */
export type Tone = "ok" | "warn" | "bad" | "info" | "plain";

const PILL_TONES: Record<Tone, string> = {
  ok: "bg-ok-bg text-ok",
  warn: "bg-warn-bg text-warn",
  bad: "bg-bad-bg text-bad",
  info: "bg-soft text-accent",
  plain: "border-line text-muted border",
};

/** A small rounded status label. */
export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${PILL_TONES[tone]}`}>{children}</span>;
}

/** A coloured message box. */
export function Notice({ tone, children, role }: { tone: Exclude<Tone, "plain">; children: ReactNode; role?: "alert" | "status" }) {
  return (
    <div role={role} className={`rounded-xl px-4 py-3 text-sm leading-relaxed ${PILL_TONES[tone]}`}>
      {children}
    </div>
  );
}

/** The button looks. */
export type ButtonLook = "primary" | "secondary" | "danger";

const BUTTON_LOOKS: Record<ButtonLook, string> = {
  primary: "bg-accent text-accent-ink border-accent",
  secondary: "bg-panel text-text border-line",
  danger: "bg-panel text-bad border-line",
};

/** The classes for a button-looking control, for <button> and <a> alike. */
export function buttonClass(look: ButtonLook = "secondary"): string {
  return `inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-[10px] border px-4 text-sm font-semibold no-underline disabled:cursor-not-allowed disabled:opacity-60 ${BUTTON_LOOKS[look]}`;
}

/** A value shown in a box with a Copy button. */
export function CopyField({ value }: { value: string }) {
  const [isCopied, setIsCopied] = useState(false);
  return (
    <div className="bg-bg border-line flex flex-wrap items-center gap-2 rounded-[10px] border py-2 pr-2 pl-3.5">
      <span className="min-w-0 flex-[1_1_260px] font-mono text-[13px] break-all">{value}</span>
      <button
        type="button"
        className={buttonClass()}
        onClick={() => void navigator.clipboard.writeText(value).then(() => setIsCopied(true))}
      >
        {isCopied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Inline code. */
export function Code({ children }: { children: ReactNode }) {
  return <code className="bg-soft rounded-md px-1.5 py-px font-mono text-[13px]">{children}</code>;
}

/** A page heading with an optional line under it. */
export function PageTitle({ title, lead, action }: { title: string; lead?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex flex-col gap-1.5">
        <h1 className="font-display text-3xl font-bold">{title}</h1>
        {lead ? <p className="text-muted max-w-3xl text-[15px] leading-relaxed">{lead}</p> : null}
      </div>
      {action}
    </div>
  );
}
