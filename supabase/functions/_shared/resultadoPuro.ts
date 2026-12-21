// Resposta de RPC {success,message}: devolve a mensagem de recusa, ou null se foi aceita.
export function recusaDaRpc(data: unknown, padrao: string): string | null {
  const d = data as { success?: unknown; message?: unknown } | null | undefined;
  if (d?.success === true) return null;
  return typeof d?.message === "string" && d.message ? d.message : padrao;
}

// Código da recusa ({code}) de um wrapper do banco, ou null se não houver.
export function codigoDaRecusa(data: unknown): string | null {
  const c = (data as { code?: unknown } | null | undefined)?.code;
  return typeof c === "string" && c ? c : null;
}
