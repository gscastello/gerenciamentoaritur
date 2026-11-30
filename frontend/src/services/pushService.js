// src/services/pushService.js
//
// Notificações no celular (issue #570 — database/145-notificacoes-no-celular.sql):
// ligar/desligar este aparelho (Web Push) e as escolhas do admin de quem recebe cada tipo.

import { ServiceError, supabase } from "../lib/supabaseClient";

// shortcut: chave pública VAPID fixa no código (não é segredo); se trocar o par, mudar aqui e
// nos secrets da função notificar-celular.
const VAPID_PUBLIC_KEY =
  "BM1tn9P1gn8pEnS5Gq9I0lxTqVn7sWjMWtsmS_zhUz-DK8pdt9cKhto31-QteeCzxls2BApE6f5uAcJky0nMZtI";

function chaveEmBytes(base64url) {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function rpc(nome, args, falha) {
  const { data, error } = await supabase.rpc(nome, args);
  if (error) throw new ServiceError(`${nome}: ${error.message}`, { cause: error, retryable: true });
  if (data && data.success === false) {
    throw new ServiceError(data.message || falha, { retryable: false });
  }
  return data;
}

/** O navegador sabe receber notificação com o app fechado? (iPhone: só com o app na tela inicial) */
function celularSuportaAvisos() {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

async function inscricaoAtual() {
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

export const pushService = {
  /** 'sem_suporte' | 'bloqueado' | 'ligado' | 'desligado' */
  async estadoDoAparelho() {
    if (!celularSuportaAvisos()) return "sem_suporte";
    if (Notification.permission === "denied") return "bloqueado";
    const sub = await inscricaoAtual();
    return sub && Notification.permission === "granted" ? "ligado" : "desligado";
  },

  async ligarAparelho() {
    if (!celularSuportaAvisos()) {
      throw new ServiceError("Este navegador não recebe notificações.", { retryable: false });
    }
    const permissao = await Notification.requestPermission();
    if (permissao !== "granted") {
      throw new ServiceError("Permita as notificações para o app nas configurações do celular.", {
        retryable: false,
      });
    }
    const reg = await navigator.serviceWorker.ready;
    const sub =
      (await reg.pushManager.getSubscription()) ||
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: chaveEmBytes(VAPID_PUBLIC_KEY),
      }));
    const { endpoint, keys } = sub.toJSON();
    await rpc(
      "rpc_ligar_aparelho",
      { p_endpoint: endpoint, p_p256dh: keys?.p256dh, p_auth: keys?.auth },
      "Não foi possível ligar as notificações.",
    );
  },

  async desligarAparelho() {
    const sub = await inscricaoAtual();
    if (!sub) return;
    await rpc(
      "rpc_desligar_aparelho",
      { p_endpoint: sub.endpoint },
      "Não foi possível desligar as notificações.",
    );
    await sub.unsubscribe();
  },

  /** Escolhas gravadas (sem linha = recebe). Admin vê todas. */
  async listarPreferencias() {
    const { data, error } = await supabase.from("push_preferencias").select("user_id, kind, ativo");
    if (error) {
      throw new ServiceError(`listarPreferencias: ${error.message}`, {
        cause: error,
        retryable: true,
      });
    }
    return data ?? [];
  },

  async definirPreferencia(userId, kind, ativo) {
    await rpc(
      "rpc_definir_aviso_no_celular",
      { p_user: userId, p_kind: kind, p_ativo: ativo },
      "Não foi possível salvar.",
    );
  },
};
