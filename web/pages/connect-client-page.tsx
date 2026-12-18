// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Approving an AI app (an MCP client). /authorize sends the browser here with what the page must
 * show; the decision goes to the Worker, and the browser goes back to the app. Shows what the MCP
 * authorization spec asks for: the app's name, whether that name is verified, where access goes, and
 * a warning when that's an app on this computer.
 */
import { useState } from "react";
import { useSearchParams } from "react-router";
import { callApi, readFormError } from "../api";
import { buttonClass, Card, Notice, PageTitle } from "../components/ui";
import { useBootstrap } from "../session";

/** What /authorize put in the URL. Every string came from the app asking: shown as text only. */
interface ClientShown {
  clientName: string;
  clientDomain: string | null;
  redirectHost: string;
  isLoopback: boolean;
}

function readClient(encoded: string | null): ClientShown | null {
  if (!encoded) return null;
  try {
    const json = new TextDecoder().decode(Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
    const value = JSON.parse(json) as ClientShown;
    return typeof value.clientName === "string" && typeof value.redirectHost === "string" ? value : null;
  } catch {
    return null;
  }
}

/** The approval page. */
export function ConnectClientPage() {
  const { bootstrap } = useBootstrap();
  const [params] = useSearchParams();
  const handle = params.get("handle");
  const client = readClient(params.get("client"));
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  async function decide(decision: "approve" | "deny") {
    if (!handle) return;
    setIsBusy(true);
    setError(null);
    try {
      const { redirectTo } = await callApi("POST /api/mcp-consent", { body: { handle, decision } });
      window.location.assign(redirectTo);
    } catch (caught) {
      setError(readFormError(caught).message);
      setIsBusy(false);
    }
  }

  if (!handle || !client) {
    return (
      <div className="mx-auto w-full max-w-[560px] px-6 pt-8 pb-14">
        <PageTitle title="Connect an AI app" />
        <Notice tone="bad">This link is incomplete. Start connecting again from your AI app.</Notice>
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-[560px] px-6 pt-8 pb-14">
      <PageTitle title={`Allow ${client.clientName} to use yt-mcp?`} />
      <Card>
        <p className="m-0 text-[15px]">
          {client.clientDomain ? (
            <>
              Published by <b>{client.clientDomain}</b>.
            </>
          ) : (
            <>This app registered itself, so its name isn't verified.</>
          )}{" "}
          Access will be sent to <b>{client.redirectHost}</b>.
        </p>
        {client.isLoopback ? (
          <Notice tone="warn">This sends access to an app on your computer. Continue only if you just started connecting from it.</Notice>
        ) : null}
        <p className="text-muted m-0 text-sm">
          It will be able to see your accounts and posts, and create, change, delete and retry posts as <b>{bootstrap.user.email}</b>. You can revoke it any time in Settings.
        </p>
        {error ? (
          <Notice tone="bad" role="alert">
            {error}
          </Notice>
        ) : null}
        <div className="flex flex-wrap gap-2.5">
          <button type="button" className={buttonClass("primary")} disabled={isBusy} onClick={() => void decide("approve")}>
            Allow
          </button>
          <button type="button" className={buttonClass()} disabled={isBusy} onClick={() => void decide("deny")}>
            Deny
          </button>
        </div>
      </Card>
    </div>
  );
}
