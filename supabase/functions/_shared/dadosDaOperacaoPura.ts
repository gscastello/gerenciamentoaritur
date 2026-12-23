// Dados do pedido guardados na operação do atendente (database/236, #841) e a decisão de retomá-la. PURO.
// Os dados vêm dos args FINAIS da criação (telefone já normalizado, preço calculado pelo servidor). Na retomada o preço guardado
// NUNCA é usado: a proposta nova recalcula pela tabela e valida tudo de novo (validarCriacao). Nada daqui vai para log ou evento.

const TEXTO = 200;
const txt = (v: unknown, max = TEXTO): string | null => {
  const s = typeof v === "string" ? v.trim().slice(0, max) : "";
  return s || null;
};

/** args de createReservation (p_*) -> `dados` de bot_operacoes. Só as chaves aceitas pela fn_operacao_dados_limpos (236). */
export function dadosDaCriacao(args: Record<string, unknown>): Record<string, unknown> {
  const q = Number(args.p_quantity ?? 1);
  const preco = Number(args.p_unit_price);
  const d: Record<string, unknown> = {
    v: 1,
    nome: txt(args.p_customer_name, 80),
    telefone: txt(args.p_customer_phone, 20),
    tipo: args.p_type === "encomenda" ? "encomenda" : "passagem",
    data: txt(args.p_trip_date, 10),
    sentido: args.p_direction === "ida" || args.p_direction === "volta" ? args.p_direction : null,
    ponto: txt(args.p_route_point_code, 40),
    quantidade: Number.isInteger(q) && q >= 1 && q <= 31 ? q : 1,
    bairro: txt(args.p_pickup_neighborhood, 80),
    rua: txt(args.p_street),
    referencia: txt(args.p_reference_point),
    embarque: txt(args.p_pickup_detail),
    desembarque: txt(args.p_dropoff_location, 120),
    area_desembarque: txt(args.p_dropoff_area, 80),
    pagamento: txt(args.p_payment_method, 20),
    // informativo (o que o servidor calculou na hora); a retomada recalcula
    valor_unitario_oficial: Number.isFinite(preco) && preco > 0 ? preco : null,
  };
  return Object.fromEntries(Object.entries(d).filter(([, v]) => v != null));
}

/** `dados` -> entrada de validarCriacao. Sem valor_dito: o preço vem só da tabela. */
export function entradaDeCriacao(dados: Record<string, unknown>): Record<string, unknown> {
  return {
    data: dados.data,
    sentido: dados.sentido,
    nome: dados.nome,
    telefone: dados.telefone,
    tipo_reserva: dados.tipo,
    ponto: dados.ponto,
    quantidade: dados.quantidade,
    bairro: dados.bairro,
    embarque: dados.embarque ?? dados.rua,
    desembarque: dados.desembarque,
    pagamento: dados.pagamento,
  };
}

export type LeituraDaOperacao =
  | { ok: false; motivo: string; estado?: string }
  | { ok: true; operacao_id: string; chave: string; estado: string; reservation_id: string | null; dados: Record<string, unknown> | null };

const MOTIVOS: Record<string, string> = {
  PAPEL: "Só admin e atendente retomam operação.",
  NAO_ACHOU: "Operação não encontrada.",
  NAO_RETOMAVEL: "Só se retoma a criação de reserva feita pelo atendente.",
};

export type Avaliada = { ok: true; dados: Record<string, unknown>; aviso: string | null } | { ok: false; erro: string };

export function avaliarRetomadaDeOperacao(o: { leitura: LeituraDaOperacao | null; reservaAtiva: boolean; jaRetomada: boolean }): Avaliada {
  const l = o.leitura;
  if (!l) return { ok: false, erro: "Não consegui ler a operação." };
  if (!l.ok) {
    return { ok: false, erro: l.motivo === "ESTADO" ? `A operação está "${l.estado ?? "?"}": só se retoma a que falhou, ficou pela metade ou foi interrompida.` : MOTIVOS[l.motivo] ?? "Operação não retomável." };
  }
  if (!l.dados || typeof l.dados !== "object") {
    return { ok: false, erro: "Essa operação não guardou os dados do pedido: fica como pendência para a equipe refazer pela Agenda." };
  }
  if (o.reservaAtiva) return { ok: false, erro: "A reserva dessa operação já existe e está ativa: nada a retomar." };
  if (o.jaRetomada) return { ok: false, erro: "Essa operação já foi retomada (há uma proposta nova esperando ou já concluída)." };
  return {
    ok: true,
    dados: l.dados,
    aviso: l.estado === "parcialmente_concluida" ? "A tentativa anterior terminou pela metade: confira a reserva na Agenda antes de confirmar." : null,
  };
}

/** Resumo do cartão (duas linhas "Rótulo: valor" antes do resumo estruturado, como em resumoDaRetomada). */
export function resumoDaRetomadaDeOperacao(operacaoId: string, aviso: string | null, resumo: string): string {
  return [`Retomada: da operação do atendente ${operacaoId.slice(0, 8)} que não terminou`, ...(aviso ? [`Aviso: ${aviso}`] : []), resumo].join("\n");
}
