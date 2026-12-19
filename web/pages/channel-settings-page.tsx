// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** One Channel's settings: pause, and which post fields the AI must send (Field settings) with defaults for the rest. */
import { useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { FIELD_KEYS, type FieldKey, type FieldSettings, type JsonObject } from "../../shared/domain";
import { callApi, readFormError, type FormError } from "../api";
import { BackLinkPage } from "../components/back-link-page";
import { ConnectorOptionsCard, listOptions } from "../components/connector-options";
import { INPUT_CLASS } from "../components/field-input";
import { buttonClass, Card, Notice, PageTitle, Pill } from "../components/ui";
import { useBootstrap } from "../session";

/** Fields that never take a default. */
const NO_DEFAULT: readonly FieldKey[] = ["title", "publishAt", "thumbnailMediaId"];

export function ChannelSettingsPage() {
  const { channelId } = useParams();
  const { bootstrap, reloadBootstrap } = useBootstrap();
  const channel = bootstrap.channels.find((c) => c.id === channelId);
  const connector = bootstrap.connectors.find((c) => c.id === channel?.connectorId);
  const [settings, setSettings] = useState<FieldSettings | null>(channel?.fieldSettings ?? null);
  const [error, setError] = useState<FormError | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  if (!channel || !connector || !settings) {
    return (
      <BackLinkPage to="/channels" label="Channels">
        <Notice tone="bad">No such channel.</Notice>
      </BackLinkPage>
    );
  }
  const schemaOf = (key: FieldKey) => (connector.optionsSchema.properties as Record<string, { title?: string } | undefined>)[key];
  const titleOf = (key: FieldKey) => (key === "description" ? "Description" : (schemaOf(key)?.title ?? key));
  const isMandatory = (key: FieldKey) => settings.mandatory.includes(key);
  // The defaults card shows the options that aren't mandatory and can take one, all optional here.
  const defaultsSchema: JsonObject = {
    ...connector.optionsSchema,
    required: [],
    properties: Object.fromEntries(listOptions(connector.optionsSchema).filter(([key]) => !isMandatory(key as FieldKey) && !NO_DEFAULT.includes(key as FieldKey))) as JsonObject,
  };
  const errorAt = (field: string) => (error?.field === field ? error.message : null);

  function toggleMandatory(key: FieldKey, isOn: boolean) {
    const mandatory = FIELD_KEYS.filter((k) => (k === key ? isOn : isMandatory(k)));
    setSettings({ mandatory, defaults: settings!.defaults });
  }

  async function save(changes: { isPaused?: boolean; fieldSettings?: FieldSettings }) {
    setError(null);
    try {
      await callApi("PATCH /api/channels/:channelId", { params: { channelId: channel!.id }, body: changes });
      setSavedAt(Date.now());
      reloadBootstrap();
    } catch (caught) {
      setError(readFormError(caught));
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void save({ fieldSettings: settings! });
  }

  return (
    <BackLinkPage to="/channels" label="Channels">
      <PageTitle title={`${channel.label} settings`} lead="What the AI sees of this channel, and what it must send to post to it." />
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-[1_1_320px] flex-col gap-1">
            <h2 className="font-display m-0 text-lg font-bold">
              {channel.isPaused ? <Pill tone="warn">Paused</Pill> : <Pill tone="ok">Visible to the AI</Pill>}
            </h2>
            <span className="text-muted text-sm">
              {channel.isPaused
                ? "The AI can't see this channel: it isn't listed, can't be posted to, and its posts aren't listed. You still can, here."
                : "The AI can list this channel, post to it and see its posts."}
            </span>
          </div>
          <button type="button" className={buttonClass(channel.isPaused ? "primary" : "secondary")} onClick={() => void save({ isPaused: !channel.isPaused })}>
            {channel.isPaused ? "Resume" : "Pause"}
          </button>
        </div>
      </Card>
      <form className="flex flex-col gap-5" onSubmit={submit}>
        <Card>
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="font-display mb-1 text-lg font-bold">Mandatory fields</legend>
            <p className="text-muted m-0 text-sm">The AI must send these for every post. The rest take the defaults below.</p>
            {errorAt("fieldSettings.mandatory") ? (
              <Notice tone="bad" role="alert">
                {errorAt("fieldSettings.mandatory")}
              </Notice>
            ) : null}
            {FIELD_KEYS.map((key) => (
              <label key={key} className="flex items-center gap-2.5 text-[15px]">
                <input type="checkbox" className="size-5" checked={isMandatory(key)} disabled={key === "title"} onChange={(event) => toggleMandatory(key, event.target.checked)} />
                {titleOf(key)}
                {key === "title" ? <span className="text-muted text-[13px]">(always)</span> : null}
              </label>
            ))}
          </fieldset>
        </Card>
        {isMandatory("description") ? null : (
          <Card>
            <label className="flex flex-col gap-1.5 text-sm font-semibold">
              Default description
              <textarea
                className={`${INPUT_CLASS} min-h-28`}
                value={typeof settings.defaults.description === "string" ? settings.defaults.description : ""}
                aria-invalid={errorAt("fieldSettings.defaults.description") ? true : undefined}
                onChange={(event) => setSettings({ ...settings, defaults: { ...settings.defaults, description: event.target.value } })}
              />
              <span className={`${errorAt("fieldSettings.defaults.description") ? "text-bad" : "text-muted"} text-[13px] font-normal`}>
                {errorAt("fieldSettings.defaults.description") ?? "Empty leaves the description blank."}
              </span>
            </label>
          </Card>
        )}
        <ConnectorOptionsCard
          connector={{ ...connector, optionsSchema: defaultsSchema }}
          channelLabels={["defaults"]}
          values={settings.defaults as JsonObject}
          hints={null}
          errorField={error?.field?.startsWith("fieldSettings.defaults.") ? `optionsByConnector.${connector.id}.${error.field.slice("fieldSettings.defaults.".length)}` : null}
          errorMessage={error?.message ?? null}
          onChange={(values) => setSettings({ ...settings, defaults: { ...(typeof settings.defaults.description === "string" ? { description: settings.defaults.description } : {}), ...values } })}
        />
        {error && !error.field?.startsWith("fieldSettings.") ? (
          <Notice tone="bad" role="alert">
            {error.message}
          </Notice>
        ) : null}
        <div className="flex items-center gap-3">
          <button type="submit" className={buttonClass("primary")}>
            Save fields
          </button>
          {savedAt && !error ? <span role="status" className="text-muted text-sm">Saved.</span> : null}
        </div>
      </form>
    </BackLinkPage>
  );
}
