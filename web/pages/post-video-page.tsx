// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Post a video: upload one, choose Channels, fill their fields (mandatory ones required, the rest over each Channel's defaults), and post it to each as one Post. */
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import type { ChannelSummary } from "../../shared/api";
import { FIELD_KEYS, MAY_BE_EMPTY_KEYS, type ChannelId, type FieldKey, type JsonObject, type JsonValue, type Media } from "../../shared/domain";
import { callApi, readFormError, type FormError } from "../api";
import { BackLinkPage } from "../components/back-link-page";
import { ConnectorOptionsCard, listOptions } from "../components/connector-options";
import { INPUT_CLASS } from "../components/field-input";
import { MediaTile } from "../components/media-tile";
import { buttonClass, Card, Notice, PageTitle } from "../components/ui";
import { uploadFile } from "../media";
import { useBootstrap } from "../session";

/** The Post a video page. */
/** A Channel's default for a field, in words. */
function describeDefault(value: JsonValue | undefined): string {
  if (value === undefined || value === null || value === "") return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

export function PostVideoPage() {
  const { bootstrap } = useBootstrap();
  const navigate = useNavigate();
  const [media, setMedia] = useState<Media | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [chosenIds, setChosenIds] = useState<ChannelId[]>([]);
  const [values, setValues] = useState<Record<string, JsonValue>>({});
  const [error, setError] = useState<FormError | null>(null);
  const [isPosting, setIsPosting] = useState(false);

  // Paused Channels are hidden; ones that need reconnecting show, but can't be chosen.
  const channels = bootstrap.channels.filter((c) => !c.isPaused);
  const chosen = channels.filter((c) => chosenIds.includes(c.id));
  // A field that may be empty is never required, even when mandatory (an empty release time posts now).
  const needersOf = (key: FieldKey) => (MAY_BE_EMPTY_KEYS.includes(key) ? [] : chosen.filter((c) => c.fieldSettings.mandatory.includes(key)));
  /** The line under a field: who must fill it, or what each Channel uses when it's left empty. */
  const forWhom = (key: FieldKey): string | null => {
    const needers = needersOf(key);
    if (needers.length === chosen.length || MAY_BE_EMPTY_KEYS.includes(key)) return null;
    const required = needers.length > 0 ? `Required for ${needers.map((c) => c.label).join(", ")}. ` : "";
    const others = chosen.filter((c) => !needers.includes(c));
    const defaults = others.map((c) => `${c.label}: ${describeDefault(c.fieldSettings.defaults[key])}`).join("; ");
    return `${required}Leave empty for the channel's default (${defaults}).`;
  };
  const errorKey = error?.field?.match(/^fieldsByChannel\.[^.]+\.(.+)$/)?.[1] ?? null;

  async function pickFile(file: File) {
    setMedia(null);
    setUploadError(null);
    setProgress(0);
    try {
      setMedia(await uploadFile(file, setProgress));
    } catch (caught) {
      setUploadError(readFormError(caught).message);
    } finally {
      setProgress(null);
    }
  }

  function toggle(channel: ChannelSummary, isOn: boolean) {
    setChosenIds((ids) => (isOn ? [...ids, channel.id] : ids.filter((id) => id !== channel.id)));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!media) return;
    setError(null);
    setIsPosting(true);
    // Each field was entered once for every chosen Channel: each gets its mandatory fields, and any other
    // field that was filled in, over its own defaults.
    const filled = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== "" && value !== null));
    const fieldsByChannel = Object.fromEntries(chosen.map((c) => [c.id, { ...Object.fromEntries(c.fieldSettings.mandatory.map((key) => [key, values[key] ?? null])), ...filled }]));
    try {
      await callApi("POST /api/posts", { body: { mediaId: media.id, channelIds: chosenIds, fieldsByChannel } });
      void navigate("/posts");
    } catch (caught) {
      setError(readFormError(caught));
      setIsPosting(false);
    }
  }

  return (
    <BackLinkPage to="/posts" label="Posts">
      <PageTitle title="Post a video" lead="Upload a video and post it to one or more channels. Each channel gets its own Post." />
      <form className="flex flex-col gap-5" onSubmit={submit}>
        <Card>
          <h2 className="font-display m-0 text-lg font-bold">1. Video</h2>
          {media ? (
            <div className="flex items-center gap-3">
              <MediaTile media={media} />
              <span className="text-sm">{media.filename}</span>
            </div>
          ) : null}
          {progress !== null ? (
            <label className="flex flex-col gap-1.5 text-sm">
              Uploading… {Math.round(progress * 100)}%
              <progress className="w-full" value={progress} max={1} />
            </label>
          ) : (
            <label className={`${buttonClass()} self-start`}>
              {media ? "Choose another video" : "Choose video"}
              <input
                type="file"
                accept="video/*"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void pickFile(file);
                }}
              />
            </label>
          )}
          {uploadError || error?.field === "mediaId" ? (
            <Notice tone="bad" role="alert">
              {uploadError ?? error?.message}
            </Notice>
          ) : null}
        </Card>

        <Card>
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="font-display mb-1 text-lg font-bold">2. Channels</legend>
            {channels.length === 0 ? (
              <p className="text-muted m-0 text-sm">
                No channels to post to. <Link to="/channels">Connect or resume one</Link>.
              </p>
            ) : null}
            {channels.map((channel) => (
              <label key={channel.id} className={`flex items-center gap-2.5 text-[15px] ${channel.status === "needs_reconnect" ? "text-muted" : ""}`}>
                <input
                  type="checkbox"
                  className="size-5"
                  disabled={channel.status === "needs_reconnect"}
                  checked={chosenIds.includes(channel.id)}
                  onChange={(event) => toggle(channel, event.target.checked)}
                />
                {channel.label}
                {channel.status === "needs_reconnect" ? <span className="text-[13px]">(reconnect it on the Channels page first)</span> : null}
              </label>
            ))}
            {error?.field === "channelIds" ? (
              <Notice tone="bad" role="alert">
                {error.message}
              </Notice>
            ) : null}
          </fieldset>
        </Card>

        {bootstrap.connectors.length > 0 ? (
          <>
            <h2 className="font-display m-0 text-lg font-bold">3. Fields</h2>
            {chosen.length === 0 ? <p className="text-muted m-0 text-sm">Choose channels above to see which fields they require and their defaults.</p> : null}
            {FIELD_KEYS.includes("description") ? (
              <Card>
                <label className="flex flex-col gap-1.5 text-sm font-semibold">
                  Description
                  <textarea
                    className={`${INPUT_CLASS} min-h-28`}
                    value={typeof values.description === "string" ? values.description : ""}
                    aria-invalid={errorKey === "description" ? true : undefined}
                    onChange={(event) => setValues({ ...values, description: event.target.value })}
                  />
                  {errorKey === "description" || forWhom("description") ? (
                    <span className={`${errorKey === "description" ? "text-bad" : "text-muted"} text-[13px] font-normal`}>
                      {errorKey === "description" ? error?.message : forWhom("description")}
                    </span>
                  ) : null}
                </label>
              </Card>
            ) : null}
            {bootstrap.connectors
              // Before any channel is chosen, every Connector's fields show, so the page isn't empty.
              .filter((connector) => chosen.length === 0 || chosen.some((c) => c.connectorId === connector.id))
              .map((connector) => {
                // Every field, none pre-filled (CODING_STANDARDS 5): required when a chosen Channel makes it mandatory,
                // otherwise empty means each Channel's default, which the line under it names.
                const properties = listOptions(connector.optionsSchema)
                  .filter(([key]) => (FIELD_KEYS as readonly string[]).includes(key))
                  .map(([key, { default: _, ...option }]) => [key, { ...option, description: forWhom(key as FieldKey) ?? option.description }]);
                const required = properties.map(([key]) => key as FieldKey).filter((key) => needersOf(key).length > 0);
                const schema: JsonObject = { ...connector.optionsSchema, required, properties: Object.fromEntries(properties) as JsonObject };
                return (
                  <ConnectorOptionsCard
                    key={connector.id}
                    connector={{ ...connector, optionsSchema: schema }}
                    channelLabels={chosen.filter((c) => c.connectorId === connector.id).map((c) => c.label)}
                    values={values as JsonObject}
                    hints={null}
                    errorField={errorKey ? `optionsByConnector.${connector.id}.${errorKey}` : null}
                    errorMessage={error?.message ?? null}
                    onChange={(next) => setValues({ ...(typeof values.description === "string" ? { description: values.description } : {}), ...next })}
                  />
                );
              })}
            {chosen.length > 0 ? (
            <p className="text-muted m-0 text-sm">
              Change a channel's defaults and mandatory fields in its settings:{" "}
              {chosen.map((c, index) => (
                <span key={c.id}>
                  {index > 0 ? ", " : ""}
                  <Link to={`/channels/${c.id}`}>{c.label} settings</Link>
                </span>
              ))}
              .
            </p>
            ) : null}
          </>
        ) : null}

        {error && !errorKey && error.field !== "mediaId" && error.field !== "channelIds" ? (
          <Notice tone="bad" role="alert">
            {error.message}
          </Notice>
        ) : null}
        <div>
          <button type="submit" className={buttonClass("primary")} disabled={!media || chosen.length === 0 || isPosting}>
            {isPosting ? "Posting…" : "Post"}
          </button>
        </div>
      </form>
    </BackLinkPage>
  );
}
