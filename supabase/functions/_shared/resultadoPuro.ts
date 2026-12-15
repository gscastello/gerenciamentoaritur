// Resposta de RPC {success,message}: devolve a mensagem de recusa, ou null se foi aceita.
export function recusaDaRpc(data: unknown, padrao: string): string | null {
  const d = data as { success?: unknown; message?: unknown } | null | undefined;
  if (d?.success === true) return null;
  return typeof d?.message === "string" && d.message ? d.message : padrao;
}
