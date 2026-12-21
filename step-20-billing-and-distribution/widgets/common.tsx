import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { App } from "@modelcontextprotocol/ext-apps/react";
import { useEffect, useState } from "react";
import css from "./styles.css";

/** What a widget needs from the host: the connected app, and the latest tool result and input. */
export function useWidget<T>(name: string) {
  const [data, setData] = useState<T | null>(null);
  const [input, setInput] = useState<Record<string, unknown>>({});
  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "0.1.0" },
    capabilities: {},
    onAppCreated: (created: App) => {
      created.ontoolinput = (p) => setInput((p.arguments ?? {}) as Record<string, unknown>);
      created.ontoolresult = (r) => {
        if (r.structuredContent) setData(r.structuredContent as T);
      };
    },
  });
  useHostStyles(app, app?.getHostContext());
  useEffect(() => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
  }, []);
  return { app, isConnected, error, data, setData, input };
}

export const pkr = (n: number) => `PKR ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export function Status({ error, isConnected, hasData }: { error: Error | null; isConnected: boolean; hasData: boolean }) {
  if (error) return <div className="err" role="alert">Could not connect to the chat: {error.message}</div>;
  if (!isConnected || !hasData) return <div className="empty">Loading…</div>;
  return null;
}
