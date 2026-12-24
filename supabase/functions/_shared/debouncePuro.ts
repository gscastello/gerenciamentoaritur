// Agrupamento de mensagens seguidas (§3.8 do prompt mestre, #841). Regra pura; o sono e a leitura da conversa ficam no agente.
// Cada mensagem espera a janela e, se chegou outra mais nova, cede a ela (a espera recomeça na nova); só a última responde.

export const JANELA_PADRAO_MS = 5000;
const JANELA_MAX_MS = 60_000;

/** Lê BOT_ESPERA_MS; vazio, inválido ou fora de 0–60 s volta ao padrão de sempre (5 s). */
export function janelaDaEspera(valor: string | undefined | null, padrao = JANELA_PADRAO_MS): number {
  if (valor == null || String(valor).trim() === "") return padrao;
  const n = Number(valor);
  return Number.isFinite(n) && n >= 0 && n <= JANELA_MAX_MS ? n : padrao;
}

/** Teto da espera acumulada = fator × janela. Fator vazio/0/inválido = sem teto (comportamento de hoje). */
export function tetoDaEspera(janelaMs: number, fator: string | undefined | null): number {
  const f = Number(fator);
  return Number.isFinite(f) && f >= 1 ? janelaMs * f : Number.POSITIVE_INFINITY;
}

/** Instante (ms) da primeira mensagem do cliente da sequência final sem resposta; null se a última não é do cliente. */
export function primeiraPendenteMs(historico: { quem: string; em?: string }[]): number | null {
  let t: number | null = null;
  for (let i = historico.length - 1; i >= 0 && historico[i].quem === "cliente"; i--) {
    const ms = Date.parse(historico[i].em ?? "");
    if (Number.isFinite(ms)) t = ms;
  }
  return t;
}

/** Cede à mensagem mais nova, a menos que o teto da espera acumulada já tenha estourado. */
export function deveCeder(o: { chegouMaisNova: boolean; agoraMs: number; primeiraPendenteMs: number | null; tetoMs: number }): boolean {
  if (!o.chegouMaisNova) return false;
  if (o.primeiraPendenteMs == null || !Number.isFinite(o.tetoMs)) return true;
  return o.agoraMs - o.primeiraPendenteMs < o.tetoMs;
}

// Trava por conversa (database/234, docs/arion-evolucao/teto-agrupamento.md): só com o teto ligado. Quem passou do teto
// responde com a trava; a mensagem que chegou no meio espera a trava soltar e relê a conversa (se o bot já respondeu
// depois dela, fica calada pela regra de sempre: a última fala não é do cliente).
/** Prazo da trava: processador que morre solta sozinho. */
export const TRAVA_TTL_SEG = 120;
/** Quem espera desiste depois do prazo da trava e uma folga (a trava de quem morreu já expirou antes disso). */
export const TRAVA_ESPERA_MAX_MS = (TRAVA_TTL_SEG + 10) * 1000;
export const donoDaTrava = (mensagemId: number) => `msg:${mensagemId}`;

/** pegou null = RPC falhou (migração não aplicada, rede): segue sem trava, cedendo como antes do teto. */
export function passoDaTrava(o: { pegou: boolean | null; esperadoMs: number }): "responder" | "esperar" | "sem_trava" | "desistir" {
  if (o.pegou === null) return "sem_trava";
  if (o.pegou) return "responder";
  return o.esperadoMs < TRAVA_ESPERA_MAX_MS ? "esperar" : "desistir";
}
