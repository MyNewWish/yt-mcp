// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Writing a Post once for several Accounts, and editing drafts and scheduled Posts (design: Composer). */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { AccountSummary, PostDetail, ConnectorSummary } from "../../shared/api";
import { findMediaProblems } from "../../shared/check-media";
import { countText } from "../../shared/count-text";
import { MEDIA_TYPES, type AccountId, type BudgetCheck, type JsonObject, type Media, type MediaId, type PostId, type ConnectorId, type Schedule } from "../../shared/domain";
import type { ComposerHints } from "../../shared/connector-data";
import { fromWallTime, toWallTime } from "../../shared/wall-time";
import { callApi, readFormError, useApi, type FormError } from "../api";
import { INPUT_CLASS } from "../components/field-input";
import { MediaTile } from "../components/media-tile";
import { listMissingOptions, listOptions, mergeHints, ConnectorOptionsCard } from "../components/connector-options";
import { ConnectorMark } from "../components/connector-mark";
import { buttonClass, Card, Notice } from "../components/ui";
import { formatWhen } from "../format";
import { formatDuration, formatSize, uploadFile } from "../media";
import { useBootstrap } from "../session";

/** The composer's choices for when to post, in the design's words. */
const WHEN_CHOICES = [
  { kind: "now", label: "Post now" },
  { kind: "later", label: "Schedule" },
  { kind: "draft", label: "Keep as draft" },
] as const;
type WhenKind = (typeof WHEN_CHOICES)[number]["kind"];
/** Fields whose errors show next to them rather than at the bottom. */
const FIELDS_SHOWN_INLINE = ["text", "accountIds", "schedule", "mediaIds"];

/** A new Post. */
export function ComposerPage() {
  return <Composer existing={null} />;
}

/** Editing a draft or scheduled Post. */
export function EditPostPage() {
  const postId = (useParams().postId ?? "") as PostId;
  const detail = useApi("GET /api/posts/:postId", { params: { postId } }, postId);
  if (detail.error) {
    return (
      <div className="mx-auto max-w-[1160px] px-6 py-8">
        <Notice tone="bad" role="alert">
          {detail.error.message}
        </Notice>
      </div>
    );
  }
  if (!detail.data) return null;
  if (detail.data.post.status !== "draft" && detail.data.post.status !== "scheduled") {
    return (
      <div className="mx-auto max-w-[1160px] px-6 py-8">
        <Notice tone="info">
          This post has started publishing, so it can't be changed. <Link to={`/posts/${postId}`}>See how it went</Link>.
        </Notice>
      </div>
    );
  }
  return <Composer existing={detail.data} />;
}

