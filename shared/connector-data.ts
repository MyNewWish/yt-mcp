// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The parts of a Connector that are plain data, which the dashboard needs as much as the Worker:
 * its setup guide, form fields, content limits, rate limits and composer hints.
 * The Connector interface itself (with its methods) is Worker-only.
 */
import type { BudgetAction, MediaType, Millis } from "./domain";

// ---------- setup guide (drives the dashboard wizard and the generated docs) ----------

/** A value the wizard fills in for the user to copy, so they never type it. */
export type GuideCopyValue = "callbackUrl" | "instanceUrl";

/** One step of a Connector App setup guide. */
export interface GuideStep {
  title: string;
  /** Short Markdown: paragraphs, lists, **bold**, `code`, links. No HTML. */
  body: string;
  link?: { label: string; url: string };
  /** Shows a copy box with this value next to the step. */
  copy?: GuideCopyValue;
  /** Illustration shipped with the dashboard, by name. */
  image?: string;
}

/** How to create a Connector App, as data: the wizard and generated docs both read it. */
export interface SetupGuide {
  /** One sentence for the Connectors grid. */
  summary: string;
  /** Where the user creates the developer app; omitted when no app is needed (Bluesky). */
  portalUrl?: string;
  /** The network's own documentation. */
  docsUrl: string;
  estimatedMinutes: number;
  steps: GuideStep[];
  /** What changes while the app stays in development or test mode, in plain words. */
  testModeNotes: string[];
  /** Money the network charges, if any (X is pay-per-use). */
  cost?: string;
}

/** An input in the Connector App form or a credentials connect form. */
export interface Field {
  key: string;
  label: string;
  help?: string;
  placeholder?: string;
  /** Stored encrypted and never shown again after saving. */
  isSecret?: boolean;
  isOptional?: boolean;
  /** Anchored regex source the value must match, checked in the browser and on the server. */
  pattern?: string;
}

/** Values typed into a form of `Field`s, keyed by `Field.key`. */
export type FieldValues = Record<string, string>;

// ---------- what a Post may contain ----------

/** How the network counts characters, so the browser and server count the same way. */
export type CharCount = "graphemes" | "x_weighted" | "utf8_bytes";

/** Limits on one kind of media in one Post. */
export interface MediaRule {
  /** 0 means this kind isn't allowed. */
  maxCount: number;
  types: MediaType[];
  maxBytes?: number;
  maxDurationMs?: number;
}

/** What one Post to this Connector may contain. */
export interface ContentLimits {
  maxChars: number;
  charCount: CharCount;
  /** True when a Post needs at least one media file (Instagram, TikTok, YouTube). */
  needsMedia: boolean;
  images: MediaRule;
  videos: MediaRule;
  allowsMixedMedia: boolean;
}

// ---------- Budgets ----------

/** A limit the network documents. The scheduler postpones a Delivery rather than exceed it. */
export interface RateLimit {
  /** "account": each Account has its own allowance. "app": shared by every Account of the Connector App. */
  scope: "account" | "app";
  action: BudgetAction;
  /** In units of `action`: posts, uploads or quota units. */
  limit: number;
  windowMs: Millis;
  /** A rolling window, or fixed windows that reset at a set time. */
  window: { kind: "rolling" } | { kind: "fixed"; resetsAt: "utc_midnight" | "pacific_midnight" };
  /** Link to where the network documents this number. */
  source: string;
}

// ---------- composing ----------

/** Per-Account facts the composer must show before posting (TikTok's creator info). */
export interface ComposerHints {
  /** Shown above the Connector's options, e.g. "Posting as @name". */
  notices: string[];
  /** Allowed values for an option, narrowing its schema for this Account (TikTok privacy levels). */
  choicesByOption: Record<string, string[]>;
  /** Options the Account has switched off; the composer shows them disabled. */
  disabledOptions: string[];
  maxVideoDurationMs: Millis | null;
}
