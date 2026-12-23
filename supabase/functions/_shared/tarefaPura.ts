// Livro-razão das tarefas da máquina (database/162) — PURO, sem rede. Espelha o gatilho do banco.

export const TIPOS_DE_TAREFA = [
  "lembrete_rodada", "sentinela_rodada", "revisor_rodada", "reconciliar_operacao", "mensagem_parada", "rotina_sem_rodar", "auditor", "comunicacao",
] as const;
export type TipoDeTarefa = (typeof TIPOS_DE_TAREFA)[number];

export const ESTADOS_DA_TAREFA = ["pendente", "em_execucao", "concluida", "falhou", "aguardando_humano", "cancelada"] as const;
export type EstadoDaTarefa = (typeof ESTADOS_DA_TAREFA)[number];

const PERMITIDAS: Record<EstadoDaTarefa, readonly EstadoDaTarefa[]> = {
  pendente: ["em_execucao", "cancelada"],
  em_execucao: ["concluida", "falhou", "aguardando_humano"],
  falhou: ["em_execucao", "aguardando_humano"],
  aguardando_humano: ["concluida", "cancelada"],
  concluida: [],
  cancelada: [],
};

export type ContextoDaTransicao = { tentativas: number; max: number; agora: Date; proximaEm?: Date | null };

/** falhou -> em_execucao só com tentativa sobrando e passado o tempo de espera (backoff). */
export function podeTransicionar(de: EstadoDaTarefa, para: EstadoDaTarefa, ctx: ContextoDaTransicao): boolean {
  if (!PERMITIDAS[de]?.includes(para)) return false;
  if (de === "falhou" && para === "em_execucao") {
    return ctx.tentativas < ctx.max && (!ctx.proximaEm || ctx.agora.getTime() >= ctx.proximaEm.getTime());
  }
  return true;
}

/** Espera de 2^n minutos depois da n-ésima tentativa, no máximo 60. */
export function proximaTentativa(tentativas: number, agora: Date): Date {
  const minutos = Math.min(2 ** Math.max(tentativas, 0), 60);
  return new Date(agora.getTime() + minutos * 60_000);
}

export type Classificacao = { recuperavel: boolean; gravidade: "baixa" | "media" | "alta" };

/** Rede, tempo esgotado e 5xx tentam de novo; 4xx e validação vão para a equipe; o que não se reconhece tenta de novo. */
export function classificar(erro: unknown): Classificacao {
  const status = typeof erro === "object" && erro !== null ? Number((erro as { status?: unknown }).status) : NaN;
  const texto = String(erro instanceof Error ? erro.message : typeof erro === "object" && erro !== null && "message" in erro ? (erro as { message: unknown }).message : erro ?? "").toLowerCase();
  const comStatus = Number.isFinite(status) ? status : Number(/\b(?:status|http)\D{0,3}([45]\d\d)\b/.exec(texto)?.[1] ?? NaN);
  if (comStatus === 408 || comStatus === 429 || (comStatus >= 500 && comStatus < 600)) return { recuperavel: true, gravidade: "media" };
  if (comStatus >= 400 && comStatus < 500) return { recuperavel: false, gravidade: "alta" };
  if (/timeout|timed out|network|fetch failed|econn|etimedout|enotfound|socket|rede|temporar/.test(texto)) return { recuperavel: true, gravidade: "media" };
  if (/validation|validaç|invalid|inválid|violates|check constraint|permission|unauthorized|forbidden|not found|42501|23514|23505/.test(texto)) return { recuperavel: false, gravidade: "alta" };
  return { recuperavel: true, gravidade: "media" };
}

/** `${tipo}:${YYYY-MM-DD}T${HH:MM}` na hora de São Luís, cortado em blocos de 5 minutos. */
export function chaveDaRodada(tipo: TipoDeTarefa, agora: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Fortaleza", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(agora).map((x) => [x.type, x.value]),
  );
  const minuto = String(Math.floor(Number(p.minute) / 5) * 5).padStart(2, "0");
  return `${tipo}:${p.year}-${p.month}-${p.day}T${p.hour}:${minuto}`;
}

/** Erro curto para o livro-razão: sem e-mail, sem sequência de 8+ dígitos (telefone, id), no máximo 200 caracteres. */
export function erroCurto(erro: unknown): string {
  const texto = String(erro instanceof Error ? erro.message : typeof erro === "object" && erro !== null && "message" in erro ? (erro as { message: unknown }).message : erro ?? "");
  return texto
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]")
    .replace(/\+?\d[\d\s().-]{6,}\d/g, (m) => (m.replace(/\D/g, "").length >= 8 ? "[número]" : m))
    .slice(0, 200);
}

/** Chave da tarefa de comunicação: uma por mensagem do cliente (só ids, nunca telefone nem texto). */
export const chaveDaComunicacao = (conversationId: string, mensagemId: string): string => `op:${conversationId}:${mensagemId}`;