function Composer({ existing }: { existing: PostDetail | null }) {
  const { bootstrap, reloadBootstrap } = useBootstrap();
  const navigate = useNavigate();
  const { accounts, connectors } = bootstrap;
  const { timezone } = bootstrap.settings;
  const existingPost = existing?.post ?? null;
  const [selectedIds, setSelectedIds] = useState<string[]>(existing?.deliveries.map((d) => d.accountId) ?? []);
  const [text, setText] = useState(existingPost?.text ?? "");
  const [when, setWhen] = useState<WhenKind>(existingPost?.status === "scheduled" ? "later" : existingPost ? "draft" : "now");
  const [wallTime, setWallTime] = useState(existingPost?.scheduledAt ? toWallTime(existingPost.scheduledAt, timezone) : "");
  const [media, setMedia] = useState<Media[]>(existing?.media ?? []);
  const [optionsByConnector, setOptionsByConnector] = useState<Partial<Record<ConnectorId, JsonObject>>>(existingPost?.optionsByConnector ?? {});
  const [error, setError] = useState<FormError | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const connectorOf = (account: AccountSummary) => connectors.find((p) => p.id === account.connectorId);
  const chosenConnectors = connectors.filter((p) => accounts.some((a) => selectedIds.includes(a.id) && a.connectorId === p.id));
  const overLimit = chosenConnectors.filter((p) => countText(text, p.content.charCount) > p.content.maxChars);
  const mediaProblems = chosenConnectors.flatMap((p) => findMediaProblems(p.name, p.content, media));
  const scheduledAt = fromWallTime(wallTime, timezone);
  const hintsByConnector = useComposerHints(accounts, connectors, selectedIds);
  const hintProblems = chosenConnectors.flatMap((p) => {
    const state = hintsByConnector.get(p.id);
    if (!state) return [];
    if (state.error) return [state.error];
    if (state.isLoading) return [`Loading the ${p.name} account's settings…`];
    const maxMs = state.hints?.maxVideoDurationMs;
    const tooLong = maxMs ? media.find((m) => m.kind === "video" && m.durationMs !== null && m.durationMs > maxMs) : undefined;
    return tooLong ? [`This ${p.name} account takes videos up to ${formatDuration(maxMs!)}; ${tooLong.filename} is longer.`] : [];
  });
  const missingOptions = chosenConnectors.flatMap((p) => listMissingOptions(p.optionsSchema, optionsByConnector[p.id] ?? {}).map((title) => `${p.name}: choose “${title}”.`));
  const optionFields = chosenConnectors.flatMap((p) => listOptions(p.optionsSchema).map(([key]) => `optionsByConnector.${p.id}.${key}`));

  function toggle(id: string) {
    setSelectedIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  }

  async function save(schedule: Schedule) {
    setError(null);
    setIsBusy(true);
    try {
      const chosenOptions = Object.fromEntries(chosenConnectors.map((p) => [p.id, optionsByConnector[p.id] ?? {}]));
      const body = { text, accountIds: selectedIds as AccountId[], mediaIds: media.map((m) => m.id), optionsByConnector: chosenOptions, schedule };
      const detail = existingPost
        ? await callApi("PATCH /api/posts/:postId", { params: { postId: existingPost.id }, body })
        : await callApi("POST /api/posts", { body });
      reloadBootstrap();
      await navigate(`/posts/${detail.post.id}`);
    } catch (caught) {
      setError(readFormError(caught));
    } finally {
      setIsBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (when === "draft") void save({ kind: "draft" });
    else if (when === "now") void save({ kind: "now" });
    else if (scheduledAt !== null) void save({ kind: "at", at: scheduledAt });
  }

  if (accounts.length === 0) {
    return (
      <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-6 pt-8 pb-14">
        <h1 className="font-display text-3xl font-bold">New post</h1>
        <Notice tone="info">
          Connect an account first. <Link to="/connectors">Set up a connector</Link>, then come back to write your post.
        </Notice>
      </div>
    );
  }

  const countLabel = selectedIds.length === 1 ? "1 account" : `${selectedIds.length} accounts`;
  const blocker =
    when === "draft"
      ? null
      : selectedIds.length === 0
        ? "Choose at least one account."
        : !text.trim() && media.length === 0
          ? "Write something or attach a file."
          : mediaProblems.length
            ? mediaProblems[0]!
            : hintProblems.length
            ? hintProblems[0]!
            : missingOptions.length
            ? missingOptions[0]!
            : overLimit.length
            ? `Too long for ${overLimit.map((p) => p.name).join(" and ")}.`
            : when === "later" && scheduledAt === null
              ? "Pick a date and time."
              : when === "later" && scheduledAt !== null && scheduledAt < Date.now()
                ? "That time has passed."
                : null;
  const cta = isBusy ? "Saving…" : when === "now" ? `Post now to ${countLabel}` : when === "later" ? `Schedule for ${countLabel}` : "Save draft";
  return (
    <form onSubmit={submit} className="mx-auto flex max-w-[1160px] flex-wrap items-start gap-6 px-6 pt-8 pb-14">
      <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-5">
        <h1 className="font-display text-3xl font-bold">{existingPost ? "Edit post" : "New post"}</h1>
        <Card>
          <h2 id="post-to" className="font-display text-lg font-bold">
            Post to
          </h2>
          <div role="group" aria-labelledby="post-to" className="flex flex-wrap gap-2">
            {accounts.map((account) => {
              const isOn = selectedIds.includes(account.id);
              const connector = connectorOf(account);
              const isBlocked = account.status === "needs_reconnect";
              return (
                <button
                  key={account.id}
                  type="button"
                  aria-pressed={isOn}
                  disabled={isBlocked && !isOn}
                  title={isBlocked ? "Reconnect this account first" : undefined}
                  onClick={() => toggle(account.id)}
                  className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-3.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${isOn ? "bg-soft text-accent border-accent" : "bg-panel text-text border-line"}`}
                >
                  <ConnectorMark connectorId={account.connectorId} name={connector?.name ?? account.connectorId} size={22} />
                  {connector?.name ?? account.connectorId} · {account.label}
                  {isOn ? " ✓" : ""}
                </button>
              );
            })}
          </div>
          {error?.field === "accountIds" ? <FieldError message={error.message} /> : null}
        </Card>
        <Card>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display text-lg font-bold">Text</h2>
            <span className="text-muted text-[13px]">One text for every account.</span>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="sr-only">Post text</span>
            <textarea
              rows={6}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-invalid={error?.field === "text" ? true : undefined}
              className="bg-bg border-line text-text min-h-32 w-full resize-y rounded-[10px] border p-3 text-[15px] leading-relaxed"
              placeholder="What do you want to share?"
            />
          </label>
          <TextCounters text={text} connectors={chosenConnectors} />
          {error?.field === "text" ? <FieldError message={error.message} /> : null}
        </Card>
        <MediaCard media={media} onChange={setMedia} problems={mediaProblems} serverError={error?.field === "mediaIds" ? error.message : null} />
        {chosenConnectors.map((connector) => (
          <ConnectorOptionsCard
            key={connector.id}
            connector={connector}
            accountLabels={accounts.filter((a) => a.connectorId === connector.id && selectedIds.includes(a.id)).map((a) => a.label)}
            values={optionsByConnector[connector.id] ?? {}}
            hints={hintsByConnector.get(connector.id)?.hints ?? null}
            errorField={error?.field ?? null}
            errorMessage={error?.message ?? null}
            onChange={(values) => setOptionsByConnector((all) => ({ ...all, [connector.id]: values }))}
          />
        ))}
      </div>
      <aside className="flex flex-[1_1_280px] flex-col gap-3">
        <Card>
          <h2 id="when" className="font-display text-lg font-bold">
            When
          </h2>
          <div role="radiogroup" aria-labelledby="when" className="flex flex-col gap-2">
            {WHEN_CHOICES.map((choice) => {
              const isOn = when === choice.kind;
              return (
                <button
                  key={choice.kind}
                  type="button"
                  role="radio"
                  aria-checked={isOn}
                  onClick={() => setWhen(choice.kind)}
                  className={`min-h-11 cursor-pointer rounded-[10px] border px-3.5 text-left text-sm font-semibold ${isOn ? "bg-soft text-accent border-accent" : "bg-panel text-text border-line"}`}
                >
                  {choice.label}
                </button>
              );
            })}
          </div>
          {when === "later" ? (
            <label className="flex flex-col gap-1.5 text-sm font-semibold">
              Date and time
              <input type="datetime-local" className={INPUT_CLASS} value={wallTime} onChange={(e) => setWallTime(e.target.value)} />
              <span className="text-muted text-[13px] font-normal">
                Your time zone: {timezone}. <Link to="/settings">Change</Link>
              </span>
            </label>
          ) : null}
          {error?.field === "schedule" ? <FieldError message={error.message} /> : null}
        </Card>
        {when !== "draft" && selectedIds.length > 0 ? (
          <DailyLimitsCard accountIds={selectedIds as AccountId[]} at={when === "later" ? fromWallTime(wallTime, timezone) : null} />
        ) : null}
        <button type="submit" disabled={isBusy || blocker !== null} className={`${buttonClass("primary")} min-h-12 w-full`}>
          {cta}
        </button>
        {when !== "draft" ? (
          <button type="button" disabled={isBusy} className={`${buttonClass()} w-full`} onClick={() => void save({ kind: "draft" })}>
            Save as draft
          </button>
        ) : null}
        {blocker && !isBusy ? <p className="text-muted m-0 text-sm">{blocker}</p> : null}
        {error && ![...FIELDS_SHOWN_INLINE, ...optionFields].includes(error.field ?? "") ? (
          <Notice tone="bad" role="alert">
            {error.message}
          </Notice>
        ) : null}
      </aside>
    </form>
  );
}

/** Hints for one Connector's chosen Accounts: loading, failed, or merged. */
interface ConnectorHintsState {
  isLoading: boolean;
  error: string | null;
  hints: ComposerHints | null;
}

/** Loads composer hints (once each) for the chosen Accounts of Connectors that have them. */
function useComposerHints(accounts: AccountSummary[], connectors: ConnectorSummary[], selectedIds: string[]): Map<string, ConnectorHintsState> {
  const [byAccount, setByAccount] = useState<Record<string, ComposerHints | { error: string }>>({});
  const requested = useRef(new Set<string>());
  const chosen = accounts.filter((a) => selectedIds.includes(a.id) && connectors.some((p) => p.id === a.connectorId && p.hasComposerHints));
  useEffect(() => {
    for (const account of chosen) {
      if (requested.current.has(account.id)) continue;
      requested.current.add(account.id);
      callApi("GET /api/accounts/:accountId/composer-hints", { params: { accountId: account.id } }).then(
        (hints) => setByAccount((all) => ({ ...all, [account.id]: hints })),
        (caught: unknown) => setByAccount((all) => ({ ...all, [account.id]: { error: `${account.label}: ${readFormError(caught).message}` } })),
      );
    }
  });
  const result = new Map<string, ConnectorHintsState>();
  for (const connectorId of new Set(chosen.map((a) => a.connectorId))) {
    const loaded = chosen.filter((a) => a.connectorId === connectorId).map((a) => byAccount[a.id]);
    const failure = loaded.find((h): h is { error: string } => h !== undefined && "error" in h);
    const hints = loaded.filter((h): h is ComposerHints => h !== undefined && !("error" in h));
    result.set(connectorId, { isLoading: loaded.includes(undefined), error: failure?.error ?? null, hints: mergeHints(hints) });
  }
  return result;
}

function FieldError({ message }: { message: string }) {
  return (
    <p role="alert" className="text-bad m-0 text-sm">
      {message}
    </p>
  );
}

/** "Bluesky 118 / 300" for every chosen Connector, red when over. */
function TextCounters({ text, connectors }: { text: string; connectors: ConnectorSummary[] }) {
  if (connectors.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]" aria-live="polite">
      {connectors.map((connector) => {
        const length = countText(text, connector.content.charCount);
        const isOver = length > connector.content.maxChars;
        return (
          <span key={connector.id} className={isOver ? "text-bad font-semibold" : "text-muted"}>
            {connector.name} {length.toLocaleString()} / {connector.content.maxChars.toLocaleString()}
          </span>
        );
      })}
    </div>
  );
}

/** The files attached to the Post, with upload and remove. */
function MediaCard({ media, onChange, problems, serverError }: { media: Media[]; onChange: (media: Media[]) => void; problems: string[]; serverError: string | null }) {
  const [uploadingNames, setUploadingNames] = useState<string[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);

  async function addFiles(files: FileList | null) {
    if (!files?.length) return;
    setUploadError(null);
    const list = [...files];
    setUploadingNames((names) => [...names, ...list.map((f) => f.name)]);
    let added = media;
    for (const file of list) {
      try {
        added = [...added, await uploadFile(file)];
        onChange(added);
      } catch (caught) {
        setUploadError(`${file.name}: ${readFormError(caught).message}`);
      } finally {
        setUploadingNames((names) => names.filter((n) => n !== file.name));
      }
    }
  }

  function remove(id: MediaId) {
    onChange(media.filter((m) => m.id !== id));
  }

  return (
    <Card>
      <h2 className="font-display text-lg font-bold">Media</h2>
      {media.map((item) => (
        <div key={item.id} className="flex flex-wrap items-center gap-3.5">
          <MediaTile media={item} />
          <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5 text-sm">
            <b className="truncate">{item.filename}</b>
            <span className="text-muted text-[13px]">
              {[item.width && item.height ? `${item.width}×${item.height}` : "", item.durationMs ? formatDuration(item.durationMs) : "", formatSize(item.sizeBytes), "uploaded"]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
          <button type="button" className={buttonClass()} onClick={() => remove(item.id)} aria-label={`Remove ${item.filename}`}>
            Remove
          </button>
        </div>
      ))}
      {uploadingNames.map((name) => (
        <p key={name} role="status" className="text-muted m-0 text-sm">
          Uploading {name}…
        </p>
      ))}
      <label className={`${buttonClass()} self-start`}>
        Add images or a video
        <input type="file" multiple accept={MEDIA_TYPES.join(",")} className="sr-only" onChange={(e) => (void addFiles(e.target.files), (e.target.value = ""))} />
      </label>
      <p className="text-muted m-0 text-[13px]">
        JPEG, PNG, GIF, WebP, MP4, MOV or WebM, up to 100 MB each. Files are deleted from yt-mcp once every account has the post; the post then links to the copies on
        the networks.
      </p>
      {[...problems, ...(serverError ? [serverError] : []), ...(uploadError ? [uploadError] : [])].map((problem) => (
        <FieldError key={problem} message={problem} />
      ))}
    </Card>
  );
}

/** Whether each chosen Account's Budget has room at the chosen time; a post that doesn't waits. */
function DailyLimitsCard({ accountIds, at }: { accountIds: AccountId[]; at: number | null }) {
  const { bootstrap } = useBootstrap();
  const [checks, setChecks] = useState<BudgetCheck[] | null>(null);
  const key = `${accountIds.join(",")}@${at ?? "now"}`;
  useEffect(() => {
    let isCurrent = true;
    const timer = setTimeout(() => {
      callApi("POST /api/budgets/check", { body: { accountIds, at: at ?? Date.now() } })
        .then((result) => isCurrent && setChecks(result))
        .catch(() => isCurrent && setChecks(null));
    }, 300);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
    // The key covers both inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!checks) return null;
  const waiting = checks.filter((c) => !c.isWithinBudget);
  const nameOf = (accountId: AccountId) => {
    const account = bootstrap.accounts.find((a) => a.id === accountId);
    const connector = bootstrap.connectors.find((p) => p.id === account?.connectorId);
    return `${connector?.name ?? "An account"} · ${account?.label ?? ""}`;
  };
  return (
    <Card>
      <h2 className="font-display text-lg font-bold">Daily limits</h2>
      {waiting.length === 0 ? (
        <p className="m-0 text-sm leading-normal">
          {checks.length === 1 ? "This account is" : `All ${checks.length} accounts are`} within today's limits.
        </p>
      ) : (
        waiting.map((check) => (
          <Notice key={check.accountId} tone="warn">
            {nameOf(check.accountId)} is at its limit, so it will wait and post at {formatWhen(check.earliestAt, bootstrap.settings.timezone)}.
          </Notice>
        ))
      )}
    </Card>
  );
}
