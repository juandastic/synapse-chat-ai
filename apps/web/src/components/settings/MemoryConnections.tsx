import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery } from "convex/react";
import { api } from "@synapse/backend/api";
import { Button } from "../ui/button";
import { toast } from "sonner";

const endpoint =
  (
    import.meta.env.VITE_CONVEX_SITE_URL ||
    import.meta.env.VITE_CONVEX_URL.replace(".convex.cloud", ".convex.site")
  ).replace(/\/$/, "") + "/mcp";
export function permission(scope: string, es: boolean) {
  if (scope === "memory:read")
    return es
      ? "Leer tu memoria y buscar en conversaciones anteriores"
      : "Read your memory and search past conversations";
  if (scope === "memory:write")
    return es
      ? "Guardar recuerdos y consultar el estado de sus envíos"
      : "Save memories and check submission status";
  return scope;
}

export function MemoryConnections() {
  const es = useTranslation().i18n.language.startsWith("es");
  const connections = useQuery(api.mcp.listConnections, {});
  const revoke = useMutation(api.mcp.revokeConnection);
  const [busy, setBusy] = useState("");
  async function disconnect(id: string) {
    setBusy(id);
    try {
      await revoke({ id });
      toast.success(es ? "Conexión revocada" : "Access revoked");
    } catch {
      toast.error(
        es ? "No se pudo revocar el acceso" : "Could not revoke access",
      );
    } finally {
      setBusy("");
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(endpoint);
      toast.success(es ? "URL copiada" : "URL copied");
    } catch {
      toast.error(es ? "Selecciona y copia la URL" : "Select and copy the URL");
    }
  }
  return (
    <section className="mt-6 rounded-2xl border border-border/50 bg-card p-5">
      <h2 className="font-semibold">
        {es ? "Aplicaciones conectadas" : "Connected apps"}
      </h2>
      <p className="my-3 text-sm text-muted-foreground">
        {es
          ? "Agrega esta URL en tu cliente MCP y autoriza el acceso con tu cuenta de Synapse."
          : "Add this URL to your MCP client and authorize access with your Synapse account."}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <code className="select-all break-all text-sm">{endpoint}</code>
        <Button size="sm" variant="outline" onClick={copy}>
          {es ? "Copiar URL" : "Copy URL"}
        </Button>
      </div>
      {connections?.length === 0 && (
        <p className="mt-4 text-sm text-muted-foreground">
          {es ? "Sin conexiones activas" : "No active connections"}
        </p>
      )}
      {connections?.map((c) => (
        <div
          key={c.id}
          className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-sm"
        >
          <div className="min-w-0 break-words">
            <strong dir="auto">{c.name}</strong> ·{" "}
            {new Date(c.createdAt).toLocaleDateString()}
            <ul>
              {c.scopes.map((scope) => (
                <li key={scope}>{permission(scope, es)}</li>
              ))}
            </ul>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy}
            onClick={() => disconnect(c.id)}
          >
            {es ? "Revocar acceso" : "Revoke access"}
          </Button>
        </div>
      ))}
    </section>
  );
}
