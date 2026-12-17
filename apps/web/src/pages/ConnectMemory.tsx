import { SignIn, SignedIn, SignedOut, useUser } from "@clerk/clerk-react";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { api } from "@synapse/backend/api";
import { Button } from "../components/ui/button";
import { permission } from "../components/settings/MemoryConnections";

export function ConnectMemory() {
  const [params] = useSearchParams();
  const requestId = params.get("request");
  const es = useTranslation().i18n.language.startsWith("es");
  if (window.top !== window.self) return null;
  return (
    <main className="grid h-full place-items-center overflow-y-auto p-5">
      <SignedOut>
        <SignIn
          routing="hash"
          forceRedirectUrl={window.location.href}
          signUpForceRedirectUrl={window.location.href}
        />
      </SignedOut>
      <SignedIn>
        <section className="w-full max-w-lg space-y-5 rounded-2xl border bg-card p-6 shadow-sm">
          <p className="text-sm font-semibold text-primary">Synapse · MCP</p>
          {requestId ? (
            <Approval key={requestId} requestId={requestId} es={es} />
          ) : (
            <a href="/settings/account">
              {es ? "Ver aplicaciones conectadas" : "View connected apps"}
            </a>
          )}
        </section>
      </SignedIn>
    </main>
  );
}

function Approval({ requestId, es }: { requestId: string; es: boolean }) {
  const { user } = useUser();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const request = useQuery(api.mcp.getAuthRequest, { requestId });
  const owner = useQuery(api.users.me, isAuthenticated ? {} : "skip");
  const demo = useQuery(
    api.demo.isDemoUserQuery,
    isAuthenticated ? {} : "skip",
  );
  const authorize = useAction(api.mcp.authorize);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [write, setWrite] = useState(false);
  async function decide(approve: boolean) {
    setBusy(true);
    setError(false);
    try {
      const { redirectUrl } = await authorize({ requestId, approve });
      if (!redirectUrl) throw new Error();
      window.location.assign(redirectUrl);
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  if (
    busy ||
    isLoading ||
    request === undefined ||
    (isAuthenticated && (owner === undefined || demo === undefined))
  )
    return <p>{es ? "Conectando…" : "Connecting…"}</p>;
  if (!isAuthenticated || !owner || demo)
    return (
      <a href="/">
        {es
          ? "Abre Synapse con tu cuenta personal y vuelve a iniciar la conexión."
          : "Open Synapse with your personal account and restart the connection."}
      </a>
    );
  if (!request || request.status !== "pending" || !request.redirectUri)
    return (
      <p>
        {es
          ? "Esta solicitud ya no está disponible. Inicia otra desde tu aplicación."
          : "Request unavailable. Start again from your app."}
      </p>
    );
  const writes = request.scopes.some((s) => s.name === "memory:write");
  return (
    <>
      <h1 className="text-xl font-semibold">
        {es ? "¿Permitir acceso a tu memoria?" : "Allow access to your memory?"}
      </h1>
      <p className="break-all text-sm">
        {user?.primaryEmailAddress?.emailAddress ?? owner.name}
      </p>
      <div className="space-y-1 rounded-xl bg-muted p-4 text-sm">
        <strong dir="auto" className="break-all">
          {request.clientName}
        </strong>
        <p>
          {es
            ? "Nombre sin verificar. Comprueba la dirección de retorno antes de autorizar."
            : "Unverified name. Check the return address before approving."}
        </p>
        <code dir="ltr" className="block break-all">
          {request.redirectUri}
        </code>
      </div>
      <ul className="list-disc space-y-2 pl-5 text-sm">
        {request.scopes.map((s) => (
          <li key={s.name}>{permission(s.name, es)}</li>
        ))}
      </ul>
      {writes && (
        <label className="flex items-start gap-3 text-sm">
          <input
            className="mt-1"
            type="checkbox"
            checked={write}
            onChange={(e) => setWrite(e.target.checked)}
          />
          {es
            ? "Entiendo que esta aplicación podrá guardar información en mi memoria."
            : "I understand this app will be able to save information to my memory."}
        </label>
      )}
      <p className="text-sm text-muted-foreground">
        {es
          ? "Puedes revocar el acceso en Cuenta. La aplicación puede conservar los datos que ya leyó."
          : "Revoke access in Account. The app may keep data it already read."}
      </p>
      {error && (
        <p role="alert">
          {es
            ? "No se pudo completar la solicitud. Vuelve a intentarlo."
            : "Could not complete the request. Please try again."}
        </p>
      )}
      <div className="flex justify-end gap-3">
        <Button variant="outline" onClick={() => decide(false)}>
          {es ? "Denegar" : "Deny"}
        </Button>
        <Button disabled={writes && !write} onClick={() => decide(true)}>
          {es ? "Autorizar" : "Allow"}
        </Button>
      </div>
    </>
  );
}
