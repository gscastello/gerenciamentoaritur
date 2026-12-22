// Contrato entre a interface, o roteador e os dois motores (Arion e Assistente) — prompt mestre seção 4.2. PURO.
// Não cria máquina de estados nova: só traduz os estados que já existem no banco para um vocabulário único.

export type Fonte = "web" | "voz" | "whatsapp";
export type Motor = "arion" | "assistente";
export type EstadoPadrao =
  | "received" | "interpreting" | "awaiting_confirmation" | "authorized" | "executing" | "completed"
  | "partially_completed" | "failed" | "cancelled" | "expired" | "requires_human";

export type PedidoAoMotor = {
  request_id: string;
  correlation_id: string;
  conversation_id: string | null;
  user_id: string;
  source: Fonte;
  intent: string;
  target_engine: Motor;
  operation_type: string;
  payload: Record<string, unknown>;
  proposal_id: string | null;
};

export type RespostaDoMotor = {
  request_id: string;
  correlation_id: string;
  proposal_id: string | null;
  status: EstadoPadrao;
  result: Record<string, unknown> | null;
  error: { codigo: string; mensagem: string } | null;
};

export type OrigemDoEstado = "proposta" | "operacao" | "tarefa";

// received/interpreting só existem na resposta em andamento: nenhum estado do banco vira um deles.
const MAPA: Record<OrigemDoEstado, Record<string, EstadoPadrao>> = {
  proposta: {
    aguardando: "awaiting_confirmation",
    recusada: "cancelled",
    substituida: "cancelled",
    expirada: "expired",
    concluida: "completed",
    falhou: "failed",
  },
  operacao: {
    autorizada: "authorized",
    em_execucao: "executing",
    concluida: "completed",
    parcialmente_concluida: "partially_completed",
    falhou: "failed",
    interrompida: "requires_human",
  },
  tarefa: {
    pendente: "authorized",
    em_execucao: "executing",
    concluida: "completed",
    falhou: "failed",
    aguardando_humano: "requires_human",
    cancelada: "cancelled",
  },
};

/** Estado do banco -> estado padrão. Valor que o banco não conhece lança: melhor falhar alto do que mostrar estado inventado. */
export function estadoPadrao(origem: OrigemDoEstado, estado: string): EstadoPadrao {
  const e = MAPA[origem]?.[estado];
  if (!e) throw new Error(`estado desconhecido (${origem}): ${estado}`);
  return e;
}
