// Passo 1.5 (#841): montagem pura dos argumentos de uma proposta do Assistente. Sem I/O, sem ligação ainda
// (passo 1.6). Regra de preço (prompt mestre 3.2): `valor_dito` NUNCA vira p_unit_price; é guardado à parte
// (valorSolicitado) e só vira preço por exceção aprovada no banco. Sem preço na tabela = null + a_confirmar, nunca 0.
import type { AcaoCriar, AcaoMudar } from "./assistentePuro.ts";

export type TipoDeProposta =
  | "criar" | "mudar" | "cancelar" | "lancar_rascunho" | "descartar_rascunho"
  | "costume" | "instruir_cliente" | "ensinar" | "ensinar_lugar" | "resolver_pendencia";
export type EstadoDaProposta = "aguardando" | "concluida" | "falhou" | "recusada" | "expirada" | "substituida";
export type PropostaParaGravar = {
  tipo: TipoDeProposta;
  args: Record<string, unknown>;
  resumo: string;
  reservaId: string | null;
  alvoId: string | null;
  precoOficial: number | null;
  valorSolicitado: number | null;
};

export type CriacaoSemPreco = Omit<AcaoCriar, "valor_unitario" | "aviso">;
export type Mudancas = Omit<AcaoMudar, "tipo" | "reserva_id" | "resumo_atual" | "valor_unitario">;
export type ReservaAtual = { id: string; data: string; direcao: "ida" | "volta"; pontoId: string | null; tipo: string };

const precoValido = (p: number | null | undefined): number | null => (typeof p === "number" && Number.isFinite(p) && p > 0 ? p : null);

/** Valor que o sócio pediu e difere da tabela (null se igual ou ausente): vai para a proposta, não para o preço. */
export function valorSolicitado(dito: number | null | undefined, oficial: number | null): number | null {
  const d = precoValido(dito);
  return d != null && d !== oficial ? d : null;
}

export function argsDeCriacao(a: CriacaoSemPreco, preco: number | null, chave: string, area: string | null): Record<string, unknown> {
  const encomenda = a.tipo_reserva === "encomenda";
  const oficial = encomenda ? null : precoValido(preco);
  const aConfirmar = [
    ...(!encomenda && oficial == null ? ["valor"] : []),
    ...(/a confirmar/i.test(a.embarque ?? "") ? ["endereco"] : []),
  ];
  return {
    p_trip_date: a.data,
    p_direction: a.sentido,
    p_customer_name: a.nome,
    p_customer_phone: a.telefone,
    p_type: a.tipo_reserva,
    p_route_point_code: a.ponto,
    p_quantity: a.quantidade,
    p_unit_price: oficial, // nunca valor_dito; null = sem valor (nunca 0)
    p_payment_method: a.pagamento,
    p_pickup_neighborhood: a.bairro,
    p_pickup_detail: a.embarque,
    p_dropoff_location: a.desembarque,
    p_dropoff_area: a.desembarque ? area : null,
    p_status: "confirmada",
    p_extra_data: { origem: "assistente", ...(aConfirmar.length ? { a_confirmar: aConfirmar } : {}) },
    p_whatsapp_source_message_id: chave,
  };
}

export function argsDeMudanca(
  m: Mudancas,
  atual: ReservaAtual,
  preco: number | null,
): { move: Record<string, unknown> | null; edit: Record<string, unknown> | null; valorSolicitado: number | null } {
  const move = m.nova_data || m.novo_sentido || m.novo_ponto
    ? {
        p_reservation_id: atual.id,
        p_new_trip_date: m.nova_data ?? atual.data,
        p_new_direction: m.novo_sentido ?? atual.direcao,
        p_new_route_point_code: m.novo_ponto ?? atual.pontoId,
      }
    : null;
  const detalhes: Record<string, unknown> = {};
  if (m.embarque) detalhes.pickup_detail = m.embarque;
  if (m.bairro) detalhes.pickup_neighborhood = m.bairro;
  if (m.desembarque) detalhes.dropoff_location = m.desembarque;
  if (m.pagamento) detalhes.payment_method = m.pagamento;
  const oficial = atual.tipo === "encomenda" ? null : precoValido(preco);
  if (oficial != null) detalhes.unit_price = oficial;
  const contato: Record<string, string> = {};
  if (m.nome) contato.name = m.nome;
  if (m.telefone) contato.phone = m.telefone;
  const edita = Object.keys(detalhes).length || m.quantidade != null || Object.keys(contato).length || m.pago != null;
  return {
    move,
    edit: edita
      ? {
          p_reservation_id: atual.id,
          p_details: Object.keys(detalhes).length ? detalhes : null,
          p_quantity: m.quantidade,
          p_contact: Object.keys(contato).length ? contato : null,
          // valor total da reserva vem do banco na execução (não do navegador): só o marcador pago/método
          p_paid: m.pago == null ? null : { paid: m.pago, method: m.pagamento ?? undefined },
        }
      : null,
    valorSolicitado: atual.tipo === "encomenda" ? null : valorSolicitado(m.valor_dito, oficial),
  };
}

const TEXTOS: Record<string, string> = {
  NAO_ENCONTRADA: "Não consegui localizar a reserva.",
  VARIAS_RESERVAS: "Encontrei duas reservas compatíveis. Preciso que você identifique a correta.",
  EXPIRADA: "A proposta expirou. Vou atualizar as informações.",
  PRECO_MUDOU: "O preço da tabela mudou. Vou propor de novo.",
  SEM_PERMISSAO: "Não tenho permissão para executar essa operação.",
  FALHOU: "A alteração não foi concluída. Nenhum dado foi modificado.",
  ENVIO_PENDENTE: "A reserva foi atualizada, mas o envio da confirmação ao passageiro está pendente.",
  INTERROMPIDA: "A operação foi interrompida e precisa de revisão.",
  JA_EXECUTADA: "Essa proposta já foi executada.",
  SUBSTITUIDA: "Essa proposta foi substituída por outra mais nova.",
  RECUSADA: "Proposta recusada. Nada foi alterado.",
};
export function codigoParaTexto(codigo: string): string {
  return TEXTOS[String(codigo ?? "").toUpperCase()] ?? TEXTOS.FALHOU;
}
