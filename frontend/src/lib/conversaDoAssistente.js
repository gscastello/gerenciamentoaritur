// Conversa do assistente na sessão do navegador, separada por usuário: quem entra depois no mesmo
// aparelho nunca vê (nem manda ao modelo) a conversa de quem saiu.

const PREFIXO = "assistente.conversa.v1";

const chaveDe = (uid) => (uid ? `${PREFIXO}:${uid}` : null);

/** Lê a conversa do usuário. A chave antiga (sem uid) é apagada e nunca carregada. */
export function lerConversa(uid) {
  const chave = chaveDe(uid);
  try {
    window.sessionStorage.removeItem(PREFIXO);
    const bruto = chave ? window.sessionStorage.getItem(chave) : null;
    const lista = bruto ? JSON.parse(bruto) : [];
    return Array.isArray(lista) ? lista : [];
  } catch {
    return [];
  }
}

export function gravarConversa(uid, lista) {
  const chave = chaveDe(uid);
  if (!chave) return;
  try {
    window.sessionStorage.setItem(chave, JSON.stringify(lista.slice(-60)));
  } catch {
    /* sessão cheia ou bloqueada: a conversa só não sobrevive à troca de aba */
  }
}

/** Sair da conta: apaga a conversa e os cartões de todos os usuários deste navegador. */
export function apagarConversas() {
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
      const k = window.sessionStorage.key(i);
      if (k?.startsWith(PREFIXO)) window.sessionStorage.removeItem(k);
    }
  } catch {
    /* sessionStorage indisponível */
  }
}
