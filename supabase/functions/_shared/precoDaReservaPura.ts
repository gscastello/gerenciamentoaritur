// Preço vazio nunca vira R$ 0 (Arion, §3.7/A3). PURO. Mesmo tratamento da 197 (rpc_bot_criar_reserva):
// passagem sem preço grava unit_price/total_price nulos e marca extra_data.a_confirmar com "valor";
// encomenda segue 0 (o bot nunca informa valor de encomenda).
export function precoParaGravar(
  unitPrice: number | null | undefined,
  tipo: string | undefined,
  extra: Record<string, unknown> | undefined,
): { p_unit_price: number | null; p_extra_data: Record<string, unknown> } {
  const e = extra ?? {};
  if (unitPrice != null) return { p_unit_price: unitPrice, p_extra_data: e };
  if ((tipo ?? "passagem") !== "passagem") return { p_unit_price: 0, p_extra_data: e };
  const a = Array.isArray(e.a_confirmar) ? (e.a_confirmar as unknown[]) : [];
  return { p_unit_price: null, p_extra_data: { ...e, a_confirmar: a.includes("valor") ? a : [...a, "valor"] } };
}
